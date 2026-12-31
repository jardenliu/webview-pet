/**
 * Pure physics engine: springs, release-velocity estimation, slingshot,
 * multi-screen gravity stepping, visual throw pose, squash curve, and
 * momentum-conserving multi-pet collisions.
 */
import type { Facing, HitBox, PhysicsParams, Rect, ThrowSensitivity } from '../types.js';
import {
  ACCEL_GAIN_MAX,
  ACCEL_REF,
  DEAD_ZONE_SPEED,
  DEFAULT_HIT_BOX,
  DEFAULT_PHYSICS,
  DEFAULT_THROW_SENSITIVITY,
  DRAG_SPRING_C,
  DRAG_SPRING_K,
  GRAVITY,
  GROUND_FRICTION,
  MAX_STEP_DT,
  MAX_THROW_SPEED,
  MIN_SPAN_MS,
  MIN_THROW_DRAG_DIST,
  MOVE_SPRING_C,
  MOVE_SPRING_K,
  PEAK_WEIGHT,
  PET_BOUNCE_E,
  RECENT_VELOCITY_WINDOW_MS,
  RELEASE_DECEL_RATIO,
  RELEASE_IDLE_GRACE_MS,
  RELEASE_STALE_MS,
  RELEASE_WINDOW_MS,
  RESTITUTION,
  REST_NORMAL,
  REST_NORMAL_EPS,
  REST_TANGENT,
  SEG_MIN_DT_MS,
  SLINGSHOT_REF_RATIO,
  SUBSTEP_MAX,
  SUBSTEP_PX,
  THROW_FACE_SPEED,
  THROW_MAX_DIVE_DEG,
  THROW_MAX_TILT_DEG,
  THROW_SPEED_ANCHOR,
  THROW_TILT_DEAD_ZONE,
  THROW_TILT_FULL_SPEED,
  TRAIL_KEEP_MS,
} from './constants.js';
import {
  boxBoundsInArea,
  computeCanvasAllowances,
  computePetCanvasHeight,
  indexAtPoint,
  nearestIndex,
  rectBottom,
  rectRight,
} from './math.js';

// ── Springs & speed limiting ─────────────────────────────────────────────────

/** Overdamped spring velocity step for `moveTo(..., { mode: 'spring' })`. */
export function moveSpringStep(
  v: number,
  x: number,
  target: number,
  dt: number,
  power: number = DEFAULT_PHYSICS.throwPower,
): number {
  return v + ((target - x) * MOVE_SPRING_K - v * MOVE_SPRING_C) * power * dt;
}

/** Critically-damped, sub-stepped drag-follow spring integrator. */
export function dragSpringStep(
  x: number,
  v: number,
  target: number,
  dt: number,
): { x: number; v: number } {
  if (!(dt > 0) || !Number.isFinite(dt)) return { x, v };
  const clampedDt = Math.min(dt, 0.1);
  const maxSubDt = 1 / 120;
  const steps = Math.max(1, Math.ceil(clampedDt / maxSubDt));
  const h = clampedDt / steps;
  let cx = x;
  let cv = v;
  for (let i = 0; i < steps; i++) {
    const acc = (target - cx) * DRAG_SPRING_K - cv * DRAG_SPRING_C;
    cv += acc * h;
    cx += cv * h;
  }
  return { x: cx, v: cv };
}

/** Monotonic asymptotic soft throw speed cap. */
export function softClampSpeed(speed: number): number {
  if (speed <= 0) return 0;
  return MAX_THROW_SPEED * (1 - Math.exp(-speed / MAX_THROW_SPEED));
}

export function normalizeThrowSensitivity(
  value: ThrowSensitivity | undefined,
  fallback: number = DEFAULT_THROW_SENSITIVITY,
): number {
  const safeFallback = Number.isFinite(fallback) && fallback >= 0 ? fallback : DEFAULT_THROW_SENSITIVITY;
  if (value === undefined) return safeFallback;
  if (value === false) return 0;
  if (value === true) return DEFAULT_THROW_SENSITIVITY;
  if (Number.isNaN(value)) return safeFallback;
  if (!Number.isFinite(value)) return value > 0 ? 0 : safeFallback;
  return Math.max(0, value);
}

// ── Contact resolution ───────────────────────────────────────────────────────

export type ContactEdge = 'left' | 'right' | 'ceiling' | 'floor';

export const CONTACT_NORMALS: Readonly<Record<ContactEdge, { readonly nx: number; readonly ny: number }>> = {
  left: { nx: 1, ny: 0 },
  right: { nx: -1, ny: 0 },
  ceiling: { nx: 0, ny: 1 },
  floor: { nx: 0, ny: -1 },
};

export interface ContactResult {
  readonly vx: number;
  readonly vy: number;
  readonly normalSpeed: number;
  readonly tangentSpeed: number;
}

export function resolveContact(
  speed: { readonly vx: number; readonly vy: number },
  edge: ContactEdge,
  physics: PhysicsParams,
  dt: number,
): ContactResult {
  const { nx, ny } = CONTACT_NORMALS[edge];
  const tx = -ny;
  const ty = nx;
  const vn = speed.vx * nx + speed.vy * ny;
  const vt = speed.vx * tx + speed.vy * ty;
  const normalSpeed = Math.abs(vn) < REST_NORMAL ? 0 : Math.abs(vn) * physics.restitution;
  const tangentSpeed = vt * Math.max(0, 1 - physics.groundFriction * dt);
  return {
    vx: normalSpeed * nx + tangentSpeed * tx,
    vy: normalSpeed * ny + tangentSpeed * ty,
    normalSpeed,
    tangentSpeed,
  };
}

export function isRestingOnContacts(
  edges: readonly ContactEdge[],
  speed: { readonly vx: number; readonly vy: number },
): boolean {
  if (edges.length === 0) return false;
  return edges.every((edge) => {
    const { nx, ny } = CONTACT_NORMALS[edge];
    const normal = Math.abs(speed.vx * nx + speed.vy * ny);
    const tangent = Math.abs(speed.vx * -ny + speed.vy * nx);
    return normal < REST_NORMAL_EPS && tangent < REST_TANGENT;
  });
}

// ── Multi-screen throw space & gravity integration ───────────────────────────

export interface ThrowBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface ThrowState {
  x: number;
  y: number;
  vx: number;
  vy: number;
}

export interface ThrowSpace {
  areas: Rect[];
  panels: Rect[];
  bounds: ThrowBounds[];
  size: number;
  hitBox: HitBox;
}

export function createThrowSpace(opts: {
  areas: readonly Rect[];
  panels?: readonly Rect[];
  size: number;
  hitBox?: HitBox;
}): ThrowSpace {
  const hitBox = opts.hitBox ?? DEFAULT_HIT_BOX;
  const areas = opts.areas.length > 0 ? opts.areas.map((a) => ({ ...a })) : [{ x: 0, y: 0, width: 1920, height: 1080 }];
  const panels =
    opts.panels && opts.panels.length === areas.length ? opts.panels.map((p) => ({ ...p })) : areas.map((a) => ({ ...a }));
  return {
    areas,
    panels,
    bounds: areas.map((a) => boxBoundsInArea(a, opts.size, hitBox)),
    size: opts.size,
    hitBox,
  };
}

export function screenOfBox(space: ThrowSpace, x: number, y: number): number {
  const h = computePetCanvasHeight(space.size);
  const cx = x + space.size / 2;
  const cy = y + h / 2;
  const hit = indexAtPoint(space.areas, cx, cy);
  return hit >= 0 ? hit : Math.max(0, nearestIndex(space.areas, cx, cy));
}

export interface ThrowHit {
  edge: ContactEdge;
  speed: number;
}

export interface ThrowStepResult extends ThrowState {
  screen: number;
  bounced: boolean;
  atRest: boolean;
  hit: ThrowHit | null;
  contacts: ContactEdge[];
}

function throwStepSingle(
  s: ThrowState,
  dtRaw: number,
  space: ThrowSpace,
  physics: PhysicsParams,
  lockScreen: number,
): ThrowStepResult {
  const dt = Math.min(Math.max(dtRaw, 0), MAX_STEP_DT);
  let { x, y, vx, vy } = s;
  vy += physics.gravity * dt;
  x += vx * dt;
  y += vy * dt;

  if (space.areas.length === 0) {
    return { x, y, vx, vy, screen: -1, bounced: false, atRest: false, hit: null, contacts: [] };
  }

  const h = computePetCanvasHeight(space.size);
  const { topAllow } = computeCanvasAllowances(space.size, space.hitBox);
  let bounced = false;
  let hit: ThrowHit | null = null;
  const contacts: ContactEdge[] = [];

  const record = (edge: ContactEdge, speed: number): void => {
    contacts.push(edge);
    if (hit === null || speed > hit.speed) hit = { edge, speed };
  };

  const locked = Number.isInteger(lockScreen) && lockScreen >= 0 && lockScreen < space.areas.length;
  const pickScreen = (i: number): number => (locked ? lockScreen : i);

  let cur = screenOfBox(space, x, y);
  let b = space.bounds[pickScreen(cur)]!;
  const pa = space.panels[pickScreen(cur)] ?? space.areas[pickScreen(cur)]!;
  const cy = y + h / 2;

  // Horizontal bounce only when no neighboring display panel exists past the edge.
  if (x < b.minX) {
    if (locked || indexAtPoint(space.panels, pa.x - 1, cy) < 0) {
      record('left', Math.abs(vx));
      x = b.minX;
      const out = resolveContact({ vx, vy }, 'left', physics, dt);
      vx = out.vx;
      vy = out.vy;
      bounced = true;
    }
  } else if (x > b.maxX) {
    if (locked || indexAtPoint(space.panels, rectRight(pa), cy) < 0) {
      record('right', Math.abs(vx));
      x = b.maxX;
      const out = resolveContact({ vx, vy }, 'right', physics, dt);
      vx = out.vx;
      vy = out.vy;
      bounced = true;
    }
  }

  cur = screenOfBox(space, x, y);
  const curIdx = pickScreen(cur);
  b = space.bounds[curIdx]!;
  const a = space.areas[curIdx]!;
  const pa2 = space.panels[curIdx] ?? a;
  const cx = x + space.size / 2;

  if (y < b.minY) {
    const hasUpperPanel = indexAtPoint(space.panels, cx, pa2.y - 1) >= 0;
    const areaAtCenter = indexAtPoint(space.areas, cx, cy);
    const crossingToUpper =
      !locked && hasUpperPanel && (areaAtCenter >= 0 ? areaAtCenter < curIdx : y + topAllow < pa2.y);
    if (physics.ceilingBounce && !crossingToUpper && (locked || !hasUpperPanel || y + topAllow < pa2.y)) {
      record('ceiling', Math.abs(vy));
      y = b.minY;
      const out = resolveContact({ vx, vy }, 'ceiling', physics, dt);
      vx = out.vx;
      vy = out.vy;
      bounced = true;
    }
  } else if (y >= b.maxY) {
    if (locked || indexAtPoint(space.panels, cx, rectBottom(pa2)) < 0) {
      record('floor', Math.abs(vy));
      y = b.maxY;
      const out = resolveContact({ vx, vy }, 'floor', physics, dt);
      vx = out.vx;
      vy = out.vy;
      bounced = true;
    }
  }

  return {
    x,
    y,
    vx,
    vy,
    screen: pickScreen(screenOfBox(space, x, y)),
    bounced,
    atRest: isRestingOnContacts(contacts, { vx, vy }),
    hit,
    contacts,
  };
}

/** Sub-stepped frame integration so high-speed throws never tunnel through corners. */
export function stepThrowFrame(
  s: ThrowState,
  dt: number,
  space: ThrowSpace,
  physics: PhysicsParams = DEFAULT_PHYSICS,
  lockScreen = -1,
): ThrowStepResult {
  const clampedDt = Math.min(Math.max(dt, 0), MAX_STEP_DT);
  const dist = Math.hypot(s.vx, s.vy) * clampedDt;
  const steps = Math.min(SUBSTEP_MAX, Math.max(1, Math.ceil(dist / SUBSTEP_PX)));
  const stepDt = clampedDt / steps;
  let cur: ThrowStepResult = { ...s, screen: -1, bounced: false, atRest: false, hit: null, contacts: [] };
  let rest = true;
  for (let i = 0; i < steps; i++) {
    const next = throwStepSingle(cur, stepDt, space, physics, lockScreen);
    cur = {
      ...next,
      bounced: cur.bounced || next.bounced,
      hit: next.hit ? next.hit : cur.hit,
      contacts: [...cur.contacts, ...next.contacts],
    };
    if (!next.atRest) rest = false;
  }
  cur.atRest = rest && cur.contacts.length > 0;
  return cur;
}

// ── Launch velocity & slingshot ──────────────────────────────────────────────

export function throwVelocity(angleDeg: number, power: number): { vx: number; vy: number } {
  const speed = softClampSpeed(power * THROW_SPEED_ANCHOR);
  const rad = (angleDeg * Math.PI) / 180;
  return { vx: Math.cos(rad) * speed, vy: -Math.sin(rad) * speed };
}

export function slingshotPower(dist: number, size: number): number {
  const ref = size > 0 ? size * SLINGSHOT_REF_RATIO : 0;
  if (!(ref > 0) || !(dist > 0) || !Number.isFinite(dist)) return 0;
  return dist / ref;
}

export function pullAngle(pullX: number, pullY: number): number {
  return (Math.atan2(pullY, -pullX) * 180) / Math.PI;
}

export function slingshotVelocity(
  angleDeg: number,
  power: number,
  throwPower: number = DEFAULT_PHYSICS.throwPower,
): { vx: number; vy: number } {
  const speed = THROW_SPEED_ANCHOR * Math.max(0, power) * Math.max(0, throwPower);
  if (speed === 0) return { vx: 0, vy: 0 };
  const rad = (angleDeg * Math.PI) / 180;
  return { vx: Math.cos(rad) * speed, vy: -Math.sin(rad) * speed };
}

// ── Release velocity estimation ──────────────────────────────────────────────

export interface DragSample {
  t: number;
  x: number;
  y: number;
}

export interface EstimateReleaseVelocityOptions {
  sensitivity?: ThrowSensitivity;
  minDistance?: number;
  staleMs?: number;
  idleMs?: number;
}

export function trimTrail(trail: readonly DragSample[], now: number): DragSample[] {
  const cutoff = now - TRAIL_KEEP_MS;
  let i = 0;
  while (i < trail.length && trail[i]!.t < cutoff) i++;
  return i === 0 ? [...trail] : trail.slice(i);
}

export function estimateReleaseVelocity(
  trail: readonly DragSample[],
  now: number,
  physics: PhysicsParams = DEFAULT_PHYSICS,
  options?: EstimateReleaseVelocityOptions,
): { vx: number; vy: number } | null {
  const sensitivity = normalizeThrowSensitivity(
    options?.sensitivity ?? physics.throwSensitivity,
    DEFAULT_THROW_SENSITIVITY,
  );
  if (sensitivity <= 0 || !(physics.throwPower > 0)) return null;
  if (trail.length === 0) return null;

  const last = trail[trail.length - 1]!;
  const staleMs = options?.staleMs ?? RELEASE_STALE_MS;
  const idleMs =
    options?.idleMs !== undefined && Number.isFinite(options.idleMs)
      ? Math.max(0, options.idleMs)
      : Math.max(0, now - last.t);
  if (idleMs > staleMs) return null;

  const win = trail.filter((s) => now - s.t <= RELEASE_WINDOW_MS);
  if (win.length < 2) return null;

  const t0 = win[0]!.t;
  const x0 = win[0]!.x;
  const y0 = win[0]!.y;
  const t1 = last.t;
  const x1 = last.x;
  const y1 = last.y;
  const spanMs = t1 - t0;
  if (spanMs < MIN_SPAN_MS) return null;

  const dx = x1 - x0;
  const dy = y1 - y0;
  const netDist = Math.hypot(dx, dy);
  if (netDist < 1e-6) return null;

  const baseMinDist = options?.minDistance ?? MIN_THROW_DRAG_DIST;
  const minDist = baseMinDist / Math.sqrt(sensitivity);
  if (netDist < minDist) return null;

  const baseVx = (dx / spanMs) * 1000;
  const baseVy = (dy / spanMs) * 1000;
  const baseSpeed = Math.hypot(baseVx, baseVy);

  const recentWin = win.filter((s) => now - s.t <= RECENT_VELOCITY_WINDOW_MS);
  const r0 = recentWin.length >= 2 ? recentWin[0]! : win[0]!;
  const recentSpanMs = now - r0.t;
  if (recentSpanMs < MIN_SPAN_MS) return null;

  const recentDx = x1 - r0.x;
  const recentDy = y1 - r0.y;
  const recentSpeed = (Math.hypot(recentDx, recentDy) / recentSpanMs) * 1000;

  const clampedIdle = Math.max(0, idleMs);
  const idleFactor =
    clampedIdle <= RELEASE_IDLE_GRACE_MS
      ? 1
      : Math.max(0, 1 - (clampedIdle - RELEASE_IDLE_GRACE_MS) / Math.max(1, staleMs - RELEASE_IDLE_GRACE_MS));
  if (idleFactor <= 0) return null;

  const segSpeeds: { speed: number; tEnd: number }[] = [];
  let px = x0;
  let py = y0;
  let pt = t0;
  for (const s of win.slice(1)) {
    const dt = s.t - pt;
    if (dt >= SEG_MIN_DT_MS) {
      segSpeeds.push({ speed: (Math.hypot(s.x - px, s.y - py) / dt) * 1000, tEnd: s.t });
      px = s.x;
      py = s.y;
      pt = s.t;
    }
  }

  const trailingSegDecel =
    segSpeeds.length >= 2 && segSpeeds[segSpeeds.length - 1]!.speed < segSpeeds[0]!.speed * 0.65;
  const decelerating = recentSpeed < baseSpeed * RELEASE_DECEL_RATIO || trailingSegDecel;

  const trailingRefSpeed = Math.max(baseSpeed, recentSpeed);
  const peakSpeed = segSpeeds.length ? Math.max(...segSpeeds.map((v) => v.speed)) : trailingRefSpeed;
  const safePeak = Math.min(peakSpeed, trailingRefSpeed * 1.25);
  const peakWeight = PEAK_WEIGHT * 0.6;

  const effectiveSpeed = decelerating
    ? recentSpeed
    : (1 - peakWeight) * baseSpeed + peakWeight * Math.max(trailingRefSpeed, safePeak);
  const triggerSpeed = effectiveSpeed * idleFactor;

  const deadZone = DEAD_ZONE_SPEED / sensitivity;
  if (recentSpeed * idleFactor < deadZone || triggerSpeed < deadZone) return null;

  let accel = 0;
  if (!decelerating && segSpeeds.length >= 2) {
    const lastSeg = segSpeeds[segSpeeds.length - 1]!;
    const firstSeg = segSpeeds[0]!;
    accel = (lastSeg.speed - firstSeg.speed) / Math.max((lastSeg.tEnd - firstSeg.tEnd) / 1000, MIN_SPAN_MS / 1000);
  }
  const boost = decelerating ? 1 : 1 + Math.min(Math.max(accel, 0) / ACCEL_REF, 1) * ACCEL_GAIN_MAX;
  const speedBeforeClamp = (decelerating ? recentSpeed : effectiveSpeed * boost) * idleFactor;
  if (speedBeforeClamp < deadZone) return null;
  const speed = softClampSpeed(speedBeforeClamp) * physics.throwPower;
  if (speed <= 0) return null;
  return { vx: (baseVx / baseSpeed) * speed, vy: (baseVy / baseSpeed) * speed };
}

// ── Throw visual pose & squash ───────────────────────────────────────────────

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (x <= edge0) return 0;
  if (x >= edge1) return 1;
  const t = (x - edge0) / (edge1 - edge0);
  return t * t * (3 - 2 * t);
}

/**
 * Compute the horizontal facing and body tilt angle (degrees clockwise from UP,
 * 0° = upright, +90° = head right, +128° = diving down-right, -90° = head left,
 * -128° = diving down-left) for a thrown or bouncing pet from its velocity `(vx, vy)`.
 *
 * - `facing` tracks horizontal travel (`vx > THROW_FACE_SPEED` → `'right'`,
 *   `vx < -THROW_FACE_SPEED` → `'left'`), flipping immediately on wall bounces.
 * - `tiltDeg` aligns the pet's body along its 2D motion trajectory:
 *   - Upward / horizontal flights (`vy <= 0`) align cleanly with `atan2(vx, -vy)` up to ±90°.
 *   - Downward diagonal throws / dives (`vy > 0` with significant horizontal travel) pitch
 *     forward past 90° up to ±128° so the pet's head visibly leads along the falling/bouncing arc.
 *   - Nearly straight vertical drops (`|vx| / speed < 0.18`) stay upright (0°) so gentle drops
 *     never flip the pet upside down.
 *   - Low-speed motion settles smoothly back to 0° upright.
 */
export function throwVisualPose(
  vx: number,
  vy: number,
  currentFacing: Facing,
): { facing: Facing; tiltDeg: number } {
  const facing: Facing = vx > THROW_FACE_SPEED ? 'right' : vx < -THROW_FACE_SPEED ? 'left' : currentFacing;
  const speed = Math.hypot(vx, vy);
  if (!(speed >= THROW_TILT_DEAD_ZONE) || Math.abs(vx) < 1e-6) {
    return { facing, tiltDeg: 0 };
  }

  const sign = vx > 0 ? 1 : -1;
  const horizRatio = Math.abs(vx) / speed;
  const headingDeg = (Math.atan2(vx, -vy) * 180) / Math.PI;

  let targetDeg: number;
  if (vy <= 0) {
    // Moving upward or horizontally: head aligns directly with velocity in [-90°, +90°].
    targetDeg = Math.max(-THROW_MAX_TILT_DEG, Math.min(THROW_MAX_TILT_DEG, headingDeg));
  } else {
    // Moving downward (vy > 0): follow diagonal trajectories smoothly up to ±THROW_MAX_DIVE_DEG,
    // while keeping nearly-straight vertical drops upright so a gentle drop never flips upside down.
    const horizWeight = smoothstep(0.18, 0.55, horizRatio);
    const diveAngle = Math.min(THROW_MAX_DIVE_DEG, Math.abs(headingDeg));
    targetDeg = sign * diveAngle * horizWeight;
  }

  const ramp = Math.min(1, (speed - THROW_TILT_DEAD_ZONE) / (THROW_TILT_FULL_SPEED - THROW_TILT_DEAD_ZONE));
  const smoothRamp = ramp * ramp * (3 - 2 * ramp);
  return { facing, tiltDeg: targetDeg * smoothRamp };
}

export function landingSquash(impactSpeed: number, soft: number, hard: number, maxSquash: number): number {
  const t = Math.min(Math.max((Math.abs(impactSpeed) - soft) / (hard - soft), 0), 1);
  return Math.min(0.8, 1 - t * (1 - maxSquash));
}

export function squashScale(u: number, squash: number): number {
  if (u < 0.45) {
    const p = u / 0.45;
    return 1 - (1 - squash) * p * p;
  }
  const p = (u - 0.45) / 0.55;
  const c1 = 1.70158;
  const c3 = c1 + 1;
  const f = 1 + c3 * Math.pow(p - 1, 3) + c1 * Math.pow(p - 1, 2);
  return Math.min(1.12, squash + (1 - squash) * Math.max(f, 0));
}

// ── Multi-pet collision ──────────────────────────────────────────────────────

export interface PetCollider {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
}

/** Near-elastic momentum-conserving collision resolution between two pets. */
export function collidePet(
  a: PetCollider,
  b: PetCollider,
): { avx: number; avy: number; bvx: number; bvy: number; impactSpeed: number } | null {
  const ha = computePetCanvasHeight(a.size) / 2;
  const hb = computePetCanvasHeight(b.size) / 2;
  const dx = b.x + b.size / 2 - (a.x + a.size / 2);
  const dy = b.y + hb - (a.y + ha);
  const dist = Math.hypot(dx, dy);
  if (dist < 1e-6) return null;
  const nx = dx / dist;
  const ny = dy / dist;
  const vrel = (a.vx - b.vx) * nx + (a.vy - b.vy) * ny;
  if (vrel <= 0) return null;
  const e = PET_BOUNCE_E;
  const ma = a.size * a.size;
  const mb = b.size * b.size;
  const van = a.vx * nx + a.vy * ny;
  const vbn = b.vx * nx + b.vy * ny;
  const van2 = ((ma - e * mb) * van + (1 + e) * mb * vbn) / (ma + mb);
  const vbn2 = ((mb - e * ma) * vbn + (1 + e) * ma * van) / (ma + mb);
  return {
    avx: a.vx - van * nx + van2 * nx,
    avy: a.vy - van * ny + van2 * ny,
    bvx: b.vx - vbn * nx + vbn2 * nx,
    bvy: b.vy - vbn * ny + vbn2 * ny,
    impactSpeed: vrel,
  };
}

export { GRAVITY, RESTITUTION, GROUND_FRICTION };
