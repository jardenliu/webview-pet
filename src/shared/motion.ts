/**
 * Movement geometry and corner placement: pure math shared by the host and the
 * renderer so both plan identical routes.
 */
import { randomBetween } from './pickers.js';
import { minWindowTopY, rectAtPoint, rectBottom, rectRight } from './physics.js';
import type { Corner, Rect } from './types.js';

/** Planned move endpoints in normalized coordinates. */
export interface MovePlan {
  /** Start center, x ratio over the hull width. */
  startRatio: number;
  /** Start center, y ratio over the hull height. */
  startYRatio: number;
  /** Target center, x ratio over the hull width. */
  targetRatio: number;
  /** |target − start| as a ratio. */
  totalRatio: number;
}

/**
 * Plan one horizontal wander move. Returns null when the target is outside the
 * allowed region (including the safety margin).
 *
 * `sideAllow` is the transparent strip on each side of the video box: edges are
 * respected by the pet *body*, not the whole box. `areas` switches the check to
 * a multi-monitor union (holes are unreachable).
 */
export const planMove = (o: {
  cx: number;
  cy: number;
  W: number;
  H: number;
  dir: 1 | -1;
  minDist: number;
  maxDist: number;
  margin: number;
  halfW: number;
  sideAllow?: number;
  areas?: Rect[];
}): MovePlan | null => {
  const side = o.sideAllow ?? 0;
  const distance = randomBetween(o.minDist, o.maxDist);
  const target = o.cx + o.dir * distance;
  if (o.areas && o.areas.length > 0) {
    // Both body edges must land on some screen (straddling a seam is allowed).
    const bodyHalf = o.halfW - side;
    if (!rectAtPoint(o.areas, target - bodyHalf - o.margin, o.cy)) return null;
    if (!rectAtPoint(o.areas, target + bodyHalf + o.margin, o.cy)) return null;
  } else {
    const leftBound = o.margin + o.halfW - side;
    const rightBound = o.W - o.margin - o.halfW + side;
    if (target < leftBound || target > rightBound) return null;
  }
  return {
    startRatio: o.cx / o.W,
    startYRatio: o.cy / o.H,
    targetRatio: target / o.W,
    totalRatio: Math.abs(target - o.cx) / o.W,
  };
};

/** Axis-aligned bounds in local CSS pixels. */
export interface LocalBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface VisibleWindowBoundsInput {
  /** Pet window top-left X in screen coordinates (physical px or AppKit logical points). */
  winOriginX: number;
  /** Pet window top-left Y in screen coordinates (physical px or AppKit logical points). */
  winOriginY: number;
  /** Scale converting screen coordinates to window CSS pixels (`coordScale()`). */
  coordScale: number;
  /** Window viewport width in CSS pixels (`window.innerWidth`). */
  viewW: number;
  /** Window viewport height in CSS pixels (`window.innerHeight`). */
  viewH: number;
  /** Visible screen work area in screen coordinates, or null if unknown. */
  screenArea?: Rect | null;
}

/**
 * Compute the visible portion of a transparent pet window in local CSS pixels.
 * Intersects the OS screen work area (excluding taskbars/menu bar/Dock) with
 * `[0, viewW] × [0, viewH]` so menus never open into the off-screen transparent
 * margins of a window parked in a screen corner.
 */
export const computeVisibleWindowBounds = (o: VisibleWindowBoundsInput): LocalBounds => {
  const vw = Math.max(0, o.viewW);
  const vh = Math.max(0, o.viewH);
  if (!o.screenArea || o.screenArea.width <= 0 || o.screenArea.height <= 0) {
    return { left: 0, top: 0, right: vw, bottom: vh };
  }
  const k = o.coordScale > 0 ? o.coordScale : 1;
  let left = (o.screenArea.x - o.winOriginX) / k;
  let top = (o.screenArea.y - o.winOriginY) / k;
  let right = (o.screenArea.x + o.screenArea.width - o.winOriginX) / k;
  let bottom = (o.screenArea.y + o.screenArea.height - o.winOriginY) / k;
  left = Math.max(0, left);
  top = Math.max(0, top);
  right = Math.min(vw, right);
  bottom = Math.min(vh, bottom);
  // Fallback to full viewport if the intersection is degenerate (e.g. window off-screen).
  if (right - left < 40) {
    left = 0;
    right = vw;
  }
  if (bottom - top < 40) {
    top = 0;
    bottom = vh;
  }
  return { left, top, right, bottom };
};

export interface MenuPlacementInput {
  /** Desired anchor X in local CSS pixels (e.g. click X or submenu right edge). */
  x: number;
  /** Desired anchor Y in local CSS pixels (e.g. click Y or submenu item top). */
  y: number;
  /** Measured natural width of the menu in CSS pixels. */
  menuW: number;
  /** Measured natural height of the menu in CSS pixels. */
  menuH: number;
  /** Visible area in local CSS pixels. */
  bounds: LocalBounds;
  /** Margin inset from visible edges (CSS px). Default 6. */
  pad?: number;
  /** Flip horizontally when overflowing right edge. Default true. */
  flipX?: boolean;
  /** Flip vertically when overflowing bottom edge. Default true. */
  flipY?: boolean;
}

export interface MenuPlacementResult {
  x: number;
  y: number;
  maxHeight: number;
  flippedX: boolean;
  flippedY: boolean;
}

/**
 * Position a popup menu inside `bounds`, flipping left / above when overflowing
 * the right / bottom edges and clamping strictly within visible bounds.
 */
export const resolveMenuPosition = (o: MenuPlacementInput): MenuPlacementResult => {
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
};

export interface SubmenuPlacementInput {
  /** Bounding rect of the parent menu (or parent submenu) in local CSS pixels. */
  parentRect: LocalBounds;
  /** Bounding rect of the hovered menu item inside the parent menu in local CSS pixels. */
  itemRect: LocalBounds;
  /** Measured natural width of the submenu in CSS pixels. */
  subW: number;
  /** Measured natural height of the submenu in CSS pixels. */
  subH: number;
  /** Visible area in local CSS pixels. */
  bounds: LocalBounds;
  /** Margin inset from visible edges (CSS px). Default 6. */
  pad?: number;
  /** Overlap across the parent menu border so pointer transitions smoothly (CSS px). Default 2. */
  bridge?: number;
  /** Bounding rects of other already-open ancestor menus to avoid stacking on top of. */
  avoidRects?: readonly LocalBounds[];
}

export interface SubmenuPlacementResult {
  x: number;
  y: number;
  maxHeight: number;
  side: 'right' | 'left' | 'top' | 'bottom' | 'overlay';
  /**
   * Optional shifted horizontal left edge for the parent menu when neither
   * side currently fits because the parent menu sits too close to an edge,
   * yet shifting the parent menu makes room for both side-by-side.
   */
  adjustedParentX?: number;
}

const overlapAreaBetween = (a: LocalBounds, b: LocalBounds): { area: number; overlaps: boolean } => {
  const ox = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
  const oy = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
  return { area: ox * oy, overlaps: ox > 4 && oy > 4 };
};

/**
 * Position a cascading submenu beside its parent menu inside `bounds`,
 * flipping to the left when overflowing right (or vice versa), shifting the
 * parent menu if needed for side-by-side fit, avoiding other open ancestor
 * menus, and falling back above/below when the visible area is too narrow.
 */
export const resolveSubmenuPosition = (o: SubmenuPlacementInput): SubmenuPlacementResult => {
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

  // Vertical alignment next to the hovered item: align top with item, or align bottom if overflowing bottom.
  let sideY = o.itemRect.top - 6;
  if (sideY + effH + padY > o.bounds.bottom) {
    sideY = o.itemRect.bottom - effH + 6;
  }
  sideY = clampY(sideY);
  const subBottomAtSideY = sideY + effH;

  const parentW = Math.max(0, o.parentRect.right - o.parentRect.left);

  // 1. Preferred: RIGHT of parent menu (fits in bounds & clears avoidRects)
  const rightX = o.parentRect.right - bridge;
  if (rightX + subW + padX <= o.bounds.right) {
    const rect: LocalBounds = { left: rightX, top: sideY, right: rightX + subW, bottom: subBottomAtSideY };
    if (!hasAvoidCollision(rect)) {
      return { x: Math.round(rightX), y: sideY, maxHeight, side: 'right' };
    }
  }

  // 2. Next: LEFT of parent menu (fits in bounds & clears avoidRects)
  const leftX = o.parentRect.left - subW + bridge;
  if (leftX >= minX) {
    const rect: LocalBounds = { left: leftX, top: sideY, right: leftX + subW, bottom: subBottomAtSideY };
    if (!hasAvoidCollision(rect)) {
      return { x: Math.round(leftX), y: sideY, maxHeight, side: 'left' };
    }
  }

  // 3. If bounds can fit parent + submenu side-by-side when parent shifts flush to an edge:
  const pairSpan = parentW + subW - bridge;
  const pairPad = Math.min(pad, Math.max(2, (bw - pairSpan) / 2));
  if (pairSpan + pairPad * 2 <= bw + 0.5) {
    // Option A: shift parent to RIGHT edge so submenu fits on its LEFT
    const shiftedRightParentX = o.bounds.right - parentW - pairPad;
    const leftOfShifted = shiftedRightParentX - subW + bridge;
    const rectA: LocalBounds = { left: leftOfShifted, top: sideY, right: leftOfShifted + subW, bottom: subBottomAtSideY };
    const validLeft =
      leftOfShifted >= o.bounds.left + pairPad - 0.5 &&
      shiftedRightParentX + parentW <= o.bounds.right - pairPad + 0.5 &&
      !hasAvoidCollision(rectA);

    // Option B: shift parent to LEFT edge so submenu fits on its RIGHT
    const shiftedLeftParentX = o.bounds.left + pairPad;
    const rightOfShifted = shiftedLeftParentX + parentW - bridge;
    const rectB: LocalBounds = { left: rightOfShifted, top: sideY, right: rightOfShifted + subW, bottom: subBottomAtSideY };
    const validRight =
      rightOfShifted + subW <= o.bounds.right - pairPad + 0.5 &&
      !hasAvoidCollision(rectB);

    if (validLeft && validRight) {
      const shiftLeftCost = Math.abs(shiftedRightParentX - o.parentRect.left);
      const shiftRightCost = Math.abs(shiftedLeftParentX - o.parentRect.left);
      if (shiftLeftCost <= shiftRightCost) {
        return {
          x: Math.round(leftOfShifted),
          y: sideY,
          maxHeight,
          side: 'left',
          adjustedParentX: Math.round(shiftedRightParentX),
        };
      }
      return {
        x: Math.round(rightOfShifted),
        y: sideY,
        maxHeight,
        side: 'right',
        adjustedParentX: Math.round(shiftedLeftParentX),
      };
    }
    if (validLeft) {
      return {
        x: Math.round(leftOfShifted),
        y: sideY,
        maxHeight,
        side: 'left',
        adjustedParentX: Math.round(shiftedRightParentX),
      };
    }
    if (validRight) {
      return {
        x: Math.round(rightOfShifted),
        y: sideY,
        maxHeight,
        side: 'right',
        adjustedParentX: Math.round(shiftedLeftParentX),
      };
    }
  }

  // 4. Narrow visible area (neither horizontal side fits without collision): try ABOVE parent menu
  const topY = o.parentRect.top - effH - padY;
  if (topY >= minY) {
    const alignedX = Math.max(minX, Math.min(o.itemRect.left, maxX));
    const rect: LocalBounds = { left: alignedX, top: topY, right: alignedX + subW, bottom: topY + effH };
    if (!hasAvoidCollision(rect)) {
      return { x: Math.round(alignedX), y: Math.round(topY), maxHeight, side: 'top' };
    }
  }

  // 5. Try BELOW parent menu
  const bottomY = o.parentRect.bottom + padY;
  if (bottomY + effH + padY <= o.bounds.bottom) {
    const alignedX = Math.max(minX, Math.min(o.itemRect.left, maxX));
    const rect: LocalBounds = { left: alignedX, top: bottomY, right: alignedX + subW, bottom: bottomY + effH };
    if (!hasAvoidCollision(rect)) {
      return { x: Math.round(alignedX), y: Math.round(bottomY), maxHeight, side: 'bottom' };
    }
  }

  // 6. Relaxed fallback: prefer horizontal side that does NOT cover the active parent menu
  //    and minimizes overlap with inactive ancestor menus.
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

  const rightAvoid = avoidOverlapScore(rectRight);
  const leftAvoid = avoidOverlapScore(rectLeft);
  const chosenX = leftAvoid <= rightAvoid ? candLeftX : candRightX;
  return {
    x: Math.round(chosenX),
    y: sideY,
    maxHeight,
    side: 'overlay',
  };
};

/**
 * Corner + margins → pet bounding-box top-left in pixels. When `area` is given
 * the corner belongs to that screen instead of the whole hull (multi-monitor
 * hull corners may not belong to any monitor).
 */
export const anchorPixel = (o: {
  corner: Corner;
  marginX: number;
  marginY: number;
  size: number;
  W: number;
  H: number;
  area?: Rect;
  /** Transparent strip above the pet hit-box so the body aligns to `a.y + marginY`. */
  topAllow?: number;
  /** When true (Windows/Linux), ensure native `winY = boxY - marginT` never goes below `minWindowTopY`. */
  allowNegativeWinY?: boolean;
  marginT?: number;
  panel?: Rect;
}): { x: number; y: number } => {
  const height = (o.size * 9) / 16;
  const a = o.area ?? { x: 0, y: 0, width: o.W, height: o.H };
  const topAllow = o.topAllow ?? 0;
  const left = a.x + o.marginX;
  let top = a.y - topAllow + o.marginY;
  if (o.allowNegativeWinY) {
    const minTop = minWindowTopY(a, o.panel) + (o.marginT ?? 0);
    top = Math.max(top, minTop);
  }
  const right = rectRight(a) - o.size - o.marginX;
  const bottom = rectBottom(a) - height - o.marginY;
  switch (o.corner) {
    case 'top-left':
      return { x: left, y: top };
    case 'top-right':
      return { x: right, y: top };
    case 'bottom-left':
      return { x: left, y: bottom };
    case 'bottom-right':
      return { x: right, y: bottom };
    case 'center':
      return { x: a.x + (a.width - o.size) / 2, y: a.y + (a.height - height) / 2 };
  }
};
