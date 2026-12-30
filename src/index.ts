/**
 * webview-pet — desktop pet library for Node.js and Bun, powered by
 * `@webviewjs/webview`. Import `PetApp`, create a pet, control it with plain
 * function calls.
 *
 * ```ts
 * import { PetApp } from 'webview-pet';
 *
 * const app = new PetApp({ tray: { icon: './icon.png' } });
 * const pet = app.createPet({
 *   id: 'main',
 *   name: '小鲸',
 *   assetsDir: './assets/animation',
 *   animations: {
 *     idle: ['待机呼吸休闲'],
 *     turn: ['东张西望'],
 *     drag: ['被鼠标拖拽悬空反馈'],
 *     clicks: ['点击回应-开心跃动'],
 *     moves: { default: { minDist: 60, maxDist: 240, margin: 20, leadSec: 2, tailSec: 2 }, actions: [{ name: '螃蟹走路' }] },
 *     categories: [{ id: '小动作', weight: 20, actions: ['悠闲哼歌'] }],
 *     sleep: [{ start: ['睡觉-开始'], loop: ['睡觉-循环'], end: ['睡觉-起来'] }],
 *   },
 * });
 *
 * await app.start();
 * pet.say('你好呀~', { duration: 5000 });
 * pet.play('悠闲哼歌');
 * ```
 */
export { PetApp, type PetAppOptions, type TrayOptions, type PetAppEventMap } from './host/app.js';
export {
  initMacOSWindowBridge,
  configureMacOSApplication,
  configureMacOSWindow,
  getMacOSScreenInsets,
  setMacOSWindowPosition,
  getMacOSWindowPosition,
  getMacOSCursorPosition,
  isMacOSNativeEnhancementAvailable,
  isMacOSLogicalCoordinateAvailable,
  type MacOSWindowConfig,
  type MacOSWindowBridge,
  type MacOSBridgeKind,
  type MacOSPoint,
  type MacOSScreenInsets,
  type MacOSScreenGeometry,
} from './host/macos-window.js';
export {
  Pet,
  type SayOptions,
  type PlayOptions,
  type PlaybackHandle,
  type LockHandle,
  type MoveToOptions,
  type ThrowAtOptions,
  type SetSizeOptions,
  type StatusOptions,
  type SleepResult,
  type PetEventMap,
} from './host/pet.js';
export type { PetWindow, FlightState } from './host/pet-window.js';
export {
  applyScreenWorkAreaToMonitors,
  buildGeometry,
  buildRendererConfig,
  computeHome,
  computeWindowMetrics,
  monitorRects,
  boundingRect,
  type MonitorLike,
  type WindowMetrics,
} from './host/geometry.js';

// Shared types (config shapes)
export type {
  AnimationFormat,
  AnimationWeights,
  BubbleConfig,
  CategoryPool,
  ClickThroughMode,
  Corner,
  DisplayGeometry,
  EventSlot,
  Facing,
  HitBox,
  MenuItemSpec,
  MenuNode,
  MoveAction,
  MovePayload,
  MoveSpec,
  ScreenWorkArea,
  ThrowPayload,
  MovesPool,
  PetAnimations,
  PetConfig,
  PetFontConfig,
  PetPositionSpec,
  PhysicsParams,
  PlaybackReceipt,
  Pose,
  Rect,
  RendererConfig,
  SleepSet,
  SleepTexts,
  ThrowSensitivity,
} from './shared/types.js';

// Tunables and pure helpers that consumers may want for custom UIs
export {
  DEFAULT_PHYSICS,
  DEFAULT_HIT_BOX,
  BUBBLE_DURATION_MS,
  GRAVITY,
  RESTITUTION,
  GROUND_FRICTION,
  THROW_SPEED_ANCHOR,
  THROW_FACE_SPEED,
  THROW_TILT_DEAD_ZONE,
  THROW_TILT_FULL_SPEED,
  THROW_MAX_TILT_DEG,
  DEAD_ZONE_SPEED,
  DEFAULT_THROW_SENSITIVITY,
  RELEASE_STALE_MS,
  RELEASE_WINDOW_MS,
  RECENT_VELOCITY_WINDOW_MS,
  RELEASE_IDLE_MS,
  MIN_THROW_DRAG_DIST,
  DRAG_SPRING_K,
  DRAG_SPRING_C,
  PET_SIZE_REF,
  TASKBAR_WATCHDOG_MS,
  TOPMOST_WATCHDOG_MS,
  MACOS_CB_CAN_JOIN_ALL_SPACES,
  MACOS_CB_STATIONARY,
  MACOS_CB_IGNORES_CYCLE,
  MACOS_CB_FULL_SCREEN_AUXILIARY,
  MACOS_PET_COLLECTION_BEHAVIOR,
  MACOS_ACTIVATION_POLICY_ACCESSORY,
  MACOS_PET_WINDOW_LEVEL,
  buildMacOSCollectionBehavior,
  type MacOSCollectionBehaviorOptions,
} from './shared/constants.js';
export {
  pick,
  pickSleepSet,
  pickSlot,
  pickCategoryAction,
  rollKind,
  type RollKind,
} from './shared/pickers.js';
export {
  throwVelocity,
  throwVisualPose,
  slingshotVelocity,
  estimateReleaseVelocity,
  normalizeThrowSensitivity,
  softClampSpeed,
  springStep,
  dragSpringStep,
  clampBoxToRegion,
  minWindowTopY,
  type DragSample,
  type EstimateReleaseVelocityOptions,
} from './shared/physics.js';
export {
  anchorPixel,
  planMove,
  computeVisibleWindowBounds,
  resolveMenuPosition,
  resolveSubmenuPosition,
  type MovePlan,
  type LocalBounds,
  type VisibleWindowBoundsInput,
  type MenuPlacementInput,
  type MenuPlacementResult,
  type SubmenuPlacementInput,
  type SubmenuPlacementResult,
} from './shared/motion.js';
export {
  normalizeClickThroughMode,
  shouldPollForClickThrough,
  initialIgnoreCursorEvents,
  fixedIgnoreCursorEvents,
} from './shared/click-through.js';
export {
  VIDEO_EXTENSIONS,
  hasVideoExtension,
  getVideoExtension,
  stripVideoExtension,
  isMacPlatform,
  preferredVideoExtensions,
  defaultVideoExtension,
  preferredVideoFormat,
  mimeTypeForVideoExt,
  resolveAnimationFile,
  collectAnimationNames,
  buildAnimationAssetMap,
  buildAnimationUrl,
  shouldLoadVideoViaBlob,
  parseByteRange,
  type VideoExt,
  type ResolvedAnimationFile,
  type ByteRangeResult,
  type AnimationAssetMapResult,
} from './shared/media.js';
