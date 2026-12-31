/**
 * StageManager — manages the Unified Overlay Stage Window(s) and on-demand
 * Compact Pet Windows, bridging the authoritative `World` to the declarative
 * WebView view layer with minimal, batched IPC.
 */
import { computePetCanvasHeight, resolveRect } from '../core/math.js';
import type { PetEngine } from '../core/pet-engine.js';
import type { World } from '../core/world.js';
import type {
  ClickThroughMode,
  InteractiveRect,
  LocalBounds,
  ScreenWorkArea,
  ViewCommand,
  ViewEvent,
} from '../types.js';
import { createAssetProtocolHandler, safeJsonStringify, type AssetPetInfo } from './assets.js';
import {
  ClickThroughController,
  shouldUseCompactWindow,
} from './platform/click-through.js';
import {
  buildMacOSCollectionBehavior,
  configureMacOSApplication,
  configureMacOSWindow,
  getMacOSCursorPosition,
  MACOS_PET_WINDOW_LEVEL,
  resolveMacOSBridgeSync,
} from './platform/macos.js';
import type {
  NativeAppHandle,
  NativeMonitor,
  NativeWindowHandle,
  NativeWebviewHandle,
} from './platform/types.js';

export interface StageHostOptions {
  platform: string;
  devtools: boolean;
  taskbarWatchdog: boolean;
  topmostWatchdog: boolean | number;
  alwaysOnTop: boolean;
  clickThrough: ClickThroughMode;
  visibleOnAllWorkspaces: boolean;
  showInFullscreen: boolean;
  macosAccessory: boolean;
  keepAliveAfterClose: boolean;
  onPetCloseRequested: (petId: string) => void;
  onAllWindowsClosed?: () => void;
  onWorkAreaReported?: (workArea: ScreenWorkArea) => void;
}

interface WindowSurface {
  id: string;
  mode: 'stage' | 'compact';
  monitorIndex: number;
  compactPetId: string | null;
  origin: { x: number; y: number };
  width: number;
  height: number;
  scaleFactor: number;
  useLogicalPos: boolean;
  win: NativeWindowHandle;
  webview: NativeWebviewHandle;
  ready: boolean;
  disposed: boolean;
  hidden: boolean;
  pendingCommands: ViewCommand[];
  petIds: Set<string>;
  clickThrough: ClickThroughController | null;
  menuOpenPetId: string | null;
  menuScreenRects: InteractiveRect[];
  cssToScreenScale: number;
  zeroCursorTicks: number;
  isWaylandNoCursor: boolean;
  macOSConfigured: boolean;
}

const TASKBAR_WATCHDOG_INTERVAL_MS = 3_000;
const DEFAULT_TOPMOST_INTERVAL_MS = 10_000;

export class StageManager {
  private readonly stages = new Map<number, WindowSurface>();
  private readonly compacts = new Map<string, WindowSurface>();
  private readonly petSurface = new Map<string, WindowSurface>();
  private readonly unsubs = new Map<string, Array<() => void>>();
  private readonly dirtyPets = new Set<string>();
  private readonly enginesById = new Map<string, PetEngine>();

  private app: NativeAppHandle | null = null;
  private world: World;
  private opts: StageHostOptions;
  private utilityWindow: NativeWindowHandle | null = null;
  private workAreaApplied = false;
  private disposed = false;
  private flushScheduled = false;
  private taskbarTimer: ReturnType<typeof setInterval> | null = null;
  private topmostTimer: ReturnType<typeof setInterval> | null = null;
  private tray: import('./platform/types.js').NativeTrayHandle | null = null;

  constructor(world: World, opts: StageHostOptions) {
    this.world = world;
    this.opts = { ...opts };
  }

  configureApp(app: NativeAppHandle): void {
    this.app = app;
    this.world.onGeometryChange(() => {
      if (!this.disposed && this.app) {
        this.reconcileAllSurfaces();
      }
    });
  }

  updateOptions(patch: Partial<StageHostOptions>): void {
    this.opts = { ...this.opts, ...patch };
  }

  setTray(tray: import('./platform/types.js').NativeTrayHandle | null): void {
    this.tray = tray;
  }

  // ── Monitor discovery ──────────────────────────────────────────────────────

  readNativeMonitors(): { monitors: NativeMonitor[]; primaryIndex: number } | null {
    if (!this.app) return null;
    try {
      const existing = this.firstLiveWindow();
      const win = existing ?? this.ensureUtilityWindow();
      const raw = win.getAvailableMonitors();
      if (!raw || raw.length === 0) return null;
      const primary = win.getPrimaryMonitor();
      let primaryIndex = 0;
      if (primary) {
        const idx = raw.findIndex(
          (m) =>
            m.position.x === primary.position.x &&
            m.position.y === primary.position.y &&
            m.size.width === primary.size.width &&
            m.size.height === primary.size.height,
        );
        if (idx >= 0) primaryIndex = idx;
      }
      return { monitors: raw, primaryIndex };
    } catch {
      return null;
    }
  }

  private firstLiveWindow(): NativeWindowHandle | null {
    for (const s of this.stages.values()) {
      if (!s.disposed) return s.win;
    }
    for (const c of this.compacts.values()) {
      if (!c.disposed) return c.win;
    }
    return null;
  }

  private ensureUtilityWindow(): NativeWindowHandle {
    if (!this.utilityWindow && this.app) {
      this.utilityWindow = this.app.createBrowserWindow({
        title: 'webview-pet-monitor',
        width: 1,
        height: 1,
        x: -32000,
        y: -32000,
        visible: false,
        decorations: false,
        transparent: true,
      });
    }
    return this.utilityWindow!;
  }

  // ── Lifecycle & Pet attachment ─────────────────────────────────────────────

  syncAllPets(): void {
    if (this.disposed || !this.app) return;
    for (const engine of this.enginesById.values()) {
      this.ensurePetAttached(engine);
    }
    this.pruneUnusedSurfaces();
    this.startWatchdogs();
  }

  registerPet(engine: PetEngine): void {
    if (this.disposed) return;
    this.enginesById.set(engine.id, engine);

    const unsubs: Array<() => void> = [];
    unsubs.push(
      engine.onStateChange(() => {
        if (this.disposed) return;
        this.markDirty(engine.id);
      }),
    );
    unsubs.push(
      engine.onImmediateChange(() => {
        if (this.disposed || !this.app) return;
        this.dirtyPets.delete(engine.id);
        this.ensurePetAttached(engine);
      }),
    );
    unsubs.push(
      engine.onVideoPlay((video) => {
        if (this.disposed) return;
        const surface = this.petSurface.get(engine.id);
        if (!surface) return;
        if (!engine.hidden && surface.hidden) {
          surface.hidden = false;
          surface.win.show();
        }
        this.sendToSurface(surface, { t: 'play-video', id: engine.id, video });
      }),
    );
    unsubs.push(
      engine.onSquash((depth) => {
        if (this.disposed) return;
        const surface = this.petSurface.get(engine.id);
        if (surface) this.sendToSurface(surface, { t: 'squash', id: engine.id, depth });
      }),
    );
    unsubs.push(
      engine.onMenuEvent((ev) => {
        if (this.disposed) return;
        const surface = this.petSurface.get(engine.id);
        if (!surface) return;
        if (ev.type === 'open' && ev.x !== undefined && ev.y !== undefined && ev.items) {
          const bounds = this.computeVisibleBoundsForSurface(surface);
          surface.menuOpenPetId = engine.id;
          surface.menuScreenRects = [];
          surface.clickThrough?.setMenuState(true, []);
          this.sendToSurface(surface, {
            t: 'menu-open',
            petId: engine.id,
            x: ev.x,
            y: ev.y,
            items: ev.items,
            bounds,
            fontFamily: engine.font.family,
          });
        } else if (ev.type === 'close') {
          if (surface.menuOpenPetId === engine.id) {
            surface.menuOpenPetId = null;
            surface.menuScreenRects = [];
            surface.clickThrough?.setMenuState(false, []);
          }
          this.sendToSurface(surface, { t: 'menu-close', petId: engine.id });
        }
      }),
    );
    unsubs.push(
      engine.onSoundPlay((src) => {
        if (this.disposed) return;
        const surface = this.petSurface.get(engine.id);
        if (surface) this.sendToSurface(surface, { t: 'click-sound', src });
      }),
    );

    this.unsubs.set(engine.id, unsubs);
    if (this.app) {
      this.ensurePetAttached(engine);
    }
  }

  unregisterPet(petId: string): void {
    this.dirtyPets.delete(petId);
    this.enginesById.delete(petId);
    const list = this.unsubs.get(petId);
    if (list) {
      for (const fn of list) fn();
      this.unsubs.delete(petId);
    }
    const surface = this.petSurface.get(petId);
    if (surface) {
      this.detachPetFromSurface(petId, surface);
      this.petSurface.delete(petId);
    }
    const compact = this.compacts.get(petId);
    if (compact) {
      this.disposeSurface(compact);
      this.compacts.delete(petId);
    }
    this.pruneUnusedSurfaces();
  }

  /** Flush any queued visual state updates immediately (called at end of world tick & commands). */
  flushDirtyPets(): void {
    if (this.dirtyPets.size === 0) return;
    const ids = [...this.dirtyPets];
    this.dirtyPets.clear();
    for (const id of ids) {
      const engine = this.enginesById.get(id);
      if (!engine || engine.isDisposed()) continue;
      this.ensurePetAttached(engine);
    }
  }

  private markDirty(petId: string): void {
    this.dirtyPets.add(petId);
    if (!this.flushScheduled) {
      this.flushScheduled = true;
      queueMicrotask(() => {
        this.flushScheduled = false;
        this.flushDirtyPets();
      });
    }
  }

  // ── Surface Reconciliation (Unified Stage vs Compact Window) ───────────────

  private ensurePetAttached(engine: PetEngine): void {
    if (!this.app || this.disposed) return;
    const platform = this.world.getPlatform();
    const existingSurface = this.petSurface.get(engine.id);
    const isWaylandNoCursor = existingSurface?.isWaylandNoCursor ?? false;
    const needCompact = shouldUseCompactWindow({
      clickThrough: engine.clickThrough,
      platform,
      isWaylandNoCursor,
    });
    const targetMonitorIdx = Math.min(
      engine.monitorIndex(this.world.getGeometry()),
      Math.max(0, this.world.getGeometry().areas.length - 1),
    );

    const wantsNewSurface =
      !existingSurface ||
      existingSurface.disposed ||
      (needCompact && existingSurface.mode !== 'compact') ||
      (!needCompact && existingSurface.mode !== 'stage') ||
      (!needCompact && existingSurface.monitorIndex !== targetMonitorIdx);

    if (wantsNewSurface) {
      if (existingSurface && !existingSurface.disposed) {
        this.detachPetFromSurface(engine.id, existingSurface);
        this.petSurface.delete(engine.id);
      }
      const nextSurface = needCompact
        ? this.ensureCompactSurface(engine)
        : this.ensureStageSurface(targetMonitorIdx);
      this.attachPetToSurface(engine, nextSurface);
      this.petSurface.set(engine.id, nextSurface);
      this.pruneUnusedSurfaces();
    }

    this.syncPetToSurface(engine);
  }

  private reconcileAllSurfaces(): void {
    const ids = [...this.enginesById.keys()];
    for (const id of ids) {
      const engine = this.enginesById.get(id);
      if (!engine || engine.isDisposed()) continue;
      const surface = this.petSurface.get(id);
      if (surface && surface.mode === 'stage') {
        this.repositionStageSurface(surface);
      }
      this.ensurePetAttached(engine);
    }
    this.pruneUnusedSurfaces();
  }

  private attachPetToSurface(engine: PetEngine, surface: WindowSurface): void {
    surface.petIds.add(engine.id);
    const visual = engine.getVisualState(surface.origin.x, surface.origin.y, surface.cssToScreenScale);
    if (surface.ready) {
      this.sendToSurface(surface, { t: 'pet-upsert', pet: visual });
      if (engine.activeVideo) {
        this.sendToSurface(surface, { t: 'play-video', id: engine.id, video: engine.activeVideo });
      }
    }
    if (surface.mode === 'stage') {
      this.updateStageWindowAttributes(surface);
      this.updateClickThroughForSurface(surface);
    } else {
      this.updateCompactWindowBounds(surface, engine);
      this.updateClickThroughForSurface(surface);
    }
  }

  private detachPetFromSurface(petId: string, surface: WindowSurface): void {
    surface.petIds.delete(petId);
    if (surface.menuOpenPetId === petId) {
      surface.menuOpenPetId = null;
      surface.menuScreenRects = [];
      surface.clickThrough?.setMenuState(false, []);
    }
    if (!surface.disposed && surface.ready) {
      this.sendToSurface(surface, { t: 'pet-remove', id: petId });
    }
  }

  private syncPetToSurface(engine: PetEngine): void {
    if (!this.app || this.disposed) return;
    const surface = this.petSurface.get(engine.id);
    if (!surface || surface.disposed) return;

    // Handle visibility
    if (surface.mode === 'compact') {
      surface.hidden = engine.hidden;
      if (engine.hidden) surface.win.hide();
      else {
        surface.win.show();
        this.updateCompactWindowBounds(surface, engine);
      }
    } else {
      const anyVisible = this.hasVisiblePetOnSurface(surface);
      if (surface.hidden === anyVisible) {
        surface.hidden = !anyVisible;
        if (anyVisible) {
          surface.win.show();
          this.updateStageWindowAttributes(surface);
        } else {
          surface.win.hide();
        }
      }
    }

    if (surface.ready) {
      const visual = engine.getVisualState(surface.origin.x, surface.origin.y, surface.cssToScreenScale);
      this.sendToSurface(surface, { t: 'pet-patch', id: engine.id, patch: visual });
    }

    this.updateClickThroughForSurface(surface);
  }

  // ── Unified Stage Surface creation ─────────────────────────────────────────

  private ensureStageSurface(monitorIndex: number): WindowSurface {
    const existing = this.stages.get(monitorIndex);
    if (existing && !existing.disposed) return existing;

    const geometry = this.world.getGeometry();
    const area = geometry.areas[monitorIndex] ?? geometry.hull;
    const panel = geometry.panels[monitorIndex] ?? area;
    const monitors = this.world.getMonitors();
    const scaleFactor = monitors[monitorIndex]?.scaleFactor ?? 1;
    const platform = this.world.getPlatform();

    const isMac = platform === 'darwin';
    const hasMacFrameControl = isMac && Boolean(resolveMacOSBridgeSync()?.setWindowFrame);
    // On macOS, AppKit NSWindow coordinates and sizes ALWAYS operate in logical points (`logical: true`),
    // even when clang / Xcode CLT is unavailable or when running under Node.js without setWindowFrame.
    const useLogicalPos = isMac;
    // With unconstrained AppKit frame control, cover the full monitor panel; otherwise align to
    // usable work area `area` (with ready-time self-healing) so AppKit never clips or halves the window.
    const frame = hasMacFrameControl ? panel : area;
    const originX = Math.round(frame.x);
    const originY = Math.max(0, Math.round(frame.y));
    const width = Math.max(1, Math.round(frame.width));
    const height = Math.max(1, Math.round(frame.height));

    const win = this.app!.createBrowserWindow({
      title: `webview-pet-stage-${monitorIndex}`,
      width,
      height,
      x: originX,
      y: originY,
      logical: useLogicalPos ? true : undefined,
      transparent: true,
      decorations: false,
      alwaysOnTop: this.opts.alwaysOnTop,
      alwaysOnBottom: false,
      visible: true,
      visibleOnAllWorkspaces: this.opts.visibleOnAllWorkspaces,
      focused: false,
      resizable: false,
      maximizable: false,
      minimizable: false,
      windowsSkipTaskbar: true,
      windowsUndecoratedShadow: false,
      macosHasShadow: false,
    });
    try {
      win.setSkipTaskbar(true);
    } catch {
      /* optional */
    }
    try {
      win.setHasShadow?.(false);
    } catch {
      /* optional */
    }

    const webview = this.createStageWebview(win);
    const surface: WindowSurface = {
      id: `stage:${monitorIndex}`,
      mode: 'stage',
      monitorIndex,
      compactPetId: null,
      origin: { x: originX, y: originY },
      width,
      height,
      scaleFactor,
      useLogicalPos,
      win,
      webview,
      ready: false,
      disposed: false,
      hidden: false,
      pendingCommands: [],
      petIds: new Set(),
      clickThrough: null,
      menuOpenPetId: null,
      menuScreenRects: [],
      cssToScreenScale: 1,
      zeroCursorTicks: 0,
      isWaylandNoCursor: false,
      macOSConfigured: false,
    };

    this.wireSurfaceEvents(surface);
    this.stages.set(monitorIndex, surface);
    this.applyMacOSWindowBehavior(surface, true);
    this.initClickThrough(surface);
    return surface;
  }

  private repositionStageSurface(surface: WindowSurface): void {
    if (surface.disposed) return;
    const geometry = this.world.getGeometry();
    const area = geometry.areas[surface.monitorIndex] ?? geometry.hull;
    const panel = geometry.panels[surface.monitorIndex] ?? area;
    const platform = this.world.getPlatform();
    const frame = platform === 'darwin' && surface.useLogicalPos ? panel : area;
    const originX = Math.round(frame.x);
    const originY = Math.max(0, Math.round(frame.y));
    const width = Math.max(1, Math.round(frame.width));
    const height = Math.max(1, Math.round(frame.height));

    if (
      originX === surface.origin.x &&
      originY === surface.origin.y &&
      width === surface.width &&
      height === surface.height
    ) {
      return;
    }

    surface.origin = { x: originX, y: originY };
    surface.width = width;
    surface.height = height;

    if (surface.useLogicalPos) {
      const bridge = resolveMacOSBridgeSync();
      const setFrame = bridge?.setWindowFrame;
      const ok = bridge && setFrame ? setFrame.call(bridge, surface.win.getNativeHandle(), originX, originY, width, height) : false;
      if (!ok) {
        surface.win.setSize(width, height, true);
        surface.win.setPosition(originX, originY, true);
      }
    } else {
      surface.win.setSize(width, height, false);
      surface.win.setPosition(originX, originY, false);
    }

    if (surface.ready) {
      this.sendToSurface(surface, this.buildStageInitCommand(surface));
      for (const petId of surface.petIds) {
        const engine = this.enginesById.get(petId);
        if (engine) {
          this.sendToSurface(surface, {
            t: 'pet-patch',
            id: engine.id,
            patch: engine.getVisualState(surface.origin.x, surface.origin.y, surface.cssToScreenScale),
          });
        }
      }
    }
  }

  private updateStageWindowAttributes(surface: WindowSurface): void {
    const pets = this.petsOnSurface(surface);
    const anyAlwaysOnTop = pets.some((p) => p.alwaysOnTop);
    surface.win.setAlwaysOnTop(anyAlwaysOnTop);
    this.applyMacOSWindowBehavior(surface, false);
  }

  // ── Compact Pet Window creation (clickThrough: false / Wayland fallback) ───

  private ensureCompactSurface(engine: PetEngine): WindowSurface {
    const existing = this.compacts.get(engine.id);
    if (existing && !existing.disposed) return existing;

    const geom = this.world.getGeometry();
    const area = resolveRect(
      geom.areas,
      engine.boxX + engine.size / 2,
      engine.boxY + computePetCanvasHeight(engine.size) / 2,
    ) ?? geom.areas[0] ?? geom.hull;
    const metrics = computeCompactMetrics(engine, area, this.world.getPlatform());
    const useLogicalPos = this.world.getPlatform() === 'darwin';

    const win = this.app!.createBrowserWindow({
      title: engine.name,
      width: Math.round(metrics.width),
      height: Math.round(metrics.height),
      x: Math.round(metrics.winX),
      y: Math.round(metrics.winY),
      logical: useLogicalPos ? true : undefined,
      transparent: true,
      decorations: false,
      alwaysOnTop: engine.alwaysOnTop,
      alwaysOnBottom: false,
      visible: !engine.hidden,
      visibleOnAllWorkspaces: engine.visibleOnAllWorkspaces,
      focused: false,
      resizable: false,
      maximizable: false,
      minimizable: false,
      windowsSkipTaskbar: true,
      windowsUndecoratedShadow: false,
      macosHasShadow: false,
    });
    try {
      win.setSkipTaskbar(true);
    } catch {
      /* optional */
    }
    try {
      win.setHasShadow?.(false);
    } catch {
      /* optional */
    }

    const webview = this.createStageWebview(win, engine.id);
    const surface: WindowSurface = {
      id: `compact:${engine.id}`,
      mode: 'compact',
      monitorIndex: engine.monitorIndex(geom),
      compactPetId: engine.id,
      origin: { x: metrics.winX, y: metrics.winY },
      width: metrics.width,
      height: metrics.height,
      scaleFactor: 1,
      useLogicalPos,
      win,
      webview,
      ready: false,
      disposed: false,
      hidden: engine.hidden,
      pendingCommands: [],
      petIds: new Set(),
      clickThrough: null,
      menuOpenPetId: null,
      menuScreenRects: [],
      cssToScreenScale: 1,
      zeroCursorTicks: 0,
      isWaylandNoCursor: this.world.getPlatform() === 'linux',
      macOSConfigured: false,
    };

    this.wireSurfaceEvents(surface);
    this.compacts.set(engine.id, surface);
    this.applyMacOSWindowBehavior(surface, true);
    this.initClickThrough(surface);
    return surface;
  }

  private updateCompactWindowBounds(surface: WindowSurface, engine: PetEngine): void {
    const geom = this.world.getGeometry();
    const area = resolveRect(
      geom.areas,
      engine.boxX + engine.size / 2,
      engine.boxY + computePetCanvasHeight(engine.size) / 2,
    ) ?? geom.areas[0] ?? geom.hull;
    const m = computeCompactMetrics(engine, area, this.world.getPlatform());
    const winX = Math.round(m.winX);
    const winY = Math.round(m.winY);
    const width = Math.round(m.width);
    const height = Math.round(m.height);

    const sizeChanged = width !== surface.width || height !== surface.height;
    const posChanged = winX !== surface.origin.x || winY !== surface.origin.y;
    if (!sizeChanged && !posChanged) return;

    surface.origin = { x: winX, y: winY };
    surface.width = width;
    surface.height = height;

    if (sizeChanged) {
      surface.win.setSize(width, height, surface.useLogicalPos);
    }
    if (surface.useLogicalPos && posChanged) {
      const bridge = resolveMacOSBridgeSync();
      const setFrame = bridge?.setWindowFrame;
      const ok = bridge && setFrame ? setFrame.call(bridge, surface.win.getNativeHandle(), winX, winY, width, height) : false;
      if (!ok) {
        surface.win.setPosition(winX, winY, true);
      }
    } else if (posChanged) {
      surface.win.setPosition(winX, winY, false);
    }

    if (surface.ready && sizeChanged) {
      this.sendToSurface(surface, this.buildStageInitCommand(surface));
    }
  }

  // ── Webview & IPC wiring ───────────────────────────────────────────────────

  private createStageWebview(win: NativeWindowHandle, singlePetId?: string): NativeWebviewHandle {
    const assetHandler = createAssetProtocolHandler({
      defaultPlatform: this.world.getPlatform(),
      resolvePet: (petId?: string): AssetPetInfo | null => {
        if (petId) {
          const eng = this.enginesById.get(petId);
          if (!eng || eng.isDisposed()) return null;
          return {
            assetsDir: eng.config.assetsDir,
            fontFile: eng.font.file,
            platform: eng.platform,
            animationFormat: eng.animationFormat,
          };
        }
        if (singlePetId) {
          const eng = this.enginesById.get(singlePetId);
          if (eng && !eng.isDisposed()) {
            return {
              assetsDir: eng.config.assetsDir,
              fontFile: eng.font.file,
              platform: eng.platform,
              animationFormat: eng.animationFormat,
            };
          }
        }
        const first = this.enginesById.values().next().value as PetEngine | undefined;
        if (!first || first.isDisposed()) return null;
        return {
          assetsDir: first.config.assetsDir,
          fontFile: first.font.file,
          platform: first.platform,
          animationFormat: first.animationFormat,
        };
      },
    });

    win.registerProtocol('pet', assetHandler);

    const webview = win.createWebview({
      url: 'pet://localhost/index.html',
      transparent: true,
      autoplay: true,
      enableDevtools: this.opts.devtools,
      enableDragRegionHelpers: false,
    });
    try {
      webview.setBackgroundColor?.(0, 0, 0, 0);
    } catch {
      /* optional */
    }
    return webview;
  }

  private wireSurfaceEvents(surface: WindowSurface): void {
    surface.webview.onIpcMessage((msg) => {
      if (surface.disposed) return;
      this.handleViewEvent(surface, msg.body);
    });

    surface.win.on('close', (rawEvent) => {
      const ev = rawEvent as { preventDefault?: () => void };
      if (surface.mode === 'compact' && surface.compactPetId) {
        this.opts.onPetCloseRequested(surface.compactPetId);
      } else {
        for (const petId of [...surface.petIds]) {
          this.opts.onPetCloseRequested(petId);
        }
      }
      // If any closed pet called preventDefault() or still exists alive, cancel native close.
      const anyPrevented =
        surface.mode === 'compact' && surface.compactPetId
          ? this.enginesById.has(surface.compactPetId) && !this.enginesById.get(surface.compactPetId)!.isDisposed()
          : [...surface.petIds].some((id) => this.enginesById.has(id) && !this.enginesById.get(id)!.isDisposed());
      if (anyPrevented) {
        ev.preventDefault?.();
        return;
      }
      this.disposeSurface(surface);
      if (!this.opts.keepAliveAfterClose && this.enginesById.size === 0) {
        this.opts.onAllWindowsClosed?.();
      }
    });
  }

  private handleViewEvent(surface: WindowSurface, rawBody: Buffer): void {
    let ev: ViewEvent;
    try {
      ev = JSON.parse(rawBody.toString('utf8')) as ViewEvent;
    } catch {
      return;
    }

    switch (ev.t) {
      case 'ready': {
        surface.ready = true;
        if (ev.viewportWidth > 0 && surface.width > 0) {
          surface.cssToScreenScale = surface.width / ev.viewportWidth;
        }
        // Re-apply macOS first-mouse hook now that WKWebView has mounted its native subviews,
        // and verify/heal the stage window size against the real logical screen dimensions.
        const isMac = this.world.getPlatform() === 'darwin';
        const hasMacScreenBridge = isMac && Boolean(resolveMacOSBridgeSync()?.getScreenGeometries);
        if (isMac) {
          this.applyMacOSWindowBehavior(surface, false);
          if (surface.mode === 'stage' && !this.opts.onWorkAreaReported) {
            this.healMacOSStageGeometry(surface, ev, hasMacScreenBridge);
          }
        }
        const shouldApplyWorkArea = !surface.useLogicalPos || (isMac && !hasMacScreenBridge);
        if (ev.screenWorkArea && shouldApplyWorkArea && !this.workAreaApplied) {
          this.opts.onWorkAreaReported?.(ev.screenWorkArea);
          if (this.world.applyScreenWorkArea(ev.screenWorkArea)) {
            this.workAreaApplied = true;
            if (isMac && surface.mode === 'stage') {
              this.repositionStageSurface(surface);
            }
          }
        }
        this.sendToSurface(surface, this.buildStageInitCommand(surface));
        for (const petId of surface.petIds) {
          const engine = this.enginesById.get(petId);
          if (!engine || engine.isDisposed()) continue;
          this.sendToSurface(surface, {
            t: 'pet-upsert',
            pet: engine.getVisualState(surface.origin.x, surface.origin.y, surface.cssToScreenScale),
          });
          if (engine.activeVideo) {
            this.sendToSurface(surface, { t: 'play-video', id: engine.id, video: engine.activeVideo });
          }
          engine.markReady();
        }
        const queued = surface.pendingCommands.splice(0);
        for (const cmd of queued) {
          this.dispatchNow(surface, cmd);
        }
        return;
      }

      case 'work-area': {
        const isMac = this.world.getPlatform() === 'darwin';
        const hasMacScreenBridge = isMac && Boolean(resolveMacOSBridgeSync()?.getScreenGeometries);
        if ((!surface.useLogicalPos || (isMac && !hasMacScreenBridge)) && ev.screenWorkArea) {
          this.opts.onWorkAreaReported?.(ev.screenWorkArea);
          if (this.world.applyScreenWorkArea(ev.screenWorkArea)) {
            this.workAreaApplied = true;
            if (isMac && surface.mode === 'stage') {
              this.repositionStageSurface(surface);
            }
          }
        }
        return;
      }

      case 'pointer-down': {
        const engine = this.enginesById.get(ev.petId);
        if (!engine) return;
        if (ev.cssToScreenScale > 0) surface.cssToScreenScale = ev.cssToScreenScale;
        engine.onPointerDown(
          {
            clientX: ev.clientX,
            clientY: ev.clientY,
            screenX: surface.origin.x + ev.clientX * surface.cssToScreenScale,
            screenY: surface.origin.y + ev.clientY * surface.cssToScreenScale,
            button: ev.button,
            buttons: ev.buttons,
            pointerId: ev.pointerId,
            cssToScreenScale: surface.cssToScreenScale,
          },
          this.world.getContext(),
        );
        surface.clickThrough?.setDragging(engine.dragging);
        return;
      }

      case 'pointer-move': {
        const engine = this.enginesById.get(ev.petId);
        if (!engine) return;
        if (ev.cssToScreenScale > 0) surface.cssToScreenScale = ev.cssToScreenScale;
        engine.onPointerMove(
          {
            clientX: ev.clientX,
            clientY: ev.clientY,
            screenX: surface.origin.x + ev.clientX * surface.cssToScreenScale,
            screenY: surface.origin.y + ev.clientY * surface.cssToScreenScale,
            button: 0,
            buttons: ev.buttons,
            pointerId: ev.pointerId,
            cssToScreenScale: surface.cssToScreenScale,
          },
          this.world.getContext(),
        );
        if (engine.dragging) surface.clickThrough?.setDragging(true);
        return;
      }

      case 'pointer-up': {
        const engine = this.enginesById.get(ev.petId);
        if (!engine) return;
        if (ev.cssToScreenScale > 0) surface.cssToScreenScale = ev.cssToScreenScale;
        engine.onPointerUp(
          {
            clientX: ev.clientX,
            clientY: ev.clientY,
            screenX: surface.origin.x + ev.clientX * surface.cssToScreenScale,
            screenY: surface.origin.y + ev.clientY * surface.cssToScreenScale,
            button: 0,
            buttons: ev.buttons,
            pointerId: ev.pointerId,
            cssToScreenScale: surface.cssToScreenScale,
          },
          ev.cancelled,
          this.world.getContext(),
        );
        surface.clickThrough?.setDragging(false);
        return;
      }

      case 'click': {
        const engine = this.enginesById.get(ev.petId);
        if (!engine) return;
        engine.onClick(ev.x, ev.y, ev.button, this.world.getContext());
        return;
      }

      case 'context-menu': {
        const engine = this.enginesById.get(ev.petId);
        if (!engine) return;
        if (ev.cssToScreenScale > 0) surface.cssToScreenScale = ev.cssToScreenScale;
        engine.onContextMenu(
          { clientX: ev.clientX, clientY: ev.clientY, cssToScreenScale: surface.cssToScreenScale },
          surface.origin,
        );
        return;
      }

      case 'menu-click': {
        const engine = this.enginesById.get(ev.petId);
        engine?.onMenuClick(ev.menuId);
        return;
      }

      case 'menu-closed': {
        const engine = this.enginesById.get(ev.petId);
        engine?.closeMenu();
        if (surface.menuOpenPetId === ev.petId) {
          surface.menuOpenPetId = null;
          surface.menuScreenRects = [];
          surface.clickThrough?.setMenuState(false, []);
        }
        return;
      }

      case 'menu-rects': {
        const s = surface.cssToScreenScale > 0 ? surface.cssToScreenScale : 1;
        surface.menuScreenRects = ev.rects.map((r) => ({
          x: surface.origin.x + r.x * s,
          y: surface.origin.y + r.y * s,
          width: r.width * s,
          height: r.height * s,
        }));
        if (surface.menuOpenPetId) {
          surface.clickThrough?.setMenuScreenRects(surface.menuScreenRects);
        }
        return;
      }

      case 'blur': {
        if (surface.menuOpenPetId) {
          this.enginesById.get(surface.menuOpenPetId)?.closeMenu();
          surface.menuOpenPetId = null;
          surface.menuScreenRects = [];
          surface.clickThrough?.setMenuState(false, []);
        }
        return;
      }

      case 'video-ended': {
        this.enginesById.get(ev.petId)?.onVideoEnded(ev.seq, ev.name, ev.source);
        return;
      }

      case 'video-duration': {
        this.enginesById.get(ev.petId)?.onVideoDuration(ev.seq, ev.durationSec);
        return;
      }

      case 'video-error': {
        this.enginesById.get(ev.petId)?.onVideoError(ev.seq, ev.reason);
        return;
      }
    }
  }

  private buildStageInitCommand(surface: WindowSurface): ViewCommand {
    const firstPet = this.petsOnSurface(surface)[0];
    const isMac = this.world.getPlatform() === 'darwin';
    return {
      t: 'stage-init',
      mode: surface.mode,
      originX: surface.origin.x,
      originY: surface.origin.y,
      width: surface.width,
      height: surface.height,
      logicalSpace: surface.useLogicalPos,
      platform: this.world.getPlatform(),
      isMacWebKit: isMac,
      font: firstPet?.font ?? { family: "'Segoe UI', 'Microsoft YaHei', sans-serif", size: 15, file: null },
    };
  }

  private computeVisibleBoundsForSurface(surface: WindowSurface): LocalBounds {
    return {
      left: 0,
      top: 0,
      right: Math.max(1, Math.round(surface.width / (surface.cssToScreenScale || 1))),
      bottom: Math.max(1, Math.round(surface.height / (surface.cssToScreenScale || 1))),
    };
  }

  private sendToSurface(surface: WindowSurface, cmd: ViewCommand): void {
    if (surface.disposed) return;
    if (!surface.ready) {
      surface.pendingCommands.push(cmd);
      return;
    }
    this.dispatchNow(surface, cmd);
  }

  private dispatchNow(surface: WindowSurface, cmd: ViewCommand): void {
    try {
      surface.webview.evaluateScript(`window.__petViewDispatch__ && window.__petViewDispatch__(${safeJsonStringify(cmd)})`);
    } catch (err) {
      console.warn('[webview-pet] view dispatch failed', err);
    }
  }

  // ── Click-Through & macOS Window Behavior ──────────────────────────────────

  private initClickThrough(surface: WindowSurface): void {
    const platform = this.world.getPlatform();
    const ct = new ClickThroughController({
      mode: this.effectiveClickThroughForSurface(surface),
      hoverReleaseMs: this.effectiveHoverReleaseMsForSurface(surface),
      getCursorPosition: () => this.readCursorForSurface(surface),
      getBodyRects: () => this.bodyRectsForSurface(surface),
      setIgnoreCursorEvents: (ignore) => {
        if (!surface.disposed) surface.win.setIgnoreCursorEvents(ignore);
      },
    });
    surface.clickThrough = ct;
    ct.start();

    // On Linux, detect Wayland where getCursorPosition() always returns (0, 0).
    if (platform === 'linux' && surface.mode === 'stage') {
      const c = this.readCursorForSurface(surface);
      if (!c || (c.x === 0 && c.y === 0)) {
        surface.zeroCursorTicks++;
        if (surface.zeroCursorTicks >= 4) {
          surface.isWaylandNoCursor = true;
          // Migrate any 'auto' pets on this surface to compact windows so they stay clickable.
          for (const petId of [...surface.petIds]) {
            const eng = this.enginesById.get(petId);
            if (eng && eng.clickThrough === 'auto') {
              this.petSurface.delete(petId);
              this.ensurePetAttached(eng);
            }
          }
        }
      }
    }
  }

  private updateClickThroughForSurface(surface: WindowSurface): void {
    if (!surface.clickThrough || surface.disposed) return;
    const mode = this.effectiveClickThroughForSurface(surface);
    surface.clickThrough.setMode(mode);
    surface.clickThrough.setHoverReleaseMs(this.effectiveHoverReleaseMsForSurface(surface));
    if (surface.ready) {
      this.sendToSurface(surface, { t: 'click-through', mode });
    }
  }

  private effectiveClickThroughForSurface(surface: WindowSurface): ClickThroughMode {
    const pets = this.petsOnSurface(surface);
    if (surface.mode === 'compact') {
      const p = pets[0];
      if (p && p.clickThrough === true) return true;
      return false;
    }
    if (pets.length > 0 && pets.every((p) => p.clickThrough === true)) return true;
    if (pets.some((p) => p.clickThrough === false)) return false;
    return 'auto';
  }

  private effectiveHoverReleaseMsForSurface(surface: WindowSurface): number {
    const pets = this.petsOnSurface(surface);
    if (pets.length === 0) return 400;
    return Math.max(...pets.map((p) => p.hoverReleaseMs));
  }

  private bodyRectsForSurface(surface: WindowSurface): LocalBounds[] {
    const rects: LocalBounds[] = [];
    for (const petId of surface.petIds) {
      const engine = this.enginesById.get(petId);
      if (!engine || engine.hidden || engine.isDisposed()) continue;
      rects.push(engine.getBodyRect());
    }
    return rects;
  }

  private readCursorForSurface(surface: WindowSurface): { x: number; y: number } | null {
    if (surface.useLogicalPos) {
      const macCursor = getMacOSCursorPosition();
      if (macCursor) return macCursor;
      try {
        return surface.win.getCursorPosition(true);
      } catch {
        return null;
      }
    }
    try {
      return surface.win.getCursorPosition(false);
    } catch {
      return null;
    }
  }

  private applyMacOSWindowBehavior(surface: WindowSurface, orderFront: boolean): void {
    if (this.world.getPlatform() !== 'darwin' || surface.disposed) return;
    const pets = this.petsOnSurface(surface);
    const alwaysOnTop = pets.length > 0 ? pets.some((p) => p.alwaysOnTop) : this.opts.alwaysOnTop;
    const visibleOnAllWorkspaces =
      pets.length > 0 ? pets.some((p) => p.visibleOnAllWorkspaces) : this.opts.visibleOnAllWorkspaces;
    const showInFullscreen =
      pets.length > 0 ? pets.some((p) => p.showInFullscreen) : this.opts.showInFullscreen;
    const accessory = this.opts.macosAccessory ?? true;

    if (accessory) {
      configureMacOSApplication({ accessory: true });
    }

    const collectionBehavior = buildMacOSCollectionBehavior({
      visibleOnAllWorkspaces,
      showInFullscreen,
      ignoreWindowCycle: true,
      stationary: true,
    });
    const level = alwaysOnTop ? MACOS_PET_WINDOW_LEVEL : -1;
    const handle = surface.win.getNativeHandle();
    const ok = configureMacOSWindow(handle, {
      collectionBehavior,
      level,
      orderFront,
      unconstrainedFrame: true,
    });
    if (ok) {
      surface.macOSConfigured = true;
      if (surface.useLogicalPos) {
        const bridge = resolveMacOSBridgeSync();
        const setFrame = bridge?.setWindowFrame;
        if (bridge && setFrame) {
          setFrame.call(bridge, handle, surface.origin.x, surface.origin.y, surface.width, surface.height);
        }
      }
    }
  }

  /**
   * Verify on WKWebView ready that the macOS stage window matches the true
   * AppKit logical display size (`window.screen.width/height`). If Tao or a
   * missing ObjC bridge created a shrunken / half-DPI window (e.g. 1/4 of
   * top-left corner on Retina 2x), immediately correct the monitor geometry
   * and resize the window back to full logical screen dimensions.
   */
  private healMacOSStageGeometry(
    surface: WindowSurface,
    ev: { viewportWidth: number; viewportHeight: number; screenWidth?: number; screenHeight?: number; screenWorkArea?: ScreenWorkArea },
    hasMacScreenBridge: boolean,
  ): void {
    const scrW = Number(ev.screenWidth) || 0;
    const scrH = Number(ev.screenHeight) || 0;
    const vpW = Number(ev.viewportWidth) || 0;
    const vpH = Number(ev.viewportHeight) || 0;
    if (!(scrW > 0 && scrH > 0)) return;

    // Detect half-DPI / shrunken window: either the window viewport itself is half the logical screen,
    // or the configured stage width disagrees significantly with the logical screen width.
    const viewportTooSmall =
      (vpW > 0 && vpW < scrW * 0.75) ||
      (vpH > 0 && vpH < scrH * 0.65 && !ev.screenWorkArea);
    const configuredMismatch =
      !hasMacScreenBridge && (Math.abs(surface.width - scrW) > 8 || Math.abs(surface.height - scrH) > 8);

    if (!viewportTooSmall && !configuredMismatch) return;

    // Recompute monitor list around this screen's exact AppKit logical bounds.
    const currentMonitors = this.world.getMonitors();
    const idx = Math.max(0, Math.min(surface.monitorIndex, currentMonitors.length - 1));
    const nextMonitors = currentMonitors.map((m, i) => {
      if (i !== idx) return m;
      const wa = ev.screenWorkArea;
      const insets = wa
        ? {
            left: Math.max(0, Math.round(wa.x)),
            top: Math.max(0, Math.round(wa.y)),
            right: Math.max(0, Math.round(scrW - (wa.x + wa.width))),
            bottom: Math.max(0, Math.round(scrH - (wa.y + wa.height))),
          }
        : m.insets;
      return {
        ...m,
        position: { x: 0, y: 0 },
        size: { width: Math.round(scrW), height: Math.round(scrH) },
        ...(insets ? { insets } : {}),
      };
    });
    this.world.setMonitors(nextMonitors, this.world.getPrimaryIndex());
    surface.useLogicalPos = true;
    const geom = this.world.getGeometry();
    const target = resolveRect(
      geom.areas,
      surface.origin.x + surface.width / 2,
      surface.origin.y + surface.height / 2,
    );
    const hasFrameBridge = Boolean(resolveMacOSBridgeSync()?.setWindowFrame);
    const frame = hasFrameBridge
      ? geom.panels[surface.monitorIndex] ?? target ?? geom.hull
      : target ?? { x: 0, y: 0, width: Math.round(scrW), height: Math.round(scrH) };
    if (frame) {
      surface.origin = { x: Math.round(frame.x), y: Math.max(0, Math.round(frame.y)) };
      surface.width = Math.max(1, Math.round(frame.width));
      surface.height = Math.max(1, Math.round(frame.height));
      const bridge = resolveMacOSBridgeSync();
      const setFrame = bridge?.setWindowFrame;
      if (bridge && setFrame) {
        setFrame.call(bridge, surface.win.getNativeHandle(), surface.origin.x, surface.origin.y, surface.width, surface.height);
      } else {
        surface.win.setSize(surface.width, surface.height, true);
        surface.win.setPosition(surface.origin.x, surface.origin.y, true);
      }
      surface.cssToScreenScale = 1;
    }
  }

  // ── Watchdogs & Cleanup ────────────────────────────────────────────────────

  private startWatchdogs(): void {
    const platform = this.world.getPlatform();
    if (this.opts.taskbarWatchdog && platform === 'win32' && !this.taskbarTimer) {
      this.taskbarTimer = setInterval(() => {
        for (const s of [...this.stages.values(), ...this.compacts.values()]) {
          if (s.disposed || s.hidden) continue;
          try {
            s.win.setSkipTaskbar(true);
          } catch {
            /* disposed */
          }
        }
      }, TASKBAR_WATCHDOG_INTERVAL_MS);
      this.taskbarTimer.unref?.();
    }

    if (!this.topmostTimer) {
      let intervalMs = 0;
      let want = false;
      for (const eng of this.enginesById.values()) {
        if (!eng.alwaysOnTop) continue;
        const setting = eng.topmostWatchdog ?? this.opts.topmostWatchdog ?? (platform === 'darwin' || platform === 'win32');
        if (setting === true) {
          want = true;
          intervalMs = intervalMs > 0 ? Math.min(intervalMs, DEFAULT_TOPMOST_INTERVAL_MS) : DEFAULT_TOPMOST_INTERVAL_MS;
        } else if (typeof setting === 'number' && Number.isFinite(setting) && setting > 0) {
          want = true;
          const ms = Math.max(1000, Math.floor(setting));
          intervalMs = intervalMs > 0 ? Math.min(intervalMs, ms) : ms;
        }
      }
      if (want && intervalMs > 0) {
        this.topmostTimer = setInterval(() => {
          for (const s of [...this.stages.values(), ...this.compacts.values()]) {
            if (s.disposed || s.hidden) continue;
            try {
              s.win.setAlwaysOnTop(true);
              if (platform === 'darwin') this.applyMacOSWindowBehavior(s, false);
            } catch {
              /* disposed */
            }
          }
        }, intervalMs);
        this.topmostTimer.unref?.();
      }
    }
  }

  private pruneUnusedSurfaces(): void {
    for (const [idx, surface] of [...this.stages.entries()]) {
      if (surface.petIds.size === 0 && !surface.menuOpenPetId) {
        this.disposeSurface(surface);
        this.stages.delete(idx);
      }
    }
    for (const [petId, surface] of [...this.compacts.entries()]) {
      if (surface.petIds.size === 0) {
        this.disposeSurface(surface);
        this.compacts.delete(petId);
      }
    }
  }

  private disposeSurface(surface: WindowSurface): void {
    if (surface.disposed) return;
    surface.disposed = true;
    surface.clickThrough?.dispose();
    surface.clickThrough = null;
    try {
      surface.webview.dispose();
    } catch {
      /* already gone */
    }
    try {
      surface.win.dispose();
    } catch {
      /* already gone */
    }
  }

  private petsOnSurface(surface: WindowSurface): PetEngine[] {
    const out: PetEngine[] = [];
    for (const id of surface.petIds) {
      const e = this.enginesById.get(id);
      if (e && !e.isDisposed()) out.push(e);
    }
    return out;
  }

  private hasVisiblePetOnSurface(surface: WindowSurface): boolean {
    return this.petsOnSurface(surface).some((p) => !p.hidden);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.taskbarTimer) clearInterval(this.taskbarTimer);
    if (this.topmostTimer) clearInterval(this.topmostTimer);
    this.taskbarTimer = null;
    this.topmostTimer = null;
    for (const list of this.unsubs.values()) {
      for (const fn of list) fn();
    }
    this.unsubs.clear();
    this.dirtyPets.clear();
    this.enginesById.clear();
    this.petSurface.clear();
    for (const s of this.stages.values()) this.disposeSurface(s);
    this.stages.clear();
    for (const c of this.compacts.values()) this.disposeSurface(c);
    this.compacts.clear();
    try {
      this.tray?.dispose();
    } catch {
      /* already gone */
    }
    this.tray = null;
    try {
      this.utilityWindow?.dispose();
    } catch {
      /* already gone */
    }
    this.utilityWindow = null;
  }
}

function computeCompactMetrics(
  engine: PetEngine,
  area: { x: number; y: number; width: number; height: number },
  platform: string,
): { winX: number; winY: number; width: number; height: number; padX: number; padTop: number } {
  const canvasH = computePetCanvasHeight(engine.size);
  const padX = Math.max(12, Math.round(engine.size * 0.14));
  const padBottom = Math.max(12, Math.round(engine.size * 0.14));
  const padTop = Math.max(72, Math.round(engine.font.size * 5 + 18), Math.round(engine.size * 0.45));
  const width = engine.size + padX * 2;
  const height = canvasH + padTop + padBottom;
  let winX = Math.round(engine.boxX - padX);
  let winY = Math.round(engine.boxY - padTop);
  if (platform === 'win32') {
    winY = Math.max(winY, Math.round(area.y));
  }
  return { winX, winY, width, height, padX, padTop };
}
