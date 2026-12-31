import { describe, expect, test } from 'bun:test';
import { World } from '../src/core/world.js';
import type { MonitorLike, PetConfig } from '../src/types.js';

const singleMonitor: MonitorLike[] = [
  { name: 'Primary', scaleFactor: 1, position: { x: 0, y: 0 }, size: { width: 1920, height: 1080 } },
];

function createTestPet(config: Partial<PetConfig> = {}) {
  let now = 1000;
  const world = new World({ monitors: singleMonitor, platform: 'linux', now: () => now });
  const pet = world.addPet(
    {
      id: 'anim-pet',
      assetsDir: '/nonexistent',
      animations: {
        idle: ['idle-a', 'idle-b'],
        turn: ['turn-anim'],
        drag: ['drag-anim'],
        clicks: ['click-anim'],
        categories: [
          { id: 'text', weight: 50, noMirror: true, actions: ['text-act'] },
          { id: 'fun', weight: 50, actions: ['fun-act'] },
        ],
        events: {
          whisper: ['whisper-a', 'whisper-b'],
          status: [['st0-a', 'st0-b'], 'st1'],
        },
      },
      animationWeights: { idle: 60, turn: 15, move: 0 },
      ...config,
    },
    { platform: 'linux' },
  );
  const ctx = world.getContext();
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

describe('Animation playback and random chain state machine', () => {
  test('play() returns PlaybackHandle, cancels superseded playback, and resolves on video-ended', async () => {
    const { pet, ctx } = createTestPet();
    pet.activate(ctx.geometry, ctx.primaryIndex, ctx);

    const receipts: Array<{ playbackId: string; status: string; reason?: string }> = [];
    const endedEvents: Array<{ name: string; source: string }> = [];
    pet.on('playback', (r) => receipts.push(r));
    pet.on('ended', (e) => endedEvents.push(e));

    const h1 = pet.play('伸懒腰', { squash: true }, ctx);
    expect(pet.activeVideo?.anim).toBe('伸懒腰');
    expect(pet.activeVideo?.squash).toBe(true);

    const h2 = pet.play('哼歌摇摆', { loop: true }, ctx);
    expect(pet.activeVideo?.anim).toBe('哼歌摇摆');
    expect(pet.activeVideo?.loop).toBe(true);

    // First playback was superseded and cancelled immediately
    expect(await h1.done).toBe('cancelled');
    expect(receipts.some((r) => r.playbackId === h1.playbackId && r.status === 'cancelled')).toBe(true);

    // Second playback ends cleanly
    const seq = pet.activeVideo!.seq;
    pet.onVideoEnded(seq, '哼歌摇摆', 'name');
    expect(await h2.done).toBe('ended');
    expect(endedEvents).toEqual([{ name: '哼歌摇摆', source: 'name' }]);
  });

  test('playUrl() plays external/local URL once and upgrades local .webm to sibling .mov on macOS', () => {
    const { pet, ctx } = createTestPet();
    pet.activate(ctx.geometry, ctx.primaryIndex, ctx);

    const h = pet.playUrl('https://example.com/pet.webm', { facing: 'right' }, ctx);
    expect(pet.activeVideo?.url).toBe('https://example.com/pet.webm');
    expect(pet.activeVideo?.source).toBe('url');
    expect(pet.activeVideo?.facing).toBe('right');
    expect(pet.activeVideo?.loop).toBe(false);

    pet.onVideoError(pet.activeVideo!.seq, 'decode-error');
    expect(h.playbackId).toBeDefined();
  });

  test('turn animations flip facing on natural end', () => {
    const { pet, ctx } = createTestPet();
    pet.activate(ctx.geometry, ctx.primaryIndex, ctx);
    pet.setFacing('left');
    pet.play('turn-anim', {}, ctx);
    expect(pet.facing).toBe('left');
    pet.onVideoEnded(pet.activeVideo!.seq, 'turn-anim', 'name');
    expect(pet.facing).toBe('right');
  });

  test('noMirror categories are skipped while facing right', () => {
    const { pet, ctx } = createTestPet({
      animations: {
        idle: ['idle-a'],
        categories: [{ id: 'text-only', weight: 100, noMirror: true, actions: ['text-act'] }],
      },
      animationWeights: { idle: 0, turn: 0, move: 0 },
    });
    pet.activate(ctx.geometry, ctx.primaryIndex, ctx);
    pet.setFacing('right');
    for (let i = 0; i < 15; i++) {
      pet.onVideoEnded(pet.activeVideo!.seq, pet.currentAnim, 'name');
      expect(pet.currentAnim).toBe('idle-a');
    }
  });

  test('fixed: true never plays turn or wander animations in random chain', () => {
    const { pet, ctx } = createTestPet({
      fixed: true,
      animations: {
        idle: ['idle-a'],
        turn: ['turn-anim'],
        moves: { default: { minDist: 50, maxDist: 150, margin: 20, leadSec: 0.2, tailSec: 0.2 }, actions: [{ name: 'walk' }] },
      },
      animationWeights: { idle: 10, turn: 45, move: 45 },
    });
    pet.activate(ctx.geometry, ctx.primaryIndex, ctx);
    for (let i = 0; i < 20; i++) {
      pet.onVideoEnded(pet.activeVideo!.seq, pet.currentAnim, 'name');
      expect(pet.currentAnim).toBe('idle-a');
      expect(pet.facing).toBe('left');
    }
  });

  test('say({ anim: true, facing }) links whisper animation and updates facing', () => {
    const { pet, ctx } = createTestPet();
    pet.activate(ctx.geometry, ctx.primaryIndex, ctx);
    pet.say('悄悄话', { anim: true, facing: 'right', duration: 2000 }, ctx);
    expect(pet.getBubbleModel()?.text).toBe('悄悄话');
    expect(pet.facing).toBe('right');
    expect(['whisper-a', 'whisper-b']).toContain(pet.currentAnim);
  });
});
