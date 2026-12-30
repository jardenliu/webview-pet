# 类型定义

全部类型均可从包入口直接导入：

```ts
import type {
  PetConfig, PetAnimations, PhysicsParams, /* ... */
} from 'webview-pet';
```

## PetConfig

`app.createPet()` 的完整配置。

```ts
interface PetConfig {
  id: string;                 // 唯一 id（必填）
  name?: string;              // 显示名，默认 = id
  size?: number;              // 画框宽 px，高 = 宽 × 9/16，默认 462
  assetsDir: string;          // <动画名>.webm / .mov 素材目录（必填）
  animationFormat?: 'auto' | 'mov' | 'webm'; // 视频格式偏好，默认 'auto'（macOS 优先 .mov）
  animations: PetAnimations;  // 动画池（必填）
  animationWeights?: AnimationWeights;
  physics?: Partial<PhysicsParams>;   // 覆盖全局物理
  throwAcrossScreens?: boolean;      // 扔宠物是否允许跨屏（默认继承 app，默认 true）
  throwSensitivity?: ThrowSensitivity; // 拖拽抛掷灵敏度（正数，false/0 关闭；默认继承 app，默认 1）
  font?: PetFontConfig;
  fixed?: boolean;            // true = 永不自主转向 / 漫游
  clickSound?: boolean | string;
  position?: PetPositionSpec;
  hitBox?: HitBox;
  sleepTexts?: SleepTexts;
  bubble?: BubbleConfig;
  menu?: MenuItemSpec[];    // 初始右键菜单项（默认留空）
  hoverReleaseMs?: number;    // 命中区释放延迟，默认 400
  clickThrough?: 'auto' | boolean; // 点击穿透：'auto'(默认) | true(整窗穿透) | false(不穿透)
  alwaysOnTop?: boolean;      // 窗口置顶，默认 true
  visibleOnAllWorkspaces?: boolean; // 跨虚拟桌面 / Spaces 显示，默认 true
  showInFullscreen?: boolean; // macOS 覆盖原生全屏应用，默认 true
  topmostWatchdog?: boolean | number; // 覆盖全局置顶保活策略
}
```

## PetAnimations

```ts
interface PetAnimations {
  idle: string[];             // 待机池（必填）
  turn?: string[];            // 转向池（播完翻转朝向）
  drag?: string[];            // 拖拽池
  clicks?: string[];          // 点击池
  moves?: MovesPool;          // 漫游池
  categories?: CategoryPool[];// 分类小动作
  events?: {
    whisper?: EventSlot[];    // say({ anim: true }) 旁白
    status?: EventSlot[];     // setStatus(level) 按档位取
  };
  sleep?: SleepSet[];         // 睡觉三件套
}

type EventSlot = string | string[];  // 字符串数组 = 随机挑一个
```

### MovesPool / MoveSpec / MoveAction

```ts
interface MovesPool {
  default: MoveSpec;
  actions: MoveAction[];      // 每项可覆盖 default
}

interface MoveSpec {
  minDist: number;            // 最小移动距离 px（按 size/462 缩放）
  maxDist: number;
  margin: number;             // 屏幕边缘留白
  leadSec: number;            // 动画开头原地秒数
  tailSec: number;            // 动画结尾原地秒数
}

interface MoveAction {
  name: string;               // 动画名
  params?: Partial<MoveSpec>; // 覆盖默认参数
}
```

### CategoryPool / SleepSet / AnimationWeights

```ts
interface CategoryPool {
  id: string;                 // 分类标识
  weight: number;             // 掷骰权重
  noMirror?: boolean;         // 朝右时跳过（动画含文字）
  actions: string[];
}

interface SleepSet {
  start: string[];            // 入睡
  loop: string[];             // 睡着循环
  end: string[];              // 醒来
}

interface AnimationWeights {
  idle: number;               // 百分比权重
  turn: number;
  move: number;               // 剩余给 categories
}
```

## PhysicsParams

```ts
type ThrowSensitivity = boolean | number;
// 正数（默认 1）：灵敏度倍率（越小越难触发，越大越易触发）；false 或 0 关闭拖拽抛掷，true 等价于 1

interface PhysicsParams {
  gravity: number;            // px/s²
  restitution: number;        // 0..1 落地能量保留
  groundFriction: number;     // 每秒摩擦系数
  ceilingBounce: boolean;
  throwPower: number;         // 抛掷力度倍率
  petCollision: boolean;      // 多宠碰撞
  confineToScreen: boolean;   // 锁屏
  throwSensitivity?: ThrowSensitivity; // 拖拽抛掷触发灵敏度（可选，默认 1；false/0 关闭）
}
```

## 位置与命中

```ts
type Corner = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right' | 'center';

interface PetPositionSpec {
  corner?: Corner;            // 工作区锚点角，设 x/y 时忽略
  marginX?: number;
  marginY?: number;
  x?: number;                 // 绝对物理像素坐标
  y?: number;
}

interface HitBox {            // 640×360 画布坐标
  x0: number; y0: number;
  x1: number; y1: number;
}
```

## 菜单与气泡

```ts
interface MenuItemSpec {
  id: string;                  // 点击通过 menu-click 回传；'-' 为分隔线
  label: string;               // 显示文案（分隔线忽略）
  group?: string;              // 同组且 ≥ 2 项时收进子菜单
  children?: MenuItemSpec[];   // 嵌套子菜单（支持三级及以上任意深度级联）
  enabled?: boolean;           // false 时隐藏该项
}

interface BubbleConfig {
  durationMs?: number;        // 默认气泡时长，0 = 常驻
  maxWidthRatio?: number;     // 最大气泡宽 / 宠物宽，默认 1.2
}

interface PetFontConfig {
  family?: string;
  size?: number;
  file?: string;              // ttf/otf 字体文件
}

interface SleepTexts {
  start?: string[];           // 入睡台词
  end?: string[];             // 醒来台词
  refuse?: string[];          // 睡着拒扰台词
}
```

## 运行时载荷

```ts
type Facing = 'left' | 'right';

interface Pose {
  x: number; y: number;
  facing: Facing;
  // ...运动学细节
}

interface MovePayload {
  x: number; y: number;                   // 归一化目标坐标
  mode: 'instant' | 'spring' | 'line';
  duration?: number;
  leadSec?: number;
  tailSec?: number;
}

interface ThrowPayload {
  angle: number;                          // 角度（0 = 向右，逆时针为正）
  power: number;                          // 力度倍率（×1 ≈ 1200 px/s）
  acrossScreens?: boolean;                // 覆盖本次抛掷是否允许跨屏
}

interface ThrowAtOptions {
  acrossScreens?: boolean;                // 单次 throwAt() 是否允许跨屏
}

interface SetSizeOptions {
  anchor?: 'center' | 'top-left'; // 缩放锚点，默认 'center'；'top-left' 保持左上角锚点
}

interface ScreenWorkArea {
  winX: number; winY: number;             // 窗口左上角（物理像素）
  x: number; y: number;                   // 工作区左上角
  width: number; height: number;          // 工作区宽高
}

interface PlaybackReceipt {
  playbackId: string;
  status: 'accepted' | 'playing' | 'ended' | 'failed' | 'cancelled';
  reason?: string;
}
```

## 事件映射

```ts
interface PetEventMap {
  ready: [];
  click: [{ x: number; y: number; button: number; woke: boolean }];
  'drag-start': [{ x: number; y: number }];
  'drag-end': [{ x: number; y: number; vx: number; vy: number }];
  'throw-start': [{ x: number; y: number; vx: number; vy: number }];
  'throw-end': [{ x: number; y: number; reason: 'rest' | 'cancelled' | string }];
  'move-ended': [{ x: number; y: number }];
  'sleep-started': [];
  'sleep-ended': [];
  'sleep-request': [{ action: 'sleep' | 'wake' }];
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

interface PetAppEventMap {
  ready: [];
  quit: [];
  'pet-added': [Pet];
  'pet-removed': [Pet];
}
```

## 辅助导出

包入口还导出一批可复用的纯函数、类型与常量（物理、运动、菜单定位、抽签、窗口几何、macOS 桥接等）：

```ts
import {
  // 物理与手感常量
  GRAVITY, RESTITUTION, GROUND_FRICTION, THROW_SPEED_ANCHOR,
  THROW_FACE_SPEED, THROW_TILT_DEAD_ZONE, THROW_TILT_FULL_SPEED, THROW_MAX_TILT_DEG,
  DEAD_ZONE_SPEED, DEFAULT_THROW_SENSITIVITY,
  RELEASE_STALE_MS, RELEASE_WINDOW_MS, RECENT_VELOCITY_WINDOW_MS, RELEASE_IDLE_MS,
  MIN_THROW_DRAG_DIST, DRAG_SPRING_K, DRAG_SPRING_C,
  DEFAULT_HIT_BOX, DEFAULT_PHYSICS, BUBBLE_DURATION_MS, PET_SIZE_REF,
  TASKBAR_WATCHDOG_MS, TOPMOST_WATCHDOG_MS,
  // 运动 / 物理纯函数
  springStep, dragSpringStep, throwVelocity, throwVisualPose,
  estimateReleaseVelocity, normalizeThrowSensitivity, slingshotVelocity,
  softClampSpeed, clampBoxToRegion, minWindowTopY,
  anchorPixel, planMove, computeVisibleWindowBounds,
  resolveMenuPosition, resolveSubmenuPosition,
  normalizeClickThroughMode, shouldPollForClickThrough,
  initialIgnoreCursorEvents, fixedIgnoreCursorEvents,
  // 抽签
  pick, pickSlot, pickCategoryAction, pickSleepSet, rollKind,
  // 几何与窗口配置
  boundingRect, buildGeometry, buildRendererConfig, computeHome,
  computeWindowMetrics, monitorRects,
  buildMacOSCollectionBehavior,
} from 'webview-pet';
```

这些函数签名见源码 [src/shared](https://github.com/jardenliu/webview-pet/tree/main/src/shared)。
