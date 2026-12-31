/**
 * World — the single authoritative multi-pet simulation space and display
 * geometry hub. Owns all PetEngine instances, the unified simulation tick,
 * cross-pet momentum collisions, and display geometry updates.
 */
import { DEFAULT_PHYSICS, MAX_STEP_DT } from './constants.js';
import { buildDisplayGeometry, rectsOverlap } from './math.js';
import { collidePet } from './physics.js';
import { PetEngine, type PetEngineContext, type PetEngineDefaults } from './pet-engine.js';
import type {
  DisplayGeometry,
  MonitorLike,
  PetConfig,
  Rect,
  ScreenWorkArea,
} from '../types.js';

export interface WorldOptions {
  monitors?: MonitorLike[];
  primaryIndex?: number;
  platform?: string;
  now?: () => number;
  reduceMotion?: boolean;
}

export class World {
  private readonly engines = new Map<string, PetEngine>();
  private monitors: MonitorLike[];
  private primaryIdx: number;
  private readonly platform: string;
  private readonly nowFn: () => number;
  private reduceMotion: boolean;
  private geometry: DisplayGeometry;
  private geometryListeners = new Set<(geometry: DisplayGeometry, primaryIndex: number) => void>();

  constructor(options: WorldOptions = {}) {
    this.platform = options.platform ?? process.platform;
    this.nowFn = options.now ?? (() => Date.now());
    this.reduceMotion = options.reduceMotion ?? false;
    this.monitors = options.monitors && options.monitors.length > 0 ? cloneMonitors(options.monitors) : [defaultMonitor()];
    this.primaryIdx = clampIndex(options.primaryIndex ?? 0, this.monitors.length);
    this.geometry = buildDisplayGeometry(this.monitors);
  }

  getPlatform(): string {
    return this.platform;
  }

  getMonitors(): MonitorLike[] {
    return cloneMonitors(this.monitors);
  }

  getPrimaryIndex(): number {
    return this.primaryIdx;
  }

  getGeometry(): DisplayGeometry {
    return {
      areas: this.geometry.areas.map((a) => ({ ...a })),
      panels: this.geometry.panels.map((p) => ({ ...p })),
      hull: { ...this.geometry.hull },
    };
  }

  setReduceMotion(value: boolean): void {
    this.reduceMotion = Boolean(value);
  }

  setMonitors(monitors: MonitorLike[], primaryIndex = 0): void {
    if (!monitors || monitors.length === 0) return;
    this.monitors = cloneMonitors(monitors);
    this.primaryIdx = clampIndex(primaryIndex, this.monitors.length);
    this.geometry = buildDisplayGeometry(this.monitors);
    for (const engine of this.engines.values()) {
      engine.onGeometryUpdated(this.geometry, this.primaryIdx);
    }
    for (const fn of this.geometryListeners) {
      fn(this.getGeometry(), this.primaryIdx);
    }
  }

  /**
   * Apply a visible work-area inset reported by the renderer (`window.screen.avail*`)
   * to the monitor matching `(workArea.winX, workArea.winY)`.
   */
  applyScreenWorkArea(workArea: ScreenWorkArea): boolean {
    const x = Number(workArea.x);
    const y = Number(workArea.y);
    const width = Number(workArea.width);
    const height = Number(workArea.height);
    const winX = Number(workArea.winX);
    const winY = Number(workArea.winY);
    if (![x, y, width, height, winX, winY].every(Number.isFinite) || width <= 0 || height <= 0) {
      return false;
    }

    const next = cloneMonitors(this.monitors);
    let idx = next.findIndex(
      (m) =>
        winX >= m.position.x - 2 &&
        winX < m.position.x + m.size.width + 2 &&
        winY >= m.position.y - 2 &&
        winY < m.position.y + m.size.height + 2,
    );
    if (idx < 0) idx = this.primaryIdx;
    const target = next[idx];
    if (!target) return false;

    const overlapsX = x + width > target.position.x && x < target.position.x + target.size.width;
    const overlapsY = y + height > target.position.y && y < target.position.y + target.size.height;
    if (!overlapsX || !overlapsY) return false;

    const left = Math.max(0, Math.round(x - target.position.x));
    const top = Math.max(0, Math.round(y - target.position.y));
    const right = Math.max(0, Math.round(target.position.x + target.size.width - (x + width)));
    const bottom = Math.max(0, Math.round(target.position.y + target.size.height - (y + height)));

    const prev = target.insets;
    if (prev && prev.left === left && prev.top === top && prev.right === right && prev.bottom === bottom) {
      return false;
    }
    if (left === 0 && top === 0 && right === 0 && bottom === 0 && !prev) return false;

    target.insets = { left, top, right, bottom };
    this.setMonitors(next, this.primaryIdx);
    return true;
  }

  onGeometryChange(fn: (geometry: DisplayGeometry, primaryIndex: number) => void): () => void {
    this.geometryListeners.add(fn);
    return () => this.geometryListeners.delete(fn);
  }

  // ── Pet lifecycle ──────────────────────────────────────────────────────────

  addPet(config: PetConfig, defaults: PetEngineDefaults): PetEngine {
    if (this.engines.has(config.id)) {
      throw new Error(`webview-pet: duplicate pet id "${config.id}"`);
    }
    const engine = new PetEngine(config, defaults, this.getGeometry(), this.primaryIdx);
    this.engines.set(config.id, engine);
    return engine;
  }

  removePet(id: string): PetEngine | undefined {
    const engine = this.engines.get(id);
    if (!engine) return undefined;
    this.engines.delete(id);
    engine.dispose();
    return engine;
  }

  getPet(id: string): PetEngine | undefined {
    return this.engines.get(id);
  }

  getAllPets(): PetEngine[] {
    return [...this.engines.values()];
  }

  getContext(): PetEngineContext {
    return {
      geometry: this.geometry,
      primaryIndex: this.primaryIdx,
      now: this.nowFn,
      reduceMotion: this.reduceMotion,
    };
  }

  // ── Simulation Tick ────────────────────────────────────────────────────────

  /** Advance all pets, motion, throws, collisions, locks, and bubbles by `dtSec`. */
  tick(dtSec: number): void {
    const clampedDt = Math.min(Math.max(dtSec, 0), MAX_STEP_DT);
    const ctx = this.getContext();
    for (const engine of this.engines.values()) {
      engine.tick(clampedDt, ctx);
    }
    this.resolvePetCollisions(ctx);
  }

  private resolvePetCollisions(ctx: PetEngineContext): void {
    const list = [...this.engines.values()];
    if (list.length < 2) return;
    const nowMs = ctx.now();
    for (let i = 0; i < list.length; i++) {
      const a = list[i]!;
      if (!a.canCollideAt(nowMs)) continue;
      const bodyA = a.getBodyRect();
      for (let j = 0; j < list.length; j++) {
        if (i === j) continue;
        const b = list[j]!;
        const bodyB = b.getBodyRect();
        if (!rectsOverlap(bodyA, bodyB)) continue;
        const av = a.throwState;
        const bv = b.throwState;
        const hit = collidePet(
          { x: a.boxX, y: a.boxY, vx: av?.vx ?? 0, vy: av?.vy ?? 0, size: a.size },
          { x: b.boxX, y: b.boxY, vx: bv?.vx ?? 0, vy: bv?.vy ?? 0, size: b.size },
        );
        if (!hit) continue;
        a.markCollidedAt(nowMs);
        b.markCollidedAt(nowMs);
        a.applyCollisionImpulse(hit.avx, hit.avy, this.geometry);
        b.applyCollisionImpulse(hit.bvx, hit.bvy, this.geometry);
        break;
      }
    }
  }

  dispose(): void {
    for (const engine of [...this.engines.values()]) {
      engine.dispose();
    }
    this.engines.clear();
    this.geometryListeners.clear();
  }
}

function defaultMonitor(): MonitorLike {
  return {
    name: 'Default',
    scaleFactor: 1,
    size: { width: 1920, height: 1080 },
    position: { x: 0, y: 0 },
  };
}

function cloneMonitors(monitors: readonly MonitorLike[]): MonitorLike[] {
  return monitors.map((m) => ({
    name: m.name,
    scaleFactor: m.scaleFactor,
    size: { width: m.size.width, height: m.size.height },
    position: { x: m.position.x, y: m.position.y },
    ...(m.insets ? { insets: { ...m.insets } } : {}),
  }));
}

function clampIndex(idx: number, len: number): number {
  if (len <= 0) return 0;
  return Math.max(0, Math.min(idx, len - 1));
}

export { DEFAULT_PHYSICS };
export type { Rect };
