import { describe, expect, test } from 'bun:test';
import {
  ClickThroughController,
  isCursorHitInteractiveRegion,
  normalizeClickThroughMode,
  shouldUseCompactWindow,
} from '../src/host/platform/click-through.js';
import { buildMenuNodeTree, normalizeMenuNodesForDisplay } from '../src/core/menu-tree.js';
import { World } from '../src/core/world.js';
import type { MenuItemSpec, MonitorLike } from '../src/types.js';

const singleMonitor: MonitorLike[] = [
  { name: 'Primary', scaleFactor: 1, position: { x: 0, y: 0 }, size: { width: 1920, height: 1080 } },
];

describe('Context menu model & normalization', () => {
  test('defaults to empty menu, supports CRUD & defensive copying, filters disabled branches, cleans separators, and collapses groups >= 2', () => {
    const world = new World({ monitors: singleMonitor, platform: 'win32' });
    const pet = world.addPet(
      {
        id: 'menu-pet',
        assetsDir: '/x',
        animations: { idle: ['idle'], sleep: [{ start: ['s'], loop: ['l'], end: ['e'] }] },
      },
      { platform: 'win32' },
    );
    expect(pet.getMenuItems()).toEqual([]);
    expect(pet.getMenuNodes()).toEqual([]);

    const items: MenuItemSpec[] = [
      { id: '-', label: '' },
      { id: 'sleep', label: '睡觉' },
      { id: '-', label: '' },
      { id: '-', label: '' },
      { id: 'feed', label: '投喂', group: '互动' },
      { id: 'pat', label: '摸摸头', group: '互动' },
      { id: 'solo', label: '单独分组', group: '其他' },
      {
        id: 'actions',
        label: '动作',
        children: [
          {
            id: 'sub',
            label: '三级',
            children: [
              { id: 'a1', label: '动作1' },
              { id: 'hidden', label: '隐藏', enabled: false },
            ],
          },
          { id: 'all-hidden', label: '空分支', children: [{ id: 'x', label: 'X', enabled: false }] },
        ],
      },
      { id: '-', label: '' },
    ];
    pet.setMenuItems(items);

    const nodes = pet.getMenuNodes();
    expect(nodes.map((n) => n.id)).toEqual(['sleep', '-', 'group:互动', 'solo', 'actions']);
    // Single-item group renders flat without 'group:' prefix
    expect(nodes[3]!.label).toBe('单独分组');
    // 2+ item group collapses into submenu
    expect(nodes[2]!.children?.map((c) => c.id)).toEqual(['feed', 'pat']);
    // Arbitrary depth children preserved and disabled items pruned
    expect(nodes[4]!.children?.map((c) => c.id)).toEqual(['sub']);
    expect(nodes[4]!.children![0]!.children?.map((c) => c.id)).toEqual(['a1']);

    // Defensive copy check
    const copy = pet.getMenuItems();
    copy.push({ id: 'bad', label: 'bad' });
    expect(pet.getMenuItems().some((i) => i.id === 'bad')).toBe(false);

    // Runtime add / remove
    pet.addMenuItem({ id: 'home', label: '回家' });
    expect(pet.getMenuItems().map((i) => i.id)).toContain('home');
    pet.removeMenuItem('home');
    expect(pet.getMenuItems().map((i) => i.id)).not.toContain('home');
  });

  test('right-click with empty menu emits context-menu without opening menu; non-empty opens and stops wander', () => {
    const world = new World({ monitors: singleMonitor, platform: 'win32' });
    const pet = world.addPet(
      { id: 'ctx-pet', size: 400, assetsDir: '/x', animations: { idle: ['i'] }, position: { x: 500, y: 400 } },
      { platform: 'win32' },
    );
    const ctx = world.getContext();
    pet.activate(ctx.geometry, ctx.primaryIndex, ctx);

    const events: string[] = [];
    pet.on('context-menu', () => events.push('context-menu'));
    pet.on('menu-click', (e) => events.push('click:' + e.menuId));

    const body = pet.getBodyRect();
    const clickX = (body.left + body.right) / 2;
    const clickY = (body.top + body.bottom) / 2;

    // Empty menu -> emits context-menu, menuOpen stays false
    pet.onContextMenu({ clientX: clickX, clientY: clickY, cssToScreenScale: 1 }, { x: 0, y: 0 });
    expect(events).toEqual(['context-menu']);
    expect(pet.menuOpen).toBe(false);

    // Non-empty menu -> opens and emits menu-click on select
    pet.setMenuItems([{ id: 'greet', label: '打招呼' }]);
    pet.onContextMenu({ clientX: clickX, clientY: clickY, cssToScreenScale: 1 }, { x: 0, y: 0 });
    expect(pet.menuOpen).toBe(true);
    pet.onMenuClick('greet');
    expect(events).toEqual(['context-menu', 'context-menu', 'click:greet']);
    expect(pet.menuOpen).toBe(false);
  });

  test('normalizeMenuNodesForDisplay strips duplicate/edge separators cleanly', () => {
    const nodes = normalizeMenuNodesForDisplay(
      buildMenuNodeTree([
        { id: '-', label: '' },
        { id: 'a', label: 'A' },
        { id: '-', label: '' },
        { id: '-', label: '' },
        { id: 'b', label: 'B' },
        { id: '-', label: '' },
      ]),
    );
    expect(nodes.map((n) => n.id)).toEqual(['a', '-', 'b']);
  });
});

describe('Click-through policy & tight hit-box controller', () => {
  test('normalizes modes and chooses compact fallback for clickThrough: false or Wayland without cursor', () => {
    expect(normalizeClickThroughMode(true)).toBe(true);
    expect(normalizeClickThroughMode(false)).toBe(false);
    expect(normalizeClickThroughMode('auto')).toBe('auto');
    expect(normalizeClickThroughMode(undefined)).toBe('auto');

    expect(shouldUseCompactWindow({ clickThrough: 'auto', platform: 'darwin', isWaylandNoCursor: false })).toBe(false);
    expect(shouldUseCompactWindow({ clickThrough: true, platform: 'win32', isWaylandNoCursor: false })).toBe(false);
    expect(shouldUseCompactWindow({ clickThrough: false, platform: 'darwin', isWaylandNoCursor: false })).toBe(true);
    expect(shouldUseCompactWindow({ clickThrough: 'auto', platform: 'linux', isWaylandNoCursor: true })).toBe(true);
  });

  test('ClickThroughController passes clicks through outside tight body rects and locks interactive on hover/drag/menu', () => {
    let cursor = { x: 10, y: 10 };
    let now = 0;
    const timeouts: Array<{ fn: () => void; at: number }> = [];
    const ignoreCalls: boolean[] = [];

    const bodyRects = [{ left: 500, top: 400, right: 700, bottom: 600 }];
    const ctrl = new ClickThroughController({
      mode: 'auto',
      hoverReleaseMs: 300,
      getCursorPosition: () => cursor,
      getBodyRects: () => bodyRects,
      setIgnoreCursorEvents: (v) => ignoreCalls.push(v),
      setIntervalFn: () => 1 as unknown as ReturnType<typeof setInterval>,
      clearIntervalFn: () => {},
      setTimeoutFn: (fn, ms) => {
        const entry = { fn, at: now + ms };
        timeouts.push(entry);
        return entry as unknown as ReturnType<typeof setTimeout>;
      },
      clearTimeoutFn: (id) => {
        const idx = timeouts.indexOf(id as unknown as { fn: () => void; at: number });
        if (idx >= 0) timeouts.splice(idx, 1);
      },
    });

    ctrl.start();
    // Starts click-through (ignoreCursorEvents = true)
    expect(ctrl.isInteractive()).toBe(false);
    expect(ignoreCalls.at(-1)).toBe(true);

    // Move cursor onto pet body -> immediately interactive (ignoreCursorEvents = false)
    cursor = { x: 600, y: 500 };
    ctrl.evaluate();
    expect(ctrl.isInteractive()).toBe(true);
    expect(ignoreCalls.at(-1)).toBe(false);

    // Small 5px nudge outside body stays interactive due to 10px hysteresis (and 28px approach pad)
    cursor = { x: 495, y: 500 };
    ctrl.evaluate();
    expect(ctrl.isInteractive()).toBe(true);

    // Approach pre-arming: moving cursor within 28px of pet immediately flips interactive before landing on body
    cursor = { x: 200, y: 100 };
    ctrl.evaluate();
    timeouts.shift()!.fn();
    expect(ctrl.isInteractive()).toBe(false);
    cursor = { x: 478, y: 500 }; // 22px left of body.left=500 -> inside CLICK_THROUGH_APPROACH_PX (28)
    ctrl.evaluate();
    expect(ctrl.isInteractive()).toBe(true);

    // Move far away -> waits hoverReleaseMs dwell before enabling click-through
    cursor = { x: 100, y: 100 };
    ctrl.evaluate();
    expect(ctrl.isInteractive()).toBe(true);
    expect(timeouts.length).toBe(1);
    timeouts.shift()!.fn();
    expect(ctrl.isInteractive()).toBe(false);
    expect(ignoreCalls.at(-1)).toBe(true);

    // Opening menu locks interactive even when cursor is elsewhere
    ctrl.setMenuState(true, [{ x: 800, y: 200, width: 180, height: 200 }]);
    expect(ctrl.isInteractive()).toBe(true);
    ctrl.setMenuState(false, []);
    expect(timeouts.length).toBe(1);
    timeouts.shift()!.fn();
    expect(ctrl.isInteractive()).toBe(false);

    // Fixed true/false modes toggle directly
    ctrl.setMode(true);
    expect(ignoreCalls.at(-1)).toBe(true);
    ctrl.setMode(false);
    expect(ignoreCalls.at(-1)).toBe(false);
    ctrl.dispose();
  });

  test('isCursorHitInteractiveRegion checks body rects and open menu rects with hysteresis', () => {
    const bodies = [{ left: 200, top: 200, right: 400, bottom: 400 }];
    const menus = [{ x: 420, y: 200, width: 160, height: 120 }];
    expect(isCursorHitInteractiveRegion({ x: 300, y: 300 }, bodies, menus, 0)).toBe(true);
    expect(isCursorHitInteractiveRegion({ x: 500, y: 250 }, bodies, menus, 0)).toBe(true);
    expect(isCursorHitInteractiveRegion({ x: 410, y: 250 }, bodies, menus, 0)).toBe(false);
    expect(isCursorHitInteractiveRegion({ x: 410, y: 250 }, bodies, menus, 12)).toBe(true);
  });
});
