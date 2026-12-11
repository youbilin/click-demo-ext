# ClickVideo v3 优化升级总览与实施路线图（Roadmap）

> **核心定位**：ClickVideo 是一款 **100% 本地优先、开源免费** 的产品演示与通用科技/知识类视频工作室。  
> v3 的目标不是堆砌噱头功能，而是把现有全链路从“功能完备”推进到 **“渲染极速、成片像发布会、资产可扩展、AI 生态一 Key 打通、下载双击即用”** 的生产级体验。

---

## 1. v3 架构原则与边界共识

在设计评审中，以下核心边界已明确锁定，作为 M1–M4 的共同约束：

1. **创作入口与 AI 编排边界**
   - **ClickVideo Studio 保持专注**：聚焦 **「录制 + 多轨 NLE 精剪 + 手工/模板装配 + 封面与 ADR 配音棚」**，**不在 Studio 内嵌 LLM 聊天框**。
   - **自然语言一键编排归属外部 AI Agent + MCP**：选题拆解、脚本撰写、分镜编排、自动录屏与全流程串联继续通过 43+ 工具的本地 MCP Server 交给外部 Agent 完成。
   - **通用题材优先**：Visual Skills、模板与示例面向 **产品演示、操作教程、知识科普、数据叙事、发布宣传、混剪** 等任意视频题材，不再局限于介绍 GitHub 仓库。

2. **双层本地资产架构（Skills & BGM）**
   - **内置精简核心**（随仓库/安装包提供，保证离线零配置可用）+ **本机用户资产库**（`~/.clickvideo/skills/` 与 `~/.clickvideo/bgm/`）。
   - 支持用户自行下载/放入资源、在 Studio 拖拽导入、目录热发现，并与 MCP 共享同一份索引；预留可选免版权清单按需下载与 SHA-256 校验能力。

3. **Engine 统一双渲染管线**
   - `capture-step`、`video-clip` 与纯 `canvas2d` 场景走 **原生 Skia（`@napi-rs/canvas`）原始 RGBA 直通 FFmpeg 硬件编码**；
   - 含复杂 HTML/CSS/Three.js 的 DOM 场景按段走 **并行 Chromium Worker**，最终由 FFmpeg 统一合轨与混音；
   - **MCP、CLI 与桌面端 Studio 100% 共享同一套 Engine 渲染器**，消除前后端画质与字幕差异。

4. **全链路兼容与安全红线不变**
   - 保持 `packages/core/` 与 `apps/extension/` **零第三方运行依赖**；
   - Schema v4 字段采用 **向后兼容增量扩展**（旧工程无痛升级，`.clickdemo.json` 跨端交接格式永久兼容）；
   - 密钥仅存系统凭据库（Windows DPAPI），严禁明文落盘；PII 脱敏维持像素级破坏性重写。

5. **v3 明确延后项（Non-Goals）**
   - 实时摄像头人像抠像/背景虚化（待实机硬件与低开销方案成熟后再评估）；
   - macOS SwiftUI 原生端（继续保持 Phase 4 排期，但 v3 所有工程格式、资产目录与 Engine 协议继续保持 macOS 零改造兼容）。

---

## 2. 文档地图

| 文档 | 内容范围 |
| --- | --- |
| [ROADMAP.md](./ROADMAP.md) | 本文档：v3 架构共识、M1–M4 里程碑排期、模块归属与总验收标准 |
| [DUAL_PIPELINE_RENDERER.md](./DUAL_PIPELINE_RENDERER.md) | **M1 技术方案**：Engine 统一双管线调度、Skia RGBA 直通、并行 Chromium 切片、硬件编码探测与 FFmpeg 转场合轨 |
| [ASSETS_MOTION_AND_AI.md](./ASSETS_MOTION_AND_AI.md) | **M2 & M3 技术方案**：双层 Skills/BGM 资产库、转场引擎与全局 SFX、动效升级与 5 套新通用 Skills、字幕进阶、阿里云百炼一 Key 全栈适配 |
| [WINDOWS_PACKAGING_AND_RELEASE.md](./WINDOWS_PACKAGING_AND_RELEASE.md) | **M4 技术方案**：Windows WGC 60fps + WASAPI 系统内录、FFmpeg + Node Sidecar 零门槛安装包、GitHub Release 自动发版、Chrome 商店与品牌收口 |

---

## 3. 分阶段里程碑与验收标准（M1 → M4）

实施顺序严格按 **性能底座 → 画面与资产质变 → 云端 AI 全栈 → 原生采集与分发收口** 推进，每完成一个里程碑独立验收并推送 `main`。

### M1：Engine 统一双管线极速渲染

- **核心问题**：当前单进程 Chromium 逐帧 PNG 截屏 + SwiftShader 软渲 + `libx264` 软编，60 秒 720p30 耗时约 4 分 50 秒（~6 fps），1080p60 需要 10+ 分钟，严重制约日常迭代。
- **关键交付**：
  1. 硬件编码器自动探测（`h264_nvenc` / `h264_qsv` / `h264_amf` 实测可用性，失败无缝回退 `libx264`）；
  2. Fast Track（Skia `@napi-rs/canvas` 原始 `rgba` 管道直推 FFmpeg）承接 `capture-step`、`video-clip` 与 `canvas2d` 场景，统一复用打字机、摄像头 PiP 与 Skia 字幕渲染；
  3. DOM/WebGL Track 按场景分片启用 2–4 路并行 Chromium Worker + CDP 高速抓帧，支持本机 GPU 通道优先、SwiftShader 兜底；
  4. 导出档位预设：`draft`（720p30 快速审片）与 `master`（1080p60 高质成片），支持精确取消与进度聚合。
- **验收标准（DoD）**：
  - 60 秒纯录屏/Canvas 混合工程 1080p60 导出耗时压至 **60 秒以内**；
  - 60 秒含 DOM/Three.js 混合工程相对当前基线提速 **4–8 倍**；
  - Skia 路径与 Chromium 路径在字幕、脱敏像素、摄像头避让上保持视觉一致；
  - 既有 176+ Node 测试、确定性三帧预检、外网隔离与取消安全测试 100% 通过。

### M2：转场与动效质变 + 本地 Skills/BGM 资源库 + 字幕进阶

- **核心问题**：场景硬切偏生硬、`audioEnergy` 声浪数据未消费导致单镜后半段偏静、缺少通用非 GitHub 场景模板、BGM/Skills 无法让用户热扩展。
- **关键交付**：
  1. **双层本地资产库**：`packages/engine/assets-library.mjs` 扫描内置资源与 `~/.clickvideo/{skills,bgm}`，安全校验后统一暴露给 Bridge、Studio 面板与 MCP（`list_visual_skills` 自动合并本地技能，新增 `list_bgm_tracks`）；
  2. **场景转场引擎 + 全局 SFX**：Schema 扩展 `scene.transition`（`cut / crossfade / zoom-push / slide-wipe / glow-dissolve`），Stage 与双管线同步渲染转场，`audio-mixer.mjs` 为所有场景切点自动注入转场音效；
  3. **动效全面升级**：现有 10 套 Visual Skills 接入 `audioEnergy` 声浪微动、中段焦点递进高亮与镜头缓推；新增 **5 套通用高动效 Visual Skills**（Bento 能力网格、流程/架构连线、痛点→方案对比、动能金句排版、产品演示聚焦卡）；
  4. **字幕进阶**：双语上下排、关键词高亮（`**强调词**` 与词级 `emphasis`）、卡拉 OK 扫色 / 弹窗律动 / 极简描边三套平滑渲染模板，且 Studio 与导出完全一致。
- **验收标准（DoD）**：
  - 用户将自定义 Skill 文件夹或 MP3/WAV BGM 拖入 `~/.clickvideo/{skills,bgm}` 或 Studio 后，无需重启即可在 Studio 与 MCP 中立即可见并参与渲染；
  - 15 套 Visual Skills（原 10 + 新 5）全部通过 3 帧确定性倒拖预检与 4 主题/横竖屏渲染测试；
  - 混合转场与双语强调字幕在 Skia 与 Chromium 路径下均无掉帧、无错位。

### M3：阿里云百炼全栈 AI 适配（一 Key 通全链路）

- **核心问题**：百炼 TTS 已接入，但情感/停顿控制标签会透出到字幕、百炼万相生图与云端 ASR 尚未走原生协议，设置项需要重复录入密钥。
- **关键交付**：
  1. **TTS 控制与富语言标签清洗**：支持 `[excited]`、`[serious]`、`[laughing]`、`[sighing]`、`[pause:0.5s]` 等标签原样送入百炼语音合成，同时在字幕生成与词时间戳对齐前自动剥离控制标签；
  2. **通义万相 / Qwen-Image 封面生图适配**：`packages/engine/ai-router/image.mjs` 支持百炼原生异步任务提交、轮询与安全下载，并与 Agent 委托生图、本地程序化背景无缝切换；
  3. **百炼云端 ASR 适配**：`packages/engine/ai-router/asr.mjs` 适配百炼 Paraformer / SenseVoice 云端识别，返回词级时间戳并接入文稿纠错与口误检测，保留 `script-vad` 与离线 SenseVoice ONNX 兜底；
  4. **全局设置“百炼一 Key 共享”**：`config/index.mjs` 与 `Settings.tsx` 支持配置一组百炼 Workspace URL + DPAPI 加密 Key 后一键复用至配音、封面生图与云端字幕，同时支持分项覆盖。
- **验收标准（DoD）**：
  - 含 `[excited]`、`[laughing]`、`[pause:0.4s]` 的文案合成音频自然生效，输出字幕与词级时间轴中零残留控制标签；
  - 仅填一次百炼 Key 即可端到端完成“百炼配音 + 百炼封面背景生图 + 百炼/离线字幕校验”，配置文件与导出产物零明文密钥；
  - 新增协议级 mock 单元测试覆盖百炼 TTS 标签剥离、万相异步轮询/超时取消、百炼 ASR 词对齐。

### M4：Windows 采集深度升级、零门槛安装包与发版收口

- **核心问题**：现有桌面连续录屏使用 GDI 20fps 且无系统声音内录；新用户需手工安装 Node 与 FFmpeg 才能运行；GitHub 尚未打正式 Release 且内部残留 `clickdemo` Crate 名。
- **关键交付**：
  1. **Windows 硬件采集升级**：`apps/desktop/src-tauri/` 新增 **WGC（Windows Graphics Capture）60fps 抓屏**（兼容高 DPI、窗口遮挡与隐身提词器排除，BitBlt 自动兜底）+ **WASAPI Loopback 系统音频内录**（作为独立可开关/调音轨写入 `project.json`）；
  2. **零门槛 Windows 安装包**：打包脚本与 Tauri bundle 集成精简 `ffmpeg/ffprobe` 与独立 Node Engine Sidecar，运行时自动优先复用系统自带 Edge / Chrome 做 DOM 渲染，实现 **下载 `.exe` 双击即用**；
  3. **自动发版与商店收口**：`.github/workflows/release.yml` 升级为 `v*` Tag 自动触发构建、签名、生成 `latest.json` 与 `SHA256SUMS.txt` 并发布 GitHub Release（附 Windows 安装包 + Chrome 扩展 ZIP）；补齐 Chrome Web Store 上架材料与隐私页；整理 `Cargo.toml` crate 标识为 `clickvideo-desktop`（永久兼容 `.clickdemo.json`）。
- **验收标准（DoD）**：
  - 干净 Windows 10/11 机器（未预装 Node/FFmpeg）安装 `.exe` 后可直接录屏（含系统音）、剪辑、生成配音与导出 MP4；
  - `node scripts/check.mjs`、`node scripts/test.mjs`、`node scripts/desktop.mjs test --locked`、`.e2e/studio-e2e.mjs`、`.e2e/bridge-e2e.mjs` 与打包烟雾测试全绿；
  - 推送 `v3.0.0` Tag 自动产出完整可验证的 GitHub Release 资产。

---

## 4. 跨里程碑回归门禁

每个里程碑合并到 `main` 前必须全部满足：

| 检查项 | 命令 / 方式 |
| --- | --- |
| 静态语法、MV3 清单、零依赖与密钥扫描 | `node scripts/check.mjs` |
| Node 全量单测与四大北极星端到端测试 | `node scripts/test.mjs` |
| Studio React/TS 严格类型检查与生产构建 | `npm --prefix packages/studio-app run build` |
| Windows Rust 桌面端全量单元测试 | `node scripts/desktop.mjs test --locked` |
| 真实 Chromium 工作台与扩展 Bridge 验收 | `node .e2e/studio-e2e.mjs` & `node .e2e/bridge-e2e.mjs` |
| 扩展打包与产物检查 | `node scripts/build-ext.mjs` & `node scripts/package.mjs` |
