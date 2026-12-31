import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  _resetMacOSBridgeForTest,
  configureMacOSApplication,
  configureMacOSWindow,
  PetApp,
  type MacOSBridge,
} from '../src/index.js';
import { createFakeRuntime, parseDispatchedCommands } from './helpers.js';

const dualMonitors = [
  { name: 'Primary', scaleFactor: 1, position: { x: 0, y: 0 }, size: { width: 1920, height: 1080 } },
  { name: 'Secondary', scaleFactor: 1, position: { x: 1920, y: 0 }, size: { width: 1920, height: 1080 } },
];

afterEach(() => {
  _resetMacOSBridgeForTest({ platform: process.platform });
});

describe('Unified Stage Window & Platform Adapters', () => {
  test('two auto pets on same monitor share ONE unified stage window and exchange declarative view commands', async () => {
    const runtime = createFakeRuntime(dualMonitors);
    const app = new PetApp({ runtimeLoader: runtime.loader, monitors: dualMonitors, platform: 'linux' });
    const p1 = app.createPet({ id: 'a', assetsDir: '/x', size: 360, animations: { idle: ['待机'] } });
    const p2 = app.createPet({ id: 'b', assetsDir: '/x', size: 360, animations: { idle: ['待机'] } });

    await app.start();
    const stageWins = runtime.windows.filter((w) => w.options.title.startsWith('webview-pet-stage-'));
    expect(stageWins.length).toBe(1);
    expect(stageWins[0]!.options.width).toBe(1920);
    expect(stageWins[0]!.options.height).toBe(1080);
    expect(stageWins[0]!.protocolSchemes).toContain('pet');

    stageWins[0]!.triggerReady();
    const cmds = parseDispatchedCommands(stageWins[0]!) as Array<{ t: string; pet?: { id: string } }>;
    expect(cmds.some((c) => c.t === 'stage-init')).toBe(true);
    const upsertedIds = cmds.filter((c) => c.t === 'pet-upsert').map((c) => c.pet?.id);
    expect(upsertedIds).toEqual(['a', 'b']);

    // Moving pet b to secondary monitor lazily spawns stage 1
    p2.setPosition(2200, 400);
    await Promise.resolve();
    const allStages = runtime.windows.filter((w) => w.options.title.startsWith('webview-pet-stage-'));
    expect(allStages.length).toBe(2);
    expect(allStages[1]!.options.x).toBe(1920);

    // Setting clickThrough: false on pet a switches it to its own compact window
    p1.setClickThrough(false);
    await Promise.resolve();
    const compactWins = runtime.windows.filter((w) => w.options.title === 'a');
    expect(compactWins.length).toBe(1);
    expect(compactWins[0]!.ignoreCursorEvents).toBe(false);

    app.quit();
  });

  test('macOS without clang bridge converts Retina 2x physical monitor to full logical screen with logical: true (never 1/4 top-left)', async () => {
    // Simulate a Mac without Xcode CLT (bridge === null) where Tao getAvailableMonitors() returns physical pixels
    _resetMacOSBridgeForTest({ platform: 'darwin', bridge: null });
    const retinaPhysical = [
      { name: 'Retina 2x', scaleFactor: 2, position: { x: 0, y: 0 }, size: { width: 2880, height: 1800 } },
    ];
    const runtime = createFakeRuntime(retinaPhysical);
    const app = new PetApp({ runtimeLoader: runtime.loader, platform: 'darwin' });
    const pet = app.createPet({ id: 'mac-retina', assetsDir: '/x', size: 360, animations: { idle: ['待机'] } });

    await app.start();
    const stageWin = runtime.windows.find((w) => w.options.title === 'webview-pet-stage-0');
    expect(stageWin).toBeDefined();
    // Must divide 2880x1800 @ 2x into 1440x900 logical points AND pass logical: true (never 720x450!)
    expect(stageWin!.options.logical).toBe(true);
    expect(stageWin!.options.width).toBe(1440);
    expect(stageWin!.options.height).toBe(900);
    expect(stageWin!.options.x).toBe(0);

    // Ready self-heal: if WKWebView somehow starts at half viewport (720x450 vs screen 1440x900), heal to 1440x900
    stageWin!.triggerIpc({
      t: 'ready',
      viewportWidth: 720,
      viewportHeight: 450,
      screenWidth: 1440,
      screenHeight: 900,
      dpr: 2,
      screenWorkArea: { winX: 0, winY: 0, x: 0, y: 25, width: 1440, height: 805 },
    });
    expect(stageWin!.options.logical).toBe(true);
    expect(stageWin!.x).toBe(0);
    expect(stageWin!.y).toBe(25);
    expect(stageWin!.width).toBe(1440);
    expect(stageWin!.height).toBe(805);

    // Compact fallback on macOS without bridge must also use logical: true
    pet.setClickThrough(false);
    const compactWin = runtime.windows.find((w) => w.options.title === 'mac-retina');
    expect(compactWin).toBeDefined();
    expect(compactWin!.options.logical).toBe(true);

    app.quit();
  });

  test('macOS bridge is a safe no-op on non-darwin and forwards calls cleanly on darwin', () => {
    _resetMacOSBridgeForTest({ platform: 'linux' });
    expect(configureMacOSApplication({ accessory: true })).toBe(false);
    expect(configureMacOSWindow(1234n, { collectionBehavior: 337, level: 5 })).toBe(false);

    const calls: string[] = [];
    const mockBridge: MacOSBridge = {
      kind: 'mock',
      setActivationPolicy(p) {
        calls.push(`act:${p}`);
        return true;
      },
      configureWindow(h, b, l, o, u) {
        calls.push(`cfg:${h}:${b}:${l}:${o}:${u}`);
        return true;
      },
    };
    _resetMacOSBridgeForTest({ platform: 'darwin', bridge: mockBridge });
    expect(configureMacOSApplication({ accessory: true })).toBe(true);
    expect(configureMacOSWindow(99n, { collectionBehavior: 337, level: 5, unconstrainedFrame: true })).toBe(true);
    expect(calls).toEqual(['act:1', 'cfg:99:337:5:true:true']);
  });

  test('imports cleanly in headless Node/Bun without initializing native GUI', async () => {
    const srcMod = await import('../src/index.js');
    expect(typeof srcMod.PetApp).toBe('function');
    expect(typeof srcMod.Pet).toBe('function');

    const distUrl = new URL('../dist/index.js', import.meta.url);
    if (existsSync(fileURLToPath(distUrl))) {
      const distMod = await import(distUrl.href);
      expect(typeof distMod.PetApp).toBe('function');
      expect(typeof distMod.Pet).toBe('function');
    }

    const app = new PetApp({ platform: 'linux' });
    const pet = app.createPet({ id: 'headless', assetsDir: '/none', animations: { idle: ['i'] } });
    expect(pet.id).toBe('headless');
    expect(pet.isSleeping()).toBe(false);
    expect(pet.getSize()).toBe(462);
    app.quit();
  });
});
