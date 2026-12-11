# ClickVideo v4 全面升级总览与实施路线图（Roadmap）

> **核心定位**：v3 打通了双管线极速渲染、阿里云百炼全栈 AI、WGC/WASAPI 原生采集与零门槛 Windows 安装包；**v4 专攻「成品观感与听感的质变」**——围绕 **动画生成引擎、音乐与声音系统、一体化风格 Skills、视觉场景库与四件套制片 Agent Skills** 做彻底重构。
>
> **质量标杆**：**Apple / Linear 发布会级产品质感 + Fireship / 科普解说级高节奏信息可视化 + `opus-video-skills` 级“代码即画面 + 代码即配乐”艺术表现力**。

---

## 1. v3 痛点诊断与 v4 破局思路

虽然 v3 已打通全链路，但实测成片仍有四大结构性短板：

| 痛点维度 | v3 现状瓶颈 | v4 破局方案 |
| --- | --- | --- |
| **动画引擎与场景表现** | `packages/scene-runtime/motion.js` 仅 11 行基础缓动；15 个内置场景挤在 364 行的 `scenes.js` 中，大多是“开场 1 秒 `opacity + translateY` 淡入、后半段僵死”；场景收不到词级时间轴和语义锚点，音画脱节。 | 升级自研确定性 **Motion Kit**（Choreographer、文字动能、SVG 路径、Three.js 生成层与后处理、轻量 MIT 手绘水彩/沸腾墨线引擎、离线 Lucide 图标与多字重字体）；引入 **Scene Contract v2**（`[cue:id]` 踩点 + 词级/节拍注入 + 焦点锚点连续转场）；贯彻 **“每镜必有运转机制”**。 |
| **音乐与声音设计** | `assets-library.mjs` 内置 BGM 只是 16 秒循环的正弦波和弦；转场全靠粗糙白噪声 `soft-whoosh`，重复出现极其吵耳，毫无章节情绪弧线与节奏推进。 | 构建纯 Node 零依赖 **Score Engine 共享时间轴程序化编曲合成器**（多轨乐器 + 混响 + Kick 侧链 + 人声闪避 + `-14 LUFS`）；淘汰噪声 whoosh，改用调内音阶转场音效与“约半数切镜留白”克制法则；同时兼容本地 MP3/WAV BGM（带离线 BPM 节拍检测）与频谱/RMS 审乐工具。 |
| **风格系统割裂** | `tokens.css` 仅 15 行换色变量（4 个主题），15 个场景共用同一套双光斑网格背景；实操录屏（`capture-step`）的背景/高亮/窗口壳与 `code-scene` 主题完全割裂。 | 升级为 **9 套全维度一体化 Style Skills**（色板与底色轮转、专属程序化材质/Shader、字重排版、HUD 进度条、动效性格、默认转场族、音乐调式/BPM 预设、字幕配色与反 AI 味规范）+ `~/.clickvideo/styles/` 本地热扩展 + 项目级 `brandOverride` + 实操录屏全链路风格联动。 |
| **Agent 制片流程与质检** | 仓库只有 1 份 29 行的 `scene-authoring/SKILL.md`；Agent 容易先瞎猜时长画完再配音、捏造数据、不检查字幕遮挡；`render_scene_keyframes` 只抽 3 张静帧看不出动态流畅度与转场质量。 | 建设 **四件套模块化 Agent Skills**（`clickvideo-workflow` / `clickvideo-style` / `clickvideo-motion` / `clickvideo-sound`）+ 一键同步安装脚本 + MCP 规范直读；落地 **先声后画 SOP + 事实溯源 + 双检查点 + 自动化视觉/动态遥测 + 6–9 格接触表 + 转场 6 帧横条 + 音频频谱/RMS 审片返修闭环**。 |

---

## 2. v4 架构总图与核心红线

```mermaid
flowchart TB
    subgraph AGENT["外部 AI Agent 层（Claude Code / Codex / Antigravity / Cursor）"]
        S1["clickvideo-workflow<br/>先声后画 / 事实溯源 / 返修闭环"]
        S2["clickvideo-style<br/>9套风格 / 底色轮转 / 反AI味"]
        S3["clickvideo-motion<br/>Motion Kit / 机制画法 / 焦点转场"]
        S4["clickvideo-sound<br/>编曲弧线 / 调内音效 / 审乐"]
    end

    subgraph PROTOCOL["协议与资产层"]
        MCP["MCP Server v2.4（50+ 工具）<br/>风格/乐理/原语查询 + 视觉/转场/音频审计"]
        LIB["三层本地资产库（Builtin + ~/.clickvideo/）<br/>styles/ · skills/ · bgm/"]
    end

    subgraph ENGINE["ClickVideo Core & Engine 统一引擎"]
        SCHEMA["Schema v4 增量扩展<br/>[cue:id] · brandOverride · scoreConfig · J/L-cut"]
        SCORE["Score Engine（纯 Node 确定性编曲合成器）<br/>多轨乐器 · 调内 SFX · BPM 节拍网 · 频谱审计"]
        RUNTIME["Scene Runtime v2（Motion Kit）<br/>Choreographer · Three.js 生成层 · Painted-Ink · Lucide · Fonts"]
        STAGE["Stage Composer & 双管线渲染器<br/>焦点连续转场 · 实操风格联动 · 遥测审计/接触表"]
    end

    subgraph UI["桌面端与扩展"]
        STUDIO["ClickVideo Studio（React/TS）<br/>动态 Style Skills · brandOverride · Score/BGM · 20 场景变体"]
    end

    AGENT --> MCP
    STUDIO --> ENGINE
    MCP --> ENGINE
    LIB --> ENGINE
    SCHEMA --> SCORE
    SCHEMA --> STAGE
    RUNTIME --> STAGE
    SCORE --> STAGE
```

### 不可妥协的架构红线

1. **100% MIT 开源 & 离线零外网**：
   - `packages/scene-runtime` 引入的所有字体（SIL OFL）、图标（Lucide ISC）、渲染库（Three.js / Shiki / d3-shape MIT）及自研 Motion Kit / Painted-Ink / Score Engine 均严守 MIT/OSI 兼容协议（**绝不打包含商业限制协议的第三方动画库**）。
   - 渲染与合成全过程 **0 外网请求**，延续既有 CSP 阻断与外网零放行门禁。
2. **严格逐帧确定性与向后兼容**：
   - Scene Contract v2 **100% 向后兼容 v1**（既有用户自定义 HTML 场景与旧工程 `.clickdemo.json` 零报错打开渲染）。
   - 所有画面与音频合成皆为纯函数（任意顺序并行渲染、倒拖复现与重复 Seek 产出逐像素/逐采样一致结果）。
   - 现有 4 个主题 ID（`obsidian-glass` / `apple-ceramic` / `editorial-paper` / `cyber-terminal`）与 15 个内置场景 ID 永久保留，只做向后兼容的质量重做与可选字段扩展。
3. **零依赖边界与安全边界不变**：
   - `packages/core/` 与 `apps/extension/` 保持 **零第三方运行依赖**；
   - PII 像素级破坏性脱敏、Windows DPAPI 密钥隔离、本地路径穿越防御、沙箱静态校验（禁止定时器/外网脚本/死循环）全部延续并覆盖新的 `styles/` 与 `score` 配置。
4. **SwiftShader 与 GPU 双环境性能友好**：
   - `packages/engine/browser.mjs` 默认使用确定性 SwiftShader 软件 GL（`CLICKVIDEO_RENDER_GPU=1` 时启用硬件 GL）。因此 Motion Kit 的程序化背景、Three.js 生成层与 Painted-Ink 笔触必须内置轻量分辨率/采样预算与离屏缓存策略，保证 1080p60 渲染速度不出现数量级回退。
5. **Studio 专注边界不变**：
   - Studio 继续聚焦「录制 + 多轨 NLE 精剪 + 风格/场景/配乐装配 + 封面与 ADR 配音棚」，**不内嵌 LLM 聊天框**；自然语言全自动编排继续归属外部 Agent + 四件套 Skills + MCP。

---

## 3. 文档地图

| 文档 | 覆盖范围 |
| --- | --- |
| [ROADMAP.md](./ROADMAP.md) | 本文档：v4 痛点诊断、总架构红线、M1–M5 里程碑排期与验收门禁 |
| [MOTION_KIT_AND_CONTRACT_V2.md](./MOTION_KIT_AND_CONTRACT_V2.md) | **M1 技术方案**：Motion Kit 动效与积木 API、Three.js 生成层与后处理、自研 Painted-Ink 笔触引擎、离线字体/Lucide 套件、Scene Contract v2（`[cue:id]` + 焦点锚点）、10+ 转场与 J/L-cut、自动化审计/接触表/转场条 |
| [SCORE_ENGINE_AND_SOUND.md](./SCORE_ENGINE_AND_SOUND.md) | **M2 技术方案**：纯 Node 零依赖共享时间轴 Score Engine 多轨编曲合成器、调内转场与微交互 SFX 体系、本地 BGM 离线 BPM 节拍检测、频谱图与分章 RMS 审乐闭环 |
| [STYLE_SKILLS_SYSTEM.md](./STYLE_SKILLS_SYSTEM.md) | **M3 技术方案**：一体化 Style Skill 目录规范、9 套内置标杆风格完整视觉/材质/动效/音乐矩阵、`~/.clickvideo/styles/` 热发现、`brandOverride` 与 `capture-step`/`video-clip` 全链路风格联动 |
| [SCENES_AND_AGENT_SKILLS.md](./SCENES_AND_AGENT_SKILLS.md) | **M4 & M5 技术方案**：现有 15 套场景拆分重做 + 5 套新通用叙事场景（20 套全规格）、四件套 Agent Skills（`workflow / style / motion / sound`）结构与一键同步安装脚本、MCP 新增工具契约、Studio UI 同步方案 |

---

## 4. 分阶段里程碑排期与 DoD 验收标准（M1 → M5）

每个里程碑独立闭环交付、跑通全量回归门禁并合并至 `main`，严禁跳过真图/真音/真片验收。

### M1：Motion Kit 底座 + Scene Contract v2 + 焦点连续转场 + 视觉审计工具

- **核心交付**：
  1. `packages/scene-runtime/` 升级：新增 `kit/`（Choreographer、缓动与弹簧曲线、文字动能、SVG/形状原语、HUD/TraceBar、Three.js 生成层与后处理、自研 Canvas `painted-ink` 水彩与沸腾墨线引擎）；`build.mjs` 离线打包 `lucide` 图标与多字重 Display/衬线中英文字体。
  2. `packages/core/captions.js` & `packages/engine/ai-router/tts.mjs` 支持 `[cue:id]` 解析、TTS/字幕前自动剥离与精确毫秒换算；`stage.js` 升级为 Contract v2（向后兼容 v1），注入 `context.narration`、`context.style`、`frameState.cues / words / beatPhase / phase` 并收集场景上报的 `focusAnchor`（RECT / 圆心）。
  3. 扩充转场引擎至 **11 种**（含焦点 `zoom-through` / `iris`、`slats`、`grid`、`whip-pan`、`wipe`、`push`、`ink-wipe`、`glitch-cut`、`crossfade`、`glow-dissolve`），重叠期内双镜动态离场/入场；`motion-engine.js` 与 `audio-mixer.mjs` 支持可选 `audioLeadMs / audioTailMs`（J-cut / L-cut）。
  4. `stage-composer.mjs` 新增 **自动化场景审计与视觉接触表/转场条工具**：DOM/视觉/动态遥测（溢出裁切、底部字幕安全区碰撞、对比度、无空首帧、手机可读字号、中段像素僵死检测）+ 6–9 格时间序列接触表 + 跨镜 6 帧转场横条（Transition Strip）。
- **验收标准（DoD）**：
  - Contract v1 既有全部场景与测试 100% 绿灯无破坏；
  - 含 `[cue:id]` 与 `**强调词**` 的脚本合成后字幕零残留标签，`cue` 毫秒精度误差 `< 30ms`；
  - 11 种转场（含焦点 `zoom-through` / `iris`）与 J-cut/L-cut 通过确定性倒拖测试，输出转场 6 帧横条无黑帧、无跳变；
  - 场景审计工具对故意构造的“溢出/字幕遮挡/中段静态僵死”用例 100% 检出并输出定位报告与接触表。

### M2：Score Engine 程序化编曲合成器 + 调内 SFX + 审乐闭环

- **核心交付**：
  1. 新增 `packages/engine/render/score-engine.mjs`：纯 Node 零依赖多轨合成器（15 种合成乐器 + Freeverb 混响 + Kick 侧链 + `tanh` 胶合 + 严格边界防 NaN/SVF 失稳），读取项目时间轴（章节能量弧线、`bpm`、调式、`[cue]` 与转场事件）按风格自动生成整片配乐 WAV。
  2. 升级 `packages/engine/render/audio-mixer.mjs`：集成调内转场音效（`swell / bloom / glide / harp / hatRoll`）、元素微交互音（`odo / blip / tick`）、“约半数切镜留白”与 `impact` 频次上限治理，彻底淘汰默认白噪声 whoosh；保留手动切换或本地采样覆盖。
  3. 新增 `packages/engine/render/beat-grid.mjs`：为 `~/.clickvideo/bgm/` 用户导入的 MP3/WAV 提供离线纯 JS 能量包络与 BPM 节拍网格分析，注入渲染阶段供动画踩点。
  4. 新增 `packages/engine/render/audio-audit.mjs`：生成分章节 RMS 能量对比表、削波/响度（`-14 LUFS`）校验、噪声转场频次统计与 `ffmpeg showspectrumpic` 频谱图。
- **验收标准（DoD）**：
  - Score Engine 连续合成 60 秒多章节配乐耗时 `< 3 秒`，零 NaN、零削波、响度稳定 `-14 ± 1 LUFS`；
  - 严肃/深度讲解章节实测比高能主力章节低 `3–6 dB RMS`，与人声混音后人声清晰可辨；
  - 本地导入 MP3/WAV BGM 能自动测出有效 BPM 与节拍网格，音频审计工具产出可读频谱图与 JSON 诊断报告。

### M3：9 套一体化 Style Skills 引擎 + 本地扩展 + 实操录屏全链路联动

- **核心交付**：
  1. `packages/visual-skills/styles/` 落地 9 套完整一体化 Style Skill 包（`obsidian-glass`、`apple-ceramic`、`editorial-paper`、`cyber-terminal`、`blueprint-chalk`、`kinetic-punch`、`warm-studio`、`broadcast-data`、`painted-ink`），每套含 `style.json`、`tokens.css`、`backdrop.js`、`STYLE.md`（美学规则与反 AI 味禁令）。
  2. `packages/engine/assets-library.mjs` 扩展第三类热发现资产：`~/.clickvideo/styles/<id>/`，支持校验、隔离、`user:` 防劫持与 Bridge 实时热推送 `assets.updated`。
  3. Schema v4 扩展 `canvas.brandOverride`（`primary / accent / surface / logoSrc`）与每镜 `groundVariant`（底色轮转：`primary / alt / accent / contrast`）。
  4. `packages/core/director.js`、`mp4-muxer.js`、`skia-renderer.mjs` 实现 **`capture-step` / `video-clip` 全链路风格联动**：背景画布、窗口壳、点击高亮、标注气泡与默认字幕配色自动继承当前 Style Skill 与 `brandOverride`（允许显式覆盖）。
- **验收标准（DoD）**：
  - 9 套风格在横屏 `16:9` 与竖屏 `9:16` 下全部渲染出显著差异化的材质/字体/底色轮转/动效性格/配乐风格；
  - 实操录屏与 `code-scene` 混剪时，背景与高亮视觉无缝统一；
  - 将自定义 Style Skill 目录拖入 `~/.clickvideo/styles/` 无需重启即可被 Studio 与 MCP 发现并渲染。

### M4：20 套视觉场景模块重做与扩充（每镜必有运转机制）

- **核心交付**：
  1. 拆分单体 `packages/visual-skills/scenes.js` 为 20 个独立高内聚场景模块（原有 15 套全面重做 + 新增 5 套：`chapter-divider`、`chart-story`、`timeline-roadmap`、`kinetic-headline-reel`、`ui-callout-tour`）。
  2. 每个场景全部升级：消费 Motion Kit 与 Style Skill 专属材质/底色轮转、支持 `[cue:id]` 语义踩点（无 cue 时智能按分句/均分兜底）、上报 `focusAnchor` 支持焦点连续转场、包含 **动态运转机制（Mechanism）** 与 `variant` 多构图变体、零空首帧且避让底部字幕安全区。
- **验收标准（DoD）**：
  - 20 套场景 × 典型风格 × 横竖屏全部通过 3 帧倒拖确定性测试 + 自动化场景审计（0 溢出、0 字幕遮挡、中段活跃度全部达标）；
  - 每套场景均提供 `variant` 与 `[cue]` 单元测试，且保持对旧版 `props` 参数 100% 向后兼容。

### M5：四件套 Agent Skills + 一键安装 + MCP 新工具 + Studio UI 同步 + 真片验收

- **核心交付**：
  1. 建设四件套模块化 Agent Skills（`packages/visual-skills/skills/clickvideo-{workflow,style,motion,sound}/`，各自配备渐进式 `references/` 手册）+ 旧 `scene-authoring` 平滑重定向说明；新增 `scripts/install-skills.mjs` 一键同步安装到 `~/.claude/skills`、`~/.codex/skills`、`~/.gemini/config/skills`、`~/.agents/skills`。
  2. `mcp/v2-tools.mjs` 新增 7 个生产级工具：`list_style_skills`、`get_style_guide`、`apply_style_preset`、`configure_score`、`audit_scene_motion`、`render_transition_strip`、`audit_project_audio`（同步补齐原语速查与严格 Schema 校验）。
  3. Studio UI（`PropsPanel.tsx` / `SceneEditor.tsx` / 资源侧边栏）全面对接动态 Style Skills、`brandOverride`、Score Engine/BGM 切换、11 种转场与 20 套场景的 `variant` 编辑。
  4. **多风格真片实测验收**：完整用四件套 Agent Skills + MCP 流程产出至少 3 条不同风格（如 `obsidian-glass` 产品发布混剪、`kinetic-punch` 高能技术快剪、`blueprint-chalk` / `painted-ink` 原理科普）的 1080p60 MP4 + 接触表 + 转场条 + 频谱图，供人工肉眼与听觉验收。
- **验收标准（DoD）**：
  - 所有既有与新增回归测试全绿（`check.mjs` / `test.mjs` / Studio TS build / Rust tests / E2E）；
  - 一键安装脚本在 Windows 上幂等安装且不破坏用户其他已有 Skill；
  - 3 条实测成片在动画丝滑度、音画踩点精度、配乐情绪与转场质感上全部达到预设标杆。

---

## 5. 跨里程碑统一回归门禁

每个里程碑合并到 `main` 前必须全部执行并通过：

| 检查项 | 命令 |
| --- | --- |
| 静态检查、MV3 清单、零依赖边界与密钥扫描 | `node scripts/check.mjs` |
| 全量 Node 单元/集成/北极星端到端测试（含 v4 审计与 Score 单测） | `node scripts/test.mjs` |
| 离线运行时资源包构建验证（Motion Kit / 图标 / 字体 / Three / Shiki） | `npm --prefix packages/engine run build:runtime` |
| Studio React/TS 严格类型检查与生产构建 | `npm --prefix packages/studio-app run build` |
| Windows Rust 桌面端单元测试 | `node scripts/desktop.mjs test --locked` |
| 真实 Chromium 视觉/转场/音频自检与 E2E | `node .e2e/studio-e2e.mjs` & `node .e2e/v4-motion-smoke.mjs` |
