# 互动能力

气泡说话、状态联动、睡觉、占用锁、右键菜单与事件订阅。

## 气泡说话（say）

```ts
pet.say('你好呀~', {
  duration: 4000,          // ms，0 = 常驻直到被替换
  image: './cat.png',      // 气泡配图（http(s) 或绝对路径）
  anim: true,              // 联动 events.whisper 动画
  facing: 'left',          // 旁白期间强制朝向
});

pet.clearBubble();         // 立即收起气泡
```

- 气泡自动排优先级：新消息可顶掉旧的，限时消失；
- 全局行为可调：`bubble: { durationMs, maxWidthRatio }`；
- 字体可定制：`font: { family, size, file }`（file 支持 ttf/otf，自动下发给渲染层）。

## 状态联动（setStatus）

把外部状态（如 AI 工作阶段）映射到动画 + 气泡：

```ts
// events.status 是按档位排列的动画池
pet.setStatus(0, '思考中…');           // 播 status[0] 动画 + 气泡
pet.setStatus(4, '完成！', { terminal: true });  // 终态：长气泡、不再自转
pet.clearStatus();
```

- `status[level]` 越界兜底到最后一档；
- `terminal: true` 的状态显示 10 秒气泡且不会被随机链覆盖。

## 睡觉（sleep / wake）

```ts
const result = pet.sleep();
// { ok: true } 或 { ok: false, reason: 'no-sleep-animations' | 'already-sleeping' | 'locked' }

pet.isSleeping();   // boolean
pet.wake();         // 强制叫醒
```

- 睡着后进入 `start → loop → end` 三段式循环；
- **睡着拒扰**：点击 / 拖拽会得到拒绝气泡（`sleepTexts.refuse`），点击可叫醒；
- 台词可定制：

```ts
sleepTexts: {
  start: ['好困……我先睡一会儿。'],
  end: ['唔……我醒了。'],
  refuse: ['我在睡觉，别烦我……'],
}
```

## 占用锁（acquireLock）

第三方（比如一个 AI agent）想独占宠物时用锁；**用户拖走即抢锁**（用户优先）：

```ts
const lock = pet.acquireLock({ ttl: 30_000 });

lock.active;          // 是否仍持有
lock.expiresAt;       // 到期时间戳
lock.renew(10_000);   // 续期，返回新到期时间
lock.release();       // 提前释放

pet.isLocked();
pet.releaseLock();    // 无条件释放当前锁
```

- 锁过期自动释放；被用户抢走时触发 `lock-released`（`reason: 'takeover'`）；
- 睡觉时 `acquireLock` 会失败（`sleep()` 返回 `reason: 'locked'` 反之亦然）。

## 右键菜单

右键菜单**默认留空**，完全由调用方按需指定——既可以在 `createPet({ menu })` 时初始化，也可以在运行时动态增删改：

```ts
const pet = app.createPet({
  id: 'bean',
  assetsDir,
  animations: { idle: ['待机呼吸'], sleep: [{ start: ['睡'], loop: ['睡循环'], end: ['醒'] }] },
  menu: [
    { id: 'sleep', label: '睡觉' },
    { id: 'home', label: '回到初始位置' },
    { id: '-', label: '' }, // 分隔线
    { id: 'feed', label: '投喂小鱼干', group: '互动' },
    { id: 'pet', label: '摸摸头', group: '互动' },
    {
      id: 'actions',
      label: '动作',
      children: [
        {
          id: 'cat:small',
          label: '小动作',
          children: [
            { id: 'sing', label: '哼歌摇摆' },
            { id: 'stretch', label: '伸懒腰' },
          ],
        },
      ],
    },
  ],
});

// 运行时动态增减 / 更新
pet.addMenuItem({ id: 'stretch', label: '伸懒腰', group: '互动' });
pet.removeMenuItem('stretch');

pet.on('menu-click', ({ menuId }) => {
  if (menuId === 'sleep') {
    if (pet.isSleeping()) pet.wake();
    else pet.sleep();
  } else if (menuId === 'home') {
    pet.goHome();
  } else if (menuId === 'feed') {
    pet.say('嗷呜，谢谢！');
  } else if (menuId === 'pet') {
    pet.say('嘿嘿~');
  }
});
```

- 未配置任何菜单项时，右键不会弹出空菜单框（`context-menu` 事件仍会触发，方便自行监听或动态填充）；
- 同 `group` 且数量 ≥ 2 的项自动收进子菜单，单项则平铺显示；
- 通过 `children` 可构建三级及以上任意深度的级联子菜单；主菜单与子菜单在屏幕角落会按可见工作区自动翻转、并排展开且不与祖先菜单堆叠遮挡；
- 打开右键菜单时会自动暂停进行中的漫游移动，点击宠物关闭菜单后紧接着拖拽也不会误触发弹弓；
- `id: '-'` 渲染为分隔线，`enabled: false` 可临时隐藏某项。

## 事件订阅

```ts
pet.on(event, listener);   // 返回 this，可链式
pet.off(event, listener);
```

| 事件 | 载荷 | 说明 |
|---|---|---|
| `ready` | — | 窗口就绪 |
| `click` | `{ x, y, button, woke }` | 点击；`woke` = 刚叫醒 |
| `drag-start` / `drag-end` | `{ x, y, vx, vy }` | 拖拽起止（end 含松手初速） |
| `throw-start` / `throw-end` | `{ x, y, vx, vy, reason }` | 抛掷起止 |
| `move-ended` | `{ x, y }` | moveTo / 漫游到达 |
| `sleep-started` / `sleep-ended` | — | 睡着 / 醒来 |
| `sleep-request` | `{ action: 'sleep' \| 'wake' }` | 睡眠请求被接受前 |
| `menu-click` | `{ menuId }` | 菜单项点击 |
| `context-menu` | `{ x, y }` | 右键事件（无菜单项时仍触发，不弹空框） |
| `pose` | `Pose` | 位姿持续上报 |
| `playback` | `PlaybackReceipt` | 播放状态变化 |
| `ended` | `{ name, source }` | 某动画自然播完 |
| `lock-acquired` / `lock-released` | `{ id, expiresAt }` / `{ id, reason }` | 锁生命周期 |
| `error` | `{ message }` | 渲染层错误 |
| `close` | `{ preventDefault() }` | 窗口关闭前（可拦截） |

`PetApp` 层面还有 `ready` / `quit` / `pet-added` / `pet-removed`。

## 托盘与通知

```ts
const app = new PetApp({
  tray: { /* 托盘图标与菜单 */ },
  taskbarWatchdog: true,   // Windows 任务栏占位守护
  devtools: false,         // 打开 webview 调试器
});

app.notify('构建完成', '去看看小宠物吧');
```
