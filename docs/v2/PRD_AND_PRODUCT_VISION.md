# ClickVideo Studio 2.0 — 产品需求与顶层愿景文档（PRD）

> **文档状态**：v2.0 架构蓝图（已与产品负责人完成全树设计决策对齐）  
> **适用范围**：Chrome 扩展、Windows 桌面端（Tauri v2 + React/TS）、本地 Engine & MCP 服务、以及未来 macOS 原生端（SwiftUI）  
> **关联文档**：
> - [SYSTEM_ARCHITECTURE.md](./SYSTEM_ARCHITECTURE.md) — 总体技术架构与 macOS 预留蓝图
> - [SCHEMA_V4_AND_PROTOCOLS.md](./SCHEMA_V4_AND_PROTOCOLS.md) — Schema v4 多轨数据模型、防头晕运镜、Input 打字与确定性场景协议
> - [AI_MCP_AND_SKILLS_SPEC.md](./AI_MCP_AND_SKILLS_SPEC.md) — TTS/生图/ASR 路由、MCP 工具集、Visual Skills 与三明治封面规范
> - [UI_UX_DESIGN_SPEC.md](./UI_UX_DESIGN_SPEC.md) — App 级桌面端与扩展 UI/UX 设计系统
> - [DEVELOPMENT_ROADMAP.md](./DEVELOPMENT_ROADMAP.md) — Phase 1–4 分阶段研发实施与验收计划

---

## 1. 产品定位与品类跃迁

### 1.1 从 v1.1 到 v2.0 的核心升级

v1.1 的 ClickDemo/ClickVideo 已验证了「零后端点击抓帧 + 像素级 PII 脱敏 + 贝塞尔缩放 + 18 个 MCP 工具」的核心闭环。但在实际制作**产品发布宣传片、技术教程、GitHub 周榜/科技资讯视频**时，纯“步骤截图演示”存在 6 个结构性天花板：

1. **缺少真人口播/摄像头与自动化 TTS 脚本剪辑能力**：无法低摩擦完成“真人出镜配音 + 字幕”或“纯文案 + TTS 驱动时间轴”。
2. **缺少无点击场景的电影级视频生成**：遇到 GitHub 项目周榜、科技新闻、产品架构与性能对比等“不需要点击操作”的内容时，无法生成高端动态视觉画面并与录屏无缝混编。
3. **缺少自动化封面能力**：纯 AI 生图存在文字乱码与 UI 失真，需要把真实截图/个人照片与 AI 氛围背景、杂志排版自动化融合。
4. **Input 打字过程缺失**：现有采集仅记录点击和按 Enter，未捕获输入框文本与打字过程，导致表单演示断裂。
5. **镜头每步往复放缩导致眩晕**：当前 `motion-engine.js` 每步结尾强制拉回 `1.0x` 全景，连续操作区域会产生明显视觉疲劳。
6. **UI 偏向工具 Demo 而非专业创作 App**：双层工具栏、幻灯片卡片条、表单堆叠属性栏、缺少全局设置中心与扩展一键推送联动。

### 1.2 v2.0 终极定位

> **ClickVideo Studio 2.0：AI-Native 电影级产品与内容视频导演工作室**  
> **= Screen Studio（丝滑实操与智能运镜） + Remotion（代码动效场景引擎） + Descript（脚本/TTS 驱动剪辑） + MCP Agent 原生协同**

核心壁垒：
- **异构内容同一时间轴混编**：真人点击/打字实操、60fps 连续录屏片段、HTML/CSS/Canvas 2D/Three.js 代码生成动效、真人摄像头画中画、TTS/人声、词级高亮字幕、BGM/SFX 全部统一在同一条多轨时间轴中。
- **人类导演 + AI Agent 双驾驶舱**：人可以在桌面 Studio 里可视化精剪，Codex / Claude Code / Antigravity 也能通过 MCP 1:1 全权操作项目，且桌面端实时热刷新预览。
- **100% 本地隐私与 BYOK 开放生态**：PII 像素级破坏脱敏保持核心护城河；TTS 与生图全面开放用户自带 OpenAI 兼容接口（如阿里云百炼）、免配置 Edge-TTS、本地 Python 脚本，并在 Agent 调用时支持原生生图能力委托。

---

## 2. 四大旗舰端到端场景（北极星验收案例）

一切架构设计以**丝滑跑通以下四个北极星场景**为最高验收标准：

### 场景 A：纯 Agent + Code Skills 自动生成「GitHub 周榜 / 科技资讯视频」
*特点：零手动点击、零手动录屏、纯数据 + 代码动效 + TTS + 自动封面。*

```mermaid
flowchart LR
    A["用户一句话指令给 Codex"] --> B["抓取 GitHub Trending 数据<br/>README / Star 曲线 / 截图"]
    B --> C["MCP get_user_presets<br/>读取 TTS/画风/品牌预设"]
    C --> D["编写紧凑分镜解说词<br/>批量 synthesize_voiceover"]
    D --> E["按音频时长装配 Visual Skills<br/>+ 现场定制 Canvas/Three.js 场景"]
    E --> F["MCP render_scene_keyframes<br/>多模态视觉自检与自动修正"]
    F --> G["Agent 生成无字氛围背景<br/>+ MCP 合成真实榜单封面"]
    G --> H["确定性 60fps 渲染<br/>配音/BGM/SFX/字幕合轨输出 MP4"]
```

**用户感知**：
- 无需动手录屏或剪辑，2–4 分钟得到一支 Apple / Linear / Fireship 质感的 60fps 科技视频 + 高点击率封面；
- 工程自动落盘到桌面端工作区，打开 ClickVideo Studio 随时可改任意一句台词、微调任意场景参数或换封面模板。

### 场景 B：产品实操录屏 + Codex MCP 导演 + TTS + Code Skills 混合宣传大片
*特点：真实交互操作 + 电影级代码片头/过场/数据对比 + 自动配音与防头晕运镜。*

```mermaid
flowchart LR
    A["扩展或桌面端 40s 录屏<br/>点击 + 打字输入 + 自动脱敏<br/>(可选同步录摄像头/麦克风)"] --> B["一键推送到桌面 App 工作区"]
    B --> C["交给 Codex: 做 60s 发布大片"]
    C --> D["MCP inspect_project + 看每步截图<br/>理解产品流程与卖点"]
    D --> E["插入 HeroTitle 片头 / 3D 性能对比<br/>/ OutroCTA 代码场景"]
    E --> F["智能防头晕运镜聚类<br/>+ 输入步打字机与键音特效"]
    F --> G["每步生成卖点解说词<br/>调阿里云 TTS / Edge-TTS 自动对齐时长与字幕"]
    G --> H["智能选最佳产品 UI 帧 + 个人常驻照<br/>+ AI 光影背景合成封面"]
    H --> I["桌面 Studio 实时热刷新<br/>微调后导出 MP4 + 交互 HTML + 封面"]
```

### 场景 C：全无人 AI 自动录屏 + 制作产品宣传片（Zero-Touch Autonomous Demo）
*特点：不需要人手点一下网页、不需要人声和摄像头——给 Codex 一个产品 URL 或本地开发地址，端到端全自动出片！*

```mermaid
flowchart LR
    A["用户给 Codex 产品 URL / 本地地址<br/>(需要登录时首次弹窗保存登录态或接管 Chrome 标签页)"] --> B["Codex 调 MCP auto_record_web_flow<br/>Playwright/CDP 2x Retina 自动点击/输入/滚动抓帧<br/>强制像素级 PII 脱敏与密码掩码"]
    B --> C["自动防头晕镜头聚类 + 打字机动画<br/>插入片头 / 3D 对比 / 结尾 Code Scenes"]
    C --> D["批量写解说词 + 调 TTS 自动对齐时长与词级字幕"]
    D --> E["Agent 生图底图 + 真产品 UI 合成封面<br/>确定性 60fps 导出成片 MP4"]
```

### 场景 D：人机接力——AI 录画面写提词稿，真人仅看提词器补录摄像头与人声（ADR 配音出镜棚）
*特点：彻底告别“一边手忙脚乱点按钮、一边盯镜头怕念错”的录制焦虑！*

```mermaid
flowchart LR
    A["Codex 自动录完产品画面 + 混编代码场景<br/>并调 MCP set_teleprompter_script 写入分镜提词稿"] --> B["MCP launch_teleprompter_dubbing<br/>一键唤起桌面端「ADR 配音出镜棚」"]
    B --> C["摄像头正下方滚动 AI 提词稿<br/>支持「逐镜补录(按 R 单镜重录)」或「一口气跟播连录」"]
    C --> D["每镜时长自动贴合你的真实语速<br/>录完 3 秒自动零错字字幕对齐 + 标删口误重念"]
    D --> E["摄像头智能避让 + 合成封面 → 导出成片"]
```

---

## 3. 八大核心能力产品需求规格

### 需求 1 & 2：配音、摄像头、提词器、字幕（真人出镜 vs 纯文字+TTS）

| 维度 | 模式 A：真人出镜 + 口播（Live Presenter） | 模式 B：纯文字 + TTS（Script-First，最简便） |
| --- | --- | --- |
| **核心交互** | 录制前开启摄像头/麦克风 + 隐身提词器，边操作边讲 | 左侧脚本栏为每步/场景写（或 AI 生成）台词，改字即改时间轴 |
| **采集与存储** | 屏幕帧/片段 + 摄像头独立视频轨 + 麦克风独立音频轨**严格分轨** | 按 `hash(文本+引擎+音色+语速+参数)` 增量生成并本地缓存音频，改一句只重算一句 |
| **提词器** | **深度接入 MCP**：屏幕顶部贴近摄像头区域的半透明滚动浮窗（系统级录屏隐身：`WDA_EXCLUDEFROMCAPTURE` / `sharingType=.none`）；既支持真人边操作边提词，也支持 AI 录完画面后直接唤起**「双节奏 ADR 配音出镜棚」**（逐镜补录/单镜重录 + 一口气跟播连录） | 无需提词器 |
| **摄像头形态** | 圆形 / 圆角矩形 / 竖版人像 / **实时人像透明抠像**；支持背景微虚化、镜像、人脸居中、音量呼吸圈 | 可选开启极简声波条或静态作者头像微动环 |
| **摄像头智能布局** | 1) 片头/片尾/强调步可放大半屏或全屏；2) **智能避让**：鼠标/镜头焦点落入摄像头所在象限时自动平滑滑移到对角 | — |
| **时间轴同步** | 点击事件打时间锚点；录完离线极速分析，支持一键去静音气口与**自动标删口误重念段** | **音频反向驱动时长**：音频长度 + 缓冲自动决定每步/场景 `holdMs` 与切换点，支持 `[pause:400ms]` 等轻标签 |
| **字幕生成与样式** | 四级轻量化引擎：有稿走 **0 模型 VAD 文稿对齐**；无稿/纠偏走免 Python 端侧 **SenseVoice-Small ONNX（~200MB 永久免费离线，支持文稿词表零错字校正）**；可选阿里云百炼 ASR / 未来 macOS 系统自带 `SFSpeechRecognizer` / 导入 `.srt/.vtt` | Edge-TTS 原生输出词级边界；OpenAI 兼容 TTS 自动轻量对齐拿词级时间戳 |
| **字幕视觉与防遮挡** | 5 套内置电影级模板（Apple 磨砂条 / Kinetic 逐词弹跳高亮 / 中英双语 / 极简描边 / 侧栏脚本）；自动检测 `targetRectStage`，点击区在底部时字幕自动避让 | 同左（完全共用同一字幕渲染轨与模板库） |

### 需求 3：无点击视频自动化 & Code Scene + Visual Skills 高级感体系

1. **确定性代码场景引擎（Deterministic Scene Runtime）**：
   - 支持 HTML、CSS、SVG、Canvas 2D、Three.js、WebGL/GLSL Shader。
   - 通过统一虚拟时钟协议 `seek(timeMs, context)` 驱动画面，在编辑器中可任意拖动进度条零延迟预览，导出时逐帧步进输出 **60fps 零掉帧成片**。
2. **电影级视觉设计铁律（防「廉价 PPT 感」）**：
   - **主题锁定（Theme Lock）**：整条视频共享同一套设计 Token（4 套内置高阶主题：`Obsidian Glass`、`Apple Ceramic`、`Editorial Paper`、`Cyber Terminal`），锁定字体层级、留白率（≥35%）、圆角、光影方向与细颗粒胶片噪点（Film Grain）。
   - **物理动效与声画咬合**：禁用生硬线性淡入；全面采用阻尼弹簧阶梯入场、微视差、Shared Element 缩放聚焦，搭配转场 Whoosh、数字 Tick、敲击音效与 BGM 自动闪避（有人声自动压低 -14dB）。
   - **真实活数据**：GitHub 周榜/新闻场景直接渲染真实仓库指标、动态绘制的 Star 折线、Shiki 语法高亮代码与真实官网/产品截图。
3. **两层 Skills 体系**：
   - **内置 10+ 精品 Scene Skills（保下限）**：片头、榜单滚动、GitHub 仓库卡、Code Magic Move、终端回放、指标增长图表、3D 设备展示、对比分屏、新闻社论卡、结尾 CTA。
   - **开放式 `scene-authoring` Skill（拉上限）**：允许 Codex 等 Agent 现场编写自定义 HTML/Canvas/Three.js 场景并通过 MCP 视觉自检关键帧修正排版。

### 需求 4：三明治自动化封面工坊（真素材 + AI 美术 + 精准排版）

1. **支持画幅一键适配**：`16:9`（B站 / YouTube）、`3:4`（小红书）、`9:16`（抖音 / Reels / Shorts）、`1.91:1`（Twitter / GitHub OG）。
2. **三明治合成流程**：
   - **素材层**：
     - 自动评分挑选视频/录屏中最清晰、构图完整、无大面积打码的 Top 3 产品 UI 关键帧；
     - 若含摄像头轨，自动挑选睁眼、正脸、清晰度高的 Top 3 人像帧；
     - 支持读取全局「个人形象素材库」（常驻微笑/惊讶/指点半身照 + Logo），也支持单次拖拽上传照片；
     - 内置轻量本地人像抠图（去除杂乱背景，自然融入封面）。
   - **AI 美术层**：AI/Agent 自动规划 3 组高点击标题（主标题 4–8 字 + 情绪角标）与配色，生图模型**只生成无文字的纯净背景、光影层次或视觉隐喻元素**，绝不让 AI 乱画产品 UI 或文字。
   - **杂志排版层**：确定性 HTML/Canvas 模板引擎合成（`Keynote 悬浮`、`YouTube 测评人像+UI`、`GitHub 极客暗黑数据卡`、`小红书杂志拼贴`），一次生成 3–4 版候选方案，提供 **200px 信息流缩略图可读性校验视图**，支持微调文案、换照、换模板后高清导出 PNG/JPG/WebP。

### 需求 5：专业 App 级 UI/UX 与扩展协同

- **技术架构**：`packages/core` 保持零依赖纯 ESM；桌面端（Windows Tauri）升级为 **React + TypeScript + Vite** 打造现代 NLE 级工作台；Chrome 扩展保留轻量化采集器 + 轻版 Studio，且支持**一键推送工程到桌面 App 精剪**。
- **桌面端三窗口心智**：`Studio Hub（项目大厅）` → `Pre-Record Dock（毛玻璃录制浮岛）` → `4 区 NLE 创作工作台（极简单层标题栏 + 左侧脚本/场景面板 + 中央 60% 聚焦画布 + 底部含 Z1 镜头轨/波形的多轨时间轴 + 右侧上下文可视化属性栏）`。
- **扩展端定位**：紧凑精致采集弹窗（模式切换、实时小圆摄像头与音量条、脱敏开关、推送桌面端）+ 网页内「灵动岛」极简录制 HUD。
- **全局设置中心**：集中管理 AI 引擎（TTS/生图/ASR URL+Key 与代理策略）、创作默认风格预设（Brand Kit / TTS 风格 / 生图风格）、个人出镜素材库、以及 **MCP 服务状态监控 + 一键复制 Codex/Claude/Cursor 配置**。

### 需求 6：Input 输入捕获与丝滑打字动画

- **双模式采集**：
  - **浏览器端**：聚焦 `input / textarea / contenteditable` 拍 `beforeFrame` + 采集控件计算样式 + 正确处理中文 IME（`compositionstart/end`）记录确认文本 + 失焦/提交拍 `afterFrame`；若检测到输入期间产生下拉联想/复杂 DOM 弹窗，自动或一键升级为局部微帧回放。
  - **桌面端**：优先经 UIA `ValuePattern`（未来 macOS 经 `AXValue`）抓取文本与前后帧；对自绘/IDE/终端控件自动启用聚焦期间 **12–15fps 局部脏矩形微帧（Micro-Clip）**。
  - **隐私铁律**：密码、邮箱、API Key、银行卡等敏感输入框**永不落盘明文**，自动存为安全掩码（`••••••••`）并以掩码打字动画渲染。
- **双模式渲染 + 后期可改字**：
  - **样式贴合打字机（默认）**：按真实输入框字体/字号/颜色逐字自然键入 + 闪烁光标 + 轻微机械键音，落地瞬间无痕切入 `afterFrame`；录屏打错字可直接在 Studio 修改 `typedText` 自动修正成片。
  - **局部微帧回放**：完整还原搜索补全菜单、富文本工具栏与中文输入候选框。

### 需求 7：防头晕智能运镜状态机（Smart Camera Choreography）

彻底解决 v1.1 “每次点击都放大→缩小回 1.0x”带来的眩晕感：
1. **安全区锁定（Deadzone Lock）**：当处于放大态时，若下次操作位于当前放大视野中心 70% 安全区内，**镜头完全锁定不缩放、不晃动**，仅鼠标光标自然移动点击。
2. **近距同倍率平移（Smooth Dolly Pan）**：若下一点超出安全区但仍在同一页面且距离 `< 35%` 屏幕对角线，保持当前倍率平滑滑轨平移，不缩回 1.0x。
3. **上下文拉远（Smart Pull-Out）**：仅在跨半屏大跳跃、页面跳转、连续放大满阈值步数或结果总览步时优雅拉回 `1.0x`。
4. **独立 Z1 镜头轨掌控**：底部时间轴提供独立的蓝紫色缩放区块，用户或 MCP 可直接合并、拆分、拖拽起止时间，全局提供 `沉稳防晕（默认）` / `动态跟拍` / `经典单步` 三档预设。

### 需求 8：跨端热协同与 macOS SwiftUI 预留

- **统一 `.clickdemo` v4 目录工程**：扩展一键通过本机回环安全 Bridge 推送至桌面端；Codex 调 MCP 写入磁盘后，桌面端通过文件监听毫秒级热刷新预览与时间轴，保留 Undo 历史与 `.clickdemo.json` 便携导出。
- **macOS 原生端（Phase 4，架构现已预留）**：前端采用 **SwiftUI**，底层直连 `ScreenCaptureKit` + `CGEventTap` + `AXUIElement` + `Vision`（离线 OCR 与实时人像抠像）+ `AVAssetWriter` 硬编 + `WKWebView` Code Scene 宿主，100% 共享 `.clickdemo` v4 工程格式、MCP 服务与 Visual Skills 生态。

---

## 4. 非功能性需求与红线原则

1. **隐私红线不可退让**：所有本地 PII 像素破坏脱敏、敏感输入框掩码保护、API Key 系统密钥链安全存储（绝不写入导出项目包）为强制回归测试项。
2. **核心零依赖边界**：`packages/core/` 保持零第三方运行时依赖，确保浏览器扩展体积、单文件交互 HTML 导出与 Node 单测稳定可控。
3. **向后兼容**：v2.0 必须无损读取、升级和导出 v1.1 的 Schema v3 `.clickdemo.json` 与工作区工程。
4. **渲染确定性**：同一工程在任何硬件性能的机器上导出 60fps 视频，必须保证逐帧一致、音画零漂移、无掉帧。
