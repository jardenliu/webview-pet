/**
 * Lazy-loaded `@webviewjs/webview` adapter.
 *
 * The native N-API module is required ONLY when `createApplication()` is called
 * (inside `PetApp.start()`), ensuring importing `webview-pet` or constructing
 * `new PetApp()` never initializes GTK/Cocoa/WebView2 in headless CI or tests.
 */
import { createRequire } from 'node:module';
import type {
  NativeAppHandle,
  NativeBrowserWindowOptions,
  NativeMonitor,
  NativeRuntimeLoader,
  NativeTrayMenuItem,
  NativeTrayOptions,
  NativeWebviewHandle,
  NativeWebviewOptions,
  NativeWindowHandle,
} from './types.js';

type WebviewModule = typeof import('@webviewjs/webview');

let cachedMod: WebviewModule | null = null;

function loadWebviewModule(): WebviewModule {
  if (!cachedMod) {
    const req = createRequire(import.meta.url);
    cachedMod = req('@webviewjs/webview') as WebviewModule;
  }
  return cachedMod;
}

function wrapMonitor(m: {
  name?: string;
  scaleFactor: number;
  size: { width: number; height: number };
  position: { x: number; y: number };
}): NativeMonitor {
  return {
    name: m.name,
    scaleFactor: m.scaleFactor,
    size: { width: m.size.width, height: m.size.height },
    position: { x: m.position.x, y: m.position.y },
  };
}

function wrapWindow(raw: import('@webviewjs/webview').BrowserWindow): NativeWindowHandle {
  return {
    getNativeHandle: () => raw.getNativeHandle(),
    isVisible: () => raw.isVisible(),
    show: () => raw.show(),
    hide: () => raw.hide(),
    setPosition: (x, y, logical) => {
      raw.setPosition(x, y, logical);
    },
    getPosition: (logical) => raw.getPosition(logical),
    setSize: (width, height, logical) => {
      raw.setSize(width, height, logical);
    },
    getInnerSize: (logical) => raw.getInnerSize(logical),
    setAlwaysOnTop: (value) => raw.setAlwaysOnTop(value),
    setSkipTaskbar: (skip) => raw.setSkipTaskbar(skip),
    setHasShadow: (value) => {
      raw.setHasShadow(value);
    },
    setIgnoreCursorEvents: (ignore) => raw.setIgnoreCursorEvents(ignore),
    getCursorPosition: (logical) => raw.getCursorPosition(logical),
    getAvailableMonitors: () => raw.getAvailableMonitors().map(wrapMonitor),
    getPrimaryMonitor: () => {
      const m = raw.getPrimaryMonitor();
      return m ? wrapMonitor(m) : null;
    },
    setTitle: (title) => {
      raw.setTitle(title);
    },
    registerProtocol: (scheme, handler) => {
      raw.registerProtocol(scheme, handler);
    },
    createWebview: (options: NativeWebviewOptions): NativeWebviewHandle => {
      const wv = raw.createWebview({
        url: options.url,
        transparent: options.transparent,
        autoplay: options.autoplay,
        enableDevtools: options.enableDevtools,
        enableDragRegionHelpers: options.enableDragRegionHelpers,
      });
      return {
        onIpcMessage: (handler) => wv.onIpcMessage(handler),
        evaluateScript: (js) => wv.evaluateScript(js),
        evaluateScriptWithCallback: (js, cb) => wv.evaluateScriptWithCallback(js, cb),
        setBackgroundColor: (r, g, b, a) => wv.setBackgroundColor(r, g, b, a),
        openDevtools: () => wv.openDevtools(),
        dispose: () => wv.dispose(),
      };
    },
    on: (event, listener) => {
      raw.on(event, listener as (...args: unknown[]) => void);
    },
    dispose: () => raw.dispose(),
  };
}

export const defaultRuntimeLoader: NativeRuntimeLoader = {
  createApplication(): NativeAppHandle {
    const mod = loadWebviewModule();
    const app = new mod.Application();
    return {
      on(event, listener) {
        app.on(event, listener as (...args: unknown[]) => void);
      },
      whenReady(options) {
        return app.whenReady(options as import('@webviewjs/webview').ApplicationWhenReadyOptions | undefined);
      },
      createBrowserWindow(options: NativeBrowserWindowOptions): NativeWindowHandle {
        const win = app.createBrowserWindow({
          title: options.title,
          width: options.width,
          height: options.height,
          x: options.x,
          y: options.y,
          logical: options.logical,
          transparent: options.transparent,
          decorations: options.decorations,
          alwaysOnTop: options.alwaysOnTop,
          alwaysOnBottom: options.alwaysOnBottom,
          visible: options.visible,
          visibleOnAllWorkspaces: options.visibleOnAllWorkspaces,
          focused: options.focused,
          resizable: options.resizable,
          maximizable: options.maximizable,
          minimizable: options.minimizable,
          windowsSkipTaskbar: options.windowsSkipTaskbar,
          windowsUndecoratedShadow: options.windowsUndecoratedShadow,
          macosHasShadow: options.macosHasShadow,
        });
        return wrapWindow(win);
      },
      createTrayIcon(options: NativeTrayOptions) {
        const tray = app.createTrayIcon({
          id: options.id,
          icon: { data: options.icon.data },
          tooltip: options.tooltip,
          menu: {
            items: options.menu.items.map((item: NativeTrayMenuItem) => ({
              id: item.id,
              label: item.label,
              ...(item.role ? { role: item.role } : {}),
            })),
          },
        });
        return {
          setMenu(menu) {
            tray.setMenu({ items: menu.items });
          },
          dispose() {
            tray.dispose();
          },
        };
      },
      exit() {
        app.exit();
      },
    };
  },

  showNotification(title: string, body = ''): void {
    try {
      const mod = loadWebviewModule();
      new mod.Notification(title, { body });
    } catch {
      /* notifications unsupported on this host */
    }
  },
};
