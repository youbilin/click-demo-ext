# ClickVideo v3 M2 & M3 技术方案：本地资产库、动效转场、字幕进阶与百炼全栈

> **目标**：
> - **M2** 解决“画面动效偏少、切镜生硬、题材偏单一、BGM/Skills 难以扩展”的创作体验问题；
> - **M3** 实现 **阿里云百炼一 Key 打通全链路**（TTS 含情感标签清洗 + 通义万相/Qwen-Image 封面生图 + 云端 ASR），同时保留微软 Edge-TTS、OpenAI 兼容接口与全离线方案。

---

## 第一部分（M2）：双层本地资产库（Skills & BGM）

### 1.1 目录结构与发现机制

用户资产根目录默认位于 `~/.clickvideo/`（与 `app-config.json` 同级，受 `configDir` 参数控制，便于测试与多环境隔离）：

```text
~/.clickvideo/
├── app-config.json
├── secrets/                  # OS DPAPI 加密凭据
├── models/                   # MODNet / SenseVoice 离线模型
├── bgm/                      # [新增] 用户本地 BGM 音频库
│   ├── manifest.json         # 可选元数据缓存（时长、标签、BPM、来源说明）
│   └── *.mp3 / *.wav / *.ogg / *.m4a
└── skills/                   # [新增] 用户本地自定义 Visual Skills
    └── <skill-id>/
        ├── manifest.json     # 与内置 Skill 完全一致的 propsSchema / themes / durationMs
        ├── index.html        # 遵循 window.__CLICKVIDEO_SCENE__ 契约
        └── assets/           # 可选本地静态素材（字体/图片/SVG）
```

### 1.2 双层合并与安全规则（`packages/engine/assets-library.mjs`）

- **优先级与命名空间**：
  - 内置 Skills 位于 `packages/visual-skills/scenes/`，标记 `source: "builtin"`；
  - 用户 Skills 位于 `~/.clickvideo/skills/<id>/`，标记 `source: "user"`；若与内置 ID 重名，用户版本需显式以 `user:<id>` 或独立 ID 命名，防止意外劫持内置预设；
  - BGM 同样区分 `source: "builtin"`（随仓库附带的 3–5 首轻量化 CC0/程序化高质感背景音轨）与 `source: "user"`（`~/.clickvideo/bgm/` 下的音频文件）。
- **入库与读取安全校验**：
  - 所有用户 Skill 在加载前必须通过 `validateSceneSource()`（禁止外网脚本/样式、禁止定时器、禁止死循环、体积 `< 2MB`）与 `manifest.json` Schema 校验；
  - 所有用户 BGM 在扫描时通过 `ffprobe` 提取真实时长并校验音频流存在，单文件上限 `64MB`，拒绝路径穿越；
  - 通过 `fs.watch`（带防抖）监听 `~/.clickvideo/skills` 与 `~/.clickvideo/bgm`，目录变更实时经由 Bridge WebSocket 推送 `assets.updated` 事件，**Studio 面板与 MCP 无需重启即刻可见**。
- **可选资源包按需下载接口（预留）**：
  - 复用 `packages/engine/models.mjs` 的 SHA-256 校验与断点兜底下载逻辑，支持通过一份静态免版权资源清单按需下载扩展 BGM/Skill 包到本地目录，全程用户主动触发、绝不静默联网。

### 1.3 Studio 与 MCP 联动接口

- **Studio UI**：
  - 左侧资源栏新增「音乐 BGM」Tab 与「Visual Skills」分类筛选（`全部 / 内置 / 本地扩展`）；
  - 支持直接从资源管理器拖入 `.mp3/.wav` 到 BGM 列表（自动拷贝进 `~/.clickvideo/bgm/` 并试听），以及拖入 Skill 文件夹/ZIP 解压校验导入；
- **MCP 工具**：
  - `list_visual_skills`：自动返回内置 + 用户扩展全量清单（附 `source`、`category`、`tags`）；
  - 新增 `list_bgm_tracks`：返回所有可用内置与本地 BGM（含 `id`、`name`、`path`、`durationMs`、`mood`、`bpm`），供外部 Agent 在调用 `set_bgm_and_sfx` 时按情绪精准挑选。

---

## 第二部分（M2）：转场引擎、动效升级与 5 套新通用 Skills

### 2.1 场景转场引擎与全局切场音效

- **Schema v4 向后兼容扩展**（`packages/core/model.js`）：
  每个 `tracks.visual[]` 场景新增可选字段 `transition`（缺省等价于 `cut`）：
  ```json
  "transition": {
    "type": "crossfade",
    "durationMs": 320,
    "easing": "smooth",
    "sfx": "soft-whoosh"
  }
  ```
  支持 5 种转场类型：`cut`（硬切）、`crossfade`（平滑叠化）、`zoom-push`（微缩推进）、`slide-wipe`（方向滑动擦除）、`glow-dissolve`（光晕柔切）。
- **视觉实现**：
  - 在 `packages/scene-runtime/stage.js` 保留上一场景的离场帧/容器并在转场重叠区间 `[scene.startMs, scene.startMs + durationMs]` 内按确定性 `t` 同步合成入场与离场画面；
  - 在 M1 的双管线中，边界转场由 Skia 合成器或 FFmpeg `xfade` 保持一致曲线。
- **全局切场音效**（`packages/engine/render/audio-mixer.mjs`）：
  - 解除 `sfxEvents()` 仅限 `capture-step` 的限制：当任意两镜之间存在非 `cut` 转场（或显式启用切场音效）时，在切点自动插入 `soft-whoosh` / `subtle-pop` 确定性合成音效，并支持用户使用本地音效采样替换。

### 2.2 现有 10 套 Visual Skills 全面动效升级

解决“开场 1 秒动完、后半段画面偏静态”的问题：

- **统一消费 `frameState.audioEnergy`（0..1）与 `frameState.progress`（0..1）**：
  - `hero-title` / `outro-cta`：背景极光光斑半径与明度随 `audioEnergy` 柔和呼吸，标题微幅视差缓推；
  - `ranking-board`：按 `progress` 阶段依次点亮/微放大当前讲到的条目，不再全场锁死在单一 `activeIndex`；
  - `device-3d-stage`：全程缓慢优雅的 3D 轨道推拉与反光移动，告别静止截屏感；
  - `code-magic-move`：除了代码变形外，增加聚焦行逐段高亮扫描与微缩放镜头；
  - `terminal-replay`：根据场景总时长自适应分配命令输入节奏，避免前 3 秒打完后半段干等；
  - `metric-counter` / `github-repo-showcase` / `news-editorial` / `split-compare`：补充中段曲线光点追踪、引用高亮扫过与对比滑块往返/停顿节奏。

### 2.3 新增 5 套通用高动效 Visual Skills（不局限于 GitHub）

全部内置于 `packages/visual-skills/scenes/`，覆盖产品发布、功能讲解、教程科普、商业叙事等高频场景，统一支持 4 套主题（`obsidian-glass` / `apple-ceramic` / `editorial-paper` / `cyber-terminal`）与横竖屏自适应：

| Skill ID | 适用题材 | 核心动效 |
| --- | --- | --- |
| `bento-feature-grid` | 产品特性总览、多卖点拆解 | 3–6 格 Apple 风格 Bento 卡片依次弹簧入场 + 中段轮流聚光高亮 + 图标/数字微动 |
| `flow-architecture` | 工作流、系统架构、教学步骤 | 节点逐级点亮 + SVG 发光脉冲沿连线流动 + 当前阶段状态徽章切换 |
| `problem-solution-split` | 痛点对比、方案升级、前后差异 | 左痛点右方案动态分屏 + 划掉旧痛点/勾选新方案动效 + 对比结论弹跳 |
| `kinetic-quote-card` | 金句强调、章节转折、知识结论 | 关键词分层放大、下划线扫光、大字动能排布 + 声浪微动背景 |
| `product-spotlight-card` | 任意软件/网页/图表局部聚焦 | 带窗口壳与环境光晕的局部放大镜/扫描线演示卡片（沉淀本次宣传片中验证有效的扫描线与焦点框动效） |

---

## 第三部分（M2）：字幕进阶升级

基于已落地的丝滑渐进扫色基础，v3 M2 完成四项进阶能力（同步落地于 `packages/core/captions.js`、`packages/scene-runtime/stage.js` 与 M1 的 `overlay-skia.mjs`）：

1. **关键词自动强调**：
   - 脚本支持 Markdown 风格 `**关键词**`（合成 TTS 前自动剥离星号，词级字幕自动标记 `emphasis: true`）；
   - 强调词采用高对比强调色 + 轻度字重/字号突出，与普通朗读词的柔和扫色拉开层次。
2. **三套精打磨字幕模板实时切换**：
   - `apple-glass`（毛玻璃胶囊 + 渐进扫色 + 220ms 柔和余韵）；
   - `kinetic-pop`（无底框高辨识描边 + 当前词轻弹微抬 + 关键词撞色）；
   - `dual-lang`（主字幕 + 下方精致小字译文/补充说明，支持中英双语同步显示）。
3. **智能双行平衡换行**：长句超过单行安全宽度时按语义标点与词边界做视觉居中双行折行，避免单字孤行。
4. **Studio 实时预览**：右侧字幕样式面板修改模板、强调色、字号、位置时，Stage 零延迟刷新所见即所得。

---

## 第四部分（M3）：阿里云百炼全栈 AI 适配

### 4.1 一 Key 共享凭据模型

在 `packages/engine/config/index.mjs` 扩展共享百炼配置（兼容现有 `providers.tts.dashscopeTts` 字段，不破坏已保存配置）：

```json
"providers": {
  "dashscope": {
    "baseUrl": "https://ws-xxx.cn-beijing.maas.aliyuncs.com/compatible-mode/v1",
    "secretRef": "clickvideo:dashscope:primary"
  },
  "tts": { "activeProvider": "dashscope-tts", "dashscopeTts": { "model": "qwen-audio-3.1-tts-flash", "voice": "longanhuan_v3.1", "useSharedDashScope": true } },
  "imageGen": { "activeProvider": "dashscope-image", "dashscopeImage": { "model": "wanx2.1-t2i-turbo", "useSharedDashScope": true } },
  "asr": { "activeProvider": "dashscope-asr", "dashscopeAsr": { "model": "paraformer-realtime-v2", "useSharedDashScope": true } }
}
```

- 在 Studio `Settings.tsx` 顶部提供「阿里云百炼统一凭据」卡片：用户只需填写一次 Workspace URL 与 API Key（经 Windows DPAPI 加密入库），配音、封面背景生图、云端字幕即可一键复用；
- 任意子服务仍可单独切换为 Edge-TTS、OpenAI 兼容接口、本地 SenseVoice ONNX、Agent 生图委托或本地脚本。

### 4.2 TTS 情感与富语言标签清洗（不污染字幕）

百炼 `qwen-audio-3.1-tts-flash` 等模型支持在文本中嵌入情感控制标签（如 `[excited]`、`[serious]`、`[whispers]`、`[very slowly]`）与富语言拟声标签（如 `[laughing]`、`[sighing]`、`[gasp]`），以及引擎自有的 `[pause:0.5s]`：

- **送给 TTS 引擎**：保留 `[excited]` / `[laughing]` 等百炼原生标签，让语音具备真实情绪变化（非百炼引擎在合成前自动剥离这些方括号标签，避免被读出字母）；
- **生成字幕与词时间戳**：在 `normalizeDashScopeWords()` 与 `alignKnownScript()` 中自动过滤所有控制/富语言标签 token，确保画面字幕只展示干净可读的口播正文，同时保留真实时间跨度不漂移。

### 4.3 通义万相 / Qwen-Image 封面背景生图（`packages/engine/ai-router/image.mjs`）

- 支持识别百炼域名并路由至 DashScope 图像生成接口（`/api/v1/services/aigc/text2image/image-synthesis` 异步提交 + `X-DashScope-Async: enable` 轮询 `/api/v1/tasks/{task_id}`，以及兼容同步响应格式）；
- 轮询带指数退避、`AbortSignal` 取消、总超时上限（180s）与结果 URL 安全校验（仅允许 HTTPS 且受 `32MB` / `24MP` 像素上限保护）；
- 依旧自动附加封面背景提示词约束（纯背景、无文字/无杂乱 UI、预留三明治封面排版安全区）。

### 4.4 百炼云端 ASR（`packages/engine/ai-router/asr.mjs`）

- 新增 `provider: 'dashscope-asr'`：基于与 `dashscope-tts.mjs` 同源的 DashScope 双向 WebSocket（`/api-ws/v1/inference`）接入 `paraformer-realtime-v2` / `fun-asr-realtime`，将本地解码后的 `16kHz mono PCM` 分帧流式上送；
- 直接解析服务端返回的词级 `begin_time / end_time`，无缝衔接既有的 `correctScriptWords()`（按已知文稿纠正专有名词拼写）、`detectRetakes()`（口误重念识别）与 `silenceCuts()`（自动去气口）；
- 离线场景自动保留 `script-vad` 与本机 `SenseVoice ONNX` 作为零网络兜底。
