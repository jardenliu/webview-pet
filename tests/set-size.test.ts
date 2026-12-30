import { describe, expect, test } from 'bun:test';
import { Pet } from '../src/host/pet.js';
import type { PetWindow } from '../src/host/pet-window.js';
import { _resetMacOSWindowBridgeForTest, type MacOSWindowBridge } from '../src/host/macos-window.js';
import { clampBoxToRegion } from '../src/shared/physics.js';
import type { HostCommand, RendererConfig } from '../src/shared/types.js';

const singleMonitor = [
  { name: 'Primary', scaleFactor: 1, position: { x: 0, y: 0 }, size: { width: 1920, height: 1080 } },
];

const macRetinaScreens = [
  {
    x: 0,
    y: 0,
    width: 2880,
    height: 1800,
    scaleFactor: 2,
    logical: { x: 0, y: 0, width: 1440, height: 900 },
    insets: { top: 25, right: 0, bottom: 70, left: 0 },
  },
];

const mockMacBridge: MacOSWindowBridge = {
  kind: 'bun-ffi',
  setActivationPolicy: () => true,
  configureWindow: () => true,
  getScreenInsets: () => macRetinaScreens,
  setWindowPosition: () => true,
  getWindowPosition: () => ({ x: 100, y: 25 }),
  getCursorPosition: () => ({ x: 200, y: 200 }),
};

interface ApplySizeCall {
  config: RendererConfig;
  metrics: Pet['metrics'];
  x: number;
  y: number;
  cmd: HostCommand;
}

function attachMockWindow(pet: Pet, initialBoxX: number, initialBoxY: number): ApplySizeCall[] {
  const calls: ApplySizeCall[] = [];
  let curX = initialBoxX;
  let curY = initialBoxY;
  pet.window = {
    get boxX() {
      return curX;
    },
    get boxY() {
      return curY;
    },
    boxX: initialBoxX,
    boxY: initialBoxY,
    applySize(config: RendererConfig, metrics: Pet['metrics'], x: number, y: number) {
      curX = Math.round(x);
      curY = Math.round(y);
      (this as { boxX: number; boxY: number }).boxX = curX;
      (this as { boxX: number; boxY: number }).boxY = curY;
      calls.push({ config, metrics, x: curX, y: curY, cmd: { t: 'resize', config, x: curX, y: curY } });
    },
    send() {},
    updateGeometry() {},
    dispose() {},
  } as unknown as PetWindow;
  pet.flushPendingCommands();
  return calls;
}

describe('Pet.setSize / getSize', () => {
  test('defaults to 462 and reflects initial configured size', () => {
    const petDefault = new Pet(
      { id: 's1', assetsDir: '/nonexistent', animations: { idle: ['idle'] } },
      { monitors: singleMonitor, platform: 'win32' },
    );
    expect(petDefault.getSize()).toBe(462);
    expect(petDefault.renderer.size).toBe(462);

    const petCustom = new Pet(
      { id: 's2', assetsDir: '/nonexistent', animations: { idle: ['idle'] }, size: 300 },
      { monitors: singleMonitor, platform: 'win32' },
    );
    expect(petCustom.getSize()).toBe(300);
    expect(petCustom.renderer.size).toBe(300);
  });

  test('validates input and clamps tiny values to minimum 16px', () => {
    const pet = new Pet(
      { id: 's3', assetsDir: '/nonexistent', animations: { idle: ['idle'] }, size: 300 },
      { monitors: singleMonitor, platform: 'win32' },
    );
    expect(() => pet.setSize(0)).toThrow(RangeError);
    expect(() => pet.setSize(-100)).toThrow(RangeError);
    expect(() => pet.setSize(Number.NaN)).toThrow(RangeError);
    expect(() => pet.setSize(Number.POSITIVE_INFINITY)).toThrow(RangeError);
    expect(pet.getSize()).toBe(300);

    pet.setSize(4);
    expect(pet.getSize()).toBe(16);
    expect(pet.renderer.size).toBe(16);
  });

  test('updates metrics, home, and rendererConfig before window attach', () => {
    const pet = new Pet(
      {
        id: 's4',
        assetsDir: '/nonexistent',
        animations: { idle: ['idle'] },
        size: 200,
        position: { corner: 'bottom-right', marginX: 32, marginY: 32 },
      },
      { monitors: singleMonitor, platform: 'win32' },
    );
    const oldHome = { ...pet.home };
    const oldMetrics = { ...pet.metrics };

    pet.setSize(400);
    expect(pet.getSize()).toBe(400);
    expect(pet.config.size).toBe(400);
    expect(pet.renderer.size).toBe(400);
    expect(pet.metrics.width).toBeGreaterThan(oldMetrics.width);
    expect(pet.metrics.height).toBeGreaterThan(oldMetrics.height);
    expect(pet.metrics.hitRect.w).toBeGreaterThan(oldMetrics.hitRect.w);
    expect(pet.renderer.window.topAllow).toBe(pet.metrics.topAllow);
    expect(pet.home.x).toBeLessThan(oldHome.x);
    expect(pet.home.y).toBeLessThan(oldHome.y);
    expect(pet.home.x + pet.renderer.size).toBeLessThanOrEqual(1920);
  });

  test('anchors around center by default and keeps visual center stable in middle of screen', () => {
    const pet = new Pet(
      { id: 's5', assetsDir: '/nonexistent', animations: { idle: ['idle'] }, size: 200 },
      { monitors: singleMonitor, platform: 'win32' },
    );
    // Center of 200x112.5 pet at (600, 400) is (700, 456.25)
    const calls = attachMockWindow(pet, 600, 400);
    pet.setSize(400);

    expect(calls.length).toBe(1);
    const call = calls[0]!;
    expect(call.cmd.t).toBe('resize');
    expect(call.config.size).toBe(400);
    // New top-left for center preservation: x = 600 - 100 = 500, y = 400 - 56.25 = 343.75 -> rounded 344
    expect(call.x).toBe(500);
    expect(Math.abs(call.y - 344)).toBeLessThanOrEqual(1);
    expect(call.x + 400 / 2).toBe(700);
  });

  test('supports top-left anchor and clamps inside work area when growing near screen edges', () => {
    const pet = new Pet(
      { id: 's6', assetsDir: '/nonexistent', animations: { idle: ['idle'] }, size: 200 },
      { monitors: singleMonitor, platform: 'win32' },
    );
    const calls = attachMockWindow(pet, 600, 400);
    pet.setSize(400, { anchor: 'top-left' });
    expect(calls[0]!.x).toBe(600);
    expect(calls[0]!.y).toBe(400);

    // Now place near bottom-right edge (1920x1080) and grow to 500 -> must clamp inside work area
    const edgeCalls = attachMockWindow(pet, 1720, 960);
    pet.setSize(500, { anchor: 'top-left' });
    const edge = edgeCalls[0]!;
    expect(edge.x).toBeLessThan(1720);
    expect(edge.y).toBeLessThan(960);
    expect(edge.x + 500 - pet.metrics.sideAllow).toBeLessThanOrEqual(1920 + 1);
    expect(edge.y + (500 * 9) / 16).toBeLessThanOrEqual(1080 + 1);
  });

  test('scales configured physical size into logical points under macOS Retina displayScale=2', () => {
    _resetMacOSWindowBridgeForTest({ platform: 'darwin', bridge: mockMacBridge });
    try {
      const pet = new Pet(
        {
          id: 's7',
          assetsDir: '/nonexistent',
          animations: { idle: ['idle'] },
          size: 420,
          position: { corner: 'top-left', marginX: 20, marginY: 0 },
        },
        {
          monitors: [{ name: 'Retina', scaleFactor: 2, position: { x: 0, y: 0 }, size: { width: 2880, height: 1800 } }],
          primaryIndex: 0,
          platform: 'darwin',
        },
      );
      expect(pet.logicalSpace).toBe(true);
      expect(pet.displayScale).toBe(2);
      expect(pet.getSize()).toBe(420);
      expect(pet.renderer.size).toBe(210);

      const calls = attachMockWindow(pet, 100, 100);
      pet.setSize(600);
      expect(pet.getSize()).toBe(600);
      expect(pet.renderer.size).toBe(300);
      expect(calls[0]!.config.size).toBe(300);
      // Home aligns hit-box top to macOS menu bar area.y = 25
      expect(Math.abs(pet.home.y + pet.metrics.topAllow - 25)).toBeLessThanOrEqual(1.5);
    } finally {
      _resetMacOSWindowBridgeForTest({ platform: process.platform });
    }
  });

  test('preserves clickThrough, throwAcrossScreens, and throwSensitivity across setSize', () => {
    const pet = new Pet(
      {
        id: 's8',
        assetsDir: '/nonexistent',
        animations: { idle: ['idle'] },
        size: 240,
        clickThrough: true,
        throwAcrossScreens: false,
        throwSensitivity: 0.4,
      },
      { monitors: singleMonitor, platform: 'win32' },
    );
    attachMockWindow(pet, 400, 300);
    pet.setSize(360);
    expect(pet.getClickThrough()).toBe(true);
    expect(pet.getThrowAcrossScreens()).toBe(false);
    expect(pet.getThrowSensitivity()).toBe(0.4);
    expect(pet.renderer.clickThrough).toBe(true);
    expect(pet.renderer.throwAcrossScreens).toBe(false);
    expect(pet.renderer.throwSensitivity).toBe(0.4);
  });

  test('clampBoxToRegion handles oversized pet larger than screen without jumping offscreen', () => {
    const clamped = clampBoxToRegion({
      areas: [{ x: 0, y: 0, width: 800, height: 600 }],
      panels: [{ x: 0, y: 0, width: 800, height: 600 }],
      x: 200,
      y: 150,
      size: 2000, // wider & taller than 800x600 even with allowances
      sideAllow: 300,
      topAllow: 200,
      allowCross: false,
    });
    // Without the oversized guard, maxX = 800 - 2000 + 300 = -900 < minX = -300;
    // with the guard, x & y stay pinned cleanly at minX/minY instead of flying offscreen.
    expect(clamped.x).toBeGreaterThanOrEqual(-301);
    expect(clamped.x).toBeLessThanOrEqual(-299);
    expect(clamped.y).toBeGreaterThanOrEqual(-201);
    expect(clamped.y).toBeLessThanOrEqual(-199);
  });
});
