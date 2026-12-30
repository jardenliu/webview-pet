/**
 * macOS native window & application configuration helper.
 *
 * `@webviewjs/webview` (Tao) exposes `alwaysOnTop` and `visibleOnAllWorkspaces`,
 * but on macOS with mixed-DPI multi-monitor setups (e.g. 2x Retina + 1x QHD):
 * - `win.getAvailableMonitors()` returns overlapping/inconsistent physical positions
 *   across displays of different scale factors.
 * - `win.setPosition()` / `win.getPosition()` multiply/divide by the window's *current*
 *   monitor scale factor, causing 2x jumps when crossing a mixed-DPI seam.
 * - `win.getCursorPosition()` multiplies by the primary display's scale factor even
 *   when the cursor is on a 1x secondary display, breaking click-through hit-testing.
 * - AppKit's `constrainFrameRect:toScreen:` clamps transparent pet windows below
 *   the macOS menu bar (`visibleFrame.maxY`).
 *
 * This module bridges directly into Apple's Objective-C / CoreGraphics runtime
 * (`libobjc.A.dylib`, `AppKit`, `CoreGraphics`) with zero added npm dependencies:
 * 1. Under Bun: built-in `bun:ffi` plus a tiny cached Objective-C dylib via
 *    `/usr/bin/clang`.
 * 2. Under Node.js: compiles a tiny headerless Objective-C N-API addon once via
 *    `/usr/bin/clang` and caches the `.node` binary in `os.tmpdir()`.
 * 3. Optional fallback: `koffi` if present in the consumer's project and `clang`
 *    is unavailable (e.g. macOS without Xcode Command Line Tools).
 *
 * On non-macOS platforms or if no bridge can be initialized, all functions are
 * safe no-ops returning `false` / `null`.
 */
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { existsSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MACOS_ACTIVATION_POLICY_ACCESSORY } from '../shared/constants.js';

export interface MacOSScreenInsets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface MacOSPoint {
  x: number;
  y: number;
}

export interface MacOSScreenGeometry {
  /** Screen frame top-left x in physical pixels (scaled by this display's scaleFactor). */
  x: number;
  /** Screen frame top-left y in physical pixels (scaled by this display's scaleFactor). */
  y: number;
  /** Screen frame width in physical pixels. */
  width: number;
  /** Screen frame height in physical pixels. */
  height: number;
  /** Screen frame in AppKit logical points (top-left origin of primary display). */
  logical: { x: number; y: number; width: number; height: number };
  /** Backing scale factor (e.g. 2 on Retina, 1 on standard displays). */
  scaleFactor: number;
  /** Work-area insets excluding menu bar and Dock, in logical points. */
  insets: MacOSScreenInsets;
}

export interface MacOSWindowConfig {
  /** NSWindowCollectionBehavior bitmask (negative / undefined leaves unchanged). */
  collectionBehavior?: number;
  /** NSWindowLevel (negative / undefined leaves unchanged). */
  level?: number;
  /** Call `orderFrontRegardless()` after applying behavior/level. Default true. */
  orderFront?: boolean;
  /**
   * Opt this window out of AppKit's `constrainFrameRect:toScreen:` so its
   * transparent top margin is not clamped below the macOS menu bar. Default false.
   */
  unconstrainedFrame?: boolean;
}

export type MacOSBridgeKind = 'bun-ffi' | 'clang-napi' | 'koffi';

export interface MacOSWindowBridge {
  readonly kind: MacOSBridgeKind;
  setActivationPolicy(policy: number): boolean;
  configureWindow(handle: bigint, behavior: number, level: number, orderFront: boolean, unconstrainedFrame?: boolean): boolean;
  getScreenInsets?(): MacOSScreenGeometry[] | null;
  setWindowPosition?(handle: bigint, x: number, y: number): boolean;
  getWindowPosition?(handle: bigint): MacOSPoint | null;
  getCursorPosition?(): MacOSPoint | null;
}

/**
 * Self-contained headerless Objective-C N-API addon source. Compiles cleanly
 * against macOS Cocoa + CoreGraphics without requiring `node_api.h` includes.
 */
const OBJC_NAPI_SOURCE = `#import <Cocoa/Cocoa.h>
#import <CoreGraphics/CoreGraphics.h>
#import <objc/runtime.h>
#include <stdbool.h>
#include <stdint.h>
#include <stddef.h>
#include <stdlib.h>

typedef void* napi_env;
typedef void* napi_value;
typedef void* napi_callback_info;
typedef napi_value (*napi_callback)(napi_env, napi_callback_info);

extern void napi_get_cb_info(napi_env, napi_callback_info, size_t*, napi_value*, napi_value*, void**);
extern void napi_get_value_bigint_uint64(napi_env, napi_value, uint64_t*, bool*);
extern void napi_get_value_double(napi_env, napi_value, double*);
extern void napi_get_value_int64(napi_env, napi_value, int64_t*);
extern void napi_get_value_bool(napi_env, napi_value, bool*);
extern void napi_get_boolean(napi_env, bool, napi_value*);
extern void napi_create_function(napi_env, const char*, size_t, napi_callback, void*, napi_value*);
extern void napi_set_named_property(napi_env, napi_value, const char*, napi_value);
extern napi_value napi_create_array_with_length(napi_env, size_t, napi_value*);
extern napi_value napi_create_object(napi_env, napi_value*);
extern napi_value napi_create_double(napi_env, double, napi_value*);
extern napi_value napi_set_element(napi_env, napi_value, uint32_t, napi_value);

static const void* webview_pet_unconstrained_key(void) {
  static char key;
  return &key;
}

static IMP g_orig_constrain_imp = NULL;

static NSRect webview_pet_constrain_frame_rect(id self, SEL _cmd, NSRect frameRect, NSScreen* screen) {
  if (objc_getAssociatedObject(self, webview_pet_unconstrained_key()) != nil) {
    return frameRect;
  }
  if (g_orig_constrain_imp) {
    typedef NSRect (*ConstrainFn)(id, SEL, NSRect, NSScreen*);
    return ((ConstrainFn)g_orig_constrain_imp)(self, _cmd, frameRect, screen);
  }
  return frameRect;
}

static NSWindow* resolve_window(id obj) {
  if (!obj) return nil;
  if ([obj isKindOfClass:[NSWindow class]]) return (NSWindow*)obj;
  if ([obj isKindOfClass:[NSView class]]) return ((NSView*)obj).window;
  return nil;
}

static double primary_screen_top(void) {
  NSArray<NSScreen*>* screens = [NSScreen screens];
  if (!screens || screens.count == 0) return 0.0;
  return NSMaxY(screens[0].frame);
}

static bool unconstrain_window_ptr(uint64_t rawHandle) {
  if (rawHandle == 0) return false;
  NSWindow* win = resolve_window((__bridge id)(void*)(uintptr_t)rawHandle);
  if (!win) return false;
  Class cls = [win class];
  SEL sel = @selector(constrainFrameRect:toScreen:);
  Method mNs = class_getInstanceMethod([NSWindow class], sel);
  if (!g_orig_constrain_imp && mNs) {
    g_orig_constrain_imp = method_getImplementation(mNs);
  }
  unsigned int count = 0;
  Method* list = class_copyMethodList(cls, &count);
  BOOL hasOwn = NO;
  for (unsigned int i = 0; i < count; i++) {
    if (method_getName(list[i]) == sel) {
      hasOwn = YES;
      break;
    }
  }
  if (list) free(list);
  if (!hasOwn) {
    const char* types = mNs ? method_getTypeEncoding(mNs) : "{CGRect={CGPoint=dd}{CGSize=dd}}56@0:8{CGRect={CGPoint=dd}{CGSize=dd}}16@48";
    class_addMethod(cls, sel, (IMP)webview_pet_constrain_frame_rect, types);
  }
  objc_setAssociatedObject(win, webview_pet_unconstrained_key(), @YES, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
  return true;
}

static napi_value configure_window(napi_env env, napi_callback_info info) {
  size_t argc = 5;
  napi_value args[5] = {0};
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
  bool unconstrainedFrame = false;
  if (argc >= 5) napi_get_value_bool(env, args[4], &unconstrainedFrame);
  if (rawHandle == 0) return result;

  __block BOOL ok = NO;
  void (^apply)(void) = ^{
    NSWindow* win = resolve_window((__bridge id)(void*)(uintptr_t)rawHandle);
    if (!win) return;
    if (unconstrainedFrame) unconstrain_window_ptr(rawHandle);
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

static napi_value set_window_position(napi_env env, napi_callback_info info) {
  size_t argc = 3;
  napi_value args[3] = {0};
  napi_get_cb_info(env, info, &argc, args, NULL, NULL);
  napi_value result;
  napi_get_boolean(env, false, &result);
  if (argc < 3) return result;

  uint64_t rawHandle = 0;
  bool lossless = false;
  double lx = 0, ly = 0;
  napi_get_value_bigint_uint64(env, args[0], &rawHandle, &lossless);
  napi_get_value_double(env, args[1], &lx);
  napi_get_value_double(env, args[2], &ly);
  if (rawHandle == 0) return result;

  __block BOOL ok = NO;
  void (^apply)(void) = ^{
    NSWindow* win = resolve_window((__bridge id)(void*)(uintptr_t)rawHandle);
    if (!win) return;
    double pTop = primary_screen_top();
    NSRect f = win.frame;
    double appKitY = pTop - ly - f.size.height;
    [win setFrameOrigin:NSMakePoint(lx, appKitY)];
    ok = YES;
  };
  if ([NSThread isMainThread]) apply();
  else dispatch_sync(dispatch_get_main_queue(), apply);

  napi_get_boolean(env, ok, &result);
  return result;
}

static napi_value make_num(napi_env env, double v) {
  napi_value out;
  napi_create_double(env, v, &out);
  return out;
}

static napi_value get_window_position(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value args[1] = {0};
  napi_get_cb_info(env, info, &argc, args, NULL, NULL);
  napi_value result;
  if (argc < 1) {
    napi_get_boolean(env, false, &result);
    return result;
  }
  uint64_t rawHandle = 0;
  bool lossless = false;
  napi_get_value_bigint_uint64(env, args[0], &rawHandle, &lossless);
  if (rawHandle == 0) {
    napi_get_boolean(env, false, &result);
    return result;
  }

  __block BOOL ok = NO;
  __block double outX = 0, outY = 0;
  void (^apply)(void) = ^{
    NSWindow* win = resolve_window((__bridge id)(void*)(uintptr_t)rawHandle);
    if (!win) return;
    double pTop = primary_screen_top();
    NSRect f = win.frame;
    outX = f.origin.x;
    outY = pTop - (f.origin.y + f.size.height);
    ok = YES;
  };
  if ([NSThread isMainThread]) apply();
  else dispatch_sync(dispatch_get_main_queue(), apply);

  if (!ok) {
    napi_get_boolean(env, false, &result);
    return result;
  }
  napi_value obj;
  napi_create_object(env, &obj);
  napi_set_named_property(env, obj, "x", make_num(env, outX));
  napi_set_named_property(env, obj, "y", make_num(env, outY));
  return obj;
}

static napi_value get_cursor_position(napi_env env, napi_callback_info info) {
  (void)info;
  __block BOOL ok = NO;
  __block double outX = 0, outY = 0;
  void (^apply)(void) = ^{
    CGEventRef ev = CGEventCreate(NULL);
    if (!ev) return;
    CGPoint p = CGEventGetLocation(ev);
    CFRelease(ev);
    outX = p.x;
    outY = p.y;
    ok = YES;
  };
  if ([NSThread isMainThread]) apply();
  else dispatch_sync(dispatch_get_main_queue(), apply);

  napi_value result;
  if (!ok) {
    napi_get_boolean(env, false, &result);
    return result;
  }
  napi_value obj;
  napi_create_object(env, &obj);
  napi_set_named_property(env, obj, "x", make_num(env, outX));
  napi_set_named_property(env, obj, "y", make_num(env, outY));
  return obj;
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

static napi_value get_screen_insets(napi_env env, napi_callback_info info) {
  (void)info;
  __block NSArray<NSDictionary*>* rows = nil;
  void (^readScreens)(void) = ^{
    @autoreleasepool {
      NSArray<NSScreen*>* screens = [NSScreen screens];
      if (!screens || screens.count == 0) return;
      CGFloat primaryTop = NSMaxY(screens[0].frame);
      NSMutableArray<NSDictionary*>* list = [NSMutableArray arrayWithCapacity:screens.count];
      for (NSUInteger i = 0; i < screens.count; i++) {
        NSScreen* s = screens[i];
        NSRect f = s.frame;
        NSRect v = s.visibleFrame;
        CGFloat scale = s.backingScaleFactor;
        if (!(scale > 0)) scale = 1.0;
        double lx = f.origin.x;
        double ly = primaryTop - NSMaxY(f);
        double lw = f.size.width;
        double lh = f.size.height;
        [list addObject:@{
          @"x": @(lx * scale),
          @"y": @(ly * scale),
          @"width": @(lw * scale),
          @"height": @(lh * scale),
          @"logicalX": @(lx),
          @"logicalY": @(ly),
          @"logicalW": @(lw),
          @"logicalH": @(lh),
          @"scaleFactor": @(scale),
          @"left": @(NSMinX(v) - NSMinX(f)),
          @"top": @(NSMaxY(f) - NSMaxY(v)),
          @"right": @(NSMaxX(f) - NSMaxX(v)),
          @"bottom": @(NSMinY(v) - NSMinY(f)),
        }];
      }
      rows = list;
    }
  };
  if ([NSThread isMainThread]) readScreens();
  else dispatch_sync(dispatch_get_main_queue(), readScreens);

  napi_value arr;
  napi_create_array_with_length(env, rows.count, &arr);
  for (NSUInteger i = 0; i < rows.count; i++) {
    NSDictionary* d = rows[i];
    napi_value obj, logicalObj, insetsObj;
    napi_create_object(env, &obj);
    napi_create_object(env, &logicalObj);
    napi_create_object(env, &insetsObj);
    napi_set_named_property(env, obj, "x", make_num(env, [d[@"x"] doubleValue]));
    napi_set_named_property(env, obj, "y", make_num(env, [d[@"y"] doubleValue]));
    napi_set_named_property(env, obj, "width", make_num(env, [d[@"width"] doubleValue]));
    napi_set_named_property(env, obj, "height", make_num(env, [d[@"height"] doubleValue]));
    napi_set_named_property(env, obj, "scaleFactor", make_num(env, [d[@"scaleFactor"] doubleValue]));
    napi_set_named_property(env, logicalObj, "x", make_num(env, [d[@"logicalX"] doubleValue]));
    napi_set_named_property(env, logicalObj, "y", make_num(env, [d[@"logicalY"] doubleValue]));
    napi_set_named_property(env, logicalObj, "width", make_num(env, [d[@"logicalW"] doubleValue]));
    napi_set_named_property(env, logicalObj, "height", make_num(env, [d[@"logicalH"] doubleValue]));
    napi_set_named_property(env, obj, "logical", logicalObj);
    napi_set_named_property(env, insetsObj, "left", make_num(env, [d[@"left"] doubleValue]));
    napi_set_named_property(env, insetsObj, "top", make_num(env, [d[@"top"] doubleValue]));
    napi_set_named_property(env, insetsObj, "right", make_num(env, [d[@"right"] doubleValue]));
    napi_set_named_property(env, insetsObj, "bottom", make_num(env, [d[@"bottom"] doubleValue]));
    napi_set_named_property(env, obj, "insets", insetsObj);
    napi_set_element(env, arr, (uint32_t)i, obj);
  }
  return arr;
}

__attribute__((visibility("default")))
napi_value napi_register_module_v1(napi_env env, napi_value exports) {
  napi_value fn1, fn2, fn3, fn4, fn5, fn6;
  napi_create_function(env, "configureWindow", (size_t)-1, configure_window, NULL, &fn1);
  napi_set_named_property(env, exports, "configureWindow", fn1);
  napi_create_function(env, "setActivationPolicy", (size_t)-1, set_activation_policy, NULL, &fn2);
  napi_set_named_property(env, exports, "setActivationPolicy", fn2);
  napi_create_function(env, "getScreenInsets", (size_t)-1, get_screen_insets, NULL, &fn3);
  napi_set_named_property(env, exports, "getScreenInsets", fn3);
  napi_create_function(env, "setWindowPosition", (size_t)-1, set_window_position, NULL, &fn4);
  napi_set_named_property(env, exports, "setWindowPosition", fn4);
  napi_create_function(env, "getWindowPosition", (size_t)-1, get_window_position, NULL, &fn5);
  napi_set_named_property(env, exports, "getWindowPosition", fn5);
  napi_create_function(env, "getCursorPosition", (size_t)-1, get_cursor_position, NULL, &fn6);
  napi_set_named_property(env, exports, "getCursorPosition", fn6);
  return exports;
}
`;

/**
 * Headerless Objective-C shared library loaded via `bun:ffi` `dlopen`
 * providing `constrainFrameRect:toScreen:` opt-out, `NSScreen` geometry/insets,
 * direct AppKit logical window positioning (`setFrameOrigin:`), and exact
 * `CGEventGetLocation` cursor coordinates.
 */
const OBJC_DYLIB_SOURCE = `#import <Cocoa/Cocoa.h>
#import <CoreGraphics/CoreGraphics.h>
#import <objc/runtime.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>

static const void* webview_pet_unconstrained_key(void) {
  static char key;
  return &key;
}

static IMP g_orig_constrain_imp = NULL;

static NSRect webview_pet_constrain_frame_rect(id self, SEL _cmd, NSRect frameRect, NSScreen* screen) {
  if (objc_getAssociatedObject(self, webview_pet_unconstrained_key()) != nil) {
    return frameRect;
  }
  if (g_orig_constrain_imp) {
    typedef NSRect (*ConstrainFn)(id, SEL, NSRect, NSScreen*);
    return ((ConstrainFn)g_orig_constrain_imp)(self, _cmd, frameRect, screen);
  }
  return frameRect;
}

static NSWindow* resolve_window_ptr(uint64_t rawHandle) {
  id obj = (__bridge id)(void*)(uintptr_t)rawHandle;
  if (!obj) return nil;
  if ([obj isKindOfClass:[NSWindow class]]) return (NSWindow*)obj;
  if ([obj isKindOfClass:[NSView class]]) return ((NSView*)obj).window;
  return nil;
}

static double primary_screen_top_ptr(void) {
  NSArray<NSScreen*>* screens = [NSScreen screens];
  if (!screens || screens.count == 0) return 0.0;
  return NSMaxY(screens[0].frame);
}

bool webview_pet_unconstrain_window(uint64_t rawHandle) {
  if (rawHandle == 0) return false;
  __block BOOL ok = NO;
  void (^apply)(void) = ^{
    NSWindow* win = resolve_window_ptr(rawHandle);
    if (!win) return;
    Class cls = [win class];
    SEL sel = @selector(constrainFrameRect:toScreen:);
    Method mNs = class_getInstanceMethod([NSWindow class], sel);
    if (!g_orig_constrain_imp && mNs) {
      g_orig_constrain_imp = method_getImplementation(mNs);
    }
    unsigned int count = 0;
    Method* list = class_copyMethodList(cls, &count);
    BOOL hasOwn = NO;
    for (unsigned int i = 0; i < count; i++) {
      if (method_getName(list[i]) == sel) {
        hasOwn = YES;
        break;
      }
    }
    if (list) free(list);
    if (!hasOwn) {
      const char* types = mNs ? method_getTypeEncoding(mNs) : "{CGRect={CGPoint=dd}{CGSize=dd}}56@0:8{CGRect={CGPoint=dd}{CGSize=dd}}16@48";
      class_addMethod(cls, sel, (IMP)webview_pet_constrain_frame_rect, types);
    }
    objc_setAssociatedObject(win, webview_pet_unconstrained_key(), @YES, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    ok = YES;
  };
  if ([NSThread isMainThread]) apply();
  else dispatch_sync(dispatch_get_main_queue(), apply);
  return ok ? true : false;
}

bool webview_pet_set_window_pos_logical(uint64_t rawHandle, double lx, double ly) {
  if (rawHandle == 0) return false;
  __block BOOL ok = NO;
  void (^apply)(void) = ^{
    NSWindow* win = resolve_window_ptr(rawHandle);
    if (!win) return;
    double pTop = primary_screen_top_ptr();
    NSRect f = win.frame;
    double appKitY = pTop - ly - f.size.height;
    [win setFrameOrigin:NSMakePoint(lx, appKitY)];
    ok = YES;
  };
  if ([NSThread isMainThread]) apply();
  else dispatch_sync(dispatch_get_main_queue(), apply);
  return ok ? true : false;
}

bool webview_pet_get_window_pos_logical(uint64_t rawHandle, double* outXY) {
  if (rawHandle == 0 || !outXY) return false;
  __block BOOL ok = NO;
  void (^apply)(void) = ^{
    NSWindow* win = resolve_window_ptr(rawHandle);
    if (!win) return;
    double pTop = primary_screen_top_ptr();
    NSRect f = win.frame;
    outXY[0] = f.origin.x;
    outXY[1] = pTop - (f.origin.y + f.size.height);
    ok = YES;
  };
  if ([NSThread isMainThread]) apply();
  else dispatch_sync(dispatch_get_main_queue(), apply);
  return ok ? true : false;
}

bool webview_pet_get_cursor_logical(double* outXY) {
  if (!outXY) return false;
  __block BOOL ok = NO;
  void (^apply)(void) = ^{
    CGEventRef ev = CGEventCreate(NULL);
    if (!ev) return;
    CGPoint p = CGEventGetLocation(ev);
    CFRelease(ev);
    outXY[0] = p.x;
    outXY[1] = p.y;
    ok = YES;
  };
  if ([NSThread isMainThread]) apply();
  else dispatch_sync(dispatch_get_main_queue(), apply);
  return ok ? true : false;
}

// Each screen writes 13 doubles:
// [0..3] logical (x, y, w, h), [4] scaleFactor, [5..8] insets (L, T, R, B), [9..12] physical (x, y, w, h)
int32_t webview_pet_get_screen_insets(double* outBuf, int32_t maxScreens) {
  __block int32_t count = 0;
  void (^readScreens)(void) = ^{
    @autoreleasepool {
      NSArray<NSScreen*>* screens = [NSScreen screens];
      if (!screens || screens.count == 0 || !outBuf || maxScreens <= 0) return;
      NSUInteger n = MIN(screens.count, (NSUInteger)maxScreens);
      CGFloat primaryTop = NSMaxY(screens[0].frame);
      for (NSUInteger i = 0; i < n; i++) {
        NSScreen* s = screens[i];
        NSRect f = s.frame;
        NSRect v = s.visibleFrame;
        CGFloat scale = s.backingScaleFactor;
        if (!(scale > 0)) scale = 1.0;
        double lx = f.origin.x;
        double ly = primaryTop - NSMaxY(f);
        double lw = f.size.width;
        double lh = f.size.height;
        double* row = outBuf + i * 13;
        row[0] = lx;
        row[1] = ly;
        row[2] = lw;
        row[3] = lh;
        row[4] = scale;
        row[5] = NSMinX(v) - NSMinX(f);
        row[6] = NSMaxY(f) - NSMaxY(v);
        row[7] = NSMaxX(f) - NSMaxX(v);
        row[8] = NSMinY(v) - NSMinY(f);
        row[9] = lx * scale;
        row[10] = ly * scale;
        row[11] = lw * scale;
        row[12] = lh * scale;
      }
      count = (int32_t)n;
    }
  };
  if ([NSThread isMainThread]) readScreens();
  else dispatch_sync(dispatch_get_main_queue(), readScreens);
  return count;
}
`;

interface RawScreenInsetEntry {
  x: number;
  y: number;
  width: number;
  height: number;
  logical?: { x: number; y: number; width: number; height: number };
  scaleFactor: number;
  insets: MacOSScreenInsets;
}

interface ClangAddonExports {
  configureWindow(
    handle: bigint,
    behavior: number,
    level: number,
    orderFront: boolean,
    unconstrainedFrame: boolean,
  ): boolean;
  setActivationPolicy(policy: number): boolean;
  getScreenInsets?(): RawScreenInsetEntry[] | null;
  setWindowPosition?(handle: bigint, x: number, y: number): boolean;
  getWindowPosition?(handle: bigint): MacOSPoint | false | null;
  getCursorPosition?(): MacOSPoint | false | null;
}

interface ClangDylibSymbols {
  webview_pet_unconstrain_window: (handle: bigint) => boolean;
  webview_pet_set_window_pos_logical: (handle: bigint, x: number, y: number) => boolean;
  webview_pet_get_window_pos_logical: (handle: bigint, outXY: unknown) => boolean;
  webview_pet_get_cursor_logical: (outXY: unknown) => boolean;
  webview_pet_get_screen_insets: (outBuf: unknown, maxScreens: number) => number;
}

function normalizeScreenGeometries(raw: RawScreenInsetEntry[] | null | undefined): MacOSScreenGeometry[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const out: MacOSScreenGeometry[] = [];
  for (const r of raw) {
    if (!r || !Number.isFinite(r.x) || !Number.isFinite(r.y) || !Number.isFinite(r.width) || !Number.isFinite(r.height)) {
      continue;
    }
    const scale = Number.isFinite(r.scaleFactor) && r.scaleFactor > 0 ? r.scaleFactor : 1;
    const ins = r.insets;
    const logical =
      r.logical &&
      Number.isFinite(r.logical.x) &&
      Number.isFinite(r.logical.y) &&
      Number.isFinite(r.logical.width) &&
      Number.isFinite(r.logical.height)
        ? {
            x: r.logical.x,
            y: r.logical.y,
            width: r.logical.width,
            height: r.logical.height,
          }
        : {
            x: r.x / scale,
            y: r.y / scale,
            width: r.width / scale,
            height: r.height / scale,
          };
    out.push({
      x: Math.round(r.x),
      y: Math.round(r.y),
      width: Math.round(r.width),
      height: Math.round(r.height),
      logical,
      scaleFactor: scale,
      insets: {
        top: Math.max(0, Math.round(ins?.top ?? 0)),
        right: Math.max(0, Math.round(ins?.right ?? 0)),
        bottom: Math.max(0, Math.round(ins?.bottom ?? 0)),
        left: Math.max(0, Math.round(ins?.left ?? 0)),
      },
    });
  }
  return out.length > 0 ? out : null;
}

function normalizePoint(p: MacOSPoint | false | null | undefined): MacOSPoint | null {
  if (!p || typeof p !== 'object') return null;
  if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return null;
  return { x: p.x, y: p.y };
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

// ── Bridge 1: Bun built-in FFI (+ optional cached clang dylib) ───────────────

let cachedBunNativeDylib: ClangDylibSymbols | null = null;
let bunDylibAttempted = false;

function getClangBin(): string {
  return existsSync('/usr/bin/clang') ? '/usr/bin/clang' : 'clang';
}

function compileNativeSync(outPath: string, srcPath: string): boolean {
  try {
    const req = createRequire(import.meta.url);
    const cp = req('node:child_process') as typeof import('node:child_process');
    const res = cp.spawnSync(
      getClangBin(),
      ['-shared', '-fobjc-arc', '-O2', '-undefined', 'dynamic_lookup', '-framework', 'AppKit', '-framework', 'CoreGraphics', '-o', outPath, srcPath],
      { stdio: 'ignore' },
    );
    return res.status === 0 && existsSync(outPath);
  } catch {
    return false;
  }
}

function loadBunNativeDylibSync(ffiMod: {
  dlopen: (path: string, defs: Record<string, unknown>) => { symbols: Record<string, (...args: never[]) => unknown> };
  FFIType: Record<string, unknown>;
  ptr: (view: ArrayBufferView) => number;
}): ClangDylibSymbols | null {
  if (cachedBunNativeDylib) return cachedBunNativeDylib;
  if (bunDylibAttempted) return null;
  bunDylibAttempted = true;

  const hash = createHash('sha256').update(OBJC_DYLIB_SOURCE).digest('hex').slice(0, 12);
  const cachePath = join(tmpdir(), `webview-pet-macos-${process.arch}-${hash}.dylib`);

  const open = (libPath: string): ClangDylibSymbols | null => {
    try {
      const lib = ffiMod.dlopen(libPath, {
        webview_pet_unconstrain_window: { args: [ffiMod.FFIType.u64], returns: ffiMod.FFIType.bool },
        webview_pet_set_window_pos_logical: { args: [ffiMod.FFIType.u64, ffiMod.FFIType.f64, ffiMod.FFIType.f64], returns: ffiMod.FFIType.bool },
        webview_pet_get_window_pos_logical: { args: [ffiMod.FFIType.u64, ffiMod.FFIType.ptr], returns: ffiMod.FFIType.bool },
        webview_pet_get_cursor_logical: { args: [ffiMod.FFIType.ptr], returns: ffiMod.FFIType.bool },
        webview_pet_get_screen_insets: { args: [ffiMod.FFIType.ptr, ffiMod.FFIType.i32], returns: ffiMod.FFIType.i32 },
      });
      return {
        webview_pet_unconstrain_window: lib.symbols.webview_pet_unconstrain_window as unknown as (handle: bigint) => boolean,
        webview_pet_set_window_pos_logical: lib.symbols.webview_pet_set_window_pos_logical as unknown as (
          handle: bigint,
          x: number,
          y: number,
        ) => boolean,
        webview_pet_get_window_pos_logical: lib.symbols.webview_pet_get_window_pos_logical as unknown as (
          handle: bigint,
          outXY: unknown,
        ) => boolean,
        webview_pet_get_cursor_logical: lib.symbols.webview_pet_get_cursor_logical as unknown as (outXY: unknown) => boolean,
        webview_pet_get_screen_insets: lib.symbols.webview_pet_get_screen_insets as unknown as (
          outBuf: unknown,
          maxScreens: number,
        ) => number,
      };
    } catch {
      return null;
    }
  };

  if (existsSync(cachePath)) {
    const loaded = open(cachePath);
    if (loaded) {
      cachedBunNativeDylib = loaded;
      return loaded;
    }
  }

  const srcPath = `${cachePath}.${process.pid}.m`;
  const tmpPath = `${cachePath}.${process.pid}.tmp.dylib`;
  try {
    writeFileSync(srcPath, OBJC_DYLIB_SOURCE, 'utf8');
    if (!compileNativeSync(tmpPath, srcPath)) {
      safeUnlink(tmpPath);
      return null;
    }
    renameSync(tmpPath, cachePath);
    const loaded = open(cachePath);
    if (loaded) cachedBunNativeDylib = loaded;
    return loaded;
  } catch {
    safeUnlink(tmpPath);
    return null;
  } finally {
    safeUnlink(srcPath);
  }
}

function createBunBridgeSync(ffiMod: {
  dlopen: (path: string, defs: Record<string, unknown>) => { symbols: Record<string, (...args: never[]) => unknown> };
  FFIType: Record<string, unknown>;
  ptr: (view: ArrayBufferView) => number;
}): MacOSWindowBridge {
  const { dlopen, FFIType, ptr } = ffiMod;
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

  const resolveNSWindow = (handle: bigint): bigint => {
    if (handle === 0n) return 0n;
    if (nsViewCls && msgBoolPtr.symbols.objc_msgSend(handle as never, sel('isKindOfClass:') as never, nsViewCls as never)) {
      const parentWin = msgU64.symbols.objc_msgSend(handle as never, sel('window') as never) as bigint;
      return parentWin || 0n;
    }
    return handle;
  };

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
    configureWindow(handle: bigint, behavior: number, level: number, orderFront: boolean, unconstrainedFrame?: boolean): boolean {
      try {
        const winObj = resolveNSWindow(handle);
        if (!winObj) return false;
        if (unconstrainedFrame) {
          const dylib = loadBunNativeDylibSync(ffiMod);
          dylib?.webview_pet_unconstrain_window(winObj);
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
    setWindowPosition(handle: bigint, x: number, y: number): boolean {
      try {
        const winObj = resolveNSWindow(handle);
        if (!winObj) return false;
        const dylib = loadBunNativeDylibSync(ffiMod);
        if (!dylib) return false;
        return Boolean(dylib.webview_pet_set_window_pos_logical(winObj, x, y));
      } catch {
        return false;
      }
    },
    getWindowPosition(handle: bigint): MacOSPoint | null {
      try {
        const winObj = resolveNSWindow(handle);
        if (!winObj) return null;
        const dylib = loadBunNativeDylibSync(ffiMod);
        if (!dylib) return null;
        const buf = new Float64Array(2);
        if (!dylib.webview_pet_get_window_pos_logical(winObj, ptr(buf))) return null;
        return normalizePoint({ x: buf[0]!, y: buf[1]! });
      } catch {
        return null;
      }
    },
    getCursorPosition(): MacOSPoint | null {
      try {
        const dylib = loadBunNativeDylibSync(ffiMod);
        if (!dylib) return null;
        const buf = new Float64Array(2);
        if (!dylib.webview_pet_get_cursor_logical(ptr(buf))) return null;
        return normalizePoint({ x: buf[0]!, y: buf[1]! });
      } catch {
        return null;
      }
    },
    getScreenInsets(): MacOSScreenGeometry[] | null {
      try {
        const dylib = loadBunNativeDylibSync(ffiMod);
        if (!dylib) return null;
        const maxScreens = 16;
        const buf = new Float64Array(maxScreens * 13);
        const count = dylib.webview_pet_get_screen_insets(ptr(buf), maxScreens);
        if (!(count > 0)) return null;
        const raw: RawScreenInsetEntry[] = [];
        for (let i = 0; i < count; i++) {
          const o = i * 13;
          raw.push({
            logical: {
              x: buf[o]!,
              y: buf[o + 1]!,
              width: buf[o + 2]!,
              height: buf[o + 3]!,
            },
            scaleFactor: buf[o + 4]!,
            insets: {
              left: buf[o + 5]!,
              top: buf[o + 6]!,
              right: buf[o + 7]!,
              bottom: buf[o + 8]!,
            },
            x: buf[o + 9]!,
            y: buf[o + 10]!,
            width: buf[o + 11]!,
            height: buf[o + 12]!,
          });
        }
        return normalizeScreenGeometries(raw);
      } catch {
        return null;
      }
    },
  };
}

async function tryCreateBunBridge(): Promise<MacOSWindowBridge | null> {
  if (!hasBunRuntime()) return null;
  try {
    const spec = 'bun:ffi';
    const ffiMod = (await import(spec)) as unknown as {
      dlopen: (path: string, defs: Record<string, unknown>) => { symbols: Record<string, (...args: never[]) => unknown> };
      FFIType: Record<string, unknown>;
      ptr: (view: ArrayBufferView) => number;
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
      configureWindow(handle: bigint, behavior: number, level: number, orderFront: boolean, unconstrainedFrame?: boolean): boolean {
        try {
          return Boolean(mod.configureWindow(handle, behavior, level, orderFront, Boolean(unconstrainedFrame)));
        } catch {
          return false;
        }
      },
      getScreenInsets(): MacOSScreenGeometry[] | null {
        try {
          if (typeof mod.getScreenInsets !== 'function') return null;
          return normalizeScreenGeometries(mod.getScreenInsets());
        } catch {
          return null;
        }
      },
      setWindowPosition(handle: bigint, x: number, y: number): boolean {
        try {
          if (typeof mod.setWindowPosition !== 'function') return false;
          return Boolean(mod.setWindowPosition(handle, x, y));
        } catch {
          return false;
        }
      },
      getWindowPosition(handle: bigint): MacOSPoint | null {
        try {
          if (typeof mod.getWindowPosition !== 'function') return null;
          return normalizePoint(mod.getWindowPosition(handle));
        } catch {
          return null;
        }
      },
      getCursorPosition(): MacOSPoint | null {
        try {
          if (typeof mod.getCursorPosition !== 'function') return null;
          return normalizePoint(mod.getCursorPosition());
        } catch {
          return null;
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

  const clangBin = getClangBin();
  const srcPath = `${cachePath}.${process.pid}.m`;
  const tmpBinPath = `${cachePath}.${process.pid}.tmp.node`;
  try {
    writeFileSync(srcPath, OBJC_NAPI_SOURCE, 'utf8');
    if (!compileNativeSync(tmpBinPath, srcPath)) {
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
      struct(name: string, def: Record<string, string>): unknown;
      pointer(type: unknown): unknown;
      register(cb: (...args: never[]) => unknown, ret: string, args: string[]): unknown;
    };
    const lib = koffi.load('/usr/lib/libobjc.A.dylib');
    const objc_getClass = lib.func('void *objc_getClass(const char *name)');
    const sel_registerName = lib.func('void *sel_registerName(const char *name)');
    const msg_ptr = lib.func('void *objc_msgSend(void *obj, void *sel)');
    const msg_set_i64 = lib.func('void objc_msgSend(void *obj, void *sel, int64_t val)');
    const msg_void = lib.func('void objc_msgSend(void *obj, void *sel)');
    const msg_bool_i64 = lib.func('bool objc_msgSend(void *obj, void *sel, int64_t val)');
    const msg_bool_ptr = lib.func('bool objc_msgSend(void *obj, void *sel, void *val)');
    const msg_u64_bool = lib.func('void *objc_msgSend(void *cls, void *sel, bool val)');
    const objc_set_assoc = lib.func('void objc_setAssociatedObject(void *obj, void *key, void *val, uintptr_t policy)');
    const objc_get_assoc = lib.func('void *objc_getAssociatedObject(void *obj, void *key)');
    const class_get_method = lib.func('void *class_getInstanceMethod(void *cls, void *sel)');
    const method_get_imp = lib.func('void *method_getImplementation(void *m)');
    const method_get_types = lib.func('const char *method_getTypeEncoding(void *m)');
    const class_add_method = lib.func('bool class_addMethod(void *cls, void *sel, void *imp, const char *types)');

    const NSRect = koffi.struct('NSRect', { x: 'double', y: 'double', width: 'double', height: 'double' });
    const NSPoint = koffi.struct('NSPoint', { x: 'double', y: 'double' });
    const msg_rect = lib.func('void objc_msgSend_stret(void *outRect, void *obj, void *sel)');
    const msg_set_origin = lib.func('void objc_msgSend(void *obj, void *sel, NSPoint pt)');
    const msg_f64 = lib.func('double objc_msgSend(void *obj, void *sel)');

    let cgGetLoc: ((ev: unknown) => { x: number; y: number }) | null = null;
    let cgCreateEv: ((src: unknown) => unknown) | null = null;
    let cfRelease: ((ref: unknown) => void) | null = null;
    try {
      const cgLib = koffi.load('/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics');
      const cfLib = koffi.load('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation');
      cgCreateEv = cgLib.func('void *CGEventCreate(void *source)') as unknown as (src: unknown) => unknown;
      cgGetLoc = cgLib.func('NSPoint CGEventGetLocation(void *ev)') as unknown as (ev: unknown) => { x: number; y: number };
      cfRelease = cfLib.func('void CFRelease(void *ref)') as unknown as (ref: unknown) => void;
    } catch {
      /* CoreGraphics optional */
    }

    const sel = (name: string) => sel_registerName(name);
    const nsWinCls = objc_getClass('NSWindow');
    const nsViewCls = objc_getClass('NSView');
    const markerKey = objc_getClass('WebviewPetUnconstrainedWindowMarker');
    const yesVal = objc_getClass('NSNumber') ? msg_u64_bool(objc_getClass('NSNumber'), sel('numberWithBool:'), true) : null;

    let installedConstrain = false;
    let origConstrainFn: ((self: unknown, cmd: unknown, rect: unknown, screen: unknown) => unknown) | null = null;

    const primaryTop = (): number => {
      const nsScreenCls = objc_getClass('NSScreen');
      if (!nsScreenCls) return 0;
      const arr = msg_ptr(nsScreenCls, sel('screens'));
      if (!arr) return 0;
      const first = msg_ptr(arr, sel('firstObject'));
      if (!first) return 0;
      const r = {} as { x: number; y: number; width: number; height: number };
      msg_rect(r, first, sel('frame'));
      return r.y + r.height;
    };

    const resolveWin = (handle: bigint): unknown => {
      if (handle === 0n) return null;
      const ptr = handle;
      if (nsViewCls && msg_bool_ptr(ptr, sel('isKindOfClass:'), nsViewCls)) {
        const maybeWin = msg_ptr(ptr, sel('window'));
        if (maybeWin) return maybeWin;
      }
      return ptr;
    };

    const unconstrain = (winObj: unknown): void => {
      if (!winObj || !markerKey || !yesVal) return;
      if (!installedConstrain && nsWinCls) {
        const winCls = msg_ptr(winObj, sel('class'));
        const cSel = sel('constrainFrameRect:toScreen:');
        const mNs = class_get_method(nsWinCls, cSel);
        const origImp = mNs ? method_get_imp(mNs) : null;
        if (origImp) {
          const origPtr = koffi.pointer(NSRect);
          void origPtr;
          origConstrainFn = lib.func(`NSRect call_constrain(void *self, void *cmd, NSRect rect, void *screen)`) as unknown as typeof origConstrainFn;
          void origConstrainFn;
        }
        const types = (mNs ? method_get_types(mNs) : '{CGRect={CGPoint=dd}{CGSize=dd}}56@0:8{CGRect={CGPoint=dd}{CGSize=dd}}16@48') as string;
        const cb = koffi.register(
          (self: unknown, cmd: unknown, rect: { x: number; y: number; width: number; height: number }, screen: unknown) => {
            if (objc_get_assoc(self, markerKey)) return rect;
            if (origConstrainFn) return origConstrainFn(self, cmd, rect, screen);
            return rect;
          },
          'NSRect',
          ['void *', 'void *', 'NSRect', 'void *'],
        );
        if (winCls) {
          class_add_method(winCls, cSel, cb, types);
          installedConstrain = true;
        }
      }
      objc_set_assoc(winObj, markerKey, yesVal, 1);
    };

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
      configureWindow(handle: bigint, behavior: number, level: number, orderFront: boolean, unconstrainedFrame?: boolean): boolean {
        try {
          const winObj = resolveWin(handle);
          if (!winObj) return false;
          if (unconstrainedFrame) unconstrain(winObj);
          if (behavior >= 0) msg_set_i64(winObj, sel('setCollectionBehavior:'), behavior);
          if (level >= 0) msg_set_i64(winObj, sel('setLevel:'), level);
          if (orderFront) msg_void(winObj, sel('orderFrontRegardless'));
          return true;
        } catch {
          return false;
        }
      },
      setWindowPosition(handle: bigint, x: number, y: number): boolean {
        try {
          const winObj = resolveWin(handle);
          if (!winObj) return false;
          const f = {} as { x: number; y: number; width: number; height: number };
          msg_rect(f, winObj, sel('frame'));
          const pTop = primaryTop();
          const appKitY = pTop - y - f.height;
          msg_set_origin(winObj, sel('setFrameOrigin:'), { x, y: appKitY });
          return true;
        } catch {
          return false;
        }
      },
      getWindowPosition(handle: bigint): MacOSPoint | null {
        try {
          const winObj = resolveWin(handle);
          if (!winObj) return null;
          const f = {} as { x: number; y: number; width: number; height: number };
          msg_rect(f, winObj, sel('frame'));
          const pTop = primaryTop();
          return normalizePoint({ x: f.x, y: pTop - (f.y + f.height) });
        } catch {
          return null;
        }
      },
      getCursorPosition(): MacOSPoint | null {
        try {
          if (!cgCreateEv || !cgGetLoc) return null;
          const ev = cgCreateEv(null);
          if (!ev) return null;
          const p = cgGetLoc(ev);
          cfRelease?.(ev);
          return normalizePoint(p);
        } catch {
          return null;
        }
      },
      getScreenInsets(): MacOSScreenGeometry[] | null {
        try {
          const nsScreenCls = objc_getClass('NSScreen');
          if (!nsScreenCls) return null;
          const screensArr = msg_ptr(nsScreenCls, sel('screens'));
          if (!screensArr) return null;
          const count = Number(msg_ptr(screensArr, sel('count')) ?? 0);
          if (!(count > 0)) return null;
          const msg_idx = lib.func('void *objc_msgSend(void *arr, void *sel, uint64_t idx)');
          const primaryRect = {} as { x: number; y: number; width: number; height: number };
          msg_rect(primaryRect, msg_idx(screensArr, sel('objectAtIndex:'), 0), sel('frame'));
          const primaryTopY = primaryRect.y + primaryRect.height;
          const raw: RawScreenInsetEntry[] = [];
          for (let i = 0; i < count; i++) {
            const s = msg_idx(screensArr, sel('objectAtIndex:'), i);
            if (!s) continue;
            const frame = {} as { x: number; y: number; width: number; height: number };
            const vis = {} as { x: number; y: number; width: number; height: number };
            msg_rect(frame, s, sel('frame'));
            msg_rect(vis, s, sel('visibleFrame'));
            const scale = Number(msg_f64(s, sel('backingScaleFactor')) ?? 1) || 1;
            const lx = frame.x;
            const ly = primaryTopY - (frame.y + frame.height);
            const lw = frame.width;
            const lh = frame.height;
            raw.push({
              x: lx * scale,
              y: ly * scale,
              width: lw * scale,
              height: lh * scale,
              logical: { x: lx, y: ly, width: lw, height: lh },
              scaleFactor: scale,
              insets: {
                left: vis.x - frame.x,
                top: frame.y + frame.height - (vis.y + vis.height),
                right: frame.x + frame.width - (vis.x + vis.width),
                bottom: vis.y - frame.y,
              },
            });
          }
          return normalizeScreenGeometries(raw);
        } catch {
          return null;
        }
      },
    };
  } catch {
    return null;
  }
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

  // 1. Bun built-in FFI (plus cached clang dylib for constrainFrameRect, positioning & cursor).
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
export function resolveMacOSBridgeSync(): MacOSWindowBridge | null {
  if (overrideBridge !== undefined) return overrideBridge;
  if (activePlatform() !== 'darwin') return null;
  if (cachedBridge) return cachedBridge;
  if (hasBunRuntime()) {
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
  const bridge = resolveMacOSBridgeSync();
  if (!bridge) return false;
  const policy = (opts.accessory ?? true) ? MACOS_ACTIVATION_POLICY_ACCESSORY : 0;
  return bridge.setActivationPolicy(policy);
}

/**
 * Configure a macOS `NSWindow` (or its `NSView` native handle) with
 * `collectionBehavior` (e.g. `canJoinAllSpaces | stationary | ignoresCycle | fullScreenAuxiliary`),
 * window `level`, optional `orderFrontRegardless()`, and optional `unconstrainedFrame`
 * (prevents AppKit's `constrainFrameRect:toScreen:` from clamping transparent top margins
 * below the macOS menu bar).
 */
export function configureMacOSWindow(handle: bigint | number, cfg: MacOSWindowConfig): boolean {
  if (activePlatform() !== 'darwin') return false;
  const raw = toBigIntHandle(handle);
  if (raw === 0n) return false;
  const bridge = resolveMacOSBridgeSync();
  if (!bridge) return false;
  const behavior = cfg.collectionBehavior ?? -1;
  const level = cfg.level ?? -1;
  const orderFront = cfg.orderFront ?? true;
  const unconstrainedFrame = Boolean(cfg.unconstrainedFrame);
  return bridge.configureWindow(raw, behavior, level, orderFront, unconstrainedFrame);
}

/**
 * Move a macOS `NSWindow` directly in AppKit logical desktop points (top-left
 * origin of the primary display) via `setFrameOrigin:`, avoiding Tao's mixed-DPI
 * scale-factor jump when crossing monitors of different DPI.
 */
export function setMacOSWindowPosition(handle: bigint | number, x: number, y: number): boolean {
  if (activePlatform() !== 'darwin') return false;
  const raw = toBigIntHandle(handle);
  if (raw === 0n || !Number.isFinite(x) || !Number.isFinite(y)) return false;
  const bridge = resolveMacOSBridgeSync();
  if (!bridge || typeof bridge.setWindowPosition !== 'function') return false;
  try {
    return bridge.setWindowPosition(raw, x, y);
  } catch {
    return false;
  }
}

/**
 * Read a macOS `NSWindow`'s actual top-left position in AppKit logical desktop points.
 */
export function getMacOSWindowPosition(handle: bigint | number): MacOSPoint | null {
  if (activePlatform() !== 'darwin') return null;
  const raw = toBigIntHandle(handle);
  if (raw === 0n) return null;
  const bridge = resolveMacOSBridgeSync();
  if (!bridge || typeof bridge.getWindowPosition !== 'function') return null;
  try {
    return normalizePoint(bridge.getWindowPosition(raw));
  } catch {
    return null;
  }
}

/**
 * Read the live global mouse cursor position in AppKit logical desktop points
 * (top-left origin of primary display) via `CGEventGetLocation`. Accurate across
 * mixed-DPI displays (unlike Tao's `getCursorPosition()` which scales by primary DPI).
 */
export function getMacOSCursorPosition(): MacOSPoint | null {
  if (activePlatform() !== 'darwin') return null;
  const bridge = resolveMacOSBridgeSync();
  if (!bridge || typeof bridge.getCursorPosition !== 'function') return null;
  try {
    return normalizePoint(bridge.getCursorPosition());
  } catch {
    return null;
  }
}

/**
 * Query per-screen frames and usable work-area insets (menu bar & Dock) from
 * `NSScreen.screens` on macOS. Returns `null` on non-macOS platforms or when
 * the native bridge is unavailable.
 */
export function getMacOSScreenInsets(): MacOSScreenGeometry[] | null {
  if (activePlatform() !== 'darwin') return null;
  const bridge = resolveMacOSBridgeSync();
  if (!bridge || typeof bridge.getScreenInsets !== 'function') return null;
  try {
    return bridge.getScreenInsets();
  } catch {
    return null;
  }
}

/** Whether native macOS window enhancements are currently available. */
export function isMacOSNativeEnhancementAvailable(): boolean {
  if (activePlatform() !== 'darwin') return false;
  return resolveMacOSBridgeSync() !== null;
}

/** Whether direct AppKit logical positioning & cursor APIs are available on macOS. */
export function isMacOSLogicalCoordinateAvailable(): boolean {
  if (activePlatform() !== 'darwin') return false;
  const bridge = resolveMacOSBridgeSync();
  return Boolean(
    bridge &&
      typeof bridge.setWindowPosition === 'function' &&
      typeof bridge.getWindowPosition === 'function' &&
      typeof bridge.getCursorPosition === 'function' &&
      typeof bridge.getScreenInsets === 'function',
  );
}

/** @internal Reset cached bridge state (for unit tests). */
export function _resetMacOSWindowBridgeForTest(opts?: { platform?: string; bridge?: MacOSWindowBridge | null }): void {
  cachedBridge = null;
  bridgeAttempted = false;
  overridePlatform = opts?.platform;
  overrideBridge = opts && 'bridge' in opts ? opts.bridge : undefined;
  cachedBunNativeDylib = null;
  bunDylibAttempted = false;
}
