# 更新日志 (Changelog)

本文件记录 `webview-pet` 各版本的重要变更。

## [0.4.2] - 2026-12-31

### 修复 (Fixed)

- **睡眠、占用锁、状态联动与启动前调用的状态机边界修复**
  - 修复入睡动画（`start` 阶段）中途调用 `wake()` 后残留旧入睡气泡（如「好困……」）的问题，同时保留调用方通过 `say()` 覆盖的新气泡；
  - 修复宠物处于抛掷/飞行或拖拽/菜单打开状态时调用 `sleep()` 未停止抛掷物理、拖拽与菜单的问题；
  - 修复 `app.start()` 之前先调用 `sleep()` 再调用 `acquireLock()` 时未清除 `pendingSleep`，导致启动后持锁宠物仍进入睡眠的问题；
  - 修复 `app.start()` 之前调用 `setStatus()` 在 `activate()` 时未自动播放对应状态动画的问题；
  - 修复 `animations.sleep` 含空数组项时 `sleep()` 误进入睡眠态无法结束的问题（返回 `{ ok: false, reason: 'no-sleep-animations' }`）；
  - 修复 `PetEngine.play(name)` 省略第二参数时抛出 `TypeError` 的问题。
  - 新增 6 项状态机边界与交叉交互回归测试（共 56 个用例、516 个断言全部通过）。

## [0.4.1] - 2026-12-31

### 修复 (Fixed)

- **macOS Retina 2x 屏幕窗口被缩成左上角 1/4 区域修复**
  - 在 Node.js 运行时的 Objective-C N-API 插件（`src/host/platform/macos.ts`）中补齐 `setWindowFrame` 导出，修复 Node.js 下 `useLogicalPos` 失效导致逻辑尺寸在 2x Retina 屏上被折半的问题；
  - macOS 平台舞台窗口与紧凑窗口统一以 AppKit 逻辑坐标 `logical: true` 创建、缩放与定位，即使未安装 `clang` / Xcode Command Line Tools 时也不再折半；
  - 当 macOS 原生桥接不可用时，将 Tao 返回的物理像素显示器尺寸按 `scaleFactor` 换算为 AppKit 逻辑点，并在 WKWebView `ready` 阶段增加基于 `window.screen` 的尺寸自愈校验。

## [0.4.0] - 2026-12-31

全量彻底重构版本（100% 保持 `PetApp` / `Pet` 公开调用方法、构造参数、配置类型与事件契约不变，继续零 Electron、零新增运行时依赖）：

### 架构重构 (Refactored)

- **宿主单一权威领域引擎（零 DOM、零原生 GUI 依赖）**
  - 新增 `src/core/` 纯逻辑领域引擎（`PetEngine`、`World`、几何/物理/抽签/菜单树/媒体解析），将全部状态机（随机动画链、三段式睡觉、占用锁、状态联动与终态气泡优先级、气泡过期、拖拽/弹弓/抛掷物理、多宠动量守恒碰撞、动态缩放锚点、显示器拓扑）收归宿主单一状态源，彻底消除原宿主/渲染双脑状态镜像与异步 IPC 竞态；
  - `new PetApp()` 与 `createPet()` 构造阶段不再初始化原生 GUI，无头 Linux CI 与单测零 GTK 初始化；
  - `isSleeping()`、`isLocked()`、`getPose()`、`getSize()` 等同步查询实时精确，`getPet()` / `getPets()` 在 `start()` 前后行为一致。
- **统一舞台窗口与精简平台适配层**
  - 以按屏统一透明置顶舞台窗口（`src/host/stage-window.ts`）替代原一宠一巨型透明窗口，拖拽/抛掷/漫游在舞台内丝滑移动，气泡与多级右键菜单在全视口自由浮动，消除边角裁切与堆叠；多宠同屏共享单一 WebView 实例；
  - 精确紧致 `hitBox` 驱动的点击穿透控制器（`src/host/platform/click-through.ts`），新增 28px 靠近预激活区与 4ms 快速轮询；`clickThrough: false` 或无全局光标查询的 Linux Wayland 环境自动降级为紧贴宠物的紧凑小窗，不锁死桌面点击；
  - 精简 macOS 原生窗口桥接（`src/host/platform/macos.ts`）：支持 Accessory、跨桌面 Spaces、覆盖原生全屏、混合 DPI 逻辑屏坐标与菜单栏/Dock 边距，并修复失焦状态下首次点击/右键直接拖拽（注入 `acceptsFirstMouse: YES` 与 `sendEvent:` 首击激活钩子）及 WKWebView 首帧 `buttons === 0` 误中断问题；
  - 抛掷弹跳身形朝向完整跟随 2D 运动轨迹（`throwVisualPose` + `.pet-stage` 屏幕坐标系旋转，与 `<video>` 左右镜像解耦），撞墙瞬间翻转朝向、斜向下俯冲前倾至 ±128°、竖直轻放保持直立、静止平滑回正；
  - 重构自定义协议资产服务（`src/host/assets.ts`）：废除 HTML 正则注入，改为 `ready` 后类型化 IPC 同步与 `fs.open` 分段读取 HTTP `Range`（206/416）。
- **极简声明式渲染层**
  - 移除旧 2653 行 `sprite.ts`，重构为无业务逻辑副本的声明式渲染与输入层（`stage-view.ts`、`video-player.ts`、`bubble-view.ts`、`menu-view.ts`），打包后 `dist/renderer/renderer.js` 从 117 KB 缩减至 39 KB。

### 修复 (Fixed)

- `setStatus(level)` 越界时按文档契约自动钳制到 `events.status` 最后一档；
- `TrayOptions.items` 真正渲染到系统托盘菜单并转发点击事件；
- 窗口 `close` 事件调用 `preventDefault()` 时真正阻止关闭宠物与退出应用；
- 全量重构测试套件（8 个测试文件、49 个用例、475 个断言，零 DOM、无头 CI 安全）。

## [0.3.0] - 2026-12-31

自 `0.2.0` 以来累计的新增功能、行为优化与问题修复：

### 新增 (Added)

- **运行时调整宠物尺寸 `pet.setSize()` / `pet.getSize()`**（`SetSizeOptions`）
  - 支持在 `app.start()` 前后动态调整画布宽度（高度按 16:9 自动计算），支持 `anchor: 'center' | 'top-left'` 锚点策略；
  - 自动同步更新窗口尺寸、点击热区、反弹边界、气泡位置、初始锚点与随机游走距离缩放，并自动钳制在可见工作区内；
  - 新增导出类型 `SetSizeOptions` 与宿主命令 `resize`。
- **可配置多级右键菜单（默认留空，完全由调用方定义）**
  - `PetAppOptions.menu` 与 `PetConfig.menu` 支持初始化指定右键菜单项，新增运行时 API：`pet.setMenuItems()`、`pet.addMenuItem()`、`pet.removeMenuItem()`、`pet.getMenuItems()`；
  - 默认右键菜单不再自动内置「睡觉 / 回到初始位置 / 动作」等条目，留空时右键不弹出空框，仍触发 `context-menu` 事件；
  - `MenuItemSpec` 新增 `children?: MenuItemSpec[]`，支持三级及以上任意深度嵌套子菜单，以及 `enabled?: boolean` 动态隐藏条目；
  - 新增导出辅助函数 `computeVisibleWindowBounds`、`resolveMenuPosition`、`resolveSubmenuPosition` 及相关类型（`LocalBounds`、`VisibleWindowBoundsInput`、`MenuPlacementInput`、`MenuPlacementResult`、`SubmenuPlacementInput`、`SubmenuPlacementResult`）。
- **抛掷跨屏控制与灵敏度调节**
  - 新增 `throwAcrossScreens?: boolean`（应用级 `PetAppOptions` 与单宠 `PetConfig`，默认 `true`）、`ThrowAtOptions.acrossScreens?: boolean` 及运行时 `pet.setThrowAcrossScreens()` / `pet.getThrowAcrossScreens()`；关闭时抛掷在当前屏幕边缘反弹；
  - 新增 `throwSensitivity?: boolean | number`（`ThrowSensitivity`，默认 `1`，正数调节难易度，`false` / `0` 关闭拖拽抛掷）于 `PetAppOptions`、`PetConfig`、`PhysicsParams`，以及运行时 `pet.setThrowSensitivity()` / `pet.getThrowSensitivity()`；
  - 新增导出 `ThrowSensitivity`、`ThrowAtOptions`、`ThrowPayload`、`normalizeThrowSensitivity`、`DEFAULT_THROW_SENSITIVITY`、`DEAD_ZONE_SPEED`、`RELEASE_STALE_MS`、`RELEASE_WINDOW_MS`、`RECENT_VELOCITY_WINDOW_MS`、`RELEASE_IDLE_MS`、`MIN_THROW_DRAG_DIST`、`DRAG_SPRING_K`、`DRAG_SPRING_C`。
- **朝向与倾斜跟随、工作区与几何辅助导出**
  - 抛掷与边缘反弹时按速度方向翻转朝向并施加平滑身体前倾，静止时自动回正（`throwVisualPose` 及相关常量 `THROW_FACE_SPEED`、`THROW_TILT_DEAD_ZONE`、`THROW_TILT_FULL_SPEED`、`THROW_MAX_TILT_DEG`）；
  - 新增 `ScreenWorkArea` 类型与 `minWindowTopY`、`clampBoxToRegion`、`dragSpringStep`、`EstimateReleaseVelocityOptions` 导出；
  - 新增 macOS 原生窗口桥接辅助导出（`getMacOSScreenInsets`、`setMacOSWindowPosition`、`getMacOSWindowPosition`、`getMacOSCursorPosition`、`isMacOSLogicalCoordinateAvailable` 及对应类型）。

### 优化与修复 (Changed & Fixed)

- **右键菜单与多级子菜单定位修复**
  - 挂至屏幕右下角时，右键主菜单按可见工作区自动向左/向上翻转，不再被屏幕边缘或任务栏裁切；
  - 级联子菜单挂载至 `document.body`（`position: fixed`），消除父菜单滚动条；在屏幕角落多级展开时自动并排翻转、必要时平移父菜单并避开祖先菜单（`avoidRects`），避免子菜单堆叠遮挡。
- **拖拽松手防漂移与右键菜单后拖拽稳定性修复**
  - 引入临界阻尼子步积分拖拽弹簧（`dragSpringStep`）并优化快拖跟手，消除松手滞后与跳变；
  - 优化松手初速估算：保留松手前短暂停顿（`idleMs`）、收紧减速刹车与尾段减速判定、提高防误抛门槛、禁止 `pointercancel` 触发抛掷，避免正常拖拽松手误触发抛掷漂移；
  - 修复右键菜单关闭后 `clickThrough: 'auto'` 快速点击被 `WS_EX_TRANSPARENT` 吞噬的问题（窗口附近 5ms 快速轮询 + 鼠标按键状态守卫 + 命中区滞回余量）；
  - 修复点击宠物关闭右键菜单后误武装弹弓、`set-busy` 闪烁、菜单打开期间宠物继续漫游、以及过期 `window-pos` / `WM_MOVE` 覆盖最新落点的问题。
- **Windows 顶部边缘落点与顶栏（如 MyDock / 顶部任务栏）兼容修复**
  - 在 Windows 上通过 `screenWorkArea` 同步真实工作区边界，约束原生窗口 `winY >= minWindowTopY(area, panel)` 并收紧顶部多余透明留白 `marginT`，避免拖到顶部松手后因 `winY <= 0` 被桌面顶栏强行下压导致「一松手闪到下面、落点与最终位置不一致」；
  - 说话气泡在紧凑顶部留白下支持顶部/中部显示于下方、贴近底部任务栏时自动切换至宠物头顶紧凑模式（`is-compact-above`），避免被顶边或任务栏裁切。
- **macOS 上边缘与混合 DPI 多屏交互修复**
  - 支持按屏读取 macOS 菜单栏 / Dock 工作区边距并区分 `areas` 与 `panels`，配合 `topAllow` 精确贴合各显示器上边缘；
  - 在 macOS 启用 AppKit 统一逻辑桌面坐标（`logicalSpace: true`），解决 Retina 2x 与外接 1x 混合 DPI 多屏下的重叠、跨屏跳变与点击穿透偏移；
  - 修复宿主与渲染层位置同步（`window-pos`）及贴顶时说话气泡自动翻转至下方（`is-below`）。
- **示例与测试**
  - 更新 `examples/basic.mjs`（含三级嵌套菜单、抛掷灵敏度切换）与 `examples/multi.mjs`（显式定义菜单项）；
  - 新增 `tests/set-size.test.ts`、`tests/menu.test.ts`、`tests/throw-sensitivity.test.ts`、`tests/drag-menu-sync.test.ts`、`tests/geometry-top-edge.test.ts`、`tests/throw-across-screens.test.ts` 等单测，完善文档与 VitePress 站点。

## [0.2.0] - 2026-12-23

### 新增 (Added)

- macOS WKWebView 兼容 HEVC-alpha `.mov` 透明视频播放（`animationFormat: 'auto' | 'mov' | 'webm'`，HTTP Range 206 支持与 Blob URL 回退、批量转换脚本 `convert:mov`）；
- 增强置顶与多桌面显示能力（`visibleOnAllWorkspaces`、`showInFullscreen`、`macosAccessory`、`topmostWatchdog`）；
- 新增可配置点击穿透策略 `clickThrough: 'auto' | true | false` 及运行时 `pet.setClickThrough()` / `pet.getClickThrough()`；
- 新增 VitePress 文档站点与 GitHub Pages 自动部署工作流。

## [0.1.0] - 2026-11-01

### 新增 (Added)

- 首个正式版本发布：基于 `@webviewjs/webview`（tao/wry）的零 Electron 桌面宠物库；
- 支持透明置顶气泡窗、VP9-alpha `.webm` 双缓冲交叉淡入动画池、随机链权重抽签、拖拽与抛掷物理、三段式睡觉状态机、占用锁、外部状态联动、右键菜单、托盘与多宠物跨宠碰撞。
