/**
 * macOS native window & application configuration helper.
 *
 * `@webviewjs/webview` (Tao) exposes `alwaysOnTop` and `visibleOnAllWorkspaces`,
 * but does not expose `NSWindowCollectionBehaviorFullScreenAuxiliary`,
 * `NSWindowCollectionBehaviorIgnoresCycle`, `NSWindowCollectionBehaviorStationary`,
 * or `NSApplicationActivationPolicyAccessory`. Without `FullScreenAuxiliary` +
 * `Accessory` activation policy, a pet window cannot float above native macOS
 * fullscreen apps and still shows up in Cmd+` window cycling.
 *
 * This module bridges directly into Apple's Objective-C runtime (`libobjc.A.dylib`)
 * with zero added npm dependencies:
 * 1. Under Bun: built-in `bun:ffi` (instant, zero compilation).
 * 2. Under Node.js: compiles a tiny headerless Objective-C N-API addon once via
 *    `/usr/bin/clang` and caches the `.node` binary in `os.tmpdir()`.
 * 3. Optional fallback: `koffi` if present in the consumer's project and `clang`
 *    is unavailable (e.g. macOS without Xcode Command Line Tools).
 *
 * On non-macOS platforms or if no bridge can be initialized, all functions are
 * safe no-ops returning `false`.
 */
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { existsSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MACOS_ACTIVATION_POLICY_ACCESSORY } from '../shared/constants.js';

export interface MacOSWindowConfig {
  /** NSWindowCollectionBehavior bitmask (negative / undefined leaves unchanged). */
  collectionBehavior?: number;
  /** NSWindowLevel (negative / undefined leaves unchanged). */
  level?: number;
  /** Call `orderFrontRegardless()` after applying behavior/level. Default true. */
  orderFront?: boolean;
}

export type MacOSBridgeKind = 'bun-ffi' | 'clang-napi' | 'koffi';

export interface MacOSWindowBridge {
  readonly kind: MacOSBridgeKind;
  setActivationPolicy(policy: number): boolean;
  configureWindow(handle: bigint, behavior: number, level: number, orderFront: boolean): boolean;
}

/**
 * Self-contained headerless Objective-C N-API addon source. Compiles cleanly
 * against macOS Cocoa without requiring `node_api.h` include path discovery.
 */
const OBJC_NAPI_SOURCE = `#import <Cocoa/Cocoa.h>
#include <stdbool.h>
#include <stdint.h>
#include <stddef.h>

typedef void* napi_env;
typedef void* napi_value;
typedef void* napi_callback_info;
typedef napi_value (*napi_callback)(napi_env, napi_callback_info);

extern void napi_get_cb_info(napi_env, napi_callback_info, size_t*, napi_value*, napi_value*, void**);
extern void napi_get_value_bigint_uint64(napi_env, napi_value, uint64_t*, bool*);
extern void napi_get_value_int64(napi_env, napi_value, int64_t*);
extern void napi_get_value_bool(napi_env, napi_value, bool*);
extern void napi_get_boolean(napi_env, bool, napi_value*);
extern void napi_create_function(napi_env, const char*, size_t, napi_callback, void*, napi_value*);
extern void napi_set_named_property(napi_env, napi_value, const char*, napi_value);

static NSWindow* resolve_window(id obj) {
  if (!obj) return nil;
  if ([obj isKindOfClass:[NSWindow class]]) return (NSWindow*)obj;
  if ([obj isKindOfClass:[NSView class]]) return ((NSView*)obj).window;
  return nil;
}

static napi_value configure_window(napi_env env, napi_callback_info info) {
  size_t argc = 4;
  napi_value args[4] = {0};
  napi_get_cb_info(env, info, &argc, args, NULL, NULL);
  napi_value result;
  napi_get_boolean(env, false, &result);
  if (argc < 3) return result;

  uint64_t rawHandle = 0;
  bool lossless = false;
  int64_t behavior = -1;
  int64_t level = -1;
  napi_get_value_bigint_uint64(env, args[0], &rawHandle, &lossless);
  napi_get_value_int64(env, args[1], &behavior);
  napi_get_value_int64(env, args[2], &level);
  bool orderFront = true;
  if (argc >= 4) napi_get_value_bool(env, args[3], &orderFront);
  if (rawHandle == 0) return result;

  id obj = (__bridge id)(void*)(uintptr_t)rawHandle;
  __block BOOL ok = NO;
  void (^apply)(void) = ^{
    NSWindow* win = resolve_window(obj);
    if (!win) return;
    if (behavior >= 0) [win setCollectionBehavior:(NSWindowCollectionBehavior)behavior];
    if (level >= 0) [win setLevel:(NSWindowLevel)level];
    if (orderFront) [win orderFrontRegardless];
    ok = YES;
  };
  if ([NSThread isMainThread]) apply();
  else dispatch_sync(dispatch_get_main_queue(), apply);

  napi_get_boolean(env, ok, &result);
  return result;
}

static napi_value set_activation_policy(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value args[1] = {0};
  napi_get_cb_info(env, info, &argc, args, NULL, NULL);
  int64_t policy = 1;
  if (argc >= 1) napi_get_value_int64(env, args[0], &policy);
  napi_value result;
  napi_get_boolean(env, false, &result);

  __block BOOL ok = NO;
  void (^apply)(void) = ^{
    NSApplication* app = [NSApplication sharedApplication];
    if (!app) return;
    ok = [app setActivationPolicy:(NSApplicationActivationPolicy)policy];
  };
  if ([NSThread isMainThread]) apply();
  else dispatch_sync(dispatch_get_main_queue(), apply);

  napi_get_boolean(env, ok, &result);
  return result;
}

__attribute__((visibility("default")))
napi_value napi_register_module_v1(napi_env env, napi_value exports) {
  napi_value fn1, fn2;
  napi_create_function(env, "configureWindow", (size_t)-1, configure_window, NULL, &fn1);
  napi_set_named_property(env, exports, "configureWindow", fn1);
  napi_create_function(env, "setActivationPolicy", (size_t)-1, set_activation_policy, NULL, &fn2);
  napi_set_named_property(env, exports, "setActivationPolicy", fn2);
  return exports;
}
`;

interface ClangAddonExports {
  configureWindow(handle: bigint, behavior: number, level: number, orderFront: boolean): boolean;
  setActivationPolicy(policy: number): boolean;
}

let cachedBridge: MacOSWindowBridge | null = null;
let bridgeAttempted = false;
let overridePlatform: string | undefined;
let overrideBridge: MacOSWindowBridge | null | undefined;

function activePlatform(): string {
  return overridePlatform ?? process.platform;
}

function toBigIntHandle(handle: bigint | number): bigint {
  if (typeof handle === 'bigint') return handle;
  return Number.isFinite(handle) && handle > 0 ? BigInt(Math.trunc(handle)) : 0n;
}

function hasBunRuntime(): boolean {
  return typeof (globalThis as { Bun?: unknown }).Bun !== 'undefined';
}

// ── Bridge 1: Bun built-in FFI ───────────────────────────────────────────────

function createBunBridgeSync(ffiMod: {
  dlopen: (path: string, defs: Record<string, unknown>) => { symbols: Record<string, (...args: never[]) => unknown> };
  FFIType: Record<string, unknown>;
}): MacOSWindowBridge {
  const { dlopen, FFIType } = ffiMod;
  const objc = dlopen('/usr/lib/libobjc.A.dylib', {
    objc_getClass: { args: [FFIType.cstring], returns: FFIType.u64 },
    sel_registerName: { args: [FFIType.cstring], returns: FFIType.u64 },
  });
  const msgU64 = dlopen('/usr/lib/libobjc.A.dylib', {
    objc_msgSend: { args: [FFIType.u64, FFIType.u64], returns: FFIType.u64 },
  });
  const msgBoolPtr = dlopen('/usr/lib/libobjc.A.dylib', {
    objc_msgSend: { args: [FFIType.u64, FFIType.u64, FFIType.u64], returns: FFIType.bool },
  });
  const msgBoolI64 = dlopen('/usr/lib/libobjc.A.dylib', {
    objc_msgSend: { args: [FFIType.u64, FFIType.u64, FFIType.i64], returns: FFIType.bool },
  });
  const msgSetI64 = dlopen('/usr/lib/libobjc.A.dylib', {
    objc_msgSend: { args: [FFIType.u64, FFIType.u64, FFIType.i64], returns: FFIType.void },
  });
  const msgVoid = dlopen('/usr/lib/libobjc.A.dylib', {
    objc_msgSend: { args: [FFIType.u64, FFIType.u64], returns: FFIType.void },
  });

  // Keep selector name buffers alive for the lifetime of the bridge.
  const selBufs: Buffer[] = [];
  const selCache = new Map<string, bigint>();
  const sel = (name: string): bigint => {
    let cached = selCache.get(name);
    if (cached !== undefined) return cached;
    const buf = Buffer.from(name + '\0');
    selBufs.push(buf);
    cached = objc.symbols.sel_registerName(buf as never) as bigint;
    selCache.set(name, cached);
    return cached;
  };
  const classId = (name: string): bigint => {
    const buf = Buffer.from(name + '\0');
    selBufs.push(buf);
    return (objc.symbols.objc_getClass(buf as never) as bigint) ?? 0n;
  };

  const nsAppCls = classId('NSApplication');
  const nsViewCls = classId('NSView');

  return {
    kind: 'bun-ffi',
    setActivationPolicy(policy: number): boolean {
      try {
        if (!nsAppCls) return false;
        const app = msgU64.symbols.objc_msgSend(nsAppCls as never, sel('sharedApplication') as never) as bigint;
        if (!app) return false;
        return Boolean(msgBoolI64.symbols.objc_msgSend(app as never, sel('setActivationPolicy:') as never, BigInt(policy) as never));
      } catch {
        return false;
      }
    },
    configureWindow(handle: bigint, behavior: number, level: number, orderFront: boolean): boolean {
      try {
        if (handle === 0n) return false;
        let winObj = handle;
        if (nsViewCls && msgBoolPtr.symbols.objc_msgSend(handle as never, sel('isKindOfClass:') as never, nsViewCls as never)) {
          const parentWin = msgU64.symbols.objc_msgSend(handle as never, sel('window') as never) as bigint;
          if (!parentWin) return false;
          winObj = parentWin;
        }
        if (behavior >= 0) {
          msgSetI64.symbols.objc_msgSend(winObj as never, sel('setCollectionBehavior:') as never, BigInt(behavior) as never);
        }
        if (level >= 0) {
          msgSetI64.symbols.objc_msgSend(winObj as never, sel('setLevel:') as never, BigInt(level) as never);
        }
        if (orderFront) {
          msgVoid.symbols.objc_msgSend(winObj as never, sel('orderFrontRegardless') as never);
        }
        return true;
      } catch {
        return false;
      }
    },
  };
}

async function tryCreateBunBridge(): Promise<MacOSWindowBridge | null> {
  if (!hasBunRuntime()) return null;
  try {
    // Dynamic specifier prevents bundlers/tsc from requiring bun:ffi under Node.js.
    const spec = 'bun:ffi';
    const ffiMod = (await import(spec)) as unknown as {
      dlopen: (path: string, defs: Record<string, unknown>) => { symbols: Record<string, (...args: never[]) => unknown> };
      FFIType: Record<string, unknown>;
    };
    return createBunBridgeSync(ffiMod);
  } catch {
    return null;
  }
}

// ── Bridge 2: Cached headerless Objective-C N-API addon via clang ────────────

function loadClangAddon(): MacOSWindowBridge | null {
  const hash = createHash('sha256').update(OBJC_NAPI_SOURCE).digest('hex').slice(0, 12);
  const cachePath = join(tmpdir(), `webview-pet-macos-${process.arch}-${hash}.node`);
  const req = createRequire(import.meta.url);

  const wrap = (mod: ClangAddonExports): MacOSWindowBridge | null => {
    if (typeof mod?.configureWindow !== 'function' || typeof mod?.setActivationPolicy !== 'function') {
      return null;
    }
    return {
      kind: 'clang-napi',
      setActivationPolicy(policy: number): boolean {
        try {
          return Boolean(mod.setActivationPolicy(policy));
        } catch {
          return false;
        }
      },
      configureWindow(handle: bigint, behavior: number, level: number, orderFront: boolean): boolean {
        try {
          return Boolean(mod.configureWindow(handle, behavior, level, orderFront));
        } catch {
          return false;
        }
      },
    };
  };

  if (existsSync(cachePath)) {
    try {
      return wrap(req(cachePath) as ClangAddonExports);
    } catch {
      // Corrupt or incompatible cached binary; fall through to recompile.
    }
  }

  const clangBin = existsSync('/usr/bin/clang') ? '/usr/bin/clang' : 'clang';
  const srcPath = `${cachePath}.${process.pid}.m`;
  const tmpBinPath = `${cachePath}.${process.pid}.tmp.node`;
  try {
    writeFileSync(srcPath, OBJC_NAPI_SOURCE, 'utf8');
    const proc = spawnSyncClang(clangBin, tmpBinPath, srcPath);
    if (!proc || proc.exitCode !== 0 || !existsSync(tmpBinPath)) {
      safeUnlink(tmpBinPath);
      return null;
    }
    renameSync(tmpBinPath, cachePath);
    return wrap(req(cachePath) as ClangAddonExports);
  } catch {
    safeUnlink(tmpBinPath);
    return null;
  } finally {
    safeUnlink(srcPath);
  }
}

function spawnSyncClang(clangBin: string, outPath: string, srcPath: string): { exitCode: number } | null {
  try {
    // Load child_process dynamically via createRequire so renderer tsconfig never pulls Node builtins.
    const req = createRequire(import.meta.url);
    const cp = req('node:child_process') as typeof import('node:child_process');
    const res = cp.spawnSync(
      clangBin,
      ['-shared', '-fobjc-arc', '-O2', '-undefined', 'dynamic_lookup', '-o', outPath, srcPath],
      { stdio: 'ignore' },
    );
    return { exitCode: res.status ?? 1 };
  } catch {
    return null;
  }
}

function safeUnlink(path: string): void {
  try {
    if (existsSync(path)) unlinkSync(path);
  } catch {
    /* ignore */
  }
}

// ── Bridge 3: Optional koffi fallback (when clang is unavailable under Node) ─

async function tryCreateKoffiBridge(): Promise<MacOSWindowBridge | null> {
  try {
    const spec = 'koffi';
    const koffi = (await import(spec)) as unknown as {
      load(path: string): {
        func(sig: string): (...args: unknown[]) => unknown;
      };
    };
    const lib = koffi.load('/usr/lib/libobjc.A.dylib');
    const objc_getClass = lib.func('void *objc_getClass(const char *name)');
    const sel_registerName = lib.func('void *sel_registerName(const char *name)');
    const msg_ptr = lib.func('void *objc_msgSend(void *obj, void *sel)');
    const msg_set_i64 = lib.func('void objc_msgSend(void *obj, void *sel, int64_t val)');
    const msg_void = lib.func('void objc_msgSend(void *obj, void *sel)');
    const msg_bool_i64 = lib.func('bool objc_msgSend(void *obj, void *sel, int64_t val)');

    const sel = (name: string) => sel_registerName(name);
    return {
      kind: 'koffi',
      setActivationPolicy(policy: number): boolean {
        try {
          const cls = objc_getClass('NSApplication');
          if (!cls) return false;
          const app = msg_ptr(cls, sel('sharedApplication'));
          if (!app) return false;
          return Boolean(msg_bool_i64(app, sel('setActivationPolicy:'), policy));
        } catch {
          return false;
        }
      },
      configureWindow(handle: bigint, behavior: number, level: number, orderFront: boolean): boolean {
        try {
          if (handle === 0n) return false;
          const ptr = koffiDecodePtr(handle);
          const nsViewCls = objc_getClass('NSView');
          let winObj: unknown = ptr;
          if (nsViewCls) {
            // If handle is an NSView*, resolve its parent NSWindow*.
            const maybeWin = msg_ptr(ptr, sel('window'));
            if (maybeWin) winObj = maybeWin;
          }
          if (behavior >= 0) msg_set_i64(winObj, sel('setCollectionBehavior:'), behavior);
          if (level >= 0) msg_set_i64(winObj, sel('setLevel:'), level);
          if (orderFront) msg_void(winObj, sel('orderFrontRegardless'));
          return true;
        } catch {
          return false;
        }
      },
    };
  } catch {
    return null;
  }
}

// Koffi expects a BigInt pointer address on 64-bit platforms.
function koffiDecodePtr(handle: bigint): bigint {
  return handle;
}

// ── Public API ───────────────────────────────────────────────────────────────

/**
 * Initialize the macOS Objective-C window bridge once. Safe to call repeatedly;
 * no-op on non-macOS platforms. Call during `PetApp.start()` so the first pet
 * window is configured with zero latency.
 */
export async function initMacOSWindowBridge(): Promise<MacOSWindowBridge | null> {
  if (overrideBridge !== undefined) return overrideBridge;
  if (activePlatform() !== 'darwin') return null;
  if (cachedBridge) return cachedBridge;
  if (bridgeAttempted) return null;
  bridgeAttempted = true;

  // 1. Bun built-in FFI (instant, no compiler needed).
  const bunBridge = await tryCreateBunBridge();
  if (bunBridge) {
    cachedBridge = bunBridge;
    return cachedBridge;
  }

  // 2. Cached headerless Objective-C N-API addon via clang (zero npm deps).
  const clangBridge = loadClangAddon();
  if (clangBridge) {
    cachedBridge = clangBridge;
    return cachedBridge;
  }

  // 3. Optional koffi fallback when clang is unavailable (macOS without Xcode CLT).
  const koffiBridge = await tryCreateKoffiBridge();
  if (koffiBridge) {
    cachedBridge = koffiBridge;
    return cachedBridge;
  }

  return null;
}

/**
 * Resolve the already-initialized bridge, or attempt synchronous initialization
 * (Bun FFI / cached clang addon) if called before `initMacOSWindowBridge()`.
 */
function resolveBridgeSync(): MacOSWindowBridge | null {
  if (overrideBridge !== undefined) return overrideBridge;
  if (activePlatform() !== 'darwin') return null;
  if (cachedBridge) return cachedBridge;
  if (hasBunRuntime()) {
    // Under Bun, async import('bun:ffi') resolves immediately on next microtask;
    // try cached clang addon only if bridge was never initialized yet.
    return null;
  }
  if (!bridgeAttempted) {
    bridgeAttempted = true;
    cachedBridge = loadClangAddon();
    return cachedBridge;
  }
  return null;
}

/**
 * Configure macOS application activation policy (`NSApplicationActivationPolicyAccessory`
 * hides the Dock icon and enables floating pet windows above native fullscreen apps).
 */
export function configureMacOSApplication(opts: { accessory?: boolean } = {}): boolean {
  if (activePlatform() !== 'darwin') return false;
  const bridge = resolveBridgeSync();
  if (!bridge) return false;
  const policy = (opts.accessory ?? true) ? MACOS_ACTIVATION_POLICY_ACCESSORY : 0;
  return bridge.setActivationPolicy(policy);
}

/**
 * Configure a macOS `NSWindow` (or its `NSView` native handle) with
 * `collectionBehavior` (e.g. `canJoinAllSpaces | stationary | ignoresCycle | fullScreenAuxiliary`),
 * window `level`, and optional `orderFrontRegardless()`.
 */
export function configureMacOSWindow(handle: bigint | number, cfg: MacOSWindowConfig): boolean {
  if (activePlatform() !== 'darwin') return false;
  const raw = toBigIntHandle(handle);
  if (raw === 0n) return false;
  const bridge = resolveBridgeSync();
  if (!bridge) return false;
  const behavior = cfg.collectionBehavior ?? -1;
  const level = cfg.level ?? -1;
  const orderFront = cfg.orderFront ?? true;
  return bridge.configureWindow(raw, behavior, level, orderFront);
}

/** Whether native macOS window enhancements are currently available. */
export function isMacOSNativeEnhancementAvailable(): boolean {
  if (activePlatform() !== 'darwin') return false;
  return resolveBridgeSync() !== null;
}

/** @internal Reset cached bridge state (for unit tests). */
export function _resetMacOSWindowBridgeForTest(opts?: { platform?: string; bridge?: MacOSWindowBridge | null }): void {
  cachedBridge = null;
  bridgeAttempted = false;
  overridePlatform = opts?.platform;
  overrideBridge = opts && 'bridge' in opts ? opts.bridge : undefined;
}
