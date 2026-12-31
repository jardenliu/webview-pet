/**
 * Streamlined macOS native window & screen bridge.
 *
 * Replaces the legacy 1489-line three-way runtime clang bridge with a single
 * compact Objective-C source and a unified Bun FFI / Node N-API loader.
 * On non-macOS platforms or when native tooling is unavailable, every call
 * degrades cleanly to a safe no-op.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  MACOS_ACTIVATION_POLICY_ACCESSORY,
  MACOS_CB_CAN_JOIN_ALL_SPACES,
  MACOS_CB_FULL_SCREEN_AUXILIARY,
  MACOS_CB_IGNORES_CYCLE,
  MACOS_CB_STATIONARY,
  MACOS_PET_COLLECTION_BEHAVIOR,
  MACOS_PET_WINDOW_LEVEL,
} from '../../core/constants.js';
import type { MacOSBridge, MacOSPoint, MacOSScreenGeometry } from './types.js';

export {
  MACOS_ACTIVATION_POLICY_ACCESSORY,
  MACOS_CB_CAN_JOIN_ALL_SPACES,
  MACOS_CB_FULL_SCREEN_AUXILIARY,
  MACOS_CB_IGNORES_CYCLE,
  MACOS_CB_STATIONARY,
  MACOS_PET_COLLECTION_BEHAVIOR,
  MACOS_PET_WINDOW_LEVEL,
};
export type { MacOSBridge, MacOSPoint, MacOSScreenGeometry };

export interface MacOSCollectionBehaviorOptions {
  visibleOnAllWorkspaces?: boolean;
  showInFullscreen?: boolean;
  ignoreWindowCycle?: boolean;
  stationary?: boolean;
}

export interface MacOSWindowConfig {
  collectionBehavior?: number;
  level?: number;
  orderFront?: boolean;
  unconstrainedFrame?: boolean;
}

export function buildMacOSCollectionBehavior(opts: MacOSCollectionBehaviorOptions = {}): number {
  const visibleOnAllWorkspaces = opts.visibleOnAllWorkspaces ?? true;
  const showInFullscreen = opts.showInFullscreen ?? true;
  const ignoreWindowCycle = opts.ignoreWindowCycle ?? true;
  const stationary = opts.stationary ?? true;
  let flags = 0;
  if (visibleOnAllWorkspaces) flags |= MACOS_CB_CAN_JOIN_ALL_SPACES;
  if (visibleOnAllWorkspaces && stationary) flags |= MACOS_CB_STATIONARY;
  if (ignoreWindowCycle) flags |= MACOS_CB_IGNORES_CYCLE;
  if (showInFullscreen) flags |= MACOS_CB_FULL_SCREEN_AUXILIARY;
  return flags;
}

/**
 * Single Objective-C implementation compiled either as a tiny C dylib (Bun FFI)
 * or a headerless N-API addon (Node.js) and cached in os.tmpdir().
 */
const OBJC_CORE_BODY = `
static const void* wp_unconstrained_key(void) { static char k; return &k; }
static const void* wp_first_mouse_key(void) { static char k; return &k; }
static IMP g_orig_constrain = NULL;
static IMP g_orig_send_event = NULL;
static BOOL g_send_swizzled = NO;

static NSRect wp_constrain_rect(id self, SEL _cmd, NSRect frameRect, NSScreen* screen) {
  if (objc_getAssociatedObject(self, wp_unconstrained_key()) != nil) return frameRect;
  if (g_orig_constrain) {
    typedef NSRect (*Fn)(id, SEL, NSRect, NSScreen*);
    return ((Fn)g_orig_constrain)(self, _cmd, frameRect, screen);
  }
  return frameRect;
}

static BOOL wp_accepts_first_mouse(id self, SEL _cmd, NSEvent* event) {
  (void)self; (void)_cmd; (void)event;
  return YES;
}

static void wp_patch_first_mouse_cls(Class cls) {
  if (!cls) return;
  SEL sel = @selector(acceptsFirstMouse:);
  Method m = class_getInstanceMethod(cls, sel);
  const char* types = m ? method_getTypeEncoding(m) : "B24@0:8@16";
  class_replaceMethod(cls, sel, (IMP)wp_accepts_first_mouse, types);
}

static void wp_patch_first_mouse_tree(NSView* view) {
  if (!view) return;
  wp_patch_first_mouse_cls([view class]);
  for (NSView* sub in view.subviews) {
    wp_patch_first_mouse_tree(sub);
  }
}

static void wp_send_event(id self, SEL _cmd, NSEvent* event) {
  if (objc_getAssociatedObject(self, wp_first_mouse_key()) != nil && event) {
    NSWindow* win = (NSWindow*)self;
    NSEventType t = [event type];
    if (t == NSEventTypeLeftMouseDown || t == NSEventTypeRightMouseDown || t == NSEventTypeOtherMouseDown) {
      NSView* cv = [win contentView];
      if (cv) {
        NSView* hit = [cv hitTest:[event locationInWindow]];
        wp_patch_first_mouse_tree(hit);
      }
      if (![win isKeyWindow]) {
        [win makeKeyWindow];
      }
      NSApplication* app = [NSApplication sharedApplication];
      if (app && ![app isActive]) {
        [app activateIgnoringOtherApps:NO];
        [win makeKeyAndOrderFront:nil];
      }
    } else if (t == NSEventTypeMouseMoved) {
      NSView* cv = [win contentView];
      if (cv) {
        NSView* hit = [cv hitTest:[event locationInWindow]];
        wp_patch_first_mouse_cls([hit class]);
      }
    }
  }
  if (g_orig_send_event) {
    typedef void (*Fn)(id, SEL, NSEvent*);
    ((Fn)g_orig_send_event)(self, _cmd, event);
  }
}

static void wp_enable_first_mouse(NSWindow* win) {
  if (!win) return;
  [win setAcceptsMouseMovedEvents:YES];
  wp_patch_first_mouse_cls([win class]);
  wp_patch_first_mouse_cls([NSWindow class]);
  wp_patch_first_mouse_tree([win contentView]);
  Class cls = [win class];
  if (!g_send_swizzled) {
    SEL sendSel = @selector(sendEvent:);
    Method mOwn = class_getInstanceMethod(cls, sendSel);
    Method mSuper = class_getInstanceMethod([NSWindow class], sendSel);
    if (mOwn) {
      g_orig_send_event = method_getImplementation(mSuper ? mSuper : mOwn);
      const char* types = mOwn ? method_getTypeEncoding(mOwn) : "v24@0:8@16";
      class_replaceMethod(cls, sendSel, (IMP)wp_send_event, types);
      g_send_swizzled = YES;
    }
  }
  objc_setAssociatedObject(win, wp_first_mouse_key(), @YES, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
}

static NSWindow* wp_resolve_window(uint64_t raw) {
  if (raw == 0) return nil;
  id obj = (__bridge id)(void*)(uintptr_t)raw;
  if (!obj) return nil;
  if ([obj isKindOfClass:[NSWindow class]]) return (NSWindow*)obj;
  if ([obj isKindOfClass:[NSView class]]) return ((NSView*)obj).window;
  return nil;
}

static double wp_primary_top(void) {
  NSArray<NSScreen*>* screens = [NSScreen screens];
  if (!screens || screens.count == 0) return 0.0;
  return NSMaxY(screens[0].frame);
}

static BOOL wp_unconstrain(NSWindow* win) {
  if (!win) return NO;
  Class cls = [win class];
  SEL sel = @selector(constrainFrameRect:toScreen:);
  Method base = class_getInstanceMethod([NSWindow class], sel);
  if (!g_orig_constrain && base) g_orig_constrain = method_getImplementation(base);
  unsigned int count = 0;
  Method* list = class_copyMethodList(cls, &count);
  BOOL own = NO;
  for (unsigned int i = 0; i < count; i++) {
    if (method_getName(list[i]) == sel) { own = YES; break; }
  }
  if (list) free(list);
  if (!own) {
    const char* types = base ? method_getTypeEncoding(base) : "{CGRect={CGPoint=dd}{CGSize=dd}}56@0:8{CGRect={CGPoint=dd}{CGSize=dd}}16@48";
    class_addMethod(cls, sel, (IMP)wp_constrain_rect, types);
  }
  objc_setAssociatedObject(win, wp_unconstrained_key(), @YES, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
  return YES;
}

static BOOL wp_configure_window(uint64_t raw, int64_t behavior, int64_t level, BOOL orderFront, BOOL unconstrained) {
  __block BOOL ok = NO;
  void (^run)(void) = ^{
    NSWindow* win = wp_resolve_window(raw);
    if (!win) return;
    wp_enable_first_mouse(win);
    if (unconstrained) wp_unconstrain(win);
    if (behavior >= 0) [win setCollectionBehavior:(NSWindowCollectionBehavior)behavior];
    if (level >= 0) [win setLevel:(NSWindowLevel)level];
    if (orderFront) [win orderFrontRegardless];
    ok = YES;
  };
  if ([NSThread isMainThread]) run();
  else dispatch_sync(dispatch_get_main_queue(), run);
  return ok;
}

static BOOL wp_set_activation(int64_t policy) {
  __block BOOL ok = NO;
  void (^run)(void) = ^{
    NSApplication* app = [NSApplication sharedApplication];
    if (!app) return;
    ok = [app setActivationPolicy:(NSApplicationActivationPolicy)policy];
  };
  if ([NSThread isMainThread]) run();
  else dispatch_sync(dispatch_get_main_queue(), run);
  return ok;
}

static BOOL wp_get_cursor(double* outXY) {
  if (!outXY) return NO;
  CGEventRef ev = CGEventCreate(NULL);
  if (!ev) return NO;
  CGPoint p = CGEventGetLocation(ev);
  CFRelease(ev);
  outXY[0] = p.x;
  outXY[1] = p.y;
  return YES;
}

static BOOL wp_set_window_frame(uint64_t raw, double lx, double ly, double lw, double lh) {
  __block BOOL ok = NO;
  void (^run)(void) = ^{
    NSWindow* win = wp_resolve_window(raw);
    if (!win) return;
    double top = wp_primary_top();
    [win setFrame:NSMakeRect(lx, top - ly - lh, lw, lh) display:YES];
    ok = YES;
  };
  if ([NSThread isMainThread]) run();
  else dispatch_sync(dispatch_get_main_queue(), run);
  return ok;
}

// Writes 9 doubles per screen: [lx, ly, lw, lh, scale, insetL, insetT, insetR, insetB]
static int32_t wp_read_screens(double* outBuf, int32_t maxScreens) {
  __block int32_t count = 0;
  void (^run)(void) = ^{
    @autoreleasepool {
      NSArray<NSScreen*>* screens = [NSScreen screens];
      if (!screens || screens.count == 0 || !outBuf || maxScreens <= 0) return;
      NSUInteger n = MIN(screens.count, (NSUInteger)maxScreens);
      CGFloat pTop = NSMaxY(screens[0].frame);
      for (NSUInteger i = 0; i < n; i++) {
        NSScreen* s = screens[i];
        NSRect f = s.frame;
        NSRect v = s.visibleFrame;
        CGFloat scale = s.backingScaleFactor > 0 ? s.backingScaleFactor : 1.0;
        double* row = outBuf + i * 9;
        row[0] = f.origin.x;
        row[1] = pTop - NSMaxY(f);
        row[2] = f.size.width;
        row[3] = f.size.height;
        row[4] = scale;
        row[5] = NSMinX(v) - NSMinX(f);
        row[6] = NSMaxY(f) - NSMaxY(v);
        row[7] = NSMaxX(f) - NSMaxX(v);
        row[8] = NSMinY(v) - NSMinY(f);
      }
      count = (int32_t)n;
    }
  };
  if ([NSThread isMainThread]) run();
  else dispatch_sync(dispatch_get_main_queue(), run);
  return count;
}
`;

const OBJC_DYLIB_SOURCE = `#import <Cocoa/Cocoa.h>
#import <CoreGraphics/CoreGraphics.h>
#import <objc/runtime.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
${OBJC_CORE_BODY}
bool wp_dylib_configure(uint64_t h, int64_t b, int64_t l, bool o, bool u) { return wp_configure_window(h, b, l, o, u); }
bool wp_dylib_activation(int64_t p) { return wp_set_activation(p); }
bool wp_dylib_cursor(double* xy) { return wp_get_cursor(xy); }
bool wp_dylib_frame(uint64_t h, double x, double y, double w, double ht) { return wp_set_window_frame(h, x, y, w, ht); }
int32_t wp_dylib_screens(double* buf, int32_t maxS) { return wp_read_screens(buf, maxS); }
`;

const OBJC_NAPI_SOURCE = `#import <Cocoa/Cocoa.h>
#import <CoreGraphics/CoreGraphics.h>
#import <objc/runtime.h>
#include <stdbool.h>
#include <stdint.h>
#include <stddef.h>
#include <stdlib.h>
typedef void* napi_env; typedef void* napi_value; typedef void* napi_callback_info;
typedef napi_value (*napi_callback)(napi_env, napi_callback_info);
extern void napi_get_cb_info(napi_env, napi_callback_info, size_t*, napi_value*, napi_value*, void**);
extern void napi_get_value_bigint_uint64(napi_env, napi_value, uint64_t*, bool*);
extern void napi_get_value_int64(napi_env, napi_value, int64_t*);
extern void napi_get_value_double(napi_env, napi_value, double*);
extern void napi_get_value_bool(napi_env, napi_value, bool*);
extern void napi_get_boolean(napi_env, bool, napi_value*);
extern void napi_create_function(napi_env, const char*, size_t, napi_callback, void*, napi_value*);
extern void napi_set_named_property(napi_env, napi_value, const char*, napi_value);
extern napi_value napi_create_array_with_length(napi_env, size_t, napi_value*);
extern napi_value napi_create_object(napi_env, napi_value*);
extern napi_value napi_create_double(napi_env, double, napi_value*);
extern napi_value napi_set_element(napi_env, napi_value, uint32_t, napi_value);
${OBJC_CORE_BODY}
static napi_value mk_num(napi_env env, double v) { napi_value o; napi_create_double(env, v, &o); return o; }
static napi_value cb_configure(napi_env env, napi_callback_info info) {
  size_t argc = 5; napi_value args[5] = {0};
  napi_get_cb_info(env, info, &argc, args, NULL, NULL);
  uint64_t h = 0; bool lossless = false; int64_t b = -1, l = -1; bool o = true, u = false;
  if (argc >= 1) napi_get_value_bigint_uint64(env, args[0], &h, &lossless);
  if (argc >= 2) napi_get_value_int64(env, args[1], &b);
  if (argc >= 3) napi_get_value_int64(env, args[2], &l);
  if (argc >= 4) napi_get_value_bool(env, args[3], &o);
  if (argc >= 5) napi_get_value_bool(env, args[4], &u);
  napi_value res; napi_get_boolean(env, wp_configure_window(h, b, l, o, u), &res); return res;
}
static napi_value cb_activation(napi_env env, napi_callback_info info) {
  size_t argc = 1; napi_value args[1] = {0};
  napi_get_cb_info(env, info, &argc, args, NULL, NULL);
  int64_t p = 1; if (argc >= 1) napi_get_value_int64(env, args[0], &p);
  napi_value res; napi_get_boolean(env, wp_set_activation(p), &res); return res;
}
static napi_value cb_cursor(napi_env env, napi_callback_info info) {
  (void)info; double xy[2] = {0, 0}; napi_value res;
  if (!wp_get_cursor(xy)) { napi_get_boolean(env, false, &res); return res; }
  napi_create_object(env, &res);
  napi_set_named_property(env, res, "x", mk_num(env, xy[0]));
  napi_set_named_property(env, res, "y", mk_num(env, xy[1]));
  return res;
}
static napi_value cb_frame(napi_env env, napi_callback_info info) {
  size_t argc = 5; napi_value args[5] = {0};
  napi_get_cb_info(env, info, &argc, args, NULL, NULL);
  uint64_t h = 0; bool lossless = false;
  double x = 0, y = 0, w = 0, ht = 0;
  if (argc >= 1) napi_get_value_bigint_uint64(env, args[0], &h, &lossless);
  if (argc >= 2) napi_get_value_double(env, args[1], &x);
  if (argc >= 3) napi_get_value_double(env, args[2], &y);
  if (argc >= 4) napi_get_value_double(env, args[3], &w);
  if (argc >= 5) napi_get_value_double(env, args[4], &ht);
  napi_value res; napi_get_boolean(env, wp_set_window_frame(h, x, y, w, ht), &res); return res;
}
static napi_value cb_screens(napi_env env, napi_callback_info info) {
  (void)info; double buf[16 * 9]; int32_t n = wp_read_screens(buf, 16);
  napi_value arr; napi_create_array_with_length(env, (size_t)n, &arr);
  for (int32_t i = 0; i < n; i++) {
    double* r = buf + i * 9;
    napi_value obj, ins;
    napi_create_object(env, &obj);
    napi_create_object(env, &ins);
    napi_set_named_property(env, obj, "x", mk_num(env, r[0]));
    napi_set_named_property(env, obj, "y", mk_num(env, r[1]));
    napi_set_named_property(env, obj, "width", mk_num(env, r[2]));
    napi_set_named_property(env, obj, "height", mk_num(env, r[3]));
    napi_set_named_property(env, obj, "scaleFactor", mk_num(env, r[4]));
    napi_set_named_property(env, ins, "left", mk_num(env, r[5]));
    napi_set_named_property(env, ins, "top", mk_num(env, r[6]));
    napi_set_named_property(env, ins, "right", mk_num(env, r[7]));
    napi_set_named_property(env, ins, "bottom", mk_num(env, r[8]));
    napi_set_named_property(env, obj, "insets", ins);
    napi_set_element(env, arr, (uint32_t)i, obj);
  }
  return arr;
}
__attribute__((visibility("default")))
napi_value napi_register_module_v1(napi_env env, napi_value exports) {
  napi_value f1, f2, f3, f4, f5;
  napi_create_function(env, "configureWindow", (size_t)-1, cb_configure, NULL, &f1);
  napi_create_function(env, "setActivationPolicy", (size_t)-1, cb_activation, NULL, &f2);
  napi_create_function(env, "getCursorPosition", (size_t)-1, cb_cursor, NULL, &f3);
  napi_create_function(env, "getScreenGeometries", (size_t)-1, cb_screens, NULL, &f4);
  napi_create_function(env, "setWindowFrame", (size_t)-1, cb_frame, NULL, &f5);
  napi_set_named_property(env, exports, "configureWindow", f1);
  napi_set_named_property(env, exports, "setActivationPolicy", f2);
  napi_set_named_property(env, exports, "getCursorPosition", f3);
  napi_set_named_property(env, exports, "getScreenGeometries", f4);
  napi_set_named_property(env, exports, "setWindowFrame", f5);
  return exports;
}
`;

let cachedBridge: MacOSBridge | null = null;
let initAttempted = false;
let overridePlatform: string | undefined;
let overrideBridge: MacOSBridge | null | undefined;

function activePlatform(): string {
  return overridePlatform ?? process.platform;
}

function safeUnlink(p: string): void {
  try {
    if (existsSync(p)) unlinkSync(p);
  } catch {
    /* ignore */
  }
}

function compileObjCSync(srcPath: string, outPath: string, shared: boolean): boolean {
  try {
    const clang = existsSync('/usr/bin/clang') ? '/usr/bin/clang' : 'clang';
    const args = shared
      ? ['-shared', '-fobjc-arc', '-O2', '-undefined', 'dynamic_lookup', '-framework', 'AppKit', '-framework', 'CoreGraphics', '-o', outPath, srcPath]
      : ['-bundle', '-undefined', 'dynamic_lookup', '-fobjc-arc', '-O2', '-framework', 'AppKit', '-framework', 'CoreGraphics', '-o', outPath, srcPath];
    const res = spawnSync(clang, args, { stdio: 'ignore' });
    return res.status === 0 && existsSync(outPath);
  } catch {
    return false;
  }
}

function toHandle(handle: bigint | number): bigint {
  if (typeof handle === 'bigint') return handle;
  return Number.isFinite(handle) && handle > 0 ? BigInt(Math.trunc(handle)) : 0n;
}

function normalizeScreens(raw: unknown): MacOSScreenGeometry[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const out: MacOSScreenGeometry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    const x = Number(r.x);
    const y = Number(r.y);
    const width = Number(r.width);
    const height = Number(r.height);
    if (![x, y, width, height].every(Number.isFinite)) continue;
    const scale = Number.isFinite(Number(r.scaleFactor)) && Number(r.scaleFactor) > 0 ? Number(r.scaleFactor) : 1;
    const ins = (r.insets as Record<string, unknown> | undefined) ?? {};
    const logical = {
      x,
      y,
      width,
      height,
    };
    out.push({
      x: Math.round(x * scale),
      y: Math.round(y * scale),
      width: Math.round(width * scale),
      height: Math.round(height * scale),
      logical,
      scaleFactor: scale,
      insets: {
        left: Math.max(0, Math.round(Number(ins.left) || 0)),
        top: Math.max(0, Math.round(Number(ins.top) || 0)),
        right: Math.max(0, Math.round(Number(ins.right) || 0)),
        bottom: Math.max(0, Math.round(Number(ins.bottom) || 0)),
      },
    });
  }
  return out.length > 0 ? out : null;
}

function hasBun(): boolean {
  return typeof (globalThis as { Bun?: unknown }).Bun !== 'undefined';
}

async function loadBunBridge(): Promise<MacOSBridge | null> {
  if (!hasBun()) return null;
  try {
    const spec = 'bun:ffi';
    const ffi = (await import(spec)) as {
      dlopen: (path: string, defs: Record<string, unknown>) => { symbols: Record<string, (...args: never[]) => unknown> };
      FFIType: Record<string, unknown>;
      ptr: (view: ArrayBufferView) => number;
    };
    const hash = createHash('sha256').update(OBJC_DYLIB_SOURCE).digest('hex').slice(0, 12);
    const cachePath = join(tmpdir(), `webview-pet-macos-${process.arch}-${hash}.dylib`);

    const openDylib = (libPath: string): MacOSBridge | null => {
      try {
        const lib = ffi.dlopen(libPath, {
          wp_dylib_configure: { args: [ffi.FFIType.u64, ffi.FFIType.i64, ffi.FFIType.i64, ffi.FFIType.bool, ffi.FFIType.bool], returns: ffi.FFIType.bool },
          wp_dylib_activation: { args: [ffi.FFIType.i64], returns: ffi.FFIType.bool },
          wp_dylib_cursor: { args: [ffi.FFIType.ptr], returns: ffi.FFIType.bool },
          wp_dylib_frame: { args: [ffi.FFIType.u64, ffi.FFIType.f64, ffi.FFIType.f64, ffi.FFIType.f64, ffi.FFIType.f64], returns: ffi.FFIType.bool },
          wp_dylib_screens: { args: [ffi.FFIType.ptr, ffi.FFIType.i32], returns: ffi.FFIType.i32 },
        });
        return {
          kind: 'bun-ffi',
          setActivationPolicy(policy: number) {
            try {
              return Boolean((lib.symbols.wp_dylib_activation as (p: bigint) => boolean)(BigInt(policy)));
            } catch {
              return false;
            }
          },
          configureWindow(handle, behavior, level, orderFront, unconstrainedFrame) {
            try {
              return Boolean(
                (lib.symbols.wp_dylib_configure as (h: bigint, b: bigint, l: bigint, o: boolean, u: boolean) => boolean)(
                  handle,
                  BigInt(behavior),
                  BigInt(level),
                  orderFront,
                  Boolean(unconstrainedFrame),
                ),
              );
            } catch {
              return false;
            }
          },
          getCursorPosition() {
            try {
              const buf = new Float64Array(2);
              if (!(lib.symbols.wp_dylib_cursor as (p: number) => boolean)(ffi.ptr(buf))) return null;
              return { x: buf[0]!, y: buf[1]! };
            } catch {
              return null;
            }
          },
          setWindowFrame(handle, x, y, width, height) {
            try {
              return Boolean((lib.symbols.wp_dylib_frame as (h: bigint, x: number, y: number, w: number, ht: number) => boolean)(handle, x, y, width, height));
            } catch {
              return false;
            }
          },
          getScreenGeometries() {
            try {
              const maxScreens = 16;
              const buf = new Float64Array(maxScreens * 9);
              const count = (lib.symbols.wp_dylib_screens as (p: number, m: number) => number)(ffi.ptr(buf), maxScreens);
              if (!(count > 0)) return null;
              const rows: unknown[] = [];
              for (let i = 0; i < count; i++) {
                const o = i * 9;
                rows.push({
                  x: buf[o],
                  y: buf[o + 1],
                  width: buf[o + 2],
                  height: buf[o + 3],
                  scaleFactor: buf[o + 4],
                  insets: { left: buf[o + 5], top: buf[o + 6], right: buf[o + 7], bottom: buf[o + 8] },
                });
              }
              return normalizeScreens(rows);
            } catch {
              return null;
            }
          },
        };
      } catch {
        return null;
      }
    };

    if (existsSync(cachePath)) {
      const existing = openDylib(cachePath);
      if (existing) return existing;
    }

    const srcPath = `${cachePath}.${process.pid}.m`;
    const tmpPath = `${cachePath}.${process.pid}.tmp.dylib`;
    try {
      writeFileSync(srcPath, OBJC_DYLIB_SOURCE, 'utf8');
      if (!compileObjCSync(srcPath, tmpPath, true)) {
        safeUnlink(tmpPath);
        return null;
      }
      renameSync(tmpPath, cachePath);
      return openDylib(cachePath);
    } catch {
      safeUnlink(tmpPath);
      return null;
    } finally {
      safeUnlink(srcPath);
    }
  } catch {
    return null;
  }
}

function loadNodeAddonSync(): MacOSBridge | null {
  if (hasBun()) return null;
  const hash = createHash('sha256').update(OBJC_NAPI_SOURCE).digest('hex').slice(0, 12);
  const cachePath = join(tmpdir(), `webview-pet-macos-${process.arch}-${hash}.node`);
  const req = createRequire(import.meta.url);

  const wrap = (mod: Record<string, unknown>): MacOSBridge | null => {
    if (typeof mod.configureWindow !== 'function' || typeof mod.setActivationPolicy !== 'function') return null;
    return {
      kind: 'clang-napi',
      setActivationPolicy(policy: number) {
        try {
          return Boolean((mod.setActivationPolicy as (p: number) => boolean)(policy));
        } catch {
          return false;
        }
      },
      configureWindow(handle, behavior, level, orderFront, unconstrainedFrame) {
        try {
          return Boolean(
            (mod.configureWindow as (h: bigint, b: number, l: number, o: boolean, u: boolean) => boolean)(
              handle,
              behavior,
              level,
              orderFront,
              Boolean(unconstrainedFrame),
            ),
          );
        } catch {
          return false;
        }
      },
      getCursorPosition() {
        try {
          if (typeof mod.getCursorPosition !== 'function') return null;
          const p = (mod.getCursorPosition as () => MacOSPoint | false | null)();
          return p && typeof p === 'object' && Number.isFinite(p.x) && Number.isFinite(p.y) ? p : null;
        } catch {
          return null;
        }
      },
      getScreenGeometries() {
        try {
          if (typeof mod.getScreenGeometries !== 'function') return null;
          return normalizeScreens((mod.getScreenGeometries as () => unknown)());
        } catch {
          return null;
        }
      },
      setWindowFrame(handle, x, y, width, height) {
        try {
          if (typeof mod.setWindowFrame !== 'function') return false;
          return Boolean((mod.setWindowFrame as (h: bigint, x: number, y: number, w: number, ht: number) => boolean)(handle, x, y, width, height));
        } catch {
          return false;
        }
      },
    };
  };

  if (existsSync(cachePath)) {
    try {
      const wrapped = wrap(req(cachePath) as Record<string, unknown>);
      if (wrapped) return wrapped;
    } catch {
      /* rebuild */
    }
  }

  const srcPath = `${cachePath}.${process.pid}.m`;
  const tmpPath = `${cachePath}.${process.pid}.tmp.node`;
  try {
    writeFileSync(srcPath, OBJC_NAPI_SOURCE, 'utf8');
    if (!compileObjCSync(srcPath, tmpPath, false)) {
      safeUnlink(tmpPath);
      return null;
    }
    renameSync(tmpPath, cachePath);
    return wrap(req(cachePath) as Record<string, unknown>);
  } catch {
    safeUnlink(tmpPath);
    return null;
  } finally {
    safeUnlink(srcPath);
  }
}

export async function initMacOSBridge(): Promise<MacOSBridge | null> {
  if (overrideBridge !== undefined) return overrideBridge;
  if (activePlatform() !== 'darwin') return null;
  if (cachedBridge) return cachedBridge;
  if (initAttempted) return null;
  initAttempted = true;
  cachedBridge = (await loadBunBridge()) ?? loadNodeAddonSync();
  return cachedBridge;
}

export function resolveMacOSBridgeSync(): MacOSBridge | null {
  if (overrideBridge !== undefined) return overrideBridge;
  if (activePlatform() !== 'darwin') return null;
  if (cachedBridge) return cachedBridge;
  if (!initAttempted && !hasBun()) {
    initAttempted = true;
    cachedBridge = loadNodeAddonSync();
  }
  return cachedBridge;
}

export function configureMacOSApplication(opts: { accessory?: boolean } = {}): boolean {
  if (activePlatform() !== 'darwin') return false;
  const bridge = resolveMacOSBridgeSync();
  if (!bridge) return false;
  return bridge.setActivationPolicy((opts.accessory ?? true) ? MACOS_ACTIVATION_POLICY_ACCESSORY : 0);
}

export function configureMacOSWindow(handle: bigint | number, cfg: MacOSWindowConfig): boolean {
  if (activePlatform() !== 'darwin') return false;
  const raw = toHandle(handle);
  if (raw === 0n) return false;
  const bridge = resolveMacOSBridgeSync();
  if (!bridge) return false;
  return bridge.configureWindow(
    raw,
    cfg.collectionBehavior ?? -1,
    cfg.level ?? -1,
    cfg.orderFront ?? true,
    Boolean(cfg.unconstrainedFrame),
  );
}

export function getMacOSScreenGeometries(): MacOSScreenGeometry[] | null {
  if (activePlatform() !== 'darwin') return null;
  const bridge = resolveMacOSBridgeSync();
  return bridge?.getScreenGeometries?.() ?? null;
}

export function getMacOSCursorPosition(): MacOSPoint | null {
  if (activePlatform() !== 'darwin') return null;
  const bridge = resolveMacOSBridgeSync();
  return bridge?.getCursorPosition?.() ?? null;
}

/** @internal Reset cached bridge state for deterministic unit testing. */
export function _resetMacOSBridgeForTest(opts?: { platform?: string; bridge?: MacOSBridge | null }): void {
  cachedBridge = null;
  initAttempted = false;
  overridePlatform = opts?.platform;
  overrideBridge = opts && 'bridge' in opts ? opts.bridge : undefined;
}
