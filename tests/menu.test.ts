import { describe, expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import { PetApp } from '../src/host/app.js';
import { Pet } from '../src/host/pet.js';
import type { PetWindow } from '../src/host/pet-window.js';
import type { HostCommand, MenuItemSpec } from '../src/shared/types.js';
import { PetSprite } from '../src/renderer/sprite.js';
import { DEFAULT_PHYSICS, DEFAULT_HIT_BOX } from '../src/shared/constants.js';
import { computeVisibleWindowBounds, resolveMenuPosition, resolveSubmenuPosition } from '../src/shared/motion.js';

const monitors = [
  { name: 'Primary', scaleFactor: 1, position: { x: 0, y: 0 }, size: { width: 1920, height: 1080 } },
];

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

// Minimal DOM shim for testing PetSprite menu logic directly in bun:test
function createFakeDom() {
  const posted: string[] = [];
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
    appendChild(child: FakeElement) {
      child.parentElement = this;
      this.children.push(child);
      return child;
    }
    remove() {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      if (idx >= 0) this.parentElement.children.splice(idx, 1);
      this.parentElement = null;
    }
    addEventListener(type: string, fn: (e: unknown) => void) {
      const arr = this.listeners.get(type) ?? [];
      arr.push(fn);
      this.listeners.set(type, arr);
    }
    dispatchEvent(ev: { type: string; [k: string]: unknown }) {
      for (const fn of this.listeners.get(ev.type) ?? []) fn(ev);
    }
    getBoundingClientRect() {
      return { x: 10, y: 10, left: 10, top: 10, right: 170, bottom: 130, width: 160, height: 120 };
    }
    contains(other: unknown): boolean {
      return other === this || this.children.some((c) => c.contains(other));
    }
    querySelectorAll(selector: string): FakeElement[] {
      const results: FakeElement[] = [];
      const match = (el: FakeElement) => {
        if (selector.startsWith('#')) {
          const [id, cls] = selector.slice(1).split('.');
          return el.id === id && (!cls || el.classList.contains(cls));
        }
        if (selector.startsWith('.')) {
          const [cls, cls2] = selector.slice(1).split('.');
          return el.classList.contains(cls!) && (!cls2 || el.classList.contains(cls2));
        }
        return false;
      };
      const walk = (el: FakeElement) => {
        if (match(el)) results.push(el);
        for (const c of el.children) walk(c);
      };
      walk(this);
      return results;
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
  (globalThis as Record<string, unknown>).document = {
    body,
    readyState: 'complete',
    getElementById: (id: string) => byId[id] ?? null,
    createElement: (tag: string) => new FakeElement(tag.toUpperCase()),
    querySelectorAll: (sel: string) => body.querySelectorAll(sel),
  };
  (globalThis as Record<string, unknown>).window = {
    innerWidth: 520,
    innerHeight: 418,
    devicePixelRatio: 1,
    addEventListener() {},
    matchMedia: () => ({ matches: false }),
    ipc: {
      postMessage: (msg: string) => posted.push(msg),
    },
  };

  return {
    body,
    menu,
    hit,
    posted,
    restore() {
      (globalThis as Record<string, unknown>).document = prevDoc;
      (globalThis as Record<string, unknown>).window = prevWin;
    },
  };
}

function makeSpriteConfig() {
  return {
    petId: 'menu-test',
    petName: 'Menu Test',
    size: 260,
    physics: DEFAULT_PHYSICS,
    assetBase: 'anim/',
    animations: {
      idle: ['待机呼吸'],
      categories: [{ id: '小动作', weight: 30, actions: ['哼歌摇摆', '伸懒腰'] }],
      moves: { default: { minDist: 40, maxDist: 120, margin: 12, leadSec: 0.4, tailSec: 0.4 }, actions: [{ name: '走路' }] },
      sleep: [{ start: ['睡'], loop: ['睡循环'], end: ['醒'] }],
    },
    animationWeights: { idle: 100, turn: 0, move: 0 },
    hitBox: DEFAULT_HIT_BOX,
    font: { family: 'sans-serif', size: 15, file: null },
    fixed: true,
    clickSound: null,
    bubble: { durationMs: 4000, maxWidthRatio: 1.2 },
    sleepTexts: {},
    window: { width: 520, height: 418, marginL: 130, marginT: 120, marginR: 130, marginB: 130, bottomPad: 16, topAllow: 41 },
    home: { x: 100, y: 100 },
    geometry: {
      areas: [{ x: 0, y: 0, width: 1920, height: 1080 }],
      panels: [{ x: 0, y: 0, width: 1920, height: 1080 }],
      hull: { x: 0, y: 0, width: 1920, height: 1080 },
    },
    hoverReleaseMs: 400,
  };
}

describe('Empty-by-default context menu and caller-specified menu API', () => {
  test('defaults to empty menu even when sleep, categories, and moves are configured', () => {
    const pet = new Pet(
      {
        id: 'm1',
        assetsDir: '/nonexistent',
        animations: {
          idle: ['待机呼吸'],
          categories: [{ id: '小动作', weight: 30, actions: ['哼歌摇摆'] }],
          moves: { default: { minDist: 80, maxDist: 200, margin: 20, leadSec: 0.5, tailSec: 0.5 }, actions: [{ name: '走路' }] },
          sleep: [{ start: ['睡'], loop: ['睡循环'], end: ['醒'] }],
        },
      },
      { monitors, platform: 'win32' },
    );
    expect(pet.getMenuItems()).toEqual([]);
  });

  test('supports config.menu, app-level default menu, per-pet override, and runtime CRUD', () => {
    const appDefault: MenuItemSpec[] = [{ id: 'hi', label: '打招呼' }];
    const pInherited = new Pet(
      { id: 'm2', assetsDir: '/nonexistent', animations: { idle: ['待机'] } },
      { monitors, platform: 'win32', menu: appDefault },
    );
    expect(pInherited.getMenuItems()).toEqual([{ id: 'hi', label: '打招呼' }]);

    // Explicit empty config.menu overrides app-level menu
    const pEmptyOverride = new Pet(
      { id: 'm3', assetsDir: '/nonexistent', animations: { idle: ['待机'] }, menu: [] },
      { monitors, platform: 'win32', menu: appDefault },
    );
    expect(pEmptyOverride.getMenuItems()).toEqual([]);

    // Per-pet config.menu
    const pCustom = new Pet(
      {
        id: 'm4',
        assetsDir: '/nonexistent',
        animations: { idle: ['待机'] },
        menu: [
          { id: 'sleep', label: '睡觉' },
          { id: '-', label: '' },
          { id: 'feed', label: '投喂', group: '互动' },
        ],
      },
      { monitors, platform: 'win32' },
    );
    expect(pCustom.getMenuItems()).toEqual([
      { id: 'sleep', label: '睡觉' },
      { id: '-', label: '' },
      { id: 'feed', label: '投喂', group: '互动' },
    ]);

    const sent = attachMockWindow(pCustom);
    pCustom.addMenuItem({ id: 'pat', label: '摸摸头', group: '互动' });
    expect(pCustom.getMenuItems().map((i) => i.id)).toEqual(['sleep', '-', 'feed', 'pat']);
    expect(sent.at(-1)).toEqual({
      t: 'menu',
      items: [
        { id: 'sleep', label: '睡觉', group: undefined },
        { id: '-', label: '', group: undefined },
        { id: 'feed', label: '投喂', group: '互动' },
        { id: 'pat', label: '摸摸头', group: '互动' },
      ],
    });

    // Disabled items stay in getMenuItems() but are filtered out of renderer payload
    pCustom.addMenuItem({ id: 'pat', label: '摸摸头', group: '互动', enabled: false });
    expect(pCustom.getMenuItems().find((i) => i.id === 'pat')?.enabled).toBe(false);
    expect((sent.at(-1) as { items: Array<{ id: string }> }).items.map((i) => i.id)).toEqual(['sleep', '-', 'feed']);

    pCustom.removeMenuItem('feed');
    expect(pCustom.getMenuItems().map((i) => i.id)).toEqual(['sleep', '-', 'pat']);

    // getMenuItems returns a defensive copy
    const snapshot = pCustom.getMenuItems();
    snapshot.push({ id: 'injected', label: 'bad' });
    expect(pCustom.getMenuItems().map((i) => i.id)).toEqual(['sleep', '-', 'pat']);
  });

  test('PetSprite opens no menu when empty, emits context-menu, and renders only caller items', () => {
    const dom = createFakeDom();
    try {
      const sprite = new PetSprite(makeSpriteConfig());

      // 1. Right-click with empty menu -> emits context-menu, does NOT open #pet-menu!
      sprite.onContextMenu({
        clientX: 260,
        clientY: 200,
        preventDefault() {},
      } as unknown as MouseEvent);
      expect(sprite['menuOpen']).toBe(false);
      expect(dom.menu.classList.contains('is-open')).toBe(false);
      expect(dom.posted.some((m) => m.includes('"context-menu"'))).toBe(true);

      // 2. Caller supplies menu items (including separator, ungrouped, grouped, and magic-looking id)
      dom.posted.length = 0;
      sprite.setMenuItems([
        { id: '-', label: '' },
        { id: 'sleep', label: '睡觉' },
        { id: '-', label: '' },
        { id: 'action:custom', label: '自定义前缀' },
        { id: 'feed', label: '投喂小鱼干', group: '互动' },
        { id: 'pat', label: '摸摸头', group: '互动' },
        { id: 'solo', label: '单独分组', group: '其他' },
        { id: '-', label: '' },
      ]);
      sprite.onContextMenu({
        clientX: 260,
        clientY: 200,
        preventDefault() {},
      } as unknown as MouseEvent);

      expect(sprite['menuOpen']).toBe(true);
      expect(dom.menu.classList.contains('is-open')).toBe(true);

      // Inspect rendered top-level children: leading/trailing/duplicate separators cleaned, caller order preserved
      const topChildren = dom.menu.children;
      expect(topChildren.map((el) => el.className)).toEqual([
        'pet-menu-item', // 睡觉
        'pet-menu-sep',  // -
        'pet-menu-item', // 自定义前缀
        'pet-menu-item', // 互动 ▸
        'pet-menu-item', // 单独分组 (1 item in group renders flat!)
      ]);
      expect(topChildren[0]!.textContent).toBe('睡觉');
      expect(topChildren[2]!.textContent).toBe('自定义前缀');
      expect(topChildren[3]!.textContent).toBe('互动▸');
      expect(topChildren[4]!.textContent).toBe('单独分组');

      // 3. Clicking an item whose id starts with 'action:' emits menu-click cleanly (not hijacked!)
      dom.posted.length = 0;
      topChildren[2]!.dispatchEvent({ type: 'click', stopPropagation() {} });
      expect(dom.posted.some((m) => m.includes('"menu-click"') && m.includes('"action:custom"'))).toBe(true);
      expect(sprite['menuOpen']).toBe(false);

      // 4. Updating menu to empty while open closes the menu automatically
      sprite.onContextMenu({ clientX: 260, clientY: 200, preventDefault() {} } as unknown as MouseEvent);
      expect(sprite['menuOpen']).toBe(true);
      sprite.setMenuItems([]);
      expect(sprite['menuOpen']).toBe(false);
      expect(dom.menu.classList.contains('is-open')).toBe(false);
    } finally {
      dom.restore();
    }
  });

  test('computeVisibleWindowBounds and resolveMenuPosition flip and clamp inside visible work area', () => {
    // Pet parked in bottom-right corner of 2560x1440 screen with work area (0,32)-(2560,1368)
    // Window is 840x676 at origin (1898, 962) — right edge 2738 and bottom edge 1638 hang off-screen!
    const boundsBR = computeVisibleWindowBounds({
      winOriginX: 1898,
      winOriginY: 962,
      coordScale: 1,
      viewW: 840,
      viewH: 676,
      screenArea: { x: 0, y: 32, width: 2560, height: 1336 },
    });
    expect(boundsBR).toEqual({ left: 0, top: 0, right: 662, bottom: 406 });

    // Right-click near bottom-right of pet (x=500, y=360) with 180x220 menu -> must flip left AND flip above!
    const placedBR = resolveMenuPosition({
      x: 500,
      y: 360,
      menuW: 180,
      menuH: 220,
      bounds: boundsBR,
    });
    expect(placedBR.flippedX).toBe(true);
    expect(placedBR.flippedY).toBe(true);
    expect(placedBR.x).toBe(320); // 500 - 180
    expect(placedBR.y).toBe(140); // 360 - 220
    expect(placedBR.x + 180).toBeLessThanOrEqual(boundsBR.right);
    expect(placedBR.y + 220).toBeLessThanOrEqual(boundsBR.bottom);

    // Top-left corner: window origin (-190, -238), work area (0,32)-(2560,1368), window 840x676
    const boundsTL = computeVisibleWindowBounds({
      winOriginX: -190,
      winOriginY: -238,
      coordScale: 1,
      viewW: 840,
      viewH: 676,
      screenArea: { x: 0, y: 32, width: 2560, height: 1336 },
    });
    expect(boundsTL).toEqual({ left: 190, top: 270, right: 840, bottom: 676 });

    // Clicking near left/top edge of pet -> must clamp strictly inside [boundsTL.left+6, boundsTL.top+6]
    const placedTL = resolveMenuPosition({
      x: 200,
      y: 275,
      menuW: 180,
      menuH: 220,
      bounds: boundsTL,
    });
    expect(placedTL.x).toBeGreaterThanOrEqual(196);
    expect(placedTL.y).toBeGreaterThanOrEqual(276);
    expect(placedTL.x + 180).toBeLessThanOrEqual(boundsTL.right);
    expect(placedTL.y + 220).toBeLessThanOrEqual(boundsTL.bottom);

    // HiDPI coordScale = 2 (logicalSpace=false, dpr=2)
    const boundsHiDpi = computeVisibleWindowBounds({
      winOriginX: 948,
      winOriginY: 481,
      coordScale: 2,
      viewW: 420,
      viewH: 338,
      screenArea: { x: 0, y: 16, width: 1280, height: 668 },
    });
    expect(boundsHiDpi).toEqual({ left: 0, top: 0, right: 166, bottom: 101.5 });
  });

  test('PetSprite readScreenWorkArea detects Windows work area and positionMenuAt respects it', () => {
    const dom = createFakeDom();
    try {
      // Simulate bottom-right pet window hanging off-screen right/bottom
      const prevWin = (globalThis as Record<string, unknown>).window as Record<string, unknown>;
      prevWin.innerWidth = 840;
      prevWin.innerHeight = 676;
      prevWin.screenX = 1898;
      prevWin.screenY = 962;
      prevWin.screen = { width: 2560, height: 1440, availWidth: 2560, availHeight: 1336, availLeft: 0, availTop: 32 };

      const cfg = makeSpriteConfig();
      cfg.size = 420;
      cfg.window = { width: 840, height: 676, marginL: 210, marginT: 210, marginR: 210, marginB: 210, bottomPad: 20, topAllow: 46 };
      cfg.home = { x: 2108, y: 1172 };
      cfg.geometry = {
        areas: [{ x: 0, y: 0, width: 2560, height: 1440 }],
        panels: [{ x: 0, y: 0, width: 2560, height: 1440 }],
        hull: { x: 0, y: 0, width: 2560, height: 1440 },
      };
      const sprite = new PetSprite(cfg);
      sprite.pos = { x: 2108, y: 1172 };
      sprite.setMenuItems([{ id: 'sleep', label: '睡觉' }, { id: 'home', label: '回到初始位置' }]);

      const wa = sprite['readScreenWorkArea']();
      expect(wa).toEqual({ winX: 1898, winY: 962, x: 0, y: 32, width: 2560, height: 1336 });

      // Fake menu box 180x220 inside window of 840x676 where visible bottom is 406
      dom.menu.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, right: 180, bottom: 220, width: 180, height: 220 });
      sprite.openMenu(500, 380);
      const left = parseInt(dom.menu.style.left, 10);
      const top = parseInt(dom.menu.style.top, 10);
      expect(left).toBe(320); // flipped left inside right bound 662
      expect(top).toBe(160); // flipped above inside bottom bound 406
      expect(left + 180).toBeLessThanOrEqual(662);
      expect(top + 220).toBeLessThanOrEqual(406);
    } finally {
      dom.restore();
    }
  });

  test('PetApp.applyScreenWorkArea attaches Windows taskbar inset and adjusts corner home without moving custom-positioned pets', () => {
    // Construct PetApp without initializing native GTK/X11 so this test passes reliably in headless Linux CI.
    const monList = [{ name: 'Primary', scaleFactor: 1, position: { x: 0, y: 0 }, size: { width: 2560, height: 1440 } }];
    const app = Object.create(PetApp.prototype) as PetApp & Record<string, unknown>;
    app.options = { platform: 'win32', taskbarWatchdog: false, topmostWatchdog: false };
    app.emitter = new EventEmitter();
    app.pets = new Map();
    app.pendingPets = [];
    app.collisionCooldown = new Map();
    app.monitorsCache = monList;
    app.primaryIndexCache = 0;
    app.monitorsKey = '';
    app.tray = null;
    app.started = false;
    app.disposed = false;
    app.monitorTimer = null;
    app.utilityWindow = null;

    try {
      const petCorner = app.createPet({
        id: 'br-corner',
        assetsDir: '/nonexistent',
        animations: { idle: ['待机'] },
        size: 400,
        position: { corner: 'bottom-right', marginX: 32, marginY: 32 },
      });
      const petCustom = app.createPet({
        id: 'custom-pos',
        assetsDir: '/nonexistent',
        animations: { idle: ['待机'] },
        size: 400,
        position: { x: 200, y: 200 },
      });

      const beforeCornerHomeY = petCorner.home.y;
      const moves: Array<{ x: number; y: number }> = [];
      const makeWin = (x: number, y: number) =>
        ({
          boxX: x,
          boxY: y,
          moveBoxTo(nx: number, ny: number) {
            this.boxX = nx;
            this.boxY = ny;
            moves.push({ x: nx, y: ny });
          },
          send() {},
          updateGeometry() {},
          dispose() {},
        }) as unknown as PetWindow;

      petCorner.window = makeWin(petCorner.home.x, petCorner.home.y);
      petCustom.window = makeWin(200, 200);

      const mon = app.getMonitors()[0]!;
      const wa = {
        winX: petCorner.home.x - petCorner.metrics.marginL,
        winY: petCorner.home.y - petCorner.metrics.marginT,
        x: mon.position.x,
        y: mon.position.y + 32,
        width: mon.size.width,
        height: mon.size.height - 104, // 32 top + 72 bottom taskbar
      };

      app['applyScreenWorkArea'](petCorner, wa);
      expect(app.getMonitors()[0]!.insets).toEqual({ left: 0, top: 32, right: 0, bottom: 72 });
      // Corner pet moved up cleanly above the 72px bottom taskbar!
      expect(petCorner.home.y).toBeLessThan(beforeCornerHomeY);
      expect(petCorner.home.y + (400 * 9) / 16 + 32).toBeLessThanOrEqual(mon.position.y + mon.size.height - 72 + 1);
      expect(moves.length).toBe(1);

      // Custom-positioned pet keeps its explicit position even after work-area update
      moves.length = 0;
      app['applyScreenWorkArea'](petCustom, { ...wa, winX: 200, winY: 200 });
      expect(petCustom.window!.boxX).toBe(200);
      expect(petCustom.window!.boxY).toBe(200);
      expect(moves.length).toBe(0);
    } finally {
      app.quit();
    }
  });

  test('resolveSubmenuPosition places submenu beside parent menu without stacking in corners', () => {
    // 1. Plenty of room on right -> opens cleanly to the right
    const normal = resolveSubmenuPosition({
      parentRect: { left: 100, top: 100, right: 260, bottom: 250 },
      itemRect: { left: 106, top: 180, right: 254, bottom: 210 },
      subW: 160,
      subH: 150,
      bounds: { left: 0, top: 0, right: 520, bottom: 420 },
    });
    expect(normal.side).toBe('right');
    expect(normal.x).toBe(258); // 260 - 2 bridge
    expect(normal.y).toBe(174); // 180 - 6
    expect(normal.adjustedParentX).toBeUndefined();

    // 2. Extreme bottom-right corner reproduction (exact live failure numbers!):
    // parentRect = [436..610] (w=174), subW = 164, subH = 154, bounds = [0..630, 0..446]
    // Previously landed at x=440 (stacked on top of menu [436..610]!).
    // Now MUST flip cleanly to the LEFT at x=274 (436 - 164 + 2), zero stacking!
    const cornerBR = resolveSubmenuPosition({
      parentRect: { left: 436, top: 226, right: 610, bottom: 375 },
      itemRect: { left: 443, top: 337, right: 603, bottom: 368 },
      subW: 164,
      subH: 154,
      bounds: { left: 0, top: 0, right: 630, bottom: 446 },
    });
    expect(cornerBR.side).toBe('left');
    expect(cornerBR.x).toBe(274); // 436 - 164 + 2
    expect(cornerBR.x + 164).toBeLessThanOrEqual(438); // bridges 2px into parent left edge only
    expect(cornerBR.x).toBeGreaterThanOrEqual(6);
    expect(cornerBR.y + 154).toBeLessThanOrEqual(440);
    expect(cornerBR.y).toBeGreaterThanOrEqual(6);

    // 3. Top-left / bottom-left corner -> parent flush left, right side fits cleanly
    const cornerBL = resolveSubmenuPosition({
      parentRect: { left: 6, top: 200, right: 180, bottom: 350 },
      itemRect: { left: 12, top: 300, right: 174, bottom: 330 },
      subW: 160,
      subH: 150,
      bounds: { left: 0, top: 0, right: 400, bottom: 400 },
    });
    expect(cornerBL.side).toBe('right');
    expect(cornerBL.x).toBe(178);
    expect(cornerBL.x + 160).toBeLessThanOrEqual(394);

    // 4. Tight visible area where parent sits in middle-left, just shy of fitting on left:
    // shifting parent flush right makes room for both side-by-side without stacking!
    const tightShift = resolveSubmenuPosition({
      parentRect: { left: 100, top: 100, right: 255, bottom: 240 }, // w=155
      itemRect: { left: 106, top: 200, right: 249, bottom: 228 },
      subW: 150,
      subH: 130,
      bounds: { left: 0, top: 0, right: 312, bottom: 380 },
    });
    expect(tightShift.side).toBe('left');
    expect(tightShift.adjustedParentX).toBeDefined();
    expect(tightShift.x + 150).toBeLessThanOrEqual(tightShift.adjustedParentX! + 4);
    expect(tightShift.x).toBeGreaterThanOrEqual(4);

    // 5. Very narrow visible area (cannot fit side-by-side at all): falls back ABOVE parent menu without stacking
    const narrow = resolveSubmenuPosition({
      parentRect: { left: 40, top: 120, right: 200, bottom: 260 }, // w=160
      itemRect: { left: 46, top: 220, right: 194, bottom: 250 },
      subW: 150,
      subH: 80,
      bounds: { left: 0, top: 0, right: 210, bottom: 270 },
    });
    expect(narrow.side).toBe('top');
    expect(narrow.y + 80).toBeLessThan(120);
    expect(narrow.y).toBeGreaterThanOrEqual(4);
  });

  test('nested 3-level children menu: host deep clone/filter, avoidRects cascade placement, and PetSprite 3-level open/switch/click', () => {
    // 1. Host deep clone & nested enabled filtering (empty disabled branch pruned from renderer payload)
    const pet = new Pet(
      {
        id: 'm3lvl',
        assetsDir: '/nonexistent',
        animations: { idle: ['待机'] },
        menu: [
          {
            id: 'actions',
            label: '动作',
            children: [
              {
                id: 'cat:small',
                label: '小动作',
                children: [
                  { id: 'sing', label: '哼歌摇摆' },
                  { id: 'disabled-leaf', label: '隐藏', enabled: false },
                ],
              },
              {
                id: 'cat:empty',
                label: '全禁用分支',
                children: [{ id: 'x', label: 'X', enabled: false }],
              },
            ],
          },
        ],
      },
      { monitors, platform: 'win32' },
    );
    const sent = attachMockWindow(pet);
    pet.handleRendererEvent('ready', {});
    expect(sent).toEqual([
      {
        t: 'menu',
        items: [
          {
            id: 'actions',
            label: '动作',
            children: [
              {
                id: 'cat:small',
                label: '小动作',
                children: [{ id: 'sing', label: '哼歌摇摆' }],
              },
            ],
          },
        ],
      },
    ]);
    // Deep copy check
    const copy = pet.getMenuItems();
    copy[0]!.children![0]!.label = 'mutated';
    expect(pet.getMenuItems()[0]!.children![0]!.label).toBe('小动作');

    // 2. resolveSubmenuPosition with avoidRects: Level 3 opened from Level 2 MUST avoid Level 0 on the right!
    // L0=[360..530] (w=170), L1=[200..362] (w=162), bounds=[0..536, 0..420]
    // When placing L2 (w=155) beside L1, right of L1 [360..515] overlaps L0 [360..530] -> must flip LEFT to [47..202]!
    const l0Rect = { left: 360, top: 200, right: 530, bottom: 350 };
    const l1Rect = { left: 200, top: 190, right: 362, bottom: 340 };
    const l2Placed = resolveSubmenuPosition({
      parentRect: l1Rect,
      itemRect: { left: 206, top: 220, right: 356, bottom: 248 },
      subW: 155,
      subH: 120,
      bounds: { left: 0, top: 0, right: 536, bottom: 420 },
      avoidRects: [l0Rect],
    });
    expect(l2Placed.side).toBe('left');
    expect(l2Placed.x).toBe(47); // 200 - 155 + 2
    expect(l2Placed.x + 155).toBeLessThanOrEqual(202);
    expect(l2Placed.x + 155).toBeLessThan(l1Rect.left + 4); // zero stacking on L1
    expect(l2Placed.x + 155).toBeLessThan(l0Rect.left); // zero overlap with L0

    // 3. PetSprite 3-level cascade stack: open L1 -> open L2 -> switch L2 -> click L2 leaf -> all close!
    const dom = createFakeDom();
    try {
      const sprite = new PetSprite(makeSpriteConfig());
      sprite.setMenuItems([
        { id: 'sleep', label: '睡觉' },
        {
          id: 'actions',
          label: '动作',
          children: [
            {
              id: 'cat:small',
              label: '小动作',
              children: [
                { id: 'sing', label: '哼歌摇摆' },
                { id: 'stretch', label: '伸懒腰' },
              ],
            },
            {
              id: 'cat:mood',
              label: '心情',
              children: [{ id: 'think', label: '思考冒泡' }],
            },
            { id: 'walk', label: '走路' },
          ],
        },
      ]);

      // Open Level 1 menu
      sprite.onContextMenu({ clientX: 260, clientY: 200, preventDefault() {} } as unknown as MouseEvent);
      expect(dom.menu.querySelectorAll('.pet-menu-item').length).toBe(2);

      // Hover '动作▸' -> Level 2 opens
      const actionTrigger = dom.menu.children[1]!;
      actionTrigger.dispatchEvent({ type: 'mouseenter' });
      let subs = dom.body.querySelectorAll('.pet-submenu');
      expect(subs.length).toBe(1);
      expect(subs[0]!.children.map((c) => c.textContent)).toEqual(['小动作▸', '心情▸', '走路']);

      // Hover '小动作▸' inside Level 2 -> Level 3 opens while Level 2 STAYS OPEN!
      subs[0]!.children[0]!.dispatchEvent({ type: 'mouseenter' });
      subs = dom.body.querySelectorAll('.pet-submenu');
      expect(subs.length).toBe(2);
      expect(subs[0]!.classList.contains('is-open')).toBe(true);
      expect(subs[1]!.classList.contains('is-open')).toBe(true);
      expect(subs[1]!.children.map((c) => c.textContent)).toEqual(['哼歌摇摆', '伸懒腰']);

      // Hover '心情▸' inside Level 2 -> Level 3 switches to 心情 items, Level 2 STAYS OPEN!
      subs[0]!.children[1]!.dispatchEvent({ type: 'mouseenter' });
      subs = dom.body.querySelectorAll('.pet-submenu');
      expect(subs.length).toBe(2);
      expect(subs[1]!.children.map((c) => c.textContent)).toEqual(['思考冒泡']);

      // Click '思考冒泡' in Level 3 -> emits menu-click('think') and closes all menus!
      dom.posted.length = 0;
      subs[1]!.children[0]!.dispatchEvent({ type: 'click', stopPropagation() {} });
      expect(dom.posted.some((m) => m.includes('"menu-click"') && m.includes('"think"'))).toBe(true);
      expect(sprite['menuOpen']).toBe(false);
      expect(dom.body.querySelectorAll('.pet-submenu').length).toBe(0);

      // Open L1 -> L2 -> L3, then hover leaf '睡觉' in L1 -> closes both L2 and L3!
      sprite.onContextMenu({ clientX: 260, clientY: 200, preventDefault() {} } as unknown as MouseEvent);
      dom.menu.children[1]!.dispatchEvent({ type: 'mouseenter' });
      dom.body.querySelectorAll('.pet-submenu')[0]!.children[0]!.dispatchEvent({ type: 'mouseenter' });
      expect(dom.body.querySelectorAll('.pet-submenu').length).toBe(2);
      dom.menu.children[0]!.dispatchEvent({ type: 'mouseenter' });
      expect(dom.body.querySelectorAll('.pet-submenu').length).toBe(0);
    } finally {
      dom.restore();
    }
  });
});
