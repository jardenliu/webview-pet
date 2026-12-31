/**
 * webview-pet — desktop pet library for Node.js and Bun, powered by
 * `@webviewjs/webview`. Import `PetApp`, create a pet, and control it with
 * plain function calls.
 */
export { PetApp, type PetAppOptions, type TrayOptions, type PetAppEventMap } from './host/app.js';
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

export {
  initMacOSBridge,
  configureMacOSApplication,
  configureMacOSWindow,
  getMacOSScreenGeometries,
  getMacOSCursorPosition,
  buildMacOSCollectionBehavior,
  _resetMacOSBridgeForTest,
  type MacOSBridge,
  type MacOSPoint,
  type MacOSScreenGeometry,
  type MacOSWindowConfig,
  type MacOSCollectionBehaviorOptions,
} from './host/platform/macos.js';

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
  MonitorInsets,
  MonitorLike,
  MoveAction,
  MovePayload,
  MoveSpec,
  MovesPool,
  PetAnimations,
  PetConfig,
  PetFontConfig,
  PetPositionSpec,
  PhysicsParams,
  PlaybackReceipt,
  Pose,
  Rect,
  ScreenWorkArea,
  SleepSet,
  SleepTexts,
  ThrowPayload,
  ThrowSensitivity,
} from './types.js';
