/**
 * Tuned constants for the pet simulation engine, physics feel, bubbles,
 * click-through control, and platform watchdogs.
 */
import type { HitBox, PhysicsParams } from '../types.js';

// ── Canvas / layout ──────────────────────────────────────────────────────────

export const CANVAS_W = 640;
export const CANVAS_H = 360;

/** Foot baseline inside the 640×360 canvas; extra bottom padding keeps feet visible. */
export const CANVAS_FOOT_Y = 330;

/** Reference pet width used to scale move distances. */
export const PET_SIZE_REF = 462;

/** Default pet canvas width in px. */
export const DEFAULT_PET_SIZE = PET_SIZE_REF;

/** Minimum allowed pet canvas width in px. */
export const MIN_PET_SIZE = 16;

/** Default hit rectangle inside the 640×360 canvas. */
export const DEFAULT_HIT_BOX: Readonly<HitBox> = Object.freeze({
  x0: 200,
  y0: 50,
  x1: 440,
  y1: 335,
});

/** Transparent edge allowance ratio around the pet hit-box inside the 640×360 frame. */
export const CANVAS_SIDE_ALLOW_RATIO = DEFAULT_HIT_BOX.x0 / CANVAS_W;
export const CANVAS_TOP_ALLOW_RATIO = (DEFAULT_HIT_BOX.y0 / CANVAS_H) + ((CANVAS_H - CANVAS_FOOT_Y) / CANVAS_H);

/** Interactive hit-box expansion around the 640×360 body for click-through (`auto`). */
export const CLICK_THROUGH_HYSTERESIS_PX = 10;

/** Approach padding around the pet body where click-through pre-arms before the cursor lands (px). */
export const CLICK_THROUGH_APPROACH_PX = 28;

/** Click-through cursor polling cadence when away from pets (ms). */
export const POINTER_POLL_IDLE_MS = 16;

/** Click-through cursor polling cadence when approaching a pet (ms). */
export const POINTER_POLL_FAST_MS = 4;

/** Radius around pets/menus where fast click-through cursor polling kicks in (px). */
export const POINTER_NEAR_PAD_PX = 140;

/** Default hover release dwell before re-enabling click-through after leaving body (ms). */
export const DEFAULT_HOVER_RELEASE_MS = 400;

/** Stage simulation tick cadence (ms). */
export const SIM_TICK_MS = 16;

// ── Drag spring & release velocity estimation ────────────────────────────────

/** Overdamped spring stiffness used for `moveTo(..., { mode: 'spring' })`. */
export const MOVE_SPRING_K = 200;
export const MOVE_SPRING_C = 30;

/** Critically-damped active drag-follow spring stiffness (snappy, zero overshoot). */
export const DRAG_SPRING_K = 4800;
export const DRAG_SPRING_C = 138;

/** Pointer trail retention window (ms). */
export const TRAIL_KEEP_MS = 200;

/** Release velocity estimation window (ms). */
export const RELEASE_WINDOW_MS = 100;

/** Trailing sub-window (ms) right up to release to detect braking. */
export const RECENT_VELOCITY_WINDOW_MS = 60;

/** A pause longer than this before release means gentle set-down (ms). */
export const RELEASE_STALE_MS = 75;

/** Trailing stillness (ms) tolerated at full speed before throw speed decays. */
export const RELEASE_IDLE_GRACE_MS = 12;

/** Stillness at release coords for at least this long suppresses throw (ms). */
export const RELEASE_IDLE_MS = 30;

/** Deceleration ratio below which a braking release is treated as gentle set-down. */
export const RELEASE_DECEL_RATIO = 0.58;

/** Minimum net movement distance inside release window to qualify as a throw (CSS px). */
export const MIN_THROW_DRAG_DIST = 42;

/** Minimum span required to estimate velocity (ms). */
export const MIN_SPAN_MS = 20;

/** Minimum dt between speed segments to filter jitter (ms). */
export const SEG_MIN_DT_MS = 8;

/** Default dead-zone release speed below which drag release is set-down (CSS px/s). */
export const DEAD_ZONE_SPEED = 1450;

/** Soft throw speed cap (px/s). */
export const MAX_THROW_SPEED = 3600;

/** Release speed blend weight between endpoint average and peak. */
export const PEAK_WEIGHT = 0.25;

/** Reference acceleration (px/s²) for late-acceleration gain. */
export const ACCEL_REF = 8000;

/** Maximum late-acceleration gain. */
export const ACCEL_GAIN_MAX = 0.35;

/** Default drag-to-throw sensitivity multiplier (`1` = balanced, `0`/`false` = off). */
export const DEFAULT_THROW_SENSITIVITY = 1;

/** Minimum pointer displacement (px) before a press becomes a drag. */
export const DRAG_THRESHOLD = 5;

// ── Throw physics & squash ───────────────────────────────────────────────────

export const GRAVITY = 1400;
export const RESTITUTION = 0.78;
export const GROUND_FRICTION = 2.5;

export const DEFAULT_PHYSICS: Readonly<PhysicsParams> = Object.freeze({
  gravity: GRAVITY,
  restitution: RESTITUTION,
  groundFriction: GROUND_FRICTION,
  ceilingBounce: true,
  throwPower: 1,
  petCollision: true,
  confineToScreen: false,
  throwSensitivity: DEFAULT_THROW_SENSITIVITY,
});

/** Anchor speed for `throwAt(angle, power)`: power 1 → 1200 px/s before soft cap. */
export const THROW_SPEED_ANCHOR = 1200;

/** Pull distance mapping to one unit of slingshot power, as ratio of pet size. */
export const SLINGSHOT_REF_RATIO = 0.6;

/** Normal speed below which contact sticks instead of micro-bouncing (px/s). */
export const REST_NORMAL = 40;

/** Tangent speed below which pet is considered at rest (px/s). */
export const REST_TANGENT = 15;

/** Normal-speed tolerance confirming pet is resting on a contact (px/s). */
export const REST_NORMAL_EPS = 1;

/** Max single physics step (s) so background throttling never teleports the pet. */
export const MAX_STEP_DT = 0.05;

/** Largest displacement per integration substep (px). */
export const SUBSTEP_PX = 8;

/** Maximum substeps per frame. */
export const SUBSTEP_MAX = 64;

/** Multi-pet collision restitution. */
export const PET_BOUNCE_E = 0.995;

/** Slingshot double-press window (ms). */
export const SLINGSHOT_DOUBLE_MS = 200;

/** Maximum clean click duration eligible to arm slingshot (ms). */
export const SLINGSHOT_MAX_CLICK_MS = 180;

/** Minimum slingshot pull distance as fraction of pet width. */
export const SLINGSHOT_MIN_PULL_RATIO = 0.14;

/** Horizontal speed threshold (px/s) for turning pet to face travel direction. */
export const THROW_FACE_SPEED = 25;

/** Speed below which thrown pet body tilt returns smoothly to upright (px/s). */
export const THROW_TILT_DEAD_ZONE = 70;

/** Speed at which thrown pet head tilt reaches full trajectory alignment (px/s). */
export const THROW_TILT_FULL_SPEED = 320;

/** Maximum forward body lean angle during throw/bounce when going upward/horizontal (degrees). */
export const THROW_MAX_TILT_DEG = 90;

/** Maximum forward dive angle during throw/bounce when traveling downward along a trajectory (degrees). */
export const THROW_MAX_DIVE_DEG = 128;

/** Squash & stretch tuning. */
export const SQ_SQUASH = 0.55;
export const SQ_DURATION_MS = 220;
export const SQ_SOFT_SPEED = 300;
export const SQ_HARD_SPEED = 1500;
export const SQ_MAX_SQUASH = 0.55;

// ── Audio, bubble, playback, lock, telemetry ─────────────────────────────────

export const CLICK_SOUND_MS = 100;
export const CLICK_SOUND_VOLUME = 0.5;

export const BUBBLE_DURATION_MS = 10_000;
export const TERMINAL_BUBBLE_DURATION_MS = 10_000;
export const DEFAULT_BUBBLE_MAX_WIDTH_RATIO = 1.2;
export const BUBBLE_FADE_MS = 250;

export const ASSET_LOAD_TIMEOUT_MS = 10_000;
export const CROSSFADE_MS = 180;
export const SLEEP_REFUSE_MS = 8000;

export const POSE_REPORT_MS = 400;
export const DEFAULT_LOCK_TTL_MS = 30_000;
export const MIN_LOCK_TTL_MS = 1_000;

/** Windows Explorer taskbar watchdog interval (ms). */
export const TASKBAR_WATCHDOG_MS = 3_000;

/** Default always-on-top re-assertion interval (ms). */
export const TOPMOST_WATCHDOG_MS = 10_000;

// ── macOS NSWindow / NSApplication flags ─────────────────────────────────────

export const MACOS_CB_CAN_JOIN_ALL_SPACES = 1 << 0;
export const MACOS_CB_STATIONARY = 1 << 4;
export const MACOS_CB_IGNORES_CYCLE = 1 << 6;
export const MACOS_CB_FULL_SCREEN_AUXILIARY = 1 << 8;

export const MACOS_PET_COLLECTION_BEHAVIOR =
  MACOS_CB_CAN_JOIN_ALL_SPACES |
  MACOS_CB_STATIONARY |
  MACOS_CB_IGNORES_CYCLE |
  MACOS_CB_FULL_SCREEN_AUXILIARY;

export const MACOS_ACTIVATION_POLICY_ACCESSORY = 1;
export const MACOS_PET_WINDOW_LEVEL = 5;
