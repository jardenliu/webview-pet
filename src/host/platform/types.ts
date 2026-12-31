/**
 * Platform abstraction interfaces for native windows, webviews, trays,
 * notifications, and macOS native enhancements. Dependency-injectable so the
 * entire host runtime can be tested headlessly without GTK / Cocoa / WebView2.
 */
import type { MonitorInsets } from '../../types.js';

export interface NativeMonitor {
  name?: string;
  scaleFactor: number;
  size: { width: number; height: number };
  position: { x: number; y: number };
  insets?: MonitorInsets;
}

export interface NativeBrowserWindowOptions {
  title?: string;
  width: number;
  height: number;
  x: number;
  y: number;
  logical?: boolean;
  transparent?: boolean;
  decorations?: boolean;
  alwaysOnTop?: boolean;
  alwaysOnBottom?: boolean;
  visible?: boolean;
  visibleOnAllWorkspaces?: boolean;
  focused?: boolean;
  resizable?: boolean;
  maximizable?: boolean;
  minimizable?: boolean;
  windowsSkipTaskbar?: boolean;
  windowsUndecoratedShadow?: boolean;
  macosHasShadow?: boolean;
}

export interface NativeWebviewOptions {
  url: string;
  transparent?: boolean;
  autoplay?: boolean;
  enableDevtools?: boolean;
  enableDragRegionHelpers?: boolean;
}

export interface NativeWebviewHandle {
  onIpcMessage(handler: (message: { body: Buffer }) => void): void;
  evaluateScript(js: string): void;
  evaluateScriptWithCallback?(js: string, cb: (err: Error | null, result: string) => void): void;
  setBackgroundColor?(r: number, g: number, b: number, a: number): void;
  openDevtools?(): void;
  dispose(): void;
}

export type ProtocolHandler = (request: Request) => Promise<Response>;

export interface NativeWindowHandle {
  getNativeHandle(): bigint;
  isVisible(): boolean;
  show(): void;
  hide(): void;
  setPosition(x: number, y: number, logical?: boolean): void;
  getPosition(logical?: boolean): { x: number; y: number };
  setSize(width: number, height: number, logical?: boolean): void;
  getInnerSize(logical?: boolean): { width: number; height: number };
  setAlwaysOnTop(value: boolean): void;
  setSkipTaskbar(skip: boolean): void;
  setHasShadow?(value: boolean): void;
  setIgnoreCursorEvents(ignore: boolean): void;
  getCursorPosition(logical?: boolean): { x: number; y: number };
  getAvailableMonitors(): NativeMonitor[];
  getPrimaryMonitor(): NativeMonitor | null;
  setTitle?(title: string): void;
  registerProtocol(scheme: string, handler: ProtocolHandler): void;
  createWebview(options: NativeWebviewOptions): NativeWebviewHandle;
  on(event: string, listener: (payload: unknown) => void): void;
  dispose(): void;
}

export interface NativeTrayMenuItem {
  id?: string;
  label?: string;
  role?: string;
}

export interface NativeTrayOptions {
  id: string;
  icon: { data: Buffer };
  tooltip?: string;
  menu: { items: NativeTrayMenuItem[] };
}

export interface NativeTrayHandle {
  setMenu(menu: { items: NativeTrayMenuItem[] }): void;
  dispose(): void;
}

export interface NativeAppHandle {
  on(event: string, listener: (payload: unknown) => void): void;
  whenReady(options?: { autoRun?: boolean; interval?: number; ref?: boolean }): Promise<void>;
  createBrowserWindow(options: NativeBrowserWindowOptions): NativeWindowHandle;
  createTrayIcon(options: NativeTrayOptions): NativeTrayHandle;
  exit(): void;
}

export interface NativeRuntimeLoader {
  createApplication(): NativeAppHandle;
  showNotification(title: string, body?: string): void;
}

export interface MacOSPoint {
  x: number;
  y: number;
}

export interface MacOSScreenGeometry {
  x: number;
  y: number;
  width: number;
  height: number;
  logical: { x: number; y: number; width: number; height: number };
  scaleFactor: number;
  insets: MonitorInsets;
}

export interface MacOSBridge {
  readonly kind: 'bun-ffi' | 'clang-napi' | 'mock';
  setActivationPolicy(policy: number): boolean;
  configureWindow(
    handle: bigint,
    behavior: number,
    level: number,
    orderFront: boolean,
    unconstrainedFrame?: boolean,
  ): boolean;
  getScreenGeometries?(): MacOSScreenGeometry[] | null;
  getCursorPosition?(): MacOSPoint | null;
  setWindowFrame?(handle: bigint, x: number, y: number, width: number, height: number): boolean;
}
