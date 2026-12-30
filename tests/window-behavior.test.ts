import { afterEach, describe, expect, test } from 'bun:test';
import {
  MACOS_ACTIVATION_POLICY_ACCESSORY,
  MACOS_CB_CAN_JOIN_ALL_SPACES,
  MACOS_CB_FULL_SCREEN_AUXILIARY,
  MACOS_CB_IGNORES_CYCLE,
  MACOS_CB_STATIONARY,
  MACOS_PET_COLLECTION_BEHAVIOR,
  MACOS_PET_WINDOW_LEVEL,
  TOPMOST_WATCHDOG_MS,
  buildMacOSCollectionBehavior,
} from '../src/shared/constants.js';
import {
  _resetMacOSWindowBridgeForTest,
  configureMacOSApplication,
  configureMacOSWindow,
  getMacOSCursorPosition,
  getMacOSScreenInsets,
  getMacOSWindowPosition,
  initMacOSWindowBridge,
  isMacOSLogicalCoordinateAvailable,
  isMacOSNativeEnhancementAvailable,
  setMacOSWindowPosition,
  type MacOSScreenGeometry,
  type MacOSWindowBridge,
} from '../src/host/macos-window.js';

afterEach(() => {
  _resetMacOSWindowBridgeForTest();
});

describe('macOS collectionBehavior bitmask builder', () => {
  test('default flags include canJoinAllSpaces | stationary | ignoresCycle | fullScreenAuxiliary', () => {
    expect(buildMacOSCollectionBehavior()).toBe(MACOS_PET_COLLECTION_BEHAVIOR);
    expect(MACOS_PET_COLLECTION_BEHAVIOR).toBe(337);
    expect(MACOS_PET_WINDOW_LEVEL).toBe(5);
    expect(MACOS_ACTIVATION_POLICY_ACCESSORY).toBe(1);
    expect(TOPMOST_WATCHDOG_MS).toBe(10_000);
  });

  test('computes exact bit combinations for each toggle', () => {
    expect(buildMacOSCollectionBehavior({ visibleOnAllWorkspaces: false, showInFullscreen: false, ignoreWindowCycle: false })).toBe(0);
    expect(buildMacOSCollectionBehavior({ visibleOnAllWorkspaces: true, showInFullscreen: false, ignoreWindowCycle: false, stationary: false })).toBe(
      MACOS_CB_CAN_JOIN_ALL_SPACES,
    );
    expect(buildMacOSCollectionBehavior({ visibleOnAllWorkspaces: false, showInFullscreen: true, ignoreWindowCycle: false })).toBe(
      MACOS_CB_FULL_SCREEN_AUXILIARY,
    );
    expect(buildMacOSCollectionBehavior({ visibleOnAllWorkspaces: false, showInFullscreen: false, ignoreWindowCycle: true })).toBe(
      MACOS_CB_IGNORES_CYCLE,
    );
    // Stationary only applies when visibleOnAllWorkspaces is enabled
    expect(buildMacOSCollectionBehavior({ visibleOnAllWorkspaces: false, stationary: true, showInFullscreen: false, ignoreWindowCycle: false })).toBe(0);
    expect(buildMacOSCollectionBehavior({ visibleOnAllWorkspaces: true, stationary: false, showInFullscreen: false, ignoreWindowCycle: false })).toBe(
      MACOS_CB_CAN_JOIN_ALL_SPACES,
    );
    expect(
      buildMacOSCollectionBehavior({ visibleOnAllWorkspaces: true, stationary: true, showInFullscreen: false, ignoreWindowCycle: false }),
    ).toBe(MACOS_CB_CAN_JOIN_ALL_SPACES | MACOS_CB_STATIONARY);
  });
});

describe('macOS native window bridge', () => {
  test('is a safe no-op on non-darwin platforms', async () => {
    _resetMacOSWindowBridgeForTest({ platform: 'win32' });
    expect(await initMacOSWindowBridge()).toBeNull();
    expect(isMacOSNativeEnhancementAvailable()).toBe(false);
    expect(configureMacOSApplication({ accessory: true })).toBe(false);
    expect(configureMacOSWindow(12345n, { collectionBehavior: 337, level: 5 })).toBe(false);
    expect(getMacOSScreenInsets()).toBeNull();
    expect(setMacOSWindowPosition(12345n, 100, 200)).toBe(false);
    expect(getMacOSWindowPosition(12345n)).toBeNull();
    expect(getMacOSCursorPosition()).toBeNull();
    expect(isMacOSLogicalCoordinateAvailable()).toBe(false);

    _resetMacOSWindowBridgeForTest({ platform: 'linux' });
    expect(await initMacOSWindowBridge()).toBeNull();
    expect(configureMacOSApplication({ accessory: true })).toBe(false);
    expect(configureMacOSWindow(12345n, { collectionBehavior: 337, level: 5 })).toBe(false);
    expect(getMacOSScreenInsets()).toBeNull();
    expect(setMacOSWindowPosition(12345n, 100, 200)).toBe(false);
    expect(getMacOSWindowPosition(12345n)).toBeNull();
    expect(getMacOSCursorPosition()).toBeNull();
    expect(isMacOSLogicalCoordinateAvailable()).toBe(false);
  });

  test('forwards calls with exact arguments when bridge is provided', () => {
    const calls: Array<{ fn: string; args: unknown[] }> = [];
    const mockScreens: MacOSScreenGeometry[] = [
      {
        x: 0,
        y: 0,
        width: 3024,
        height: 1964,
        logical: { x: 0, y: 0, width: 1512, height: 982 },
        scaleFactor: 2,
        insets: { top: 33, right: 0, bottom: 0, left: 0 },
      },
    ];
    const mockBridge: MacOSWindowBridge = {
      kind: 'bun-ffi',
      setActivationPolicy(policy) {
        calls.push({ fn: 'setActivationPolicy', args: [policy] });
        return true;
      },
      configureWindow(handle, behavior, level, orderFront, unconstrainedFrame) {
        calls.push({ fn: 'configureWindow', args: [handle, behavior, level, orderFront, unconstrainedFrame] });
        return true;
      },
      getScreenInsets() {
        calls.push({ fn: 'getScreenInsets', args: [] });
        return mockScreens;
      },
      setWindowPosition(handle, x, y) {
        calls.push({ fn: 'setWindowPosition', args: [handle, x, y] });
        return true;
      },
      getWindowPosition(handle) {
        calls.push({ fn: 'getWindowPosition', args: [handle] });
        return { x: 1512, y: 400 };
      },
      getCursorPosition() {
        calls.push({ fn: 'getCursorPosition', args: [] });
        return { x: 2000, y: 500 };
      },
    };
    _resetMacOSWindowBridgeForTest({ platform: 'darwin', bridge: mockBridge });
    expect(isMacOSNativeEnhancementAvailable()).toBe(true);
    expect(isMacOSLogicalCoordinateAvailable()).toBe(true);

    expect(configureMacOSApplication()).toBe(true);
    expect(configureMacOSApplication({ accessory: false })).toBe(true);
    expect(configureMacOSWindow(0n, { collectionBehavior: 337, level: 5 })).toBe(false);
    expect(configureMacOSWindow(987654321n, { collectionBehavior: 337, level: 5, unconstrainedFrame: true })).toBe(true);
    expect(configureMacOSWindow(42, { collectionBehavior: 1, orderFront: false })).toBe(true);
    expect(getMacOSScreenInsets()).toEqual(mockScreens);
    expect(setMacOSWindowPosition(987654321n, 2000, 500)).toBe(true);
    expect(getMacOSWindowPosition(987654321n)).toEqual({ x: 1512, y: 400 });
    expect(getMacOSCursorPosition()).toEqual({ x: 2000, y: 500 });

    expect(calls).toEqual([
      { fn: 'setActivationPolicy', args: [1] },
      { fn: 'setActivationPolicy', args: [0] },
      { fn: 'configureWindow', args: [987654321n, 337, 5, true, true] },
      { fn: 'configureWindow', args: [42n, 1, -1, false, false] },
      { fn: 'getScreenInsets', args: [] },
      { fn: 'setWindowPosition', args: [987654321n, 2000, 500] },
      { fn: 'getWindowPosition', args: [987654321n] },
      { fn: 'getCursorPosition', args: [] },
    ]);
  });

  test('initializes native bridge on macOS when running on darwin', async () => {
    _resetMacOSWindowBridgeForTest();
    const bridge = await initMacOSWindowBridge();
    if (process.platform === 'darwin') {
      expect(bridge).not.toBeNull();
      expect(['bun-ffi', 'clang-napi', 'koffi']).toContain(bridge!.kind);
      expect(isMacOSNativeEnhancementAvailable()).toBe(true);
      // Calling configureMacOSWindow with null handle safely returns false without crashing
      expect(configureMacOSWindow(0n, { collectionBehavior: 337, level: 5 })).toBe(false);
      const screens = getMacOSScreenInsets();
      if (screens && screens.length > 0) {
        expect(screens[0]!.width).toBeGreaterThan(0);
        expect(screens[0]!.height).toBeGreaterThan(0);
        expect(screens[0]!.insets.top).toBeGreaterThanOrEqual(0);
      }
    } else {
      expect(bridge).toBeNull();
      expect(isMacOSNativeEnhancementAvailable()).toBe(false);
    }
  });
});
