import { describe, expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import { Pet } from '../src/host/pet.js';
import { PetWindow } from '../src/host/pet-window.js';
import { PetSprite } from '../src/renderer/sprite.js';
import { DEFAULT_HIT_BOX, DEFAULT_PHYSICS } from '../src/shared/constants.js';
import { minWindowTopY, clampBoxToRegion, throwBoundsIn, throwSpace } from '../src/shared/physics.js';
import { anchorPixel } from '../src/shared/motion.js';
import type { RendererConfig } from '../src/shared/types.js';

const singleMonitor = [
  { name: 'Primary', scaleFactor: 1, position: { x: 0, y: 0 }, size: { width: 1920, height: 1080 } },
];

function createSpriteEnv() {
  const posted: Array<[string, Record<string, unknown>]> = [];
  let nowMs = 10000;
  const rafQueue: Array<(t: number) => void> = [];
  let blurHandler: (() => void) | null = null;
  const winState = {
    innerWidth: 840,
    innerHeight: 676,
    devicePixelRatio: 1,
    screenX: 890,
    screenY: 390,
    screen: { width: 1920, height: 1080, availWidth: 1920, availHeight: 1008, availLeft: 0, availTop: 0 },
  };

  class FakeElement {
    id = '';
    className = '';
    private ownText = '';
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
    releasePointerCapture() {}
    addEventListener(type: string, fn: (e: unknown) => void) {
      const arr = this.listeners.get(type) ?? [];
      arr.push(fn);
      this.listeners.set(type, arr);
    }
    getBoundingClientRect() {
      return { x: 340, y: 260, left: 340, top: 260, right: 500, bottom: 410, width: 160, height: 150 };
    }
    contains(other: unknown): boolean {
      return other === this || this.children.some((c) => c.contains(other));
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
    ...winState,
    location: { href: 'pet://localhost/index.html' },
    addEventListener(type: string, fn: () => void) {
      if (type === 'blur') blurHandler = fn;
    },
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
      id: 'sync-test',
      name: 'SyncTest',
      size: 420,
      assetsDir: '/nonexistent',
      animations: {
        idle: ['idle'],
        drag: ['drag'],
        moves: { default: { minDist: 80, maxDist: 200, margin: 24, leadSec: 0.4, tailSec: 0.4 }, actions: [{ name: '走路' }] },
      },
      menu: [
        { id: 'home', label: '回到初始位置' },
        { id: 'sing', label: '哼歌摇摆' },
      ],
    },
    { monitors: singleMonitor, platform: 'win32' },
  );
  const config: RendererConfig = { ...pet.renderer, animationWeights: { idle: 0, turn: 0, move: 100 } };
  const sprite = new PetSprite(config);
  sprite.pos = { x: 1100, y: 600 };

  return {
    sprite,
    posted,
    winState,
    setScreenOrigin(x: number, y: number) {
      winState.screenX = x;
      winState.screenY = y;
      ((globalThis as Record<string, unknown>).window as Record<string, unknown>).screenX = x;
      ((globalThis as Record<string, unknown>).window as Record<string, unknown>).screenY = y;
    },
    triggerBlur: () => blurHandler?.(),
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

function pointerEv(screenX: number, screenY: number, button = 0, buttons = 1): PointerEvent {
  return { button, buttons, screenX, screenY, clientX: 420, clientY: 356, pointerId: 1 } as unknown as PointerEvent;
}

describe('Right-click menu + drag release stability', () => {
  test('dismissing open context menu by clicking pet does NOT arm slingshot or flicker busy', () => {
    const env = createSpriteEnv();
    try {
      const { sprite, posted, advance, triggerBlur } = env;
      sprite.setMenuItems([
        { id: 'home', label: '回到初始位置' },
        { id: 'feed', label: '投喂小鱼干' },
      ]);
      sprite.onContextMenu({ clientX: 420, clientY: 150, preventDefault() {} } as unknown as MouseEvent);
      expect(sprite['menuOpen']).toBe(true);

      // 1. Clicking pet body while menu is open closes menu, keeps set-busy=true without false flicker,
      //    and does NOT arm slingshot on pointerup.
      posted.length = 0;
      sprite.onPointerDown(pointerEv(1310, 656, 0, 1));
      expect(sprite['menuOpen']).toBe(false);
      const busyEvents = posted.filter(([t]) => t === 'set-busy').map(([, p]) => p.busy);
      expect(busyEvents).toEqual([]); // busy stayed true seamlessly!

      advance(40);
      sprite.onPointerUp(pointerEv(1310, 656, 0, 0));
      expect(posted.some(([t, p]) => t === 'set-busy' && p.busy === false)).toBe(true);
      expect(sprite['lastPressAt']).toBe(-Infinity); // slingshot NOT armed!

      // 2. Immediately dragging 80ms later MUST be a normal drag, never a slingshot throw!
      posted.length = 0;
      advance(80);
      env.setScreenOrigin(890, 594);
      sprite.onPointerDown(pointerEv(1310, 656, 0, 1));
      for (let i = 1; i <= 6; i++) {
        advance(25);
        sprite.onPointerMove(pointerEv(1310 + i * 25, 656, -1, 1));
        env.flushRaf(1, 16);
      }
      advance(30);
      sprite.onPointerUp(pointerEv(1460, 656, 0, 0));
      expect(posted.some(([t]) => t === 'throw-start')).toBe(false);
      expect(sprite.pos).toEqual({ x: 1250, y: 600 });

      // 3. Direct drag while menu is open also keeps busy seamless and lands cleanly without throw
      advance(200);
      env.setScreenOrigin(1040, 594);
      sprite.onContextMenu({ clientX: 420, clientY: 150, preventDefault() {} } as unknown as MouseEvent);
      expect(sprite['menuOpen']).toBe(true);
      posted.length = 0;
      sprite.onPointerDown(pointerEv(1460, 656, 0, 1));
      expect(posted.filter(([t]) => t === 'set-busy').map(([, p]) => p.busy)).toEqual([]);
      for (let i = 1; i <= 6; i++) {
        advance(25);
        sprite.onPointerMove(pointerEv(1460 - i * 25, 656, -1, 1));
        env.flushRaf(1, 16);
      }
      advance(30);
      sprite.onPointerUp(pointerEv(1310, 656, 0, 0));
      expect(posted.some(([t]) => t === 'throw-start')).toBe(false);
      expect(sprite.pos).toEqual({ x: 1100, y: 600 });

      // Clean blur closes cleanly
      sprite.onContextMenu({ clientX: 420, clientY: 150, preventDefault() {} } as unknown as MouseEvent);
      triggerBlur();
      expect(sprite['menuOpen']).toBe(false);
    } finally {
      env.restore();
    }
  });

  test('opening menu stops active wander, playIdle never walks while menu open, and play() without move stops wander', () => {
    const env = createSpriteEnv();
    try {
      const { sprite } = env;
      sprite.setMenuItems([{ id: 'home', label: '回到初始位置' }]);
      // Start a wander move
      const started = sprite.tryMove('走路');
      expect(started).toBe('走路');
      expect(sprite['pendingMove']).not.toBeNull();

      // Opening right-click menu immediately stops wander
      sprite.openMenu(420, 150);
      expect(sprite['pendingMove']).toBeNull();
      expect(sprite['menuOpen']).toBe(true);

      // playIdle() while menu is open must NEVER start a wander move (even with move weight=100)
      sprite['pendingMove'] = null;
      sprite['playIdle']();
      expect(sprite['pendingMove']).toBeNull();
      expect(sprite['moveRef']).toBe(0);

      // Closing menu, starting wander, then dispatching play('sing') without move stops wander
      sprite.closeMenu();
      sprite.tryMove('走路');
      expect(sprite['pendingMove']).not.toBeNull();
      sprite.dispatch({ t: 'play', name: 'idle' });
      expect(sprite['pendingMove']).toBeNull();
    } finally {
      env.restore();
    }
  });

  test('reconciles stale sprite.pos with live window.screenX/Y on pointerdown while protecting fresh goHome()', () => {
    const env = createSpriteEnv();
    try {
      const { sprite, setScreenOrigin, advance } = env;
      // Cached sprite.pos drifted to (1100, 600) (winPos 890, 390), but real window actually sits at (960, 460) (winPos 750, 250)
      sprite.pos = { x: 1100, y: 600 };
      setScreenOrigin(750, 250);
      // Advance past lastMoveSentAt guard
      advance(300);

      sprite.onPointerDown(pointerEv(1170, 666, 0, 1));
      // Reconciled to real window box pos (750+210=960, 250+6=256) so zero-jump drag starts from (960, 256)!
      expect(sprite.pos).toEqual({ x: 960, y: 256 });

      // By contrast, right after goHome() / sendBounds(), native SetWindowPos is in flight -> screenX/Y stale must NOT revert pos!
      sprite.goHome();
      const homePos = { ...sprite.pos! };
      setScreenOrigin(100, 100); // stale pre-move screenX/Y
      advance(20); // within 120ms settle window
      sprite.onPointerUp(pointerEv(1170, 816, 0, 0));
      sprite.onPointerDown(pointerEv(1170, 816, 0, 1));
      expect(sprite.pos).toEqual(homePos);
    } finally {
      env.restore();
    }
  });

  test('window-pos arriving during pre-move press updates drag start position instead of being dropped', () => {
    const env = createSpriteEnv();
    try {
      const { sprite, setScreenOrigin, advance } = env;
      advance(300);
      setScreenOrigin(790, 290); // corresponds to box (1000, 500)
      sprite.pos = { x: 1000, y: 500 };
      sprite.onPointerDown(pointerEv(1210, 756, 0, 1));
      expect(sprite['dragState'].petX).toBe(1000);

      // OS sends a genuine clamp window-pos BEFORE pointer moved past drag threshold
      sprite.dispatch({ t: 'window-pos', x: 1040, y: 520 });
      expect(sprite.pos).toEqual({ x: 1040, y: 520 });
      expect(sprite['dragState'].petX).toBe(1040);
      expect(sprite['dragState'].petY).toBe(520);
    } finally {
      env.restore();
    }
  });
});

describe('PetWindow stale WM_MOVE and click-through auto stability', () => {
  function createMockPetWindow(clickThrough: 'auto' | false | true = 'auto') {
    const emitter = new EventEmitter();
    const origEmit = emitter.emit.bind(emitter);
    const ignoreCalls: boolean[] = [];
    const dispatched: string[] = [];
    let winPos = { x: 890, y: 390 };
    let cursorPos = { x: 400, y: 200 };

    const fakeWebview = {
      setBackgroundColor() {},
      onIpcMessage() {},
      evaluateScript(s: string) {
        dispatched.push(s);
      },
      dispose() {},
    };

    const fakeWin = {
      setSkipTaskbar() {},
      setHasShadow() {},
      registerProtocol() {},
      createWebview: () => fakeWebview,
      getNativeHandle: () => 12345n,
      on: (ev: string, fn: (...args: unknown[]) => void) => {
        emitter.on(ev, fn);
        return fakeWin;
      },
      setPosition(x: number, y: number) {
        winPos = { x, y };
      },
      getPosition: () => ({ ...winPos }),
      getCursorPosition: () => ({ ...cursorPos }),
      setIgnoreCursorEvents(v: boolean) {
        ignoreCalls.push(v);
      },
      getPrimaryMonitor: () => singleMonitor[0],
      getAvailableMonitors: () => singleMonitor,
      getSize: () => ({ width: 840, height: 676 }),
    };

    const fakeApp = {
      createBrowserWindow: () => fakeWin,
    } as unknown as import('@webviewjs/webview').Application;

    const pet = new Pet(
      {
        id: 'pw-test',
        size: 420,
        assetsDir: '/nonexistent',
        animations: { idle: ['idle'] },
        clickThrough,
      },
      { monitors: singleMonitor, platform: 'linux' },
    );

    const pw = new PetWindow(
      fakeApp,
      {
        config: pet.renderer,
        metrics: pet.metrics,
        assets: { assetsDir: '/nonexistent', fontFile: null, config: () => pet.renderer, platform: 'linux', animationFormat: 'auto' },
        title: 'PW',
        x: 1100,
        y: 600,
        devtools: false,
        taskbarWatchdog: false,
        topmostWatchdog: false,
        alwaysOnTop: true,
        clickThrough,
        platform: 'linux',
        hoverReleaseMs: 40,
      },
      {
        onReady() {},
        onEvent() {},
        onClose() {},
      },
    );

    // Mark ready so window-pos dispatches immediately
    pw['ready'] = true;
    return {
      pw,
      emitMove(e: { x: number; y: number }) {
        origEmit('move', e);
      },
      ignoreCalls,
      dispatched,
      setCursor(x: number, y: number) {
        cursorPos = { x, y };
      },
      setNativePos(x: number, y: number) {
        winPos = { x, y };
      },
      destroy() {
        pw.dispose();
      },
    };
  }

  test('ignores stale queued WM_MOVE from earlier drag frame but still syncs genuine OS clamps', () => {
    const ctx = createMockPetWindow('auto');
    try {
      const { pw, emitMove, dispatched } = ctx;
      // Simulate rapid drag: (890, 390) -> (950, 350) -> (1020, 310)
      pw['handleIpc']({ body: Buffer.from(JSON.stringify(['move-window', { x: 950, y: 350 }])) });
      pw['handleIpc']({ body: Buffer.from(JSON.stringify(['move-window', { x: 1020, y: 310 }])) });
      dispatched.length = 0;

      // Stale WM_MOVE for earlier frame (950, 350) arrives AFTER we already requested (1020, 310)
      ctx.setNativePos(950, 350);
      emitMove({ x: 950, y: 350 });
      expect(pw.winX).toBe(1020);
      expect(pw.winY).toBe(310);
      expect(dispatched.length).toBe(0); // did NOT dispatch stale window-pos!

      // Genuine OS clamp to an unrequested position (1000, 0) MUST sync back to renderer!
      ctx.setNativePos(1000, 0);
      emitMove({ x: 1000, y: 0 });
      expect(pw.winX).toBe(1000);
      expect(pw.winY).toBe(0);
      expect(pw.boxX).toBe(1000 + pw['opts'].metrics.marginL);
      expect(pw.boxY).toBe(0 + pw['opts'].metrics.marginT);
      expect(dispatched.some((s) => s.includes('window-pos'))).toBe(true);
    } finally {
      ctx.destroy();
    }
  });

  test('auto click-through uses live native window position and hysteresis around hitRect', () => {
    const ctx = createMockPetWindow('auto');
    try {
      const { pw, ignoreCalls, setCursor, setNativePos } = ctx;
      // Native window was shifted externally to (700, 300) without firing move event yet
      setNativePos(700, 300);
      const r = pw['opts'].metrics.hitRect;
      // Place cursor inside shifted hitRect
      setCursor(700 + r.x + r.w / 2, 300 + r.y + r.h / 2);
      pw['evaluateInteractive'](true);
      expect(pw['interactive']).toBe(true);
      expect(ignoreCalls.at(-1)).toBe(false);

      // Cursor nudges 6px outside hitRect, still within 12px hysteresis -> stays interactive (no WS_EX_TRANSPARENT flip!)
      setCursor(700 + r.x - 6, 300 + r.y + r.h / 2);
      pw['evaluateInteractive']();
      expect(pw['interactive']).toBe(true);
    } finally {
      ctx.destroy();
    }
  });

  test('Windows top-edge stability: compact marginT + allowNegativeWinY prevents winY <= 0 snapping', () => {
    const areas = [{ x: 0, y: 32, width: 2560, height: 1336 }];
    const panels = [{ x: 0, y: 0, width: 2560, height: 1440 }];
    const marginT = 6;

    // 1. minWindowTopY returns area.y (32) when a top bar inset exists, and panel.y+2 (2) when none exists
    expect(minWindowTopY(areas[0]!, panels[0]!)).toBe(32);
    expect(minWindowTopY({ x: 0, y: 0, width: 1920, height: 1080 }, { x: 0, y: 0, width: 1920, height: 1080 })).toBe(2);

    // 2. clampBoxToRegion with allowNegativeWinY=true keeps winY = boxY - marginT >= 32 (never <= 0!)
    const clampedTop = clampBoxToRegion({
      areas,
      panels,
      x: 1200,
      y: -200,
      size: 420,
      sideAllow: 131.25,
      topAllow: 52.5,
      marginT,
      allowNegativeWinY: true,
      allowCross: true,
      pointer: { x: 1410, y: 60 },
    });
    expect(clampedTop.y).toBe(32 + marginT); // 38
    expect(clampedTop.y - marginT).toBe(32); // winY === 32, strictly >= MyDock top bar!
    expect(clampedTop.y - marginT).toBeGreaterThan(0);

    // 3. throwBoundsIn & throwSpace ceiling bounce respect the same safe minY on Windows
    const bounds = throwBoundsIn(areas[0]!, 420, 131.25, 52.5, {
      allowNegativeWinY: true,
      marginT,
      panel: panels[0]!,
    });
    expect(bounds.minY).toBe(38);
    const sp = throwSpace({ areas, panels, size: 420, sideAllow: 131.25, topAllow: 52.5, marginT, allowNegativeWinY: true });
    expect(sp.bounds[0]!.minY).toBe(38);

    // 4. anchorPixel for top-left / top-right on Windows also respects minWinY + marginT
    const anchorTL = anchorPixel({
      corner: 'top-left',
      marginX: 24,
      marginY: 24,
      size: 420,
      W: 2560,
      H: 1336,
      area: areas[0]!,
      topAllow: 52.5,
      allowNegativeWinY: true,
      marginT,
      panel: panels[0]!,
    });
    expect(anchorTL.y - marginT).toBeGreaterThanOrEqual(32);

    // 5. Pet on platform='win32' uses compact marginT and allowNegativeWinY=true, whereas darwin keeps full marginT & allowNegativeWinY=false
    const petWin = new Pet(
      { id: 'w1', size: 420, assetsDir: '/x', animations: { idle: ['i'] } },
      { monitors: [{ name: 'P', scaleFactor: 1, position: { x: 0, y: 0 }, size: { width: 2560, height: 1440 }, insets: { left: 0, top: 32, right: 0, bottom: 72 } }], platform: 'win32' },
    );
    expect(petWin.metrics.marginT).toBeLessThanOrEqual(10);
    expect(petWin.renderer.window.allowNegativeWinY).toBe(true);
    expect(petWin.renderer.window.marginT).toBe(petWin.metrics.marginT);

    const petMac = new Pet(
      { id: 'm1', size: 420, assetsDir: '/x', animations: { idle: ['i'] } },
      { monitors: [{ name: 'P', scaleFactor: 1, position: { x: 0, y: 0 }, size: { width: 1920, height: 1080 } }], platform: 'darwin' },
    );
    expect(petMac.metrics.marginT).toBe(210);
    expect(petMac.renderer.window.allowNegativeWinY).toBe(false);

    // 6. PetWindow on win32 clamps move-window so winY never drops below area.y (32)
    const emitter = new EventEmitter();
    const origEmit = emitter.emit.bind(emitter);
    let requestedY = 0;
    const fakeWebview = { setBackgroundColor() {}, onIpcMessage() {}, evaluateScript() {}, dispose() {} };
    const fakeWin = {
      setSkipTaskbar() {},
      setHasShadow() {},
      registerProtocol() {},
      createWebview: () => fakeWebview,
      getNativeHandle: () => 1n,
      on(ev: string, fn: (...args: unknown[]) => void) { emitter.on(ev, fn); return fakeWin; },
      setPosition(_x: number, y: number) { requestedY = y; },
      getPosition: () => ({ x: 990, y: requestedY }),
      getCursorPosition: () => ({ x: 400, y: 200 }),
      setIgnoreCursorEvents() {},
      getPrimaryMonitor: () => ({ scaleFactor: 1, position: { x: 0, y: 0 }, size: { width: 2560, height: 1440 } }),
      getAvailableMonitors: () => [{ scaleFactor: 1, position: { x: 0, y: 0 }, size: { width: 2560, height: 1440 } }],
      getSize: () => ({ width: 840, height: 472 }),
    };
    const petWinMon = new Pet(
      { id: 'w2', size: 420, assetsDir: '/x', animations: { idle: ['i'] } },
      { monitors: [{ name: 'P', scaleFactor: 1, position: { x: 0, y: 0 }, size: { width: 2560, height: 1440 }, insets: { left: 0, top: 32, right: 0, bottom: 72 } }], platform: 'win32' },
    );
    const pwWin = new PetWindow(
      { createBrowserWindow: () => fakeWin } as unknown as import('@webviewjs/webview').Application,
      {
        config: petWinMon.renderer,
        metrics: petWinMon.metrics,
        assets: { assetsDir: '/x', fontFile: null, config: () => petWinMon.renderer, platform: 'win32', animationFormat: 'auto' },
        title: 'W',
        x: 1200,
        y: 600,
        devtools: false,
        taskbarWatchdog: false,
        topmostWatchdog: false,
        alwaysOnTop: true,
        clickThrough: false,
        platform: 'win32',
        hoverReleaseMs: 40,
      },
      { onReady() {}, onEvent() {}, onClose() {} },
    );
    try {
      pwWin['handleIpc']({ body: Buffer.from(JSON.stringify(['move-window', { x: 990, y: -230 }])) });
      expect(requestedY).toBe(32);
      expect(pwWin.winY).toBe(32);
      expect(pwWin.boxY).toBe(32 + petWinMon.metrics.marginT);
      void origEmit;
    } finally {
      pwWin.dispose();
    }
  });

  test('Windows compact marginT speech bubble flips below at top/middle and compact-above at bottom', () => {
    const env = createSpriteEnv();
    try {
      const { sprite } = env;
      // Configure sprite as Windows pet with compact marginT=6, allowNegativeWinY=true, work area (0,32)-(2560,1368)
      sprite.config.platform = 'win32';
      sprite.config.window = { ...sprite.config.window, marginT: 6, allowNegativeWinY: true, width: 840, height: 472, bottomPad: 20, topAllow: 52 };
      sprite.config.geometry = {
        areas: [{ x: 0, y: 32, width: 2560, height: 1336 }],
        panels: [{ x: 0, y: 0, width: 2560, height: 1440 }],
        hull: { x: 0, y: 32, width: 2560, height: 1336 },
      };
      sprite['recomputeLayoutMetrics']();
      sprite['applyLayout']();

      const bubble = (globalThis as Record<string, unknown>).document as {
        getElementById(id: string): { classList: { contains(c: string): boolean } };
      };
      const bubbleEl = bubble.getElementById('pet-bubble');

      // Near top edge (winY = 32, boxY = 38) -> bubble flips below pet
      sprite['updateBubblePlacement'](1200, 38);
      expect(bubbleEl.classList.contains('is-below')).toBe(true);
      expect(bubbleEl.classList.contains('is-compact-above')).toBe(false);

      // Middle of screen (boxY = 600, winBottom = 1068 < 1368) -> bubble flips below pet
      sprite['updateBubblePlacement'](1200, 600);
      expect(bubbleEl.classList.contains('is-below')).toBe(true);
      expect(bubbleEl.classList.contains('is-compact-above')).toBe(false);

      // Very bottom of screen (boxY = 1132, winBottom = 1368, right on taskbar) -> compact-above (not clipped by taskbar or top!)
      sprite['updateBubblePlacement'](1200, 1132);
      expect(bubbleEl.classList.contains('is-below')).toBe(false);
      expect(bubbleEl.classList.contains('is-compact-above')).toBe(true);
    } finally {
      env.restore();
    }
  });
});
