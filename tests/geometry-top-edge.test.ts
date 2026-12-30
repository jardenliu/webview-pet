import { afterEach, describe, expect, test } from 'bun:test';
import { DEFAULT_HIT_BOX } from '../src/shared/constants.js';
import { anchorPixel } from '../src/shared/motion.js';
import {
  _resetMacOSWindowBridgeForTest,
  type MacOSScreenGeometry,
  type MacOSWindowBridge,
} from '../src/host/macos-window.js';
import { buildGeometry, computeHome, computeWindowMetrics, resolveMonitorsForPlatform, type MonitorLike } from '../src/host/geometry.js';
import { Pet } from '../src/host/pet.js';

afterEach(() => {
  _resetMacOSWindowBridgeForTest();
});

describe('macOS display geometry and upper-edge calculations', () => {
  test('buildGeometry separates full panels and usable work areas when insets are provided', () => {
    const monitors: MonitorLike[] = [
      {
        name: 'MBP 16',
        scaleFactor: 2,
        position: { x: 0, y: 0 },
        size: { width: 3600, height: 2338 },
        insets: { left: 0, top: 78, right: 0, bottom: 126 },
      },
      {
        name: 'External 1080p',
        scaleFactor: 1,
        position: { x: 3600, y: -120 },
        size: { width: 1920, height: 1080 },
        insets: { left: 0, top: 24, right: 0, bottom: 0 },
      },
    ];

    const geo = buildGeometry(monitors);
    expect(geo.panels).toEqual([
      { x: 0, y: 0, width: 3600, height: 2338 },
      { x: 3600, y: -120, width: 1920, height: 1080 },
    ]);
    expect(geo.areas).toEqual([
      { x: 0, y: 78, width: 3600, height: 2134 },
      { x: 3600, y: -96, width: 1920, height: 1056 },
    ]);
    expect(geo.hull).toEqual({ x: 0, y: -96, width: 5520, height: 2308 });
  });

  test('buildGeometry keeps areas equal to panels when insets are omitted', () => {
    const monitors: MonitorLike[] = [
      {
        scaleFactor: 1,
        position: { x: 0, y: 0 },
        size: { width: 1920, height: 1080 },
      },
    ];
    const geo = buildGeometry(monitors);
    expect(geo.areas).toEqual(geo.panels);
  });

  test('computeWindowMetrics topAllow aligns hitRect top to area.y with zero error', () => {
    const size = 420;
    const metrics = computeWindowMetrics({ size, fontSize: 15, hitBox: DEFAULT_HIT_BOX });
    const menuBarTop = 78;
    const minBoxY = menuBarTop - metrics.topAllow;
    const winY = minBoxY - metrics.marginT;
    const hitTopOnScreen = winY + metrics.hitRect.y;

    expect(hitTopOnScreen).toBeCloseTo(menuBarTop, 6);
    expect(metrics.topAllow).toBeCloseTo(metrics.bottomPad + (DEFAULT_HIT_BOX.y0 / 360) * metrics.canvasH, 6);
  });

  test('anchorPixel and computeHome align top-left and top-right accurately below macOS menu bar', () => {
    const size = 420;
    const metrics = computeWindowMetrics({ size, fontSize: 15, hitBox: DEFAULT_HIT_BOX });
    const monitors: MonitorLike[] = [
      {
        scaleFactor: 2,
        position: { x: 0, y: 0 },
        size: { width: 3600, height: 2338 },
        insets: { left: 0, top: 78, right: 0, bottom: 126 },
      },
    ];
    const geo = buildGeometry(monitors);

    const homeTL = computeHome({ corner: 'top-left', marginX: 24, marginY: 30 }, size, geo, 0, {
      topAllow: metrics.topAllow,
    });
    const hitTopTL = homeTL.y + metrics.topAllow;
    expect(hitTopTL).toBeCloseTo(78 + 30, 6);
    expect(homeTL.x).toBe(24);

    const homeTR = anchorPixel({
      corner: 'top-right',
      marginX: 24,
      marginY: 30,
      size,
      W: geo.hull.width,
      H: geo.hull.height,
      area: geo.areas[0],
      topAllow: metrics.topAllow,
    });
    expect(homeTR.y + metrics.topAllow).toBeCloseTo(78 + 30, 6);
    expect(homeTR.x).toBe(3600 - size - 24);
  });

  test('Pet uses macOS screen insets for initial geometry, home placement, and refreshGeometry', () => {
    const screens: MacOSScreenGeometry[] = [
      {
        x: 0,
        y: 0,
        width: 3600,
        height: 2338,
        scaleFactor: 2,
        insets: { top: 78, right: 0, bottom: 126, left: 0 },
      },
    ];
    const mockBridge: MacOSWindowBridge = {
      kind: 'bun-ffi',
      setActivationPolicy: () => true,
      configureWindow: () => true,
      getScreenInsets: () => screens,
    };
    _resetMacOSWindowBridgeForTest({ platform: 'darwin', bridge: mockBridge });

    const monitors: MonitorLike[] = [
      { name: 'MBP', scaleFactor: 2, position: { x: 0, y: 0 }, size: { width: 3600, height: 2338 } },
    ];
    const pet = new Pet(
      {
        id: 'pet-top',
        size: 420,
        assetsDir: '/nonexistent',
        animations: { idle: ['idle'] },
        position: { corner: 'top-left', marginX: 24, marginY: 24 },
      },
      { monitors, primaryIndex: 0, platform: 'darwin' },
    );

    expect(pet.renderer.geometry.panels[0]!.y).toBe(0);
    expect(pet.renderer.geometry.areas[0]!.y).toBe(78);
    expect(pet.renderer.window.topAllow).toBeGreaterThan(0);
    expect(pet.home.y + pet.metrics.topAllow).toBeCloseTo(78 + 24, 5);

    // Simulate menu bar auto-hide toggled (top inset drops from 78 -> 0)
    screens[0] = {
      ...screens[0]!,
      insets: { top: 0, right: 0, bottom: 126, left: 0 },
    };
    pet.refreshGeometry(monitors, 0);
    expect(pet.renderer.geometry.areas[0]!.y).toBe(0);
    expect(pet.home.y + pet.metrics.topAllow).toBeCloseTo(24, 5);
  });

  test('mixed-DPI macOS dual-monitor setup resolves to non-overlapping AppKit logical coordinates', () => {
    // Real-world macOS setup: 2x Retina 1512x982 + 1x QHD 2560x1440 positioned to the right
    // Note: Tao getAvailableMonitors() returns overlapping physical rects (0..3024 and 1512..4072)!
    const screens: MacOSScreenGeometry[] = [
      {
        x: 0,
        y: 0,
        width: 3024,
        height: 1964,
        logical: { x: 0, y: 0, width: 1512, height: 982 },
        scaleFactor: 2,
        insets: { top: 33, right: 0, bottom: 0, left: 0 },
      },
      {
        x: 1512,
        y: 0,
        width: 2560,
        height: 1440,
        logical: { x: 1512, y: 0, width: 2560, height: 1440 },
        scaleFactor: 1,
        insets: { top: 30, right: 0, bottom: 63, left: 0 },
      },
    ];
    const mockBridge: MacOSWindowBridge = {
      kind: 'bun-ffi',
      setActivationPolicy: () => true,
      configureWindow: () => true,
      getScreenInsets: () => screens,
      setWindowPosition: () => true,
      getWindowPosition: () => ({ x: 0, y: 0 }),
      getCursorPosition: () => ({ x: 2000, y: 600 }),
    };
    _resetMacOSWindowBridgeForTest({ platform: 'darwin', bridge: mockBridge });

    const taoRawMonitors: MonitorLike[] = [
      { name: 'Built-in Retina', scaleFactor: 2, position: { x: 0, y: 0 }, size: { width: 3024, height: 1964 } },
      { name: 'External QHD', scaleFactor: 1, position: { x: 1512, y: 0 }, size: { width: 2560, height: 1440 } },
    ];
    const resolved = resolveMonitorsForPlatform(taoRawMonitors, 'darwin', 0);
    expect(resolved.logicalSpace).toBe(true);
    expect(resolved.displayScale).toBe(2);
    expect(resolved.monitors[0]!.position).toEqual({ x: 0, y: 0 });
    expect(resolved.monitors[0]!.size).toEqual({ width: 1512, height: 982 });
    expect(resolved.monitors[1]!.position).toEqual({ x: 1512, y: 0 });
    expect(resolved.monitors[1]!.size).toEqual({ width: 2560, height: 1440 });

    const pet = new Pet(
      {
        id: 'dual-dpi',
        size: 420,
        assetsDir: '/nonexistent',
        animations: { idle: ['idle'] },
        position: { corner: 'top-left', marginX: 24, marginY: 24 },
      },
      { monitors: taoRawMonitors, primaryIndex: 0, platform: 'darwin' },
    );

    expect(pet.logicalSpace).toBe(true);
    expect(pet.renderer.logicalSpace).toBe(true);
    expect(pet.renderer.motionScale).toBe(2);
    // Non-overlapping panels: [0..1512] and [1512..4072]
    expect(pet.renderer.geometry.panels).toEqual([
      { x: 0, y: 0, width: 1512, height: 982 },
      { x: 1512, y: 0, width: 2560, height: 1440 },
    ]);
    // Accurate per-screen work areas below each monitor's own menu bar and above Dock
    expect(pet.renderer.geometry.areas).toEqual([
      { x: 0, y: 33, width: 1512, height: 949 },
      { x: 1512, y: 30, width: 2560, height: 1347 },
    ]);
    // Window metrics match logical points (420x338 pt, same on 2x and 1x)
    expect(pet.metrics.width).toBe(420);
    expect(pet.metrics.marginL).toBe(105);
    expect(pet.metrics.marginT).toBe(105);
    expect(pet.home.y + pet.metrics.topAllow).toBeCloseTo(33 + 24, 5);
  });
});
