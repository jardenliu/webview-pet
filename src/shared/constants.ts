/**
 * Tuned constants for the pet runtime: drag spring, throw physics and squash.
 * Values follow the proven dsh-pet feel; they are overridable per pet through
 * the `physics` config section (which only carries the parameters, not these
 * tuning numbers).
 */
import type { PhysicsParams } from './types.js';

// ── Canvas / window geometry ─────────────────────────────────────────────────

/** Animation canvas width reference; the canvas is always 16:9. */
export const CANVAS_W = 640;
export const CANVAS_H = 360;

/** Foot baseline inside the canvas; extra bottom padding keeps feet visible. */
export const CANVAS_FOOT_Y = 330;

/** Reference pet width used to scale move distances and hit boxes. */
export const PET_SIZE_REF = 462;

/** Window margin on each side as a ratio of the pet width. */
export const WINDOW_MARGIN_RATIO = 0.5;

/** Default hit rectangle inside the 640×360 canvas. */
export const DEFAULT_HIT_BOX = { x0: 200, y0: 50, x1: 440, y1: 335 } as const;

/** Click cursor-near-edge release delay before click-through resumes. */
export const HOVER_RELEASE_MS = 400;

/** Click-through decision polling interval when cursor is away from the window (ms). */
export const POINTER_POLL_MS = 40;

/** Fast click-through polling interval when cursor is inside or near the pet window (ms). */
export const POINTER_POLL_FAST_MS = 5;

/** Extra hysteresis margin (physical px) around hit/input rects while already interactive. */
export const CLICK_THROUGH_HYSTERESIS_PX = 12;

// ── Drag spring ──────────────────────────────────────────────────────────────

/** Drag spring stiffness; bigger tracks the pointer tighter. */
export const SPRING_K = 200;

/** Drag spring damping; ζ = c/(2√k) ≈ 1.06, overdamped, no overshoot. */
export const SPRING_C = 30;

/** Active drag-follow spring stiffness (critically damped, snappy & near-zero release lag). */
export const DRAG_SPRING_K = 4800;

/** Active drag-follow spring damping; ζ = c/(2√k) ≈ 1.00, zero overshoot & minimal release lag. */
export const DRAG_SPRING_C = 138;

/** Pointer trail retention window (ms) used for release-velocity estimation. */
export const TRAIL_KEEP_MS = 200;

/** Release velocity estimation window (ms). */
export const RELEASE_WINDOW_MS = 100;

/** Trailing sub-window (ms) right up to release used to detect braking / stopping. */
export const RECENT_VELOCITY_WINDOW_MS = 60;

/** A pause longer than this before release means "set down gently" (ms). */
export const RELEASE_STALE_MS = 75;

/** Trailing stillness (ms) tolerated at full speed before throw speed starts decaying (ms). */
export const RELEASE_IDLE_GRACE_MS = 12;

/** If pointer stayed still at release coords for at least this long before pointerup, do not throw (ms). */
export const RELEASE_IDLE_MS = 30;

/** Deceleration ratio below which a braking release is treated as a gentle set-down. */
export const RELEASE_DECEL_RATIO = 0.58;

/** Minimum net movement distance inside the release window to qualify as a throw (CSS px). */
export const MIN_THROW_DRAG_DIST = 42;

/** Windows shorter than this cannot be estimated (ms). */
export const MIN_SPAN_MS = 20;

/** Minimum dt (ms) between speed segments; filters jitter from high-rate mice. */
export const SEG_MIN_DT_MS = 8;

/** Below this release speed a drag release is a gentle set-down, not a throw (CSS px/s). */
export const DEAD_ZONE_SPEED = 1450;

/** Soft throw speed cap (px/s): cap×(1-e^(-s/cap)), monotonic, asymptotic. */
export const MAX_THROW_SPEED = 3600;

/** Release speed = endpoint average×(1-w) + window peak×w. */
export const PEAK_WEIGHT = 0.25;

/** Reference acceleration (px/s²) for the late-acceleration gain. */
export const ACCEL_REF = 8000;

/** Maximum late-acceleration gain (35 %). */
export const ACCEL_GAIN_MAX = 0.35;

/** Default drag-to-throw sensitivity multiplier (`1` = balanced default, `0`/`false` = off). */
export const DEFAULT_THROW_SENSITIVITY = 1;

// ── Throw physics defaults ───────────────────────────────────────────────────

export const GRAVITY = 1400;
export const RESTITUTION = 0.78;
export const GROUND_FRICTION = 2.5;

export const DEFAULT_PHYSICS: PhysicsParams = {
  gravity: GRAVITY,
  restitution: RESTITUTION,
  groundFriction: GROUND_FRICTION,
  ceilingBounce: true,
  throwPower: 1,
  petCollision: true,
  confineToScreen: false,
  throwSensitivity: DEFAULT_THROW_SENSITIVITY,
};

/** Anchor speed for `throw(angle, power)`: power = 1 → 1200 px/s before the soft cap. */
export const THROW_SPEED_ANCHOR = 1200;

/** Pull distance that maps to one unit of slingshot power, as a pet-width ratio. */
export const SLINGSHOT_REF_RATIO = 0.6;

/** Stick to a contact when the normal speed is below this (px/s). */
export const REST_NORMAL = 40;

/** Consider the pet at rest when the tangent speed is below this (px/s). */
export const REST_TANGENT = 15;

/** Normal-speed tolerance confirming the pet is stuck to a surface (px/s). */
export const REST_NORMAL_EPS = 1;

/** Max physics step (s) so a background-throttle hiccup cannot teleport the pet. */
export const MAX_STEP_DT = 0.05;

/** Squash amplitude: the pet compresses to 55 % height. */
export const SQ_SQUASH = 0.55;

/** Squash duration (ms). */
export const SQ_DURATION_MS = 220;

/** Landing impact speed for the lightest squash (px/s). */
export const SQ_SOFT_SPEED = 300;

/** Landing impact speed that saturates the squash (px/s). */
export const SQ_HARD_SPEED = 1500;

/** Maximum landing squash (same as the click squash). */
export const SQ_MAX_SQUASH = 0.55;

/** Largest displacement per integration step before sub-stepping (px). */
export const SUBSTEP_PX = 8;

/** Maximum sub-steps per frame. */
export const SUBSTEP_MAX = 64;

/** Multi-pet collision restitution (≈ 0.5 % energy loss). */
export const PET_BOUNCE_E = 0.995;

/** Slingshot double-press window measured from a clean click release (ms). */
export const SLINGSHOT_DOUBLE_MS = 200;

/** Maximum duration of a clean click eligible to arm a slingshot pull (ms). */
export const SLINGSHOT_MAX_CLICK_MS = 180;

/** Minimum slingshot pull distance as a fraction of pet width. */
export const SLINGSHOT_MIN_PULL_RATIO = 0.14;

/** Minimum pointer movement (px) before a press becomes a drag. */
export const DRAG_THRESHOLD = 5;

/** Flight report throttle for cross-pet collisions (ms). */
export const FLIGHT_REPORT_MS = 30;

/** Horizontal speed threshold (px/s) for turning the pet to face its travel direction. */
export const THROW_FACE_SPEED = 40;

/** Speed below which a thrown pet's body tilt smoothly returns to upright (px/s). */
export const THROW_TILT_DEAD_ZONE = 120;

/** Speed at which a thrown pet's head tilt reaches full angle (px/s). */
export const THROW_TILT_FULL_SPEED = 450;

/** Maximum body lean angle in degrees during throw/bounce (head toward travel direction). */
export const THROW_MAX_TILT_DEG = 75;

/** Click sound throttle (ms). */
export const CLICK_SOUND_MS = 100;

/** Click sound volume. */
export const CLICK_SOUND_VOLUME = 0.5;

// ── Bubble / playback ────────────────────────────────────────────────────────

/** Default bubble duration (ms). */
export const BUBBLE_DURATION_MS = 10_000;

/** Terminal-status bubble duration (ms). */
export const TERMINAL_BUBBLE_DURATION_MS = 10_000;

/** Fade-out before swapping bubble content (ms). */
export const BUBBLE_FADE_MS = 250;

/** Video load timeout (ms) before a playback is marked failed. */
export const ASSET_LOAD_TIMEOUT_MS = 10_000;

/** Crossfade duration when switching animations (ms). */
export const CROSSFADE_MS = 180;

/** Refuse-text bubble duration while asleep (ms). */
export const SLEEP_REFUSE_MS = 8000;

/** Pose report throttle (ms). */
export const POSE_REPORT_MS = 400;

// ── Taskbar / topmost watchdogs ──────────────────────────────────────────────

/** Re-assert skip-taskbar at this interval (ms); explorer rebuilds resurrect it. */
export const TASKBAR_WATCHDOG_MS = 3000;

/** Default topmost re-assert interval (ms); enabled by default on macOS & Windows. */
export const TOPMOST_WATCHDOG_MS = 10_000;

// ── macOS window behavior flags ──────────────────────────────────────────────

/** NSWindowCollectionBehaviorCanJoinAllSpaces (1 << 0): visible across all macOS Spaces. */
export const MACOS_CB_CAN_JOIN_ALL_SPACES = 1 << 0;

/** NSWindowCollectionBehaviorStationary (1 << 4): Mission Control does not shift the window. */
export const MACOS_CB_STATIONARY = 1 << 4;

/** NSWindowCollectionBehaviorIgnoresCycle (1 << 6): exclude from Cmd+` window cycling. */
export const MACOS_CB_IGNORES_CYCLE = 1 << 6;

/** NSWindowCollectionBehaviorFullScreenAuxiliary (1 << 8): float above native fullscreen apps. */
export const MACOS_CB_FULL_SCREEN_AUXILIARY = 1 << 8;

/**
 * NSWindowCollectionBehavior bitmask for an always-on-top desktop pet on macOS:
 * canJoinAllSpaces | stationary | ignoresCycle | fullScreenAuxiliary.
 */
export const MACOS_PET_COLLECTION_BEHAVIOR =
  MACOS_CB_CAN_JOIN_ALL_SPACES |
  MACOS_CB_STATIONARY |
  MACOS_CB_IGNORES_CYCLE |
  MACOS_CB_FULL_SCREEN_AUXILIARY;

/** NSApplicationActivationPolicyAccessory (1): hide Dock icon and allow fullscreen auxiliary overlay. */
export const MACOS_ACTIVATION_POLICY_ACCESSORY = 1;

/**
 * NSWindowLevel used for always-on-top pet windows on macOS.
 * Matches Tao's always-on-top level (above normal 0 and standard floating 3, below menu bar 24/25).
 */
export const MACOS_PET_WINDOW_LEVEL = 5;

export interface MacOSCollectionBehaviorOptions {
  /** Join all virtual desktops / Spaces. Default true. */
  visibleOnAllWorkspaces?: boolean;
  /** Allow floating over native fullscreen apps. Default true. */
  showInFullscreen?: boolean;
  /** Exclude the pet window from Cmd+` window cycling. Default true. */
  ignoreWindowCycle?: boolean;
  /** Prevent Mission Control from moving the pet window when switching Spaces. Default true. */
  stationary?: boolean;
}

/** Compute the `NSWindowCollectionBehavior` bitmask for a macOS pet window. */
export function buildMacOSCollectionBehavior(opts: MacOSCollectionBehaviorOptions = {}): number {
  const visibleOnAllWorkspaces = opts.visibleOnAllWorkspaces ?? true;
  const showInFullscreen = opts.showInFullscreen ?? true;
  const ignoreWindowCycle = opts.ignoreWindowCycle ?? true;
  const stationary = opts.stationary ?? true;
  let flags = 0;
  if (visibleOnAllWorkspaces) flags |= MACOS_CB_CAN_JOIN_ALL_SPACES;
  if (visibleOnAllWorkspaces && stationary) flags |= MACOS_CB_STATIONARY;
  if (ignoreWindowCycle) flags |= MACOS_CB_IGNORES_CYCLE;
  if (showInFullscreen) flags |= MACOS_CB_FULL_SCREEN_AUXILIARY;
  return flags;
}
