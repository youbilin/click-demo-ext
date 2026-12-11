# ClickVideo v4 M4 & M5 技术方案：20 套视觉场景库、四件套 Agent Skills、MCP 与 Studio 同步

> **目标**：
> - **M4** 彻底打破单体 364 行 `scenes.js` 的天花板，将内置视觉场景升级为 **20 套模块化、带“运转机制（Mechanism）”与 `[cue]` 踩点的电影级场景**；
> - **M5** 交付 **四件套模块化 Agent Skills + 一键跨工具安装脚本 + 7 个新 MCP 工具 + Studio UI 全量同步 + 多风格真片实测验收**。

---

## 第一部分（M4）：20 套 Visual Skills 模块化重构与扩充

### 1.1 代码组织改造（彻底拆分单体 `scenes.js`）

```text
packages/visual-skills/
├── scenes.js                         # 薄兼容转发层（向后兼容旧版 import { createPresetScene }）
├── scenes.css                        # 公共排版基础与响应规则（具体风格材质交由 Style Skill tokens.css）
├── styles/                           # 9 套内置一体化 Style Skills（见 STYLE_SKILLS_SYSTEM.md）
├── scenes/
│   └── <skill-id>/
│       ├── manifest.json             # contractVersion: 2, propsSchema（含 variant / schematic）, cuesHint
│       ├── index.html                # 加载 ./scene.js 并注册 window.__CLICKVIDEO_SCENE__
│       └── scene.js                  # 独立高质量模块，消费 cv/kit、cv/icons、style backdrop 与 [cue]
└── skills/                           # 四件套 Agent Skills（见第二部分）
```

### 1.2 全量 20 套场景共性质量标准

每一套场景必须同时满足 6 条刚性质量规范：
1. **每镜必有运转机制（Mechanism）**：禁止纯静态排版卡片 + `opacity/translateY` 入场；每镜必须具备持续推进或回应旁白的视觉机制（轨迹描边、扫描矩阵、状态机流转、里程表翻页、3D 轨道反光、粒子凝聚或手绘笔触绘制）。
2. **零空首帧（`t = 0ms`）**：第 1 帧必须已有清晰的背景质感、核心框架或首元素起势，绝不出现纯黑/纯白空帧。
3. **`[cue:id]` 语义踩点 + 智能降级**：所有多阶段场景优先对齐 `context.narration.cues`，无 cue 时自动按分句停顿或合理黄金比例推进。
4. **多构图变体（`props.variant`）**：每套场景提供 `2–3` 种差异化布局变体（缺省值兼容 v3 旧调用），防止多支视频画面雷同。
5. **焦点锚点上报（`getFocusAnchor`）**：核心交互/高亮元素实时上报归一化焦点框，无缝对接 `zoom-through` / `iris` 连续转场。
6. **字幕安全区 & 竖屏自适应**：有字幕时自动把主内容收敛至安全区上方（避开底部 18%），横屏 `16:9` 与竖屏 `9:16` / `3:4` 均经审计验证 0 溢出。

### 1.3 现有 15 套场景全面重做清单（100% 向后兼容旧 Props）

| Skill ID | 重做后的核心运转机制（Mechanism） | 新增构图变体 (`variant`) | 踩点与焦点锚点 |
| --- | --- | --- | --- |
| `hero-title` | 消费 Style 专属背景（含 Three.js 粒子地形/液态窗/手绘纸纹）、逐词遮罩上浮揭露 + 关键词强调色/Shader 镂空窗 + 可选品牌 Logo 与 HUD 边栏 | `editorial-left` / `centered-monolith` / `split-kinetic` | `[cue:sub]` 触发副标与底光带；上报核心词锚点 |
| `ranking-board` | 榜单条目阶梯滑入 + 动态能量条增长 + 按 `[cue:item-N]` 逐条展开聚光卡片与数值里程表滚动 | `split-list` / `compact-bars` / `podium-focus` | `[cue:item-0..N]` 精准切换焦点；上报当前选中行矩形供 `zoom-through` 穿入下镜详情 |
| `github-repo-showcase` | 升级真实 3D 微倾玻璃/纸卡容器 + 贝塞尔 Star 增长曲线附面积渐变与光点追踪 + 里程表 Star 计数 + 语言占比动画条 + Lucide 图标亮点胶囊 | `classic-split` / `metrics-hero` | `[cue:growth]` / `[cue:highlights]` 触发曲线高潮与亮点弹入；上报主卡片锚点 |
| `code-magic-move` | Shiki 离线高亮字符级丝滑变形 + 动态行聚焦聚光灯（带微推近镜头）+ Diff 增删色标 + 右侧可选注解引线 | `single-morph` / `side-by-side-diff` / `annotated-focus` | `[cue:morph]` 精确触发前后代码变形，`[cue:line-N]` 跳移焦点行 |
| `terminal-replay` | 高质感风格化终端壳 + 拟人化命令打字（可配 `tick` 键音）+ 流式 ANSI 输出与进度条推进 + 执行成功徽章反馈 | `macos-window` / `minimal-shell` / `split-output` | `[cue:cmd-N]` 触发每条命令输入与输出展开 |
| `metric-counter` | **机械翻页里程表（Odometer）**大数字 + d3 平滑面积/折线/对比柱状图实时绘线 + 峰值标注引线 + 来源/范围微标（防虚假数据） | `hero-curve` / `kpi-trio` / `delta-badge` | `[cue:peak]` 触发终值定格（联动 `stab` 音效）与标注引线弹出 |
| `device-3d-stage` | 重写为 Studio 级 Three.js 圆角拉伸铝/玻璃机身 + PMREM 柔光环境反射 + 屏幕扫光 + 柔和地面投影 + 可控电影运镜轨道 | `laptop-orbit` / `phone-float` / `dual-device` | `[cue:focus]` 切换推轨倍率与仰角；上报屏幕区域锚点 |
| `split-compare` | 带发光拉柄的拉幕对照 / 左右联动放大镜对照 + 差异指标浮标 + 往返停顿让观众读清细节 | `curtain-slider` / `side-depth` / `toggle-flash` | `[cue:reveal]` 触发拉幕主推进与胜出侧徽章高亮 |
| `news-editorial` | 报刊级排版网格 + 原文金句荧光马克笔/下划线匀速扫过 + 侧边证据胶囊与引线标注 + 严格出处标头 | `magazine-split` / `pull-quote-hero` | `[cue:quote]` 触发马克笔高亮扫光，`[cue:fact-N]` 依次点亮事实条 |
| `outro-cta` | 品牌 Logo 呼吸光环 + 网址/二维码/Star 交互胶囊 + 底部 Trace Bar 收束到终点光点 + 优雅淡出 | `centered-brand` / `action-card` / `minimal-trace` | `[cue:cta]` 触发地址卡片高光扫过与轻脉动 |
| `bento-feature-grid` | Apple 级非对称 Bento 网格 + 每格内置 Lucide 图标与动态微组件（迷你曲线/进度环/开关动画）+ 按 `[cue]` 轮流聚光抬升 | `asymmetric-hero` / `uniform-grid` | `[cue:card-N]` 精准切换聚光卡片并上报该卡片锚点 |
| `flow-architecture` | 支持多行/分支拓扑节点 + SVG 发光数据包沿连线实时穿行 + 节点处理态呼吸灯 + 门禁通过/拦截状态演出（支持 `SCHEMATIC` 徽标） | `linear-pipeline` / `hub-spoke` / `layered-stack` | `[cue:step-N]` 驱动数据包抵达对应节点并展开细说明 |
| `problem-solution-split` | 左痛点右方案动态演进：旧痛点依次浮现 → 手绘/红色删除线划除并退暗 → 右侧新方案带 Lucide 勾选与指标对比弹入 → 底部结论胶囊落槌 | `dual-column` / `before-after-flip` | `[cue:strike]` 触发划除旧痛点，`[cue:solve]` 突出升级方案，`[cue:takeaway]` 落结论 |
| `kinetic-quote-card` | 分层大字动能排版 + 关键词放大/撞色/下划线扫光/Shader 镂空窗 + 轻声浪几何装饰 + 归属署名 | `centered-statement` / `editorial-italic` / `slam-echo` | `[cue:highlight]` 或 `**强调词**` 精确触发关键词高亮爆发 |
| `product-spotlight-card` | 风格化产品窗口壳 + 扫描光束 + 智能聚焦准星框与背景微压暗 + 自动避让指向性说明气泡 | `reticle-scan` / `magnifier-loupe` | `[cue:spot]` 锁定局部焦点并弹出气泡；上报准星框作为焦点锚点 |

### 1.4 新增 5 套高频通用叙事场景（补齐 20 套矩阵）

| # | Skill ID | 适用题材 | 核心运转机制与变体 |
| --- | --- | --- | --- |
| 16 | `chapter-divider` | 章节切换、主题大转折 | 超大章节号（`01 / 02`）压底视差 + 章节标题逐词遮罩揭露 + 顶部/底部 Trace Bar 进度跳转 + 可选斜向标语带或手绘墨迹扫过；变体：`monolith-num` / `index-highlight` / `tape-slam` |
| 17 | `chart-story` | 评测基准、商业/技术数据叙事 | 基于 `d3-shape` + Canvas/SVG 的多形态动态图表（`bar` / `line` / `area` / `donut` / `grouped-bar`），支持按 `[cue]` 依次生长柱体/绘线、聚光标注特定柱/点、显示数据来源与 `SCHEMATIC` 标记 |
| 18 | `timeline-roadmap` | 发展历程、架构演进、路线图复盘 | 横向/纵向连续时间轨道，随进度与 `[cue:node-N]` 平滑平移镜头聚焦当前里程碑，动态展开年份/版本徽章与图文浮卡；变体：`horizontal-track` / `vertical-rail` |
| 19 | `kinetic-headline-reel` | Fireship / Showreel 高能短句连击 | 单镜内按 `[cue:beat-N]` 或节拍网格连续打出 `3–6` 拍超大动能词/重击词（含叠影 Slam、反色闪切、斜向标语带与数字爆弹），专治需要 4 秒讲完 4 个核心爆点的高密度片段；变体：`slam-sequence` / `ticker-burst` |
| 20 | `ui-callout-tour` | 复杂界面多点导览（替代多步重复录屏） | 在单张高清真实产品截图中配置 `2–4` 个焦点区域 `stops[]`，按 `[cue:stop-N]` 平滑缩放推轨至目标局部，动态绘制贝塞尔引线 + Lucide 图标浮窗卡片，讲完自动回拉全景；变体：`zoom-tour` / `overview-pins` |

---

## 第二部分（M5）：四件套模块化 Agent Skills 体系与安装脚本

### 2.1 四件套 Skill 目录结构（渐进式披露 `SKILL.md` + `references/`）

全部置于仓库 `packages/visual-skills/skills/`（既有 `scene-authoring/SKILL.md` 保留为轻量指向旧路径的兼容跳转页，避免老配置失效）：

```text
packages/visual-skills/skills/
├── clickvideo-workflow/                 # 1. 端到端制片导演总控 Skill
│   ├── SKILL.md                         # 核心触发规则、先声后画 SOP、双检查点、返修循环
│   └── references/
│       ├── voice-first-sop.md           # 完整 MCP 调用链路与修订号/快照安全规范
│       ├── storyboard-template.md       # brief.md（事实溯源）与 storyboard.md（时间预算+机制+声音）模板
│       └── critique-rubric.md           # 10 分制审片/审乐评分量表（<8 分揪最差 3 处循环返修）
├── clickvideo-style/                    # 2. 风格与美术指导 Skill
│   ├── SKILL.md                         # 风格选型决策树、底色轮转原则、brandOverride 与实操统一法则
│   └── references/
│       ├── style-catalog.md             # 9 套内置风格速查（适用题材/底色/字体/转场族/配乐）
│       └── anti-slop-rules.md           # 反 AI 味硬禁令（禁滥用紫蓝霓虹/禁干卡片堆砌/禁空首帧/禁假数据）
├── clickvideo-motion/                   # 3. 动画引擎与代码场景生成 Skill
│   ├── SKILL.md                         # 何时用 20 预设 vs 写定制 code-scene、Contract v2、[cue] 与焦点转场规范
│   └── references/
│       ├── motion-kit-api.md            # cv/kit 与 cv/icons 完整 API 速查与可直接复用的代码模式
│       ├── mechanisms-cookbook.md       # 12 种“运转机制”配方（路由网格/扫描矩阵/状态机/粒子凝聚/数据流等）
│       ├── painted-ink-guide.md         # 自研水彩与沸腾墨线引擎编码指南（boilSeed 隔离、加色光晕）
│       └── deterministic-pitfalls.md    # 确定性渲染避坑清单（safeRadius、零定时器、字体子集、SwiftShader 预算）
└── clickvideo-sound/                    # 4. 音乐编曲、音效与审乐 Skill
    ├── SKILL.md                         # Score Engine 配置哲学、章节能量弧线、调内转场音效与留白法则
    └── references/
        ├── score-arrangement.md         # 9 套配乐预设与 intro/lead/deep-dive/climax/outro 编排指南
        ├── transition-sfx-rules.md      # 淘汰噪声 whoosh、约半数留白、禁止连发与微交互音配合
        └── audio-audit-guide.md         # 如何解读 showspectrumpic 频谱图与分章 RMS 报告并调优混音
```

### 2.2 `clickvideo-workflow` 核心导演纪律（吸收 `opus-video-skills` + `explainer-video`）

1. **选题与事实溯源（Facts are Sacred）**：
   - 先拉取 `get_user_presets` 与 `list_style_skills` / `get_style_guide` 锁定风格基调；
   - 产出结构化 `brief`（所有出现在画面与解说中的数字、基准、版本均须注明来源与范围）；凡示意性内容（Mock 数据、示例架构、演示 ID）一律标记 `SCHEMATIC` 或使用 `redactedBlock`。
2. **先声后画 + 重点时间预算 + Checkpoint 1**：
   - 合理分配章节时长比例（主力核心章节占 `35%–45%`，单镜严格控制在 `3–7 秒`，拒绝 15 秒长独白）；
   - 编写每镜脚本并预埋 `[cue:id]` 与 `**关键词**`，同步注明每镜的 `mechanism`（画面机制）、`groundVariant`、`energyLevel`、`transition`；
   - **Checkpoint 1（剧本确认）**：默认向用户展示紧凑分镜表确认重点与措辞后再开始配音/建画面（若用户明确要求“直接全自动出片”则自动跳过）。
3. **语音先行对齐时长与踩点**：
   - 先挂载骨架场景并调用 `set_script_blocks` + `synthesize_voiceover`（或发起真人 ADR 提词补录 `launch_teleprompter_dubbing`），拿到**真实精确时长、词级时间轴与 `resolvedCues`**。
4. **按实测时间轴构建画面与配乐**：
   - 优先使用 20 套内置电影级预设（配 `variant` 与 `[cue]`）+ 独特原理/隐喻镜用 `add_code_scene` 调用 `cv/kit` 编写机制动画 + 必要时 `auto_record_web_flow` 混编实操录屏；
   - 调用 `apply_style_preset` 统一实操与动画风格，调用 `configure_score`（或 `set_bgm_and_sfx` 绑定本地 BGM 节拍网）完成配乐与调内转场音效编排。
5. **多模态审片与审乐返修闭环（Critique Loop）**：
   - 对核心场景调用 `audit_scene_motion` 查看 6–9 格接触表与自动化遥测报告；
   - 对关键跨镜转场调用 `render_transition_strip` 检查 6 帧转场连续横条；
   - 调用 `audit_project_audio` 检查分章 RMS 能量层次、削波/响度与频谱图；
   - 按 10 分制量表自评（信息清晰度、机制表现力、节奏踩点、构图对比与安全区、转场连贯度、听觉层次）；凡任一镜头 `< 8 分`，列出最差 3 处缺陷逐一修复并重审，直至全部达标。
6. **版本化渲染输出 + 封面 + Checkpoint 2**：
   - 每次渲染采用递增新文件名（如 `video_v1.mp4`、`video_v2.mp4`），规避 Windows 文件占用导致静默覆写失败；
   - 先产封面候选（`select_best_cover_frames` + `plan_cover_assets` + `compose_cover`），再交付成片、接触表与音频报告供用户 **Checkpoint 2 验收**。

### 2.3 一键跨 Agent 安装脚本（`scripts/install-skills.mjs`）

在仓库根目录提供零依赖 Node 脚本，并在 `package.json` 暴露 `npm run install:skills`：
- **支持目标目录**：`~/.claude/skills`、`~/.codex/skills`、`~/.gemini/config/skills`、`~/.agents/skills`（自动探测本机已存在的 Agent 配置根目录，也支持 `--targets claude,codex,gemini,agents` 显式指定）；
- **Windows 友好安装模式**：默认采用带 `.clickvideo-skill.json` 版本指纹的**安全原子复制**（无需 Windows 开发者模式或管理员权限创建符号链接），同时提供 `--link` 可选符号链接模式与 `--dry-run` 预演模式；
- **严格隔离**：仅写入/更新 `clickvideo-{workflow,style,motion,sound}` 4 个目录，绝不触碰用户其他已有 Skill。

---

## 第三部分（M5）：MCP Server 新增工具与契约升级

在 `mcp/v2-tools.mjs` 增量新增 **7 个 v4 工具**（总计 **50 工具**），并对既有 `add_preset_scene` / `add_code_scene` 增量放开 `transition`、`groundVariant`、`energyLevel`、`chapterId`、`audioLeadMs`、`audioTailMs` 字段（100% 向后兼容）：

| 新增 MCP 工具 | 类型 | 核心能力与返回值 |
| --- | --- | --- |
| `list_style_skills` | 只读 | 列出 9 套内置 + `~/.clickvideo/styles/` 本地全部 Style Skills（含 `id`、`name`、`tagline`、`bestFor`、`grounds`、`music`、`transitions`、`source`） |
| `get_style_guide` | 只读 | 返回指定 Style Skill 的完整 `STYLE.md`、`style.json` 以及 `cv/kit` 常用积木与反 AI 味摘要，**确保仅连 MCP 未安装本地 Skill 的 Agent 也能拿到最新规范** |
| `apply_style_preset` | 写入 | 一键应用指定 Style Skill + 可选 `brandOverride`（`accent / secondaryAccent / logoSrc / brandName`），自动同步项目主题、未锁定 `code-scene`、实操 `director.styleSkin`、字幕强调色与 Score Engine 默认预设 |
| `configure_score` | 写入 | 配置共享时间轴程序化配乐（`enabled / preset / key / bpm / intensity / chapterArc / transitionSfxMode / maxImpacts / baseVolume / duckingDb`）及单镜/章节 `energyLevel`，或切换为本地 BGM 并返回测算出的 BPM 节拍信息 |
| `audit_scene_motion` | 只读（多模态） | 运行确定性 9 时刻 DOM/视觉/动态遥测审计（零空首帧、溢出裁切、字幕安全区碰撞、字号与对比度、中段僵死检测），返回结构化诊断 JSON + **1 张高清 6–9 格时间序列接触表拼图** |
| `render_transition_strip` | 只读（多模态） | 针对指定 `sceneId`（或其切入点）渲染切点前后 6 帧连续转场横条（`6×1`），供多模态 Agent 检验焦点穿镜/虹膜/擦除连贯性 |
| `audit_project_audio` | 只读（多模态） | 合成或读取当前项目混音，返回 LUFS、True Peak、语音信噪比、噪声 whoosh/impact 统计、分章节 RMS 表 + **带场景切点标注的 `showspectrumpic` 频谱图** |

---

## 第四部分（M5）：ClickVideo Studio UI 同步改造

在 `packages/studio-app/` 中保持原有简洁专业 NLE 布局，完成以下无侵入同步升级：

1. **Bridge 资产接口扩展（`packages/engine/bridge/index.mjs`）**：
   - 新增 `GET /v1/assets/styles`、`POST /v1/assets/styles/import`、`GET /v1/projects/:id/audit-scene`、`GET /v1/projects/:id/audit-audio`；
   - `assets.updated` WebSocket 事件扩展 `kind: 'styles' | 'skills' | 'bgm' | 'all'`，支持本地目录实时热刷新。
2. **右侧属性面板（`packages/studio-app/src/editor/PropsPanel.tsx`）**：
   - **全局美学区**：将写死的 4 个 `themes` 数组替换为从 Store 动态读取的 Style Skills 网格卡片（展示 `primary / contrast / accent` 三色点与 `内置 / 本地` 角标）；下方新增可折叠 **品牌覆写（Brand Override）** 区块（强调色选择器、品牌名称、Logo 选择，一键同步实操录屏背景与字幕配色）；
   - **配乐区**：支持一键切换「程序化编曲 Score Engine（风格预设 / BPM / 强度 / 章节能量弧线开关）」与「本地/导入 BGM（展示自动识别的 BPM 标签）」；
   - **单场景属性区**：转场下拉框动态扩展至全部 11 种转场与调内音效策略；新增 **镜头底色轮转（`auto / primary / alt / contrast / accent`）**、**章节能量等级（`intro / lead / deep-dive / climax / outro`）** 与 **J-cut 提前进声滑块（`0–450ms`）**。
3. **场景编辑器（`packages/studio-app/src/editor/SceneEditor.tsx`）**：
   - 适配 20 套内置与本地场景的 `variant` 下拉选择器；
   - 若当前场景已绑定解说脚本，顶部展示该镜自动解析出的 `[cue:id]` 标签列表（一键复制/点击插入 props），方便手工微调踩点；
   - 底部新增 **「生成 9 格审片接触表」** 快捷按钮，直接展示审计告警与时间轴拼图预览。

---

## 第五部分：M5 终期真片实测验收计划

在 M5 合并前，必须完整使用 **四件套 Agent Skills + MCP 工具链**（不作弊手改底层文件）端到端生成以下 **3 条真实 1080p60 MP4 验收样片**，并随 PR 附带接触表、转场横条与音频频谱图供人工肉眼与听觉验收：

| 验收样片 | 风格与模式 | 验收核心看点 |
| --- | --- | --- |
| **样片 A：产品发布混剪（~45s）** | `obsidian-glass` + `brandOverride` + 实操录屏混剪 | 验证 `code-scene` 与 `capture-step` 风格无缝统一、3D 圆角设备质感、J-cut 流畅度、`zoom-through` 穿镜衔接与 Score Engine 章节能量推进 |
| **样片 B：高能功能快剪（~35s）** | `kinetic-punch` + `120 BPM` 强卡拍配乐 | 验证黑/酸橙/米白/钴蓝底色轮转、`kinetic-headline-reel` 重击大字、Three.js 生成层/文字 Shader 窗、HUD 分段进度条、调内转场音效与零白噪声 whoosh |
| **样片 C：技术原理科普（~45s）** | `blueprint-chalk` 或 `painted-ink`（双风格抽验） | 验证 `painted-ink` 水彩与沸腾墨线防抖动效果、`flow-architecture` + `chart-story` 运转机制、`[cue:id]` 精准跟词踩点、`deep-dive` 半拍柔和配乐与零字幕安全区遮挡 |
