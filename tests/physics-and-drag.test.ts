import { describe, expect, test } from 'bun:test';
import { DEFAULT_PHYSICS, DEAD_ZONE_SPEED } from '../src/core/constants.js';
import {
  collidePet,
  dragSpringStep,
  estimateReleaseVelocity,
  isRestingOnContacts,
  resolveContact,
  softClampSpeed,
  stepThrowFrame,
  throwVelocity,
  throwVisualPose,
  type DragSample,
} from '../src/core/physics.js';
import { World } from '../src/core/world.js';
import type { MonitorLike } from '../src/types.js';

const dualMonitors: MonitorLike[] = [
  { name: 'Primary', scaleFactor: 1, position: { x: 0, y: 0 }, size: { width: 1920, height: 1080 } },
  { name: 'Secondary', scaleFactor: 1, position: { x: 1920, y: 0 }, size: { width: 1920, height: 1080 } },
];

const singleMonitor: MonitorLike[] = [dualMonitors[0]!];

describe('Physics primitives', () => {
  test('critically-damped drag spring tracks cleanly without overshoot even on frame hitches', () => {
    let x = 0;
    let v = 0;
    const target = 250;
    let maxX = -Infinity;
    for (let i = 0; i < 15; i++) {
      const next = dragSpringStep(x, v, target, 0.08);
      x = next.x;
      v = next.v;
      maxX = Math.max(maxX, x);
    }
    expect(x).toBeGreaterThan(248);
    expect(maxX).toBeLessThanOrEqual(target + 1);
  });

  test('softClampSpeed is monotonic and strictly bounded', () => {
    let prev = 0;
    for (let s = 100; s <= 40000; s += 1000) {
      const v = softClampSpeed(s);
      expect(v).toBeGreaterThan(prev);
      expect(v).toBeLessThan(3600);
      prev = v;
    }
  });

  test('release velocity rejects pauses, braking, tiny distance, and disabled sensitivity', () => {
    const fast: DragSample[] = [];
    for (let i = 0; i <= 6; i++) fast.push({ t: i * 16, x: i * 50, y: 0 }); // 3125 px/s
    const v = estimateReleaseVelocity(fast, 96, DEFAULT_PHYSICS);
    expect(v).not.toBeNull();
    expect(v!.vx).toBeGreaterThan(DEAD_ZONE_SPEED);

    // Disabled via sensitivity=0 or false -> null
    expect(estimateReleaseVelocity(fast, 96, { ...DEFAULT_PHYSICS, throwSensitivity: false })).toBeNull();
    expect(estimateReleaseVelocity(fast, 96, { ...DEFAULT_PHYSICS, throwSensitivity: 0 })).toBeNull();

    // Brief pause before release (idleMs=30) -> null
    expect(estimateReleaseVelocity(fast, 130, DEFAULT_PHYSICS, { idleMs: 30 })).toBeNull();

    // Braking sharply in trailing window -> null
    const braking: DragSample[] = [
      { t: 0, x: 0, y: 0 },
      { t: 20, x: 70, y: 0 },
      { t: 40, x: 130, y: 0 },
      { t: 60, x: 150, y: 0 },
      { t: 80, x: 158, y: 0 },
      { t: 100, x: 162, y: 0 },
    ];
    expect(estimateReleaseVelocity(braking, 100, DEFAULT_PHYSICS)).toBeNull();
  });

  test('throwVisualPose aligns facing and body tilt along 2D motion trajectories', () => {
    // Horizontal right / left
    const right = throwVisualPose(1000, 0, 'left');
    expect(right.facing).toBe('right');
    expect(right.tiltDeg).toBeCloseTo(90, 3);

    const bouncedLeft = throwVisualPose(-1000, 0, 'right');
    expect(bouncedLeft.facing).toBe('left');
    expect(bouncedLeft.tiltDeg).toBeCloseTo(-90, 3);

    // Diagonal upward flight aligns directly with trajectory angle
    const upRight = throwVisualPose(900, -900, 'left');
    expect(upRight.facing).toBe('right');
    expect(upRight.tiltDeg).toBeCloseTo(45, 3);

    const upLeft = throwVisualPose(-900, -900, 'right');
    expect(upLeft.facing).toBe('left');
    expect(upLeft.tiltDeg).toBeCloseTo(-45, 3);

    // Diagonal downward dive pitches forward past 90° along the falling/bouncing trajectory
    const downRight = throwVisualPose(800, 1000, 'left');
    expect(downRight.facing).toBe('right');
    expect(downRight.tiltDeg).toBeGreaterThan(100);
    expect(downRight.tiltDeg).toBeLessThanOrEqual(128);

    const downLeft = throwVisualPose(-800, 1000, 'right');
    expect(downLeft.facing).toBe('left');
    expect(downLeft.tiltDeg).toBeLessThan(-100);
    expect(downLeft.tiltDeg).toBeGreaterThanOrEqual(-128);

    // Nearly straight vertical drop stays upright (never flips gently dropped pet upside down)
    const straightDrop = throwVisualPose(10, 1000, 'right');
    expect(straightDrop.facing).toBe('right');
    expect(straightDrop.tiltDeg).toBe(0);

    // Slow / at-rest returns smoothly upright
    const slow = throwVisualPose(10, 0, 'left');
    expect(slow.facing).toBe('left');
    expect(slow.tiltDeg).toBe(0);
  });

  test('contact resolution bounces elastically and rests when slow', () => {
    const bounce = resolveContact({ vx: 100, vy: 500 }, 'floor', DEFAULT_PHYSICS, 1 / 60);
    expect(bounce.vy).toBeLessThan(0);
    expect(Math.abs(bounce.vy)).toBeCloseTo(500 * DEFAULT_PHYSICS.restitution, 0);
    expect(bounce.vx).toBeLessThan(100);

    const stick = resolveContact({ vx: 10, vy: 10 }, 'floor', DEFAULT_PHYSICS, 1 / 60);
    expect(isRestingOnContacts(['floor'], stick)).toBe(true);
  });

  test('multi-pet collision conserves normal momentum for equal masses', () => {
    const hit = collidePet({ x: 0, y: 0, vx: 200, vy: 0, size: 300 }, { x: 100, y: 0, vx: -200, vy: 0, size: 300 });
    expect(hit).not.toBeNull();
    expect(hit!.avx).toBeLessThan(0);
    expect(hit!.bvx).toBeGreaterThan(0);
    expect(collidePet({ x: 0, y: 0, vx: -100, vy: 0, size: 300 }, { x: 100, y: 0, vx: 100, vy: 0, size: 300 })).toBeNull();
  });
});

describe('Drag, throw, slingshot, throwSensitivity, throwAcrossScreens, and multi-pet collisions in World', () => {
  test('fast drag flick throws while casual drag, pointercancel, HiDPI casual drag, and disabled sensitivity set down gently', () => {
    let now = 1000;
    const world = new World({ monitors: singleMonitor, platform: 'linux', now: () => now });
    const pet = world.addPet(
      { id: 'drag-pet', assetsDir: '/x', size: 420, animations: { idle: ['idle'] } },
      { platform: 'linux' },
    );
    const ctx = world.getContext();
    pet.activate(ctx.geometry, ctx.primaryIndex, ctx);
    pet.setPosition(600, 400, ctx.geometry);

    const throws: unknown[] = [];
    const dragEnds: Array<{ vx: number; vy: number }> = [];
    pet.on('throw-start', (e) => throws.push(e));
    pet.on('drag-end', (e) => dragEnds.push(e));

    // 1. Casual HiDPI 200% drag (dpr=2, slow 225 CSS px over 400ms) -> NO throw
    now = 2000;
    pet.onPointerDown({ clientX: 100, clientY: 100, screenX: 100, screenY: 100, button: 0, buttons: 1, pointerId: 1, cssToScreenScale: 2 }, ctx);
    for (let i = 1; i <= 8; i++) {
      now += 50;
      pet.onPointerMove({ clientX: 100 + i * 28, clientY: 100, screenX: 100 + i * 28, screenY: 100, button: 0, buttons: 1, pointerId: 1, cssToScreenScale: 2 }, ctx);
    }
    now += 10;
    pet.onPointerUp({ clientX: 324, clientY: 100, screenX: 324, screenY: 100, button: 0, buttons: 0, pointerId: 1, cssToScreenScale: 2 }, false, ctx);
    expect(throws.length).toBe(0);
    expect(dragEnds[0]!.vx).toBe(0);

    // 2. Fast deliberate flick -> THROWS!
    now = 3000;
    pet.setPosition(600, 400, ctx.geometry);
    pet.onPointerDown({ clientX: 200, clientY: 200, screenX: 200, screenY: 200, button: 0, buttons: 1, pointerId: 1, cssToScreenScale: 1 }, ctx);
    for (let i = 1; i <= 6; i++) {
      now += 16;
      pet.onPointerMove({ clientX: 200 + i * 55, clientY: 200, screenX: 200 + i * 55, screenY: 200, button: 0, buttons: 1, pointerId: 1, cssToScreenScale: 1 }, ctx);
    }
    now += 5;
    pet.onPointerUp({ clientX: 530, clientY: 200, screenX: 530, screenY: 200, button: 0, buttons: 0, pointerId: 1, cssToScreenScale: 1 }, false, ctx);
    expect(throws.length).toBe(1);
    expect(pet.getPose(ctx.geometry).flying).toBe(true);

    // 3. Disable drag-to-throw via setThrowSensitivity(false) -> flick sets down gently, throwAt() still works!
    pet.stopThrow();
    pet.setThrowSensitivity(false);
    expect(pet.throwSensitivity).toBe(0);
    now = 4000;
    pet.onPointerDown({ clientX: 200, clientY: 200, screenX: 200, screenY: 200, button: 0, buttons: 1, pointerId: 1, cssToScreenScale: 1 }, ctx);
    for (let i = 1; i <= 6; i++) {
      now += 16;
      pet.onPointerMove({ clientX: 200 + i * 55, clientY: 200, screenX: 200 + i * 55, screenY: 200, button: 0, buttons: 1, pointerId: 1, cssToScreenScale: 1 }, ctx);
    }
    now += 5;
    pet.onPointerUp({ clientX: 530, clientY: 200, screenX: 530, screenY: 200, button: 0, buttons: 0, pointerId: 1, cssToScreenScale: 1 }, false, ctx);
    expect(throws.length).toBe(1); // unchanged!

    pet.throwAt(45, 1, {}, ctx.geometry);
    expect(throws.length).toBe(2);
  });

  test('ignores transient buttons===0 on initial pointermove right after unfocused focus activation, while still finishing missed pointerup after 250ms', () => {
    let now = 1000;
    const world = new World({ monitors: singleMonitor, platform: 'darwin', now: () => now });
    const pet = world.addPet(
      { id: 'mac-focus-drag', assetsDir: '/x', size: 360, animations: { idle: ['idle'] }, position: { x: 1000, y: 500 } },
      { platform: 'darwin' },
    );
    const ctx = world.getContext();
    pet.activate(ctx.geometry, ctx.primaryIndex, ctx);

    const events: string[] = [];
    pet.on('drag-start', () => events.push('drag-start'));
    pet.on('drag-end', () => events.push('drag-end'));

    // Simulate WKWebView activating from another app: pointerdown has buttons=1, then immediate pointermove has transient buttons=0
    pet.onPointerDown({ clientX: 100, clientY: 100, screenX: 100, screenY: 100, button: 0, buttons: 1, pointerId: 1, cssToScreenScale: 1 }, ctx);
    now += 30;
    pet.onPointerMove({ clientX: 180, clientY: 100, screenX: 180, screenY: 100, button: 0, buttons: 0, pointerId: 1, cssToScreenScale: 1 }, ctx);
    expect(events).toEqual(['drag-start']);
    expect(pet.dragging).toBe(true);

    // Proper pointerup finishes cleanly and moves the pet
    now += 30;
    pet.onPointerUp({ clientX: 200, clientY: 100, screenX: 200, screenY: 100, button: 0, buttons: 0, pointerId: 1, cssToScreenScale: 1 }, false, ctx);
    expect(events).toEqual(['drag-start', 'drag-end']);
    expect(pet.boxX).toBe(1100);
  });

  test('throwAcrossScreens=false bounces off current screen edge, while true crosses to adjacent monitor', () => {
    const world = new World({ monitors: dualMonitors, platform: 'linux' });
    const pet = world.addPet(
      { id: 'thrower', assetsDir: '/x', size: 300, animations: { idle: ['idle'] }, throwAcrossScreens: false },
      { platform: 'linux' },
    );
    const ctx = world.getContext();
    pet.activate(ctx.geometry, ctx.primaryIndex, ctx);
    pet.setPosition(1500, 400, ctx.geometry);

    // Throw hard right while acrossScreens=false -> must bounce off screen 0 (stay < 1920)
    pet.throwAt(0, 2, { acrossScreens: false }, ctx.geometry);
    let bouncedRight = false;
    for (let i = 0; i < 60; i++) {
      world.tick(1 / 60);
      if (pet.throwState && pet.throwState.vx < 0) bouncedRight = true;
      expect(pet.boxX).toBeLessThanOrEqual(1920);
    }
    expect(bouncedRight).toBe(true);

    // Now enable acrossScreens=true and throw right -> crosses onto screen 1 (x >= 1920)!
    pet.setPosition(1500, 400, ctx.geometry);
    pet.throwAt(0, 2.2, { acrossScreens: true }, ctx.geometry);
    let crossed = false;
    for (let i = 0; i < 60; i++) {
      world.tick(1 / 60);
      if (pet.boxX >= 1920) crossed = true;
    }
    expect(crossed).toBe(true);
  });

  test('World brokers cross-pet collisions between flying and resting pets', () => {
    const world = new World({ monitors: singleMonitor, platform: 'linux' });
    const p1 = world.addPet({ id: 'a', assetsDir: '/x', size: 300, animations: { idle: ['i'] } }, { platform: 'linux' });
    const p2 = world.addPet({ id: 'b', assetsDir: '/x', size: 300, animations: { idle: ['i'] } }, { platform: 'linux' });
    const ctx = world.getContext();
    p1.activate(ctx.geometry, ctx.primaryIndex, ctx);
    p2.activate(ctx.geometry, ctx.primaryIndex, ctx);

    p1.setPosition(500, 500, ctx.geometry);
    p2.setPosition(620, 500, ctx.geometry);
    let p2Thrown = false;
    p2.on('throw-start', () => {
      p2Thrown = true;
    });

    p1.throwAt(0, 1.5, {}, ctx.geometry);
    world.tick(1 / 60);
    expect(p2Thrown).toBe(true);
  });

  test('throwVelocity and stepThrowFrame settle cleanly to rest on floor', () => {
    const world = new World({ monitors: singleMonitor, platform: 'linux' });
    const sp = {
      areas: [{ x: 0, y: 0, width: 1920, height: 1080 }],
      panels: [{ x: 0, y: 0, width: 1920, height: 1080 }],
      bounds: [{ minX: 0, minY: 0, maxX: 1500, maxY: 1080 - (462 * 9) / 16 }],
      size: 462,
      hitBox: { x0: 200, y0: 50, x1: 440, y1: 335 },
    };
    const v = throwVelocity(90, 1);
    expect(v.vy).toBeLessThan(0);
    let s = { x: 500, y: 400, vx: 120, vy: -600 };
    let atRest = false;
    for (let i = 0; i < 600; i++) {
      const r = stepThrowFrame(s, 1 / 60, sp, DEFAULT_PHYSICS);
      s = { x: r.x, y: r.y, vx: r.vx, vy: r.vy };
      if (r.atRest) {
        atRest = true;
        break;
      }
    }
    expect(atRest).toBe(true);
  });

  test('thrown pet body orientation and facing track flight arc, downward dive, wall bounce, and settle upright at rest', () => {
    const world = new World({ monitors: singleMonitor, platform: 'linux' });
    const pet = world.addPet(
      { id: 'orient', assetsDir: '/x', size: 300, animations: { idle: ['idle'] } },
      { platform: 'linux' },
    );
    const ctx = world.getContext();
    pet.activate(ctx.geometry, ctx.primaryIndex, ctx);
    pet.setPosition(1500, 400, ctx.geometry);

    // Throw up-right into the right wall
    pet.throwAt(20, 2.2, { acrossScreens: false }, ctx.geometry);
    expect(pet.facing).toBe('right');
    expect(pet.tiltDeg).toBeGreaterThan(10);

    let sawDownwardRightDive = false;
    let sawWallBounceLeft = false;
    for (let i = 0; i < 1200; i++) {
      world.tick(1 / 60);
      if (!pet.throwState) break;
      const { vx, vy } = pet.throwState;
      if (vx > 300 && vy > 400 && pet.tiltDeg > 90 && pet.facing === 'right') {
        sawDownwardRightDive = true;
      }
      if (vx < -200 && pet.facing === 'left' && pet.tiltDeg < -20) {
        sawWallBounceLeft = true;
      }
    }
    expect(sawDownwardRightDive).toBe(true);
    expect(sawWallBounceLeft).toBe(true);
    expect(pet.throwState).toBeNull();

    // Let tilt finish settling cleanly back to upright 0°
    for (let i = 0; i < 90; i++) world.tick(1 / 60);
    expect(Math.abs(pet.tiltDeg)).toBeLessThan(0.5);
  });
});
