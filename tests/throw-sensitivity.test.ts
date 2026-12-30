import { describe, expect, test } from 'bun:test';
import { Pet } from '../src/host/pet.js';
import type { PetWindow } from '../src/host/pet-window.js';
import { PetSprite } from '../src/renderer/sprite.js';
import {
  DEAD_ZONE_SPEED,
  DEFAULT_PHYSICS,
  DEFAULT_THROW_SENSITIVITY,
  MIN_THROW_DRAG_DIST,
} from '../src/shared/constants.js';
import { estimateReleaseVelocity, normalizeThrowSensitivity, type DragSample } from '../src/shared/physics.js';
import type { HostCommand, PhysicsParams, RendererConfig } from '../src/shared/types.js';

const singleMonitor = [
  { name: 'Primary', scaleFactor: 1, position: { x: 0, y: 0 }, size: { width: 1920, height: 1080 } },
];

const basePhysics: PhysicsParams = { ...DEFAULT_PHYSICS, throwPower: 1 };

function attachMockWindow(pet: Pet): HostCommand[] {
  const sent: HostCommand[] = [];
  pet.window = {
    send(cmd: HostCommand) {
      sent.push(cmd);
    },
    updateGeometry() {},
    dispose() {},
  } as unknown as PetWindow;
  pet.flushPendingCommands();
  return sent;
}

function createSpriteEnv(dpr = 1) {
  const posted: Array<[string, Record<string, unknown>]> = [];
  let nowMs = 1000;
  const rafQueue: Array<(t: number) => void> = [];

  class FakeElement {
    id = '';
    className = '';
    ownText = '';
    style: Record<string, string> & { setProperty?: (k: string, v: string) => void } = {
      setProperty(k: string, v: string) {
        this[k] = v;
      },
    } as unknown as FakeElement['style'];
    children: FakeElement[] = [];
    parentElement: FakeElement | null = null;
    dataset: Record<string, string> = {};
    private classes = new Set<string>();
    private listeners = new Map<string, Array<(e: unknown) => void>>();

    constructor(public tagName: string) {}
    get textContent(): string {
      return this.ownText + this.children.map((c) => c.textContent).join('');
    }
    set textContent(v: string) {
      this.ownText = String(v);
    }
    get innerHTML(): string {
      return this.ownText;
    }
    set innerHTML(v: string) {
      this.ownText = String(v);
      if (v === '') this.children = [];
    }
    get classList() {
      const syncFromName = () => {
        this.classes = new Set(this.className.split(/\s+/).filter(Boolean));
      };
      const syncToName = () => {
        this.className = [...this.classes].join(' ');
      };
      return {
        add: (...cls: string[]) => {
          syncFromName();
          for (const c of cls) this.classes.add(c);
          syncToName();
        },
        remove: (...cls: string[]) => {
          syncFromName();
          for (const c of cls) this.classes.delete(c);
          syncToName();
        },
        contains: (c: string) => {
          syncFromName();
          return this.classes.has(c);
        },
        toggle: (c: string, force?: boolean) => {
          syncFromName();
          const on = force !== undefined ? force : !this.classes.has(c);
          if (on) this.classes.add(c);
          else this.classes.delete(c);
          syncToName();
          return on;
        },
      };
    }
    loop = false;
    muted = false;
    autoplay = false;
    src = '';
    currentSrc = '';
    readyState = 0;
    currentTime = 0;
    duration = 1;
    onended: (() => void) | null = null;
    onerror: (() => void) | null = null;
    load() {}
    play() {
      return Promise.resolve();
    }
    pause() {}
    removeEventListener() {}
    appendChild(child: FakeElement) {
      child.parentElement = this;
      this.children.push(child);
      return child;
    }
    remove() {}
    setPointerCapture() {}
    addEventListener(type: string, fn: (e: unknown) => void) {
      const arr = this.listeners.get(type) ?? [];
      arr.push(fn);
      this.listeners.set(type, arr);
    }
    getBoundingClientRect() {
      return { x: 10, y: 10, left: 10, top: 10, right: 170, bottom: 130, width: 160, height: 120 };
    }
    querySelectorAll(): FakeElement[] {
      return [];
    }
  }

  const body = new FakeElement('BODY');
  const root = new FakeElement('DIV'); root.id = 'pet-root';
  const bubble = new FakeElement('DIV'); bubble.id = 'pet-bubble';
  const stage = new FakeElement('DIV'); stage.id = 'pet-stage';
  const vidA = new FakeElement('VIDEO'); vidA.id = 'pet-vid-a';
  const vidB = new FakeElement('VIDEO'); vidB.id = 'pet-vid-b';
  const hit = new FakeElement('DIV'); hit.id = 'pet-hit';
  const menu = new FakeElement('DIV'); menu.id = 'pet-menu';
  root.appendChild(bubble);
  root.appendChild(stage);
  stage.appendChild(vidA);
  stage.appendChild(vidB);
  root.appendChild(hit);
  root.appendChild(menu);
  body.appendChild(root);

  const byId: Record<string, FakeElement> = {
    'pet-root': root,
    'pet-bubble': bubble,
    'pet-stage': stage,
    'pet-vid-a': vidA,
    'pet-vid-b': vidB,
    'pet-hit': hit,
    'pet-menu': menu,
  };

  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevWin = (globalThis as Record<string, unknown>).window;
  const prevRaf = (globalThis as Record<string, unknown>).requestAnimationFrame;
  const prevCancelRaf = (globalThis as Record<string, unknown>).cancelAnimationFrame;
  const prevPerf = performance.now;
  let nextRafId = 1;
  const rafMap = new Map<number, (t: number) => void>();
  (globalThis as Record<string, unknown>).requestAnimationFrame = (fn: (t: number) => void) => {
    const id = nextRafId++;
    rafQueue.push(fn);
    rafMap.set(id, fn);
    return id;
  };
  (globalThis as Record<string, unknown>).cancelAnimationFrame = (id: number) => {
    const fn = rafMap.get(id);
    if (fn) {
      const idx = rafQueue.indexOf(fn);
      if (idx >= 0) rafQueue.splice(idx, 1);
      rafMap.delete(id);
    }
  };
  (performance as unknown as { now: () => number }).now = () => nowMs;
  (globalThis as Record<string, unknown>).document = {
    body,
    readyState: 'complete',
    getElementById: (id: string) => byId[id] ?? null,
    createElement: (tag: string) => new FakeElement(tag.toUpperCase()),
    querySelectorAll: () => [],
  };
  (globalThis as Record<string, unknown>).window = {
    innerWidth: 520,
    innerHeight: 418,
    devicePixelRatio: dpr,
    location: { href: 'pet://localhost/index.html' },
    addEventListener() {},
    setTimeout: () => 1,
    clearTimeout() {},
    matchMedia: () => ({ matches: false }),
    ipc: {
      postMessage: (msg: string) => {
        try {
          posted.push(JSON.parse(msg));
        } catch {
          /* ignore */
        }
      },
    },
  };

  const pet = new Pet(
    {
      id: 'drag-test',
      name: '测试宠',
      size: 420,
      assetsDir: '/nonexistent',
      animations: { idle: ['idle'] },
    },
    { monitors: singleMonitor, platform: 'linux' },
  );
  const config: RendererConfig = { ...pet.renderer };
  const sprite = new PetSprite(config);
  sprite.pos = { x: 600, y: 400 };
  sprite.customPos = { rx: 0.4, ry: 0.4 };

  return {
    sprite,
    posted,
    advance(ms: number) {
      nowMs += ms;
    },
    flushRaf(frames = 1, frameMs = 16) {
      for (let f = 0; f < frames; f++) {
        nowMs += frameMs;
        const batch = rafQueue.splice(0);
        rafMap.clear();
        for (const fn of batch) fn(nowMs);
      }
    },
    restore() {
      sprite.stopThrow();
      sprite.stopMove();
      (performance as unknown as { now: () => number }).now = prevPerf;
      (globalThis as Record<string, unknown>).document = prevDoc;
      (globalThis as Record<string, unknown>).window = prevWin;
      (globalThis as Record<string, unknown>).requestAnimationFrame = prevRaf;
      (globalThis as Record<string, unknown>).cancelAnimationFrame = prevCancelRaf;
    },
  };
}

function pointerEv(screenX: number, screenY: number, buttons = 1): PointerEvent {
  return { button: 0, buttons, screenX, screenY, clientX: 50, clientY: 50, pointerId: 1 } as unknown as PointerEvent;
}

describe('normalizeThrowSensitivity', () => {
  test('normalizes booleans, numbers, and invalid values cleanly', () => {
    expect(normalizeThrowSensitivity(undefined)).toBe(DEFAULT_THROW_SENSITIVITY);
    expect(normalizeThrowSensitivity(undefined, 0.5)).toBe(0.5);
    expect(normalizeThrowSensitivity(true)).toBe(1);
    expect(normalizeThrowSensitivity(false)).toBe(0);
    expect(normalizeThrowSensitivity(0)).toBe(0);
    expect(normalizeThrowSensitivity(-3)).toBe(0);
    expect(normalizeThrowSensitivity(0.4)).toBe(0.4);
    expect(normalizeThrowSensitivity(1.8)).toBe(1.8);
    expect(normalizeThrowSensitivity(Number.NaN)).toBe(1);
    expect(normalizeThrowSensitivity(Number.POSITIVE_INFINITY)).toBe(0);
  });
});

describe('estimateReleaseVelocity sensitivity tuning', () => {
  test('disabling throwSensitivity (false or 0) always returns null even for fast flicks', () => {
    const trail: DragSample[] = [];
    for (let i = 0; i <= 8; i++) trail.push({ t: i * 15, x: i * 60, y: 0 }); // 4000 px/s
    expect(estimateReleaseVelocity(trail, 120, { ...basePhysics, throwSensitivity: false })).toBeNull();
    expect(estimateReleaseVelocity(trail, 120, { ...basePhysics, throwSensitivity: 0 })).toBeNull();
    expect(estimateReleaseVelocity(trail, 120, basePhysics, { sensitivity: false })).toBeNull();
    expect(estimateReleaseVelocity(trail, 120, basePhysics, { sensitivity: 0 })).toBeNull();
  });

  test('throwPower <= 0 never triggers a throw', () => {
    const trail: DragSample[] = [];
    for (let i = 0; i <= 8; i++) trail.push({ t: i * 15, x: i * 60, y: 0 });
    expect(estimateReleaseVelocity(trail, 120, { ...basePhysics, throwPower: 0 })).toBeNull();
    expect(estimateReleaseVelocity(trail, 120, { ...basePhysics, throwPower: -1 })).toBeNull();
  });

  test('lower sensitivity (e.g. 0.5) requires a faster flick; higher sensitivity (e.g. 2) makes throws easier', () => {
    // 900 CSS px/s brisk reposition drag: 90px over 100ms
    const briskTrail: DragSample[] = [];
    for (let i = 0; i <= 5; i++) briskTrail.push({ t: i * 20, x: i * 18, y: 0 });

    // Default sensitivity (1 -> dead zone 1200): does NOT throw
    expect(estimateReleaseVelocity(briskTrail, 100, basePhysics)).toBeNull();
    // Low sensitivity (0.5 -> dead zone 2400): does NOT throw
    expect(estimateReleaseVelocity(briskTrail, 100, basePhysics, { sensitivity: 0.5 })).toBeNull();
    // High sensitivity (2 -> dead zone 600): DOES throw
    expect(estimateReleaseVelocity(briskTrail, 100, basePhysics, { sensitivity: 2 })).not.toBeNull();

    // 1800 CSS px/s deliberate flick: 108px over 60ms
    const deliberateFlick: DragSample[] = [];
    for (let i = 0; i <= 3; i++) deliberateFlick.push({ t: i * 20, x: i * 36, y: 0 });

    // Default sensitivity (1): DOES throw
    expect(estimateReleaseVelocity(deliberateFlick, 60, basePhysics)).not.toBeNull();
    // Low sensitivity (0.5 -> dead zone 2400): suppressed (requires even harder flick)
    expect(estimateReleaseVelocity(deliberateFlick, 60, basePhysics, { sensitivity: 0.5 })).toBeNull();
  });

  test('rejects moderate reposition drags between old 900 threshold and new 1200 dead zone', () => {
    // 1050 px/s casual-brisk drag (105px in 100ms)
    const trail: DragSample[] = [];
    for (let i = 0; i <= 5; i++) trail.push({ t: i * 20, x: i * 21, y: 0 });
    expect(estimateReleaseVelocity(trail, 100, basePhysics)).toBeNull();
  });

  test('rejects tiny finger-release twitch below MIN_THROW_DRAG_DIST', () => {
    // 28px in 16ms = 1750 px/s, still below default MIN_THROW_DRAG_DIST (36px)
    const trail: DragSample[] = [
      { t: 0, x: 100, y: 100 },
      { t: 8, x: 114, y: 100 },
      { t: 16, x: 128, y: 100 },
    ];
    expect(28).toBeLessThan(MIN_THROW_DRAG_DIST);
    expect(estimateReleaseVelocity(trail, 16, basePhysics)).toBeNull();
  });

  test('trailing pause (35ms) discounts speed and suppresses borderline flicks', () => {
    // Flicked at 1500 px/s up to t=60, then paused 35ms before releasing at t=95
    const trail: DragSample[] = [
      { t: 0, x: 0, y: 0 },
      { t: 20, x: 30, y: 0 },
      { t: 40, x: 60, y: 0 },
      { t: 60, x: 90, y: 0 },
    ];
    // Immediate release at t=60 -> throws
    expect(estimateReleaseVelocity(trail, 60, basePhysics)).not.toBeNull();
    // Paused 35ms before release at t=95 -> speed discounted below DEAD_ZONE_SPEED -> gentle set-down
    expect(estimateReleaseVelocity(trail, 95, basePhysics)).toBeNull();
    expect(1500).toBeGreaterThan(DEAD_ZONE_SPEED);
  });

  test('braking sharply before release suppresses throw', () => {
    // Started fast (3000 px/s), then braked to 200 px/s in last 60ms
    const trail: DragSample[] = [
      { t: 0, x: 0, y: 0 },
      { t: 20, x: 60, y: 0 },
      { t: 40, x: 115, y: 0 },
      { t: 70, x: 122, y: 0 },
      { t: 100, x: 128, y: 0 },
    ];
    expect(estimateReleaseVelocity(trail, 100, basePhysics)).toBeNull();
  });
});

describe('Pet throwSensitivity configuration and runtime API', () => {
  test('defaults to 1 when omitted everywhere', () => {
    const pet = new Pet(
      { id: 'p1', assetsDir: '/nonexistent', animations: { idle: ['idle'] } },
      { monitors: singleMonitor, platform: 'linux' },
    );
    expect(pet.getThrowSensitivity()).toBe(1);
    expect(pet.renderer.throwSensitivity).toBe(1);
    expect(pet.renderer.physics.throwSensitivity).toBe(1);
  });

  test('supports app-level default, pet-level override, and physics.throwSensitivity fallback', () => {
    const appLow = new Pet(
      { id: 'p2', assetsDir: '/nonexistent', animations: { idle: ['idle'] } },
      { monitors: singleMonitor, platform: 'linux', throwSensitivity: 0.4 },
    );
    expect(appLow.getThrowSensitivity()).toBe(0.4);
    expect(appLow.renderer.throwSensitivity).toBe(0.4);

    const petOverridesApp = new Pet(
      { id: 'p3', assetsDir: '/nonexistent', animations: { idle: ['idle'] }, throwSensitivity: false },
      { monitors: singleMonitor, platform: 'linux', throwSensitivity: 0.4 },
    );
    expect(petOverridesApp.getThrowSensitivity()).toBe(0);
    expect(petOverridesApp.renderer.throwSensitivity).toBe(0);

    const viaPhysics = new Pet(
      { id: 'p4', assetsDir: '/nonexistent', animations: { idle: ['idle'] }, physics: { throwSensitivity: 0.6 } },
      { monitors: singleMonitor, platform: 'linux', throwSensitivity: 0.4 },
    );
    expect(viaPhysics.getThrowSensitivity()).toBe(0.6);
    expect(viaPhysics.renderer.throwSensitivity).toBe(0.6);
  });

  test('setThrowSensitivity updates state, renderer config, and dispatches runtime command', () => {
    const pet = new Pet(
      { id: 'p5', assetsDir: '/nonexistent', animations: { idle: ['idle'] } },
      { monitors: singleMonitor, platform: 'linux' },
    );
    pet.setThrowSensitivity(false);
    expect(pet.getThrowSensitivity()).toBe(0);
    expect(pet.renderer.throwSensitivity).toBe(0);
    expect(pet.renderer.physics.throwSensitivity).toBe(0);

    const sent = attachMockWindow(pet);
    expect(sent).toEqual([{ t: 'throw-sensitivity', sensitivity: 0 }]);

    pet.setThrowSensitivity(0.35);
    expect(pet.getThrowSensitivity()).toBe(0.35);
    expect(pet.renderer.throwSensitivity).toBe(0.35);
    expect(sent).toEqual([
      { t: 'throw-sensitivity', sensitivity: 0 },
      { t: 'throw-sensitivity', sensitivity: 0.35 },
    ]);
  });
});

describe('PetSprite drag/throw behavior', () => {
  test('Windows 200% HiDPI (dpr=2) casual drag does not falsely trigger throw', () => {
    const env = createSpriteEnv(2);
    try {
      const { sprite, posted, advance } = env;
      // On dpr=2, screenX is in CSS px. Dragging 225 CSS px over 400ms = 562.5 CSS px/s
      // (previously multiplied by dpr=2 -> 1125 physical px/s -> false throw!).
      sprite.onPointerDown(pointerEv(400, 400));
      for (let i = 1; i <= 10; i++) {
        advance(40);
        sprite.onPointerMove(pointerEv(400 + i * 22.5, 400));
      }
      advance(10);
      sprite.onPointerUp(pointerEv(625, 400, 0));

      expect(posted.some(([type]) => type === 'throw-start')).toBe(false);
      const dragEnd = posted.find(([type]) => type === 'drag-end');
      expect(dragEnd).toBeDefined();
      expect((dragEnd![1] as { vx: number }).vx).toBe(0);
    } finally {
      env.restore();
    }
  });

  test('deliberate fast flick triggers throw, and setThrowSensitivity(false) disables drag-throw while keeping throwAt working', () => {
    const env = createSpriteEnv(1);
    try {
      const { sprite, posted, advance } = env;
      // Deliberate fast flick: 240px in 100ms = 2400 CSS px/s
      sprite.onPointerDown(pointerEv(400, 400));
      for (let i = 1; i <= 5; i++) {
        advance(20);
        sprite.onPointerMove(pointerEv(400 + i * 48, 400));
      }
      advance(5);
      sprite.onPointerUp(pointerEv(640, 400, 0));
      expect(posted.some(([type]) => type === 'throw-start')).toBe(true);

      // Stop throw, disable drag-throw via runtime command
      sprite.stopThrow();
      posted.length = 0;
      sprite.dispatch({ t: 'throw-sensitivity', sensitivity: 0 });

      // Same fast flick now sets down gently without throwing
      sprite.onPointerDown(pointerEv(400, 400));
      for (let i = 1; i <= 5; i++) {
        advance(20);
        sprite.onPointerMove(pointerEv(400 + i * 48, 400));
      }
      advance(5);
      sprite.onPointerUp(pointerEv(640, 400, 0));
      expect(posted.some(([type]) => type === 'throw-start')).toBe(false);

      // Programmatic throwAt() still works even when drag-throw is disabled
      sprite.throwWith(0, 1);
      expect(posted.some(([type]) => type === 'throw-start')).toBe(true);
    } finally {
      env.restore();
    }
  });

  test('rapid consecutive drags do not accidentally arm slingshot, and waking from sleep does not arm slingshot', () => {
    const env = createSpriteEnv(1);
    try {
      const { sprite, posted, advance } = env;
      // Drag 1 (short drag < 200ms)
      sprite.onPointerDown(pointerEv(400, 400));
      advance(20);
      sprite.onPointerMove(pointerEv(420, 400));
      advance(20);
      sprite.onPointerUp(pointerEv(420, 400, 0));
      posted.length = 0;

      // Immediately grab again within 100ms and move 100px briskly (700 px/s, NOT a flick, NOT slingshot!)
      advance(100);
      sprite.onPointerDown(pointerEv(420, 400));
      for (let i = 1; i <= 5; i++) {
        advance(25);
        sprite.onPointerMove(pointerEv(420 + i * 20, 400));
      }
      advance(10);
      sprite.onPointerUp(pointerEv(520, 400, 0));
      expect(posted.some(([type]) => type === 'throw-start')).toBe(false);

      // Clicking a sleeping pet to wake it must not arm slingshot
      sprite.setSleep({ sleeping: true, start: 's', loop: 'l', end: 'e' });
      sprite.onPointerDown(pointerEv(500, 400));
      advance(40);
      sprite.onPointerUp(pointerEv(500, 400, 0));
      sprite.onClick({ clientX: 50, clientY: 50, button: 0 } as MouseEvent);
      sprite.sleeping = false;
      posted.length = 0;

      advance(80);
      sprite.onPointerDown(pointerEv(500, 400));
      advance(30);
      sprite.onPointerMove(pointerEv(600, 400)); // single fast move but only 1 move sample & pre-drag
      advance(100);
      sprite.onPointerUp(pointerEv(600, 400, 0));
      expect(posted.some(([type]) => type === 'throw-start')).toBe(false);
    } finally {
      env.restore();
    }
  });

  test('intentional double-click-and-pull slingshot requires minimum pull distance and works when pulled far enough', () => {
    const env = createSpriteEnv(1);
    try {
      const { sprite, posted, advance } = env;
      // First click (clean, short)
      sprite.onPointerDown(pointerEv(500, 400));
      advance(40);
      sprite.onPointerUp(pointerEv(500, 400, 0));
      posted.length = 0;

      // Second press within 200ms with tiny 15px pull -> below minSlingDist (~58px) -> no throw
      advance(80);
      sprite.onPointerDown(pointerEv(500, 400));
      advance(20);
      sprite.onPointerMove(pointerEv(515, 400));
      sprite.pos = { x: sprite.pos!.x + 15, y: sprite.pos!.y };
      advance(20);
      sprite.onPointerUp(pointerEv(515, 400, 0));
      expect(posted.some(([type]) => type === 'throw-start')).toBe(false);

      // Intentional double-click + pull 140px -> triggers slingshot throw
      advance(250);
      sprite.onPointerDown(pointerEv(500, 400));
      advance(40);
      sprite.onPointerUp(pointerEv(500, 400, 0));
      posted.length = 0;

      advance(80);
      sprite.onPointerDown(pointerEv(500, 400));
      advance(30);
      sprite.onPointerMove(pointerEv(640, 400));
      sprite.pos = { x: sprite.pos!.x + 140, y: sprite.pos!.y };
      advance(30);
      sprite.onPointerUp(pointerEv(640, 400, 0));
      expect(posted.some(([type]) => type === 'throw-start')).toBe(true);
    } finally {
      env.restore();
    }
  });

  test('normal human brisk drag, brief pause before release, and pointercancel never drift/throw', () => {
    const env = createSpriteEnv(1);
    try {
      const { sprite, posted, advance } = env;

      // 1. Brisk normal drag (1350 px/s, 10ms release) -> sets down cleanly, zero throw
      sprite.onPointerDown(pointerEv(400, 400));
      for (let i = 1; i <= 5; i++) {
        advance(20);
        sprite.onPointerMove(pointerEv(400 + i * 27, 400));
      }
      advance(10);
      sprite.onPointerUp(pointerEv(535, 400, 0));
      expect(posted.some(([type]) => type === 'throw-start')).toBe(false);
      expect(sprite.pos).toEqual({ x: 735, y: 400 });

      // 2. Fast drag (2100 px/s) followed by 25ms pause before release -> does NOT throw (idleBeforeUpMs preserved)
      posted.length = 0;
      advance(200);
      sprite.onPointerDown(pointerEv(535, 400));
      for (let i = 1; i <= 4; i++) {
        advance(16);
        sprite.onPointerMove(pointerEv(535 + i * 34, 400));
      }
      advance(25);
      sprite.onPointerUp(pointerEv(671, 400, 0));
      expect(posted.some(([type]) => type === 'throw-start')).toBe(false);
      expect(sprite.pos).toEqual({ x: 871, y: 400 });

      // 3. pointercancel right after fast flick sets down cleanly without throwing
      posted.length = 0;
      advance(200);
      sprite.onPointerDown(pointerEv(671, 400));
      for (let i = 1; i <= 5; i++) {
        advance(16);
        sprite.onPointerMove(pointerEv(671 + i * 50, 400));
      }
      advance(2);
      sprite.onPointerUp(pointerEv(921, 400, 0), true);
      expect(posted.some(([type]) => type === 'throw-start')).toBe(false);
    } finally {
      env.restore();
    }
  });
});
