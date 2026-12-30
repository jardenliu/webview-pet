# Pet

单只宠物实例，由 [`app.createPet()`](./petapp#createPet) 返回。一切交互能力皆函数。

## 属性

| 属性 | 类型 | 说明 |
|---|---|---|
| `id` | `string` | 创建时指定的唯一 id |
| `name` | `string` | 显示名 |
| `config` | `PetConfig` | 生效的完整配置 |

## 说话

### say(text, options?)

```ts
pet.say(text: string, options?: SayOptions): void;

interface SayOptions {
  duration?: number;    // ms；0 = 常驻直到被替换（默认 10 000）
  image?: string;       // 气泡配图 URL 或绝对路径
  anim?: boolean;       // 联动 events.whisper 动画
  facing?: Facing;      // 旁白期间强制朝向 'left' | 'right'
}
```

### clearBubble()

立即收起当前气泡。

## 播放

### play(name, options?)

播放素材池中的动画，返回播放句柄。

```ts
pet.play(name: string, options?: PlayOptions & { url?: string }): PlaybackHandle;

interface PlayOptions {
  facing?: Facing;       // 本次播放强制朝向
  loop?: boolean;        // true = 循环直到被打断
  squash?: boolean;      // 起播时 Q 弹挤压反馈
  move?: MovePayload;    // 边播边移动
  url?: string;          // 直接播放外部视频或本地动画文件路径
}

interface PlaybackHandle {
  playbackId: string;
  done: Promise<'ended' | 'failed' | 'cancelled'>;  // 终态状态
}
```

```ts
const playback = pet.play('伸懒腰', { squash: true });
playback.done.then((status) => console.log(status));
```

### playUrl(url, options?)

播放外部视频（webm / mov）或本地动画文件路径（不走素材池）。在 macOS 上传入本地 `.webm` 路径时，若同目录存在同名 `.mov` / `.mp4` 会自动优先使用以保留透明背景。

```ts
pet.playUrl(url: string, options?: Omit<PlayOptions, 'loop'>): PlaybackHandle;
```

## 移动与抛掷

### moveTo(x, y, options?)

移动到归一化桌面坐标 `(x, y) ∈ [0, 1]²`。

```ts
pet.moveTo(x: number, y: number, options?: MoveToOptions): void;

interface MoveToOptions {
  mode?: 'instant' | 'spring' | 'line';  // 默认 'spring'
  duration?: number;                     // line 模式时长 ms
}
```

### throwAt(angle, power?, options?)

以 `angle` 度方向、`power` 倍力度抛出，可通过 `options.acrossScreens` 覆盖本次抛掷是否允许跨屏。

```ts
pet.throwAt(angle: number, power = 1, options?: ThrowAtOptions): void;

interface ThrowAtOptions {
  acrossScreens?: boolean;  // 本次抛掷是否允许跨屏（默认继承宠物配置 true）
}
```

```ts
pet.setThrowAcrossScreens(enabled: boolean): void; // 运行时切换扔宠物是否跨屏
pet.getThrowAcrossScreens(): boolean;              // 查询当前配置
pet.setThrowSensitivity(sensitivity: boolean | number): void; // 运行时调整拖拽抛掷灵敏度（默认 1，越小越难触发，false/0 关闭）
pet.getThrowSensitivity(): number;                 // 查询当前灵敏度（0 = 关闭，> 0 = 开启）
```

### goHome() / setPosition(x, y) / getPose()

```ts
pet.goHome(): void;                       // 回初始锚点
pet.setPosition(x: number, y: number): void;  // 物理像素坐标
pet.getPose(): Pose;                      // { x, y, facing, ... }
```

### setSize(size, options?) / getSize()

运行时调整宠物画布宽度（px，高度按 16:9 自动计算），可在 `app.start()` 前后调用：

```ts
pet.setSize(size: number, options?: SetSizeOptions): void;
pet.getSize(): number; // 当前配置的画布宽 px（默认 462）

interface SetSizeOptions {
  anchor?: 'center' | 'top-left'; // 默认 'center'：以宠物视觉中心为锚点缩放并自动钳制在可见工作区内；'top-left' 保持左上角锚点
}
```

调整时会同步更新窗口尺寸、点击热区、边界反弹范围、气泡定位、初始锚点及随机游走距离缩放。

## 显示

```ts
pet.show(): void;
pet.hide(): void;
pet.setClickThrough(mode: 'auto' | boolean): void; // 运行时设置点击穿透模式
pet.getClickThrough(): 'auto' | boolean;           // 查询当前点击穿透模式
pet.squash(amount = 0.55): void;   // Q 弹挤压反馈
pet.playClickSound(): void;        // 手动播点击音效
```

`clickThrough` 三种取值：
- `'auto'`（默认）：透明区域穿透点击，鼠标移到宠物身体或菜单上时自动接收点击；
- `true`：整窗点击穿透，所有鼠标事件直接穿透到下层窗口；
- `false`：关闭点击穿透，窗口始终直接接收鼠标事件（不依赖光标位置轮询，适合多屏高 DPI 或 Linux Wayland 场景）。

## 睡觉

```ts
pet.sleep(): SleepResult;
pet.wake(): void;
pet.isSleeping(): boolean;

interface SleepResult {
  ok: boolean;
  reason?: 'no-sleep-animations' | 'already-sleeping' | 'locked';
}
```

## 占用锁

```ts
pet.acquireLock(options?: { ttl?: number }): LockHandle;
pet.releaseLock(): void;      // 无条件释放
pet.isLocked(): boolean;

interface LockHandle {
  readonly id: string;
  readonly expiresAt: number;
  renew(ttlMs?: number): number;  // 续期，返回新到期时间
  release(): void;
  readonly active: boolean;
}
```

锁过期自动释放；用户拖走宠物触发 `lock-released`（`reason: 'takeover'`），用户优先。

## 状态联动

```ts
pet.setStatus(level: number, text?: string, options?: StatusOptions): void;
pet.clearStatus(): void;

interface StatusOptions {
  terminal?: boolean;  // 终态：10s 气泡、不被随机链覆盖
}
```

`level` 索引 `animations.events.status` 数组，越界兜底到最后一档。

## 菜单

右键菜单默认留空，由调用方通过 `createPet({ menu })` 或下列方法指定与动态增删改：

```ts
pet.setMenuItems(items: MenuItemSpec[]): void;  // 全量替换
pet.addMenuItem(item: MenuItemSpec): void;      // 新增或按 id 更新单项
pet.removeMenuItem(id: string): void;           // 按 id 删除单项
pet.getMenuItems(): MenuItemSpec[];             // 查询当前菜单项

interface MenuItemSpec {
  id: string;                  // 点击时通过 menu-click 回传；传 '-' 渲染为分隔线
  label: string;               // 显示文案（分隔线忽略）
  group?: string;              // 同组且数量 ≥ 2 时自动收进子菜单
  children?: MenuItemSpec[];   // 嵌套子菜单项（支持三级及以上任意深度级联）
  enabled?: boolean;           // false 时隐藏该项
}
```

点击任意叶子菜单项会触发 `menu-click`（`{ menuId }`）；未配置任何可见菜单项时右键不会弹出空菜单框。多级 `children` 在屏幕边角处会自动翻转并并排展开，避免堆叠或裁切。

## 几何同步

显示器插拔时调用（一般无需手动，App 层自动刷新）：

```ts
pet.refreshGeometry(monitors, primaryIndex = 0): void;
pet.updateMonitors(monitors, primaryIndex = 0): void;
pet.dispose(): void;   // 销毁窗口
```

## 事件

```ts
pet.on(event, listener): Pet;
pet.off(event, listener): Pet;
```

完整事件表见[互动能力 → 事件订阅](/guide/interaction#事件订阅)。

## 完整示例

```ts
pet.on('click', ({ woke }) => {
  if (!woke) pet.say('别戳我啦', { duration: 2500 });
});

pet.on('drag-end', ({ vx, vy }) => console.log('甩出', vx, vy));

const lock = pet.acquireLock({ ttl: 30_000 });
pet.say('我被锁住啦，随便拖我试试（拖走 = 抢锁）');

await wait(3000);
if (lock.active) lock.release();
pet.clearStatus();
```
