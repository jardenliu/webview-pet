import { afterEach, describe, expect, test } from 'bun:test';
import {
  _resetMacOSBridgeForTest,
  buildMacOSCollectionBehavior,
} from '../src/index.js';
import { clampBoxToRegion, anchorCornerPosition, resolveMenuPosition, resolveSubmenuPosition } from '../src/core/math.js';
import { World } from '../src/core/world.js';
import type { HitBox, MacOSBridge, MonitorLike } from '../src/types.js';

const defaultHb: HitBox = { x0: 200, y0: 50, x1: 440, y1: 335 };

afterEach(() => {
  _resetMacOSBridgeForTest({ platform: process.platform });
});

describe('Display geometry, macOS mixed-DPI logical space, and corner anchoring', () => {
  test('buildDisplayGeometry separates full panels and usable work areas with insets', () => {
    const monitors: MonitorLike[] = [
      {
        name: 'Retina',
        scaleFactor: 2,
        position: { x: 0, y: 0 },
        size: { width: 1512, height: 982 },
        insets: { left: 0, top: 33, right: 0, bottom: 70 },
      },
      {
        name: 'External',
        scaleFactor: 1,
        position: { x: 1512, y: 0 },
        size: { width: 1920, height: 1080 },
        insets: { left: 0, top: 24, right: 0, bottom: 0 },
      },
    ];
    const world = new World({ monitors, platform: 'darwin' });
    const geo = world.getGeometry();
    expect(geo.panels).toEqual([
      { x: 0, y: 0, width: 1512, height: 982 },
      { x: 1512, y: 0, width: 1920, height: 1080 },
    ]);
    expect(geo.areas).toEqual([
      { x: 0, y: 33, width: 1512, height: 879 },
      { x: 1512, y: 24, width: 1920, height: 1056 },
    ]);
    expect(geo.hull).toEqual({ x: 0, y: 24, width: 3432, height: 1056 });
  });

  test('macOS bridge logical screens map mixed-DPI Retina 2x + QHD 1x without overlapping rects', () => {
    const mockBridge: MacOSBridge = {
      kind: 'mock',
      setActivationPolicy: () => true,
      configureWindow: () => true,
      getScreenGeometries: () => [
        {
          x: 0,
          y: 0,
          width: 3024,
          height: 1964,
          logical: { x: 0, y: 0, width: 1512, height: 982 },
          scaleFactor: 2,
          insets: { top: 33, right: 0, bottom: 63, left: 0 },
        },
        {
          x: 1512,
          y: 0,
          width: 2560,
          height: 1440,
          logical: { x: 1512, y: 0, width: 2560, height: 1440 },
          scaleFactor: 1,
          insets: { top: 24, right: 0, bottom: 0, left: 0 },
        },
      ],
    };
    _resetMacOSBridgeForTest({ platform: 'darwin', bridge: mockBridge });
    expect(buildMacOSCollectionBehavior()).toBe(337);

    const monitors: MonitorLike[] = [
      {
        name: 'Retina',
        scaleFactor: 2,
        position: { x: 0, y: 0 },
        size: { width: 1512, height: 982 },
        insets: { left: 0, top: 33, right: 0, bottom: 63 },
      },
      {
        name: 'QHD',
        scaleFactor: 1,
        position: { x: 1512, y: 0 },
        size: { width: 2560, height: 1440 },
        insets: { left: 0, top: 24, right: 0, bottom: 0 },
      },
    ];
    const world = new World({ monitors, primaryIndex: 0, platform: 'darwin' });
    const pet = world.addPet(
      {
        id: 'mac-pet',
        size: 420,
        assetsDir: '/x',
        animations: { idle: ['idle'] },
        position: { corner: 'top-left', marginX: 20, marginY: 10 },
      },
      { platform: 'darwin' },
    );
    const ctx = world.getContext();
    pet.activate(ctx.geometry, ctx.primaryIndex, ctx);
    const body = pet.getBodyRect();
    // Hit-box top aligns cleanly below macOS menu bar (33) + marginY (10) = 43 (within integer pixel rounding)
    expect(Math.abs(body.top - 43)).toBeLessThanOrEqual(0.5);
  });

  test('applyScreenWorkArea attaches Windows taskbar / top-bar insets accurately', () => {
    const monitors: MonitorLike[] = [
      { name: 'WinPrimary', scaleFactor: 1, position: { x: 0, y: 0 }, size: { width: 2560, height: 1440 } },
    ];
    const world = new World({ monitors, platform: 'win32' });
    const changed = world.applyScreenWorkArea({
      winX: 0,
      winY: 32,
      x: 0,
      y: 32,
      width: 2560,
      height: 1336, // 32 top MyDock + 72 bottom taskbar
    });
    expect(changed).toBe(true);
    expect(world.getMonitors()[0]!.insets).toEqual({ left: 0, top: 32, right: 0, bottom: 72 });
    expect(world.getGeometry().areas[0]).toEqual({ x: 0, y: 32, width: 2560, height: 1336 });
  });

  test('setSize validates input, supports center & top-left anchors, clamps to work area, and guards oversized pets', () => {
    const single: MonitorLike[] = [
      { name: 'P', scaleFactor: 1, position: { x: 0, y: 0 }, size: { width: 1920, height: 1080 } },
    ];
    const world = new World({ monitors: single, platform: 'win32' });
    const pet = world.addPet(
      { id: 'sz', size: 200, assetsDir: '/x', animations: { idle: ['i'] } },
      { platform: 'win32' },
    );
    const ctx = world.getContext();
    pet.setPosition(600, 400, ctx.geometry);

    expect(() => pet.setSize(0, {}, ctx.geometry, 0)).toThrow(RangeError);
    expect(() => pet.setSize(-50, {}, ctx.geometry, 0)).toThrow(RangeError);
    expect(() => pet.setSize(Number.NaN, {}, ctx.geometry, 0)).toThrow(RangeError);

    // Center anchor preserves visual center (700, 456.25)
    pet.setSize(400, { anchor: 'center' }, ctx.geometry, 0);
    expect(pet.size).toBe(400);
    expect(pet.config.size).toBe(400);
    expect(pet.boxX).toBe(500);
    expect(Math.abs(pet.boxY - 344)).toBeLessThanOrEqual(1);

    // Top-left anchor keeps top-left in middle, clamps near bottom-right edge
    pet.setSize(200, {}, ctx.geometry, 0);
    pet.setPosition(600, 400, ctx.geometry);
    pet.setSize(360, { anchor: 'top-left' }, ctx.geometry, 0);
    expect(pet.boxX).toBe(600);
    expect(pet.boxY).toBe(400);

    pet.setPosition(1750, 980, ctx.geometry);
    pet.setSize(460, { anchor: 'top-left' }, ctx.geometry, 0);
    expect(pet.getBodyRect().right).toBeLessThanOrEqual(1920 + 1);
    expect(pet.getBodyRect().bottom).toBeLessThanOrEqual(1080 + 1);

    // Oversized pet larger than screen stays pinned at minX/minY instead of flying offscreen to -900
    const oversized = clampBoxToRegion({
      areas: [{ x: 0, y: 0, width: 800, height: 600 }],
      panels: [{ x: 0, y: 0, width: 800, height: 600 }],
      x: 200,
      y: 150,
      size: 2000,
      hitBox: defaultHb,
    });
    expect(oversized.x).toBe(-575);
    expect(oversized.y).toBeCloseTo(-(defaultHb.y0 / 360) * ((2000 * 9) / 16), 3);
  });

  test('moveTo supports instant, line, and spring modes and emits move-ended', () => {
    let now = 0;
    const single: MonitorLike[] = [
      { name: 'P', scaleFactor: 1, position: { x: 0, y: 0 }, size: { width: 1920, height: 1080 } },
    ];
    const world = new World({ monitors: single, platform: 'linux', now: () => now });
    const pet = world.addPet({ id: 'mv', size: 200, assetsDir: '/x', animations: { idle: ['i'] } }, { platform: 'linux' });
    const ctx = world.getContext();
    pet.activate(ctx.geometry, ctx.primaryIndex, ctx);

    const ended: Array<{ x: number; y: number }> = [];
    pet.on('move-ended', (e) => ended.push(e));

    // Instant
    pet.moveTo(0.25, 0.25, { mode: 'instant' }, ctx.geometry);
    expect(ended.length).toBe(1);
    expect(pet.getPose(ctx.geometry).x).toBeCloseTo(0.25, 2);

    // Line tween
    pet.moveTo(0.75, 0.5, { mode: 'line', duration: 200 }, ctx.geometry);
    for (let i = 0; i < 15; i++) world.tick(0.016);
    expect(ended.length).toBe(2);
    expect(pet.getPose(ctx.geometry).x).toBeCloseTo(0.75, 2);

    // Spring
    pet.moveTo(0.5, 0.5, { mode: 'spring' }, ctx.geometry);
    for (let i = 0; i < 180; i++) world.tick(0.016);
    expect(ended.length).toBe(3);
    expect(pet.getPose(ctx.geometry).x).toBeCloseTo(0.5, 2);
  });

  test('corner menu & cascading submenu placement flip cleanly without stacking', () => {
    const boundsBR = { left: 0, top: 0, right: 662, bottom: 406 };
    const placed = resolveMenuPosition({ x: 500, y: 360, menuW: 180, menuH: 220, bounds: boundsBR });
    expect(placed.flippedX).toBe(true);
    expect(placed.flippedY).toBe(true);
    expect(placed.x).toBe(320);
    expect(placed.y).toBe(140);

    const sub = resolveSubmenuPosition({
      parentRect: { left: 436, top: 226, right: 610, bottom: 375 },
      itemRect: { left: 443, top: 337, right: 603, bottom: 368 },
      subW: 164,
      subH: 154,
      bounds: { left: 0, top: 0, right: 630, bottom: 446 },
    });
    expect(sub.side).toBe('left');
    expect(sub.x).toBe(274);
    expect(sub.y + 154).toBeLessThanOrEqual(440);

    const cornerHome = anchorCornerPosition({
      corner: 'bottom-right',
      marginX: 24,
      marginY: 24,
      size: 400,
      area: { x: 0, y: 32, width: 1920, height: 1008 },
      hitBox: defaultHb,
    });
    expect(cornerHome.x + 400).toBeLessThanOrEqual(1920);
  });
});
