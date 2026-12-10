# ClickVideo Studio 2.0 — 分阶段研发实施计划与验收蓝图（Roadmap）

> **策略原则**：按「内核痛点先行 → AI/Code Scene 闭环爆发 → 桌面 App 体验质变 → macOS SwiftUI 旗舰压轴」四阶段滚雪球推进。**每一阶段结束都能独立交付可用且惊艳的真实产物**，绝不出现长时间只写底层不产出成果的“大爆炸风险”。  
> **排期确认**：macOS SwiftUI 原生端明确排入 **Phase 4**，但 Phase 1–3 所有协议、目录格式与 Sidecar 接口严格保持 macOS 零改造成本兼容。

---

## Phase 1：底层内核跃迁 & 解决核心痛点（预计 2–3 周）

> **阶段目标**：把现有产品最扎心的 4 个短板一次打穿——**不再头晕、能录打字并后期改字、能直接接阿里云百炼/Edge-TTS 配音并自动对齐字幕、能导出带完整音轨的专业 MP4**。

### 核心任务拆解

| 编号 | 模块与目标路径 | 关键开发内容 |
| --- | --- | --- |
| **P1-1** | **Schema v4 模型与迁移**<br/>`packages/core/model.js` | 定义 Schema v4 多轨结构（`tracks.visual / camera / webcam / captions / audio` + `script`）；实现 `migrateSessionV3ToV4` 100% 兼容旧工程；新增目录工作区读写规范 |
| **P1-2** | **防头晕智能运镜引擎**<br/>`packages/core/motion-engine.js` | 实现 `planCameraTrack()` 空间聚类与状态机（70% 安全区 Deadzone Lock + `<0.35` 对角线同倍率 Dolly Pan + 换页/大跳 Pull-Out + 人工 Z1 块覆盖），新增 `calm / dynamic-pan / classic` 三档策略 |
| **P1-3** | **Input 打字捕获与脱敏**<br/>`apps/extension/src/content/recorder.js`<br/>`apps/desktop/src-tauri/src/input_hook.rs` & `uia.rs` | 浏览器端监听 `focusin / compositionstart / compositionend / input / blur`，采样计算样式 + `before/after` 帧 + 自动检测弹窗升级局部微帧 + 密码/敏感字段零明文掩码；Windows 端接入 UIA `ValuePattern` + 自绘控件局部脏矩形微帧 |
| **P1-4** | **样式打字机渲染引擎**<br/>`packages/core/typing-renderer.js` | 实现确定性种子自然打字曲线、原输入框样式贴合绘制、闪烁光标、机械键音时间点、落地无痕淡入 `afterFrame`；同步支持 Studio 后期直接修改 `typedText` |
| **P1-5** | **AI Router v1（TTS + 缓存 + 词级字幕）**<br/>`packages/engine/ai-router/` | 实现 OpenAI 兼容协议 TTS（内置适配阿里云百炼 `compatible-mode/v1`）、免 Python 内置 Edge-TTS 客户端（直出 `WordBoundary` 词级时间戳）、可选本机 Python `edge-tts` CLI；实现 SHA-256 增量音频缓存与音频反向驱动时间轴对齐 |
| **P1-6** | **FFmpeg 真音视频合轨管线**<br/>`packages/engine/render/` | 打通带多轨音频（TTS/人声响度归一 `-14 LUFS` + BGM 自动闪避 `-14dB` + 点击/敲击/Whoosh SFX）与词级高亮字幕的专业 MP4 导出器 |

### Phase 1 验收标准（Definition of Done）
1. 连续点击同一表单内 5 个控件，导出视频镜头稳如泰山不反复缩放；跨半屏或换页时才优雅平移/拉远。
2. 在真实网页（含中文输入法 + 密码框 + 普通文本框）录制输入流程：普通框回放丝滑打字机动画且可后期改字；密码框源工程磁盘中**零明文泄露**，画面渲染圆点打入。
3. 填好阿里云百炼 URL+Key 或直接切换免 Python Edge-TTS，输入 5 句解说词 → 5 秒内完成增量合成 → 导出含清晰人声、BGM 自动闪避、精准词级高亮字幕的 1080p MP4。
4. 原有 `node scripts/test.mjs` 与 `.e2e/run-e2e.mjs` 100% 通过，且新增运镜、打字脱敏、v3→v4 迁移单测覆盖。

---

## Phase 2：Code Scene 引擎 + Visual Skills + 封面工坊 + MCP v2（预计 3–4 周）

> **阶段目标**：**彻底跑通「场景 A：纯 Codex 做 GitHub 周榜视频」、「场景 B：人工录屏 + Codex 混编大片」与「场景 C：全无人 AI 自动录制 Web 产品并出片」三大北极星闭环！**

### 核心任务拆解

| 编号 | 模块与目标路径 | 关键开发内容 |
| --- | --- | --- |
| **P2-1** | **Deterministic Scene Runtime**<br/>`packages/scene-runtime/` | 实现 `window.__CLICKVIDEO_SCENE__` 协议、虚拟时钟劫持器（同步 Web Animations/CSS/Canvas/Three.js）、4 套锁定主题 Token（`Obsidian Glass` / `Apple Ceramic` / `Editorial Paper` / `Cyber Terminal`）、内置离线库（Three.js/Shiki/d3-shape/弹簧函数）与 CSP 沙盒 |
| **P2-2** | **Headless 60fps 逐帧渲染器**<br/>`packages/engine/render/stage-composer.mjs` | 基于 Headless Chromium (CDP) 构建统一 Stage Composer，逐帧 `seek(t)` 渲染 `capture-step + code-scene + video-clip + 词级字幕` 并直推 FFmpeg 硬/软编导出 60fps MP4 |
| **P2-3** | **首批 10 大内置 Visual Scene Skills**<br/>`packages/visual-skills/scenes/` | 精细打磨 `hero-title`、`ranking-board`、`github-repo-showcase`、`code-magic-move`、`terminal-replay`、`metric-counter`、`device-3d-stage`、`split-compare`、`news-editorial`、`outro-cta` + 编写开放式 `scene-authoring/SKILL.md` |
| **P2-4** | **三明治自动化封面工坊引擎**<br/>`packages/engine/cover-engine/` | 实现 `select_best_cover_frames` 画质/构图/脱敏评分器、轻量本地 ONNX 人像抠图缓存、AI/Agent 生图路由（默认支持 Agent 委托协议）、4 套杂志级封面模板（`16:9 / 3:4 / 9:16`）与 200px 信息流小图合成视图 |
| **P2-5** | **全局预设中心 & 密钥链安全存储**<br/>`packages/engine/config/` | 实现 `app-config.json` v2 读写、Windows DPAPI / Credential Manager 密钥安全存取、默认 TTS/生图/品牌风格预设管理 |
| **P2-6** | **MCP Server v2 升级**<br/>`mcp/server.mjs` | 在保持 18 个旧工具兼容基础上新增 24 个 v2 工具（项目创建、脚本/TTS、防头晕集群、Visual Skills、视觉自检、封面策划/委托、Web 自动录制、提词器与补录控制、专业渲染） |
| **P2-7** | **AI 自动 Web 录制引擎**<br/>`packages/engine/auto-recorder/` | 复用 Playwright/CDP 基础设施实现 `open_auth_browser`、`auto_record_web_flow` 与 `record_browser_step`：支持 2x Retina 洁净浏览器（持久化复用 `auth-state`）+ CDP 接管当前 Chrome 标签页，直出 Schema v4 `capture-step`/样式打字并强制执行像素级 PII 脱敏 |

### Phase 2 验收标准（Definition of Done）
1. **北极星验收 A（无点击周榜）**：在 Codex 中仅发一句自然语言要求制作“本周 GitHub Trending Top 5 AI 项目 60 秒视频”，Codex 全程通过 MCP 完成数据装配、TTS 配音、Visual Skills + 1 个定制 Canvas/Three.js 场景注入、关键帧视觉自检、Agent 原生生图委托 + 封面合成、最终输出 60fps 无掉帧 MP4 与 16:9/3:4 封面。
2. **北极星验收 B（人工录屏混编）**：对已有产品录屏工程，Codex 通过 MCP 插入片头/3D 性能对比/结尾、执行防头晕聚类、生成每步 TTS 配音与词级字幕、产出混合成片 MP4 与带真实产品 UI 的封面。
3. **北极星验收 C（全无人产品演示）**：仅给 Codex 一个目标 Web 产品 URL，Codex 通过 MCP 自动完成登录态复用、点击与打字录制（密码/敏感字段自动掩码脱敏）、配音、代码场景混编与封面导出，**全程零人工操作产出 60fps 发布成片**。
4. 安全审计：验证自定义 Code Scene 无法发起未授权外网请求；API Key 不出现在任何导出的 `.clickdemo.json` 或 MCP 返回文本中；自动录制帧 100% 经过 PII 像素脱敏。

---

## Phase 3：App 级 UI/UX 全面重塑 + 跨端热联动 + 真人出镜套件（预计 4 周）

> **阶段目标**：彻底告别“工程 Demo 感”，交付真正可日常高频创作、媲美 Screen Studio × CapCut Pro 的专业 Windows 桌面 App 与极简扩展体验。

### 核心任务拆解

| 编号 | 模块与目标路径 | 关键开发内容 |
| --- | --- | --- |
| **P3-1** | **React/TS 专业桌面端 Studio 框架**<br/>`packages/studio-app/` | 搭建 Vite + React + TypeScript + 弹簧动效体系，接入 Tauri IPC 与本地 Engine WS，实现 **Studio Hub（项目大厅）** 与 **4 区 NLE 工作台** |
| **P3-2** | **多轨 NLE 时间轴组件**<br/>`packages/studio-app/src/editor/timeline/` | 实现标尺缩放、磁吸播放头、V1 异构主轨、**Z1 可拖拽合并镜头缩放轨**、V2 摄像头/字幕轨、A1/A2 真实音频波形渲染与快捷键编辑 |
| **P3-3** | **脚本联动栏、视觉化属性栏与封面工坊 UI**<br/>`packages/studio-app/src/editor/` & `cover/` | 左侧脚本改字增量配音面板 + 拖拽式 Skills 场景库；右侧上下文视觉化缩略图属性选择器；完整三明治封面工坊与 200px 信息流预览；全局设置中心（含个人形象库 & MCP 绿灯状态与一键配置） |
| **P3-4** | **本机 Loopback Bridge & 扩展重塑**<br/>`packages/engine/bridge/`<br/>`apps/extension/` | 实现带 Token 鉴权的 `127.0.0.1` Bridge 与文件监听毫秒级热重载（Codex 改工程，桌面 App 实时刷新并压入 Undo 栈）；重构 Chrome 扩展紧凑弹窗、灵动岛 HUD 与「一键推送桌面端精剪」 |
| **P3-5** | **真人出镜分轨 + MCP 提词器与 ADR 配音棚 + 轻量化字幕**<br/>`apps/desktop/src-tauri/src/`<br/>`packages/studio-app/src/dubbing/` | Rust 端新增独立摄像头与麦克风分轨录制、按需 WGC 60fps 连续片段录制、`WDA_EXCLUDEFROMCAPTURE` 录屏隐身提词器浮窗；前端实现**MCP 直唤的「双节奏 ADR 配音出镜棚」**（逐镜补录/按 `R` 单镜重录/时长自动贴合语速 + 一口气跟播连录）、摄像头造型/抠像/智能防遮挡避让 + 四级轻量化字幕（0 模型 VAD 文稿对齐 / 免 Python `sherpa-onnx` SenseVoice-Small / 文稿零错字校正与口误重念一键删除 / 阿里云 ASR / 导入 SRT）与一键去气口 |

### Phase 3 验收标准（Definition of Done）
1. 打开 Chrome 扩展录制 5 步（含打字与点击），点击「推送桌面精剪」→ 1 秒内自动拉起桌面 App NLE 工作台，时间轴直接呈现 V1 步骤与 Z1 防头晕镜头块。
2. 桌面 App 打开某项目期间，在终端用 Codex 调 MCP 插入一个新场景并生成 TTS → 桌面 App 无需刷新自动热更新画面与时间轴，且支持 `Ctrl+Z` 一键撤销 Agent 的修改。
3. **北极星验收 D（AI 录屏写稿 + 真人 ADR 补录）**：Codex 自动录完产品画面并写入提词稿 → 调 MCP 一键唤起桌面端 ADR 配音出镜棚 → 真人用逐镜补录模式对着提词器录完摄像头与人声（含单镜按 `R` 重录测试）→ 每镜画面时长自动贴合语速，3 秒内自动产出零错字词级字幕并标删口误片段；同时验证常规录屏模式下提词器系统级完全隐身。
4. 导出完成后可直接在界面把生成的 MP4 与封面图拖出到外部软件上传。

---

## Phase 4：macOS SwiftUI 原生旗舰端（延后启动，接口已提前对齐）

> **阶段目标**：在 Windows + 扩展 + Engine + MCP 全部成熟验证后，打造 Apple 生态体验天花板级原生应用。

### 核心任务拆解
1. **SwiftUI 原生工作台（`apps/macos/`）**：1:1 复刻 Phase 3 已验证的 Studio Hub / Pre-Record Dock / 4 区 NLE 工作台 / 封面工坊 / 设置中心，融入原生毛玻璃、SF Symbols、菜单栏快捷录制与触控板 Haptic 磁吸反馈。
2. **macOS 硬件级采集与抠像引擎**：
   - `ScreenCaptureKit`（单窗口/区域/全屏抓帧 + 60fps 片段 + 系统内录音频，天然排除 HUD/提词器）；
   - `CGEventTap` + `AXUIElement`（点击/输入捕获与密码框保护）；
   - `Vision`（离线 Neural Engine OCR + `VNGeneratePersonSegmentationRequest` 零开销实时人像抠像）+ `SFSpeechRecognizer`（系统原生零体积离线词级字幕）；
   - `NSPanel` (`sharingType = .none`) 隐身提词器与灵动岛 HUD；
   - `AVAssetWriter` + `VideoToolbox` 硬件加速 4K 60fps 编码。
3. **零重复复用跨平台内核**：
   - 内嵌 `WKWebView` 作为 `packages/scene-runtime` 与 `packages/visual-skills` 的渲染宿主；
   - 直接托管打包好的 `packages/engine` + `mcp/server.mjs` Sidecar；
   - 使用 `FSEvents` 监听同一套 `.clickdemo` v4 目录，与 macOS Chrome 扩展、Codex MCP 无缝互通；
   - API Key 直连 macOS `Keychain Services`。

---

## 5. 核心工程风险与前置对策

| 风险点 | 影响 | 前置化解方案 |
| --- | --- | --- |
| **Headless Chromium 与 FFmpeg 打包体积膨胀** | 桌面端安装包过大 | 优先复用系统已安装的 Edge/Chrome（Windows 几乎 100% 自带 Edge/WebView2，macOS 自带 Safari/WKWebView 或用户 Chrome）作为 CDP 渲染内核，仅按需静默下载精简 FFmpeg；开发期提供一键环境体检命令 |
| **自定义 Code Scene 死循环或外链卡死导出** | 单帧渲染超时阻塞整条视频 | 强制单帧 `seek(t)` 2000ms 超时熔断 + CSP 阻断外部未知网络请求 + 场景注入前执行快速静态校验与 3 帧预渲染自检 |
| **扩展推桌面端存在端口冲突或跨域安全漏洞** | 推送失败或本机提权隐患 | `127.0.0.1` 动态可用端口回落 + `runtime.json` 严格当前用户权限 + Bearer Token + Origin 白名单四重防护 |
| **桌面端与 MCP 并发改同一项目导致文件损坏** | 工程 JSON 截断丢失 | 原子写盘（`.tmp` + `fsync` + `rename`）+ 短周期文件锁 + `revision` 乐观锁 + MCP 写前自动生成 `history/` 恢复点 |
| **不同 TTS 模型返回格式或缺少词时间戳** | 字幕错位或音频截断 | 音频真实时长统一以音频流解析为准；词级时间戳实施三层降级（原生 WordBoundary → 端侧 SenseVoice ONNX 轻量对齐 → 标点韵律加权切分） |
