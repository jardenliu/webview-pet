/**
 * Pure selection & weighted random-chain logic.
 */
import type { CategoryPool, EventSlot, PetAnimations, SleepSet } from '../types.js';

export function pick<T>(pool: readonly T[], exclude?: T): T {
  if (pool.length === 0) {
    throw new RangeError('Cannot pick from an empty pool');
  }
  const entries = exclude !== undefined ? pool.filter((n) => n !== exclude) : pool;
  const src = entries.length > 0 ? entries : pool;
  return src[Math.floor(Math.random() * src.length)]!;
}

export function randomBetween(min: number, max: number): number {
  return Math.floor(min + Math.random() * (max - min));
}

export function pickSleepSet(sets: readonly SleepSet[]): SleepSet | null {
  if (sets.length === 0) return null;
  return sets[Math.floor(Math.random() * sets.length)]!;
}

export function pickSlot(slot: EventSlot, exclude?: string): string {
  if (typeof slot === 'string') return slot;
  if (slot.length === 0) return '';
  const entries = exclude === undefined ? slot : slot.filter((n) => n !== exclude);
  const src = entries.length > 0 ? entries : slot;
  return src[Math.floor(Math.random() * src.length)]!;
}

export function slotIncludes(slot: EventSlot, anim: string): boolean {
  return typeof slot === 'string' ? slot === anim : slot.includes(anim);
}

export function poolIncludes(pool: readonly EventSlot[], anim: string): boolean {
  return pool.some((slot) => slotIncludes(slot, anim));
}

export function isEventAnim(events: Readonly<PetAnimations['events']> | undefined, anim: string): boolean {
  if (!events) return false;
  return Object.values(events).some((pool) => Array.isArray(pool) && poolIncludes(pool, anim));
}

export function nextStatusAnim(pool: readonly EventSlot[], current: string): string | null {
  const idx = pool.findIndex((slot) => slotIncludes(slot, current));
  if (idx === -1) return null;
  const slot = pool[idx]!;
  if (!Array.isArray(slot) || slot.length <= 1) return null;
  return pickSlot(slot, current);
}

export function pickWeightedCategory(categories: readonly CategoryPool[], facing: string): CategoryPool | null {
  const cats = categories.filter((c) => c.actions.length > 0);
  if (cats.length === 0) return null;
  const eligible = cats.filter((c) => !(c.noMirror && facing === 'right'));
  if (eligible.length === 0) return null;
  const totalW = eligible.reduce((s, c) => s + Math.max(0, c.weight), 0) || 1;
  let t = Math.random() * totalW;
  for (const c of eligible) {
    t -= Math.max(0, c.weight);
    if (t <= 0) return c;
  }
  return eligible[eligible.length - 1]!;
}

export type RollKind = 'idle' | 'turn' | 'move' | 'action';

export interface RollOptions {
  fixed?: boolean;
}

export function rollKind(
  roll: number,
  w: { idle: number; turn: number; move: number },
  opts?: RollOptions,
): RollKind {
  const idle = Math.max(0, w.idle);
  const turn = opts?.fixed ? 0 : Math.max(0, w.turn);
  const move = opts?.fixed ? 0 : Math.max(0, w.move);
  if (roll < idle / 100) return 'idle';
  if (roll < (idle + turn) / 100) return 'turn';
  if (roll < (idle + turn + move) / 100) return 'move';
  return 'action';
}

export function pickCategoryAction(
  categories: readonly CategoryPool[],
  idlePool: readonly string[],
  facing: string,
  current: string,
): { id: string; name: string } {
  const cat = pickWeightedCategory(categories, facing);
  if (!cat) {
    return { id: 'FALLBACK', name: idlePool.length > 0 ? pick(idlePool, current) : '' };
  }
  return { id: cat.id, name: pick(cat.actions, current) };
}
