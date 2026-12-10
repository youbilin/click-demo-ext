# v2 实施与验证记录

本文件记录实际交付范围；设计文档中的验收目标仍是后续验证标准。

## 第一部分：Schema v4 与运镜内核

- 多轨工程模型、v2/v3 迁移、异构视觉轨、脚本与摄像头/字幕/音频轨。
- 保留旧 `steps` 编辑接口，旧步骤修改同步到 v4 主轨。
- `calm` / `dynamic-pan` / `classic` 运镜；安全区锁定、同倍率平移、跨页拉远、手工 Z1 覆盖。
- Node 工作区采用 `project.json`、原子写入、排他锁、revision 冲突检测、检查点与不可变素材。
- 扩展仍保持零依赖；React、浏览器渲染与音频引擎独立于核心库。

已验证：113 项 Node 回归测试、52 项原有 Chromium 扩展端到端检查，以及 `node scripts/check.mjs` 全部通过。

后续部分依次处理打字采集、AI/音视频引擎、场景与 MCP、桌面工作台与联动。macOS 原生端遵循路线图，在 Phase 4 启动。

## 第二部分：浏览器打字采集与跨格式回放

- 输入框、textarea、contenteditable 的聚焦/确认输入/失焦状态机；中文 IME 不记录组合候选态，停止录制自动封口。
- 聚焦与文字更新共用同一步；before/after/局部微帧使用独立素材引用、原子提交、版本重试确认和正确的垃圾回收。
- 敏感字段只保存长度、掩码与节奏；普通字段二次 PII 扫描，像素脱敏覆盖后帧与微帧，手动关闭自动脱敏不能绕过敏感输入保护。
- 确定性 Unicode 打字曲线、标点停顿、530ms 光标、160ms 后帧淡入；Studio、HTML、GIF、MP4 使用同一打字绘制函数。
- Studio 支持后期改字、速度、联想回放切换、撤销与持久化；修正文字覆盖原后帧中的错字。
- 导入与项目副本同步重映射脚本、字幕、配音的 sceneId；所有素材变体共同导入/导出。

浏览器限制：局部联想画面使用 `captureVisibleTab` 实际允许的稀疏采样和真实时间戳，不宣称达到文档中的 15fps。原生 UIA 值变化采集与连续片段回放在后续原生采集部分实现。

已验证：118 项 Node 回归测试、57 项 Chromium 扩展端到端检查、静态检查全部通过，并实际检查了改字后的 Studio 与独立 HTML 播放器截图。

## 第三部分：配音、字幕时间轴、音频混音与安全配置

- 独立 Node Engine；OpenAI 兼容 TTS、内置 Edge-TTS WebSocket、可选 Python 和自定义可执行程序路由。
- 适配当前 Edge GEC v2，原生 WordBoundary 解析；提前断线丢弃不完整音频。
- SHA-256 增量缓存、内容校验与损坏恢复、有限并发；支持 `[pause]` / `[pause:0.5s]`。
- FFprobe 实测音频时长，音频反向延长主轨，词级字幕跟随场景；无原生时间戳时明确标记 VAD/时长估算。
- FFmpeg 两遍 -14 LUFS 人声处理、48kHz 立体声混音、-14dB BGM 闪避、共享打字曲线的确定性键音及点击/转场音效；原子输出带 AAC 的 MP4。
- 全局配置原子写入和 revision；配置拒绝明文凭据，Windows DPAPI 密钥存储，公开预设不返回密钥或 secretRef。

已验证：126 项 Node 回归测试、57 项 Chromium 扩展端到端检查和静态检查通过。新增实测覆盖兼容 API 请求、五句增量缓存、长配音、DPAPI、真实 FFmpeg 响度与音轨及 60fps/120 帧视频合轨。

外部服务限制：当前机器到 Edge-TTS 的 TLS 连接被远端重置，联网出音未通过；协议已用上游独立向量与本机 WebSocket 用例验证。未取得百炼账户密钥，兼容 API 使用本机 HTTP 服务与真实音频验证。统一画面合成和词级高亮在下一部分实现，不据此宣称 Phase 1 全部验收完成。

## 第四部分：确定性场景、Visual Skills 与统一 Stage 导出

- `init / seek / destroy` Scene Contract、虚拟 Date/performance/随机数、CSS/Web Animations 定点采样；2000ms 帧超时保护。
- 独立沙盒 iframe、CSP、渲染请求白名单；资产服务只提供场景、运行库和安全媒体，工程配置不可读取。
- 四套主题，离线 Three.js / Shiki / d3-shape 与开源中英文字体；十套实际可渲染的预设和参数 Schema。
- 可复用 `scene-authoring` 技能，包含资源释放、布局约束与三帧视觉自检协议。
- Studio 可复用的 Stage：capture/typing、code-scene、video-clip、摄像头布局、词级高亮字幕与双语字幕。
- Chromium 逐帧 PNG → FFmpeg 背压管线，支持标题卡、多轨混音与软件/硬件编码选择；导出后实测检查帧数及音轨，取消保留之前的成片。

已验证：132 项 Node 回归测试（含实际 Chromium/FFmpeg 测试）与静态检查；十套场景在倒拖后重复采样逐字节一致，四主题和竖版字体正常，自定义场景外网/父窗口隔离及死循环超时通过。实际查看中文标题与真实 Studio 截图的 Three.js 设备场景，生成 1280×720、60fps、192 帧 MP4。

当前摄像头渲染支持独立轨、圆/方布局、半屏/全屏覆盖和目标避让；真人采集、透明抠像及 ADR 在后续桌面部分完成。这里不宣称文档全部北极星案例已完成。

## 桌面兼容回归修复

Windows 工作区补齐 before/after/微帧的事务保存、轻量 URL、Base64 导出和孤儿清理；素材键与 Windows 文件名分离，v4 主轨同步素材引用，失败回滚保留旧素材和撤销基线。备份端到端检查按全部素材引用计数。

已验证：27 项 Rust 回归、71 项核心 Node 回归、静态检查，以及实际 Windows Tauri/WebView2 全流程端到端检查（跨端混编、版本恢复、续录/补拍、磁盘失败重试、1.5 倍 DPI、浅色/深色界面）全部通过。

## 第五部分：封面工坊与人像抠图

- 安全截图先执行像素脱敏，再按 Laplacian 清晰度、脱敏面积、对比度和结果帧权重选 Top 3；纯代码场景可经统一 Stage 采样。
- 四套封面模板，16:9 / 3:4 / 9:16 自动重排，真实产品 UI、可选人像、背景与中文标题组合，输出原图及 200px 信息流预览。
- Agent 原生生图委托、OpenAI 兼容图片接口、离线 procedural 背景路由；所有图片作为不可变本地资产导入，封面工程纳入 revision 与历史。
- 固定版本 Apache-2.0 MODNet，25.9MB 按需下载、SHA-256 验证、CPU ONNX 推理与透明 PNG 缓存；下载失败可使用系统下载器并继续校验。

已验证：真实兼容接口图片、四模板/三画幅/中文排版、安全截图与缩略图检查通过；开启模型集成检查后实际下载模型、CPU 推理和缓存复用均通过。已查看实际浏览器 UI 的横版与竖版封面。

当前人像候选按清晰度与对比度评分，未实现人脸朝向/睁眼/表情模型；不将图像质量评分宣称为表情识别。

## 第六部分：AI 自动 Web 录制

- Playwright 2x 洁净浏览器与本机 CDP 接管；批量操作剧本与逐步录制，返回安全截图和可交互元素摘要。
- 输入包含真实 DOM input 事件时间戳、Unicode 文本/样式、before/after 资产；敏感值只保留掩码和节奏。
- 所有截图强制执行 DOM/Shadow DOM/iframe 扫描与本地 Tesseract 像素 OCR；无法完成 OCR 时拒绝保存，不落盘原始截图。
- 登录态 cookies/localStorage/IndexedDB 加密存放于工程外；Windows DPAPI，支持注入其他 OS vault 适配器。

已验证：四项真实浏览器/图像集成检查，包括 Canvas 中独立于 DOM 的 IP 识别、中文输入、密码保护、after 素材、逐步探索、revision 冲突及 OCR 失败拒绝写入。登录态 AES-GCM 集成与既有 Windows DPAPI 回归通过。该模块不宣称已验证所有第三方站点的免人工登录流程。

## 第七部分：Loopback Bridge 与扩展配对

- 仅监听 `127.0.0.1`，端口占用回落、私有 runtime 文件、Bearer/Origin/Host 校验；扩展一次性配对，独立导入权限令牌且配置只存摘要。
- v4 工程读写、revision 冲突、素材与安全导出、配置与密钥、可取消渲染/封面/配音队列；文件变化通过短时一次性 WebSocket ticket 推送。
- 扩展连接状态、用户主动申请可选本机权限、单次/自动推送和最近工程。接收端强制重新执行像素 OCR，保留可编辑输入及 before/after/微帧。
- 截图刷新和输入封口共用串行队列，防止浏览器限额竞争丢后帧；兼容 Chrome 后台 GET 省略 Origin，权限仍限制为健康查询与导入。

已验证：四项真实 HTTP/WebSocket 集成和扩展 UI 配对→健康查询→推送→读取磁盘 v4 工程的端到端流程；三轮中文 IME 输入封口和全部素材保留。原生 App 启动/聚焦和 Studio 热更新接线在后续桌面模块完成。

## 第八部分：真人 ASR、文稿校正与去气口

- 有稿 VAD、固定 SHA-256 的 SenseVoice int8 原生 CPU 识别、兼容云端 ASR 与 SRT/VTT 导入，生成词级字幕并保存识别来源与估算标记。
- 字符编辑距离对齐中文/英文品牌词，恢复拆分的产品拼写；低相似度偏稿与未读词保留复核提示。重复短句作为候选，显式开启才剪除。
- `director.timelineCuts` 记录源时间删段，统一 Stage/打字/摄像头/字幕/混音映射，支持无损撤销；人声混音正确执行轨道 trim 与 duration。

已验证：真实 multipart 兼容 API、VAD 与 SRT、拼写校正/重复片段、同步时间映射与实际 PCM 混音。已实际下载固定模型，用上游 5.592 秒中文录音执行 native CPU 识别，得到 12 个 CTC 时间戳词。当前不将有稿 VAD 估算宣称为逐字语音识别，也不保证文档中的所有机器均能达到 3 秒处理 1 分钟的性能目标。

## 第九部分：MCP v2 全接口与场景预检

- 原 18 工具兼容 bundle/session.json，并接入 canonical project.json；新增完整清单 25 工具（原文计数为 24，实际列了 25），共 43 工具。
- 脚本/TTS/ASR、独立镜头/输入/摄像头/音轨、Visual Skills、三帧截图、封面、自动录制、提词器事件和专业 MP4 接线；参数范围校验和返回元数据统一脱敏。
- 自定义/预设场景在实际 Chromium 15%/50%/85% 渲染、倒拖复验之后才提交；每次替换使用新素材目录，失败不改变 head。
- 旧工具编辑 steps 同步主轨并保留代码场景、脚本和其他轨道；恢复保留旧素材，Remotion 素材清单加入所有轨和 before/after/微帧。
- 旧 initialize 协商及 2026-07-28 discover/version/complete 协议；独立消息 dispatch、进度与取消；有 Bridge 时推送 MCP activity 和文件更新。

已验证：7 项 MCP v2 实际集成回归，含真实 Chromium 场景失败/非确定性拒绝、替换恢复、真实本机 HTTP TTS/ASR、stdio 同批取消和 scoped WebSocket 联动；旧 MCP 与安全导出相关 74 项回归通过。MCP 录制棚唤起目前发出桌面事件，实际 ADR UI/采集接线在下一部分实施。

## 第十部分：React / TypeScript Studio 2.0

- 独立 Vite / React / TypeScript 工作台与 Motion 弹簧动效；真实项目大厅、缩略图与静音悬停预览，深浅主题和可访问的窄屏属性抽屉。
- 单标题栏、脚本栏、统一 Stage、上下文属性、多轨 NLE；V1/Z1/V2/T1/A1/A2、6px 磁吸、缩放、高度调整、重排、裁切、代码/视频拆分与手动镜头合并。重排/拆分同步场景配音、字幕、摄像头与源时间裁切。
- 自动串行保存、100 步撤销/重做；Agent 外部写入实时热更新并进入撤销栈。脚本保存先于 TTS；安全输入改字、遮挡位置/尺寸/方式、主题、画幅、镜头与字幕属性可编辑。
- 真实 FFmpeg 波形与混音预听；脚本/Visual Skills 拖入与三帧预检；图文、富文本/Markdown 复制和隔离的互动导览。
- 封面工坊接入安全推荐帧、背景/人像与全局个人形象库、四模板/三画幅/200px 信息流预览；设置中心包含 DPAPI 密钥、实际 TTS 试听、模型管理和 MCP 配置。
- ADR 独立保存麦克风/摄像头；逐镜、连续、倒计时、Space 保存、R 丢弃当前尝试并重录。历史 take 不可变，画面贴合真实语速，并接入 ASR 与去气口。
- MP4、GIF、互动 HTML、图文 ZIP 和全套交付 ZIP 共用可取消任务队列；实时预览与专业导出共用虚拟片头片尾和 Stage。
- CI 加入 Studio TypeScript 严格检查、生产构建和完整工作台端到端验证。扩展及 core 保持零第三方运行依赖。

已验证：169 项 Node 回归（167 通过、2 项可选真实模型检查跳过）、57 项原扩展 Chromium 检查、13 项完整 Studio Chromium/FFmpeg 流程和静态检查通过。补充回归覆盖真实波形、codec WebM、ADR 历史素材、revision、预览能力隔离、快速撤销、全局默认创作预设和窄屏弹窗。已检查真实深/浅界面及封面、图文和录制棚截图。

模拟媒体设备已验证麦克风/摄像头分轨，当前机器无摄像头硬件，不据此宣称实际摄像头验证通过。Windows Engine 进程托管、原生 UIA 输入、连续录屏、隐身提词器和系统文件拖出在下一原生模块完成；macOS SwiftUI 按 Phase 4 后置。

## 第十一部分：Chrome 扩展 2.0 弹窗重塑、灵动岛 HUD 与安全回环端口

- 扩展弹窗按 `UI_UX_DESIGN_SPEC.md` 升级为 360px 紧凑界面：顶部品牌栏集成桌面端连接微光绿点与主题/语言快捷切换，支持 `智能步进` / `出镜讲解` 分段胶囊与按需展开的微型圆形摄像头预览/实时音量条。
- 网页内录制浮窗升级为 Shadow DOM 隔离的顶部居中「灵动岛」悬浮胶囊：常态紧凑展示录制时长与步数，悬停/聚焦弹簧展开 `[补拍全景] [撤回] [暂停/继续] [悬停高亮] [完成]`，支持任意拖拽并在抓帧瞬间隐身。
- MV3 Service Worker 新增 `PAUSE_RECORDING`、`RESUME_RECORDING`、`UNDO_LAST_STEP` 与 `CAPTURE_RESULT_STEP`，暂停状态抑制意外点击与输入采集并同步更新徽章。
- Engine 回环绑定与资产服务新增 `packages/engine/net.mjs` 安全端口筛选，规避系统分配到 WHATWG Fetch / Chromium 禁用端口（如 `1723`、`6000`）导致的偶发失败。

已验证：170 项 Node 回归（168 通过、2 项可选真实模型检查跳过）、57 项原扩展全流程 Chromium E2E、扩展 Bridge 联调（含弹窗 2.0 切换、灵动岛暂停/补拍/撤回与推送）、UI 外观回归以及 `node scripts/check.mjs` 全部通过。

## 第十二部分：Windows 桌面端 Engine 托管、Studio 2.0 挂载、隐身提词器与原生文件拖出

- `packages/engine/bridge/serve.mjs` 新增 `--stdio-ipc` / `--studio-dir` 模式：启动后通过 stdout JSON 行协议广播 `ready`（端口、鉴权令牌、工作区与实例信息）与 `event`（转发 `project.open` / `teleprompter.launch`），并在 stdin 关闭时清理退出。
- Windows Tauri 桌面端新增 `src/engine.rs`（`EngineSupervisor`），随桌面端静默托管 Engine 进程（`CREATE_NO_WINDOW`）、转发 `clickvideo://engine-event` 到前端、在工作区目录变更时自动重启托管、并在退出/托盘关闭时同步清理。
- 桌面端主窗口正式挂载 React/TypeScript Studio 2.0（`scripts/build-desktop-web.mjs` 自动打包 `packages/studio-app/dist` 到 `apps/desktop/dist-web/studio-app/`，同时保留 `CLICKVIDEO_DESKTOP_UI=lite` 兼容回退），并收紧 CSP 仅允许本机回环 `http://127.0.0.1:*` / `ws://127.0.0.1:*`；桌面端录屏完成后自动发出 `project.open` 唤起 Studio 2.0 打开工程。
- 新增 Windows 隐身提词器（`src/teleprompter.rs` + `overlay/teleprompter.{html,css,js}` + 最小权限 `capabilities/teleprompter.json`）：无边框置顶透明悬浮窗，调用 `SetWindowDisplayAffinity(..., WDA_EXCLUDEFROMCAPTURE)` 从系统录屏流隐身，支持逐镜切换、自动滚动、字号/镜像调节与快捷键，并在录屏前选择器工具栏和 Studio 脚本栏均可一键唤起。
- 新增 Windows 原生文件拖出与定位（`src/drag.rs`）：严格白名单校验工程内 `exports/` 与 `covers/` 路径后，通过原生 Shell/OLE `SHParseDisplayName` → `IShellFolder::GetUIObjectOf(IDataObject)` → `DoDragDrop` 发起系统级文件拖拽，并提供「在资源管理器中显示」（`explorer.exe /select`）命令。

已验证：`node scripts/desktop.mjs test --locked`（31 项 Rust 单元测试通过，含 Engine IPC、隐身提词器脚本读取与路径穿越拦截、OLE 导出白名单校验）、`node scripts/test.mjs`（171 项 Node 回归：169 通过、2 项可选真实模型检查跳过，含 `serve.mjs --stdio-ipc` 与 4 窗口安全能力测试）、13 项 Studio 2.0 Chromium E2E 以及 `node scripts/check.mjs` 全部通过。

## 第十三部分：Windows 原生 UIA 输入采集、微帧回退与连续录屏（`video-clip`）

- `apps/desktop/src-tauri/src/uia.rs` 扩展 `UiaElementInfo`（`is_editable` / `value`）与 `query_focused_element()`：在专用 STA 线程上安全读取 UIA `IUIAutomationValuePattern::CurrentValue`，并严格执行密码框红线（`is_password == true` 时绝不读取明文）。
- `apps/desktop/src-tauri/src/input_hook.rs` 在不记录明文按键的前提下补充轻量化 `TypingActivity` 心跳与 `TabAfterTyping` / `EnterAfterTyping` 事件；`src/session.rs` 建立桌面输入会话状态机，自动采集 `before` / `after` 帧、采样深浅输入框配色（`estimate_input_computed_style`）、生成 Schema v4 `input` 载荷；命中密码框或 PII 规则时强制掩码为 `•`、破坏性模糊目标像素并丢弃所有微帧；在 UIA `ValuePattern` 不可用的自绘应用（如终端/IDE）自动回退为稀疏局部微帧（`micro-clip`）。
- `apps/desktop/src-tauri/src/ocr.rs` 同步扩展至对输入步骤的 `afterFrameId` 与全部 `microFrames` 执行 OCR 检测与像素破坏性打码，防止输入后帧或微帧残留敏感文本。
- 新增 `apps/desktop/src-tauri/src/video_capture.rs` 实现按需连续录屏：将目标窗口/区域/全屏的 RGBA 帧按稳定帧率通过管道交由本地 FFmpeg 编码为标准 H.264 `clips/clip_01.mp4` 并记录 `clips/clip_01.events.json`，自动落盘 Schema v4 `project.json`（含 `video-clip` 主轨场景）供 Studio 2.0 直接播放、拆分与导出。
- 桌面端录屏前选择器工具栏（`apps/desktop/overlay/selector.{html,css,js}`）新增 `智能步进` / `流畅录像` 分段模式切换，录制胶囊（`overlay/hud.js`）在连续录像模式下实时显示 `MM:SS` 计时并禁用步进专用按钮。

已验证：`node scripts/desktop.mjs test --locked`（36 项 Rust 单元测试通过，含密码/PII 强制掩码与微帧剥离、深浅输入框样式采样、真实本地 FFmpeg RGBA 管道编码可播放 H.264 MP4 与 Schema v4 `video-clip` 工程生成）、`node scripts/test.mjs`（171 项 Node 回归：169 通过、2 项可选真实模型检查跳过）与 `node scripts/check.mjs` 全部通过。

## 第十四部分：四大北极星端到端验收测试与文档收口

- 新增 `tests/north-star.test.mjs`，通过真实 MCP v2 Server（43 工具）、本地 Bridge、Chromium 确定性场景渲染、Playwright 自动录屏与本地 FFmpeg 端到端跑通 `docs/v2/PRD_AND_PRODUCT_VISION.md` 定义的全部四个北极星场景：
  - **场景 A（纯 Agent + Visual Skills 科技视频）**：`create_project` → `hero-title` + `github-repo-showcase` 场景三帧确定性预检 → `set_script_blocks` + 真实本机兼容 TTS → `plan_cover_assets` + `compose_cover` 封面合成 → `render_video` 输出真实含音轨 MP4。
  - **场景 B（实操录屏 + Code Scene 混编）**：多步点击/输入工程插入片头代码场景 → `update_input_step` 后期改字 → `plan_camera_clusters(calm)` 防头晕镜头聚类 → TTS 对齐 → 最佳 UI 帧挑选 → 零外链离线交互 HTML 导出。
  - **场景 C（全无人 Playwright 自动录屏 + 脱敏）**：针对真实本机测试页执行 `auto_record_web_flow`（文本输入、密码输入、点击、补拍结果）→ 验证密码强制掩码、邮箱 PII 不落盘、`plan_camera_clusters` 与结尾 `outro-cta` 代码场景混编。
  - **场景 D（人机接力 ADR 配音出镜棚）**：`set_teleprompter_script` → `launch_teleprompter_dubbing` 经由 Bridge WebSocket 实时送达 `teleprompter.launch` → 录制带前置静音人声 take → `transcribe_audio_track(script-vad, removeSilence: true)` 词级字幕对齐与时间轴同步 → `get_dubbing_status` 状态闭环。
- 更新 `README.md` 架构表与功能说明以如实反映 v2.0 Phase 1–3 全量能力（macOS SwiftUI 按路线图保持 Phase 4 后置；无实体摄像头硬件环境仍仅宣称模拟设备验证）。

已验证：`node scripts/check.mjs`、`node scripts/test.mjs`（175 项 Node 回归：173 通过、2 项可选真实模型检查跳过，含四大北极星端到端验收）、`node scripts/desktop.mjs test --locked`（36 项 Rust 单元测试通过）与 13 项 Studio 2.0 Chromium E2E 全部通过。
