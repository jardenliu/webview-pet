/**
 * Pure geometry, multi-monitor region math, placement anchoring, and menu
 * positioning helpers. Zero DOM dependencies — runs identically on host and in tests.
 */
import { CANVAS_H, CANVAS_W } from './constants.js';
import type {
  Corner,
  DisplayGeometry,
  HitBox,
  LocalBounds,
  MonitorLike,
  PetPositionSpec,
  Rect,
} from '../types.js';
import { DEFAULT_HIT_BOX } from './constants.js';

// ── Basic rect operations ────────────────────────────────────────────────────

export function rectRight(r: Rect): number {
  return r.x + r.width;
}

export function rectBottom(r: Rect): number {
  return r.y + r.height;
}

export function rectsOverlap(
  a: { left: number; top: number; right: number; bottom: number },
  b: { left: number; top: number; right: number; bottom: number },
): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

export function indexAtPoint(rects: readonly Rect[], x: number, y: number): number {
  for (let i = 0; i < rects.length; i++) {
    const r = rects[i]!;
    if (x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height) return i;
  }
  return -1;
}

export function nearestIndex(rects: readonly Rect[], x: number, y: number): number {
  let best = -1;
  let bestDist = Infinity;
  for (let i = 0; i < rects.length; i++) {
    const r = rects[i]!;
    const dx = Math.max(r.x - x, 0, x - (r.x + r.width));
    const dy = Math.max(r.y - y, 0, y - (r.y + r.height));
    const d = Math.hypot(dx, dy);
    if (d < bestDist) {
      bestDist = d;
      best = i;
    }
  }
  return best;
}

export function rectAtPoint(rects: readonly Rect[], x: number, y: number): Rect | null {
  const idx = indexAtPoint(rects, x, y);
  return idx >= 0 ? rects[idx]! : null;
}

export function resolveRect(rects: readonly Rect[], x: number, y: number): Rect | null {
  if (rects.length === 0) return null;
  const hit = rectAtPoint(rects, x, y);
  if (hit) return hit;
  const idx = nearestIndex(rects, x, y);
  return idx >= 0 ? rects[idx]! : null;
}

export function boundingRect(rects: readonly Rect[]): Rect {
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
  return { x: minX, y: minY, width: Math.max(1, maxX - minX), height: Math.max(1, maxY - minY) };
}

export function buildDisplayGeometry(monitors: readonly MonitorLike[]): DisplayGeometry {
  if (monitors.length === 0) {
    const fallback: Rect = { x: 0, y: 0, width: 1920, height: 1080 };
    return { areas: [fallback], panels: [fallback], hull: { ...fallback } };
  }
  const panels: Rect[] = monitors.map((m) => ({
    x: m.position.x,
    y: m.position.y,
    width: m.size.width,
    height: m.size.height,
  }));
  const areas: Rect[] = monitors.map((m, i) => {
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
  return { areas, panels, hull: boundingRect(areas) };
}

// ── Pet dimensions & hit-box geometry ────────────────────────────────────────

export function computePetCanvasHeight(size: number): number {
  return (size * 9) / 16;
}

/**
 * Tight body hit rectangle in screen coordinates for a pet whose 16:9 canvas
 * top-left is `(boxX, boxY)` and width is `size`.
 */
export function computePetBodyRect(
  boxX: number,
  boxY: number,
  size: number,
  hitBox: HitBox = DEFAULT_HIT_BOX,
): LocalBounds {
  const h = computePetCanvasHeight(size);
  const left = boxX + (hitBox.x0 / CANVAS_W) * size;
  const top = boxY + (hitBox.y0 / CANVAS_H) * h;
  const right = boxX + (hitBox.x1 / CANVAS_W) * size;
  const bottom = boxY + (hitBox.y1 / CANVAS_H) * h;
  return { left, top, right, bottom };
}

/** Transparent strip on left/right and top inside the 640×360 video frame. */
export function computeCanvasAllowances(size: number, hitBox: HitBox = DEFAULT_HIT_BOX): {
  sideAllow: number;
  topAllow: number;
} {
  const h = computePetCanvasHeight(size);
  return {
    sideAllow: (hitBox.x0 / CANVAS_W) * size,
    topAllow: (hitBox.y0 / CANVAS_H) * h,
  };
}

/**
 * Anchor corner + margins → pet canvas top-left `(x, y)` in screen coordinates.
 * The pet's visible body (hit-box) aligns cleanly to `area` + margins.
 */
export function anchorCornerPosition(opts: {
  corner: Corner;
  marginX: number;
  marginY: number;
  size: number;
  area: Rect;
  hitBox?: HitBox;
}): { x: number; y: number } {
  const h = computePetCanvasHeight(opts.size);
  const { topAllow } = computeCanvasAllowances(opts.size, opts.hitBox ?? DEFAULT_HIT_BOX);
  const a = opts.area;
  const left = a.x + opts.marginX;
  const top = a.y - topAllow + opts.marginY;
  const right = rectRight(a) - opts.size - opts.marginX;
  const bottom = rectBottom(a) - h - opts.marginY;

  switch (opts.corner) {
    case 'top-left':
      return { x: left, y: top };
    case 'top-right':
      return { x: right, y: top };
    case 'bottom-left':
      return { x: left, y: bottom };
    case 'bottom-right':
      return { x: right, y: bottom };
    case 'center':
      return {
        x: a.x + (a.width - opts.size) / 2,
        y: a.y + (a.height - h) / 2,
      };
  }
}

/** Resolve configured home position (pet canvas top-left in screen coords). */
export function computeHomePosition(
  spec: PetPositionSpec | undefined,
  size: number,
  geometry: DisplayGeometry,
  primaryIndex = 0,
  hitBox: HitBox = DEFAULT_HIT_BOX,
): { x: number; y: number } {
  if (spec && Number.isFinite(spec.x) && Number.isFinite(spec.y)) {
    return { x: spec.x!, y: spec.y! };
  }
  const idx = Math.max(0, Math.min(primaryIndex, geometry.areas.length - 1));
  const area = geometry.areas[idx] ?? geometry.hull;
  const corner = spec?.corner ?? 'bottom-right';
  const marginX = spec?.marginX ?? 24;
  const marginY = spec?.marginY ?? 24;
  const anchored = anchorCornerPosition({ corner, marginX, marginY, size, area, hitBox });
  // Ensure explicit corner home stays cleanly inside the display area while preserving top-edge alignment.
  const h = computePetCanvasHeight(size);
  const { sideAllow, topAllow } = computeCanvasAllowances(size, hitBox);
  const clamped = clampBoxToRegion({
    areas: [area],
    panels: [geometry.panels[idx] ?? area],
    x: anchored.x,
    y: anchored.y,
    size,
    hitBox,
    allowCross: false,
  });
  // Preserve exact top-edge hit alignment when corner is top-left / top-right and marginY >= topAllow.
  if ((corner === 'top-left' || corner === 'top-right') && anchored.y + topAllow >= area.y) {
    return {
      x: Math.max(area.x - sideAllow, Math.min(anchored.x, rectRight(area) - size + sideAllow)),
      y: Math.max(area.y - topAllow, Math.min(anchored.y, rectBottom(area) - h)),
    };
  }
  return clamped;
}

// ── Region clamping ──────────────────────────────────────────────────────────

export function clampPointInRect(r: Rect, x: number, y: number): { x: number; y: number } {
  return {
    x: Math.min(Math.max(x, r.x), Math.max(r.x, rectRight(r) - 1)),
    y: Math.min(Math.max(y, r.y), Math.max(r.y, rectBottom(r) - 1)),
  };
}

export function clampPointToRegion(rects: readonly Rect[], x: number, y: number): { x: number; y: number } {
  if (rects.length === 0) return { x, y };
  if (rectAtPoint(rects, x, y)) return { x, y };
  const idx = nearestIndex(rects, x, y);
  return idx < 0 ? { x, y } : clampPointInRect(rects[idx]!, x, y);
}

/** Allowed top-left bounds for a pet canvas inside a single monitor work area. */
export interface BoxRegionBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export function boxBoundsInArea(area: Rect, size: number, hitBox: HitBox = DEFAULT_HIT_BOX): BoxRegionBounds {
  const h = computePetCanvasHeight(size);
  const { sideAllow, topAllow } = computeCanvasAllowances(size, hitBox);
  return {
    minX: area.x - sideAllow,
    minY: area.y - topAllow,
    maxX: rectRight(area) - size + sideAllow,
    maxY: rectBottom(area) - h,
  };
}

/**
 * Clamp a pet canvas top-left `(x, y)` inside the union of `areas`, allowing
 * seamless crossing across neighboring monitor panels when `allowCross` is true.
 */
export function clampBoxToRegion(opts: {
  areas: readonly Rect[];
  panels?: readonly Rect[];
  x: number;
  y: number;
  size: number;
  hitBox?: HitBox;
  allowCross?: boolean;
  pointer?: { x: number; y: number };
}): { x: number; y: number } {
  const { areas, size } = opts;
  if (areas.length === 0) return { x: opts.x, y: opts.y };
  const panels = opts.panels && opts.panels.length === areas.length ? opts.panels : areas;
  const hitBox = opts.hitBox ?? DEFAULT_HIT_BOX;
  const allowCross = opts.allowCross ?? false;
  const h = computePetCanvasHeight(size);

  let x = opts.x;
  let y = opts.y;
  const cx = x + size / 2;
  const cy = y + h / 2;

  let areaIdx: number;
  if (opts.pointer && rectAtPoint(panels, opts.pointer.x, opts.pointer.y) !== null) {
    const aIdx = indexAtPoint(areas, opts.pointer.x, opts.pointer.y);
    const pIdx = indexAtPoint(panels, opts.pointer.x, opts.pointer.y);
    if (aIdx >= 0) {
      areaIdx = aIdx;
    } else if (pIdx >= 0) {
      areaIdx = pIdx;
    } else {
      const r = resolveRect(areas, opts.pointer.x, opts.pointer.y) ?? areas[0]!;
      areaIdx = Math.max(0, areas.indexOf(r));
    }
  } else {
    const r = resolveRect(areas, cx, cy) ?? areas[0]!;
    areaIdx = Math.max(0, areas.indexOf(r));
  }

  const area = areas[areaIdx]!;
  const panel = panels[areaIdx] ?? area;
  const b = boxBoundsInArea(area, size, hitBox);

  // Guard against oversized pets larger than a display so min/max never invert.
  const minX = b.minX;
  const maxX = Math.max(b.minX, b.maxX);
  const minY = b.minY;
  const maxY = Math.max(b.minY, b.maxY);

  if (x < minX) {
    const hasLeft = indexAtPoint(panels, panel.x - 1, cy) >= 0;
    if (!allowCross || !hasLeft) x = minX;
  } else if (x > maxX) {
    const hasRight = indexAtPoint(panels, rectRight(panel), cy) >= 0;
    if (!allowCross || !hasRight) x = maxX;
  }

  const nextCx = x + size / 2;
  if (y < minY) {
    const hasUpper = indexAtPoint(panels, nextCx, panel.y - 1) >= 0;
    const areaAtCenter = indexAtPoint(areas, nextCx, cy);
    const enteringUpper =
      allowCross &&
      hasUpper &&
      ((opts.pointer && opts.pointer.y < panel.y) || (areaAtCenter >= 0 && areaAtCenter < areaIdx));
    if (!enteringUpper) y = minY;
  } else if (y > maxY) {
    const hasLower = indexAtPoint(panels, nextCx, rectBottom(panel)) >= 0;
    const areaAtCenter = indexAtPoint(areas, nextCx, cy);
    const enteringLower =
      allowCross &&
      hasLower &&
      ((opts.pointer && opts.pointer.y >= rectBottom(panel)) || (areaAtCenter >= 0 && areaAtCenter > areaIdx));
    if (!enteringLower) y = maxY;
  }

  return { x, y };
}

// ── Context menu & cascading submenu positioning ─────────────────────────────

export interface MenuPlacementInput {
  x: number;
  y: number;
  menuW: number;
  menuH: number;
  bounds: LocalBounds;
  pad?: number;
  flipX?: boolean;
  flipY?: boolean;
}

export interface MenuPlacementResult {
  x: number;
  y: number;
  maxHeight: number;
  flippedX: boolean;
  flippedY: boolean;
}

export function resolveMenuPosition(o: MenuPlacementInput): MenuPlacementResult {
  const flipX = o.flipX ?? true;
  const flipY = o.flipY ?? true;
  const rawW = Math.max(0, o.menuW);
  const rawH = Math.max(0, o.menuH);
  const bw = Math.max(0, o.bounds.right - o.bounds.left);
  const bh = Math.max(0, o.bounds.bottom - o.bounds.top);
  const requestedPad = o.pad ?? 6;
  const padX = Math.min(requestedPad, Math.max(2, (bw - rawW) / 2));
  const padY = Math.min(requestedPad, Math.max(2, (bh - rawH) / 2));

  const availH = Math.max(80, bh - padY * 2);
  const effH = Math.min(rawH, availH);
  const effW = Math.min(rawW, Math.max(0, bw - padX * 2));

  const minX = o.bounds.left + padX;
  const maxX = Math.max(minX, o.bounds.right - effW - padX);
  const minY = o.bounds.top + padY;
  const maxY = Math.max(minY, o.bounds.bottom - effH - padY);

  let x = o.x;
  let flippedX = false;
  if (flipX && x + effW + padX > o.bounds.right) {
    const flipped = x - effW;
    if (flipped >= minX) {
      x = flipped;
      flippedX = true;
    }
  }
  x = Math.max(minX, Math.min(x, maxX));

  let y = o.y;
  let flippedY = false;
  if (flipY && y + effH + padY > o.bounds.bottom) {
    const flipped = y - effH;
    if (flipped >= minY) {
      y = flipped;
      flippedY = true;
    }
  }
  y = Math.max(minY, Math.min(y, maxY));

  return {
    x: Math.round(x),
    y: Math.round(y),
    maxHeight: Math.floor(availH),
    flippedX,
    flippedY,
  };
}

export interface SubmenuPlacementInput {
  parentRect: LocalBounds;
  itemRect: LocalBounds;
  subW: number;
  subH: number;
  bounds: LocalBounds;
  pad?: number;
  bridge?: number;
  avoidRects?: readonly LocalBounds[];
}

export interface SubmenuPlacementResult {
  x: number;
  y: number;
  maxHeight: number;
  side: 'right' | 'left' | 'top' | 'bottom' | 'overlay';
  adjustedParentX?: number;
}

function overlapAreaBetween(a: LocalBounds, b: LocalBounds): { area: number; overlaps: boolean } {
  const ox = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
  const oy = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
  return { area: ox * oy, overlaps: ox > 4 && oy > 4 };
}

/**
 * Position a cascading submenu beside its parent menu inside `bounds`, avoiding
 * overlapping other open ancestor menus and flipping cleanly in screen corners.
 */
export function resolveSubmenuPosition(o: SubmenuPlacementInput): SubmenuPlacementResult {
  const pad = o.pad ?? 6;
  const bridge = o.bridge ?? 2;
  const subW = Math.max(0, o.subW);
  const subH = Math.max(0, o.subH);
  const bw = Math.max(0, o.bounds.right - o.bounds.left);
  const bh = Math.max(0, o.bounds.bottom - o.bounds.top);
  const padX = Math.min(pad, Math.max(2, (bw - subW) / 2));
  const padY = Math.min(pad, Math.max(2, (bh - subH) / 2));
  const avoid = o.avoidRects ?? [];

  const maxHeight = Math.max(80, Math.floor(bh - padY * 2));
  const effH = Math.min(subH, maxHeight);

  const minX = o.bounds.left + padX;
  const maxX = Math.max(minX, o.bounds.right - subW - padX);
  const minY = o.bounds.top + padY;
  const maxY = Math.max(minY, o.bounds.bottom - effH - padY);

  const clampY = (rawY: number): number => Math.round(Math.max(minY, Math.min(rawY, maxY)));
  const hasAvoidCollision = (rect: LocalBounds): boolean => avoid.some((r) => overlapAreaBetween(rect, r).overlaps);
  const avoidOverlapScore = (rect: LocalBounds): number =>
    avoid.reduce((sum, r) => sum + overlapAreaBetween(rect, r).area, 0);

  let sideY = o.itemRect.top - 6;
  if (sideY + effH + padY > o.bounds.bottom) {
    sideY = o.itemRect.bottom - effH + 6;
  }
  sideY = clampY(sideY);
  const subBottomAtSideY = sideY + effH;

  const parentW = Math.max(0, o.parentRect.right - o.parentRect.left);

  // 1. Right of parent menu
  const rightX = o.parentRect.right - bridge;
  if (rightX + subW + padX <= o.bounds.right) {
    const rect: LocalBounds = { left: rightX, top: sideY, right: rightX + subW, bottom: subBottomAtSideY };
    if (!hasAvoidCollision(rect)) {
      return { x: Math.round(rightX), y: sideY, maxHeight, side: 'right' };
    }
  }

  // 2. Left of parent menu
  const leftX = o.parentRect.left - subW + bridge;
  if (leftX >= minX) {
    const rect: LocalBounds = { left: leftX, top: sideY, right: leftX + subW, bottom: subBottomAtSideY };
    if (!hasAvoidCollision(rect)) {
      return { x: Math.round(leftX), y: sideY, maxHeight, side: 'left' };
    }
  }

  // 3. Shift parent menu flush to an edge so parent + submenu fit side-by-side
  const pairSpan = parentW + subW - bridge;
  const pairPad = Math.min(pad, Math.max(2, (bw - pairSpan) / 2));
  if (pairSpan + pairPad * 2 <= bw + 0.5) {
    const shiftedRightParentX = o.bounds.right - parentW - pairPad;
    const leftOfShifted = shiftedRightParentX - subW + bridge;
    const rectA: LocalBounds = { left: leftOfShifted, top: sideY, right: leftOfShifted + subW, bottom: subBottomAtSideY };
    const validLeft =
      leftOfShifted >= o.bounds.left + pairPad - 0.5 &&
      shiftedRightParentX + parentW <= o.bounds.right - pairPad + 0.5 &&
      !hasAvoidCollision(rectA);

    const shiftedLeftParentX = o.bounds.left + pairPad;
    const rightOfShifted = shiftedLeftParentX + parentW - bridge;
    const rectB: LocalBounds = { left: rightOfShifted, top: sideY, right: rightOfShifted + subW, bottom: subBottomAtSideY };
    const validRight =
      rightOfShifted + subW <= o.bounds.right - pairPad + 0.5 && !hasAvoidCollision(rectB);

    if (validLeft && validRight) {
      const shiftLeftCost = Math.abs(shiftedRightParentX - o.parentRect.left);
      const shiftRightCost = Math.abs(shiftedLeftParentX - o.parentRect.left);
      return shiftLeftCost <= shiftRightCost
        ? { x: Math.round(leftOfShifted), y: sideY, maxHeight, side: 'left', adjustedParentX: Math.round(shiftedRightParentX) }
        : { x: Math.round(rightOfShifted), y: sideY, maxHeight, side: 'right', adjustedParentX: Math.round(shiftedLeftParentX) };
    }
    if (validLeft) {
      return { x: Math.round(leftOfShifted), y: sideY, maxHeight, side: 'left', adjustedParentX: Math.round(shiftedRightParentX) };
    }
    if (validRight) {
      return { x: Math.round(rightOfShifted), y: sideY, maxHeight, side: 'right', adjustedParentX: Math.round(shiftedLeftParentX) };
    }
  }

  // 4. Above parent menu
  const topY = o.parentRect.top - effH - padY;
  if (topY >= minY) {
    const alignedX = Math.max(minX, Math.min(o.itemRect.left, maxX));
    const rect: LocalBounds = { left: alignedX, top: topY, right: alignedX + subW, bottom: topY + effH };
    if (!hasAvoidCollision(rect)) {
      return { x: Math.round(alignedX), y: Math.round(topY), maxHeight, side: 'top' };
    }
  }

  // 5. Below parent menu
  const bottomY = o.parentRect.bottom + padY;
  if (bottomY + effH + padY <= o.bounds.bottom) {
    const alignedX = Math.max(minX, Math.min(o.itemRect.left, maxX));
    const rect: LocalBounds = { left: alignedX, top: bottomY, right: alignedX + subW, bottom: bottomY + effH };
    if (!hasAvoidCollision(rect)) {
      return { x: Math.round(alignedX), y: Math.round(bottomY), maxHeight, side: 'bottom' };
    }
  }

  // 6. Relaxed fallback avoiding active parent and minimizing ancestor overlap
  const candRightX = Math.max(minX, Math.min(rightX, maxX));
  const candLeftX = Math.max(minX, Math.min(leftX, maxX));
  const rectRight: LocalBounds = { left: candRightX, top: sideY, right: candRightX + subW, bottom: subBottomAtSideY };
  const rectLeft: LocalBounds = { left: candLeftX, top: sideY, right: candLeftX + subW, bottom: subBottomAtSideY };

  const rightHitsParent = overlapAreaBetween(rectRight, o.parentRect).overlaps ? 1 : 0;
  const leftHitsParent = overlapAreaBetween(rectLeft, o.parentRect).overlaps ? 1 : 0;
  if (rightHitsParent !== leftHitsParent) {
    return rightHitsParent === 0
      ? { x: Math.round(candRightX), y: sideY, maxHeight, side: 'overlay' }
      : { x: Math.round(candLeftX), y: sideY, maxHeight, side: 'overlay' };
  }

  const chosenX = avoidOverlapScore(rectLeft) <= avoidOverlapScore(rectRight) ? candLeftX : candRightX;
  return { x: Math.round(chosenX), y: sideY, maxHeight, side: 'overlay' };
}
