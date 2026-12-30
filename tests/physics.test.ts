import { describe, expect, test } from 'bun:test';
import {
  bodyPixelBox,
  clampBoxToRegion,
  collidePet,
  dragSpringStep,
  estimateReleaseVelocity,
  isRestingOnContacts,
  nearestIndex,
  indexAtPoint,
  rectsOverlap,
  resolveContact,
  softClampSpeed,
  springStep,
  throwBoundsIn,
  throwFrame,
  throwSpace,
  throwStepRegion,
  throwVelocity,
  throwVisualPose,
  trimTrail,
  type DragSample,
  type PetCollider,
  type Rect,
} from '../src/shared/physics.js';
import { DEAD_ZONE_SPEED, MAX_THROW_SPEED, THROW_SPEED_ANCHOR } from '../src/shared/constants.js';
import type { PhysicsParams } from '../src/shared/types.js';

const physics: PhysicsParams = {
  gravity: 1400,
  restitution: 0.78,
  groundFriction: 2.5,
  ceilingBounce: true,
  throwPower: 1,
  petCollision: true,
  confineToScreen: false,
};

describe('rect helpers', () => {
  const rects: Rect[] = [
    { x: 0, y: 0, width: 100, height: 100 },
    { x: 200, y: 0, width: 100, height: 100 },
  ];

  test('indexAtPoint', () => {
    expect(indexAtPoint(rects, 50, 50)).toBe(0);
    expect(indexAtPoint(rects, 250, 50)).toBe(1);
    expect(indexAtPoint(rects, 150, 50)).toBe(-1);
  });

  test('nearestIndex', () => {
    expect(nearestIndex(rects, 150, 50)).toBeGreaterThanOrEqual(0);
    expect(nearestIndex(rects, -10, 50)).toBe(0);
    expect(nearestIndex(rects, 400, 50)).toBe(1);
  });
});

describe('springStep', () => {
  test('converges toward the target without overshooting', () => {
    let v = 0;
    let x = 0;
    const target = 100;
    let prev = 0;
    for (let i = 0; i < 200; i++) {
      v = springStep(v, x, target, 1 / 60);
      x += v * (1 / 60);
      expect(x).toBeGreaterThanOrEqual(prev - 1e-6);
      prev = x;
    }
    expect(x).toBeGreaterThan(95);
  });

  test('dragSpringStep tracks rapidly without overshooting even on large frame hitches', () => {
    let x = 0;
    let v = 0;
    const target = 200;
    let maxX = -Infinity;
    for (let i = 0; i < 15; i++) {
      const next = dragSpringStep(x, v, target, 0.08); // 80ms hitch frames
      x = next.x;
      v = next.v;
      maxX = Math.max(maxX, x);
    }
    expect(x).toBeGreaterThan(198);
    expect(maxX).toBeLessThanOrEqual(target + 1);
  });
});

describe('softClampSpeed', () => {
  test('monotonic and bounded', () => {
    expect(softClampSpeed(0)).toBe(0);
    expect(softClampSpeed(-5)).toBe(0);
    let last = 0;
    for (let s = 100; s <= 50000; s += 500) {
      const v = softClampSpeed(s);
      expect(v).toBeGreaterThan(last);
      expect(v).toBeLessThan(MAX_THROW_SPEED);
      last = v;
    }
  });
});

describe('resolveContact', () => {
  test('floor bounce kills the normal and keeps friction on tangent', () => {
    const out = resolveContact({ vx: 100, vy: 500 }, 'floor', physics, 1 / 60);
    expect(out.vy).toBeLessThanOrEqual(0); // bounced upward
    expect(Math.abs(out.vy)).toBeCloseTo(500 * 0.78, 0);
    expect(out.vx).toBeLessThan(100); // friction deceleration
  });

  test('slow normal sticks instead of bouncing', () => {
    const out = resolveContact({ vx: 100, vy: 10 }, 'floor', physics, 1 / 60);
    expect(out.normalSpeed).toBe(0);
    expect(out.vy).toBe(0);
  });

  test('isRestingOnContacts', () => {
    expect(isRestingOnContacts([], { vx: 0, vy: 0 })).toBe(false);
    expect(isRestingOnContacts(['floor'], { vx: 0, vy: 0 })).toBe(true);
    expect(isRestingOnContacts(['floor'], { vx: 50, vy: 0 })).toBe(false);
    expect(isRestingOnContacts(['floor'], { vx: 0, vy: 30 })).toBe(false);
  });
});

describe('throwVelocity', () => {
  test('90 degrees throws upward', () => {
    const { vx, vy } = throwVelocity(90, 1);
    expect(Math.abs(vx)).toBeLessThan(1e-6);
    expect(vy).toBeLessThan(0);
  });

  test('0 degrees throws right', () => {
    const { vx, vy } = throwVelocity(0, 1);
    expect(vx).toBeGreaterThan(0);
    expect(Math.abs(vy)).toBeLessThan(1e-6);
    expect(vx).toBeCloseTo(softClampSpeed(THROW_SPEED_ANCHOR), 3);
  });

  test('power scales monotonically', () => {
    const a = throwVelocity(45, 0.5);
    const b = throwVelocity(45, 2);
    expect(Math.hypot(b.vx, b.vy)).toBeGreaterThan(Math.hypot(a.vx, a.vy));
  });
});

describe('estimateReleaseVelocity', () => {
  test('returns null for a stationary trail', () => {
    const trail: DragSample[] = [
      { t: 0, x: 100, y: 100 },
      { t: 20, x: 100, y: 100 },
      { t: 40, x: 100, y: 100 },
    ];
    expect(estimateReleaseVelocity(trail, 50, physics)).toBeNull();
  });

  test('returns null when the pointer stopped before release', () => {
    const trail: DragSample[] = [
      { t: 0, x: 0, y: 0 },
      { t: 20, x: 300, y: 0 },
      { t: 400, x: 300, y: 0 }, // stale
    ];
    expect(estimateReleaseVelocity(trail, 420, physics)).toBeNull();
  });

  test('estimates direction and speed for a fast flick', () => {
    const trail: DragSample[] = [];
    for (let i = 0; i <= 8; i++) trail.push({ t: i * 15, x: i * 60, y: 100 });
    const v = estimateReleaseVelocity(trail, 8 * 15, physics);
    expect(v).not.toBeNull();
    expect(v!.vx).toBeGreaterThan(0);
    expect(Math.abs(v!.vy)).toBeLessThan(Math.abs(v!.vx) / 4);
    expect(Math.hypot(v!.vx, v!.vy)).toBeGreaterThanOrEqual(DEAD_ZONE_SPEED);
  });

  test('slow movement falls below the dead zone', () => {
    const trail: DragSample[] = [];
    for (let i = 0; i <= 8; i++) trail.push({ t: i * 15, x: 100 + i * 2, y: 100 });
    expect(estimateReleaseVelocity(trail, 8 * 15, physics)).toBeNull();
  });

  test('throwPower scales the result', () => {
    const trail: DragSample[] = [];
    for (let i = 0; i <= 8; i++) trail.push({ t: i * 15, x: i * 60, y: 100 });
    const v1 = estimateReleaseVelocity(trail, 8 * 15, physics)!;
    const v2 = estimateReleaseVelocity(trail, 8 * 15, { ...physics, throwPower: 0.5 })!;
    expect(Math.hypot(v2.vx, v2.vy)).toBeLessThan(Math.hypot(v1.vx, v1.vy));
  });

  test('returns null when pointer paused briefly before release (with release sample appended)', () => {
    // Fast drag (2500 px/s) from t=0..100, then held still 40ms before pointerup at t=140
    const trail: DragSample[] = [
      { t: 0, x: 0, y: 0 },
      { t: 25, x: 62.5, y: 0 },
      { t: 50, x: 125, y: 0 },
      { t: 75, x: 187.5, y: 0 },
      { t: 100, x: 250, y: 0 },
      { t: 140, x: 250, y: 0 },
    ];
    expect(estimateReleaseVelocity(trail, 140, physics)).toBeNull();
  });

  test('returns null when user decelerated smoothly to place the pet', () => {
    // Fast drag initially (2000 px/s), then brakes down to 300 px/s over last 60ms
    const trail: DragSample[] = [
      { t: 0, x: 0, y: 0 },
      { t: 30, x: 60, y: 0 },
      { t: 60, x: 120, y: 0 },
      { t: 80, x: 140, y: 0 }, // 1000 px/s
      { t: 100, x: 150, y: 0 }, // 500 px/s
      { t: 120, x: 156, y: 0 }, // 300 px/s
    ];
    expect(estimateReleaseVelocity(trail, 120, physics)).toBeNull();
  });

  test('returns null for casual desktop drag below dead zone (600 px/s)', () => {
    const trail: DragSample[] = [];
    for (let i = 0; i <= 8; i++) trail.push({ t: i * 20, x: i * 12, y: 0 }); // 600 px/s
    expect(estimateReleaseVelocity(trail, 160, physics)).toBeNull();
  });

  test('returns null for normal brisk human drag (1300 px/s) and smoothly decelerating drag', () => {
    // Normal brisk drag: 130px over 100ms = 1300 px/s (below raised 1450 dead zone)
    const brisk: DragSample[] = [
      { t: 0, x: 0, y: 0 },
      { t: 20, x: 26, y: 0 },
      { t: 40, x: 52, y: 0 },
      { t: 60, x: 78, y: 0 },
      { t: 80, x: 104, y: 0 },
      { t: 100, x: 130, y: 0 },
    ];
    expect(estimateReleaseVelocity(brisk, 100, physics)).toBeNull();

    // Fast start (2200 px/s) then easing down to 800 px/s before release
    const easingDown: DragSample[] = [
      { t: 0, x: 0, y: 0 },
      { t: 15, x: 33, y: 0 },
      { t: 30, x: 66, y: 0 },
      { t: 50, x: 90, y: 0 },
      { t: 75, x: 110, y: 0 },
      { t: 100, x: 126, y: 0 },
    ];
    expect(estimateReleaseVelocity(easingDown, 100, physics)).toBeNull();
  });

  test('honors explicit idleMs even when release sample was appended at now', () => {
    // Fast 2200 px/s flick up to t=64, then paused 30ms before pointerup at t=94 (sample appended at t=94)
    const trail: DragSample[] = [
      { t: 0, x: 0, y: 0 },
      { t: 16, x: 35, y: 0 },
      { t: 32, x: 70, y: 0 },
      { t: 48, x: 105, y: 0 },
      { t: 64, x: 140, y: 0 },
      { t: 94, x: 140, y: 0 },
    ];
    expect(estimateReleaseVelocity(trail, 94, physics, { idleMs: 30 })).toBeNull();
  });

  test('returns null for tiny release twitch even if speed is high', () => {
    // Only 10px total displacement over 10ms = 1000 px/s, below MIN_THROW_DRAG_DIST
    const trail: DragSample[] = [
      { t: 0, x: 100, y: 100 },
      { t: 5, x: 105, y: 100 },
      { t: 10, x: 110, y: 100 },
    ];
    expect(estimateReleaseVelocity(trail, 10, physics)).toBeNull();
  });

  test('high throwPower does not cause slow drags to trigger a throw', () => {
    // 600 px/s drag with throwPower=2.5 must still return null (dead zone checked before multiplier)
    const trail: DragSample[] = [];
    for (let i = 0; i <= 8; i++) trail.push({ t: i * 20, x: i * 12, y: 0 });
    expect(estimateReleaseVelocity(trail, 160, { ...physics, throwPower: 2.5 })).toBeNull();
  });

  test('trimTrail drops old samples', () => {
    const trail: DragSample[] = [
      { t: 0, x: 0, y: 0 },
      { t: 300, x: 10, y: 10 },
      { t: 450, x: 20, y: 20 },
    ];
    const trimmed = trimTrail(trail, 500);
    expect(trimmed.length).toBe(2);
    expect(trimmed[0]!.t).toBe(300);
  });
});

describe('throwFrame', () => {
  const space = throwSpace({ areas: [{ x: 0, y: 0, width: 1920, height: 1080 }], size: 462 });

  test('gravity pulls down and the floor catches the pet', () => {
    let s = { x: 500, y: 0, vx: 0, vy: 0 };
    let rest = false;
    for (let i = 0; i < 600 && !rest; i++) {
      const r = throwFrame(s, 1 / 60, space, physics);
      s = { x: r.x, y: r.y, vx: r.vx, vy: r.vy };
      rest = r.atRest;
    }
    expect(rest).toBe(true);
    expect(s.y).toBeCloseTo(1080 - (462 * 9) / 16, 0);
  });

  test('floor bounces lose energy', () => {
    // Drop from near the floor so the ceiling is never touched.
    let s = { x: 500, y: 700, vx: 0, vy: 400 };
    const bounces: number[] = [];
    let atRest = false;
    for (let i = 0; i < 300; i++) {
      const r = throwFrame(s, 1 / 60, space, physics);
      if (r.hit?.edge === 'floor' && r.hit.speed > 50) {
        // The outgoing bounce is the impact speed times the restitution.
        expect(-r.vy).toBeLessThanOrEqual(r.hit.speed * 0.785);
        bounces.push(-r.vy);
      }
      s = { x: r.x, y: r.y, vx: r.vx, vy: r.vy };
      if (r.atRest) {
        atRest = true;
        break;
      }
    }
    expect(atRest).toBe(true);
    expect(bounces.length).toBeGreaterThan(1);
    for (let i = 1; i < bounces.length; i++) {
      expect(bounces[i]!).toBeLessThanOrEqual(bounces[i - 1]! + 1);
    }
  });

  test('confineToScreen keeps the pet on one screen', () => {
    const multi = throwSpace({
      areas: [
        { x: 0, y: 0, width: 1920, height: 1080 },
        { x: 1920, y: 0, width: 1920, height: 1080 },
      ],
      size: 462,
    });
    let s = { x: 1500, y: 500, vx: 2500, vy: -200 };
    for (let i = 0; i < 120; i++) {
      const r = throwFrame(s, 1 / 60, multi, physics, 0);
      expect(r.x).toBeLessThanOrEqual(1920 - 462 + 1);
      expect(r.screen).toBe(0);
      s = { x: r.x, y: r.y, vx: r.vx, vy: r.vy };
    }

    // Locked to secondary screen (index 1): thrown leftward toward seam, bounces back onto screen 1
    let s2 = { x: 1950, y: 500, vx: -2500, vy: -200 };
    for (let i = 0; i < 120; i++) {
      const r = throwFrame(s2, 1 / 60, multi, physics, 1);
      expect(r.screen).toBe(1);
      s2 = { x: r.x, y: r.y, vx: r.vx, vy: r.vy };
    }
    expect(s2.x).toBeGreaterThanOrEqual(1920 - 1);
  });

  test('topAllow shifts minY so hit-box top touches area.y accurately', () => {
    const area: Rect = { x: 0, y: 78, width: 3600, height: 2134 };
    const b = throwBoundsIn(area, 420, 131.25, 52.5);
    expect(b.minY).toBeCloseTo(25.5, 5);
    expect(b.minX).toBeCloseTo(-131.25, 5);
    expect(b.maxY).toBeCloseTo(2134 + 78 - (420 * 9) / 16, 5);
  });

  test('ceiling bounce with macOS menu bar inset and topAllow bounces cleanly below menu bar', () => {
    const size = 420;
    const topAllow = 52.5;
    const macSpace = throwSpace({
      areas: [{ x: 0, y: 78, width: 3600, height: 2134 }],
      panels: [{ x: 0, y: 0, width: 3600, height: 2338 }],
      size,
      sideAllow: 131.25,
      topAllow,
    });
    let s = { x: 1500, y: 300, vx: 0, vy: -2200 };
    let sawCeiling = false;
    let minY = Infinity;
    for (let i = 0; i < 120; i++) {
      const r = throwFrame(s, 1 / 60, macSpace, physics);
      minY = Math.min(minY, r.y);
      if (r.hit?.edge === 'ceiling') {
        sawCeiling = true;
        expect(r.y + topAllow).toBeCloseTo(78, 3);
        expect(r.vy).toBeGreaterThan(0);
        break;
      }
      s = { x: r.x, y: r.y, vx: r.vx, vy: r.vy };
    }
    expect(sawCeiling).toBe(true);
    expect(minY).toBeGreaterThanOrEqual(78 - topAllow - 1);
  });

  test('side-by-side macOS monitors bounce off each monitor own upper edge', () => {
    const size = 420;
    const topAllow = 52.5;
    // Left monitor: Retina 2x with 78px menu bar; right monitor: 1x 1080p with 24px menu bar at y=100
    const dualSpace = throwSpace({
      areas: [
        { x: 0, y: 78, width: 3600, height: 2134 },
        { x: 3600, y: 124, width: 1920, height: 1056 },
      ],
      panels: [
        { x: 0, y: 0, width: 3600, height: 2338 },
        { x: 3600, y: 100, width: 1920, height: 1080 },
      ],
      size,
      sideAllow: 131.25,
      topAllow,
    });

    // Throw up on left monitor (single contact step verifies exact contact edge)
    let sLeft = { x: 1000, y: 200, vx: 0, vy: -2000 };
    let leftHitY = NaN;
    for (let i = 0; i < 120; i++) {
      const r = throwStepRegion(sLeft, 1 / 60, dualSpace, physics);
      if (r.hit?.edge === 'ceiling') {
        leftHitY = r.y + topAllow;
        break;
      }
      sLeft = { x: r.x, y: r.y, vx: r.vx, vy: r.vy };
    }
    expect(leftHitY).toBeCloseTo(78, 3);

    // Throw up on right monitor
    let sRight = { x: 4200, y: 250, vx: 0, vy: -2000 };
    let rightHitY = NaN;
    for (let i = 0; i < 120; i++) {
      const r = throwStepRegion(sRight, 1 / 60, dualSpace, physics);
      if (r.hit?.edge === 'ceiling') {
        rightHitY = r.y + topAllow;
        break;
      }
      sRight = { x: r.x, y: r.y, vx: r.vx, vy: r.vy };
    }
    expect(rightHitY).toBeCloseTo(124, 3);
  });

  test('vertically stacked monitors allow upward crossing when unconfined and bounce when confined', () => {
    const size = 420;
    const topAllow = 52.5;
    const stacked = throwSpace({
      areas: [
        { x: 0, y: 78, width: 3600, height: 2134 },
        { x: 0, y: -2160, width: 3840, height: 2160 },
      ],
      panels: [
        { x: 0, y: 0, width: 3600, height: 2338 },
        { x: 0, y: -2160, width: 3840, height: 2160 },
      ],
      size,
      sideAllow: 131.25,
      topAllow,
    });

    // Unconfined: flies up onto upper monitor (screen index 1)
    let sFree = { x: 1500, y: 200, vx: 0, vy: -2600 };
    let reachedUpper = false;
    for (let i = 0; i < 120; i++) {
      const r = throwFrame(sFree, 1 / 60, stacked, physics, -1);
      if (r.screen === 1) {
        reachedUpper = true;
        break;
      }
      sFree = { x: r.x, y: r.y, vx: r.vx, vy: r.vy };
    }
    expect(reachedUpper).toBe(true);

    // Confined to screen 0: bounces at screen 0 upper edge (y + topAllow === 78)
    let sLocked = { x: 1500, y: 200, vx: 0, vy: -2600 };
    let lockedBounced = false;
    for (let i = 0; i < 120; i++) {
      const r = throwStepRegion(sLocked, 1 / 60, stacked, physics, 0);
      if (r.hit?.edge === 'ceiling') {
        lockedBounced = true;
        expect(r.y + topAllow).toBeCloseTo(78, 3);
        break;
      }
      sLocked = { x: r.x, y: r.y, vx: r.vx, vy: r.vy };
    }
    expect(lockedBounced).toBe(true);
  });
});

describe('throwVisualPose', () => {
  test('facing follows horizontal travel direction and flips on wall bounce', () => {
    // Thrown right while previously facing left -> faces right and leans right (+75°)
    const launchRight = throwVisualPose(1200, 0, 'left');
    expect(launchRight.facing).toBe('right');
    expect(launchRight.tiltDeg).toBeCloseTo(75, 3);

    // Bounced off right wall moving left -> flips to left and leans left (-75°)
    const bounceLeft = throwVisualPose(-1000, 0, 'right');
    expect(bounceLeft.facing).toBe('left');
    expect(bounceLeft.tiltDeg).toBeCloseTo(-75, 3);
  });

  test('diagonal flights align head along velocity direction', () => {
    const upRight = throwVisualPose(900, -900, 'left');
    expect(upRight.facing).toBe('right');
    expect(upRight.tiltDeg).toBeCloseTo(45, 3);

    const upLeft = throwVisualPose(-900, -900, 'right');
    expect(upLeft.facing).toBe('left');
    expect(upLeft.tiltDeg).toBeCloseTo(-45, 3);
  });

  test('straight vertical throws preserve facing and stay upright without flipping upside down', () => {
    const up = throwVisualPose(0, -1200, 'left');
    expect(up.facing).toBe('left');
    expect(up.tiltDeg).toBeCloseTo(0, 5);

    const down = throwVisualPose(0, 1200, 'right');
    expect(down.facing).toBe('right');
    expect(down.tiltDeg).toBeCloseTo(0, 5);
  });

  test('slowing down near rest returns tilt to 0 and preserves facing', () => {
    const slow = throwVisualPose(20, 5, 'right');
    expect(slow.facing).toBe('right');
    expect(slow.tiltDeg).toBe(0);
  });
});

describe('clampBoxToRegion', () => {
  const size = 420;
  const sideAllow = 131.25;
  const topAllow = 52.5;

  test('clamps box accurately inside macOS visible work area', () => {
    const areas: Rect[] = [{ x: 0, y: 78, width: 3600, height: 2134 }];
    const panels: Rect[] = [{ x: 0, y: 0, width: 3600, height: 2338 }];
    const h = (size * 9) / 16;

    const top = clampBoxToRegion({ areas, panels, x: 1000, y: -300, size, sideAllow, topAllow });
    expect(top.y + topAllow).toBeCloseTo(78, 5);

    const bottom = clampBoxToRegion({ areas, panels, x: 1000, y: 2300, size, sideAllow, topAllow });
    expect(bottom.y + h).toBeCloseTo(2212, 5);

    const left = clampBoxToRegion({ areas, panels, x: -500, y: 500, size, sideAllow, topAllow });
    expect(left.x + sideAllow).toBeCloseTo(0, 5);
  });

  test('allows seamless horizontal crossing between side-by-side screens', () => {
    const areas: Rect[] = [
      { x: 0, y: 78, width: 1800, height: 1000 },
      { x: 1800, y: 50, width: 1800, height: 1028 },
    ];
    const panels: Rect[] = [
      { x: 0, y: 0, width: 1800, height: 1169 },
      { x: 1800, y: 0, width: 1800, height: 1169 },
    ];
    // Pet straddling seam onto monitor 1 should not snap back to minX
    const crossing = clampBoxToRegion({
      areas,
      panels,
      x: 1700,
      y: 300,
      size,
      sideAllow,
      topAllow,
      allowCross: true,
      pointer: { x: 1910, y: 420 },
    });
    expect(crossing.x).toBe(1700);
  });

  test('stops below menu bar unless crossing upward into an upper monitor', () => {
    const areas: Rect[] = [
      { x: 0, y: 78, width: 1800, height: 1000 },
      { x: 0, y: -1080, width: 1800, height: 1080 },
    ];
    const panels: Rect[] = [
      { x: 0, y: 0, width: 1800, height: 1169 },
      { x: 0, y: -1080, width: 1800, height: 1080 },
    ];
    // Pointer still on lower monitor near menu bar -> clamps below menu bar
    const stopped = clampBoxToRegion({
      areas,
      panels,
      x: 600,
      y: -40,
      size,
      sideAllow,
      topAllow,
      allowCross: true,
      pointer: { x: 800, y: 20 },
    });
    expect(stopped.y + topAllow).toBeCloseTo(78, 5);

    // Pointer crossed into upper monitor -> allowed to cross into upper area
    const crossed = clampBoxToRegion({
      areas,
      panels,
      x: 600,
      y: -300,
      size,
      sideAllow,
      topAllow,
      allowCross: true,
      pointer: { x: 800, y: -180 },
    });
    expect(crossed.y).toBe(-300);
  });
});

describe('collision', () => {
  const hitBox = { x0: 200, y0: 50, x1: 440, y1: 335 };

  test('overlapping body boxes detected', () => {
    const a = { x: 0, y: 0, vx: 0, vy: 0, size: 640 };
    const b = { x: 100, y: 0, vx: 0, vy: 0, size: 640 };
    const boxA = bodyPixelBox({ ...a, bottomPad: 0, hitBox });
    const boxB = bodyPixelBox({ ...b, bottomPad: 0, hitBox });
    expect(rectsOverlap(boxA, boxB)).toBe(true);
    const boxC = bodyPixelBox({ x: 400, y: 0, size: 640, bottomPad: 0, hitBox });
    expect(rectsOverlap(boxA, boxC)).toBe(false);
  });

  test('equal masses exchange normal velocities (near-elastic)', () => {
    const a: PetCollider = { x: 0, y: 0, vx: 100, vy: 0, size: 100 };
    const b: PetCollider = { x: 80, y: 0, vx: -100, vy: 0, size: 100 };
    const r = collidePet(a, b)!;
    expect(r.fvx).toBeLessThan(0);
    expect(r.hvx).toBeGreaterThan(0);
    expect(r.impactSpeed).toBeCloseTo(200, 3);
  });

  test('separating bodies are not collided', () => {
    const a: PetCollider = { x: 0, y: 0, vx: -100, vy: 0, size: 100 };
    const b: PetCollider = { x: 80, y: 0, vx: 100, vy: 0, size: 100 };
    expect(collidePet(a, b)).toBeNull();
  });
});
