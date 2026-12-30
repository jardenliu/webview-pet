# PetApp

应用级容器：管理 webview 生命周期、多宠物窗口、托盘与显示器几何。

```ts
import { PetApp } from 'webview-pet';

const app = new PetApp(options?);
```

## PetAppOptions

```ts
interface PetAppOptions {
  physics?: Partial<PhysicsParams>;        // 全局默认物理参数
  throwAcrossScreens?: boolean;             // 扔宠物是否允许跨屏，false 时锁在当前屏反弹（默认 true）
  throwSensitivity?: boolean | number;      // 全局默认拖拽抛掷灵敏度（正数，越小越难触发；false/0 关闭；默认 1）
  menu?: MenuItemSpec[];                    // 全局默认右键菜单项（默认留空，可被 PetConfig.menu 覆盖）
  tray?: TrayOptions;                      // 托盘图标与菜单，省略则无托盘
  taskbarWatchdog?: boolean;               // Windows：周期性重申跳过任务栏（默认 true）
  topmostWatchdog?: boolean | number;      // 周期性重申置顶（true=10s，数字=间隔 ms，false 关闭；macOS/Windows 默认 true，Linux 默认 false）
  alwaysOnTop?: boolean;                   // 窗口置顶（默认 true）
  clickThrough?: boolean | 'auto';         // 点击穿透策略（'auto'=透明区穿透，true=整窗穿透，false=不穿透直接接收点击；默认 'auto'）
  visibleOnAllWorkspaces?: boolean;        // 跨虚拟桌面 / Spaces 显示（默认 true）
  showInFullscreen?: boolean;              // macOS：覆盖在原生全屏应用之上（默认 true）
  macosAccessory?: boolean;                // macOS：Accessory 策略，隐藏 Dock 图标并支持覆盖全屏（默认 true）
  devtools?: boolean;                      // 打开 webview devtools
  keepAliveAfterClose?: boolean;           // 全部窗口关闭后保持进程（默认 false）
  platform?: string;                       // 覆盖宿主平台标识（默认 process.platform）
}
```

## 方法

### createPet(config)

创建一只宠物。可在 `start()` 之前或之后调用（`start()` 之前创建的宠物会在启动时统一亮起，之后创建的会立即挂载窗口）。

```ts
const pet = app.createPet(config: PetConfig): Pet;
```

- `config.id` 必须唯一，重复会抛错；
- 返回的 [Pet](./pet) 实例承载全部交互 API。

### start()

启动应用并显示全部宠物窗口。

```ts
await app.start(): Promise<void>;
```

### getPet(id) / getPets() / removePet(id)

```ts
app.getPet('bean'): Pet | undefined;
app.getPets(): Pet[];
app.removePet('mochi'): void;
```

### notify(title, body?)

发送系统通知。

```ts
app.notify('构建完成', '去看看小宠物吧'): void;
```

### quit()

关闭全部窗口并退出应用。

```ts
app.quit(): void;
```

### getMonitors() / getPrimaryIndex()

查询显示器几何（物理像素）。

```ts
app.getMonitors(): MonitorLike[];
app.getPrimaryIndex(): number;
```

## 事件

```ts
app.on(event, listener): PetApp;
app.off(event, listener): PetApp;
```

| 事件 | 载荷 | 说明 |
|---|---|---|
| `ready` | — | 应用就绪 |
| `quit` | — | 即将退出 |
| `pet-added` | `Pet` | 宠物创建后 |
| `pet-removed` | `Pet` | 宠物移除后 |

## 示例：多宠物 + 托盘

```ts
const app = new PetApp({
  physics: { gravity: 1400, restitution: 0.78 },
  tray: { /* ... */ },
  taskbarWatchdog: true,
});

app.createPet({ id: 'bean', /* ... */ });
app.createPet({ id: 'mochi', /* ... */ });

app.on('pet-removed', (pet) => console.log('bye', pet.name));

await app.start();
```
