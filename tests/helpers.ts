/**
 * Headless mock native runtime loader for testing PetApp and StageManager
 * without initializing GTK / Cocoa / WebView2.
 */
import { EventEmitter } from 'node:events';
import type {
  NativeAppHandle,
  NativeBrowserWindowOptions,
  NativeMonitor,
  NativeRuntimeLoader,
  NativeTrayMenuItem,
  NativeTrayOptions,
  NativeWebviewHandle,
  NativeWindowHandle,
} from '../src/host/platform/types.js';

export interface FakeWindowRecord {
  id: number;
  options: NativeBrowserWindowOptions;
  x: number;
  y: number;
  width: number;
  height: number;
  visible: boolean;
  alwaysOnTop: boolean;
  skipTaskbar: boolean;
  ignoreCursorEvents: boolean;
  ignoreHistory: boolean[];
  positionHistory: Array<{ x: number; y: number }>;
  sizeHistory: Array<{ width: number; height: number }>;
  disposed: boolean;
  protocolSchemes: string[];
  cursorPos: { x: number; y: number };
  monitors: NativeMonitor[];
  primaryMonitor: NativeMonitor | null;
  emitEvent(event: string, payload?: unknown): void;
  triggerReady(opts?: { viewportWidth?: number; viewportHeight?: number; dpr?: number }): void;
  triggerIpc(msg: Record<string, unknown>): void;
  dispatchedScripts: string[];
  triggerCloseEvent(): { defaultPrevented: boolean };
}

export interface FakeAppHarness {
  loader: NativeRuntimeLoader;
  appExited: boolean;
  notifications: Array<{ title: string; body: string }>;
  windows: FakeWindowRecord[];
  trayCreated: NativeTrayOptions | null;
  trayMenus: Array<{ items: NativeTrayMenuItem[] }>;
  trayDisposed: boolean;
  emitAppEvent(event: string, payload?: unknown): void;
  setDefaultMonitors(monitors: NativeMonitor[], primary?: NativeMonitor | null): void;
}

export function createFakeRuntime(initialMonitors?: NativeMonitor[], primaryMonitor?: NativeMonitor | null): FakeAppHarness {
  const appEmitter = new EventEmitter();
  let nextWinId = 1;
  let defaultMonitors: NativeMonitor[] = initialMonitors ?? [
    { name: 'Primary', scaleFactor: 1, position: { x: 0, y: 0 }, size: { width: 1920, height: 1080 } },
  ];
  let defaultPrimary: NativeMonitor | null = primaryMonitor ?? defaultMonitors[0] ?? null;

  const harness: FakeAppHarness = {
    loader: {
      createApplication(): NativeAppHandle {
        return {
          on(event, listener) {
            appEmitter.on(event, listener);
          },
          async whenReady() {
            appEmitter.emit('ready', { event: 'ready' });
          },
          createBrowserWindow(options: NativeBrowserWindowOptions): NativeWindowHandle {
            const id = nextWinId++;
            const winEmitter = new EventEmitter();
            let ipcHandler: ((msg: { body: Buffer }) => void) | null = null;
            const dispatchedScripts: string[] = [];
            const protocolSchemes: string[] = [];
            const ignoreHistory: boolean[] = [];
            const positionHistory: Array<{ x: number; y: number }> = [];
            const sizeHistory: Array<{ width: number; height: number }> = [];

            const rec: FakeWindowRecord = {
              id,
              options,
              x: options.x,
              y: options.y,
              width: options.width,
              height: options.height,
              visible: options.visible ?? true,
              alwaysOnTop: options.alwaysOnTop ?? false,
              skipTaskbar: Boolean(options.windowsSkipTaskbar),
              ignoreCursorEvents: false,
              ignoreHistory,
              positionHistory,
              sizeHistory,
              disposed: false,
              protocolSchemes,
              cursorPos: { x: 0, y: 0 },
              monitors: defaultMonitors.map((m) => ({ ...m })),
              primaryMonitor: defaultPrimary ? { ...defaultPrimary } : null,
              dispatchedScripts,
              emitEvent(event, payload) {
                winEmitter.emit(event, payload);
              },
              triggerReady(opts) {
                ipcHandler?.({
                  body: Buffer.from(
                    JSON.stringify({
                      t: 'ready',
                      viewportWidth: opts?.viewportWidth ?? rec.width,
                      viewportHeight: opts?.viewportHeight ?? rec.height,
                      dpr: opts?.dpr ?? 1,
                    }),
                  ),
                });
              },
              triggerIpc(msg) {
                ipcHandler?.({ body: Buffer.from(JSON.stringify(msg)) });
              },
              triggerCloseEvent() {
                let prevented = false;
                winEmitter.emit('close', {
                  event: 'close',
                  get defaultPrevented() {
                    return prevented;
                  },
                  preventDefault() {
                    prevented = true;
                  },
                });
                return { defaultPrevented: prevented };
              },
            };
            harness.windows.push(rec);

            const webview: NativeWebviewHandle = {
              onIpcMessage(handler) {
                ipcHandler = handler;
              },
              evaluateScript(js: string) {
                dispatchedScripts.push(js);
              },
              setBackgroundColor() {},
              openDevtools() {},
              dispose() {},
            };

            return {
              getNativeHandle: () => BigInt(id * 1000),
              isVisible: () => rec.visible,
              show: () => {
                rec.visible = true;
              },
              hide: () => {
                rec.visible = false;
              },
              setPosition(x, y) {
                rec.x = x;
                rec.y = y;
                positionHistory.push({ x, y });
              },
              getPosition: () => ({ x: rec.x, y: rec.y }),
              setSize(width, height) {
                rec.width = width;
                rec.height = height;
                sizeHistory.push({ width, height });
              },
              getInnerSize: () => ({ width: rec.width, height: rec.height }),
              setAlwaysOnTop(v) {
                rec.alwaysOnTop = v;
              },
              setSkipTaskbar(v) {
                rec.skipTaskbar = v;
              },
              setHasShadow() {},
              setIgnoreCursorEvents(ignore) {
                rec.ignoreCursorEvents = ignore;
                ignoreHistory.push(ignore);
              },
              getCursorPosition: () => ({ ...rec.cursorPos }),
              getAvailableMonitors: () => rec.monitors.map((m) => ({ ...m })),
              getPrimaryMonitor: () => (rec.primaryMonitor ? { ...rec.primaryMonitor } : null),
              setTitle() {},
              registerProtocol(scheme) {
                protocolSchemes.push(scheme);
              },
              createWebview: () => webview,
              on(event, listener) {
                winEmitter.on(event, listener);
              },
              dispose() {
                rec.disposed = true;
              },
            };
          },
          createTrayIcon(options: NativeTrayOptions) {
            harness.trayCreated = options;
            harness.trayMenus.push(options.menu.items);
            return {
              setMenu(menu) {
                harness.trayMenus.push(menu.items);
              },
              dispose() {
                harness.trayDisposed = true;
              },
            };
          },
          exit() {
            harness.appExited = true;
          },
        };
      },
      showNotification(title: string, body = '') {
        harness.notifications.push({ title, body });
      },
    },
    appExited: false,
    notifications: [],
    windows: [],
    trayCreated: null,
    trayMenus: [],
    trayDisposed: false,
    emitAppEvent(event, payload) {
      appEmitter.emit(event, payload);
    },
    setDefaultMonitors(monitors, primary) {
      defaultMonitors = monitors;
      defaultPrimary = primary !== undefined ? primary : (monitors[0] ?? null);
    },
  };
  return harness;
}

export function parseDispatchedCommands(win: FakeWindowRecord): unknown[] {
  const out: unknown[] = [];
  for (const script of win.dispatchedScripts) {
    const m = /window\.__petViewDispatch__ && window\.__petViewDispatch__\((.+)\)$/.exec(script);
    if (m) {
      out.push(JSON.parse(m[1]!));
    }
  }
  return out;
}
