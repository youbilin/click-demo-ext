# ClickVideo v5 M3 技术方案：真高模 `.glb` 3D 资产库与可选 Blender `bpy` 光追管线

> **核心教训**：v4.5 实测已经彻底证明——靠大模型临场手写 `BoxGeometry`、`CylinderGeometry`、`TubeGeometry` 去拼手机、机柜、管道、锁头，**永远达不到工业级 3D 质感**。真要做 3D，就必须用 **真正的 3D 高模资产（`.glb`）** 与 **专业离线光追引擎（可选 Blender `bpy`）**。

---

## 1. 划清 3D 边界：什么该用代码，什么必须用高模

| 3D 场景需求 | v5 强制方案 | 严禁做法 |
| --- | --- | --- |
| **抽象氛围背景**（粒子地形、星云点云、液态 Shader） | Three.js 程序化生成层（`createTerrainLayer` / `createParticleCloudLayer` / `createLiquidLayer`） | — |
| **真实工业/科技物体**（手机、笔记本、服务器机柜、路由器、基站、芯片、地球、机械零件） | **加载真高模 `.glb` 资产**（内置 CC0 库或 `~/.clickvideo/models-3d/`，经 `GLTFLoader` + `RoomEnvironment` PBR + 法线/粗糙度贴图渲染） | **严禁用 `BoxGeometry` / `TubeGeometry` 手搓塑料管道、玩具锁头或光秃方块机柜！** |
| **电影级光追 / 复杂物理拆解**（爆炸视图、流体/布料、真实玻璃折射、微缩影棚） | **可选 Blender Headless (`bpy`) 离线渲染通道**（Cycles / EEVEE 渲染透明序列或高清 MP4 段，无损接入 ClickVideo 时间轴） | 强行用 WebGL 假材质硬顶 |

---

## 2. 三层 `.glb` 真高模资产库与加载器

### 2.1 目录结构与热发现（复用 `assets-library.mjs` 安全机制）
```text
packages/visual-skills/models-3d/        # 内置轻量 CC0/MIT 真高模（经 Draco/Meshopt 压缩，单模 < 1.5MB）
├── manifest.json                        # ID、分类、许可证、默认朝向、可替换屏幕材质名、建议景别
├── smartphone-pro.glb                   # 真倒角圆润高模手机（带独立 Screen 材质槽支持动态贴图！）
├── server-rack-industrial.glb           # 真网格散热孔 + 真实导轨 + 玻璃门工业机柜高模
├── globe-stylized.glb                   # 精致微缩科技地球高模（带经纬/陆地凸起）
├── router-gateway.glb                   # 工业路由网关高模
└── laptop-studio.glb                    # 精致笔记本电脑高模

~/.clickvideo/models-3d/<id>/            # 用户本地热扩展目录（拖入任意 .glb 零重启即用！）
├── model.glb
└── meta.json                            # 可选：名称、标签、屏幕材质槽名
```

### 2.2 统一标准化加载器 `loadModel3D(src, opts)`（`packages/scene-runtime/kit/models-3d.js`）
解决外部 `.glb` 模型尺寸不一、朝向乱七八糟、暗黑无高光的常见坑：
1. **自动居中与单位归一化**：计算 `Box3` 包围盒，将模型底面精准对齐 `y = 0`，最大边缩放到指定 `targetHeight`（如 `3.2` 单位），绝不出现模型飞天、倒插地或小到看不见；
2. **动态屏幕材质注入（`screenMaterialName`）**：针对手机/笔记本 `.glb`，自动定位其屏幕 Mesh 材质并替换为高 DPI 动态 `CanvasTexture`（支持实时微信聊天、代码界面或真实录屏），保持 `toneMapped: false` 防 Bloom 过曝；
3. **自动 PBR 增强与阴影开启**：遍历全部子 Mesh 开启 `castShadow = receiveShadow = true`，校正 `envMapIntensity`，并将 HDR Bloom 阈值严控在 **`>= 1.08`**；
4. **安全校验**：`asset-host.mjs` 新增 `/models-3d/` 路由，仅允许 `.glb` 二进制文件且单文件上限 `32MB`，严格校验 `insideRoot` 防路径穿越，渲染期 0 外网请求。

---

## 3. 可选本机 Blender (`bpy`) 光追渲染通道（参考 `Qwen-MM-Plugins/code2video`）

针对追求 **Apple 发布会 / 硬件茶谈 / Blender Cycles 级** 极致 3D 拆解的创作者，ClickVideo 新增可选的轻量 Blender 适配层（**零强依赖**：未安装 Blender 时自动优雅降级至 `.glb` Three.js 管线）：

### 3.1 `packages/engine/render/blender-runner.mjs`
1. **自动探测**：扫描 `CLICKVIDEO_BLENDER_PATH`、`PATH` 与 Windows 常见目录（`C:\Program Files\Blender Foundation\Blender *\blender.exe`），返回 `{ available, version, path, gpuBackend }`（在 RTX 4060 上自动优先启用 `OPTIX / CUDA` GPU 光追！）。
2. **安全隔离执行**：
   - 运行 `blender --background --factory-startup --python <script.py> -- --output <dir> --width 1920 --height 1080 --fps 30 --frames <N>`；
   - 静态校验 Python 渲染脚本（禁止 `subprocess`、`urllib`、`requests`、`socket`、`os.system` 等外网/提权调用）；
   - 带硬超时与 `AbortSignal` 取消清理。
3. **双输出模式无缝接入 ClickVideo 时间轴**：
   - **完整镜头片段模式**：输出高质量 H.264 MP4，直接作为 `tracks.visual[]` 中的 `video-clip` 镜头接入，自动享受 ClickVideo 的 **男声/女声 TTS、宋体/楷体词级字幕、Score Engine 配乐、调内转场与全片母带混音**；
   - **透明 Alpha 精灵模式**：输出带透明背景的 PNG 序列或 WebM VP9 Alpha，直接叠在 ClickVideo 2.5D 精绘舞台之上，实现真正的 **光追 3D 主角 + 2D 精排矢量图形无缝融合**！

### 3.2 关键帧预览优先策略（绝不盲渲几百帧）
调用 `render_blender_shot` 时强制支持 `previewFrames: [1, 30, 60]` 快速渲染 3 张低采样（`32 samples + OpenImageDenoise`）1080p 静帧，供 Agent 与用户通过 **Cold-Read 冷读验收** 后，再执行全序列渲染。
