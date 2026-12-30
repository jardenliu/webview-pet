/**
 * Shared type definitions for webview-pet.
 * These types are used by both the host (Node/Bun) side and the renderer side.
 */

/** Axis-aligned rectangle in physical pixels. */
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

// ── Animation pool ───────────────────────────────────────────────────────────

/**
 * Preferred animation video format:
 * - `'auto'` (default): macOS uses `.mov` (HEVC-alpha, preserving transparency in WKWebView),
 *   Windows/Linux use `.webm` (VP9-alpha). Automatically falls back to the other format if absent.
 * - `'mov'`: prefer `.mov` (then `.mp4` / `.webm`).
 * - `'webm'`: prefer `.webm` (then `.mov` / `.mp4`).
 */
export type AnimationFormat = 'auto' | 'mov' | 'webm';

/**
 * Click-through policy for a pet window:
 * - `'auto'` (default): transparent margins pass clicks through to windows underneath,
 *   while hovering over the pet body (or open menu) automatically captures mouse input.
 * - `true`: full click-through — the entire pet window ignores mouse events so
 *   clicks pass straight through to whatever is underneath.
 * - `false`: no click-through — the window always receives mouse events directly
 *   without cursor polling.
 */
export type ClickThroughMode = boolean | 'auto';

/** One move (wander) animation with optional per-action overrides. */
export interface MoveSpec {
  /** Minimum travel distance in px, scaled by petSize / 462. */
  minDist: number;
  /** Maximum travel distance in px, scaled by petSize / 462. */
  maxDist: number;
  /** Screen-edge margin in px, scaled by petSize / 462. */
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
 * picks one candidate at random (avoiding the last played one).
 */
export type EventSlot = string | string[];

export interface CategoryPool {
  /** Category identifier (used as a key for weighted random action pools). */
  id: string;
  /** Relative weight when the random chain picks an action. */
  weight: number;
  /**
   * When true, animations in this category are skipped while the pet faces
   * right (they contain text that would look wrong when mirrored).
   */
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
  /** Idle animations; the random chain picks one after each cycle. */
  idle: string[];
  /** Turn animations; playing one flips the pet's facing when it ends. */
  turn?: string[];
  /** Animations played while the pet is being dragged. */
  drag?: string[];
  /** Animations played on click. */
  clicks?: string[];
  /** Wander animations with real window movement. */
  moves?: MovesPool;
  /** Random action categories picked by weight. */
  categories?: CategoryPool[];
  /** Event animation pools triggered explicitly (never in the random chain). */
  events?: {
    /** Linked into speech bubbles when `say({ anim: true })` is used. */
    whisper?: EventSlot[];
    /** Level-indexed pool used by `setStatus(level)`. */
    status?: EventSlot[];
  };
  /** Optional sleep sets; without this the pet cannot sleep. */
  sleep?: SleepSet[];
}

/** Random-chain weights. The remainder of the 100 % goes to category actions. */
export interface AnimationWeights {
  idle: number;
  turn: number;
  move: number;
}

// ── Physics ──────────────────────────────────────────────────────────────────

/**
 * Sensitivity of drag-to-throw (releasing a dragged pet to throw it):
 * - Positive number (default `1`): relative sensitivity multiplier.
 *   Values `< 1` (e.g. `0.5`) require a faster flick to trigger a throw (less sensitive);
 *   values `> 1` (e.g. `1.5`) make throwing easier to trigger (more sensitive).
 * - `false` or `0`: disable drag-to-throw (dragging always sets the pet down gently;
 *   programmatic `pet.throwAt()` still works).
 * - `true`: equivalent to `1` (default sensitivity).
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
  /**
   * Optional drag-to-throw sensitivity multiplier (positive number, or `false` / `0`
   * to disable drag-to-throw). Defaults to `1`.
   */
  throwSensitivity?: ThrowSensitivity;
}

// ── Placement ────────────────────────────────────────────────────────────────

export type Corner = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right' | 'center';

export interface PetPositionSpec {
  /** Corner of the work area to anchor to. Ignored when `x`/`y` are set. */
  corner?: Corner;
  /** Horizontal margin from the corner in px. */
  marginX?: number;
  /** Vertical margin from the corner in px. */
  marginY?: number;
  /**
   * Absolute position of the pet-window top-left in physical pixels.
   * When set, corner anchoring is ignored.
   */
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

// ── Pet configuration ────────────────────────────────────────────────────────

export interface PetFontConfig {
  /** Font family used in bubbles and menus. Falls back to a system stack. */
  family?: string;
  /** Font size in px. */
  size?: number;
  /** Optional font file (ttf/otf) served to the renderer. */
  file?: string;
}

export interface SleepTexts {
  /** Lines spoken when falling asleep. */
  start?: string[];
  /** Lines spoken when waking up. */
  end?: string[];
  /** Lines spoken when a request is refused because the pet is asleep. */
  refuse?: string[];
}

export interface BubbleConfig {
  /** Default bubble duration in ms (0 = keep until replaced). */
  durationMs?: number;
  /** Max bubble width as a multiple of the pet width (default 1.2). */
  maxWidthRatio?: number;
}

/** A caller-defined context-menu item. Clicks arrive via the `menu-click` event. */
export interface MenuItemSpec {
  /** Stable id reported in `menu-click` events (use `'-'` for a separator). */
  id: string;
  /** Visible label (ignored for `'-'` separators). */
  label: string;
  /** Optional group name; items sharing a group collapse into a submenu when 2+ items exist. */
  group?: string;
  /** Optional nested submenu items (supports arbitrary depth, e.g. 3-level menus). */
  children?: MenuItemSpec[];
  /** Hide the item when false (can be changed later via `setMenuItems`). */
  enabled?: boolean;
}

export interface PetConfig {
  /** Unique pet id (used by events and multi-pet control). */
  id: string;
  /** Display name shown in menus/notifications. Defaults to `id`. */
  name?: string;
  /** Animation canvas width in px; height is width × 9 / 16. Default 462. */
  size?: number;
  /** Directory holding `<动画名>.webm` / `<动画名>.mov` animation files. */
  assetsDir: string;
  /**
   * Preferred animation video format. Default `'auto'`: macOS prefers `.mov`
   * (HEVC-alpha, avoiding VP9 WebM alpha loss in WKWebView); Windows/Linux
   * prefer `.webm` (VP9-alpha).
   */
  animationFormat?: AnimationFormat;
  /** Animation pools. */
  animations: PetAnimations;
  /** Random-chain weights; remaining probability goes to category actions. */
  animationWeights?: AnimationWeights;
  /** Physics parameters; merged over the app-level defaults. */
  physics?: Partial<PhysicsParams>;
  /**
   * Allow throwing this pet across monitor boundaries. When `false`, thrown pets
   * bounce off the edges of the monitor they were thrown from. Inherits app default (`true`).
   */
  throwAcrossScreens?: boolean;
  /**
   * Drag-to-throw sensitivity for this pet (positive number, or `false` / `0` to
   * disable drag-to-throw). Inherits app default (`1`).
   */
  throwSensitivity?: ThrowSensitivity;
  /** Font settings for bubbles and menus. */
  font?: PetFontConfig;
  /** When true the pet never turns/wanders on its own. */
  fixed?: boolean;
  /**
   * Click feedback sound: `true` uses the built-in click, a string uses that
   * audio file, `false`/omitted disables it.
   */
  clickSound?: boolean | string;
  /** Initial placement. Defaults to bottom-right of the primary work area. */
  position?: PetPositionSpec;
  /** Hit rectangle in canvas coordinates. */
  hitBox?: HitBox;
  /** Sleep-related bubble texts. */
  sleepTexts?: SleepTexts;
  /** Bubble behaviour. */
  bubble?: BubbleConfig;
  /** Initial context-menu items (empty by default; caller supplies via this option or `setMenuItems`). */
  menu?: MenuItemSpec[];
  /**
   * Delay in ms before the interactive hit area releases the pointer after it
   * leaves the pet body. Default 400.
   */
  hoverReleaseMs?: number;
  /**
   * Click-through policy: `'auto'` (default, transparent areas pass through,
   * body intercepts clicks), `true` (entire window passes clicks through), or
   * `false` (no click-through, window always receives mouse events directly).
   */
  clickThrough?: ClickThroughMode;
  /** Keep the pet window always on top of other windows. Default true. */
  alwaysOnTop?: boolean;
  /** Show the pet across all virtual desktops / Spaces. Inherits app default (true). */
  visibleOnAllWorkspaces?: boolean;
  /** Float the pet above native fullscreen apps (macOS). Inherits app default (true). */
  showInFullscreen?: boolean;
  /** Override periodic always-on-top re-assertion for this pet (`true` | `false` | interval ms). */
  topmostWatchdog?: boolean | number;
}

// ── Runtime command payloads (host → renderer) ───────────────────────────────

export type Facing = 'left' | 'right';

export interface SayPayload {
  text: string;
  /** Image URL shown in the bubble. */
  image?: string;
  /** Duration in ms; 0 = keep until replaced. Defaults to the bubble config. */
  duration?: number;
  /** Play an `events.whisper` animation alongside the bubble. */
  anim?: boolean;
  /** Force facing while the linked animation plays. */
  facing?: Facing;
  /** clear=true hides the current bubble. */
  clear?: boolean;
}

export interface PlayPayload {
  /** Animation name from the pool; ignored when `url` is set. */
  name?: string;
  /** External animation URL (webm / mov) or local asset path. */
  url?: string;
  /** Flip the pet for this playback. Omitted = keep current facing. */
  facing?: Facing;
  /** Play once (default) or loop forever. */
  loop?: boolean;
  /** Receipt id; playback status changes are reported with this id. */
  playbackId?: string;
  /** Movement performed while a move animation plays. */
  move?: MovePayload;
  /** Apply the squash-and-stretch feedback when the animation starts. */
  squash?: boolean;
  /** Suppress the "return to random chain" behaviour after this ends. */
  noResume?: boolean;
}

export interface MovePayload {
  /** Target window center in normalized desktop coordinates (0..1). */
  x: number;
  y: number;
  /** Movement profile. */
  mode: 'instant' | 'spring' | 'line';
  /** Duration in ms for `line` moves. */
  duration?: number;
  /** Seconds at the start of the move animation that stay in place. */
  leadSec?: number;
  /** Seconds at the end of the move animation that stay in place. */
  tailSec?: number;
}

export interface ThrowPayload {
  /** Launch angle in degrees (0 = right, CCW positive). */
  angle: number;
  /** Launch power multiplier (×1 ≈ 1200 px/s). */
  power: number;
  /** Override whether this throw can cross monitor boundaries. */
  acrossScreens?: boolean;
}

export interface SetSizeOptions {
  /**
   * How the pet window is anchored when resizing:
   * - `'center'` (default): keep the pet's visual center stable, clamping into the visible work area if needed.
   * - `'top-left'`: keep the pet box top-left stable, clamping into the visible work area if needed.
   */
  anchor?: 'center' | 'top-left';
}

export interface SleepPayload {
  sleeping: true;
  start: string;
  loop: string;
  end: string;
}

export type HostCommand =
  | ({ t: 'play' } & PlayPayload)
  | ({ t: 'say' } & SayPayload)
  | { t: 'menu'; items: MenuNode[] }
  | ({ t: 'move' } & MovePayload)
  | ({ t: 'throw' } & ThrowPayload)
  | { t: 'throw-across-screens'; enabled: boolean }
  | { t: 'throw-sensitivity'; sensitivity: number }
  | ({ t: 'sleep' } & SleepPayload)
  | { t: 'wake' }
  | { t: 'freeze'; frozen: boolean }
  | { t: 'set-config'; config: RendererConfig }
  | { t: 'geometry'; geometry: DisplayGeometry; home: { x: number; y: number } }
  | { t: 'resize'; config: RendererConfig; x: number; y: number }
  | { t: 'window-pos'; x: number; y: number }
  | { t: 'hit'; vx: number; vy: number }
  | { t: 'squash'; amount: number }
  | { t: 'home' }
  | { t: 'status'; level: number; text?: string | null; terminal?: boolean }
  | { t: 'status-clear' }
  | { t: 'click-through'; mode: ClickThroughMode }
  | { t: 'sound' };

/** Menu tree sent to the renderer for the right-click menu. */
export interface MenuNode {
  id: string;
  label: string;
  hint?: string;
  /** Group name; nodes sharing a group collapse into one submenu. */
  group?: string;
  children?: MenuNode[];
  /** Disable item (e.g. sleep item while no sleep set exists). */
  disabled?: boolean;
  checked?: boolean;
}

// ── Renderer → host events ───────────────────────────────────────────────────

/** Visible OS work area reported by the renderer (`window.screen.avail*`). */
export interface ScreenWorkArea {
  /** Window top-left X in the same coordinate space as `x`/`y` (physical px on Win/Linux). */
  winX: number;
  /** Window top-left Y in the same coordinate space as `x`/`y` (physical px on Win/Linux). */
  winY: number;
  /** Visible work-area left edge. */
  x: number;
  /** Visible work-area top edge. */
  y: number;
  /** Visible work-area width. */
  width: number;
  /** Visible work-area height. */
  height: number;
}

export interface RendererEventMap {
  ready: { petId: string; screenWorkArea?: ScreenWorkArea };
  /** Animation playback ended. */
  ended: { name: string; source: 'name' | 'url' };
  /** A move animation finished and the window reached its target. */
  'move-ended': { x: number; y: number };
  'drag-start': { x: number; y: number };
  'drag-end': { x: number; y: number; vx: number; vy: number };
  'throw-start': { x: number; y: number; vx: number; vy: number };
  'throw-end': { x: number; y: number; reason: 'rest' | 'cancelled' };
  click: { x: number; y: number; button: number };
  'context-menu': { x: number; y: number };
  'menu-click': { menuId: string };
  /** Interactive-state hints used by the click-through policy. */
  'set-busy': { busy: boolean };
  'set-interactive': { interactive: boolean };
  /** Rects (window-relative, physical px) that must stay interactive. */
  'input-regions': { rects: Array<{ x: number; y: number; width: number; height: number }> };
  /** Current window position report (physical px, window top-left). */
  'window-pos': { x: number; y: number };
  /** Periodic flight report for cross-pet collision handling. */
  flight: { x: number; y: number; vx: number; vy: number };
  /** Audio finished loading / failed. */
  'sound-error': { src: string };
  /** Renderer-side error report. */
  error: { message: string };
}

// ── Host-side public events ──────────────────────────────────────────────────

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

// ── Renderer boot config ─────────────────────────────────────────────────────

/** Multi-monitor geometry in physical pixels. */
export interface DisplayGeometry {
  /** Per-screen work areas (taskbars excluded). */
  areas: Rect[];
  /** Per-screen full panels (taskbar included). */
  panels: Rect[];
  /** Hull of all areas — the normalized coordinate frame for moveTo/pose. */
  hull: Rect;
}

export interface RendererConfig {
  petId: string;
  petName: string;
  /** Canvas width in px (canvas is always 16:9). */
  size: number;
  /** Physics merged params. */
  physics: PhysicsParams;
  /** Base URL for animation assets, e.g. `anim/`. */
  assetBase: string;
  /** Host platform identifier (e.g. `'darwin'`, `'win32'`, `'linux'`). */
  platform?: string;
  /** Resolved animation format preference (`'mov'` on macOS, `'webm'` elsewhere unless overridden). */
  preferredFormat?: 'mov' | 'webm';
  /** Default animation video extension for this platform/format (e.g. `'.mov'` on macOS). */
  defaultExt?: '.mov' | '.mp4' | '.webm';
  /** Pre-resolved map of animation pool name → filename inside `assetsDir`. */
  assetMap?: Record<string, string>;
  animations: PetAnimations;
  animationWeights: AnimationWeights;
  hitBox: HitBox;
  font: {
    family: string;
    size: number;
    /** Absolute path of a font file to serve, or null for the system stack. */
    file: string | null;
  };
  fixed: boolean;
  clickSound: string | null;
  bubble: Required<BubbleConfig>;
  sleepTexts: SleepTexts;
  /** Window metrics computed by the host (physical pixels). */
  window: {
    width: number;
    height: number;
    marginL: number;
    marginT: number;
    marginR: number;
    marginB: number;
    bottomPad: number;
    /** Transparent strip above the hit-box inside the video box (physical px). */
    topAllow?: number;
    /** When false (Windows/Linux), keep native `winY = boxY - marginT` at or below the safe top edge. Default true (macOS). */
    allowNegativeWinY?: boolean;
  };
  /** Home position: pet bounding-box top-left in physical screen px. */
  home: { x: number; y: number };
  /** Multi-monitor geometry (physical px on Win/Linux; AppKit logical points on macOS when logicalSpace is true). */
  geometry: DisplayGeometry;
  /** Whether throwing this pet can cross monitor boundaries. Default true. */
  throwAcrossScreens?: boolean;
  /** Drag-to-throw sensitivity multiplier (`0` = disabled, `> 0` = enabled). Default `1`. */
  throwSensitivity?: number;
  /**
   * True on macOS when host & renderer operate in unified AppKit logical desktop
   * points so mixed-DPI multi-monitor setups (e.g. 2x Retina + 1x QHD) share a
   * single continuous coordinate space with no seam jump or hit-testing drift.
   */
  logicalSpace?: boolean;
  /** Scale divisor applied when converting configured physical size into logicalSpace. */
  motionScale?: number;
  hoverReleaseMs: number;
  /** Initial click-through policy for this pet window. Default `'auto'`. */
  clickThrough?: ClickThroughMode;
}
