/**
 * ClickThroughController — clean, tight hit-box driven click-through policy
 * for a unified stage or compact pet window.
 *
 * Replaces legacy `input-regions` IPC guessing and bloated transparent margins
 * with direct authoritative body hit-boxes + active menu rects from World.
 */
import {
  CLICK_THROUGH_APPROACH_PX,
  CLICK_THROUGH_HYSTERESIS_PX,
  DEFAULT_HOVER_RELEASE_MS,
  POINTER_NEAR_PAD_PX,
  POINTER_POLL_FAST_MS,
  POINTER_POLL_IDLE_MS,
} from '../../core/constants.js';
import type { ClickThroughMode, InteractiveRect, LocalBounds } from '../../types.js';

export function normalizeClickThroughMode(value: unknown): ClickThroughMode {
  if (value === true) return true;
  if (value === false) return false;
  return 'auto';
}

export function shouldPollForClickThrough(mode: ClickThroughMode): boolean {
  return mode === 'auto';
}

export function initialIgnoreCursorEvents(mode: ClickThroughMode): boolean {
  return mode !== false;
}

export function fixedIgnoreCursorEvents(mode: ClickThroughMode): boolean | null {
  if (mode === true) return true;
  if (mode === false) return false;
  return null;
}

/** Whether a pet requires a tight dedicated compact window instead of sharing the unified overlay stage. */
export function shouldUseCompactWindow(opts: {
  clickThrough: ClickThroughMode;
  platform: string;
  isWaylandNoCursor: boolean;
}): boolean {
  if (opts.clickThrough === false) return true;
  if (opts.platform === 'linux' && opts.isWaylandNoCursor && opts.clickThrough === 'auto') return true;
  return false;
}

export function isPointInBounds(point: { x: number; y: number }, rect: LocalBounds, pad = 0): boolean {
  return (
    point.x >= rect.left - pad &&
    point.x <= rect.right + pad &&
    point.y >= rect.top - pad &&
    point.y <= rect.bottom + pad
  );
}

export function isPointInRect(point: { x: number; y: number }, rect: InteractiveRect, pad = 0): boolean {
  return (
    point.x >= rect.x - pad &&
    point.x <= rect.x + rect.width + pad &&
    point.y >= rect.y - pad &&
    point.y <= rect.y + rect.height + pad
  );
}

export function isCursorHitInteractiveRegion(
  cursor: { x: number; y: number },
  bodyRects: readonly LocalBounds[],
  menuRects: readonly InteractiveRect[],
  pad = 0,
): boolean {
  for (const r of bodyRects) {
    if (isPointInBounds(cursor, r, pad)) return true;
  }
  for (const r of menuRects) {
    if (isPointInRect(cursor, r, pad)) return true;
  }
  return false;
}

export function isCursorNearAnyRect(
  cursor: { x: number; y: number },
  bodyRects: readonly LocalBounds[],
  menuRects: readonly InteractiveRect[],
  pad = 48,
): boolean {
  return isCursorHitInteractiveRegion(cursor, bodyRects, menuRects, pad);
}

export interface ClickThroughControllerOptions {
  mode: ClickThroughMode;
  hoverReleaseMs?: number;
  getCursorPosition: () => { x: number; y: number } | null;
  getBodyRects: () => LocalBounds[];
  setIgnoreCursorEvents: (ignore: boolean) => void;
  now?: () => number;
  setIntervalFn?: (fn: () => void, ms: number) => ReturnType<typeof setInterval>;
  clearIntervalFn?: (id: ReturnType<typeof setInterval>) => void;
  setTimeoutFn?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimeoutFn?: (id: ReturnType<typeof setTimeout>) => void;
}

export class ClickThroughController {
  private mode: ClickThroughMode;
  private hoverReleaseMs: number;
  private interactive = false;
  private dragging = false;
  private menuOpen = false;
  private menuScreenRects: InteractiveRect[] = [];
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private pollIntervalMs = 0;
  private releaseTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;

  private readonly getCursorPosition: () => { x: number; y: number } | null;
  private readonly getBodyRects: () => LocalBounds[];
  private readonly setIgnoreCursorEvents: (ignore: boolean) => void;
  private readonly setIntervalFn: (fn: () => void, ms: number) => ReturnType<typeof setInterval>;
  private readonly clearIntervalFn: (id: ReturnType<typeof setInterval>) => void;
  private readonly setTimeoutFn: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  private readonly clearTimeoutFn: (id: ReturnType<typeof setTimeout>) => void;

  constructor(opts: ClickThroughControllerOptions) {
    this.mode = normalizeClickThroughMode(opts.mode);
    this.hoverReleaseMs = opts.hoverReleaseMs ?? DEFAULT_HOVER_RELEASE_MS;
    this.getCursorPosition = opts.getCursorPosition;
    this.getBodyRects = opts.getBodyRects;
    this.setIgnoreCursorEvents = opts.setIgnoreCursorEvents;
    this.setIntervalFn = opts.setIntervalFn ?? ((fn, ms) => {
      const t = setInterval(fn, ms);
      t.unref?.();
      return t;
    });
    this.clearIntervalFn = opts.clearIntervalFn ?? ((id) => clearInterval(id));
    this.setTimeoutFn = opts.setTimeoutFn ?? ((fn, ms) => {
      const t = setTimeout(fn, ms);
      t.unref?.();
      return t;
    });
    this.clearTimeoutFn = opts.clearTimeoutFn ?? ((id) => clearTimeout(id));
  }

  start(): void {
    if (this.disposed) return;
    this.applyMode(true);
  }

  setMode(mode: ClickThroughMode): void {
    this.mode = normalizeClickThroughMode(mode);
    this.applyMode(true);
  }

  getMode(): ClickThroughMode {
    return this.mode;
  }

  setHoverReleaseMs(ms: number): void {
    if (Number.isFinite(ms) && ms >= 0) this.hoverReleaseMs = ms;
  }

  setDragging(dragging: boolean): void {
    this.dragging = dragging;
    this.evaluate(false);
  }

  setMenuState(open: boolean, screenRects: InteractiveRect[] = []): void {
    this.menuOpen = open;
    this.menuScreenRects = open ? screenRects : [];
    this.evaluate(false);
  }

  setMenuScreenRects(rects: InteractiveRect[]): void {
    this.menuScreenRects = rects;
    this.evaluate(false);
  }

  isInteractive(): boolean {
    return this.interactive;
  }

  evaluate(force = false): void {
    if (this.disposed) return;
    const fixed = fixedIgnoreCursorEvents(this.mode);
    if (fixed !== null) {
      this.clearReleaseTimer();
      this.stopPolling();
      this.setInteractive(!fixed, force);
      return;
    }

    const cursor = this.getCursorPosition();
    const bodies = this.getBodyRects();
    const pad = this.interactive ? CLICK_THROUGH_HYSTERESIS_PX : CLICK_THROUGH_APPROACH_PX;
    const near = cursor ? isCursorNearAnyRect(cursor, bodies, this.menuScreenRects, POINTER_NEAR_PAD_PX) : false;
    const desiredPoll = near ? POINTER_POLL_FAST_MS : POINTER_POLL_IDLE_MS;
    if (this.pollIntervalMs !== desiredPoll) {
      this.startPolling(desiredPoll);
    }

    const hit = cursor !== null && isCursorHitInteractiveRegion(cursor, bodies, this.menuScreenRects, pad);
    if (this.dragging || this.menuOpen || hit) {
      this.clearReleaseTimer();
      this.setInteractive(true, force);
      return;
    }

    if (!this.interactive && !force) return;
    if (this.releaseTimer) return;

    const delay = force ? 0 : Math.max(0, this.hoverReleaseMs);
    if (delay === 0) {
      this.setInteractive(false, true);
      return;
    }

    this.releaseTimer = this.setTimeoutFn(() => {
      this.releaseTimer = null;
      if (this.disposed || this.mode !== 'auto' || this.dragging || this.menuOpen) return;
      const cur = this.getCursorPosition();
      const stillHit = cur !== null && isCursorHitInteractiveRegion(cur, this.getBodyRects(), this.menuScreenRects, 0);
      if (!stillHit) {
        this.setInteractive(false, true);
      }
    }, delay);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stopPolling();
    this.clearReleaseTimer();
  }

  private applyMode(force: boolean): void {
    this.clearReleaseTimer();
    const fixed = fixedIgnoreCursorEvents(this.mode);
    if (fixed !== null) {
      this.stopPolling();
      this.setInteractive(!fixed, force);
      return;
    }
    this.setInteractive(!initialIgnoreCursorEvents('auto'), true);
    this.startPolling(POINTER_POLL_IDLE_MS);
    this.evaluate(true);
  }

  private setInteractive(next: boolean, force: boolean): void {
    if (!force && this.interactive === next) return;
    this.interactive = next;
    try {
      this.setIgnoreCursorEvents(!next);
    } catch {
      /* window may be disposed */
    }
  }

  private startPolling(intervalMs: number): void {
    if (this.pollTimer && this.pollIntervalMs === intervalMs) return;
    this.stopPolling();
    this.pollIntervalMs = intervalMs;
    this.pollTimer = this.setIntervalFn(() => this.evaluate(false), intervalMs);
  }

  private stopPolling(): void {
    if (this.pollTimer) {
      this.clearIntervalFn(this.pollTimer);
      this.pollTimer = null;
    }
    this.pollIntervalMs = 0;
  }

  private clearReleaseTimer(): void {
    if (this.releaseTimer) {
      this.clearTimeoutFn(this.releaseTimer);
      this.releaseTimer = null;
    }
  }
}
