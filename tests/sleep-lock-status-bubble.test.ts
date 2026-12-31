import { describe, expect, test } from 'bun:test';
import { TERMINAL_BUBBLE_DURATION_MS } from '../src/core/constants.js';
import { World } from '../src/core/world.js';
import type { MonitorLike, PetConfig } from '../src/types.js';

const singleMonitor: MonitorLike[] = [
  { name: 'Primary', scaleFactor: 1, position: { x: 0, y: 0 }, size: { width: 1920, height: 1080 } },
];

function createEnv(config: Partial<PetConfig> = {}) {
  let now = 5000;
  const world = new World({ monitors: singleMonitor, platform: 'linux', now: () => now });
  const pet = world.addPet(
    {
      id: 'state-pet',
      assetsDir: '/nonexistent',
      animations: {
        idle: ['idle-1', 'idle-2'],
        clicks: ['click-1'],
        events: {
          status: [['st0-a', 'st0-b'], 'st1', ['st2-a', 'st2-b']],
        },
        sleep: [
          { start: ['sleep-start-1'], loop: ['sleep-loop-1'], end: ['sleep-end-1'] },
          { start: ['sleep-start-2'], loop: ['sleep-loop-2'], end: ['sleep-end-2'] },
        ],
      },
      sleepTexts: {
        start: ['好困……'],
        end: ['醒啦~'],
        refuse: ['别吵我睡觉……'],
      },
      ...config,
    },
    { platform: 'linux' },
  );
  const ctx = world.getContext();
  pet.activate(ctx.geometry, ctx.primaryIndex, ctx);
  return {
    world,
    pet,
    ctx,
    setNow(v: number) {
      now = v;
    },
    advance(ms: number) {
      now += ms;
    },
  };
}

describe('Sleep state machine', () => {
  test('returns no-sleep-animations when sleep pool is absent', () => {
    const { pet, ctx } = createEnv({ animations: { idle: ['idle'] } });
    expect(pet.sleep(ctx)).toEqual({ ok: false, reason: 'no-sleep-animations' });
  });

  test('runs start -> loop -> end -> idle cycle and refuses play() while asleep', async () => {
    const { pet, ctx } = createEnv();
    const events: string[] = [];
    pet.on('sleep-started', () => events.push('sleep-started'));
    pet.on('sleep-ended', () => events.push('sleep-ended'));

    expect(pet.sleep(ctx)).toEqual({ ok: true });
    expect(pet.sleeping).toBe(true);
    expect(pet.currentAnim.startsWith('sleep-start-')).toBe(true);
    expect(pet.getBubbleModel()?.text).toBe('好困……');
    expect(events).toEqual(['sleep-started']);

    // Calling sleep again returns already-sleeping
    expect(pet.sleep(ctx)).toEqual({ ok: false, reason: 'already-sleeping' });

    // Calling play while asleep refuses with refuse bubble and cancelled receipt
    const pb = pet.play('click-1', {}, ctx);
    expect(await pb.done).toBe('cancelled');
    expect(pet.getBubbleModel()?.text).toBe('别吵我睡觉……');

    // Finish start -> transitions to matching loop (loop: true)
    const chosenStart = pet.currentAnim;
    const suffix = chosenStart.slice('sleep-start-'.length);
    pet.onVideoEnded(pet.activeVideo!.seq, chosenStart, 'name');
    expect(pet.currentAnim).toBe(`sleep-loop-${suffix}`);
    expect(pet.activeVideo?.loop).toBe(true);

    // wake() transitions to matching end clip
    pet.wake();
    expect(pet.currentAnim).toBe(`sleep-end-${suffix}`);
    pet.onVideoEnded(pet.activeVideo!.seq, `sleep-end-${suffix}`, 'name');
    expect(pet.sleeping).toBe(false);
    expect(events).toEqual(['sleep-started', 'sleep-ended']);
  });

  test('clicking a sleeping pet wakes it and emits click with woke: true', () => {
    const { pet, ctx } = createEnv();
    const clicks: Array<{ woke: boolean }> = [];
    const sleepReqs: Array<{ action: 'sleep' | 'wake' }> = [];
    pet.on('click', (e) => clicks.push(e));
    pet.on('sleep-request', (e) => sleepReqs.push(e));

    pet.sleep(ctx);
    pet.onClick(100, 100, 0, ctx);
    expect(pet.sleeping).toBe(false);
    expect(clicks).toEqual([{ x: 100, y: 100, button: 0, woke: true }]);
    expect(sleepReqs).toEqual([{ action: 'wake' }]);
  });
});

describe('Exclusive lock model', () => {
  test('acquireLock freezes chain, supports renew/release/TTL expiry, and user drag triggers takeover', () => {
    const { pet, world, ctx, advance } = createEnv();
    const released: Array<{ id: string; reason: string }> = [];
    pet.on('lock-released', (e) => released.push(e));

    const lock = pet.acquireLock({ ttl: 2000 }, ctx);
    expect(lock.active).toBe(true);
    expect(pet.isLocked(ctx)).toBe(true);
    expect(pet.sleep(ctx)).toEqual({ ok: false, reason: 'locked' });

    // Renew extends expiry
    const ext = lock.renew(5000);
    expect(ext).toBe(10000);

    // User dragging the pet takes over the lock immediately!
    pet.onPointerDown(
      { clientX: 100, clientY: 100, screenX: 100, screenY: 100, button: 0, buttons: 1, pointerId: 1, cssToScreenScale: 1 },
      ctx,
    );
    expect(pet.isLocked(ctx)).toBe(false);
    expect(released).toEqual([{ id: lock.id, reason: 'takeover' }]);
    pet.onPointerUp(null, true, ctx);

    // Lock TTL auto-expires on world tick
    const lock2 = pet.acquireLock({ ttl: 3000 }, ctx);
    advance(3500);
    world.tick(0.016);
    expect(lock2.active).toBe(false);
    expect(pet.isLocked(ctx)).toBe(false);
    expect(released[1]).toEqual({ id: lock2.id, reason: 'expired' });
  });

  test('acquireLock wakes a sleeping pet first', () => {
    const { pet, ctx } = createEnv();
    pet.sleep(ctx);
    expect(pet.sleeping).toBe(true);
    const lock = pet.acquireLock({ ttl: 5000 }, ctx);
    expect(pet.sleeping).toBe(false);
    expect(lock.active).toBe(true);
    lock.release();
    expect(pet.isLocked(ctx)).toBe(false);
  });
});

describe('Status linkage and speech bubble priority', () => {
  test('setStatus clamps out-of-bounds level to last slot and rotates multi-candidate slots', () => {
    const { pet, ctx } = createEnv();
    pet.setStatus(1, '干活中', {}, ctx);
    expect(pet.currentAnim).toBe('st1');
    expect(pet.getBubbleModel()?.text).toBe('干活中');

    // Out-of-bounds level (99) clamps to last status slot (index 2: ['st2-a', 'st2-b'])
    pet.setStatus(99, '最后一档', {}, ctx);
    expect(['st2-a', 'st2-b']).toContain(pet.currentAnim);
    const first = pet.currentAnim;
    pet.onVideoEnded(pet.activeVideo!.seq, first, 'name');
    expect(['st2-a', 'st2-b']).toContain(pet.currentAnim);
    expect(pet.currentAnim).not.toBe(first);

    pet.clearStatus();
    expect(pet.getBubbleModel()).toBeNull();
  });

  test('terminal status bubble (10s) has priority over say() and expires cleanly', () => {
    const { pet, world, ctx, advance } = createEnv();
    pet.say('普通气泡', { duration: 3000 }, ctx);
    expect(pet.getBubbleModel()?.text).toBe('普通气泡');

    // Terminal status overrides say() and stays visible for 10s
    pet.setStatus(1, '完成！', { terminal: true }, ctx);
    expect(pet.getBubbleModel()?.text).toBe('完成！');

    // New say() cannot displace active terminal bubble
    pet.say('插队消息', { duration: 20_000 }, ctx);
    expect(pet.getBubbleModel()?.text).toBe('完成！');

    // Advance past 10s -> terminal bubble expires -> pending say() resumes until its own expiry!
    advance(TERMINAL_BUBBLE_DURATION_MS + 50);
    world.tick(0.016);
    expect(pet.getBubbleModel()?.text).toBe('插队消息');

    // Advance past say() expiry -> bubble disappears
    advance(25_000);
    world.tick(0.016);
    expect(pet.getBubbleModel()).toBeNull();

    // clearBubble hides immediately
    pet.say('你好', { duration: 5000 }, ctx);
    expect(pet.getBubbleModel()?.text).toBe('你好');
    pet.clearBubble();
    expect(pet.getBubbleModel()).toBeNull();
  });
});
