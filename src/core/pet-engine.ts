/**
 * PetEngine — the single authoritative domain state machine and simulation for
 * one desktop pet. Runs completely free of DOM and native GUI calls.
 */
import {
  BUBBLE_DURATION_MS,
  CLICK_SOUND_MS,
  CANVAS_H,
  CANVAS_W,
  DEAD_ZONE_SPEED,
  DEFAULT_BUBBLE_MAX_WIDTH_RATIO,
  DEFAULT_HIT_BOX,
  DEFAULT_HOVER_RELEASE_MS,
  DEFAULT_LOCK_TTL_MS,
  DEFAULT_PET_SIZE,
  DEFAULT_PHYSICS,
  DEFAULT_THROW_SENSITIVITY,
  DRAG_THRESHOLD,
  MAX_THROW_SPEED,
  MIN_LOCK_TTL_MS,
  MIN_SPAN_MS,
  MIN_THROW_DRAG_DIST,
  PET_SIZE_REF,
  RECENT_VELOCITY_WINDOW_MS,
  RELEASE_IDLE_MS,
  RELEASE_STALE_MS,
  RELEASE_WINDOW_MS,
  SLEEP_REFUSE_MS,
  SLINGSHOT_DOUBLE_MS,
  SLINGSHOT_MAX_CLICK_MS,
  SLINGSHOT_MIN_PULL_RATIO,
  SQ_HARD_SPEED,
  SQ_MAX_SQUASH,
  SQ_SOFT_SPEED,
  SQ_SQUASH,
  TERMINAL_BUBBLE_DURATION_MS,
} from './constants.js';
import {
  anchorCornerPosition,
  clampBoxToRegion,
  clampPointToRegion,
  computeCanvasAllowances,
  computeHomePosition,
  computePetBodyRect,
  computePetCanvasHeight,
  rectAtPoint,
  resolveRect,
} from './math.js';
import { buildMenuNodeTree, cloneMenuItem, cloneMenuItems, normalizeMenuNodesForDisplay } from './menu-tree.js';
import {
  buildAnimationUrl,
  buildAnimationAssetMap,
  collectAnimationNames,
  defaultVideoExtension,
  hasVideoExtension,
  isMacPlatform,
  preferredVideoExtensions,
  preferredVideoFormat,
  stripVideoExtension,
  type VideoExt,
} from './media.js';
import {
  isEventAnim,
  nextStatusAnim,
  pick,
  pickCategoryAction,
  pickSleepSet,
  pickSlot,
  randomBetween,
  rollKind,
} from './pickers.js';
import {
  createThrowSpace,
  dragSpringStep,
  estimateReleaseVelocity,
  landingSquash,
  moveSpringStep,
  normalizeThrowSensitivity,
  pullAngle,
  screenOfBox,
  slingshotPower,
  slingshotVelocity,
  softClampSpeed,
  stepThrowFrame,
  throwVelocity,
  throwVisualPose,
  trimTrail,
  type DragSample,
  type ThrowSpace,
  type ThrowState,
} from './physics.js';
import type {
  AnimationFormat,
  AnimationWeights,
  BubbleConfig,
  BubbleViewModel,
  ClickThroughMode,
  DisplayGeometry,
  Facing,
  HitBox,
  LocalBounds,
  LockHandle,
  MenuItemSpec,
  MenuNode,
  MovePayload,
  MoveToOptions,
  PetConfig,
  PetEventMap,
  PetVisualState,
  PhysicsParams,
  PlayOptions,
  PlaybackHandle,
  PlaybackReceipt,
  Pose,
  Rect,
  SayOptions,
  SetSizeOptions,
  SleepPayload,
  SleepResult,
  SleepTexts,
  StatusOptions,
  ThrowAtOptions,
  ThrowSensitivity,
  VideoPlaybackState,
} from '../types.js';

export interface PetEngineDefaults {
  physics?: Partial<PhysicsParams>;
  throwAcrossScreens?: boolean;
  throwSensitivity?: ThrowSensitivity;
  clickThrough?: ClickThroughMode;
  menu?: MenuItemSpec[];
  alwaysOnTop?: boolean;
  visibleOnAllWorkspaces?: boolean;
  showInFullscreen?: boolean;
  topmostWatchdog?: boolean | number;
  platform?: string;
  now?: () => number;
  reduceMotion?: boolean;
}

export interface PetEngineContext {
  geometry: DisplayGeometry;
  primaryIndex: number;
  now: () => number;
  reduceMotion: boolean;
}

type EngineEventListener<K extends keyof PetEventMap> = (...args: PetEventMap[K]) => void;

interface ActivePlaybackRecord {
  playbackId: string;
  status: PlaybackReceipt['status'];
  reason?: string;
  resolve: (s: PlaybackReceipt['status']) => void;
}

interface SayState {
  text: string;
  image?: string;
  expiresAt: number | null;
}

interface DragSession {
  active: boolean;
  dragging: boolean;
  hadMenuOpen: boolean;
  sxCss: number;
  syCss: number;
  sxScreen: number;
  syScreen: number;
  cssToScreenScale: number;
  petX: number;
  petY: number;
  pressT: number;
  lastMoveT: number;
  lastMoveXCss: number;
  lastMoveYCss: number;
  sling: boolean;
  anchorX: number;
  anchorY: number;
}

interface WanderPlan {
  startX: number;
  startY: number;
  targetX: number;
  leadSec: number;
  tailSec: number;
  durationSec: number;
  elapsedSec: number;
  playing: boolean;
  animName: string;
}

interface ProgramMoveState {
  mode: 'line' | 'spring';
  fromX: number;
  fromY: number;
  curX: number;
  curY: number;
  targetX: number;
  targetY: number;
  elapsedMs: number;
  durationMs: number;
  vx: number;
  vy: number;
}

export interface PointerInput {
  clientX: number;
  clientY: number;
  screenX: number;
  screenY: number;
  button: number;
  buttons: number;
  pointerId: number;
  /** Ratio converting viewport CSS pixels to screen coordinate units (`stage.width / innerWidth`). */
  cssToScreenScale: number;
}

const DEFAULT_WEIGHTS: AnimationWeights = { idle: 60, turn: 15, move: 10 };

export class PetEngine {
  readonly id: string;
  readonly name: string;
  readonly config: PetConfig;
  readonly platform: string;
  readonly animationFormat: AnimationFormat;
  readonly preferredFormat: 'mov' | 'webm';
  readonly defaultExt: VideoExt;
  readonly assetMap: Readonly<Record<string, string>>;
  readonly assetBase = 'anim/';

  readonly hitBox: HitBox;
  readonly font: { family: string; size: number; file: string | null };
  readonly bubbleConfig: Required<BubbleConfig>;
  readonly sleepTexts: SleepTexts;
  readonly animationWeights: AnimationWeights;
  readonly fixed: boolean;
  readonly clickSoundUrl: string | null;
  readonly hoverReleaseMs: number;
  readonly alwaysOnTop: boolean;
  readonly visibleOnAllWorkspaces: boolean;
  readonly showInFullscreen: boolean;
  readonly topmostWatchdog: boolean | number | undefined;

  physics: PhysicsParams;
  clickThrough: ClickThroughMode;
  throwAcrossScreens: boolean;
  throwSensitivity: number;
  size: number;
  menuItems: MenuItemSpec[];

  // ── Authoritative spatial & visual state ───────────────────────────────────
  boxX = 0;
  boxY = 0;
  customPositioned = false;
  facing: Facing = 'left';
  hidden = false;
  dragging = false;
  flying = false;
  held = false;
  tiltDeg = 0;
  tiltSettling = false;

  // ── Playback & chain state ─────────────────────────────────────────────────
  activeVideo: VideoPlaybackState | null = null;
  currentAnim = '';
  private videoSeq = 0;
  private activePlayback: ActivePlaybackRecord | null = null;
  private pendingPlay: { name: string; options: PlayOptions & { url?: string }; playbackId: string } | null = null;
  private pendingSleep = false;
  private pendingThrow: { angle: number; power: number; options: ThrowAtOptions } | null = null;
  private pendingMoveCmd: { x: number; y: number; options: MoveToOptions } | null = null;
  private pendingHome = false;
  private lastSource: 'name' | 'url' = 'name';
  private pendingSquashFlag = false;
  activeSquashDepth: number | null = null;

  // ── Sleep / Lock / Status / Bubble ─────────────────────────────────────────
  sleeping = false;
  private sleepSet: SleepPayload | null = null;
  private sleepPhase: 'start' | 'loop' | 'end' | null = null;

  lockId: string | null = null;
  lockExpiresAt = 0;
  private lockTtl = DEFAULT_LOCK_TTL_MS;

  private statusLevel: number | null = null;
  private statusTerminal = false;
  private statusText: string | null = null;
  private statusExpiresAt: number | null = null;

  private sayState: SayState | null = null;
  private sleepBubbleActive = false;

  // ── Interaction & motion drivers ───────────────────────────────────────────
  menuOpen = false;
  menuAnchorScreen: { x: number; y: number } | null = null;
  private dragSession: DragSession | null = null;
  private dragTrail: DragSample[] = [];
  private dragTarget: { x: number; y: number } | null = null;
  private dragVel = { vx: 0, vy: 0 };
  private lastPointerScreen: { x: number; y: number } | null = null;
  private lastPressAt = -Infinity;
  private justDraggedUntil = -Infinity;
  private lastClickSoundAt = -Infinity;

  throwState: ThrowState | null = null;
  private throwLockScreen = -1;
  private prevGrounded = false;
  private throwSpaceCache: ThrowSpace | null = null;

  private programMove: ProgramMoveState | null = null;
  private wanderPlan: WanderPlan | null = null;
  private videoDurationSec = 2.5;
  private lastPoseReportAt = -Infinity;
  private lastCollisionAt = -Infinity;

  // ── Lifecycle & host coordination ──────────────────────────────────────────
  private active = false;
  private readyEmitted = false;
  private disposed = false;
  private listeners = new Map<keyof PetEventMap, Set<(...args: unknown[]) => void>>();
  private changeListeners = new Set<() => void>();
  private immediateListeners = new Set<() => void>();
  private videoListeners = new Set<(video: VideoPlaybackState) => void>();
  private squashListeners = new Set<(depth: number) => void>();
  private menuListeners = new Set<(ev: { type: 'open' | 'close'; x?: number; y?: number; items?: MenuNode[] }) => void>();
  private soundListeners = new Set<(src: string) => void>();
  private squashOnPlay = false;

  constructor(
    config: PetConfig,
    private readonly defaults: PetEngineDefaults,
    geometry: DisplayGeometry,
    primaryIndex: number,
  ) {
    this.config = { ...config };
    this.id = config.id;
    this.name = config.name ?? config.id;
    this.platform = defaults.platform ?? process.platform;
    this.animationFormat = config.animationFormat ?? 'auto';
    this.preferredFormat = preferredVideoFormat(this.platform, this.animationFormat);
    this.defaultExt = defaultVideoExtension(this.platform, this.animationFormat);

    const availableFiles = listAssetFilesSafe(config.assetsDir);
    const animNames = collectAnimationNames(config.animations);
    this.assetMap = buildAnimationAssetMap(animNames, availableFiles, this.platform, this.animationFormat).assetMap;

    const rawSize = config.size ?? DEFAULT_PET_SIZE;
    this.size = Math.max(16, Math.round(Number.isFinite(rawSize) ? rawSize : DEFAULT_PET_SIZE));
    this.hitBox = config.hitBox ? { ...config.hitBox } : { ...DEFAULT_HIT_BOX };
    this.font = {
      family: config.font?.family ?? "'Segoe UI', 'Microsoft YaHei', sans-serif",
      size: config.font?.size ?? 15,
      file: config.font?.file ?? null,
    };
    this.bubbleConfig = {
      durationMs: config.bubble?.durationMs ?? BUBBLE_DURATION_MS,
      maxWidthRatio: config.bubble?.maxWidthRatio ?? DEFAULT_BUBBLE_MAX_WIDTH_RATIO,
    };
    this.sleepTexts = config.sleepTexts ? { ...config.sleepTexts } : {};
    this.animationWeights = config.animationWeights ? { ...config.animationWeights } : { ...DEFAULT_WEIGHTS };
    this.fixed = config.fixed ?? false;
    this.clickSoundUrl = resolveClickSoundUrl(config.clickSound);
    this.hoverReleaseMs = config.hoverReleaseMs ?? DEFAULT_HOVER_RELEASE_MS;
    this.alwaysOnTop = config.alwaysOnTop ?? defaults.alwaysOnTop ?? true;
    this.visibleOnAllWorkspaces = config.visibleOnAllWorkspaces ?? defaults.visibleOnAllWorkspaces ?? true;
    this.showInFullscreen = config.showInFullscreen ?? defaults.showInFullscreen ?? true;
    this.topmostWatchdog = config.topmostWatchdog ?? defaults.topmostWatchdog;

    this.clickThrough = normalizeClickThrough(config.clickThrough ?? defaults.clickThrough);
    this.throwAcrossScreens = resolveThrowAcross(config, defaults);
    this.throwSensitivity = resolveThrowSensitivity(config, defaults);
    this.physics = {
      ...DEFAULT_PHYSICS,
      ...(defaults.physics ?? {}),
      ...(config.physics ?? {}),
      throwSensitivity: this.throwSensitivity,
    };
    const initialMenu = config.menu !== undefined ? config.menu : defaults.menu;
    this.menuItems = initialMenu ? cloneMenuItems(initialMenu) : [];

    this.boxX = 0;
    this.boxY = 0;
    const home = this.computeHome(geometry, primaryIndex);
    this.boxX = Math.round(home.x);
    this.boxY = Math.round(home.y);
    this.customPositioned = Boolean(config.position && Number.isFinite(config.position.x) && Number.isFinite(config.position.y));
  }

  // ── Subscriptions & Events ─────────────────────────────────────────────────

  on<K extends keyof PetEventMap>(event: K, listener: EngineEventListener<K>): void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(listener as (...args: unknown[]) => void);
  }

  once<K extends keyof PetEventMap>(event: K, listener: EngineEventListener<K>): void {
    const wrapper = ((...args: PetEventMap[K]) => {
      this.off(event, wrapper);
      listener(...args);
    }) as EngineEventListener<K>;
    this.on(event, wrapper);
  }

  off<K extends keyof PetEventMap>(event: K, listener: EngineEventListener<K>): void {
    this.listeners.get(event)?.delete(listener as (...args: unknown[]) => void);
  }

  emit<K extends keyof PetEventMap>(event: K, ...args: PetEventMap[K]): void {
    const set = this.listeners.get(event);
    if (!set) return;
    for (const fn of [...set]) {
      try {
        fn(...args);
      } catch (err) {
        console.error(`[webview-pet] event listener error (${String(event)}):`, err);
      }
    }
  }

  onStateChange(fn: () => void): () => void {
    this.changeListeners.add(fn);
    return () => this.changeListeners.delete(fn);
  }

  onImmediateChange(fn: () => void): () => void {
    this.immediateListeners.add(fn);
    return () => this.immediateListeners.delete(fn);
  }

  onVideoPlay(fn: (video: VideoPlaybackState) => void): () => void {
    this.videoListeners.add(fn);
    return () => this.videoListeners.delete(fn);
  }

  onSquash(fn: (depth: number) => void): () => void {
    this.squashListeners.add(fn);
    return () => this.squashListeners.delete(fn);
  }

  onMenuEvent(fn: (ev: { type: 'open' | 'close'; x?: number; y?: number; items?: MenuNode[] }) => void): () => void {
    this.menuListeners.add(fn);
    return () => this.menuListeners.delete(fn);
  }

  onSoundPlay(fn: (src: string) => void): () => void {
    this.soundListeners.add(fn);
    return () => this.soundListeners.delete(fn);
  }

  private notifyChange(immediate = false): void {
    for (const fn of this.changeListeners) fn();
    if (immediate) {
      for (const fn of this.immediateListeners) fn();
    }
  }

  private notifyVideo(video: VideoPlaybackState): void {
    this.activeVideo = video;
    for (const fn of this.videoListeners) fn(video);
    this.notifyChange();
  }

  private notifySquash(depth: number): void {
    this.activeSquashDepth = depth;
    for (const fn of this.squashListeners) fn(depth);
  }

  private now(ctx?: PetEngineContext): number {
    return ctx ? ctx.now() : (this.defaults.now ? this.defaults.now() : Date.now());
  }

  // ── Activation & Readiness ─────────────────────────────────────────────────

  /** Called when the app runtime starts and mounts this pet. */
  activate(geometry: DisplayGeometry, primaryIndex: number, ctx: PetEngineContext): void {
    if (this.disposed) return;
    this.active = true;
    this.onGeometryUpdated(geometry, primaryIndex);
    if (this.pendingHome) {
      this.pendingHome = false;
      this.goHome(geometry, primaryIndex);
    }
    if (this.pendingSleep) {
      this.pendingSleep = false;
      this.beginSleepSequence(ctx);
    } else if (this.pendingPlay) {
      const p = this.pendingPlay;
      this.pendingPlay = null;
      this.executePlay(p.name, p.options, p.playbackId, ctx);
    } else if (!this.lockId && !this.sleeping && this.resumeStatusAnim()) {
      // Resume any status level configured before activate().
    } else if (this.config.animations.idle.length > 0) {
      this.playIdle();
    }
    if (this.pendingMoveCmd) {
      const m = this.pendingMoveCmd;
      this.pendingMoveCmd = null;
      this.moveTo(m.x, m.y, m.options, geometry);
    }
    if (this.pendingThrow) {
      const t = this.pendingThrow;
      this.pendingThrow = null;
      this.throwAt(t.angle, t.power, t.options, geometry);
    }
    this.markReady();
    this.notifyChange();
  }

  markReady(): void {
    if (this.readyEmitted || this.disposed) return;
    this.readyEmitted = true;
    this.emit('ready');
  }

  isActive(): boolean {
    return this.active;
  }

  isDisposed(): boolean {
    return this.disposed;
  }

  // ── Home, Geometry & Resize ────────────────────────────────────────────────

  computeHome(geometry: DisplayGeometry, primaryIndex: number): { x: number; y: number } {
    return computeHomePosition(this.config.position, this.size, geometry, primaryIndex, this.hitBox);
  }

  goHome(geometry: DisplayGeometry, primaryIndex: number): void {
    this.stopThrow();
    this.stopMotion();
    this.customPositioned = false;
    const home = this.computeHome(geometry, primaryIndex);
    this.boxX = Math.round(home.x);
    this.boxY = Math.round(home.y);
    this.pendingHome = !this.active;
    this.notifyChange(true);
    this.reportPoseNow(geometry);
  }

  onGeometryUpdated(geometry: DisplayGeometry, primaryIndex: number): void {
    this.throwSpaceCache = null;
    if (this.dragging || this.flying) return;
    const clamped = clampBoxToRegion({
      areas: geometry.areas,
      panels: geometry.panels,
      x: this.boxX,
      y: this.boxY,
      size: this.size,
      hitBox: this.hitBox,
      allowCross: false,
    });
    this.boxX = Math.round(clamped.x);
    this.boxY = Math.round(clamped.y);
    this.notifyChange();
  }

  setSize(size: number, options: SetSizeOptions, geometry: DisplayGeometry, primaryIndex: number): void {
    if (!Number.isFinite(size) || size <= 0) {
      throw new RangeError(`webview-pet: invalid pet size "${size}" (expected a positive finite number)`);
    }
    const next = Math.max(16, Math.round(size));
    if (next === this.size && this.config.size === next) return;
    const anchor = options.anchor ?? 'center';
    const oldH = computePetCanvasHeight(this.size);
    const newH = computePetCanvasHeight(next);

    const rawX = anchor === 'top-left' ? this.boxX : this.boxX + (this.size - next) / 2;
    const rawY = anchor === 'top-left' ? this.boxY : this.boxY + (oldH - newH) / 2;

    this.size = next;
    (this.config as { size?: number }).size = next;
    this.throwSpaceCache = null;

    const clamped = clampBoxToRegion({
      areas: geometry.areas,
      panels: geometry.panels,
      x: rawX,
      y: rawY,
      size: this.size,
      hitBox: this.hitBox,
      allowCross: false,
    });
    this.boxX = Math.round(clamped.x);
    this.boxY = Math.round(clamped.y);
    this.notifyChange(true);
    this.reportPoseNow(geometry);
  }

  setPosition(x: number, y: number, geometry: DisplayGeometry): void {
    this.stopThrow();
    this.stopMotion();
    this.customPositioned = true;
    this.boxX = Math.round(Number.isFinite(x) ? x : this.boxX);
    this.boxY = Math.round(Number.isFinite(y) ? y : this.boxY);
    this.notifyChange(true);
    this.reportPoseNow(geometry);
  }

  moveTo(x: number, y: number, options: MoveToOptions, geometry: DisplayGeometry): void {
    const nx = clamp01(x);
    const ny = clamp01(y);
    const mode = options.mode ?? 'spring';
    const duration = options.duration ?? 0;
    if (!this.active) {
      this.customPositioned = true;
      this.pendingMoveCmd = { x: nx, y: ny, options: { mode, duration } };
      return;
    }
    if (this.dragging) return;
    this.stopThrow();
    this.stopMotion();
    this.customPositioned = true;

    const hull = geometry.hull;
    const targetCenter = clampPointToRegion(geometry.areas, nx * hull.width + hull.x, ny * hull.height + hull.y);
    const area = resolveRect(geometry.areas, targetCenter.x, targetCenter.y);
    const clamped = clampBoxToRegion({
      areas: area ? [area] : geometry.areas,
      panels: area ? [geometry.panels[geometry.areas.indexOf(area)] ?? area] : geometry.panels,
      x: targetCenter.x - this.size / 2,
      y: targetCenter.y - computePetCanvasHeight(this.size) / 2,
      size: this.size,
      hitBox: this.hitBox,
      allowCross: false,
    });
    const px = Math.round(clamped.x);
    const py = Math.round(clamped.y);

    if (mode === 'instant' || (mode === 'line' && !(duration > 0))) {
      this.boxX = px;
      this.boxY = py;
      this.notifyChange();
      const pose = this.getPose(geometry);
      this.emit('move-ended', { x: pose.x, y: pose.y });
      this.reportPoseNow(geometry);
      return;
    }

    if (mode === 'line') {
      this.programMove = {
        mode: 'line',
        fromX: this.boxX,
        fromY: this.boxY,
        curX: this.boxX,
        curY: this.boxY,
        targetX: px,
        targetY: py,
        elapsedMs: 0,
        durationMs: Math.max(1, duration),
        vx: 0,
        vy: 0,
      };
    } else {
      this.programMove = {
        mode: 'spring',
        fromX: this.boxX,
        fromY: this.boxY,
        curX: this.boxX,
        curY: this.boxY,
        targetX: px,
        targetY: py,
        elapsedMs: 0,
        durationMs: 0,
        vx: 0,
        vy: 0,
      };
    }
  }

  throwAt(angle: number, power = 1, options: ThrowAtOptions, geometry: DisplayGeometry): void {
    if (!this.active) {
      this.pendingThrow = { angle, power, options };
      return;
    }
    if (this.dragging) return;
    const v = throwVelocity(angle, power);
    this.startThrow(this.boxX, this.boxY, v.vx, v.vy, options.acrossScreens, geometry);
  }

  setThrowAcrossScreens(enabled: boolean): void {
    this.throwAcrossScreens = Boolean(enabled);
    this.notifyChange();
  }

  setThrowSensitivity(sensitivity: ThrowSensitivity): void {
    this.throwSensitivity = normalizeThrowSensitivity(sensitivity, DEFAULT_THROW_SENSITIVITY);
    this.physics = { ...this.physics, throwSensitivity: this.throwSensitivity };
  }

  setClickThrough(mode: ClickThroughMode): void {
    this.clickThrough = normalizeClickThrough(mode);
    (this.config as { clickThrough?: ClickThroughMode }).clickThrough = this.clickThrough;
    if (this.clickThrough === true) {
      this.closeMenu();
      this.cancelDrag();
    }
    this.notifyChange(true);
  }

  show(): void {
    this.hidden = false;
    this.notifyChange(true);
  }

  hide(): void {
    this.hidden = true;
    this.closeMenu();
    this.cancelDrag();
    this.notifyChange(true);
  }

  // ── Pose, body rect & monitor ownership ────────────────────────────────────

  getPose(geometry: DisplayGeometry): Pose {
    const hull = geometry.hull;
    const h = computePetCanvasHeight(this.size);
    const x = hull.width > 0 ? clamp01((this.boxX + this.size / 2 - hull.x) / hull.width) : 0;
    const y = hull.height > 0 ? clamp01((this.boxY + h / 2 - hull.y) / hull.height) : 0;
    return {
      x,
      y,
      facing: this.facing,
      sleeping: this.sleeping,
      flying: this.flying,
      dragging: this.dragging,
    };
  }

  getBodyRect(): LocalBounds {
    return computePetBodyRect(this.boxX, this.boxY, this.size, this.hitBox);
  }

  monitorIndex(geometry: DisplayGeometry): number {
    const cx = this.boxX + this.size / 2;
    const cy = this.boxY + computePetCanvasHeight(this.size) / 2;
    const areaIdx = geometry.areas.findIndex(
      (r) => cx >= r.x && cx < r.x + r.width && cy >= r.y && cy < r.y + r.height,
    );
    if (areaIdx >= 0) return areaIdx;
    const panelIdx = geometry.panels.findIndex(
      (r) => cx >= r.x && cx < r.x + r.width && cy >= r.y && cy < r.y + r.height,
    );
    return panelIdx >= 0 ? panelIdx : 0;
  }

  getVisualState(stageOriginX: number, stageOriginY: number, stageScale = 1): PetVisualState {
    const inv = stageScale > 0 ? 1 / stageScale : 1;
    return {
      id: this.id,
      name: this.name,
      x: (this.boxX - stageOriginX) * inv,
      y: (this.boxY - stageOriginY) * inv,
      size: this.size * inv,
      facing: this.facing,
      tiltDeg: Math.round(this.tiltDeg * 100) / 100,
      held: this.held,
      visible: !this.hidden,
      zIndex: this.dragging || this.menuOpen ? 20 : 10,
      hitBox: this.hitBox,
      video: this.activeVideo ? { ...this.activeVideo } : null,
      bubble: this.getBubbleModel(),
    };
  }

  getBubbleModel(): BubbleViewModel | null {
    const nowMs = this.defaults.now ? this.defaults.now() : Date.now();
    let show: { text: string; image?: string; expiresAt: number | null } | null = null;
    if (this.statusTerminal && this.statusText) {
      if (this.statusExpiresAt === null) {
        this.statusExpiresAt = nowMs + TERMINAL_BUBBLE_DURATION_MS;
      }
      show = { text: this.statusText, expiresAt: this.statusExpiresAt };
    } else if (this.sayState) {
      show = this.sayState;
    } else if (this.statusText) {
      show = { text: this.statusText, expiresAt: null };
    }
    if (!show) return null;
    return {
      text: show.text,
      image: show.image,
      expiresAt: show.expiresAt,
      maxWidthRatio: this.bubbleConfig.maxWidthRatio,
      fontSize: this.font.size,
      fontFamily: this.font.family,
    };
  }

  // ── Speech bubble ──────────────────────────────────────────────────────────

  say(text: string, options: SayOptions, ctx: PetEngineContext): void {
    const duration = options.duration ?? this.bubbleConfig.durationMs ?? BUBBLE_DURATION_MS;
    const nowMs = this.now(ctx);
    this.sleepBubbleActive = false;
    this.sayState = {
      text: String(text ?? ''),
      image: resolveMediaUrl(options.image),
      expiresAt: duration > 0 ? nowMs + duration : null,
    };
    if (options.anim && !this.lockId && !this.sleeping && !this.dragging) {
      const pool = this.config.animations.events?.whisper;
      if (pool && pool.length > 0) {
        this.playOnce(pickSlot(pool[0]!, this.currentAnim));
      }
    }
    if (options.facing) {
      this.setFacing(options.facing);
    }
    this.notifyChange();
  }

  clearBubble(): void {
    this.sleepBubbleActive = false;
    this.sayState = null;
    this.notifyChange();
  }

  // ── Playback & Random Chain ────────────────────────────────────────────────

  play(name: string, options: PlayOptions & { url?: string } = {}, ctx: PetEngineContext): PlaybackHandle {
    const playbackId = `pb-${this.now(ctx).toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    if (this.sleeping && !this.lockId) {
      this.sayRandom(this.sleepTexts.refuse ?? ['我在睡觉……'], SLEEP_REFUSE_MS, ctx);
      return { playbackId, done: Promise.resolve('cancelled' as const) };
    }

    // Cancel any previous active playback cleanly.
    this.cancelActivePlayback('superseded');

    let resolveDone!: (status: PlaybackReceipt['status']) => void;
    const done = new Promise<PlaybackReceipt['status']>((resolve) => {
      resolveDone = resolve;
    });
    this.activePlayback = { playbackId, status: 'accepted', resolve: resolveDone };

    if (!this.active) {
      this.pendingPlay = { name, options: { ...options }, playbackId };
      this.emit('playback', { playbackId, status: 'accepted' });
      return { playbackId, done };
    }

    this.executePlay(name, options, playbackId, ctx);
    return { playbackId, done };
  }

  playUrl(url: string, options: Omit<PlayOptions, 'loop'>, ctx: PetEngineContext): PlaybackHandle {
    const resolvedUrl = resolvePlayUrl(url, this.platform, this.animationFormat);
    return this.play(url, { ...options, loop: false, url: resolvedUrl }, ctx);
  }

  private executePlay(name: string, options: PlayOptions & { url?: string }, playbackId: string, ctx: PetEngineContext): void {
    if (options.facing) this.setFacing(options.facing);
    if (options.url) {
      this.stopMotion();
      this.currentAnim = name;
      this.lastSource = 'url';
      this.squashOnPlay = Boolean(options.squash);
      const video: VideoPlaybackState = {
        seq: ++this.videoSeq,
        anim: name,
        url: options.url,
        source: 'url',
        loop: false,
        facing: this.facing,
        squash: options.squash,
      };
      if (this.activePlayback && this.activePlayback.playbackId === playbackId) {
        this.activePlayback.status = 'playing';
      }
      this.emit('playback', { playbackId, status: 'playing' });
      this.notifyVideo(video);
      return;
    }
    if (options.squash) this.pendingSquashFlag = true;
    if (options.move) {
      this.moveTo(options.move.x, options.move.y, { mode: options.move.mode, duration: options.move.duration ?? 0 }, ctx.geometry);
    } else {
      this.stopMotion();
    }
    this.playOnce(name, playbackId, Boolean(options.loop), 'name');
  }

  private playOnce(name: string, playbackId: string | null = null, loop = false, source: 'name' | 'url' = 'name'): void {
    if (!name) return;
    this.currentAnim = name;
    this.lastSource = source;
    const url = source === 'url' ? name : this.resolveAnimUrl(name);
    const video: VideoPlaybackState = {
      seq: ++this.videoSeq,
      anim: name,
      url,
      source,
      loop,
      facing: this.facing,
      squash: this.pendingSquashFlag || this.squashOnPlay,
    };
    this.pendingSquashFlag = false;
    this.squashOnPlay = false;
    if (playbackId && this.activePlayback?.playbackId === playbackId) {
      this.activePlayback.status = 'playing';
      this.emit('playback', { playbackId, status: 'playing' });
    }
    this.notifyVideo(video);
  }

  private resolveAnimUrl(name: string): string {
    return buildAnimationUrl(this.assetBase, name, this.assetMap, this.defaultExt);
  }

  onVideoEnded(seq: number, name: string, source: 'name' | 'url'): void {
    if (!this.activeVideo || this.activeVideo.seq !== seq) return;
    if (this.activePlayback) {
      const done = this.activePlayback;
      this.activePlayback = null;
      done.status = 'ended';
      done.resolve('ended');
      this.emit('playback', { playbackId: done.playbackId, status: 'ended' });
    }
    this.emit('ended', { name, source });

    if (!this.active) return;

    // 1. Sleep state machine owns chain while asleep.
    if (this.sleeping) {
      const set = this.sleepSet;
      if (set && this.sleepPhase === 'start') {
        this.sleepPhase = 'loop';
        this.currentAnim = set.loop;
        this.lastSource = 'name';
        this.playOnce(set.loop, null, true);
        return;
      }
      if (set && this.sleepPhase === 'end') {
        this.sleeping = false;
        this.sleepSet = null;
        this.sleepPhase = null;
        this.emit('sleep-ended');
        this.playIdle();
        return;
      }
      if (set && this.currentAnim !== set.loop) {
        this.currentAnim = set.loop;
        this.lastSource = 'name';
        this.playOnce(set.loop, null, true);
      }
      return;
    }

    // 2. Hold during drag or lock.
    if (this.dragging || this.lockId) return;

    const { animations } = this.config;

    // 3. Menu open: stay idle without wandering.
    if (this.menuOpen) {
      if (animations.idle.length > 0) {
        this.currentAnim = pick(animations.idle, this.currentAnim);
        this.lastSource = 'name';
        this.playOnce(this.currentAnim);
      }
      return;
    }

    // 4. Event animations (status rotation / whisper).
    if (isEventAnim(animations.events, this.currentAnim)) {
      const pool = animations.events?.status ?? [];
      const next = this.statusLevel !== null && !this.statusTerminal ? nextStatusAnim(pool, this.currentAnim) : null;
      if (next !== null) {
        this.currentAnim = next;
        this.lastSource = 'name';
        this.playOnce(next);
        return;
      }
      if (this.resumeStatusAnim()) return;
      if (animations.idle.length > 0) {
        this.currentAnim = pick(animations.idle, this.currentAnim);
        this.lastSource = 'name';
        this.playOnce(this.currentAnim);
      }
      return;
    }

    // 5. Turn flips facing when finished.
    if ((animations.turn ?? []).includes(this.currentAnim)) {
      this.setFacing(this.facing === 'left' ? 'right' : 'left');
    }

    // 6. Drag / click feedback returns to status or idle.
    if ((animations.drag ?? []).includes(this.currentAnim) || (animations.clicks ?? []).includes(this.currentAnim)) {
      if (this.resumeStatusAnim()) return;
      if (animations.idle.length > 0) {
        this.currentAnim = pick(animations.idle, this.currentAnim);
        this.lastSource = 'name';
        this.playOnce(this.currentAnim);
      }
      return;
    }

    this.playIdle();
  }

  onVideoDuration(seq: number, durationSec: number): void {
    if (!this.activeVideo || this.activeVideo.seq !== seq) return;
    if (Number.isFinite(durationSec) && durationSec > 0) {
      this.videoDurationSec = durationSec;
    }
  }

  onVideoError(seq: number, reason: string): void {
    if (!this.activeVideo || this.activeVideo.seq !== seq) return;
    if (this.activePlayback) {
      const done = this.activePlayback;
      this.activePlayback = null;
      done.status = 'failed';
      done.reason = reason;
      done.resolve('failed');
      this.emit('playback', { playbackId: done.playbackId, status: 'failed', reason });
    }
    this.emit('error', { message: reason });
  }

  playIdle(geometry?: DisplayGeometry): void {
    if (this.lockId || this.sleeping || !this.active) return;
    this.stopMotion();
    const { animations } = this.config;
    const roll = Math.random();
    const kind = rollKind(roll, this.animationWeights, { fixed: this.fixed });
    let next = '';

    if (kind === 'idle') {
      next = animations.idle.length > 0 ? pick(animations.idle, this.currentAnim) : '';
    } else if (kind === 'turn') {
      const turns = animations.turn ?? [];
      if (turns.length > 0) next = pick(turns, this.currentAnim);
      else next = animations.idle.length > 0 ? pick(animations.idle, this.currentAnim) : '';
    } else if (kind === 'move' && !this.menuOpen && !this.dragging && !this.flying) {
      const wandered = this.tryStartWander(geometry);
      if (wandered) {
        next = wandered;
      } else {
        next = pickCategoryAction(animations.categories ?? [], animations.idle, this.facing, this.currentAnim).name;
      }
    } else {
      next = pickCategoryAction(animations.categories ?? [], animations.idle, this.facing, this.currentAnim).name;
    }

    if (next) {
      this.currentAnim = next;
      this.lastSource = 'name';
      this.playOnce(next);
    }
  }

  private resumeStatusAnim(): boolean {
    if (this.lockId || this.sleeping) return false;
    const level = this.statusLevel;
    if (level === null || this.statusTerminal) return false;
    const pool = this.config.animations.events?.status;
    if (!pool || pool.length === 0) return false;
    const idx = Math.min(level, pool.length - 1);
    const slot = pool[idx];
    if (slot === undefined) return false;
    const name = pickSlot(slot, this.currentAnim);
    const rotating = Array.isArray(slot) && slot.length > 1;
    this.currentAnim = name;
    this.lastSource = 'name';
    this.playOnce(name, null, !rotating);
    return true;
  }

  // ── Sleep ──────────────────────────────────────────────────────────────────

  sleep(ctx: PetEngineContext): SleepResult {
    const validSets = (this.config.animations.sleep ?? []).filter(
      (s) => s.start.length > 0 && s.loop.length > 0 && s.end.length > 0,
    );
    if (validSets.length === 0) return { ok: false, reason: 'no-sleep-animations' };
    if (this.sleeping || this.pendingSleep) return { ok: false, reason: 'already-sleeping' };
    if (this.isLocked(ctx)) return { ok: false, reason: 'locked' };
    const set = pickSleepSet(validSets);
    if (!set) return { ok: false, reason: 'no-sleep-animations' };
    if (!this.active) {
      this.pendingSleep = true;
      return { ok: true };
    }
    this.beginSleepSequence(ctx, validSets);
    return { ok: true };
  }

  private beginSleepSequence(ctx: PetEngineContext, validSets?: readonly import('../types.js').SleepSet[]): void {
    const sets =
      validSets ??
      (this.config.animations.sleep ?? []).filter((s) => s.start.length > 0 && s.loop.length > 0 && s.end.length > 0);
    if (sets.length === 0) return;
    const set = pickSleepSet(sets);
    if (!set) return;
    const payload: SleepPayload = {
      sleeping: true,
      start: pickSlot(set.start),
      loop: pickSlot(set.loop),
      end: pickSlot(set.end),
    };
    this.sleeping = true;
    this.sleepSet = payload;
    this.sleepPhase = 'start';
    this.cancelDrag();
    this.stopThrow();
    this.stopMotion();
    this.closeMenu();
    this.clearStatusInternal(false);
    this.currentAnim = payload.start;
    this.lastSource = 'name';
    this.playOnce(payload.start);
    this.sleepBubbleActive = false;
    if (this.sleepTexts.start && this.sleepTexts.start.length > 0) {
      this.sayRandom(this.sleepTexts.start, SLEEP_REFUSE_MS, ctx);
      this.sleepBubbleActive = true;
    }
    this.emit('sleep-started');
    this.notifyChange();
  }

  wake(): void {
    this.pendingSleep = false;
    if (!this.sleeping) return;
    if (this.sleepPhase === 'end') return;
    if (this.sleepPhase === 'start') {
      // Interrupted while falling asleep: cancel cleanly without playing wake-up clip or leaving stale sleep bubble.
      this.sleeping = false;
      this.sleepSet = null;
      this.sleepPhase = null;
      if (this.sleepBubbleActive) {
        this.sleepBubbleActive = false;
        this.sayState = null;
      }
      this.emit('sleep-ended');
      if (this.active) this.playIdle();
      this.notifyChange();
      return;
    }
    if (this.sleepSet) {
      this.sleepPhase = 'end';
      this.stopMotion();
      this.currentAnim = this.sleepSet.end;
      this.lastSource = 'name';
      this.playOnce(this.sleepSet.end);
      this.notifyChange();
    }
  }

  // ── Exclusive Locks ────────────────────────────────────────────────────────

  acquireLock(options: { ttl?: number }, ctx: PetEngineContext): LockHandle {
    const ttl = Math.max(MIN_LOCK_TTL_MS, options.ttl ?? this.lockTtl);
    this.lockTtl = ttl;
    // Clear any pre-start pending sleep and wake the pet first (matches documented third-party takeover semantics).
    this.pendingSleep = false;
    if (this.sleeping) this.wake();

    const id = this.lockId ?? `lock-${this.now(ctx).toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    this.lockId = id;
    this.lockExpiresAt = this.now(ctx) + ttl;
    this.stopMotion();
    this.cancelActivePlayback('frozen');
    this.clearStatusInternal(true);
    this.emit('lock-acquired', { id, expiresAt: this.lockExpiresAt });
    this.notifyChange();

    const engine = this;
    return {
      id,
      get expiresAt(): number {
        return engine.lockExpiresAt;
      },
      get active(): boolean {
        return engine.lockId === id && engine.lockExpiresAt > engine.now(ctx);
      },
      renew(ttlMs?: number): number {
        if (engine.lockId !== id) return engine.lockExpiresAt;
        const next = Math.max(MIN_LOCK_TTL_MS, ttlMs ?? engine.lockTtl);
        engine.lockExpiresAt = engine.now(ctx) + next;
        engine.notifyChange();
        return engine.lockExpiresAt;
      },
      release(): void {
        if (engine.lockId === id) {
          engine.releaseLockInternal('released');
        }
      },
    };
  }

  releaseLock(): void {
    this.releaseLockInternal('released');
  }

  isLocked(ctx?: PetEngineContext): boolean {
    if (!this.lockId) return false;
    return this.lockExpiresAt > this.now(ctx);
  }

  private releaseLockInternal(reason: 'released' | 'expired' | 'takeover'): void {
    const id = this.lockId;
    if (!id) return;
    this.lockId = null;
    this.lockExpiresAt = 0;
    this.emit('lock-released', { id, reason });
    if (!this.disposed && this.active) {
      if (this.sleeping && this.activeVideo) {
        // Resume sleep loop video.
        this.notifyVideo({ ...this.activeVideo });
      } else if (!this.sleeping) {
        if (this.resumeStatusAnim()) return;
        if (this.config.animations.idle.length > 0) {
          this.currentAnim = pick(this.config.animations.idle, this.currentAnim);
          this.lastSource = 'name';
          this.playOnce(this.currentAnim);
        }
      }
    }
    this.notifyChange();
  }

  // ── Status Linkage ─────────────────────────────────────────────────────────

  setStatus(level: number, text: string | undefined, options: StatusOptions, ctx: PetEngineContext): void {
    this.setStatusInternal(Math.max(0, Math.floor(level)), Boolean(options.terminal), text ?? null, ctx);
  }

  clearStatus(): void {
    this.clearStatusInternal(false);
    if (!this.lockId && !this.sleeping && !this.dragging && this.active) {
      if (this.config.animations.idle.length > 0) {
        this.currentAnim = pick(this.config.animations.idle, this.currentAnim);
        this.lastSource = 'name';
        this.playOnce(this.currentAnim);
      }
    }
  }

  private setStatusInternal(level: number | null, terminal: boolean, text: string | null, ctx: PetEngineContext): void {
    const nowMs = this.now(ctx);
    this.statusLevel = level;
    this.statusTerminal = terminal;
    this.statusText = text;
    this.statusExpiresAt = terminal && text ? nowMs + TERMINAL_BUBBLE_DURATION_MS : null;

    if (level !== null && !this.lockId && !this.sleeping && this.active) {
      const pool = this.config.animations.events?.status;
      if (pool && pool.length > 0) {
        // Clamp out-of-bounds level to the last slot (per documented contract).
        const idx = Math.min(level, pool.length - 1);
        const slot = pool[idx];
        if (slot !== undefined) {
          const name = pickSlot(slot, this.currentAnim);
          const rotating = Array.isArray(slot) && slot.length > 1;
          this.currentAnim = name;
          this.lastSource = 'name';
          this.playOnce(name, null, !rotating);
        }
      }
    }
    this.notifyChange();
  }

  private clearStatusInternal(keepLevel: boolean): void {
    if (!keepLevel) {
      this.statusLevel = null;
    }
    this.statusTerminal = false;
    this.statusText = null;
    this.statusExpiresAt = null;
    this.notifyChange();
  }

  // ── Context Menus ──────────────────────────────────────────────────────────

  setMenuItems(items: MenuItemSpec[]): void {
    this.menuItems = cloneMenuItems(items);
    this.pushMenuUpdateIfOpen();
  }

  addMenuItem(item: MenuItemSpec): void {
    const idx = this.menuItems.findIndex((i) => i.id === item.id);
    const copy = cloneMenuItem(item);
    if (idx >= 0) this.menuItems[idx] = copy;
    else this.menuItems.push(copy);
    this.pushMenuUpdateIfOpen();
  }

  removeMenuItem(id: string): void {
    this.menuItems = this.menuItems.filter((i) => i.id !== id);
    this.pushMenuUpdateIfOpen();
  }

  getMenuItems(): MenuItemSpec[] {
    return cloneMenuItems(this.menuItems);
  }

  getMenuNodes(): MenuNode[] {
    return normalizeMenuNodesForDisplay(buildMenuNodeTree(this.menuItems));
  }

  private pushMenuUpdateIfOpen(): void {
    if (!this.menuOpen || !this.menuAnchorScreen) return;
    const nodes = this.getMenuNodes();
    if (nodes.length === 0) {
      this.closeMenu();
      return;
    }
    for (const fn of this.menuListeners) {
      fn({ type: 'open', x: this.menuAnchorScreen.x, y: this.menuAnchorScreen.y, items: nodes });
    }
  }

  onContextMenu(
    input: { clientX: number; clientY: number; cssToScreenScale: number },
    stageOrigin: { x: number; y: number },
  ): void {
    const scale = input.cssToScreenScale > 0 ? input.cssToScreenScale : 1;
    const sx = stageOrigin.x + input.clientX * scale;
    const sy = stageOrigin.y + input.clientY * scale;
    const body = this.getBodyRect();
    const inBody = sx >= body.left && sx <= body.right && sy >= body.top && sy <= body.bottom;
    if (!inBody && !this.menuOpen) return;

    this.emit('context-menu', { x: input.clientX, y: input.clientY });
    const nodes = this.getMenuNodes();
    if (nodes.length === 0) {
      this.closeMenu();
      return;
    }

    this.stopMotion();
    this.menuOpen = true;
    this.menuAnchorScreen = { x: input.clientX, y: input.clientY };
    for (const fn of this.menuListeners) {
      fn({ type: 'open', x: input.clientX, y: input.clientY, items: nodes });
    }
    this.notifyChange();
  }

  onMenuClick(menuId: string): void {
    if (menuId && !menuId.startsWith('group:')) {
      this.emit('menu-click', { menuId });
    }
    this.closeMenu();
  }

  onMenuAction(action: string, name?: string): void {
    this.emit('menu-action', { action, ...(name !== undefined ? { name } : {}) });
  }

  closeMenu(): void {
    if (!this.menuOpen) return;
    this.menuOpen = false;
    this.menuAnchorScreen = null;
    for (const fn of this.menuListeners) {
      fn({ type: 'close' });
    }
    this.notifyChange();
  }

  // ── Click, Sound, Squash ───────────────────────────────────────────────────

  squash(amount = SQ_SQUASH): void {
    const depth = Math.min(0.85, Math.max(0.25, amount));
    this.notifySquash(depth);
  }

  playClickSound(ctx?: PetEngineContext): void {
    const src = this.clickSoundUrl;
    if (!src) return;
    const nowMs = this.now(ctx);
    if (nowMs - this.lastClickSoundAt < CLICK_SOUND_MS) return;
    this.lastClickSoundAt = nowMs;
    for (const fn of this.soundListeners) fn(src);
  }

  onClick(x: number, y: number, button: number, ctx: PetEngineContext): void {
    const nowMs = this.now(ctx);
    if (this.dragSession?.active || nowMs < this.justDraggedUntil) return;
    this.stopThrow();
    this.stopMotion();
    const clicks = this.config.animations.clicks ?? [];

    if (this.sleeping) {
      this.playClickSound(ctx);
      this.squash();
      this.emit('sleep-request', { action: 'wake' });
      const interruptedStart = this.sleepPhase === 'start';
      this.wake();
      if (interruptedStart && clicks.length > 0) {
        this.currentAnim = pick(clicks, this.currentAnim);
        this.lastSource = 'name';
        this.playOnce(this.currentAnim);
      }
      this.emit('click', { x, y, button, woke: true });
      return;
    }

    this.playClickSound(ctx);
    this.emit('click', { x, y, button, woke: false });
    if (clicks.length === 0) return;
    this.pendingSquashFlag = true;
    this.currentAnim = pick(clicks, this.currentAnim);
    this.lastSource = 'name';
    this.playOnce(this.currentAnim);
  }

  // ── Pointer / Drag / Slingshot / Throw ─────────────────────────────────────

  onPointerDown(e: PointerInput, ctx: PetEngineContext): void {
    if (e.button !== 0) return;
    const nowMs = this.now(ctx);
    const hadMenuOpen = this.menuOpen;

    // Grabbing a locked/frozen pet = user takeover.
    if (this.lockId) {
      this.releaseLockInternal('takeover');
    }

    this.stopThrow();
    this.stopMotion();
    this.dragTrail = [];

    const sling =
      this.throwSensitivity > 0 &&
      this.physics.throwPower > 0 &&
      !this.sleeping &&
      !hadMenuOpen &&
      nowMs - this.lastPressAt < SLINGSHOT_DOUBLE_MS;
    this.lastPressAt = -Infinity;

    this.dragging = false;
    this.held = false;
    const scale = e.cssToScreenScale > 0 ? e.cssToScreenScale : 1;
    const sxScreen = e.screenX * scale;
    const syScreen = e.screenY * scale;
    this.dragSession = {
      active: true,
      dragging: false,
      hadMenuOpen,
      sxCss: e.screenX,
      syCss: e.screenY,
      sxScreen,
      syScreen,
      cssToScreenScale: scale,
      petX: this.boxX,
      petY: this.boxY,
      pressT: nowMs,
      lastMoveT: nowMs,
      lastMoveXCss: e.screenX,
      lastMoveYCss: e.screenY,
      sling,
      anchorX: this.boxX + this.size / 2,
      anchorY: this.boxY + computePetCanvasHeight(this.size) / 2,
    };

    if (hadMenuOpen) {
      this.closeMenu();
    }
    this.notifyChange();
  }

  onPointerMove(e: PointerInput, ctx?: PetEngineContext): void {
    const d = this.dragSession;
    if (!d || !d.active) return;
    const nowMs = this.now(ctx);
    // Ignore transient `buttons === 0` on the initial drag frames right after an unfocused
    // macOS WKWebView window activates; only auto-finish missed pointerup after 250ms.
    if (e.buttons === 0 && nowMs - d.pressT > 250) {
      this.onPointerUp(e, false, ctx);
      return;
    }
    const dxCss = e.screenX - d.sxCss;
    const dyCss = e.screenY - d.syCss;
    const dxScreen = dxCss * d.cssToScreenScale;
    const dyScreen = dyCss * d.cssToScreenScale;

    if (!d.dragging) {
      if (Math.hypot(dxCss, dyCss) < DRAG_THRESHOLD) return;
      d.dragging = true;
      this.dragging = true;
      this.held = true;
      if (nowMs - d.pressT > 0 && nowMs - d.pressT <= RELEASE_WINDOW_MS) {
        this.dragTrail.push({ t: d.pressT, x: d.sxCss, y: d.syCss });
        d.lastMoveT = d.pressT;
        d.lastMoveXCss = d.sxCss;
        d.lastMoveYCss = d.syCss;
      } else {
        d.lastMoveT = nowMs;
        d.lastMoveXCss = e.screenX;
        d.lastMoveYCss = e.screenY;
      }
      if (Math.abs(dxCss) > Math.abs(dyCss) * 0.5) {
        this.setFacing(dxCss > 0 ? 'right' : 'left');
      }
      const dragAnims = this.config.animations.drag ?? [];
      if (dragAnims.length > 0 && !this.sleeping) {
        this.currentAnim = pick(dragAnims, this.currentAnim);
        this.lastSource = 'name';
        this.playOnce(this.currentAnim);
      }
      this.emit('drag-start', { x: this.boxX, y: this.boxY });
    }

    this.lastPointerScreen = { x: e.screenX * d.cssToScreenScale, y: e.screenY * d.cssToScreenScale };
    this.dragTrail.push({ t: nowMs, x: e.screenX, y: e.screenY });
    this.dragTrail = trimTrail(this.dragTrail, nowMs);
    this.dragTarget = { x: d.petX + dxScreen, y: d.petY + dyScreen };
  }

  onPointerUp(e: PointerInput | null, cancelled: boolean, ctx?: PetEngineContext): void {
    const d = this.dragSession;
    if (!d || !d.active) return;
    const nowMs = this.now(ctx);
    const wasDragging = d.dragging;
    const hadMenuOpen = d.hadMenuOpen;

    d.active = false;
    d.dragging = false;
    this.dragging = false;
    this.held = false;
    this.dragSession = null;
    this.dragVel = { vx: 0, vy: 0 };
    this.lastPointerScreen = null;

    if (!wasDragging) {
      if (hadMenuOpen) {
        this.justDraggedUntil = nowMs + 120;
        this.lastPressAt = -Infinity;
        this.dragTrail = [];
        return;
      }
      const pressDuration = nowMs - d.pressT;
      if (!cancelled && !this.sleeping && pressDuration <= SLINGSHOT_MAX_CLICK_MS) {
        this.lastPressAt = nowMs;
      } else {
        this.lastPressAt = -Infinity;
      }
      this.dragTrail = [];
      this.notifyChange();
      return;
    }

    this.lastPressAt = -Infinity;
    this.justDraggedUntil = nowMs + 100;
    const resumeIdleIfAwake = () => {
      if (!this.sleeping && !this.resumeStatusAnim() && this.config.animations.idle.length > 0) {
        this.currentAnim = pick(this.config.animations.idle, this.currentAnim);
        this.playOnce(this.currentAnim);
      }
    };

    const hasReleaseCoord =
      !cancelled && e !== null && Number.isFinite(e.screenX) && Number.isFinite(e.screenY);
    const cssRx = hasReleaseCoord ? e!.screenX : null;
    const cssRy = hasReleaseCoord ? e!.screenY : null;
    const screenRx = cssRx !== null ? cssRx * d.cssToScreenScale : null;
    const screenRy = cssRy !== null ? cssRy * d.cssToScreenScale : null;

    const rawDrop = hasReleaseCoord
      ? { x: d.petX + (e!.screenX - d.sxCss) * d.cssToScreenScale, y: d.petY + (e!.screenY - d.syCss) * d.cssToScreenScale }
      : this.dragTarget ?? { x: this.boxX, y: this.boxY };

    const geom = ctx?.geometry;
    const dropClamped = geom
      ? clampBoxToRegion({
          areas: geom.areas,
          panels: geom.panels,
          x: rawDrop.x,
          y: rawDrop.y,
          size: this.size,
          hitBox: this.hitBox,
          allowCross: true,
          pointer: screenRx !== null && screenRy !== null ? { x: screenRx, y: screenRy } : undefined,
        })
      : rawDrop;
    const dropX = Math.round(dropClamped.x);
    const dropY = Math.round(dropClamped.y);
    const cssPetSize = d.cssToScreenScale > 0 ? this.size / d.cssToScreenScale : this.size;
    const sensitivity = this.throwSensitivity;
    this.dragTarget = null;

    // Slingshot launch (double-click then pull back and release).
    if (!cancelled && d.sling && sensitivity > 0 && this.physics.throwPower > 0) {
      const pullX = dropX + this.size / 2 - d.anchorX;
      const pullY = dropY + computePetCanvasHeight(this.size) / 2 - d.anchorY;
      const dist = Math.hypot(pullX, pullY);
      const minSlingDist = Math.max(32, cssPetSize * SLINGSHOT_MIN_PULL_RATIO) / Math.sqrt(sensitivity);
      this.dragTrail = [];
      this.boxX = dropX;
      this.boxY = dropY;
      if (dist >= minSlingDist) {
        const rawPower = slingshotPower(dist, this.size);
        const v = slingshotVelocity(pullAngle(pullX, pullY), rawPower, this.physics.throwPower);
        this.emit('drag-end', { x: dropX, y: dropY, vx: v.vx, vy: v.vy });
        this.startThrow(dropX, dropY, v.vx, v.vy, undefined, geom);
        resumeIdleIfAwake();
      } else {
        resumeIdleIfAwake();
        this.customPositioned = true;
        this.emit('drag-end', { x: dropX, y: dropY, vx: 0, vy: 0 });
        this.notifyChange();
        if (geom) this.reportPoseNow(geom);
      }
      return;
    }

    // Anti-drift release velocity measurement.
    const lastBeforeUp = this.dragTrail[this.dragTrail.length - 1];
    const idleBeforeUpMs = lastBeforeUp ? Math.max(0, nowMs - lastBeforeUp.t) : Infinity;
    const releaseDelta =
      lastBeforeUp && cssRx !== null && cssRy !== null
        ? Math.hypot(cssRx - lastBeforeUp.x, cssRy - lastBeforeUp.y)
        : 0;

    if (cssRx !== null && cssRy !== null && !cancelled) {
      if (!lastBeforeUp || releaseDelta >= 1) {
        this.dragTrail.push({ t: nowMs, x: cssRx, y: cssRy });
      }
    }

    let cssVel: { vx: number; vy: number } | null = null;
    const stoppedBeforeUp = idleBeforeUpMs >= RELEASE_IDLE_MS && releaseDelta < 4;
    if (!cancelled && sensitivity > 0 && this.physics.throwPower > 0 && !stoppedBeforeUp) {
      const scaledMinDist = Math.min(60, Math.max(20, cssPetSize * 0.08));
      cssVel = estimateReleaseVelocity(this.dragTrail, nowMs, this.physics, {
        sensitivity,
        minDistance: scaledMinDist,
        idleMs: idleBeforeUpMs,
      });
    }

    // Coalesced pointer fallback for very fast single-frame flicks.
    if (
      !cssVel &&
      !cancelled &&
      sensitivity > 0 &&
      this.physics.throwPower > 0 &&
      !stoppedBeforeUp &&
      lastBeforeUp &&
      cssRx !== null &&
      cssRy !== null
    ) {
      const firstSample = this.dragTrail[0];
      const trailSpanMs = firstSample ? lastBeforeUp.t - firstSample.t : Infinity;
      const isCoalesced = this.dragTrail.length <= 2 || trailSpanMs < MIN_SPAN_MS;
      if (isCoalesced && idleBeforeUpMs <= 15) {
        const totalDx = cssRx - d.lastMoveXCss;
        const totalDy = cssRy - d.lastMoveYCss;
        const totalDist = Math.hypot(totalDx, totalDy);
        const minCoalescedDist = Math.max(MIN_THROW_DRAG_DIST * 1.5, cssPetSize * 0.12) / Math.sqrt(sensitivity);
        const dtMs = nowMs - d.lastMoveT;
        if (totalDist >= minCoalescedDist && dtMs >= MIN_SPAN_MS && dtMs <= RELEASE_WINDOW_MS) {
          const rawVx = (totalDx / dtMs) * 1000;
          const rawVy = (totalDy / dtMs) * 1000;
          const rawSpeed = Math.hypot(rawVx, rawVy);
          const deadZone = DEAD_ZONE_SPEED / sensitivity;
          if (rawSpeed >= deadZone) {
            const clampedSpeed = softClampSpeed(rawSpeed) * this.physics.throwPower;
            if (clampedSpeed > 0) {
              cssVel = { vx: (rawVx / rawSpeed) * clampedSpeed, vy: (rawVy / rawSpeed) * clampedSpeed };
            }
          }
        }
      }
    }

    this.dragTrail = [];
    let physVx = cssVel ? cssVel.vx * d.cssToScreenScale : 0;
    let physVy = cssVel ? cssVel.vy * d.cssToScreenScale : 0;
    const physSpeed = Math.hypot(physVx, physVy);
    if (physSpeed > MAX_THROW_SPEED) {
      const s = MAX_THROW_SPEED / physSpeed;
      physVx *= s;
      physVy *= s;
    }

    this.boxX = dropX;
    this.boxY = dropY;
    this.emit('drag-end', { x: dropX, y: dropY, vx: physVx, vy: physVy });

    if (cssVel) {
      this.startThrow(dropX, dropY, physVx, physVy, undefined, geom);
      resumeIdleIfAwake();
    } else {
      resumeIdleIfAwake();
      this.customPositioned = true;
      this.notifyChange();
      if (geom) this.reportPoseNow(geom);
    }
  }

  cancelDrag(): void {
    if (!this.dragSession) return;
    this.dragSession = null;
    this.dragging = false;
    this.held = false;
    this.dragTarget = null;
    this.dragVel = { vx: 0, vy: 0 };
    this.dragTrail = [];
    this.notifyChange();
  }

  /** Apply an external collision impulse (from World collision broker). */
  applyCollisionImpulse(vx: number, vy: number, geometry: DisplayGeometry): void {
    this.stopMotion();
    this.stopThrow();
    this.startThrow(this.boxX, this.boxY, vx, vy, this.throwAcrossScreens, geometry);
  }

  startThrow(
    px: number,
    py: number,
    vx: number,
    vy: number,
    acrossScreens: boolean | undefined,
    geometry?: DisplayGeometry,
  ): void {
    this.cancelDrag();
    this.stopMotion();
    this.tiltSettling = false;

    const allowAcross = acrossScreens ?? this.throwAcrossScreens;
    const space = this.getThrowSpace(geometry);
    this.throwLockScreen = !allowAcross ? screenOfBox(space, px, py) : -1;

    const initPose = throwVisualPose(vx, vy, this.facing);
    this.setFacing(initPose.facing);
    this.tiltDeg = this.defaults.reduceMotion ? 0 : initPose.tiltDeg;
    this.boxX = px;
    this.boxY = py;
    this.throwState = { x: px, y: py, vx, vy };
    this.flying = true;
    this.prevGrounded = false;
    this.emit('throw-start', { x: px, y: py, vx, vy });
    this.notifyChange(true);
  }

  stopThrow(): void {
    if (!this.throwState && !this.flying && !this.tiltSettling && this.tiltDeg === 0) return;
    this.throwState = null;
    this.flying = false;
    this.throwLockScreen = -1;
    this.tiltSettling = false;
    this.tiltDeg = 0;
    this.notifyChange();
  }

  stopMotion(): void {
    this.programMove = null;
    this.wanderPlan = null;
  }

  // ── Simulation Tick (driven by World) ──────────────────────────────────────

  tick(dtSec: number, ctx: PetEngineContext): void {
    if (this.disposed) return;
    let dirty = false;
    const nowMs = ctx.now();

    // 1. Lock expiry
    if (this.lockId && nowMs >= this.lockExpiresAt) {
      this.releaseLockInternal('expired');
      dirty = true;
    }

    // 2. Bubble & terminal status expiry
    if (this.sayState && this.sayState.expiresAt !== null && nowMs >= this.sayState.expiresAt) {
      this.sayState = null;
      dirty = true;
    }
    if (this.statusTerminal && this.statusExpiresAt !== null && nowMs >= this.statusExpiresAt) {
      this.clearStatusInternal(false);
      dirty = true;
    }

    // 3. Drag spring follow
    if (this.dragging && this.dragTarget) {
      const target = clampBoxToRegion({
        areas: ctx.geometry.areas,
        panels: ctx.geometry.panels,
        x: this.dragTarget.x,
        y: this.dragTarget.y,
        size: this.size,
        hitBox: this.hitBox,
        allowCross: true,
        pointer: this.lastPointerScreen ?? undefined,
      });
      let nx: number;
      let ny: number;
      if (
        Math.abs(target.x - this.boxX) <= 1.5 &&
        Math.abs(target.y - this.boxY) <= 1.5 &&
        Math.abs(this.dragVel.vx) < 15 &&
        Math.abs(this.dragVel.vy) < 15
      ) {
        nx = target.x;
        ny = target.y;
        this.dragVel.vx = 0;
        this.dragVel.vy = 0;
      } else {
        const sx = dragSpringStep(this.boxX, this.dragVel.vx, target.x, dtSec);
        const sy = dragSpringStep(this.boxY, this.dragVel.vy, target.y, dtSec);
        nx = sx.x;
        this.dragVel.vx = sx.v;
        ny = sy.x;
        this.dragVel.vy = sy.v;
      }
      const rx = Math.round(nx);
      const ry = Math.round(ny);
      if (rx !== this.boxX || ry !== this.boxY) {
        this.boxX = rx;
        this.boxY = ry;
        dirty = true;
        this.maybeReportPose(nowMs, ctx.geometry);
      }
    }

    // 4. Active throw physics
    if (this.throwState) {
      const fallingVy = this.throwState.vy;
      const space = this.getThrowSpace(ctx.geometry);
      const res = stepThrowFrame(this.throwState, dtSec, space, this.physics, this.throwLockScreen);
      this.throwState = { x: res.x, y: res.y, vx: res.vx, vy: res.vy };
      this.boxX = Math.round(res.x);
      this.boxY = Math.round(res.y);
      dirty = true;

      const vPose = throwVisualPose(res.vx, res.vy, this.facing);
      if (vPose.facing !== this.facing) this.setFacing(vPose.facing);
      if (!ctx.reduceMotion) {
        const snap = res.bounced ? 0.68 : 1 - Math.exp(-dtSec * 28);
        const targetTilt = vPose.tiltDeg;
        const nextTilt = this.tiltDeg + (targetTilt - this.tiltDeg) * snap;
        this.tiltDeg = Math.abs(targetTilt - nextTilt) < 0.15 ? targetTilt : nextTilt;
      }

      const curBounds = space.bounds[res.screen] ?? space.bounds[0];
      const grounded = curBounds ? res.y >= curBounds.maxY - 1 : false;
      if (res.bounced && grounded && !this.prevGrounded) {
        this.squash(landingSquash(fallingVy, SQ_SOFT_SPEED, SQ_HARD_SPEED, SQ_MAX_SQUASH));
      }
      this.prevGrounded = grounded;

      if (res.atRest) {
        this.throwState = null;
        this.flying = false;
        this.tiltSettling = true;
        this.customPositioned = true;
        const pose = this.getPose(ctx.geometry);
        this.emit('throw-end', { x: pose.x, y: pose.y, reason: 'rest' });
        this.reportPoseNow(ctx.geometry);
      } else {
        this.maybeReportPose(nowMs, ctx.geometry);
      }
    } else if (this.tiltSettling) {
      const next = this.tiltDeg * Math.exp(-dtSec * 18);
      if (Math.abs(next) < 0.25) {
        this.tiltDeg = 0;
        this.tiltSettling = false;
      } else {
        this.tiltDeg = next;
      }
      dirty = true;
    }

    // 5. Programmatic moveTo (line / spring)
    if (this.programMove) {
      const m = this.programMove;
      if (m.mode === 'line') {
        m.elapsedMs += dtSec * 1000;
        const p = Math.min(1, m.elapsedMs / m.durationMs);
        if (p >= 1) {
          this.boxX = Math.round(m.targetX);
          this.boxY = Math.round(m.targetY);
          this.programMove = null;
          dirty = true;
          const pose = this.getPose(ctx.geometry);
          this.emit('move-ended', { x: pose.x, y: pose.y });
          this.reportPoseNow(ctx.geometry);
        } else {
          this.boxX = Math.round(m.fromX + (m.targetX - m.fromX) * p);
          this.boxY = Math.round(m.fromY + (m.targetY - m.fromY) * p);
          dirty = true;
          this.maybeReportPose(nowMs, ctx.geometry);
        }
      } else {
        const power = this.physics.throwPower > 0 ? this.physics.throwPower : 1;
        m.vx = moveSpringStep(m.vx, m.curX, m.targetX, dtSec, power);
        m.vy = moveSpringStep(m.vy, m.curY, m.targetY, dtSec, power);
        m.curX += m.vx * dtSec;
        m.curY += m.vy * dtSec;
        this.boxX = Math.round(m.curX);
        this.boxY = Math.round(m.curY);
        dirty = true;
        if (
          Math.abs(m.targetX - m.curX) < 0.5 &&
          Math.abs(m.targetY - m.curY) < 0.5 &&
          Math.abs(m.vx) < 2 &&
          Math.abs(m.vy) < 2
        ) {
          this.boxX = Math.round(m.targetX);
          this.boxY = Math.round(m.targetY);
          this.programMove = null;
          const pose = this.getPose(ctx.geometry);
          this.emit('move-ended', { x: pose.x, y: pose.y });
          this.reportPoseNow(ctx.geometry);
        } else {
          this.maybeReportPose(nowMs, ctx.geometry);
        }
      }
    }

    // 6. Wander move
    if (this.wanderPlan && this.wanderPlan.playing) {
      const w = this.wanderPlan;
      w.elapsedSec += dtSec;
      const travelWindow = Math.max(0.1, w.durationSec - w.leadSec - w.tailSec);
      let x: number;
      if (w.elapsedSec <= w.leadSec) {
        x = w.startX;
      } else if (w.elapsedSec >= w.durationSec - w.tailSec) {
        x = w.targetX;
      } else {
        x = w.startX + (w.targetX - w.startX) * ((w.elapsedSec - w.leadSec) / travelWindow);
      }
      this.boxX = Math.round(x);
      this.boxY = Math.round(w.startY);
      dirty = true;
      if (w.elapsedSec >= w.durationSec - w.tailSec) {
        this.wanderPlan = null;
        this.customPositioned = true;
        const pose = this.getPose(ctx.geometry);
        this.emit('move-ended', { x: pose.x, y: pose.y });
        this.reportPoseNow(ctx.geometry);
      } else {
        this.maybeReportPose(nowMs, ctx.geometry);
      }
    }

    if (dirty) {
      this.notifyChange();
    }
  }

  canCollideAt(nowMs: number): boolean {
    return this.flying && this.physics.petCollision && nowMs - this.lastCollisionAt >= 400;
  }

  markCollidedAt(nowMs: number): void {
    this.lastCollisionAt = nowMs;
  }

  // ── Close & Dispose ────────────────────────────────────────────────────────

  requestClose(): boolean {
    const ev = {
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
    };
    this.emit('close', ev);
    return !ev.defaultPrevented;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.active = false;
    this.lockId = null;
    this.lockExpiresAt = 0;
    this.closeMenu();
    this.cancelDrag();
    this.stopThrow();
    this.stopMotion();
    this.cancelActivePlayback('disposed');
    this.pendingPlay = null;
    this.pendingSleep = false;
    this.pendingThrow = null;
    this.pendingMoveCmd = null;
    this.listeners.clear();
    this.changeListeners.clear();
    this.immediateListeners.clear();
    this.videoListeners.clear();
    this.squashListeners.clear();
    this.menuListeners.clear();
    this.soundListeners.clear();
  }

  // ── Internals ──────────────────────────────────────────────────────────────

  private setFacing(next: Facing): void {
    const val: Facing = next === 'right' ? 'right' : 'left';
    if (this.facing === val) return;
    this.facing = val;
    if (this.activeVideo) {
      this.activeVideo = { ...this.activeVideo, facing: val };
    }
  }

  private sayRandom(pool: readonly string[] | undefined, duration: number, ctx: PetEngineContext): void {
    if (!pool || pool.length === 0) return;
    this.say(pick(pool), { duration }, ctx);
  }

  private cancelActivePlayback(reason: string): void {
    if (!this.activePlayback) return;
    const prev = this.activePlayback;
    this.activePlayback = null;
    prev.status = 'cancelled';
    prev.reason = reason;
    prev.resolve('cancelled');
    this.emit('playback', { playbackId: prev.playbackId, status: 'cancelled', reason });
  }

  private getThrowSpace(geometry?: DisplayGeometry): ThrowSpace {
    if (!this.throwSpaceCache || geometry) {
      const g = geometry ?? { areas: [{ x: 0, y: 0, width: 1920, height: 1080 }], panels: [{ x: 0, y: 0, width: 1920, height: 1080 }], hull: { x: 0, y: 0, width: 1920, height: 1080 } };
      this.throwSpaceCache = createThrowSpace({
        areas: g.areas,
        panels: g.panels,
        size: this.size,
        hitBox: this.hitBox,
      });
    }
    return this.throwSpaceCache;
  }

  private tryStartWander(geometry?: DisplayGeometry): string | null {
    const moves = this.config.animations.moves;
    if (!moves || !moves.actions.length) return null;
    const action = moves.actions[Math.floor(Math.random() * moves.actions.length)]!;
    const spec = { ...moves.default, ...(action.params ?? {}) };
    const dir: 1 | -1 = this.facing === 'right' ? 1 : -1;
    const distScale = this.size / PET_SIZE_REF;
    const dist = randomBetween(spec.minDist * distScale, spec.maxDist * distScale);
    const targetX = this.boxX + dir * dist;
    const margin = spec.margin;
    if (geometry && geometry.areas.length > 0) {
      const h = computePetCanvasHeight(this.size);
      const cy = this.boxY + h / 2;
      const area = this.physics.confineToScreen ? resolveRect(geometry.areas, this.boxX + this.size / 2, cy) : null;
      if (area) {
        if (targetX < area.x + margin || targetX + this.size > area.x + area.width - margin) {
          return null;
        }
      } else {
        const hull = geometry.hull;
        if (targetX < hull.x + margin || targetX + this.size > hull.x + hull.width - margin) {
          return null;
        }
      }
    }
    this.wanderPlan = {
      startX: this.boxX,
      startY: this.boxY,
      targetX,
      leadSec: spec.leadSec,
      tailSec: spec.tailSec,
      durationSec: Math.max(1, spec.leadSec + spec.tailSec + 1.2),
      elapsedSec: 0,
      playing: true,
      animName: action.name,
    };
    return action.name;
  }

  private maybeReportPose(nowMs: number, geometry: DisplayGeometry): void {
    if (nowMs - this.lastPoseReportAt < 400) return;
    this.lastPoseReportAt = nowMs;
    this.reportPoseNow(geometry);
  }

  private reportPoseNow(geometry: DisplayGeometry): void {
    this.lastPoseReportAt = this.now();
    this.emit('pose', this.getPose(geometry));
  }
}

// ── Pure config / URL helpers ────────────────────────────────────────────────

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, Number.isFinite(v) ? v : 0));
}

function normalizeClickThrough(v: unknown): ClickThroughMode {
  if (v === true) return true;
  if (v === false) return false;
  return 'auto';
}

function resolveThrowAcross(config: PetConfig, defaults: PetEngineDefaults): boolean {
  if (config.throwAcrossScreens !== undefined) return Boolean(config.throwAcrossScreens);
  if (defaults.throwAcrossScreens !== undefined) return Boolean(defaults.throwAcrossScreens);
  const confine = config.physics?.confineToScreen ?? defaults.physics?.confineToScreen ?? DEFAULT_PHYSICS.confineToScreen;
  return !confine;
}

function resolveThrowSensitivity(config: PetConfig, defaults: PetEngineDefaults): number {
  if (config.throwSensitivity !== undefined) {
    return normalizeThrowSensitivity(config.throwSensitivity, DEFAULT_THROW_SENSITIVITY);
  }
  if (config.physics?.throwSensitivity !== undefined) {
    return normalizeThrowSensitivity(config.physics.throwSensitivity, DEFAULT_THROW_SENSITIVITY);
  }
  if (defaults.throwSensitivity !== undefined) {
    return normalizeThrowSensitivity(defaults.throwSensitivity, DEFAULT_THROW_SENSITIVITY);
  }
  if (defaults.physics?.throwSensitivity !== undefined) {
    return normalizeThrowSensitivity(defaults.physics.throwSensitivity, DEFAULT_THROW_SENSITIVITY);
  }
  return DEFAULT_THROW_SENSITIVITY;
}

function resolveClickSoundUrl(clickSound: boolean | string | undefined): string | null {
  if (clickSound === true) return 'sound/click.wav';
  if (typeof clickSound === 'string' && clickSound.length > 0) {
    return resolveMediaUrl(clickSound) ?? null;
  }
  return null;
}

function resolveMediaUrl(target: string | undefined): string | undefined {
  if (!target) return undefined;
  if (/^(https?:|pet:|blob:|data:)/i.test(target)) return target;
  return 'local/' + encodeURIComponent(target);
}

function resolvePlayUrl(url: string, platform: string, animationFormat: AnimationFormat): string {
  if (!url) return url;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(url)) return url;
  if (url.startsWith('anim/') || url.startsWith('local/') || url.startsWith('sound/')) return url;
  if (isAbsolutePath(url) || url.startsWith('.') || url.includes('/') || fileExistsSafe(url)) {
    const abs = resolvePathSafe(url);
    let target = abs;
    if (defaultVideoExtension(platform, animationFormat) === '.mov' && abs.toLowerCase().endsWith('.webm')) {
      const base = stripVideoExtension(abs);
      for (const ext of preferredVideoExtensions(platform, animationFormat)) {
        if (ext === '.webm') continue;
        const sibling = base + ext;
        if (fileExistsSafe(sibling)) {
          target = sibling;
          break;
        }
      }
    }
    return 'local/' + encodeURIComponent(target);
  }
  return url;
}

// Lazy node:fs / node:path helpers so this module remains cleanly importable in any environment.
import { existsSync, readdirSync } from 'node:fs';
import { isAbsolute, resolve as resolvePath } from 'node:path';

function listAssetFilesSafe(assetsDir: string): Set<string> {
  try {
    return new Set(readdirSync(assetsDir));
  } catch {
    return new Set();
  }
}

function fileExistsSafe(p: string): boolean {
  try {
    return existsSync(p);
  } catch {
    return false;
  }
}

function isAbsolutePath(p: string): boolean {
  try {
    return isAbsolute(p);
  } catch {
    return p.startsWith('/');
  }
}

function resolvePathSafe(p: string): string {
  try {
    return isAbsolute(p) ? p : resolvePath(p);
  } catch {
    return p;
  }
}
