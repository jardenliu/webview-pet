# 物理与拖拽

桌面宠物最重要的就是「手感」。本页讲拖拽跟手、甩抛、弹弓、落地弹跳与多屏行为。

## 物理参数

全局默认在 `new PetApp({ physics })` 里配，单只宠物可在 `createPet({ physics })` 覆盖：

```ts
const app = new PetApp({
  physics: {
    gravity: 1400,          // 下落加速度 px/s²
    restitution: 0.78,      // 落地能量保留 0..1（越大弹得越高）
    groundFriction: 0.995,  // 地面摩擦系数（每秒）
    ceilingBounce: false,   // 是否能撞到天花板弹回
    throwPower: 1,          // 抛掷力度全局倍率
    petCollision: true,     // 多宠动量守恒碰撞
    confineToScreen: false, // 抛出 / 漫游锁在当前屏
  },
});
```

| 参数 | 默认 | 说明 |
|---|---|---|
| `gravity` | 1400 | 越大下落越「重」 |
| `restitution` | 0.78 | 落地弹跳衰减 |
| `groundFriction` | — | 落地后水平速度衰减 |
| `ceilingBounce` | false | 打开后上抛能撞天花板 |
| `throwPower` | 1 | 所有抛掷初速乘以它 |
| `throwSensitivity` | 1 | 拖拽抛掷触发灵敏度（正数，越小越难触发；`false` / `0` 关闭拖拽抛掷） |
| `petCollision` | true | 多宠物间碰撞交换动量 |
| `confineToScreen` | false | 锁屏，不穿越到其他显示器 |

## 拖拽手感

- **弹簧跟手**：拖动时宠物以临界阻尼子步弹簧追指针，跟手顺滑、无过冲且松手不跳变；
- **轻放与甩抛**：普通拖拽松手、减速放下、短暂暂停放下或触发 `pointercancel` 都会稳稳停住，只有达到明确甩动速度与位移阈值时才会触发抛掷沿抛物线飞出、落地弹停；抛出和撞墙反弹时自动按速度方向翻转朝向并施加平滑身体前倾（`throwVisualPose`），静止时回正；
- **灵敏度可调**：通过 `throwSensitivity`（应用级 `PetAppOptions`、单宠 `PetConfig` / `physics`，或运行时 `pet.setThrowSensitivity()`）控制触发难度，设为 `false` 或 `0` 可关闭拖拽抛掷（程序化 `pet.throwAt()` 仍可用）；
- **顶边与工作区稳定**：Windows 下自动读取可见工作区（`screenWorkArea`）并保持原生窗口顶边不低于 `minWindowTopY(area, panel)`，避免拖至顶部松手后被桌面顶栏（如 MyDock 或顶部任务栏）强行下压；贴顶/贴底时气泡自动避让不裁切；
- **弹弓**：快速单击后再拉开并松手（达到最小拉距时触发），方向与力度由拉伸向量决定；
- **拖拽动画**：拖拽期间播放 `animations.drag` 池里的动画；
- **Q 弹反馈**：落地 / 挤压时播放 squash 形变，`pet.squash(amount)` 也可手动触发。

拖拽事件：

```ts
pet.on('drag-start', ({ x, y }) => {});
pet.on('drag-end', ({ x, y, vx, vy }) => {});        // vx/vy = 松手初速
pet.on('throw-start', ({ x, y, vx, vy }) => {});
pet.on('throw-end', ({ x, y, reason }) => {});       // reason: 'rest' | ...
```

## 程序化移动与抛掷

```ts
// 移动到归一化坐标 (0..1) × (0..1)，相对于桌面工作区
pet.moveTo(0.5, 0.35, {
  mode: 'spring',     // 'instant' 瞬移 | 'spring' 弹簧 | 'line' 匀速
  duration: 800,      // line 模式的时长 ms
});

pet.throwAt(60, 1.2); // 朝 60° 方向、1.2 倍力度抛出（可选第三个参数 { acrossScreens: false }）
pet.setThrowAcrossScreens(false); // 运行时切换扔宠物是否跨屏
pet.goHome();          // 回到初始锚点
pet.setPosition(x, y); // 直接设置物理像素坐标
pet.setSize(360);      // 运行时调整画布宽度（px）
pet.getPose();         // { x, y, facing, ... } 查询当前位姿
```

## 多屏

- 抛掷默认允许**穿越屏幕边界**落到另一块显示器上（`throwAcrossScreens: true`）；可在 `new PetApp({ throwAcrossScreens: false })`、`createPet({ throwAcrossScreens: false })`、运行时 `pet.setThrowAcrossScreens(false)` 或单次 `pet.throwAt(angle, power, { acrossScreens: false })` 中关闭，关闭后扔出时会在当前屏幕边缘反弹；
- 若设置 `physics.confineToScreen: true`，抛掷与自主漫游都会锁在当前屏；
- 显示器插拔时窗口几何自动刷新，`pet.refreshGeometry()` / `pet.updateMonitors()` 可手动同步；
- `position.corner` 锚定的是**主屏**工作区角落：`'top-left' | 'top-right' | 'bottom-left' | 'bottom-right' | 'center'`。

## 点击穿透

窗口整体透明置顶，默认按 `'auto'` 策略工作：**只有宠物身体命中框**响应鼠标，其余像素穿透到下层应用，不挡工作。可通过 `clickThrough` 参数在创建时或运行时控制是否穿透点击：

```ts
// 创建时配置（PetAppOptions 或 PetConfig）
clickThrough: 'auto', // 'auto'（默认：透明区穿透，身体可点击） | true（整窗穿透点击） | false（关闭穿透，窗口直接接收点击）

// 运行时切换
pet.setClickThrough(true);   // 开启整窗点击穿透（鼠标点穿宠物窗）
pet.setClickThrough(false);  // 关闭点击穿透（窗口直接接收鼠标事件）
pet.setClickThrough('auto'); // 恢复透明区自动穿透
pet.getClickThrough();       // 查询当前模式
```

```ts
hitBox: { x0: 200, y0: 80, x1: 440, y1: 360 },  // 640×360 画布坐标
hoverReleaseMs: 400,                            // 指针离开身体后延迟释放 ms
```

不配 `hitBox` 时使用默认命中区；在 `clickThrough: false` 模式下窗口直接接收鼠标事件，无需光标轮询。
