# ClickVideo Studio 2.0 — 总体技术架构文档

> **文档目标**：定义 ClickVideo Studio 2.0 的系统分层、跨平台代码复用边界、音视频确定性渲染管线、本地 Bridge/MCP 协同机制，以及未来 Phase 4 macOS SwiftUI 原生端的无缝对接蓝图。

---

## 1. 系统全景分层架构

整个系统采用 **「内核纯洁 + 渲染分层 + 本地服务统一托管 + 客户端各展所长」** 的五层架构：

```mermaid
graph TB
    subgraph Clients["客户端呈现与采集层"]
        EXT["Chrome MV3 扩展<br/>(轻量录制 / 样式打字采集 / 轻版 Studio / 一键推桌面)"]
        WIN["Windows 桌面端 (Phase 1-3)<br/>Tauri v2 + Rust 采集 + React/TS NLE Studio"]
        MAC["macOS 原生端 (Phase 4 预留)<br/>SwiftUI NLE Studio + ScreenCaptureKit / AX / Vision"]
        AGENT["AI Agents<br/>Codex / Claude Code / Cursor / Antigravity"]
    end

    subgraph Daemon["本地统一引擎服务层 (packages/engine + mcp/)"]
        MCP["MCP Server (stdio / Streamable HTTP)<br/>项目编排 / 自动Web录制 / 提词器唤起 / 视觉自检 / TTS / 封面"]
        BRIDGE["Loopback Bridge Server (127.0.0.1 + Token)<br/>扩展一键推送 / 提词器与配音棚唤起 / FSEvents 热通知"]
        AI["AI Router<br/>OpenAI 兼容 TTS·生图 / 免Python Edge-TTS / 端侧 SenseVoice ONNX / 本地脚本"]
        AUTOREC["Auto Web Recorder (Playwright / CDP)<br/>独立 2x 洁净浏览器(复用 auth-state) / 接管 Chrome 标签页"]
        RENDER["Deterministic Render Pipeline<br/>Headless Chromium 逐帧时钟 + FFmpeg 音视频合轨"]
        SKILLS["Visual Skills & Cover Engine<br/>10+ 内置 Scene 模板 / Custom Code Scene / 封面排版"]
    end

    subgraph Core["纯洁零依赖核心库 (packages/core — 0 runtime deps)"]
        MODEL["Schema v4 多轨模型 & v3 迁移器"]
        MOTION["防头晕运镜状态机 & 光标样条 & 打字动画数学"]
        PII["8 类 PII 检测 & 像素破坏脱敏"]
        LITE["单文件交互 HTML / GIF / 轻量 WebCodecs MP4 / 博客导出"]
    end

    subgraph Storage["本地统一存储层"]
        WS["Workspace 目录 (Documents/ClickVideo/<projectId>/)<br/>project.json / frames/ / clips/ / audio/ / camera/ / scenes/ / covers/"]
        CFG["全局配置与预设 (app-config.json) + 系统密钥链 (DPAPI / Keychain)"]
    end

    EXT -->|"轻量导出"| Core
    EXT -->|"Loopback HTTP/WS + Token"| BRIDGE
    WIN --> Core
    WIN -->|"本地 IPC / HTTP"| Daemon
    MAC -.->|"Phase 4 复用同一协议与目录"| Daemon
    AGENT -->|"MCP JSON-RPC"| MCP

    Daemon --> Core
    Daemon --> WS
    Daemon --> CFG
    WIN --> WS
    MAC -.-> WS
```

---

## 2. Monorepo 目录演进规划

在**完全兼容现有 `apps/`、`packages/`、`mcp/` 目录**的基础上平滑扩展：

```text
click-demo-ext/
├── packages/
│   ├── core/                     # 【0 依赖纯 ESM】Schema v4、防头晕运镜、打字曲线、PII 脱敏、轻量导出
│   ├── studio-lite/              # (原 packages/studio) 供 Chrome 扩展内嵌使用的零依赖轻版 Studio
│   ├── studio-app/               # 【新增】React + TypeScript + Vite 专业 NLE 桌面端前端
│   │   ├── src/hub/              #   项目大厅、模板中心、个人形象库
│   │   ├── src/editor/           #   4区 NLE 工作台：标题栏/脚本栏/舞台/多轨时间轴/视觉化属性栏
│   │   ├── src/cover/            #   三明治封面工坊 & 200px 信息流预览
│   │   ├── src/settings/         #   AI 引擎、风格预设、MCP 连接监控与一键配置
│   │   └── src/bridge/           #   Tauri IPC / Engine HTTP-WS / File Watcher 状态同步
│   ├── scene-runtime/            # 【新增】确定性 Code Scene 运行时（虚拟时钟注入、Theme Tokens、公共动画库）
│   ├── visual-skills/            # 【新增】10+ 内置电影级 Scene Skills + 4+ 封面模板 + scene-authoring Skill 规范
│   └── engine/                   # 【新增】本地统一服务核心：AI Router、TTS/ASR/生图、本地抠图、Render 队列、Loopback Bridge
├── mcp/
│   └── server.mjs                # 升级版 MCP 服务：复用 packages/engine，向后兼容现有 18 个工具并扩展 v2 全部工具
├── apps/
│   ├── extension/                # Chrome MV3 扩展：新增 Input 捕获/IME 处理、灵动岛 HUD、一键推桌面端 Bridge
│   ├── desktop/                  # Windows Tauri v2 壳：升级 Rust 采集（输入/微帧/摄像头/隐身提词器）+ 挂载 studio-app & engine sidecar
│   └── macos/                    # 【Phase 4 预留】SwiftUI 原生 Xcode 工程，复用 packages/engine + visual-skills + .clickdemo v4
└── docs/
    └── v2/                       # 本套 v2.0 架构与开发蓝图
```

---

## 3. 各子系统核心技术架构

### 3.1 前端分层与职责边界

| 终端 | 技术栈 | 核心职责 | 不做什么（保持克制） |
| --- | --- | --- | --- |
| **Chrome 扩展** | MV3 + 原生 JS（零框架） | 网页高 DPI 点击/输入/DOM样式/PII 捕获、灵动岛 HUD、极简录制弹窗、轻版快速脱敏与 HTML 导出、**一键推送到桌面 App** | 不在扩展内做多轨音频混音、不做 FFmpeg、不做重型 Three.js 离线导出 |
| **Windows 桌面 App** | Tauri v2 (Rust) + React/TS (`studio-app`) | 桌面窗口/区域/全屏双模式录屏、隐身提词器、摄像头/麦克风分轨、全功能多轨 NLE 剪辑、脚本 TTS、封面工坊、60fps 导出、托管本地 Engine & MCP | 不在前端渲染线程里做重型音视频编码 |
| **macOS 桌面 App (Phase 4)** | SwiftUI + AppKit + ScreenCaptureKit + WKWebView | 与 Windows 桌面端同等全功能，但享受 macOS 原生毛玻璃/120Hz/Vision 抠像/VideoToolbox 硬编 | 不重写 MCP、AI Router、Skills 与 Schema 逻辑，全部复用 `packages/engine` |

### 3.2 桌面端双模式采集架构（Windows Tauri Rust 层）

在现有 `apps/desktop/src-tauri/src/`（`capture.rs`、`input_hook.rs`、`uia.rs`、`ocr.rs`、`overlay.rs`）基础上扩展 4 个原生模块：

1. **`input_capture.rs`（升级 `input_hook.rs` + `uia.rs`）**：
   - 监听聚焦事件与按键活动，调用 Windows UIA `ValuePattern` 读取输入前后值；检测 `IsPassword` 属性时强制不记录明文。
   - 当焦点控件不支持 UIA 文本读取（如自绘编辑器、IDE、终端）或发生候选词弹窗时，自动触发针对焦点区域的 **12–15fps 局部脏矩形增量抓帧**（写入项目 `clips/step_<id>.webm` 或 WebP 序列）。
2. **`video_capture.rs`（按需连续录屏片段）**：
   - 基于 Windows Graphics Capture API（`WGC`）在用户切换至「流畅视频段」时按 30/60fps 硬件编码写入 `clips/clip_<id>.mp4`，同步记录鼠标/键盘时间轴事件 JSON。
3. **`presenter_capture.rs`（独立摄像头 & 麦克风分轨）**：
   - 独立采集摄像头流（`camera/cam_<takeId>.mp4`）与麦克风 PCM/WAV（`audio/mic_<takeId>.wav`），与主录制时钟严格共享单调时间戳起点 `t0`（`Instant` 对齐），确保零音画漂移。
   - 摄像头录制永不合成到屏幕画面中。
4. **`teleprompter.rs`（录屏隐身提词器浮窗）**：
   - 独立无边框置顶透明 Tauri Window，创建后立刻调用 Win32 `SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE)`，保证 WGC / 桌面抓帧完全看不见提词器与录制 HUD。

### 3.3 确定性视频合成与导出管线（Deterministic Render Pipeline）

导出器按场景自动分流：
- **路径 A（轻量极速导出）**：纯 `capture-step` 且无 Code Scene / 无多轨混音时，交互 HTML / GIF / 轻版无声 MP4 仍可走 `packages/core` 零依赖管线。
- **路径 B（电影级专业成片导出 — 桌面端 & MCP 默认）**：支持任意组合（`capture-step` + `code-scene` + `video-clip` + `webcam` + `TTS/人声` + `BGM Ducking` + `SFX` + `词级字幕`）。

```mermaid
flowchart TB
    PROJ[".clickdemo v4 project.json<br/>+ Timeline Resolver"] --> PLAN["1. 帧级合成计划 (Render Plan)<br/>展开所有轨道在 t = 0, Δt, 2Δt... 的状态"]
    PLAN --> VIDEO_PASS["2. 视频确定性帧渲染 (Headless Chromium / CDP)<br/>加载统一 Stage Composer 页面<br/>含 Capture/Typing Canvas + Code Scene Iframe + 摄像头合成 + 词级字幕"]
    PLAN --> AUDIO_PASS["3. 多轨音频混音图 (FFmpeg Filtergraph)<br/>A1 人声/TTS (loudnorm -14 LUFS)<br/>+ A2 BGM (sidechaincompress 自动闪避 -14dB)<br/>+ A3 SFX (点击/敲击/Whoosh 精确 adelay 对齐)"]
    VIDEO_PASS -->|"raw RGBA / PNG pipe<br/>逐帧虚拟时钟推进"| MUX["4. FFmpeg 硬件/软件封装<br/>NVENC / QSV / VideoToolbox / libx264<br/>yuv420p + AAC 192kbps + faststart"]
    AUDIO_PASS --> MUX
    MUX --> OUT["成片 MP4 (1080p/4K · 30/60fps)"]
```

**关键技术保证（为什么绝对不掉帧、不漂移）**：
1. **统一 Stage Composer 渲染画布**：无论是桌面端 Studio 实时预览，还是 Headless Chromium 离线导出，**加载的是同一个 Stage 合成运行时**，保证“所见即所得（WYSIWYG 100% 一致）”。
2. **确定性虚拟时钟注入**：Headless Chromium 启动时通过 `Page.addScriptToEvaluateOnNewDocument` 劫持 `Date.now`、`performance.now`、`requestAnimationFrame` 以及 Web Animations API，并由渲染调度器主动调用每个 Code Scene 的 `seek(localTimeMs, ctx)`，等待 `document.fonts.ready` + 两帧 GPU flush 后再 `Page.captureScreenshot`（或直接通过共享内存/CDP Raw Frame 管道推入 FFmpeg stdin）。
3. **摄像头与 `video-clip` 帧精确对齐**：对于 `webcam` 和 `video-clip` 视频轨，支持两种策略：
   - 预览期：HTML `<video>` / 原生解码器实时播放；
   - 导出期：FFmpeg 预先按目标帧率索引或直接作为第二输入流通过 FFmpeg `overlay` + 动态坐标表达式合成（若无 3D 变形），或在 Stage 中经 WebCodecs `VideoDecoder` 精确解码当前时间戳帧绘入 Canvas（支持任意圆角/呼吸光环/实时抠像蒙版与自由动画），兼顾画质与精度。
4. **FFmpeg 二进制管理**：桌面端首次使用或打包时内置精简版 FFmpeg Sidecar（或检测系统 PATH 自动复用），MCP 端支持自动定位桌面端自带 FFmpeg / Chromium，用户零手动配置环境。

### 3.4 本地 Bridge、文件热同步与并发安全

解决“扩展 ↔ 桌面端 ↔ Codex MCP”无缝联动与防冲突问题：

1. **Loopback Bridge（`127.0.0.1:<port>`）**：
   - 桌面 App 启动时托管本地 Engine 服务，绑定 `127.0.0.1` 随机可用端口（优先固定端口如 `17321`，并在 `~/.clickvideo/runtime.json` 写入 `{ port, token, pid, workspaceDir }`，权限收紧为仅当前用户可读）。
   - Chrome 扩展通过配置/一次配对（或 Native Messaging Host 读取 `runtime.json` 中的端口与 Token）获得授权，录完即可一键 `POST /v1/bridge/import-session` 流式传输帧与元数据，桌面端瞬间自动打开该项目进入 NLE 工作台。
   - **安全约束**：严禁绑定 `0.0.0.0`；校验 `Authorization: Bearer <token>` 与 `Origin` 白名单（仅允许桌面 WebView、授权扩展 ID 与本机 MCP 进程）。
2. **原子写盘与实时热重载**：
   - 所有对 `project.json` 的写入（无论来自桌面端还是 MCP）强制使用 **临时文件 + `fsync` + 原子 `rename`**，并递增单调版本号 `revision` + 写入轻量 `project.lock`。
   - 桌面端监听工作区目录变化（Rust `notify` / macOS `FSEvents`）：检测到非本进程发起的 `revision` 递增时，自动将当前旧态压入本地 Undo 栈并毫秒级热更新画布与时间轴，右上角轻提示 *“Codex 已更新：插入 2 个场景并生成配音（点击可撤销）”*。

### 3.5 AI 自动 Web 录制引擎（`packages/engine/auto-recorder`）

与 Code Scene 渲染器共享 Playwright / CDP 基础设施，使 Codex 等 Agent 能直接操作真实网页并产出与人工录制 **100% 同构** 的 Schema v4 `capture-step`（含点击、Input 样式打字、滚动与结果帧）：

1. **双通道执行载体**：
   - **通道 A（默认：独立洁净 2x Retina 浏览器）**：固定视口（如 `1440×900 @deviceScaleFactor: 2`），画面无多余书签栏与干扰通知；支持持久化复用 `auth-state.json`（首次访问需登录站点时，MCP 可调用 `open_auth_browser` 弹出一次可视浏览器窗口供用户扫码/登录并保存 Cookie/LocalStorage，后续全自动复用）。
   - **通道 B（CDP 接管已有 Chrome 标签页）**：当用户已登录复杂内网/SaaS 系统时，可通过本机 CDP 端口或扩展桥接直接操作当前授权标签页完成录制。
2. **极简安全边界 + 不可退让隐私红线**：
   - 交互操作审批权交给调用方 Agent（Codex / Claude Code 的自身权限机制），不在 MCP 内部硬编码拦截词以免误伤“演示删除测试数据”等正常流程；
   - **强制隐私红线**：自动录制产出的每一帧与每一个输入步**强制复用与扩展一致的 DOM 扫描 + 像素级 PII 破坏脱敏 + 密码框零明文掩码**，绝不因自动录制绕过脱敏。
3. **未来扩展位**：桌面原生应用自动操作（Windows UIA / macOS AX 自动化点击）遵循同一 `AutoRecordStep` 协议，留作后续平滑扩展。

---

## 4. Phase 4：macOS SwiftUI 原生端技术架构预留

虽然 Phase 1–3 先聚焦 Windows + 扩展 + MCP/引擎，但以下接口现在就按 macOS 友好原则定死，确保 Phase 4 启动零返工：

| 模块 | Windows 桌面实现 (Phase 1–3) | macOS 原生实现 (Phase 4 预留) | 跨平台共享契约 |
| --- | --- | --- | --- |
| **工作台 UI** | React + TS (`packages/studio-app`) | **SwiftUI + AppKit**（`NSVisualEffectView` 毛玻璃、原生菜单栏、120Hz ProMotion） | 严格遵循同一套 `UI_UX_DESIGN_SPEC.md` 交互模型与快捷键表 |
| **屏幕/窗口采集** | Windows Graphics Capture + GDI | **`ScreenCaptureKit`**（`SCStream`，零拷贝 `IOSurface`，含系统音频内录） | 输出同一 `.clickdemo` v4 `frames/` 与 `clips/` 格式 |
| **点击与输入捕获** | Win32 Low-Level Hook + UIA | **`CGEventTap`** + **`AXUIElement`**（`kAXValueAttribute` / `AXSecureTextField`） | 产出完全一致的 `CaptureStep` 与 `InputPayload` JSON |
| **离线 OCR & PII** | Windows.Media.Ocr (`ocr.rs`) | Apple **`Vision`** (`VNRecognizeTextRequest`，Neural Engine 加速) | 输出归一化 `regions[]` 脱敏框 |
| **摄像头 & 人像抠像** | MediaFoundation + 轻量 ONNX 抠像 | **`AVFoundation`** + **`Vision`** (`VNGeneratePersonSegmentationRequest` 系统实时抠像) | 输出独立 `camera/` 轨道 + 抠像 Alpha / 元数据 |
| **真人离线字幕** | 0 模型文稿 VAD 对齐 + 免 Python `sherpa-onnx` (`SenseVoice-Small int8`) | 0 模型文稿对齐 + 系统原生零体积 **`SFSpeechRecognizer`**（离线词级）或共用 SenseVoice ONNX | 产出统一 `CaptionCue[]` 词级时间戳 + 口误重念标记 |
| **隐身提词器 / HUD** | Tauri Window + `WDA_EXCLUDEFROMCAPTURE` | **`NSPanel`** (`nonactivatingPanel`) + `window.sharingType = .none` | 共享脚本数据与滚动速率参数 |
| **Code Scene 渲染** | Chromium / WebView2 Iframe | 内嵌透明 **`WKWebView`** + `WKScriptMessageHandler` 下发 `seek(t)` | 100% 复用 `packages/scene-runtime` 与 `packages/visual-skills` |
| **视频硬编导出** | FFmpeg (NVENC / QSV / x264) | **`AVAssetWriter` + `VideoToolbox`**（H.264 / HEVC 10-bit）或调用统一 Engine | 同一份 `RenderPlan` 与音轨混音规则 |
| **AI / TTS / MCP** | 托管 `packages/engine` + `mcp/server.mjs` | **直接托管同一份 `packages/engine` + `mcp/server.mjs` Sidecar** | 零重复实现，SwiftUI 通过本地 HTTP/WS 与 Engine 通信 |
| **API Key 安全存储** | Windows Credential Manager / DPAPI | macOS **Keychain Services** | `app-config.json` 仅存 `secretRef` 引用 ID，绝不明文落盘 |
