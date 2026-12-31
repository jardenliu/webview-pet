/**
 * Pet — public per-pet controller exposing the complete function API.
 *
 * Thin facade over the authoritative `PetEngine` in `World`: every getter and
 * command acts synchronously on real engine state with zero split-brain lag.
 */
import type { PetEngine } from '../core/pet-engine.js';
import type { World } from '../core/world.js';
import type {
  ClickThroughMode,
  LockHandle,
  MenuItemSpec,
  MonitorLike,
  MoveToOptions,
  PetConfig,
  PetEventMap,
  PlayOptions,
  PlaybackHandle,
  Pose,
  SayOptions,
  SetSizeOptions,
  SleepResult,
  StatusOptions,
  ThrowAtOptions,
  ThrowSensitivity,
} from '../types.js';

export type {
  SayOptions,
  PlayOptions,
  PlaybackHandle,
  LockHandle,
  MoveToOptions,
  ThrowAtOptions,
  SetSizeOptions,
  StatusOptions,
  SleepResult,
  PetEventMap,
};

export class Pet {
  readonly id: string;
  readonly name: string;
  readonly config: PetConfig;

  /** @internal */
  readonly engine: PetEngine;
  /** @internal */
  private readonly world: World;
  /** @internal */
  private readonly onDisposeCallback?: (pet: Pet) => void;

  constructor(engine: PetEngine, world: World, onDisposeCallback?: (pet: Pet) => void) {
    this.engine = engine;
    this.world = world;
    this.onDisposeCallback = onDisposeCallback;
    this.id = engine.id;
    this.name = engine.name;
    this.config = engine.config;
  }

  // ── Events ─────────────────────────────────────────────────────────────────

  on<K extends keyof PetEventMap>(event: K, listener: (...args: PetEventMap[K]) => void): this {
    this.engine.on(event, listener);
    return this;
  }

  once<K extends keyof PetEventMap>(event: K, listener: (...args: PetEventMap[K]) => void): this {
    this.engine.once(event, listener);
    return this;
  }

  off<K extends keyof PetEventMap>(event: K, listener: (...args: PetEventMap[K]) => void): this {
    this.engine.off(event, listener);
    return this;
  }

  // ── Speech ─────────────────────────────────────────────────────────────────

  /** Show a speech bubble above the pet. */
  say(text: string, options: SayOptions = {}): void {
    this.engine.say(text, options, this.world.getContext());
  }

  /** Hide the current speech bubble. */
  clearBubble(): void {
    this.engine.clearBubble();
  }

  // ── Playback ───────────────────────────────────────────────────────────────

  /** Play a named animation from the pool (or external URL via `url`). */
  play(name: string, options: PlayOptions & { url?: string } = {}): PlaybackHandle {
    return this.engine.play(name, options, this.world.getContext());
  }

  /** Play an external animation URL (webm / mov) or local animation file once. */
  playUrl(url: string, options: Omit<PlayOptions, 'loop'> = {}): PlaybackHandle {
    return this.engine.playUrl(url, options, this.world.getContext());
  }

  // ── Movement & Throw ───────────────────────────────────────────────────────

  /** Move the pet center to normalized desktop coordinates (0..1 across the monitor hull). */
  moveTo(x: number, y: number, options: MoveToOptions = {}): void {
    this.engine.moveTo(x, y, options, this.world.getGeometry());
  }

  /** Throw the pet: `angle` in degrees (0 = right, CCW positive), `power` ×1 ≈ 1200 px/s. */
  throwAt(angle: number, power = 1, options: ThrowAtOptions = {}): void {
    this.engine.throwAt(angle, power, options, this.world.getGeometry());
  }

  /** Allow or disallow throwing this pet across monitor boundaries at runtime. */
  setThrowAcrossScreens(enabled: boolean): void {
    this.engine.setThrowAcrossScreens(enabled);
  }

  /** Whether throwing this pet can cross monitor boundaries. */
  getThrowAcrossScreens(): boolean {
    return this.engine.throwAcrossScreens;
  }

  /** Adjust drag-to-throw sensitivity at runtime (`false` / `0` disables drag-to-throw). */
  setThrowSensitivity(sensitivity: ThrowSensitivity): void {
    this.engine.setThrowSensitivity(sensitivity);
  }

  /** Current normalized drag-to-throw sensitivity (`0` = disabled, `> 0` = enabled). */
  getThrowSensitivity(): number {
    return this.engine.throwSensitivity;
  }

  /** Return to the configured home position (corner placement). */
  goHome(): void {
    this.engine.goHome(this.world.getGeometry(), this.world.getPrimaryIndex());
  }

  /** Move the pet box top-left to an absolute screen-pixel position. */
  setPosition(x: number, y: number): void {
    this.engine.setPosition(x, y, this.world.getGeometry());
  }

  /** Resize the pet animation canvas width in px (height follows 16:9). */
  setSize(size: number, options: SetSizeOptions = {}): void {
    this.engine.setSize(size, options, this.world.getGeometry(), this.world.getPrimaryIndex());
  }

  /** Current configured pet canvas width in px (default 462). */
  getSize(): number {
    return this.engine.size;
  }

  /** Current pose: normalized position + facing + state flags. */
  getPose(): Pose {
    return this.engine.getPose(this.world.getGeometry());
  }

  // ── Visibility & Interaction ───────────────────────────────────────────────

  show(): void {
    this.engine.show();
  }

  hide(): void {
    this.engine.hide();
  }

  /** Set the click-through policy for this pet window at runtime. */
  setClickThrough(mode: ClickThroughMode): void {
    this.engine.setClickThrough(mode);
  }

  /** Current click-through policy for this pet window. */
  getClickThrough(): ClickThroughMode {
    return this.engine.clickThrough;
  }

  /** Trigger Q-bounce squash-and-stretch feedback. */
  squash(amount = 0.55): void {
    this.engine.squash(amount);
  }

  /** Force the click feedback sound (when enabled in config). */
  playClickSound(): void {
    this.engine.playClickSound(this.world.getContext());
  }

  // ── Sleep ──────────────────────────────────────────────────────────────────

  /** Put the pet to sleep using a random complete sleep set. */
  sleep(): SleepResult {
    return this.engine.sleep(this.world.getContext());
  }

  /** Wake the pet (idempotent). */
  wake(): void {
    this.engine.wake();
  }

  /** Whether the pet is currently asleep. */
  isSleeping(): boolean {
    return this.engine.sleeping;
  }

  // ── Exclusive Locks ────────────────────────────────────────────────────────

  /** Acquire an exclusive lock (freezes random chain; user drag takes it over immediately). */
  acquireLock(options: { ttl?: number } = {}): LockHandle {
    return this.engine.acquireLock(options, this.world.getContext());
  }

  /** Release the current lock if any. */
  releaseLock(): void {
    this.engine.releaseLock();
  }

  /** Whether a lock is currently active. */
  isLocked(): boolean {
    return this.engine.isLocked(this.world.getContext());
  }

  // ── Status Linkage ─────────────────────────────────────────────────────────

  /** Set an external status level (indexes `animations.events.status`, clamping to last on out-of-bounds). */
  setStatus(level: number, text?: string, options: StatusOptions = {}): void {
    this.engine.setStatus(level, text, options, this.world.getContext());
  }

  /** Clear the status and return to the random chain. */
  clearStatus(): void {
    this.engine.clearStatus();
  }

  // ── Context Menus ──────────────────────────────────────────────────────────

  /** Replace all context-menu items (empty by default). */
  setMenuItems(items: MenuItemSpec[]): void {
    this.engine.setMenuItems(items);
  }

  /** Add or replace one context-menu item by id. */
  addMenuItem(item: MenuItemSpec): void {
    this.engine.addMenuItem(item);
  }

  /** Remove one context-menu item by id. */
  removeMenuItem(id: string): void {
    this.engine.removeMenuItem(id);
  }

  /** Current configured context-menu items (defensive copy). */
  getMenuItems(): MenuItemSpec[] {
    return this.engine.getMenuItems();
  }

  // ── Geometry & Lifecycle ───────────────────────────────────────────────────

  /** Recompute geometry after monitor topology changed. */
  refreshGeometry(monitors: MonitorLike[], primaryIndex = 0): void {
    this.world.setMonitors(monitors, primaryIndex);
  }

  /** Alias for `refreshGeometry`. */
  updateMonitors(monitors: MonitorLike[], primaryIndex = 0): void {
    this.refreshGeometry(monitors, primaryIndex);
  }

  /** Destroy this pet and release all resources. */
  dispose(): void {
    if (this.engine.isDisposed()) return;
    this.onDisposeCallback?.(this);
    this.world.removePet(this.id);
  }
}
