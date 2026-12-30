/**
 * Display geometry and window-metrics computation (physical pixels).
 */
import {
  CANVAS_FOOT_Y,
  CANVAS_H,
  DEFAULT_HIT_BOX,
  PET_SIZE_REF,
  WINDOW_MARGIN_RATIO,
} from '../shared/constants.js';
import { anchorPixel } from '../shared/motion.js';
import type {
  Corner,
  DisplayGeometry,
  HitBox,
  PetPositionSpec,
  RendererConfig,
  Rect,
  ScreenWorkArea,
} from '../shared/types.js';
import { getMacOSScreenInsets, isMacOSLogicalCoordinateAvailable } from './macos-window.js';

export interface MonitorInsets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface MonitorLike {
  name?: string;
  scaleFactor: number;
  size: { width: number; height: number };
  position: { x: number; y: number };
  /** Optional usable work-area insets in physical pixels (menu bar / taskbar / Dock). */
  insets?: MonitorInsets;
}

/** Convert monitor descriptors into physical-pixel rectangles. */
export const monitorRects = (monitors: MonitorLike[]): Rect[] =>
  monitors.map((m) => ({
    x: m.position.x,
    y: m.position.y,
    width: m.size.width,
    height: m.size.height,
  }));

export const boundingRect = (rects: Rect[]): Rect => {
  if (rects.length === 0) return { x: 0, y: 0, width: 1920, height: 1080 };
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const r of rects) {
    minX = Math.min(minX, r.x);
    minY = Math.min(minY, r.y);
    maxX = Math.max(maxX, r.x + r.width);
    maxY = Math.max(maxY, r.y + r.height);
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
};

export interface ResolvedMonitors {
  monitors: MonitorLike[];
  /** True when coordinates are in unified AppKit logical desktop points (macOS). */
  logicalSpace: boolean;
  /** Primary display scale factor divisor used to convert configured physical size into logical points. */
  displayScale: number;
}

/**
 * Resolve monitor descriptors for the active platform.
 *
 * On macOS with native AppKit logical positioning available, converts displays
 * into unified AppKit logical desktop points (`logicalSpace: true`) so mixed-DPI
 * multi-monitor setups (e.g. 2x Retina + 1x QHD) never have overlapping monitor
 * bounds, seam position jumps, or primary-scaled cursor hit-testing bugs.
 *
 * Otherwise attaches per-screen macOS work-area insets (menu bar & Dock) onto
 * physical monitor descriptors when available.
 */
export const resolveMonitorsForPlatform = (
  monitors: MonitorLike[],
  platform: string,
  primaryIndex = 0,
): ResolvedMonitors => {
  if (platform !== 'darwin') {
    return { monitors, logicalSpace: false, displayScale: 1 };
  }
  const screens = getMacOSScreenInsets();
  if (!screens || screens.length === 0) {
    return { monitors, logicalSpace: false, displayScale: 1 };
  }

  const canUseLogical =
    isMacOSLogicalCoordinateAvailable() &&
    screens.every(
      (s) =>
        s.logical &&
        Number.isFinite(s.logical.x) &&
        Number.isFinite(s.logical.y) &&
        Number.isFinite(s.logical.width) &&
        Number.isFinite(s.logical.height),
    );

  if (canUseLogical) {
    // If caller already passed logical monitors (matching NSScreen logical bounds + insets),
    // keep them directly; otherwise map each NSScreen into unified AppKit logical space.
    const used = new Set<number>();
    const allAlreadyLogical =
      monitors.length === screens.length &&
      monitors.every((m) =>
        screens.some(
          (s) =>
            s.logical &&
            Math.abs(m.position.x - s.logical.x) <= 2 &&
            Math.abs(m.position.y - s.logical.y) <= 2 &&
            Math.abs(m.size.width - s.logical.width) <= 2 &&
            Math.abs(m.size.height - s.logical.height) <= 2 &&
            m.insets !== undefined,
        ),
      );

    const logicalMonitors: MonitorLike[] = allAlreadyLogical
      ? monitors
      : screens.map((s) => {
          let name: string | undefined;
          // Try to preserve original monitor name by matching physical or logical bounds.
          let bestIdx = monitors.findIndex(
            (m, i) =>
              !used.has(i) &&
              ((Math.abs(m.position.x - s.x) <= 2 &&
                Math.abs(m.position.y - s.y) <= 2 &&
                Math.abs(m.size.width - s.width) <= 2 &&
                Math.abs(m.size.height - s.height) <= 2) ||
                (s.logical &&
                  Math.abs(m.position.x - s.logical.x) <= 2 &&
                  Math.abs(m.position.y - s.logical.y) <= 2 &&
                  Math.abs(m.size.width - s.logical.width) <= 2 &&
                  Math.abs(m.size.height - s.logical.height) <= 2)),
          );
          if (bestIdx < 0 && monitors.length === screens.length && !used.has(screens.indexOf(s))) {
            bestIdx = screens.indexOf(s);
          }
          if (bestIdx >= 0) {
            used.add(bestIdx);
            name = monitors[bestIdx]?.name;
          }
          return {
            name,
            scaleFactor: s.scaleFactor,
            position: { x: Math.round(s.logical.x), y: Math.round(s.logical.y) },
            size: { width: Math.round(s.logical.width), height: Math.round(s.logical.height) },
            insets: s.insets,
          };
        });

    const pIdx = Math.max(0, Math.min(primaryIndex, logicalMonitors.length - 1));
    const primaryScale = logicalMonitors[pIdx]?.scaleFactor || 1;
    return {
      monitors: logicalMonitors,
      logicalSpace: true,
      displayScale: Math.max(1, primaryScale),
    };
  }

  // Fallback (e.g. unit test mock without logical positioning): attach insets onto physical monitors.
  if (monitors.length === 0 || monitors.every((m) => m.insets !== undefined)) {
    return { monitors, logicalSpace: false, displayScale: 1 };
  }
  const used = new Set<number>();
  const withInsets = monitors.map((m) => {
    if (m.insets !== undefined) {
      const idx = screens.findIndex(
        (s, i) => !used.has(i) && Math.abs(s.x - m.position.x) <= 2 && Math.abs(s.y - m.position.y) <= 2,
      );
      if (idx >= 0) used.add(idx);
      return m;
    }
    let matchIdx = screens.findIndex(
      (s, i) =>
        !used.has(i) &&
        Math.abs(s.x - m.position.x) <= 2 &&
        Math.abs(s.y - m.position.y) <= 2 &&
        Math.abs(s.width - m.size.width) <= 2 &&
        Math.abs(s.height - m.size.height) <= 2,
    );
    if (matchIdx < 0) {
      let bestDist = Infinity;
      for (let i = 0; i < screens.length; i++) {
        if (used.has(i)) continue;
        const s = screens[i]!;
        const dist =
          Math.hypot(s.x - m.position.x, s.y - m.position.y) +
          Math.hypot(s.width - m.size.width, s.height - m.size.height);
        if (dist < bestDist) {
          bestDist = dist;
          matchIdx = i;
        }
      }
    }
    if (matchIdx < 0) return m;
    used.add(matchIdx);
    return { ...m, insets: screens[matchIdx]!.insets };
  });
  return { monitors: withInsets, logicalSpace: false, displayScale: 1 };
};

/**
 * Attach per-screen macOS work-area insets (menu bar & Dock) onto monitor
 * descriptors when running on darwin and `insets` are not already set.
 */
export const withMacOSScreenInsets = (monitors: MonitorLike[], platform: string): MonitorLike[] =>
  resolveMonitorsForPlatform(monitors, platform).monitors;

/** Build the display geometry block shared with the renderer. */
export const buildGeometry = (monitors: MonitorLike[]): DisplayGeometry => {
  const panels = monitorRects(monitors);
  const areas = monitors.map((m, i) => {
    const p = panels[i]!;
    const ins = m.insets;
    if (!ins) return { ...p };
    const left = Math.max(0, Math.min(p.width, ins.left));
    const top = Math.max(0, Math.min(p.height, ins.top));
    const right = Math.max(0, Math.min(p.width - left, ins.right));
    const bottom = Math.max(0, Math.min(p.height - top, ins.bottom));
    return {
      x: p.x + left,
      y: p.y + top,
      width: Math.max(1, p.width - left - right),
      height: Math.max(1, p.height - top - bottom),
    };
  });
  return {
    areas,
    panels,
    hull: boundingRect(areas),
  };
};

/** Window metrics for one pet, in physical pixels. */
export interface WindowMetrics {
  width: number;
  height: number;
  marginL: number;
  marginT: number;
  marginR: number;
  marginB: number;
  bottomPad: number;
  canvasW: number;
  canvasH: number;
  hitRect: { x: number; y: number; w: number; h: number };
  sideAllow: number;
  /** Transparent strip above the pet hit-box inside the video box (physical px). */
  topAllow: number;
}

export const computeWindowMetrics = (o: {
  size: number;
  fontSize: number;
  hitBox?: HitBox;
  bubbleReserve?: number;
  /** Override top window margin (physical px). Defaults to `Math.max(m, bubbleReserve)`. */
  topMargin?: number;
}): WindowMetrics => {
  const size = o.size;
  const canvasH = (size * 9) / 16;
  const bottomPad = (canvasH * (CANVAS_H - CANVAS_FOOT_Y)) / CANVAS_H;
  const m = size * WINDOW_MARGIN_RATIO;
  const bubbleReserve = o.bubbleReserve ?? o.fontSize * 7 + 24;
  const marginT = o.topMargin !== undefined ? Math.max(0, Math.round(o.topMargin)) : Math.max(m, bubbleReserve);
  const hb = o.hitBox ?? DEFAULT_HIT_BOX;
  const topAllow = bottomPad + (hb.y0 / CANVAS_H) * canvasH;
  return {
    width: size + m + m,
    height: canvasH + bottomPad + marginT + m,
    marginL: m,
    marginT,
    marginR: m,
    marginB: m,
    bottomPad,
    canvasW: size,
    canvasH,
    // Window-relative physical px (margins included) — this is what the
    // click-through poll compares raw cursor positions against.
    hitRect: {
      x: m + (hb.x0 / 640) * size,
      y: marginT + bottomPad + (hb.y0 / CANVAS_H) * canvasH,
      w: ((hb.x1 - hb.x0) / 640) * size,
      h: ((hb.y1 - hb.y0) / CANVAS_H) * canvasH,
    },
    sideAllow: (hb.x0 / 640) * size,
    topAllow,
  };
};

/** Resolve the home position (pet box top-left, physical px) from the spec. */
export const computeHome = (
  spec: PetPositionSpec | undefined,
  size: number,
  geometry: DisplayGeometry,
  primaryIndex = 0,
  options?: { topAllow?: number; allowNegativeWinY?: boolean; marginT?: number },
): { x: number; y: number } => {
  if (spec && Number.isFinite(spec.x) && Number.isFinite(spec.y)) {
    return { x: spec.x!, y: spec.y! };
  }
  const idx = Math.min(primaryIndex, geometry.areas.length - 1);
  const area = geometry.areas[idx] ?? geometry.hull;
  const panel = geometry.panels[idx] ?? area;
  const corner: Corner = spec?.corner ?? 'bottom-right';
  return anchorPixel({
    corner,
    marginX: spec?.marginX ?? 24,
    marginY: spec?.marginY ?? 24,
    size,
    W: geometry.hull.width,
    H: geometry.hull.height,
    area,
    topAllow: options?.topAllow ?? 0,
    allowNegativeWinY: options?.allowNegativeWinY,
    marginT: options?.marginT,
    panel,
  });
};

/** Assemble the renderer boot config for one pet. */
export const buildRendererConfig = (o: {
  petId: string;
  petName: string;
  size: number;
  assetsDir: string;
  metrics: WindowMetrics;
  geometry: DisplayGeometry;
  home: { x: number; y: number };
  throwAcrossScreens?: boolean;
  throwSensitivity?: number;
  logicalSpace?: boolean;
  motionScale?: number;
  allowNegativeWinY?: boolean;
  font: { family: string; size: number; file: string | null };
  physics: RendererConfig['physics'];
  animations: RendererConfig['animations'];
  animationWeights: RendererConfig['animationWeights'];
  hitBox?: HitBox;
  fixed: boolean;
  clickSound: string | null;
  bubble: { durationMs: number; maxWidthRatio: number };
  sleepTexts: RendererConfig['sleepTexts'];
  hoverReleaseMs: number;
  clickThrough?: RendererConfig['clickThrough'];
  platform?: string;
  preferredFormat?: RendererConfig['preferredFormat'];
  defaultExt?: RendererConfig['defaultExt'];
  assetMap?: RendererConfig['assetMap'];
}): RendererConfig => ({
  petId: o.petId,
  petName: o.petName,
  size: o.size,
  physics: o.physics,
  assetBase: 'anim/',
  platform: o.platform,
  preferredFormat: o.preferredFormat,
  defaultExt: o.defaultExt,
  assetMap: o.assetMap,
  animations: o.animations,
  animationWeights: o.animationWeights,
  hitBox: o.hitBox ?? DEFAULT_HIT_BOX,
  font: o.font,
  fixed: o.fixed,
  clickSound: o.clickSound,
  bubble: o.bubble,
  sleepTexts: o.sleepTexts,
  window: {
    width: o.metrics.width,
    height: o.metrics.height,
    marginL: o.metrics.marginL,
    marginT: o.metrics.marginT,
    marginR: o.metrics.marginR,
    marginB: o.metrics.marginB,
    bottomPad: o.metrics.bottomPad,
    topAllow: o.metrics.topAllow,
    allowNegativeWinY: o.allowNegativeWinY ?? true,
  },
  home: o.home,
  geometry: o.geometry,
  throwAcrossScreens: o.throwAcrossScreens,
  throwSensitivity: o.throwSensitivity,
  logicalSpace: o.logicalSpace,
  motionScale: o.motionScale,
  hoverReleaseMs: o.hoverReleaseMs,
  clickThrough: o.clickThrough,
});

/** Scale a reference-scaled tuning value (like move distances) to pet size. */
export const scaleByPetSize = (value: number, size: number): number => (value * size) / PET_SIZE_REF;

/**
 * Compute updated monitor descriptors after applying a renderer-reported `ScreenWorkArea`
 * to the monitor containing `(workArea.winX, workArea.winY)` (falling back to `primaryIndex`).
 * Returns `null` if the work area is invalid, does not overlap the matched monitor,
 * or leaves insets unchanged.
 */
export const applyScreenWorkAreaToMonitors = (
  monitors: MonitorLike[],
  workArea: ScreenWorkArea,
  primaryIndex = 0,
): MonitorLike[] | null => {
  const x = Number(workArea.x);
  const y = Number(workArea.y);
  const width = Number(workArea.width);
  const height = Number(workArea.height);
  const winX = Number(workArea.winX);
  const winY = Number(workArea.winY);
  if (![x, y, width, height, winX, winY].every(Number.isFinite) || width <= 0 || height <= 0) {
    return null;
  }

  const next = monitors.map((m) => ({
    ...m,
    position: { ...m.position },
    size: { ...m.size },
    insets: m.insets ? { ...m.insets } : undefined,
  }));
  let idx = next.findIndex(
    (m) =>
      winX >= m.position.x - 2 &&
      winX < m.position.x + m.size.width + 2 &&
      winY >= m.position.y - 2 &&
      winY < m.position.y + m.size.height + 2,
  );
  if (idx < 0) idx = primaryIndex;
  const target = next[idx];
  if (!target) return null;

  // Verify the reported work area overlaps this monitor before computing insets.
  const overlapsX = x + width > target.position.x && x < target.position.x + target.size.width;
  const overlapsY = y + height > target.position.y && y < target.position.y + target.size.height;
  if (!overlapsX || !overlapsY) return null;

  const left = Math.max(0, Math.round(x - target.position.x));
  const top = Math.max(0, Math.round(y - target.position.y));
  const right = Math.max(0, Math.round(target.position.x + target.size.width - (x + width)));
  const bottom = Math.max(0, Math.round(target.position.y + target.size.height - (y + height)));

  const prev = target.insets;
  if (prev && prev.left === left && prev.top === top && prev.right === right && prev.bottom === bottom) {
    return null;
  }
  if (left === 0 && top === 0 && right === 0 && bottom === 0 && !prev) return null;

  target.insets = { left, top, right, bottom };
  return next;
};
