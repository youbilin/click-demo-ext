# ClickVideo Studio 2.0 — AI 引擎、MCP 协议、Visual Skills 与封面自动化规范

> **文档目标**：定义三层混合 AI 能力路由（TTS / 生图 / ASR 与 Agent 委托）、全局配置预设中心、MCP Server v2 完整工具契约、10+ 内置电影级 Visual Skills 清单、开放式 `scene-authoring` Skill 规范，以及三明治封面工坊引擎。

---

## 1. 三层混合 AI 能力路由架构（`packages/engine/ai-router`）

核心设计原则：**自带模型（BYOK） + 免配置本地兜底 + Agent 调用时优先发挥 Agent 原生能力**。

### 1.1 TTS 语音合成路由

```mermaid
flowchart LR
    REQ["TTS 请求 (text, voiceProfile, speed)"] --> CACHE{"本地 SHA-256 缓存命中?"}
    CACHE -->|"是"| HIT["直接返回 .mp3 + .words.json (<10ms)"]
    CACHE -->|"否"| ROUTE{"按配置路由 Provider"}
    ROUTE -->|"1. openai-compatible"| CLOUD["OpenAI 兼容云端 API<br/>POST {baseUrl}/audio/speech<br/>例: 阿里云百炼 compatible-mode/v1"]
    ROUTE -->|"2. edge-tts-builtin"| EDGE_JS["内置零依赖 Edge-TTS WebSocket 客户端<br/>原生直出 MP3 + 词级 WordBoundary"]
    ROUTE -->|"3. edge-tts-python"| EDGE_PY["本机 Python edge-tts CLI<br/>--write-media + --write-subtitles"]
    ROUTE -->|"4. custom-script"| SCRIPT["用户自定义本地脚本<br/>stdin JSON -> stdout 音频路径"]
    CLOUD --> ALIGN["词级时间戳获取器<br/>(优先 API 原生时间戳 -> 轻量 ASR 强制对齐 -> 标点韵律估算兜底)"]
    EDGE_JS --> SAVE["落盘缓存 audio/voice/tts_<hash>.mp3 + .words.json"]
    EDGE_PY --> SAVE
    SCRIPT --> ALIGN
    ALIGN --> SAVE
```

**关键实现细节**：
1. **OpenAI 兼容协议适配（实测阿里云百炼及通用中转）**：
   - `baseUrl` 示例：`https://ws-iha8ntj4ijjetz92.cn-beijing.maas.aliyuncs.com/compatible-mode/v1`（自动去除尾部多余 `/` 后拼接 `/audio/speech`）。
   - 请求体遵循标准 `{ model, input, voice, response_format: "mp3", speed, instructions? }`，支持配置额外自定义 Header/Body 字段（兼容百炼等平台的 `model` / `voice` 命名差异）。
   - 自动解析返回音频真实时长（通过轻量音频帧头解析或 FFprobe），严禁靠字数盲猜时长导致声音被截断。
2. **免 Python 的内置 Edge-TTS 客户端（强烈推荐设为开箱默认免费引擎）**：
   - 直接在 `packages/engine` 内实现标准 Edge-TTS WebSocket 协议，用户装完桌面 App **零 Python 环境配置即可直接生成高质量中英文配音，并且免费白嫖精确到毫秒的 `WordBoundary` 词级时间戳**！
   - 同时保留 `edge-tts-python` 模式，满足习惯用本机 Python 虚拟环境或自定义代理的高级用户。
3. **增量缓存策略**：
   - 缓存键 `cacheKey = sha256(provider + model + voice + speed + pitch + normalizedText)`。
   - 用户改某一句文案只重新请求那一句，整条 20 句视频二次微调耗时 `< 1 秒`。

### 1.2 生图（Image Generation）路由与 **Agent 原生委托机制**

生图支持 4 种渠道，由配置项 `imageGen.agentCallPolicy` 决定 Agent 调用时的行为：

| 场景 | 策略配置 | 实际执行路径 |
| --- | --- | --- |
| **Codex / Claude / Antigravity 通过 MCP 调用** | `delegate-to-agent` **（默认推荐）** | MCP **不直接调外部生图 Key**，而是返回结构化委托契约（见下文），由 Codex 使用其自带/原生生图工具出图并保存至指定路径，再调 `attach_visual_asset` 交给引擎合成 |
| **Codex 等 Agent 通过 MCP 调用** | `use-configured-provider` | MCP 直接调用软件设置中填好的云端 URL+Key 或本地脚本出图 |
| **用户在桌面 App 内点击「生成封面背景」** | 自动走本地配置 | 优先走 `openai-compatible`（`POST {baseUrl}/images/generations`）→ 其次 `local-python-script` → 若均未配置则自动降级为内置程序化高级感 Mesh Shader / 几何渐变背景（绝不报错卡死） |

**Agent 原生生图委托协议（MCP 返回体示例）**：
```json
{
  "status": "delegated_to_agent",
  "delegateAction": "generate_image",
  "reason": "User preset prefers Agent native image generation when invoked via MCP.",
  "spec": {
    "prompt": "Minimalist obsidian dark architectural glass backdrop, subtle cyan and indigo rim light, micro film grain, clean center negative space, zero text, zero letters, zero UI elements",
    "negativePrompt": "text, watermark, letters, words, cartoon, cluttered, lowres",
    "aspectRatio": "16:9",
    "recommendedSize": "1536x864",
    "targetPath": "C:\\Users\\asus\\Documents\\ClickVideo\\proj_xxx\\covers\\bg_01.png"
  },
  "nextToolCall": {
    "tool": "compose_cover",
    "args": { "projectPath": "...", "backgroundImagePath": "<targetPath>" }
  }
}
```
> 这种协作式委托设计，让 Codex / Claude / Gemini 等具备强大原生生图能力的 Agent 无需二次配置 API Key，就能把生成的氛围底图无缝交给 ClickVideo 做真实 UI + 人像 + 杂志排版合成！

### 1.3 真人语音自动字幕（四级轻量化架构，免重部署、近零成本）

彻底替代笨重且付费的传统 Whisper 部署方案，针对真人麦克风录制的 `audio/mic_<takeId>.wav` 在**录制结束后离线极速处理**（录制中 0 识别负载，保 60fps 流畅），按四级阶梯自动择优：

1. **Tier 1：提词器已知文稿 0 模型对齐（有稿首选，0 成本 / 0 下载 / 零错字）**
   - 当用户对照提词器文稿朗读且无大段改词时，直接基于纯代码 **VAD（人声活动检测）** 切分换气/静音段，结合录制期间的翻页与点击时间戳锚点，把已知文稿映射至音频段并按字音权重生成词级时间轴——产品专有名词（如 `ClickVideo`、`Tauri`、`MCP`）**100% 零错别字**。
2. **Tier 2：免 Python 端侧 `sherpa-onnx` + `SenseVoice-Small (int8)`（无稿即兴 & 口误纠偏默认主力，永久免费离线）**
   - 通过原生 ONNX Runtime（免 Python、免 CUDA）加载阿里开源 `SenseVoice-Small int8` 量化模型（仅 **~200MB**，首次点生成字幕时 App 后台一键静默下载一次即可）；纯 CPU 速度达实时 **10–20×**（1 分钟录音约 **3 秒出完带标点+词级时间戳的字幕**），中英混读精度显著优于同体量 Whisper。
   - **「文稿词表校正 + 口误重念一键删除」融合算法**：当开启提词器文稿且已启用 SenseVoice 时，将识别出的词级时间戳与提词器原文做 LCS/编辑距离对齐——
     - 自动把识别文本中的专有名词回贴为文稿正确拼写（100% 零错字）；
     - 自动识别出“嘴瓢卡壳后重念了一遍同一句”的废话片段，在时间轴标红提示**一键剪除口误重念**！
3. **Tier 3：云端极低价复用 & OS 系统原生零体积引擎（可选增强）**
   - 云端：支持直接复用用户的 **阿里云百炼 Paraformer / SenseVoice**（几分钱/小时）或任意 OpenAI 兼容 `/audio/transcriptions` 接口；
   - **macOS 原生（Phase 4）**：直连苹果系统自带离线 **`SFSpeechRecognizer`**（`requiresOnDeviceRecognition = true`，**0MB 额外下载、完全免费、原生词级时间戳**）。
4. **Tier 4：外部字幕直导兜底 + 智能去气口**
   - 支持直接拖入 `.srt` / `.vtt` 字幕文件（如外部工具导出）自动转换词级高亮轨；
   - 通用 RMS 能量分析（低于 `-42dB` 且持续 `> 450ms`）提供一键压缩静音气口至 `180ms` 的紧凑剪辑开关。

---

## 2. 全局设置与默认创作预设中心（`app-config.json`）

桌面 App 设置页与 MCP 共享同一份全局预设（API Key 仅以 `secretRef` 引用存在 Windows Credential Manager / macOS Keychain 中，绝不落盘明文）：

```json
{
  "configVersion": 2,
  "workspaceDir": "C:\\Users\\asus\\Documents\\ClickVideo",
  "providers": {
    "tts": {
      "activeProvider": "openai-compatible",
      "openaiCompatible": {
        "baseUrl": "https://ws-iha8ntj4ijjetz92.cn-beijing.maas.aliyuncs.com/compatible-mode/v1",
        "secretRef": "clickvideo:tts:openai_key",
        "model": "cosyvoice-v2",
        "voice": "longxiaochun",
        "speed": 1.12
      },
      "edgeTts": {
        "mode": "builtin",
        "pythonBin": "python",
        "voice": "zh-CN-YunxiNeural",
        "rate": "+10%"
      }
    },
    "imageGen": {
      "agentCallPolicy": "delegate-to-agent",
      "activeProvider": "openai-compatible",
      "openaiCompatible": {
        "baseUrl": "https://api.example.com/v1",
        "secretRef": "clickvideo:img:openai_key",
        "model": "gpt-image-1"
      },
      "pythonScript": {
        "enabled": false,
        "command": "python scripts/local_img_gen.py"
      }
    },
    "asr": {
      "activeProvider": "sensevoice-onnx",
      "scriptAwareCorrection": true,
      "autoDetectRetakes": true,
      "sensevoiceOnnx": {
        "autoDownload": true,
        "modelId": "sense-voice-zh-en-ja-ko-yue-int8",
        "modelDir": "models/sensevoice-int8"
      },
      "openaiCompatible": {
        "baseUrl": "https://ws-iha8ntj4ijjetz92.cn-beijing.maas.aliyuncs.com/compatible-mode/v1",
        "secretRef": "clickvideo:asr:cloud_key",
        "model": "paraformer-v2"
      },
      "preferSystemNativeOnMac": true
    }
  },
  "stylePresets": {
    "ttsStylePrompt": "语速干练略快（1.12x），语气专业自信、像苹果发布会或 Fireship 科技解说，拒绝废话与口水词。",
    "imageStylePrompt": "暗黑极简玻璃建筑质感，克制的蓝紫冷光边缘高光，细腻胶片颗粒，画面干净留白，绝对禁止出现任何文字、字母或界面乱码。",
    "imageNegativePrompt": "text, words, letters, typography, watermark, messy UI, cartoon",
    "defaultTheme": "obsidian-glass",
    "defaultAspectRatio": "16:9",
    "defaultCameraMode": "calm",
    "defaultCaptionTemplate": "kinetic-pop",
    "brandKit": {
      "authorName": "",
      "logoPath": "",
      "portraitLibrary": [
        { "id": "p_smile", "label": "微笑推荐", "path": "assets/portraits/smile.png", "mattedPath": "assets/portraits/smile_cutout.png" },
        { "id": "p_wow", "label": "惊叹热点", "path": "assets/portraits/wow.png", "mattedPath": "assets/portraits/wow_cutout.png" }
      ]
    }
  }
}
```

---

## 3. ClickVideo MCP Server v2 完整工具集

完整保留现有 `mcp/server.mjs` 的 **18 个 v1.1 工具**（100% 向后兼容），并新增 **24 个 v2.0 工具**，形成 **42 工具全能视频导演协议**：

### 3.1 项目、预设与诊断类
| 工具名 | 状态 | 核心能力 |
| --- | --- | --- |
| `list_projects` / `inspect_project` / `get_step_screenshot` / `diagnose_demo` | v1.1 保留增强 | 支持返回 Schema v4 多轨摘要、脚本状态、Code Scene 列表与音频覆盖情况 |
| `get_user_presets` | **v2 新增** | 读取用户默认 TTS 风格、生图风格、Brand Kit、画幅、防头晕策略与个人素材库列表（脱敏，绝不返回 API Key） |
| `create_project` | **v2 新增** | 从零创建空 v4 视频工程（专用于 GitHub 周榜/新闻等无需录屏的全自动场景） |
| `create_checkpoint` / `restore_checkpoint` | **v2 新增** | 在批量大改前打快照，支持一键回滚 |

### 3.2 脚本、配音（TTS）与字幕类
| 工具名 | 状态 | 核心能力 |
| --- | --- | --- |
| `set_script_blocks` | **v2 新增** | 批量写入/更新每个场景或步骤对应的解说文稿与 `[pause]` 节奏标签 |
| `synthesize_voiceover` | **v2 新增** | 调用路由后的 TTS 引擎批量/增量合成音频，自动拿时长与词级时间戳，并可选**自动反向对齐时间轴节奏与字幕轨** |
| `transcribe_audio_track` | **v2 新增** | 对真人麦克风轨执行四级轻量化字幕生成（有稿 VAD 对齐 / 端侧 SenseVoice ONNX / 文稿校正与口误重念标记 / 阿里云等云端 ASR / 导入 SRT），产出词级字幕轨并可选一键去气口与删口误 |
| `set_bgm_and_sfx` | **v2 新增** | 配置 BGM 曲目、自动闪避深度（如 `-14dB`）以及点击/打字/转场 SFX 风格 |
| `set_caption_style` | v1.1 升级 | 新增 `kinetic-pop`、`apple-glass`、`dual-lang` 模板与 `autoAvoidTarget` 避让开关 |

### 3.3 防头晕运镜、输入与实操精细编排类
| 工具名 | 状态 | 核心能力 |
| --- | --- | --- |
| `plan_camera_clusters` | **v2 新增** | 一键运行防头晕空间聚类器，或手动合并/调整 Z1 镜头轨的缩放区块（`calm` / `dynamic-pan` / `classic`） |
| `update_input_step` | **v2 新增** | 修改输入步骤的 `typedText`（后期改错字）、打字速度、键音、或切换 `style-typewriter` / `micro-clip` 模式 |
| `set_webcam_layout` | **v2 新增** | 控制真人摄像头轨的造型（圆/方/透明抠像）、四角位置、自动避让以及某段放大半屏/全屏口播 |
| `update_step` / `reorder_steps` / `add_redaction` / `set_cursor_style` / `set_highlight_style` / `set_callout_style` / `set_backdrop` / `set_motion_preset` / `set_aspect_ratio` / `set_title_cards` / `apply_director_patch` | v1.1 保留增强 | 兼容操作所有实操步骤与全局视觉配置 |

### 3.4 Code Scene 与 Visual Skills 编排类（高级感视频核心）
| 工具名 | 状态 | 核心能力 |
| --- | --- | --- |
| `list_visual_skills` | **v2 新增** | 列出所有内置电影级 Scene Skills 及其 Props Schema 与适用场景 |
| `add_preset_scene` | **v2 新增** | 使用内置 Visual Skill（如 `github-repo-showcase`、`ranking-board`、`code-magic-move`）插入或替换时间轴中的场景 |
| `add_code_scene` | **v2 新增** | 将 Agent 现场编写的自定义 HTML/CSS/Canvas 2D/Three.js 场景源码与局部资产注入时间轴（自动执行确定性协议校验） |
| `render_scene_keyframes` | **v2 新增** | **多模态视觉自检核心**：对指定场景或整片按进度 `[0.15, 0.5, 0.85]` 渲染关键帧并返回给 Agent 看图，自行检查溢出、遮挡与美感 |

### 3.5 三明治封面工坊与专业渲染导出类
| 工具名 | 状态 | 核心能力 |
| --- | --- | --- |
| `select_best_cover_frames` | **v2 新增** | 自动分析视频全部帧与摄像头轨，返回画质与构图得分最高的 Top 3 产品截图与人像候选帧（附多模态缩略图） |
| `plan_cover_assets` | **v2 新增** | 规划封面背景生成：若配置为 `delegate-to-agent` 则返回生图委托指令让 Agent 出图；否则直接调用本地/云端生图接口 |
| `compose_cover` | **v2 新增** | 将真实产品截图 + 真人照片（支持自动抠图）+ AI 纯净背景 + 杂志排版文案合成指定画幅（`16:9`/`3:4`/`9:16`）的 3–4 版候选封面，并附带 `200px` 信息流小图预览供 Agent 与用户验收 |
| `render_video` | **v2 新增** | 启动确定性 60fps MP4 专业渲染（含 Code Scene + 实操 + 打字 + 摄像头 + 字幕 + TTS/BGM/SFX 混音），返回成片路径与耗时报告 |
| `export_html` / `export_remotion_assets` | v1.1 保留 | 保留单文件交互 HTML 导览与 Remotion 资源解包能力 |

### 3.6 AI 自动 Web 录制与提词器 / ADR 补录控制类（全自动与人机接力核心）
| 工具名 | 状态 | 核心能力 |
| --- | --- | --- |
| `open_auth_browser` | **v2 新增** | 弹出一次可视浏览器窗口让用户完成需登录站点的扫码/登录，并将登录态加密保存为本地 `auth-state` 供后续自动录制复用 |
| `auto_record_web_flow` | **v2 新增** | 按结构化操作剧本（`navigate / click / type / wait / scroll / capture_result`）驱动 Playwright 2x 洁净浏览器或 CDP 接管当前 Chrome 标签页，一键产出完整的 Schema v4 `capture-step`（含样式打字与强制像素级 PII 脱敏） |
| `record_browser_step` | **v2 新增** | 面向探索式 Agent 的单步实时录制工具：执行一次点击/输入/滚动并返回当前截图与 DOM 可交互元素摘要，便于 Codex 边看边探索完成演示录制 |
| `set_teleprompter_script` | **v2 新增** | 写入带分镜绑定、情绪表演提示（`cueNote`）、字号与滚动语速的提词器脚本，与时间轴场景 1:1 对齐 |
| `launch_teleprompter_dubbing` | **v2 新增** | 通过本机 Bridge 直接唤起桌面 App 进入「隐身提词器模式」或「ADR 配音出镜棚（支持 `scene-by-scene` 逐镜补录 / `continuous` 一口气跟播）」，让用户只管看镜头念稿 |
| `get_dubbing_status` | **v2 新增** | 查询各分镜真人摄像头/人声补录进度；用户录完后 Codex 可自动衔接执行零错字字幕对齐、口误标删、封面合成与最终出片 |

---

## 4. Visual Skills 高级感视频体系（`packages/visual-skills`）

### 4.1 四套锁定级美学主题（Design Tokens）
每个场景通过 `theme` 一键切换，保证整支视频（无论拼了多少实操与代码场景）视觉完全统一：
1. **`obsidian-glass`（默认科技感）**：深炭黑基底 + 微流动极光网格 Shader + 1px 半透内高光玻璃卡片 + 青蓝点缀 + 3% 胶片细噪点（适合 AI / GitHub / DevTools）。
2. **`apple-ceramic`（苹果发布会洁净感）**：温润浅灰白 `#F5F5F7` + 纯白卡片大圆角柔和扩散阴影 + 超大字重 Display 排版 + 克制蓝高亮（适合 SaaS / 消费级产品发布）。
3. **`editorial-paper`（杂志社论质感）**：米白纸纹肌理 + 粗衬线标题 + 荧光马克笔划重点动效 + 数据标注线（适合科技新闻 / 深度复盘 / 评测）。
4. **`cyber-terminal`（硬核极客风）**：纯黑矩阵点阵 + 霓虹翠绿/琥珀等宽字 + 终端光晕扫描线（适合 CLI / 架构 / 性能优化）。

### 4.2 首批 10 大内置精品 Scene Skills 清单

| Skill ID | 适用场景 | 视觉与动效亮点 |
| --- | --- | --- |
| `hero-title` | 电影级片头 | 流动 Mesh Shader 背景 + 徽章微弹 + 逐词弹簧升起大字 + 底部轻光带 |
| `ranking-board` | GitHub 周榜 / Top N 榜单 | 紧凑高密度榜单卡片阶梯入场 + **Matched Geometry** 选中项丝滑放大聚光 |
| `github-repo-showcase` | 单个开源项目深度展示 | 玻璃 3D 微倾斜卡片 + Canvas 动态绘制真实 Star 增长曲线 + 语言占比动画条 + 核心亮点标签 |
| `code-magic-move` | 代码讲解 / API 对比 | Shiki 语法高亮 + 聚光灯逐行聚焦 + 代码前后版本字符级丝滑位移变形 |
| `terminal-replay` | CLI 安装与运行演示 | 逼真 macOS 窗口 + 拟人化命令打字 + 彩色 ANSI 输出流式滚动与微键音 |
| `metric-counter` | 性能基准 / 增长数据 | 大号 Tabular-nums 弹性数字滚轮 + Canvas 贝塞尔趋势折线 / 对比柱状图 |
| `device-3d-stage` | 产品高光展示过场 | Three.js 低仰角 3D 透明玻璃设备框架承接真实产品截图/视频 + 电影级缓慢镜头推轨 |
| `split-compare` | Before/After 或竞品对比 | 滑块拉幕对比或左右景深对照，精准突出核心差异点 |
| `news-editorial` | 科技资讯 / 公告解读 | 社论头条卡片 + 原文金句荧光笔匀速划过 + 关键数据提取胶囊 |
| `outro-cta` | 结尾引导 | 产品 Logo 呼吸光效 + GitHub Star / 网址 / 二维码卡片 + 温和收尾渐暗 |

### 4.3 开放式 `scene-authoring` Skill（让 Codex 现场写定制 Canvas/Three.js）

在仓库内置 `packages/visual-skills/skills/scene-authoring/SKILL.md`，供 Codex / Claude Code / Antigravity 按需加载。规范明确约定：
- 必须暴露 `window.__CLICKVIDEO_SCENE__ = { init, seek, destroy }`；
- 禁止使用 `requestAnimationFrame` 累加状态（所有位置/角度/透明度必须写成关于 `timeMs` 或 `progress` 的纯函数）；
- 强制留白 ≥ 35%、标题对比度 ≥ 7:1、使用运行时提供的 `--cv-font-display` / `--cv-font-mono` / `spring()` 工具；
- 注入后必须调用 `render_scene_keyframes` 在 `0.15 / 0.5 / 0.85` 三个进度自检画面，确认无裁切重叠再渲染导出。

---

## 5. 三明治自动化封面工坊规格（`packages/engine/cover-engine`）

### 5.1 自动选帧评分算法（`select_best_cover_frames`）

对所有 `capture-step` 帧与 `webcam` 采样帧自动计算综合分 $S \in [0, 100]$：
- **UI 产品帧评分**：
  - 清晰度（Laplacian 方差）`30%`
  - 隐私脱敏洁净度（打码面积占比越低分越高，超过 25% 显著降权）`30%`
  - 信息饱满度与视觉对比度（非全白/非空载屏）`20%`
  - 步态加权（`result` 完整结果帧 / 首屏概览帧优先于局部碎弹窗）`20%`
- **真人摄像头帧评分**（若有摄像头轨）：
  - 人脸清晰度 + 正面朝向 + 睁眼 + 嘴部微张/微笑表现力 + 居中占比，自动筛出 Top 3 候选。

### 5.2 本地轻量人像抠图

- Windows / Node 引擎内置轻量 ONNX 人像分割模型（如 `RMBG-1.4-quant` / `MODNet` 量化版，按需首次下载并缓存在本地资产目录，约 20–40MB，完全离线运行）；
- 未来 macOS 端直接调用系统零体积 `VNGeneratePersonSegmentationRequest`；
- 个人形象库上传照片时**一次性预先抠好透明 PNG 缓存**，后续每次生成封面毫秒级直接复用。

### 5.3 四套高点击率封面模板与多画幅适配

| 模板 ID | 构图结构 | 最佳适用 |
| --- | --- | --- |
| `tech-creator-split` | 左侧大字主标 + 情绪角标 + 右下真实人像抠像 + 背景 3D 斜倾真实产品 UI + AI 暗黑氛围光底 | B站 / YouTube 产品评测与教程 |
| `keynote-hero-float` | AI 纯净极光/光影底 + 顶部锐利双行超大字 + 居中带精致阴影的真实产品高清界面 | 独立开发者发布 / Product Hunt / X |
| `github-radar-card` | 暗黑网格底 + 醒目周榜期号徽章 + 真实 Top 项目卡片堆叠 + 飙升 Star 红/青色数字角标 | GitHub 周榜 / 开源推荐 |
| `editorial-magazine` | 适合竖版 `3:4`：顶部粗体杂志大标题 + 中央高对比产品/人物拼贴框 + 底部亮点标签条 | 小红书 / 抖音知识分享 |

- **一键多画幅**：同一套封面数据自动重排输出 `16:9`（1920×1080）、`3:4`（1242×1656）、`9:16`（1080×1920）。
- **200px 信息流小图检验**：封面工坊预览区和 MCP 自检返回图中，同时附带缩小至 `200px` 宽度的模拟信息流卡片效果，一眼检验标题字号与视觉焦点是否够“炸”。
