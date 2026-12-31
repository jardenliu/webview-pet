/**
 * Public and internal type definitions for webview-pet.
 */

// ── Geometry ─────────────────────────────────────────────────────────────────

/** Axis-aligned rectangle in screen pixels (or AppKit logical points on macOS). */
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Inset margins (menu bar, Dock, taskbar, top bar) around a monitor panel. */
export interface MonitorInsets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/** Normalized monitor descriptor returned by `PetApp.getMonitors()`. */
export interface MonitorLike {
  name?: string;
  scaleFactor: number;
  size: { width: number; height: number };
  position: { x: number; y: number };
  /** Optional usable work-area insets in physical pixels (or logical points on macOS). */
  insets?: MonitorInsets;
}

/** Visible OS work area reported by the renderer (`window.screen.avail*`). */
export interface ScreenWorkArea {
  winX: number;
  winY: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Multi-monitor geometry shared across the world and renderer. */
export interface DisplayGeometry {
  /** Per-screen usable work areas (taskbars / menu bar / Dock excluded). */
  areas: Rect[];
  /** Per-screen full display panels (taskbar / menu bar / Dock included). */
  panels: Rect[];
  /** Bounding hull of all usable work areas — normalized frame for moveTo / pose. */
  hull: Rect;
}

/** Axis-aligned bounds in local CSS pixels. */
export interface LocalBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

// ── Animation pools & config ─────────────────────────────────────────────────

export type AnimationFormat = 'auto' | 'mov' | 'webm';

export type ClickThroughMode = boolean | 'auto';

export interface MoveSpec {
  /** Minimum travel distance in px, scaled by petSize / 462. */
  minDist: number;
  /** Maximum travel distance in px, scaled by petSize / 462. */
  maxDist: number;
  /** Screen-edge margin in px. */
  margin: number;
  /** Seconds at the start of the animation where the pet stays in place. */
  leadSec: number;
  /** Seconds at the end of the animation where the pet stays in place. */
  tailSec: number;
}

export interface MoveAction {
  /** Animation name (file name without extension) played while moving. */
  name: string;
  /** Optional per-action overrides of the default move parameters. */
  params?: Partial<MoveSpec>;
}

export interface MovesPool {
  default: MoveSpec;
  actions: MoveAction[];
}

/**
 * An event animation slot. A plain string plays that animation; an array
 * picks one candidate at random (avoiding immediate repeats).
 */
export type EventSlot = string | string[];

export interface CategoryPool {
  /** Category identifier (key for weighted random action pools). */
  id: string;
  /** Relative weight when the random chain picks an action. */
  weight: number;
  /** When true, skipped while facing right (prevents mirroring embedded text). */
  noMirror?: boolean;
  /** Animation names in this category. */
  actions: string[];
}

/** A complete sleep set: start / loop / end segments picked as one unit. */
export interface SleepSet {
  start: string[];
  loop: string[];
  end: string[];
}

export interface PetAnimations {
  idle: string[];
  turn?: string[];
  drag?: string[];
  clicks?: string[];
  moves?: MovesPool;
  categories?: CategoryPool[];
  events?: {
    whisper?: EventSlot[];
    status?: EventSlot[];
  };
  sleep?: SleepSet[];
}

/** Random-chain weights. Remaining probability up to 100 goes to categories. */
export interface AnimationWeights {
  idle: number;
  turn: number;
  move: number;
}

// ── Physics ──────────────────────────────────────────────────────────────────

/**
 * Sensitivity of drag-to-throw:
 * - Positive number (default `1`): relative sensitivity multiplier.
 * - `false` or `0`: disable drag-to-throw (programmatic `throwAt()` still works).
 * - `true`: equivalent to `1`.
 */
export type ThrowSensitivity = boolean | number;

export interface PhysicsParams {
  /** Downward acceleration in px/s². */
  gravity: number;
  /** Bounce energy retention (0..1). */
  restitution: number;
  /** Ground friction coefficient per second. */
  groundFriction: number;
  /** Whether the pet can bounce off the top edge of the desktop area. */
  ceilingBounce: boolean;
  /** Global multiplier applied to thrown velocities. */
  throwPower: number;
  /** Enable momentum-exchange collisions between multiple pets. */
  petCollision: boolean;
  /** Keep throws/wanders inside the screen the pet was released on. */
  confineToScreen: boolean;
  /** Optional drag-to-throw sensitivity multiplier (defaults to `1`). */
  throwSensitivity?: ThrowSensitivity;
}

// ── Placement & config ───────────────────────────────────────────────────────

export type Corner = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right' | 'center';

export interface PetPositionSpec {
  corner?: Corner;
  marginX?: number;
  marginY?: number;
  /** Absolute position of the pet box top-left in screen pixels. */
  x?: number;
  y?: number;
}

/** Hit rectangle inside the 640×360 animation canvas. */
export interface HitBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface PetFontConfig {
  family?: string;
  size?: number;
  file?: string;
}

export interface SleepTexts {
  start?: string[];
  end?: string[];
  refuse?: string[];
}

export interface BubbleConfig {
  /** Default bubble duration in ms (0 = keep until replaced). */
  durationMs?: number;
  /** Max bubble width as a multiple of the pet width (default 1.2). */
  maxWidthRatio?: number;
}

/** Caller-defined context-menu item. Clicks arrive via `menu-click`. */
export interface MenuItemSpec {
  /** Stable id reported in `menu-click` events (`'-'` is a separator). */
  id: string;
  /** Visible label (ignored for `'-'` separators). */
  label: string;
  /** Optional group name; 2+ items sharing a group collapse into a submenu. */
  group?: string;
  /** Optional nested submenu items (supports arbitrary depth). */
  children?: MenuItemSpec[];
  /** Hide the item when false. */
  enabled?: boolean;
}

/** Menu tree sent to the declarative renderer view. */
export interface MenuNode {
  id: string;
  label: string;
  hint?: string;
  group?: string;
  children?: MenuNode[];
  disabled?: boolean;
  checked?: boolean;
}

export interface PetConfig {
  id: string;
  name?: string;
  /** Animation canvas width in px; height is width × 9 / 16. Default 462. */
  size?: number;
  /** Directory holding `<动画名>.webm` / `<动画名>.mov` animation files. */
  assetsDir: string;
  animationFormat?: AnimationFormat;
  animations: PetAnimations;
  animationWeights?: AnimationWeights;
  physics?: Partial<PhysicsParams>;
  throwAcrossScreens?: boolean;
  throwSensitivity?: ThrowSensitivity;
  font?: PetFontConfig;
  /** When true the pet never turns/wanders on its own. */
  fixed?: boolean;
  /** Click feedback sound: `true` uses built-in click, string uses audio file, `false`/omitted disables. */
  clickSound?: boolean | string;
  position?: PetPositionSpec;
  hitBox?: HitBox;
  sleepTexts?: SleepTexts;
  bubble?: BubbleConfig;
  /** Initial context-menu items (empty by default). */
  menu?: MenuItemSpec[];
  /** Delay in ms before interactive click-through releases pointer after leaving body. Default 400. */
  hoverReleaseMs?: number;
  clickThrough?: ClickThroughMode;
  alwaysOnTop?: boolean;
  visibleOnAllWorkspaces?: boolean;
  showInFullscreen?: boolean;
  topmostWatchdog?: boolean | number;
}

// ── Runtime payloads & options ───────────────────────────────────────────────

export type Facing = 'left' | 'right';

export interface SayOptions {
  /** Duration in ms; 0 keeps the bubble until replaced. Default 10 000. */
  duration?: number;
  /** Image URL (http(s) or local file path) shown under the text. */
  image?: string;
  /** Play an `events.whisper` animation alongside the bubble. */
  anim?: boolean;
  /** Force the pet's facing while the linked animation plays. */
  facing?: Facing;
}

export interface PlayOptions {
  facing?: Facing;
  loop?: boolean;
  squash?: boolean;
  move?: MovePayload;
}

export interface PlaybackHandle {
  playbackId: string;
  done: Promise<PlaybackReceipt['status']>;
}

export interface LockHandle {
  readonly id: string;
  readonly expiresAt: number;
  renew(ttlMs?: number): number;
  release(): void;
  readonly active: boolean;
}

export interface MoveToOptions {
  mode?: 'instant' | 'spring' | 'line';
  /** Duration in ms for `line` moves. */
  duration?: number;
}

export interface ThrowAtOptions {
  /** Override whether this throw can cross monitor boundaries. */
  acrossScreens?: boolean;
}

export interface SetSizeOptions {
  /** How the pet window is anchored when resizing: `'center'` (default) or `'top-left'`. */
  anchor?: 'center' | 'top-left';
}

export interface StatusOptions {
  /** Terminal statuses show a 10 s bubble and never auto-rotate. */
  terminal?: boolean;
}

export interface SleepResult {
  ok: boolean;
  reason?: 'no-sleep-animations' | 'already-sleeping' | 'locked';
}

export interface SayPayload {
  text: string;
  image?: string;
  duration?: number;
  anim?: boolean;
  facing?: Facing;
  clear?: boolean;
}

export interface MovePayload {
  /** Target window center in normalized desktop coordinates (0..1). */
  x: number;
  y: number;
  mode: 'instant' | 'spring' | 'line';
  duration?: number;
  leadSec?: number;
  tailSec?: number;
}

export interface ThrowPayload {
  /** Launch angle in degrees (0 = right, CCW positive). */
  angle: number;
  /** Launch power multiplier (×1 ≈ 1200 px/s). */
  power: number;
  acrossScreens?: boolean;
}

export interface SleepPayload {
  sleeping: true;
  start: string;
  loop: string;
  end: string;
}

export interface PlaybackReceipt {
  playbackId: string;
  status: 'accepted' | 'playing' | 'ended' | 'failed' | 'cancelled';
  reason?: string;
}

export interface Pose {
  /** Normalized desktop coordinates (0..1) of the pet window center. */
  x: number;
  y: number;
  facing: Facing;
  sleeping: boolean;
  flying: boolean;
  dragging: boolean;
}

// ── Host public option & event maps ──────────────────────────────────────────

export interface TrayOptions {
  /** Path to a PNG/ICO icon file, or raw image bytes (`Buffer` / `Uint8Array`). */
  icon: string | Uint8Array;
  tooltip?: string;
  /** Extra tray-menu items (a Quit item is appended automatically unless `hideQuit`). */
  items?: Array<{ id: string; label: string }>;
  /** Hide the default Quit item. */
  hideQuit?: boolean;
}

export interface PetAppOptions {
  physics?: Partial<PhysicsParams>;
  throwAcrossScreens?: boolean;
  throwSensitivity?: ThrowSensitivity;
  menu?: MenuItemSpec[];
  tray?: TrayOptions;
  taskbarWatchdog?: boolean;
  topmostWatchdog?: boolean | number;
  alwaysOnTop?: boolean;
  clickThrough?: ClickThroughMode;
  visibleOnAllWorkspaces?: boolean;
  showInFullscreen?: boolean;
  macosAccessory?: boolean;
  devtools?: boolean;
  keepAliveAfterClose?: boolean;
  platform?: string;
}

export interface PetEventMap {
  ready: [];
  click: [{ x: number; y: number; button: number; woke: boolean }];
  'drag-start': [{ x: number; y: number }];
  'drag-end': [{ x: number; y: number; vx: number; vy: number }];
  'throw-start': [{ x: number; y: number; vx: number; vy: number }];
  'throw-end': [{ x: number; y: number; reason: string }];
  'move-ended': [{ x: number; y: number }];
  'sleep-started': [];
  'sleep-ended': [];
  'sleep-request': [{ action: 'sleep' | 'wake' }];
  'menu-action': [{ action: string; name?: string }];
  'menu-click': [{ menuId: string }];
  'context-menu': [{ x: number; y: number }];
  pose: [Pose];
  playback: [PlaybackReceipt];
  ended: [{ name: string; source: string }];
  'lock-acquired': [{ id: string; expiresAt: number }];
  'lock-released': [{ id: string; reason: 'released' | 'expired' | 'takeover' }];
  error: [{ message: string }];
  close: [{ preventDefault(): void; defaultPrevented: boolean }];
}

// ── Internal declarative view protocol (Host ↔ Renderer) ─────────────────────

export interface BubbleViewModel {
  text: string;
  image?: string;
  expiresAt: number | null;
  maxWidthRatio: number;
  fontSize: number;
  fontFamily: string;
}

export interface VideoPlaybackState {
  seq: number;
  anim: string;
  url: string;
  source: 'name' | 'url';
  loop: boolean;
  facing: Facing;
  squash?: boolean;
}

export interface PetVisualState {
  id: string;
  name: string;
  /** Top-left X in stage viewport CSS pixels. */
  x: number;
  /** Top-left Y in stage viewport CSS pixels. */
  y: number;
  /** Animation canvas width in stage viewport CSS pixels. */
  size: number;
  facing: Facing;
  tiltDeg: number;
  held: boolean;
  visible: boolean;
  zIndex: number;
  hitBox: HitBox;
  video: VideoPlaybackState | null;
  bubble: BubbleViewModel | null;
}

export interface StageFontSpec {
  family: string;
  size: number;
  file: string | null;
}

export type ViewCommand =
  | {
      t: 'stage-init';
      mode: 'stage' | 'compact';
      originX: number;
      originY: number;
      width: number;
      height: number;
      logicalSpace: boolean;
      platform: string;
      isMacWebKit: boolean;
      font: StageFontSpec;
    }
  | { t: 'pet-upsert'; pet: PetVisualState }
  | { t: 'pet-patch'; id: string; patch: Partial<Omit<PetVisualState, 'id'>> }
  | { t: 'pet-remove'; id: string }
  | { t: 'play-video'; id: string; video: VideoPlaybackState }
  | { t: 'squash'; id: string; depth: number }
  | { t: 'menu-open'; petId: string; x: number; y: number; items: MenuNode[]; bounds: LocalBounds; fontFamily: string }
  | { t: 'menu-close'; petId?: string }
  | { t: 'click-sound'; src: string }
  | { t: 'click-through'; mode: ClickThroughMode };

export interface InteractiveRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type ViewEvent =
  | {
      t: 'ready';
      viewportWidth: number;
      viewportHeight: number;
      screenWidth?: number;
      screenHeight?: number;
      dpr: number;
      screenWorkArea?: ScreenWorkArea;
    }
  | {
      t: 'pointer-down';
      petId: string;
      clientX: number;
      clientY: number;
      screenX: number;
      screenY: number;
      button: number;
      buttons: number;
      pointerId: number;
      cssToScreenScale: number;
    }
  | {
      t: 'pointer-move';
      petId: string;
      clientX: number;
      clientY: number;
      screenX: number;
      screenY: number;
      buttons: number;
      pointerId: number;
      cssToScreenScale: number;
    }
  | {
      t: 'pointer-up';
      petId: string;
      clientX: number;
      clientY: number;
      screenX: number;
      screenY: number;
      buttons: number;
      pointerId: number;
      cssToScreenScale: number;
      cancelled: boolean;
    }
  | { t: 'click'; petId: string; x: number; y: number; button: number }
  | {
      t: 'context-menu';
      petId: string;
      clientX: number;
      clientY: number;
      screenX: number;
      screenY: number;
      cssToScreenScale: number;
    }
  | { t: 'menu-click'; petId: string; menuId: string }
  | { t: 'menu-closed'; petId: string }
  | { t: 'menu-rects'; rects: InteractiveRect[] }
  | { t: 'blur' }
  | { t: 'video-ended'; petId: string; seq: number; name: string; source: 'name' | 'url' }
  | { t: 'video-duration'; petId: string; seq: number; durationSec: number }
  | { t: 'video-error'; petId: string; seq: number; reason: string }
  | { t: 'work-area'; screenWorkArea: ScreenWorkArea };
