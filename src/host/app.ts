/**
 * PetApp — application-level runtime managing the native event loop, unified
 * overlay stage windows (with compact fallback), system tray, notifications,
 * display topology watching, and multi-pet simulation loop.
 */
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { SIM_TICK_MS } from '../core/constants.js';
import type { PetEngineDefaults } from '../core/pet-engine.js';
import { World } from '../core/world.js';
import type {
  ClickThroughMode,
  MenuItemSpec,
  MonitorLike,
  PetAppOptions,
  PetConfig,
  PhysicsParams,
  ScreenWorkArea,
  ThrowSensitivity,
  TrayOptions,
} from '../types.js';
import { Pet } from './pet.js';

export type { PetAppOptions, TrayOptions };

export interface PetAppEventMap {
  ready: [];
  quit: [];
  'pet-added': [Pet];
  'pet-removed': [Pet];
}
import { normalizeClickThroughMode } from './platform/click-through.js';
import { getMacOSScreenGeometries, initMacOSBridge } from './platform/macos.js';
import type {
  NativeAppHandle,
  NativeRuntimeLoader,
  NativeTrayHandle,
  NativeTrayMenuItem,
} from './platform/types.js';
import { defaultRuntimeLoader } from './platform/webview-native.js';
import { StageManager } from './stage-window.js';

export interface PetAppInternalOptions extends PetAppOptions {
  /** @internal Injectable native runtime loader for headless testing. */
  runtimeLoader?: NativeRuntimeLoader;
  /** @internal Initial monitor override (useful in headless tests). */
  monitors?: MonitorLike[];
  /** @internal Initial primary monitor index override. */
  primaryIndex?: number;
}

type Listener = (...args: unknown[]) => void;

export class PetApp {
  private readonly options: PetAppInternalOptions;
  private readonly runtimeLoader: NativeRuntimeLoader;
  private readonly emitter = new EventEmitter();
  private readonly world: World;
  private readonly stageManager: StageManager;
  private readonly pets = new Map<string, Pet>();

  private nativeApp: NativeAppHandle | null = null;
  private tray: NativeTrayHandle | null = null;
  private started = false;
  private disposed = false;
  private simTimer: ReturnType<typeof setInterval> | null = null;
  private monitorTimer: ReturnType<typeof setInterval> | null = null;
  private lastSimAt = 0;
  private monitorsKey = '';

  constructor(options: PetAppInternalOptions = {}) {
    this.options = options;
    this.runtimeLoader = options.runtimeLoader ?? defaultRuntimeLoader;
    const platform = options.platform ?? process.platform;
    this.world = new World({
      monitors: options.monitors,
      primaryIndex: options.primaryIndex ?? 0,
      platform,
    });
    this.stageManager = new StageManager(this.world, {
      platform,
      devtools: options.devtools ?? false,
      taskbarWatchdog: options.taskbarWatchdog ?? true,
      topmostWatchdog: options.topmostWatchdog ?? (platform === 'darwin' || platform === 'win32'),
      alwaysOnTop: options.alwaysOnTop ?? true,
      clickThrough: normalizeClickThroughMode(options.clickThrough),
      visibleOnAllWorkspaces: options.visibleOnAllWorkspaces ?? true,
      showInFullscreen: options.showInFullscreen ?? true,
      macosAccessory: options.macosAccessory ?? true,
      keepAliveAfterClose: options.keepAliveAfterClose ?? false,
      onPetCloseRequested: (petId) => this.handlePetCloseRequest(petId),
      onAllWindowsClosed: () => this.quit(),
    });
  }

  // ── Events ─────────────────────────────────────────────────────────────────

  on<K extends keyof PetAppEventMap>(event: K, listener: (...args: PetAppEventMap[K]) => void): this {
    this.emitter.on(event, listener as Listener);
    return this;
  }

  once<K extends keyof PetAppEventMap>(event: K, listener: (...args: PetAppEventMap[K]) => void): this {
    this.emitter.once(event, listener as Listener);
    return this;
  }

  off<K extends keyof PetAppEventMap>(event: K, listener: (...args: PetAppEventMap[K]) => void): this {
    this.emitter.off(event, listener as Listener);
    return this;
  }

  // ── Pets ───────────────────────────────────────────────────────────────────

  /** Create a pet. Safe to call before or after `start()`. */
  createPet(config: PetConfig): Pet {
    if (this.disposed) {
      throw new Error('webview-pet: PetApp has already been disposed');
    }
    if (this.pets.has(config.id)) {
      throw new Error(`webview-pet: duplicate pet id "${config.id}"`);
    }
    const defaults: PetEngineDefaults = {
      physics: this.options.physics,
      throwAcrossScreens: this.options.throwAcrossScreens,
      throwSensitivity: this.options.throwSensitivity,
      clickThrough: this.options.clickThrough,
      menu: this.options.menu,
      alwaysOnTop: this.options.alwaysOnTop ?? true,
      visibleOnAllWorkspaces: this.options.visibleOnAllWorkspaces ?? true,
      showInFullscreen: this.options.showInFullscreen ?? true,
      platform: this.options.platform,
    };
    const engine = this.world.addPet(config, defaults);
    const pet = new Pet(engine, this.world, (disposedPet) => {
      this.handlePetDisposed(disposedPet);
    });
    this.pets.set(pet.id, pet);

    if (this.started) {
      const ctx = this.world.getContext();
      engine.activate(ctx.geometry, ctx.primaryIndex, ctx);
      this.stageManager.registerPet(engine);
      this.refreshTray();
    }

    this.emitter.emit('pet-added', pet);
    return pet;
  }

  /** Get a pet by id (works both before and after `start()`). */
  getPet(id: string): Pet | undefined {
    return this.pets.get(id);
  }

  /** All pets currently alive (in creation order). */
  getPets(): Pet[] {
    return [...this.pets.values()];
  }

  /** Remove a pet and release its resources. */
  removePet(id: string): void {
    const pet = this.pets.get(id);
    if (!pet) return;
    this.pets.delete(id);
    this.stageManager.unregisterPet(id);
    this.world.removePet(id);
    this.emitter.emit('pet-removed', pet);
    this.refreshTray();
    if (this.started && !this.options.keepAliveAfterClose && this.pets.size === 0) {
      this.quit();
    }
  }

  // ── Lifecycle ──────────────────────────────────────────────────────────────

  /** Start the runtime: initialize native loop, monitor geometry, stage windows, tray, and simulation tick. */
  async start(): Promise<void> {
    if (this.started || this.disposed) return;
    this.started = true;
    const platform = this.world.getPlatform();

    if (platform === 'darwin') {
      await initMacOSBridge();
    }

    const app = this.runtimeLoader.createApplication();
    this.nativeApp = app;
    this.stageManager.configureApp(app);

    app.on('custom-menu-click', (raw) => {
      const payload = raw as { customMenuEvent?: { id?: string } };
      this.handleTrayMenu(payload?.customMenuEvent?.id ?? '');
    });
    app.on('application-close-requested', () => this.quit());

    await app.whenReady({ autoRun: true });

    if (platform === 'darwin' && (this.options.macosAccessory ?? true)) {
      const { configureMacOSApplication } = await import('./platform/macos.js');
      configureMacOSApplication({ accessory: true });
    }

    if (platform === 'darwin' || (!this.options.monitors && this.pets.size === 0)) {
      this.refreshMonitors();
    }

    const ctx = this.world.getContext();
    for (const pet of this.pets.values()) {
      pet.engine.activate(ctx.geometry, ctx.primaryIndex, ctx);
      this.stageManager.registerPet(pet.engine);
    }

    if (!this.options.monitors && platform !== 'darwin' && this.pets.size > 0) {
      this.refreshMonitors();
    }
    this.monitorsKey = this.computeMonitorKey();

    this.createTray();
    this.startSimulationLoop();
    this.startMonitorWatch();
    this.emitter.emit('ready');
  }

  /** Send a native system notification. */
  notify(title: string, body = ''): void {
    try {
      this.runtimeLoader.showNotification(title, body);
    } catch {
      /* unsupported */
    }
  }

  /** Quit the app: stop loops, dispose all pets/windows/tray, and exit native loop. */
  quit(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.simTimer) clearInterval(this.simTimer);
    if (this.monitorTimer) clearInterval(this.monitorTimer);
    this.simTimer = null;
    this.monitorTimer = null;

    const allPets = [...this.pets.values()];
    this.pets.clear();
    for (const pet of allPets) {
      pet.dispose();
    }
    this.stageManager.dispose();
    this.world.dispose();
    this.tray = null;
    this.emitter.emit('quit');
    try {
      this.nativeApp?.exit();
    } catch {
      /* already exiting */
    }
    this.nativeApp = null;
  }

  // ── Monitors ───────────────────────────────────────────────────────────────

  /** Current monitor descriptors (physical px on Win/Linux; AppKit logical points on macOS). */
  getMonitors(): MonitorLike[] {
    if (this.nativeApp && !this.options.monitors) {
      this.refreshMonitors();
    }
    return this.world.getMonitors();
  }

  /** Index of the primary monitor in `getMonitors()`. */
  getPrimaryIndex(): number {
    if (this.nativeApp && !this.options.monitors) {
      this.refreshMonitors();
    }
    return this.world.getPrimaryIndex();
  }

  private refreshMonitors(): void {
    const platform = this.world.getPlatform();
    if (platform === 'darwin') {
      const macScreens = getMacOSScreenGeometries();
      if (macScreens && macScreens.length > 0) {
        const monitors: MonitorLike[] = macScreens.map((s, idx) => ({
          name: `Screen ${idx + 1}`,
          scaleFactor: s.scaleFactor,
          position: { x: Math.round(s.logical.x), y: Math.round(s.logical.y) },
          size: { width: Math.round(s.logical.width), height: Math.round(s.logical.height) },
          insets: { ...s.insets },
        }));
        this.world.setMonitors(monitors, 0);
        return;
      }
      // macOS fallback when native ObjC bridge is unavailable (e.g. clang / Xcode CLT missing):
      // Tao's getAvailableMonitors() reports physical pixels, so divide by scaleFactor to obtain
      // AppKit logical points so logical: true windows always fill the full display (never 1/4!).
      const native = this.stageManager.readNativeMonitors();
      if (native && native.monitors.length > 0) {
        const existing = this.world.getMonitors();
        const logicalMonitors: MonitorLike[] = native.monitors.map((m, idx) => {
          const scale = m.scaleFactor > 0 ? m.scaleFactor : 1;
          const prev = existing[idx];
          return {
            name: m.name,
            scaleFactor: scale,
            position: { x: Math.round(m.position.x / scale), y: Math.round(m.position.y / scale) },
            size: {
              width: Math.max(1, Math.round(m.size.width / scale)),
              height: Math.max(1, Math.round(m.size.height / scale)),
            },
            ...(prev?.insets ? { insets: { ...prev.insets } } : {}),
          };
        });
        this.world.setMonitors(logicalMonitors, native.primaryIndex);
        return;
      }
      return;
    }

    const native = this.stageManager.readNativeMonitors();
    if (native && native.monitors.length > 0) {
      this.world.setMonitors(native.monitors, native.primaryIndex);
    }
  }

  private startSimulationLoop(): void {
    this.lastSimAt = Date.now();
    this.simTimer = setInterval(() => {
      if (this.disposed) return;
      const now = Date.now();
      const dt = Math.min((now - this.lastSimAt) / 1000, 0.05);
      this.lastSimAt = now;
      this.world.setReduceMotion(prefersReducedMotionSafe());
      this.world.tick(dt);
      this.stageManager.flushDirtyPets();
    }, SIM_TICK_MS);
    this.simTimer.unref?.();
  }

  private startMonitorWatch(): void {
    this.monitorTimer = setInterval(() => {
      if (this.disposed) return;
      if (this.world.getPlatform() === 'darwin') {
        if (!this.options.monitors) {
          this.refreshMonitors();
        }
      } else {
        const native = this.stageManager.readNativeMonitors();
        if (native && native.monitors.length > 0) {
          this.world.setMonitors(native.monitors, native.primaryIndex);
        }
      }
      const key = this.computeMonitorKey();
      if (key !== this.monitorsKey) {
        this.monitorsKey = key;
      }
    }, 5000);
    this.monitorTimer.unref?.();
  }

  private computeMonitorKey(): string {
    const monitors = this.world.getMonitors();
    const primary = this.world.getPrimaryIndex();
    return (
      `${primary}:` +
      monitors
        .map((m) => {
          const ins = m.insets;
          const k = ins ? `/${ins.left},${ins.top},${ins.right},${ins.bottom}` : '';
          return `${m.position.x},${m.position.y},${m.size.width}x${m.size.height}@${m.scaleFactor}${k}`;
        })
        .join('|')
    );
  }

  // ── Tray ───────────────────────────────────────────────────────────────────

  private createTray(): void {
    const trayOpts = this.options.tray;
    if (!trayOpts || !this.nativeApp) return;
    try {
      this.tray = this.nativeApp.createTrayIcon({
        id: 'webview-pet',
        icon: { data: toIconBytes(trayOpts.icon) },
        tooltip: trayOpts.tooltip ?? 'webview-pet',
        menu: { items: this.buildTrayMenuItems() },
      });
      this.stageManager.setTray(this.tray);
    } catch (err) {
      console.warn('[webview-pet] tray creation failed', err);
      this.tray = null;
    }
  }

  private buildTrayMenuItems(): NativeTrayMenuItem[] {
    const items: NativeTrayMenuItem[] = [];
    for (const pet of this.pets.values()) {
      items.push({ id: `toggle:${pet.id}`, label: `${pet.name} (${pet.id})` });
    }
    if (this.options.tray?.items) {
      for (const custom of this.options.tray.items) {
        items.push({ id: custom.id, label: custom.label });
      }
    }
    if (!this.options.tray?.hideQuit) {
      items.push({ id: 'quit', label: '退出' });
    }
    return items;
  }

  private refreshTray(): void {
    if (!this.tray) return;
    try {
      this.tray.setMenu({ items: this.buildTrayMenuItems() });
    } catch {
      /* disposed */
    }
  }

  private handleTrayMenu(id: string): void {
    if (!id) return;
    if (id === 'quit') {
      this.quit();
      return;
    }
    if (id.startsWith('toggle:')) {
      const pet = this.pets.get(id.slice(7));
      if (!pet) return;
      if (pet.engine.hidden) pet.show();
      else pet.hide();
      return;
    }
    for (const pet of this.pets.values()) {
      pet.engine.onMenuClick(id);
    }
  }

  // ── Internal close/dispose hooks ───────────────────────────────────────────

  private handlePetCloseRequest(petId: string): void {
    const pet = this.pets.get(petId);
    if (!pet) return;
    if (pet.engine.requestClose()) {
      this.removePet(petId);
    }
  }

  private handlePetDisposed(pet: Pet): void {
    if (!this.pets.has(pet.id)) return;
    this.pets.delete(pet.id);
    this.stageManager.unregisterPet(pet.id);
    this.emitter.emit('pet-removed', pet);
    this.refreshTray();
    if (this.started && !this.options.keepAliveAfterClose && this.pets.size === 0) {
      this.quit();
    }
  }
}

function toIconBytes(icon: string | Uint8Array): Buffer {
  if (typeof icon === 'string') return readFileSync(icon);
  return Buffer.isBuffer(icon) ? icon : Buffer.from(icon);
}

function prefersReducedMotionSafe(): boolean {
  return false;
}

export type { ClickThroughMode, MenuItemSpec, PhysicsParams, ScreenWorkArea, ThrowSensitivity };
