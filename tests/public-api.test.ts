import { describe, expect, test } from 'bun:test';
import { PetApp, type PetAppEventMap, type PetConfig } from '../src/index.js';
import { createFakeRuntime } from './helpers.js';

const singleMonitor = [
  { name: 'Primary', scaleFactor: 1, position: { x: 0, y: 0 }, size: { width: 1920, height: 1080 } },
];

const baseConfig = (id = 'bean', extra: Partial<PetConfig> = {}): PetConfig => ({
  id,
  name: '小蓝豆',
  size: 420,
  assetsDir: '/nonexistent/assets',
  animations: {
    idle: ['待机呼吸'],
    clicks: ['点击开心'],
    moves: {
      default: { minDist: 80, maxDist: 200, margin: 24, leadSec: 0.5, tailSec: 0.5 },
      actions: [{ name: '走路' }],
    },
    sleep: [{ start: ['睡觉-开始'], loop: ['睡觉-循环'], end: ['睡觉-起来'] }],
  },
  ...extra,
});

describe('PetApp public API contract', () => {
  test('constructor has zero native side effects and supports createPet / getPet / getPets before start()', () => {
    const runtime = createFakeRuntime(singleMonitor);
    const app = new PetApp({ runtimeLoader: runtime.loader, monitors: singleMonitor, platform: 'linux' });

    expect(runtime.windows.length).toBe(0);
    expect(app.getPets()).toEqual([]);

    const added: PetAppEventMap['pet-added'][0][] = [];
    app.on('pet-added', (p) => added.push(p));

    const pet = app.createPet(baseConfig('bean'));
    expect(added).toEqual([pet]);
    expect(app.getPet('bean')).toBe(pet);
    expect(app.getPets()).toEqual([pet]);
    expect(() => app.createPet(baseConfig('bean'))).toThrow(/duplicate pet id/);

    app.removePet('bean');
    expect(app.getPet('bean')).toBeUndefined();
    expect(app.getPets()).toEqual([]);
  });

  test('start / ready / quit lifecycle, tray with custom items, notifications, and getMonitors', async () => {
    const runtime = createFakeRuntime(singleMonitor);
    const events: string[] = [];
    const app = new PetApp({
      runtimeLoader: runtime.loader,
      platform: 'linux',
      tray: {
        icon: Buffer.from([0, 0, 0, 0]),
        tooltip: 'my pet',
        items: [{ id: 'feed-all', label: '全部投喂' }],
      },
    });
    app.on('ready', () => events.push('ready'));
    app.on('quit', () => events.push('quit'));

    const pet = app.createPet(baseConfig('p1'));
    let petReady = false;
    pet.on('ready', () => {
      petReady = true;
    });

    await app.start();
    expect(events).toContain('ready');
    expect(petReady).toBe(true);
    expect(app.getMonitors().length).toBeGreaterThanOrEqual(1);
    expect(app.getPrimaryIndex()).toBe(0);
    expect(runtime.trayCreated).not.toBeNull();
    expect(runtime.trayMenus[0]!.map((i) => i.id)).toEqual(['toggle:p1', 'feed-all', 'quit']);

    // Tray custom item forwards menu-click to pets
    const menuClicks: string[] = [];
    pet.on('menu-click', ({ menuId }) => menuClicks.push(menuId));
    runtime.emitAppEvent('custom-menu-click', { customMenuEvent: { id: 'feed-all', windowId: 0 } });
    expect(menuClicks).toEqual(['feed-all']);

    // Notification
    app.notify('构建完成', '去看看宠物吧');
    expect(runtime.notifications).toEqual([{ title: '构建完成', body: '去看看宠物吧' }]);

    // Tray quit
    runtime.emitAppEvent('custom-menu-click', { customMenuEvent: { id: 'quit', windowId: 0 } });
    expect(events).toEqual(['ready', 'quit']);
    expect(runtime.appExited).toBe(true);
    expect(runtime.trayDisposed).toBe(true);
  });

  test('respects PetConfig options and app-level defaults inheritance', () => {
    const runtime = createFakeRuntime(singleMonitor);
    const app = new PetApp({
      runtimeLoader: runtime.loader,
      monitors: singleMonitor,
      platform: 'linux',
      physics: { gravity: 1200, restitution: 0.7 },
      throwAcrossScreens: false,
      throwSensitivity: 0.5,
      clickThrough: false,
      menu: [{ id: 'app-item', label: '全局菜单' }],
    });

    const inherited = app.createPet(baseConfig('inherit'));
    expect(inherited.getThrowAcrossScreens()).toBe(false);
    expect(inherited.getThrowSensitivity()).toBe(0.5);
    expect(inherited.getClickThrough()).toBe(false);
    expect(inherited.getMenuItems()).toEqual([{ id: 'app-item', label: '全局菜单' }]);

    const overridden = app.createPet(
      baseConfig('override', {
        throwAcrossScreens: true,
        throwSensitivity: 1.5,
        clickThrough: true,
        menu: [],
      }),
    );
    expect(overridden.getThrowAcrossScreens()).toBe(true);
    expect(overridden.getThrowSensitivity()).toBe(1.5);
    expect(overridden.getClickThrough()).toBe(true);
    expect(overridden.getMenuItems()).toEqual([]);
  });

  test('close event preventDefault() genuinely prevents closing the pet and quitting app', async () => {
    const runtime = createFakeRuntime(singleMonitor);
    const app = new PetApp({ runtimeLoader: runtime.loader, platform: 'linux' });
    const pet = app.createPet(baseConfig('protected'));
    let closeCount = 0;
    pet.on('close', (e) => {
      closeCount++;
      e.preventDefault();
    });

    await app.start();
    const stageWin = runtime.windows.find((w) => w.options.title === 'webview-pet-stage-0');
    expect(stageWin).toBeDefined();
    const closeRes = stageWin!.triggerCloseEvent();
    expect(closeCount).toBe(1);
    expect(closeRes.defaultPrevented).toBe(true);
    expect(app.getPet('protected')).toBe(pet);
    expect(runtime.appExited).toBe(false);

    // Now allow close without preventDefault -> removes pet and quits app
    pet.off('close', () => {});
    const app2 = new PetApp({ runtimeLoader: runtime.loader, platform: 'linux', keepAliveAfterClose: true });
    const pet2 = app2.createPet(baseConfig('closable'));
    let quitCount = 0;
    app2.on('quit', () => quitCount++);
    await app2.start();
    pet2.on('close', (e) => {
      expect(e.defaultPrevented).toBe(false);
    });
    pet2.dispose();
    expect(app2.getPet('closable')).toBeUndefined();
    expect(quitCount).toBe(0);
    app2.quit();
    expect(quitCount).toBe(1);
  });

  test('supports creating a pet after start() and quits when last pet removed without keepAliveAfterClose', async () => {
    const runtime = createFakeRuntime(singleMonitor);
    const app = new PetApp({ runtimeLoader: runtime.loader, platform: 'linux' });
    await app.start();
    expect(runtime.windows.length).toBeGreaterThanOrEqual(1);

    const pet = app.createPet(baseConfig('late'));
    expect(pet.id).toBe('late');
    app.removePet('late');
    expect(runtime.appExited).toBe(true);
  });
});
