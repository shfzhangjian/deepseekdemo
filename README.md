# 鎌倉高校前 1号踏切 · Golden Hour Walk

**在浏览器里，用第一人称重新走过《灌篮高手》的那个路口。**

[![在线试玩](https://img.shields.io/badge/%E2%96%B6-%E5%9C%A8%E7%BA%BF%E8%AF%95%E7%8E%A9%20Play%20Now-1f6f4a?style=for-the-badge)](https://shfzhangjian.github.io/deepseekdemo/)
[![Three.js](https://img.shields.io/badge/Three.js-r187%20WebGPU-000000?logo=threedotjs&logoColor=white)](#渲染管线)
[![TSL](https://img.shields.io/badge/TSL-VXGI%20%C2%B7%20HDR%20GI-2f6fb0)](#渲染管线)
[![Vite](https://img.shields.io/badge/Vite-8-646cff?logo=vite&logoColor=white)](package.json)

> **▶ 在线试玩：<https://shfzhangjian.github.io/deepseekdemo/>**
> 推荐使用支持 WebGPU 的桌面版 Chrome / Edge（113+），打开后点击「开始步行」并允许锁定鼠标。

![坂上经典机位：江之电正通过道口](screenshots/01_classic_train.jpg)

这是一个可实时行走的 **神奈川县镰仓市 · 镰仓高校前 1 号道口** 3D 重建：从坡道顶端望向相模湾，江之电单线铁轨横在坡底，后方是国道 134 号、七里滨海岸与远处的江之岛。整个场景基于最新版 **Three.js r187** 的 **WebGPU** 渲染器与 **TSL** 着色语言，使用 **VXGI 单次反弹 HDR 全局光照** 与 HDR 后处理链，在黄金时刻的低角度逆光下实时渲染。

所有模型、纹理、天空与海面均为**程序化生成**，运行时零外部资源请求。

---

## 目录

- [快速开始](#快速开始)
- [操作方式](#操作方式)
- [画面与光照](#画面与光照)
- [场景里有什么](#场景里有什么)
- [截图画廊](#截图画廊)
- [渲染管线](#渲染管线)
- [性能与自适应画质](#性能与自适应画质)
- [项目结构](#项目结构)
- [URL 参数与调试接口](#url-参数与调试接口)
- [视觉 QA 工具](#视觉-qa-工具)
- [已知限制](#已知限制)
- [English](#english)

---

## 快速开始

### 在线试玩

直接打开 **<https://shfzhangjian.github.io/deepseekdemo/>** —— 由 GitHub Pages 托管，构建产物位于仓库的 [`docs/`](docs/) 目录。

### 本地运行

```bash
npm install
npm run dev        # 开发服务器 http://127.0.0.1:5173
# 或者构建并预览生产版本（输出到 docs/）
npm run build
npm run preview    # http://127.0.0.1:4173
```

首次加载会程序化生成全部纹理并完成 VXGI 体素化，大约需要 1–2 秒；启动幕布上会显示构建进度。

---

## 操作方式

| 输入 | 动作 |
| --- | --- |
| `W A S D` / 方向键 | 步行（带真实行走的头部晃动与视角惯性） |
| 鼠标 | 环顾（点击画面锁定指针；未锁定时按住拖拽也可以转动视角） |
| `Shift` | 奔跑 |
| `C` | 蹲下 |
| `T` | 召唤江之电：警报响起 → 栏杆降下 → 列车通过 → 栏杆升起 |
| `E` | 切换自动曝光（自动测光 / 手动固定曝光） |
| `R` | 回到坂上经典机位 |
| `1`–`6` | 机位预设：坂上经典 / 道口近景 / 警报机 / 海侧回望 / 七里滨沙滩 / 坡道俯瞰 |
| `H` | 隐藏 / 显示 HUD |
| `M` | 开关环境音（程序合成的海浪声 + 道口警报铃） |
| `Esc` | 释放鼠标 |

启动幕布上也提供了「坂上经典机位 / 道口近景 / 警报机 / 海侧回望 / 七里滨沙滩」五个快捷机位，可以直接跳到最出片的构图。

---

## 画面与光照

- **黄金时刻**：太阳高度角约 9.5°，位于南偏西方向，形成低角度逆光 / 半逆光。海面有收束的高光闪烁路径，电线杆、护栏和列车在坡道上拖出长影。
- **VXGI 单次反弹全局光照**：静态几何体被体素化，通过锥体追踪计算间接漫反射与环境遮蔽（1 次反弹 + 时间滤波），使挡土墙背光面、坡道两侧建筑与列车底部都有来自地面与墙面的暖色反弹光。
- **HDR 管线**：太阳圆盘、海面高光、红色警报灯、车头灯与车厢内灯均为 HDR 自发光（>1），经 Bloom 产生自然的光晕；随后经过桶形畸变与色散、ACES 色调映射、暖高光 / 冷暗部的调色、暗角与 24fps 胶片颗粒，模拟运动相机质感。
- **自动曝光**：从 Beauty Pass 回读 12 个 HDR 测光点，分别用较快的收缩与较慢的释放时间常数收敛，并限制曝光范围以保持黄昏氛围；也可以在坡底强烈逆光下按 `E` 切到手动曝光。
- **材质粗糙度对比**：哑光材质（沥青、混凝土、道砟、砂石、旧涂料）与强反射表面（海面、车身清漆、车窗玻璃、钢轨顶面）形成鲜明的质感反差。
- **大气**：TSL 天空穹顶包含 Mie 散射日晕、卷云与地平线霞光；海面使用解析波浪、菲涅尔天空反射、岸线浪花与泡沫；远处江之岛、灯塔、防波堤、远山与船只随海雾衰减；全局 `FogExp2` 营造轻微海雾。
- **潮风侵蚀**：盐害白化的沥青、软化后的补缝裂纹、雨水流痕与青苔的混凝土挡土墙、砂浆砌石、锈蚀与波纹金属、褪色的路面白线、盲道砖与泛黄招牌，全部由 Canvas 2D 程序化绘制。

---

## 场景里有什么

- **空间结构**：约 13% 坡度的坡道向下通往道口，坡底短坡连接国道 134 号，再往前是海滨步道、海堤、沙滩台阶与七里滨沙滩、相模湾。`+X` 为西（画面右侧），`−Z` 朝向大海。
- **铁道**：道砟、枕木、双钢轨（锈蚀轨腰 + 磨亮的轨顶）、带黄色防滑板与护轨槽橡胶的道口铺板、电缆槽、路肩杂草；接触网支柱、腕臂、绝缘子，以及带弛度与吊弦的接触线 / 承力索。
- **道口设备**：四组栏杆机（黄黑相间栏杆、配重、警示灯，约 3 秒降下）、四组警报信号机（X 形交叉标志、交替闪烁的 HDR 红灯与点光源、方向指示箭头、扬声器、`鎌倉高校前1号踏切` / `踏切あり` 铭牌）、告示牌、凸面镜，以及停止线、斑马线、学校周边、禁止停车、限速 30、公交站牌等标志和路面「止まれ / 停车」字样。
- **江之电 2001F**：两节编组的复古绿 + 奶油色涂装，带腰线、反光车窗与暖色车厢内景（吊环、座椅、司机）、圆形 HDR 头灯、红色尾灯、方向幕、落在接触线上的受电弓、转向架与车底设备。约 28 秒一个循环：警报 → 落杆 → 通过 → 抬杆。
- **街道生活**：带变压器与密集下垂电线的电线杆、白色轻型厢车、停靠的小车、轻卡、行驶中的 MPV、踏板车与自行车、自动售货机、路锥、花箱、冲浪店与海边食堂、江之电站牌、带弧形塔楼的白色校舍、台地住宅、棕榈、黑松、绿篱、藤蔓与三角梅。
- **远景**：江之岛剪影与江之岛海烛灯塔、伊豆 / 大岛山脊、船只、浮标、防波堤与消波块、海鸥。

---

## 截图画廊

| 坂上经典机位 | 道口近景 |
| :---: | :---: |
| ![坂上经典机位](screenshots/01_classic_train.jpg) | ![道口近景](screenshots/02_crossing_close.jpg) |
| **警报机与栏杆** | **海侧回望坡道** |
| ![警报机与栏杆](screenshots/03_signal_barrier.jpg) | ![海侧回望坡道](screenshots/04_seaside_lookback.jpg) |
| **七里滨沙滩远眺江之岛** | **坡道俯瞰** |
| ![七里滨沙滩远眺江之岛](screenshots/05_beach_enoshima.jpg) | ![坡道俯瞰](screenshots/06_overview.jpg) |
| **启动幕布** | **步行 HUD** |
| ![启动幕布](screenshots/ui_curtain.jpg) | ![步行 HUD](screenshots/ui_hud.jpg) |

> 以上截图均由无头 Chrome + WebGPU 在实际运行中截取（1600×900，`q=high`）。

---

## 渲染管线

`src/render.js` 在 `WebGPURenderer` 之上构建了 `THREE.RenderPipeline`：

1. **VXGI 预处理**（视空间法线 + 速度，MRT）→ `vxgi()` 锥体追踪的**间接漫反射 + 环境遮蔽**，1 次反弹并做时间滤波。静态几何体位于图层 0 参与体素化；动态物体（列车、栏杆、警示灯、行驶车辆、海鸥）位于图层 1，不被体素化但仍接收 GI 并投射阴影；天空、海面与远景位于图层 2。
2. **HDR 环境**：由同一套天空模型生成的等距柱状 HDR 环境贴图驱动 PBR 高光 / 漫反射 IBL，配合投射阴影的平行光太阳（4096² PCF 阴影贴图）与柔和的半球补光。
3. **Beauty Pass**（4× MSAA）后接 TSL 后处理链：Bloom → 桶形畸变 + 横向色散 → ACES 色调映射 → 轻度调色（暖高光 / 冷暗部、饱和度）→ 暗角 → 24fps 胶片颗粒。
4. **自动曝光**：按真实时钟从 Beauty Pass 回读 HDR 测光点，使用独立的收缩 / 释放时间常数收敛，并钳制在保留黄昏氛围的范围内。

依赖只有 `three@0.187`（WebGPU 构建）与开发期的 `vite` / `playwright`，没有其他运行时依赖。

---

## 性能与自适应画质

`q=high` 档面向独显 60fps。在核显或移动设备上，`src/main.js` 中的自适应控制器会在帧率持续约 2 秒低于 26fps 时自动降档：

| 档位 | VXGI 分辨率 / 锥体数 | 阴影贴图 | 渲染比例 |
| --- | --- | --- | --- |
| `high` | 176 / 4 | 4096 | 1.5 |
| `medium` | 128 / 3 | 2048 | 1.25 |
| `low` | 96 / 2 | 1024 | 1.0 |
| `minimal` | 80 / 1 | 1024 | 0.8 |

所有档位都保留 VXGI、IBL 与阴影。当前档位、帧率与曝光值会实时显示在 HUD 右上角。

---

## 项目结构

```
index.html              页面外壳：启动幕布、HUD、操作提示
src/config.js           世界常量、太阳方向、高度 / 可行走判定函数
src/textures.js         程序化纹理库、标志与铭牌（Canvas 2D → CanvasTexture）
src/environment.js      TSL 天空、海面、江之岛与远景、海雾、HDR 环境贴图、太阳光
src/world.js            地形、道路与标线、铁道、挡土墙、建筑、植被
src/props.js            道口设备、江之电 2001F、接触网、电线杆与电线、标志、车辆、街道细节
src/render.js           WebGPU 管线：VXGI、MSAA Beauty Pass、Bloom、镜头效果、颗粒、自动曝光
src/main.js             启动流程、第一人称控制器（头部晃动、FOV 变化）、HUD、环境音、自适应画质
src/style.css           界面样式
scripts/                构建后处理与 Playwright 视觉 QA 工具
docs/                   GitHub Pages 托管的构建产物（由 npm run build 生成）
screenshots/            README 展示用截图
references/             开发时参考的实景照片与模块契约 docs
```

---

## URL 参数与调试接口

便于截图与回归测试：

- `?q=high|medium|low|minimal` 锁定画质档位
- `?autostart=1&ui=0&view=classic&freeze=1` 跳过启动幕布、隐藏 UI 并直接进入指定机位
- `train=<0..1>`、`crossing=1` 设置列车相位与道口状态
- `ev=<n>` 手动指定曝光值

控制台里还可以使用 `window.__app`：`freeze(bool)`、`setView(name)`、`teleport(x, z, look, eye)`、`setTrainPhase(p)`、`setCrossing(on)`、`setExposure(v)`、`setQuality(tier)`、`getQuality()`、`info()`。

---

## 视觉 QA 工具

开发服务器运行在 `http://127.0.0.1:5199` 时（或传入其他地址）：

```bash
node scripts/shoot.mjs                     # 六个标准机位 → shots/
node scripts/snap.mjs shots/tmp '[{"name":"x","x":0.4,"z":9.6,"look":[2.4,3.4,-30]}]'
node scripts/interact.mjs                  # 启动界面、HUD、行走、鼠标环视、快捷键冒烟测试
node scripts/crop.mjs in.png x y w h out.png 3
node scripts/perf.mjs                      # 帧率采样
```

无头 Chrome 以 `--enable-unsafe-webgpu --use-angle=d3d11` 启动；在没有独显的机器上，无头合成器会限制帧率，因此截图统一锁定 `high` 档，真实性能请以交互运行时的 HUD 读数为准。

---

## 已知限制

- 全部纹理由程序在启动时生成（约 1–2 秒），运行时不发起任何网络请求。
- 推荐使用支持 WebGPU 的桌面版 Chrome / Edge；其他浏览器可能回退到 WebGL2 后端，VXGI 等特性可能不可用或表现不同。
- 远景（江之岛、大岛、伊豆山脊）在尺度与雾效上做了艺术化处理，使其在坡上经典构图中更清晰。
- 道口近景在自动曝光完全拉满时略偏亮，可随时按 `E` 切到手动曝光微调。

---

## English

A real-time, first-person walkable reconstruction of the **Kamakurakokomae No.1 railway crossing** (Enoden / Shichirigahama / Route 134 / Sagami Bay / Enoshima) at golden hour, built with **Three.js r187** on the **WebGPU** backend, **TSL**, **VXGI 1-bounce HDR global illumination**, and an HDR post-processing chain (bloom, lens distortion, ACES, grade, grain, metered auto exposure).

**Live demo:** <https://shfzhangjian.github.io/deepseekdemo/> — click **开始步行** (or press `Enter`), then walk with `WASD`, look with the mouse, `Shift` to run, `T` to summon the Enoden train, `E` to toggle auto exposure, `1`–`6` for camera presets, `H` to hide the HUD, `M` for ambient audio.

Everything — geometry, textures, sky, ocean and sound — is generated procedurally at boot; there are no runtime assets or network requests. `npm install && npm run dev` starts the dev server, `npm run build` outputs the deployable site to `docs/`.
