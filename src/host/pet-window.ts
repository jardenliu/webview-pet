/**
 * PetWindow — owns one native pet window + its webview: command dispatch,
 * renderer event plumbing, the click-through policy and the taskbar watchdog.
 */
import {
  fixedIgnoreCursorEvents,
  initialIgnoreCursorEvents,
  normalizeClickThroughMode,
} from '../shared/click-through.js';
import {
  HOVER_RELEASE_MS,
  MACOS_PET_WINDOW_LEVEL,
  POINTER_POLL_MS,
  TASKBAR_WATCHDOG_MS,
  TOPMOST_WATCHDOG_MS,
  buildMacOSCollectionBehavior,
} from '../shared/constants.js';
import type { ClickThroughMode, HostCommand, RendererConfig } from '../shared/types.js';
import { createAssetHandler, type AssetContext } from './assets.js';
import type { WindowMetrics } from './geometry.js';
import {
  configureMacOSApplication,
  configureMacOSWindow,
  getMacOSCursorPosition,
  getMacOSWindowPosition,
  isMacOSLogicalCoordinateAvailable,
  setMacOSWindowPosition,
} from './macos-window.js';

export interface PetWindowCallbacks {
  onReady(): void;
  onEvent(type: string, payload: Record<string, unknown>): void;
  onClose(event: { preventDefault(): void; defaultPrevented: boolean }): void;
}

export interface PetWindowOptions {
  config: RendererConfig;
  metrics: WindowMetrics;
  assets: AssetContext;
  title: string;
  x: number;
  y: number;
  devtools: boolean;
  taskbarWatchdog: boolean;
  topmostWatchdog?: boolean | number;
  alwaysOnTop?: boolean;
  clickThrough?: ClickThroughMode;
  visibleOnAllWorkspaces?: boolean;
  showInFullscreen?: boolean;
  macosAccessory?: boolean;
  platform?: string;
  hoverReleaseMs: number;
  /** Use AppKit logical desktop coordinates on macOS (auto-enabled when native bridge supports it). */
  useLogicalPos?: boolean;
}

/** Payload of a moving pet, broadcast for cross-pet collision detection. */
export interface FlightState {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
}

type NativeApp = import('@webviewjs/webview').Application;
type NativeWindow = import('@webviewjs/webview').BrowserWindow;
type NativeWebview = import('@webviewjs/webview').Webview;

const jsString = (value: unknown): string =>
  JSON.stringify(value).replace(/[\u2028\u2029]/g, (c) => '\\u' + c.charCodeAt(0).toString(16));

export class PetWindow {
  readonly win: NativeWindow;
  readonly webview: NativeWebview;

  private readonly opts: PetWindowOptions;
  private readonly cb: PetWindowCallbacks;
  private config: RendererConfig;

  private queue: HostCommand[] = [];
  private ready = false;
  private disposed = false;
  private hidden = false;

  // Click-through policy state
  private clickThrough: ClickThroughMode;
  private interactive = false;
  private busy = false;
  private inputRects: Array<{ x: number; y: number; width: number; height: number }> = [];
  private hoverTimer: ReturnType<typeof setTimeout> | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private taskbarTimer: ReturnType<typeof setInterval> | null = null;
  private topmostTimer: ReturnType<typeof setInterval> | null = null;

  // Window position (physical px, top-left) and pet box position
  winX: number;
  winY: number;
  boxX: number;
  boxY: number;
  private lastRequestedWinX: number;
  private lastRequestedWinY: number;
  private macOSUnconstrained = false;
  private useLogicalPos: boolean;

  /** Last flight report (physical px, box top-left + velocity) or null at rest. */
  flight: FlightState | null = null;

  constructor(app: NativeApp, opts: PetWindowOptions, cb: PetWindowCallbacks) {
    this.opts = opts;
    this.cb = cb;
    this.config = opts.config;
    const platform = opts.platform ?? process.platform;
    this.useLogicalPos =
      opts.useLogicalPos ??
      Boolean(opts.config.logicalSpace || (platform === 'darwin' && isMacOSLogicalCoordinateAvailable()));
    this.winX = Math.round(opts.x - opts.metrics.marginL);
    this.winY = Math.round(opts.y - opts.metrics.marginT);
    this.boxX = Math.round(opts.x);
    this.boxY = Math.round(opts.y);
    this.lastRequestedWinX = this.winX;
    this.lastRequestedWinY = this.winY;

    const alwaysOnTop = opts.alwaysOnTop ?? true;
    const visibleOnAllWorkspaces = opts.visibleOnAllWorkspaces ?? true;
    this.clickThrough = normalizeClickThroughMode(opts.clickThrough ?? opts.config.clickThrough);

    const win = app.createBrowserWindow({
      title: opts.title,
      width: Math.round(opts.metrics.width),
      height: Math.round(opts.metrics.height),
      x: this.winX,
      y: this.winY,
      logical: this.useLogicalPos ? true : undefined,
      transparent: true,
      decorations: false,
      alwaysOnTop,
      alwaysOnBottom: false,
      visible: true,
      visibleOnAllWorkspaces,
      focused: false,
      resizable: false,
      maximizable: false,
      minimizable: false,
      windowsSkipTaskbar: true,
      windowsUndecoratedShadow: false,
      macosHasShadow: false,
    });
    this.win = win;
    win.setSkipTaskbar(true);
    try {
      win.setHasShadow(false);
    } catch {
      /* platform without shadow control */
    }

    win.registerProtocol('pet', createAssetHandler(opts.assets));

    const webview = win.createWebview({
      url: 'pet://localhost/index.html',
      transparent: true,
      autoplay: true,
      enableDevtools: opts.devtools,
    });
    this.webview = webview;
    try {
      webview.setBackgroundColor(0, 0, 0, 0);
    } catch {
      /* optional */
    }

    if (platform === 'darwin') {
      this.applyMacOSWindowBehavior(true);
    }

    webview.onIpcMessage((message) => this.handleIpc(message));
    win.on('close', (event) => this.cb.onClose(event));
    win.on('move', (e) => {
      if (this.useLogicalPos) {
        const actual = getMacOSWindowPosition(this.win.getNativeHandle());
        if (actual) {
          this.winX = Math.round(actual.x);
          this.winY = Math.round(actual.y);
        } else {
          const pos = this.win.getPosition(true);
          this.winX = Math.round(pos.x);
          this.winY = Math.round(pos.y);
        }
      } else {
        this.winX = e.x;
        this.winY = e.y;
      }
      this.syncBoxFromWindow();
      // If the OS shifted or clamped the window away from what was last requested,
      // sync the actual box position back to the renderer so coordinates never drift.
      if (
        this.ready &&
        (Math.abs(this.winX - this.lastRequestedWinX) >= 2 || Math.abs(this.winY - this.lastRequestedWinY) >= 2)
      ) {
        this.lastRequestedWinX = this.winX;
        this.lastRequestedWinY = this.winY;
        this.dispatchNow({ t: 'window-pos', x: this.boxX, y: this.boxY });
      }
    });

    if (opts.taskbarWatchdog && platform === 'win32') this.startTaskbarWatchdog();
    const wantTopmost = opts.topmostWatchdog ?? (platform === 'darwin' || platform === 'win32');
    if (alwaysOnTop && wantTopmost !== false) this.startTopmostWatchdog(wantTopmost);
    this.applyClickThroughPolicy();
  }

  // ── Positioning ────────────────────────────────────────────────────────────

  private syncBoxFromWindow(): void {
    this.boxX = this.winX + this.opts.metrics.marginL;
    this.boxY = this.winY + this.opts.metrics.marginT;
  }

  private setNativePosition(x: number, y: number): void {
    if (this.useLogicalPos) {
      const ok = setMacOSWindowPosition(this.win.getNativeHandle(), x, y);
      if (ok) return;
      this.win.setPosition(x, y, true);
      return;
    }
    this.win.setPosition(x, y, false);
  }

  /** Move the window so the pet box top-left lands on the given coordinates. */
  moveBoxTo(x: number, y: number): void {
    this.boxX = Math.round(x);
    this.boxY = Math.round(y);
    this.winX = this.boxX - this.opts.metrics.marginL;
    this.winY = this.boxY - this.opts.metrics.marginT;
    this.lastRequestedWinX = this.winX;
    this.lastRequestedWinY = this.winY;
    this.setNativePosition(this.winX, this.winY);
  }

  // ── Command dispatch ───────────────────────────────────────────────────────

  send(cmd: HostCommand): void {
    if (this.disposed) return;
    if (!this.ready) {
      this.queue.push(cmd);
      return;
    }
    this.dispatchNow(cmd);
  }

  private dispatchNow(cmd: HostCommand): void {
    try {
      this.webview.evaluateScript(`window.__petDispatch__ && window.__petDispatch__(${jsString(cmd)})`);
    } catch (err) {
      console.warn('[webview-pet] dispatch failed', err);
    }
  }

  private flush(): void {
    const q = this.queue;
    this.queue = [];
    for (const cmd of q) this.dispatchNow(cmd);
  }

  // ── Renderer → host events ─────────────────────────────────────────────────

  private handleIpc(message: { body: Buffer }): void {
    let type: string;
    let payload: Record<string, unknown>;
    try {
      const parsed = JSON.parse(message.body.toString('utf8')) as [string, Record<string, unknown>];
      type = parsed[0];
      payload = parsed[1] ?? {};
    } catch {
      return;
    }
    switch (type) {
      case 'ready':
        this.ready = true;
        this.flush();
        this.cb.onReady();
        return;
      case 'move-window': {
        const x = Math.round(Number(payload.x));
        const y = Math.round(Number(payload.y));
        if (Number.isFinite(x) && Number.isFinite(y)) {
          this.boxX = x + this.opts.metrics.marginL;
          this.boxY = y + this.opts.metrics.marginT;
          this.winX = x;
          this.winY = y;
          this.lastRequestedWinX = x;
          this.lastRequestedWinY = y;
          this.setNativePosition(x, y);
        }
        return;
      }
      case 'set-busy':
        this.busy = payload.busy === true;
        this.evaluateInteractive();
        this.cb.onEvent(type, payload);
        return;
      case 'input-regions':
        this.inputRects = Array.isArray(payload.rects) ? (payload.rects as typeof this.inputRects) : [];
        this.evaluateInteractive();
        this.cb.onEvent(type, payload);
        return;
      case 'flight': {
        const size = Number(payload.size) || this.config.size;
        const h = (size * 9) / 16;
        this.flight = {
          x: Number(payload.x) - size / 2,
          y: Number(payload.y) - h / 2,
          vx: Number(payload.vx) || 0,
          vy: Number(payload.vy) || 0,
          size,
        };
        this.cb.onEvent(type, payload);
        return;
      }
      case 'throw-end':
        this.flight = null;
        this.cb.onEvent(type, payload);
        return;
      case 'drag-start':
        this.flight = null;
        this.cb.onEvent(type, payload);
        return;
      default:
        this.cb.onEvent(type, payload);
        return;
    }
  }

  // ── Click-through policy ───────────────────────────────────────────────────

  private stopPointerPolling(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  private startPointerPolling(): void {
    if (this.pollTimer) return;
    this.pollTimer = setInterval(() => {
      if (this.disposed) return;
      try {
        this.evaluateInteractive();
      } catch {
        /* window may be gone */
      }
    }, POINTER_POLL_MS);
    this.pollTimer.unref?.();
  }

  private applyClickThroughPolicy(): void {
    if (this.disposed) return;
    if (this.hoverTimer) {
      clearTimeout(this.hoverTimer);
      this.hoverTimer = null;
    }
    const fixed = fixedIgnoreCursorEvents(this.clickThrough);
    if (fixed !== null) {
      this.stopPointerPolling();
      this.setInteractive(!fixed, true);
      return;
    }
    // `'auto'`: start click-through, poll cursor position to enable input over body/menus.
    this.setInteractive(!initialIgnoreCursorEvents('auto'), true);
    this.startPointerPolling();
    this.evaluateInteractive(true);
  }

  /** Update click-through mode at runtime. */
  setClickThrough(mode: ClickThroughMode): void {
    this.clickThrough = normalizeClickThroughMode(mode);
    this.config = { ...this.config, clickThrough: this.clickThrough };
    (this.opts as { clickThrough?: ClickThroughMode }).clickThrough = this.clickThrough;
    (this.opts as { config: RendererConfig }).config = this.config;
    this.applyClickThroughPolicy();
  }

  /** Current click-through mode. */
  getClickThrough(): ClickThroughMode {
    return this.clickThrough;
  }

  private getCursorPosition(): { x: number; y: number } | null {
    if (this.useLogicalPos) {
      const macCursor = getMacOSCursorPosition();
      if (macCursor) return macCursor;
      try {
        const raw = this.win.getCursorPosition(false);
        const primaryScale = this.win.getPrimaryMonitor()?.scaleFactor || 1;
        if (primaryScale > 0) return { x: raw.x / primaryScale, y: raw.y / primaryScale };
      } catch {
        return null;
      }
      return null;
    }
    try {
      return this.win.getCursorPosition(false);
    } catch {
      return null;
    }
  }

  private cursorInHit(): boolean {
    const cursor = this.getCursorPosition();
    if (!cursor) return false;
    const relX = cursor.x - this.winX;
    const relY = cursor.y - this.winY;
    const r = this.opts.metrics.hitRect;
    if (relX >= r.x && relX <= r.x + r.w && relY >= r.y && relY <= r.y + r.h) return true;
    for (const rect of this.inputRects) {
      if (relX >= rect.x && relX <= rect.x + rect.width && relY >= rect.y && relY <= rect.y + rect.height) {
        return true;
      }
    }
    return false;
  }

  private evaluateInteractive(force = false): void {
    if (this.disposed) return;
    const fixed = fixedIgnoreCursorEvents(this.clickThrough);
    if (fixed !== null) {
      if (this.hoverTimer) {
        clearTimeout(this.hoverTimer);
        this.hoverTimer = null;
      }
      this.setInteractive(!fixed, force);
      return;
    }
    const want = this.busy || this.cursorInHit();
    if (want) {
      if (this.hoverTimer) {
        clearTimeout(this.hoverTimer);
        this.hoverTimer = null;
      }
      this.setInteractive(true, force);
      return;
    }
    if (!this.interactive && !force) return;
    // Dwell before releasing: keeps click-drag sequences across the margin sane.
    if (this.hoverTimer) return;
    const releaseMs = force ? 0 : Math.max(0, this.opts.hoverReleaseMs ?? HOVER_RELEASE_MS);
    if (releaseMs === 0) {
      if (this.disposed || this.busy || this.cursorInHit()) return;
      this.setInteractive(false, true);
      return;
    }
    this.hoverTimer = setTimeout(
      () => {
        this.hoverTimer = null;
        if (this.disposed || this.clickThrough !== 'auto' || this.busy || this.cursorInHit()) return;
        this.setInteractive(false);
      },
      releaseMs,
    );
    this.hoverTimer.unref?.();
  }

  private setInteractive(next: boolean, force = false): void {
    if (!force && this.interactive === next) return;
    this.interactive = next;
    try {
      this.win.setIgnoreCursorEvents(!next);
    } catch {
      /* disposed */
    }
  }

  private startTaskbarWatchdog(): void {
    this.taskbarTimer = setInterval(() => {
      if (this.disposed) return;
      try {
        this.win.setSkipTaskbar(true);
      } catch {
        /* disposed */
      }
    }, TASKBAR_WATCHDOG_MS);
    this.taskbarTimer.unref?.();
  }

  private startTopmostWatchdog(setting: true | number): void {
    const interval =
      typeof setting === 'number' && Number.isFinite(setting) && setting > 0
        ? Math.max(1000, Math.floor(setting))
        : TOPMOST_WATCHDOG_MS;
    this.topmostTimer = setInterval(() => {
      if (this.disposed || this.hidden) return;
      try {
        if (!this.win.isVisible()) return;
        if (this.opts.alwaysOnTop ?? true) {
          this.win.setAlwaysOnTop(true);
        }
        if (this.platform === 'darwin') {
          this.applyMacOSWindowBehavior(false);
        }
      } catch {
        /* window may be gone */
      }
    }, interval);
    this.topmostTimer.unref?.();
  }

  private get platform(): string {
    return this.opts.platform ?? process.platform;
  }

  private applyMacOSWindowBehavior(orderFront: boolean): void {
    if (this.platform !== 'darwin') return;
    const alwaysOnTop = this.opts.alwaysOnTop ?? true;
    const visibleOnAllWorkspaces = this.opts.visibleOnAllWorkspaces ?? true;
    const showInFullscreen = this.opts.showInFullscreen ?? true;
    if (!alwaysOnTop && !visibleOnAllWorkspaces && !showInFullscreen) return;

    if (this.opts.macosAccessory ?? true) {
      configureMacOSApplication({ accessory: true });
    }

    const collectionBehavior = buildMacOSCollectionBehavior({
      visibleOnAllWorkspaces,
      showInFullscreen,
      ignoreWindowCycle: true,
      stationary: true,
    });
    const level = alwaysOnTop ? MACOS_PET_WINDOW_LEVEL : -1;
    const handle = this.win.getNativeHandle();
    const needReposition = !this.macOSUnconstrained;
    const ok = configureMacOSWindow(handle, {
      collectionBehavior,
      level,
      orderFront,
      unconstrainedFrame: true,
    });
    if (ok) {
      if (needReposition) {
        this.macOSUnconstrained = true;
        this.lastRequestedWinX = this.winX;
        this.lastRequestedWinY = this.winY;
        this.setNativePosition(this.winX, this.winY);
      }
    } else if (handle === 0n) {
      const retry = setTimeout(() => {
        if (this.disposed || this.hidden) return;
        try {
          const retried = configureMacOSWindow(this.win.getNativeHandle(), {
            collectionBehavior,
            level,
            orderFront,
            unconstrainedFrame: true,
          });
          if (retried && !this.macOSUnconstrained) {
            this.macOSUnconstrained = true;
            this.lastRequestedWinX = this.winX;
            this.lastRequestedWinY = this.winY;
            this.setNativePosition(this.winX, this.winY);
          }
        } catch {
          /* disposed */
        }
      }, 16);
      retry.unref?.();
    }
  }

  // ── Misc ───────────────────────────────────────────────────────────────────

  setConfig(config: RendererConfig): void {
    this.config = config;
    (this.opts as { config: RendererConfig }).config = config;
    this.send({ t: 'set-config', config });
  }

  updateGeometry(config: RendererConfig, metrics: WindowMetrics, x: number, y: number): void {
    this.config = config;
    (this.opts as { config: RendererConfig }).config = config;
    (this.opts as { metrics: WindowMetrics }).metrics = metrics;
    this.useLogicalPos = Boolean(config.logicalSpace || (this.platform === 'darwin' && isMacOSLogicalCoordinateAvailable()));
    this.win.setSize(Math.round(metrics.width), Math.round(metrics.height), this.useLogicalPos);
    this.moveBoxTo(x, y);
    this.send({ t: 'geometry', geometry: config.geometry, home: config.home });
    this.send({ t: 'set-config', config });
  }

  show(): void {
    this.hidden = false;
    try {
      this.win.show();
      this.win.setSkipTaskbar(true);
      if (this.opts.alwaysOnTop ?? true) {
        this.win.setAlwaysOnTop(true);
      }
      if (this.platform === 'darwin') {
        this.applyMacOSWindowBehavior(true);
        if (this.useLogicalPos) {
          this.setNativePosition(this.winX, this.winY);
        }
      }
      this.applyClickThroughPolicy();
    } catch {
      /* disposed */
    }
  }

  hide(): void {
    this.hidden = true;
    try {
      this.win.hide();
    } catch {
      /* disposed */
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.pollTimer) clearInterval(this.pollTimer);
    if (this.taskbarTimer) clearInterval(this.taskbarTimer);
    if (this.topmostTimer) clearInterval(this.topmostTimer);
    if (this.hoverTimer) clearTimeout(this.hoverTimer);
    this.pollTimer = null;
    this.taskbarTimer = null;
    this.topmostTimer = null;
    this.hoverTimer = null;
    try {
      this.webview.dispose();
    } catch {
      /* already gone */
    }
    try {
      this.win.dispose();
    } catch {
      /* already gone */
    }
  }
}
