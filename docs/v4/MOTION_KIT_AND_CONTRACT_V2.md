# ClickVideo v4 M1 技术方案：Motion Kit、Scene Contract v2、焦点转场与视觉审计

> **目标**：把 `packages/scene-runtime/` 从“11 行基础插值 + 15 行换色变量”升级为 **100% MIT 开源、离线确定性的专业级动画运行底座**，打通 `[cue:id]` 语义踩点、焦点连续性转场、J-cut/L-cut 声画衔接，以及面向 AI Agent 的自动化视觉/动态遥测审计与接触表/转场条生成能力。

---

## 1. `packages/scene-runtime/` 升级架构与离线视觉套件

### 1.1 目录结构

```text
packages/scene-runtime/
├── build.mjs                 # esbuild 离线打包脚本（含字体、图标、Three、Shiki、d3-shape）
├── clock.js                  # 确定性虚拟时钟（保持既有硬约束，增加 deterministic hash 工具）
├── bootstrap.js              # Contract v1/v2 双向兼容桥接（接收 narration/style/cues、回传 focusAnchor）
├── stage.js                  # 舞台合成器（支持双镜动态离场、焦点连续转场、后处理、遥测探针）
├── stage.css                 # 舞台层级与转场遮罩样式
├── fonts.css                 # 离线字体清单（多字重 Display / Condensed / Serif / Mono / CJK）
├── tokens.css                # 兜底默认 Token（运行时由加载的 Style Skill 覆写）
├── motion.js                 # 向后兼容出口（重导出 kit/choreo.js 全部原有 API）
├── kit/                      # [v4 新增] 确定性 Motion Kit 核心积木库
│   ├── index.js              # 统一聚合出口（供内置场景与 Agent code-scene 一行 import）
│   ├── choreo.js             # 多幕编排器、物理弹簧/阻尼、cue/word 窗口触发器、安全数学保护
│   ├── type.js               # 动能排版引擎（逐字坠落、遮罩揭露、里程表翻页、Shader 文字窗、滚动标语带）
│   ├── shapes.js             # SVG 路径描边/变形、Lucide 离线图标、引线、HUD 四角与 Trace 进度条
│   ├── gl-layers.js          # Three.js 生成层（粒子地形/液态着色器/金属环结/点云凝聚+3D投影/圆角设备）
│   ├── post-fx.js            # 确定性后处理（胶片颗粒、暗角、硬切瞬间 RGB 分色与切片故障）
│   └── painted-ink.js        # 轻量 MIT 自研 Canvas 手绘水彩与沸腾墨线引擎（boilSeed + 笔触）
└── vendor/
    ├── three.js
    ├── shiki.js
    ├── d3-shape.js
    └── lucide-icons.js       # [v4 新增] 离线精选高频 Lucide SVG 图标集（ISC 协议，打包为纯 JS 字典）
```

### 1.2 离线字体与图标套件（100% MIT / SIL OFL / ISC）

在 `packages/engine/package.json` 增配离线字体与图标依赖，经 `packages/scene-runtime/build.mjs` 打包进 `packages/scene-runtime/dist/`，并通过 `packages/engine/render/asset-host.mjs` 的 `importmap` 自动暴露给所有场景：

| 资产类型 | 离线包（许可证） | 角色与字重 |
| --- | --- | --- |
| **现代无衬线主力** | `@fontsource/inter` (OFL) + `@fontsource/noto-sans-sc` (OFL) | 补齐 `400 / 500 / 600 / 700 / 800 / 900` 字重（解决中文 Display 标题偏细、缺乏重量感的问题） |
| **高能压缩大字 / 重击标题** | `@fontsource/anton` (OFL) + `@fontsource/archivo-black` (OFL) | 专为 `kinetic-punch`、数字大标与章节 Slam 重击词服务 |
| **杂志社论 / 原理衬线** | `@fontsource/instrument-serif` (OFL) + `@fontsource/noto-serif-sc` (OFL) | 专为 `editorial-paper`、`warm-studio`、`painted-ink` 金句与社论大标服务 |
| **代码与 HUD 等宽字** | `@fontsource/jetbrains-mono` (OFL) + `@fontsource/ibm-plex-mono` (OFL) | 代码变形、终端回放、HUD 微标与等宽数字 `tabular-nums` |
| **矢量图标库** | `lucide-static` (ISC) | 构建期抽取 180+ 高频科技/商业/流程/UI 图标至 `dist/lucide-icons.js`（约 `< 90KB` 压缩后，离线 0 网络），支持 `iconSvg(name, { size, strokeWidth, color })` |

`asset-host.mjs` 的 `importmap` 增量扩展（完全兼容既有 `three` / `d3-shape` / `shiki`）：
```json
{
  "imports": {
    "three": "<runtime>dist/three.js",
    "d3-shape": "<runtime>dist/d3-shape.js",
    "shiki": "<runtime>dist/shiki.js",
    "cv/kit": "<runtime>kit/index.js",
    "cv/icons": "<runtime>dist/lucide-icons.js",
    "cv/motion": "<runtime>motion.js"
  }
}
```

---

## 2. Motion Kit 确定性积木 API 设计（`packages/scene-runtime/kit/`）

所有 API 严格遵循 **纯函数确定性原则**：给定相同 `timeMs` / `frameState` 永远输出完全一致结果，绝不依赖 `setInterval`、`Math.random()` 或跨帧累加状态。

### 2.1 多幕编排与安全曲线（`kit/choreo.js`）

- **基础与进阶缓动**：保留 `clamp01`、`lerp`、`easeOutExpo`、`smoothstep`、`spring`、`stagger`，新增：
  - `easeInOutQuart(p)`、`easeOutQuint(p)`、`easeOutBack(p, overshoot = 1.4)`、`easeInOutCirc(p)`
  - `springPreset(timeMs, presetName, delayMs)`：内置 5 种物理性格弹簧（`apple-smooth`、`snappy-pop`、`editorial-calm`、`punch-slam`、`hand-bounce`），可自动读取当前 Style Skill 的默认 `motionPersonality`
  - `hash(seed)` / `seededRandom(seed, index)`：确定性伪随机（用于粒子/笔触/微抖动，任意乱序渲染帧结果一致）
  - `safeRadius(value)`：防止 `easeOutBack` 或欠阻尼弹簧瞬间下冲 `< 0` 导致 Canvas `arc()` 抛错
- **语义编排器 `createChoreographer(context)`**：
  ```js
  const ch = createChoreographer(context);
  // 1. 绑定到脚本 [cue:id]，若脚本未写 cue 则平滑退化为指定比例位置 fallbackRatio
  const cardIn = ch.atCue('show-arch', { fallbackRatio: 0.28, durationMs: 520, preset: 'apple-smooth' });
  // 2. 绑定到某段起止时间窗口 [startMs, endMs]，返回 { localMs, progress, active, done }
  const highlight = ch.window(1200, 2600, timeMs);
  // 3. 自动分配多条目焦点索引：优先匹配 cue 前缀 (item-0, item-1...)，其次按分句停顿，最后均匀分配
  const focus = ch.activeIndex({ count: 5, cuePrefix: 'item-', enterRatio: 0.14, exitRatio: 0.92 }, timeMs);
  // 4. 统一离场因子（在最后 exitWindowMs 内平滑收敛或让路给转场）
  const exit = ch.exitFactor(timeMs, { leadMs: 360 });
  ```
- **呼吸与永动辅助（消除静态僵死感）**：
  - `microFloat(timeMs, { ampPx = 4, periodMs = 3600, phase = 0 })`
  - `beatPulse(frameState, { decay = 6 })`：将 BGM `beatPhase`（0..1）与 `audioEnergy` 转化为克制的物理微脉动，绝不产生廉价频闪。

### 2.2 动能排版引擎（`kit/type.js`）

吸收 `opus-video-skills` 的 `kinetic-reel` 排版规则与 Apple Keynote 揭露语法：
- `maskRevealLines(el, progress, { direction: 'up' | 'left', staggerMs: 70 })`：带 `overflow: hidden` 剪裁壳的行/词弹性上浮揭露（远高级于裸 `opacity` 淡入）。
- `dropWord(ctx, text, x, y, opts)` / `lettersTransform(el, timeMs, fn)`：逐字（中英文智能按字/词边界切分）弹簧坠落，支持对关键词或标点单独着强调色。
- `odometerValue(el, from, to, progress, { format, prefix, suffix })`：机械翻页式数字滚轮（每位独立竖向滚动，替代单调纯数字替换）。
- `texWindow(ctx, drawMaskFn, sourceCanvas)`：将大字标题作为遮罩窗口透出底层 Three.js 液态/极光 Shader。
- `scrollingTape(ctx, timeMs, { y, angleDeg, bg, fg, words, speed, separator: '✦' })`：用于章节复盘与高能过渡的斜向动态标语带。
- `highlightSweep(el, progress, { mode: 'marker' | 'underline' | 'pill' })`：社论荧光马克笔扫过 / 霓虹下划线拉出 / 胶囊高亮。
- `redactedBlock(ctx, x, y, w, h, seed, color)`：示意性文档/代码块占位条（落实“绝不捏造虚假数据”铁律）。

### 2.3 SVG、图标与 HUD 系统（`kit/shapes.js`）

- `svgStrokeDraw(pathEl, progress)`：基于 `getTotalLength()` 的确定性 SVG 描边绘制，附带沿路径移动的发光端点坐标查询 `svgPointAt(pathEl, progress)`。
- `iconSvg(name, opts)`：离线 Lucide SVG 图标渲染器，支持与 `svgStrokeDraw` 组合实现“图标手绘描边入场”。
- `drawThread(ctx, p0, p1, progress, { color, width, dash, arrow })`：带可控绘制进度与末端箭头的贝塞尔引线（用于数据标注与架构连线）。
- `mountHud(container, context, state, opts)`：统一的四角微排 HUD 与底部/顶部 **分段章节进度条（Trace Bar）**，按当前 Style Skill 自动适配四角角标、章节编号、`SCHEMATIC` 示意标签与整体色彩；严格避让底部字幕安全区（`y > 82%` 留给字幕或仅在无字幕区极细贴边 `y = 97%`）。

### 2.4 Three.js 生成层与后处理通道（`kit/gl-layers.js` & `kit/post-fx.js`）

为兼顾 SwiftShader 软渲速度与 GPU 极致画质，内置 **`resolveRenderQuality(context)`**（在高分辨率软件渲染时自动把离屏 WebGL 生成层控制在 `0.6x–0.75x` 渲染并双线性平滑放大，单帧开销压至 `< 18ms`，同时 2D 排版与线条保持 `1.0x` 锐利像素）：

| 生成层组件 | 视觉效果 | 典型用途 |
| --- | --- | --- |
| `createTerrainLayer(opts)` | 缓慢推轨的加色粒子地形/等高线波浪 | `obsidian-glass` / `kinetic-punch` 片头、章节开场 |
| `createLiquidLayer(opts)` | 域扭曲（Domain-Warped）多色液态大理石/极光 Shader | 高潮金句背景、配合 `texWindow` 镂空文字窗 |
| `createChromeKnotLayer(opts)` | 带细腻轮廓线与椭圆投影的金属/玻璃几何环结 | 概念抽象、技术能力展示与 `apple-ceramic` 高级感视觉焦点 |
| `createParticleCloudLayer(opts)` | 3000–8000 确定性粒子从球壳/星云凝聚为目标轮廓或集群，**暴露 `.project(i, t)` 返回真实 2D 屏幕坐标** | 向量检索、聚类、知识图谱、AI 推理可视化（2D 引线直接精准连到 3D 粒子上！） |
| `createDevice3DRig(opts)` | **Studio 级 3D 设备舞台**：圆角拉伸铝/钛金属机身（`ExtrudeGeometry`）+ 程序化 PMREM 柔光棚环境贴图 + 屏幕微反光扫光 + 柔和地面投影 + 可控轨道推拉镜头 | `device-3d-stage`、产品高光展示与实操过场 |

**后处理通道（`kit/post-fx.js`）**：
- `applyPostFx(ctx, timeMs, opts)`：按需叠加密度克制的确定性胶片细颗粒（`grain: 0.02..0.05`）、微暗角（`vignette`），以及仅在硬切入场前 `120ms` 触发的微 `RGB split` / `slice glitch`（**在转场重叠期内自动关闭**，防止画面脏乱）。

### 2.5 自研 MIT 手绘水彩与沸腾墨线引擎（`kit/painted-ink.js`）

汲取 `opus-video-skills` 中 `painted-animation` 的核心艺术规律，但采用纯 Canvas 2D + 确定性噪声算法自研（零 `p5.js` 全局变量污染、极轻量、SwiftShader 流畅）：
- **沸腾墨线（Boiling Ink Line）**：通过 `boilStep = Math.floor(timeMs / 125)`（约 8 fps 经典手绘赛璐璐沸腾频率）+ **`boilSeed(elementKey)`** 隔离每个元素的抖动种子（确保前景运动绝不会连带背景乱抖！），绘制带微笔压变化与轻度过冲接头的有机墨线（`inkLine`、`inkRect`、`inkCircle`、`inkArrow`、`inkPath`）。
- **多层水彩晕染填充（Watercolor Wash）**：使用 3–5 层确定性有机多边形叠加 + 低不透明度边缘沉积（模拟水彩颜料干后的水痕深边）+ 纸纹叠加（`paperGrain`）。
- **加色发光（`additiveGlow`）**：显式切换 `globalCompositeOperation = 'lighter'` 绘制光效，避免颜料混合导致黄叠蓝变脏绿。
- **手绘情绪/强调符号库**：手绘圆圈圈重点、波浪强调线、箭头标注、惊叹号/灵感灯泡/火花等科普演出微组件。

---

## 3. Scene Contract v2：语义踩点与焦点锚点协议

### 3.1 向后兼容原则

- `manifest.json` 新增 `"contractVersion": 2`（缺省按 `1` 处理）。
- 所有既有 v1 场景（仅实现 `init(props, ctx)` / `seek(timeMs, state)` / `destroy()`）无需任何改动即可正常运行，v2 仅以**增量只读字段**扩充 `context` 与 `frameState`。

### 3.2 脚本 `[cue:id]` 语义锚点协议

在 `packages/core/captions.js` 与 `packages/engine/ai-router/tts.mjs` 中扩展文稿标记解析，支持三种标签和平共存：
- `**强调词**`（v3 已有）：高亮字幕与触发视觉重音。
- `[pause:0.4s]`（v3 已有）：插入静音停顿。
- **`[cue:id]`（v4 新增）**：如 `"传统方案需要三次拷贝，[cue:zero-copy] 而新管线通过 **共享内存** 直接零拷贝直通编码器。"`

**精确时间换算流程**：
1. 在 `parseNarrationMarkup(text)` 中同时记录每个 `[cue:id]` 位于剥离控制标签后正文中的**词索引（`wordIndex`）与字符偏移（`charOffset`）**。
2. 送入 TTS 前剥离 `[cue:id]`（绝不会被读出来），保留百炼情感标签如 `[excited]`。
3. TTS 返回词级 `words[]`（或 `alignKnownScript` 产出对齐词表）后，按 `wordIndex` 将每个 `[cue:id]` 精确映射为该词的 `startMs`（若在句尾则映射为前词 `endMs`），并落盘到 `project.tracks.audio.voiceovers[].cues` 与 `project.script.blocks[].resolvedCues`：
   ```json
   { "id": "zero-copy", "atMs": 2340, "wordIndex": 8, "word": "而" }
   ```
4. 字幕生成阶段只输出干净正文，`[cue:id]` **100% 零残留**。
5. 当用户改用真人提词录音（ADR）并跑完 ASR 文稿对齐后，系统自动按相同 `wordIndex` 重新计算所有 `resolvedCues`，**整支视频的所有踩点动画自动跟随真人语速重排，无需手改一帧代码！**

### 3.3 `init(props, context)` 与 `seek(timeMs, frameState)` v2 载荷

```ts
interface SceneContextV2 {
  // v1 既有字段（保持兼容）
  width: number;
  height: number;
  fps: number;
  durationMs: number;
  theme: string;
  assetsBaseUrl: string;
  // v2 新增字段
  contractVersion: 2;
  sceneId: string;
  sceneIndex: number;
  totalScenes: number;
  groundVariant: 'primary' | 'alt' | 'accent' | 'contrast';
  style: ResolvedStyleTokens;        // 当前 Style Skill + brandOverride 合并后的完整令牌与动效性格
  chapter?: { id: string; title: string; index: number; total: number; progressStart: number; progressEnd: number };
  narration: {
    text: string;
    words: Array<{ word: string; startMs: number; endMs: number; emphasis?: boolean }>;
    cues: Array<{ id: string; atMs: number; wordIndex: number }>;
    cuesById: Record<string, number>; // 快速查表：context.narration.cuesById['step-2'] -> 2340
  };
  music: {
    bpm: number;
    beatDurationMs: number;
    offsetMs: number;
    key: string;
  };
  safeZones: {
    captionBottomFraction: number;    // 默认 0.18（有字幕时底部 18% 为字幕避让区）
    captionTopFraction: number;       // 顶部字幕模式时为 0.14
    hudMarginPx: number;
  };
  renderTier: 'preview' | 'draft' | 'master';
  gpuAccelerated: boolean;
}

interface FrameStateV2 {
  // v1 既有字段
  progress: number;                   // 0..1
  frameIndex: number;
  audioEnergy: number;                // 0..1 当前 RMS 能量
  activeWord: string | null;
  // v2 新增字段
  audioPeak: number;                  // 0..1 瞬态峰值（用于克制节拍脉冲）
  beatPhase: number;                  // 0..1 当前拍内相位
  beatIndex: number;                  // 当前第几拍
  activeWordIndex: number;
  activeWordEmphasis: boolean;
  activeCueId: string | null;         // 最近已触发的 cue ID
  phase: 'enter' | 'main' | 'exit';   // 当前所处阶段
  transitionRole: 'none' | 'entering' | 'exiting';
  transitionProgress: number;         // 0..1（仅在转场重叠期内有效）
}
```

### 3.4 视觉焦点锚点上报（支持形状连续性转场）

场景可在 `seek(timeMs, frameState)` 中（或实现可选方法 `getFocusAnchor(timeMs)`）上报当前视线焦点，供下一镜的 `zoom-through` 或 `iris` 转场直接锁定：

```js
// 坐标系为舞台归一化 0..1
window.__CLICKVIDEO_SCENE__ = {
  async init(props, context) { /* ... */ },
  seek(timeMs, frameState) { /* ... */ },
  getFocusAnchor(timeMs) {
    return { x: 0.52, y: 0.38, w: 0.32, h: 0.22, cx: 0.68, cy: 0.49, radius: 0.04, kind: 'card' };
  },
  destroy() { /* ... */ },
};
```
若场景未上报焦点锚点，`stage.js` 自动优雅回退至画面几何中心 `{ cx: 0.5, cy: 0.5, x: 0.35, y: 0.35, w: 0.3, h: 0.3 }`。

---

## 4. 11+ 电影级转场引擎与 J-cut / L-cut 声画错峰

### 4.1 扩展转场清单（向后兼容 v3 全部 5 种类型）

在 `packages/core/model.js` 扩展 `TRANSITION_TYPES`（保留 `cut`、`crossfade`、`zoom-push`、`slide-wipe`、`glow-dissolve` 兼容别名），并在 `packages/scene-runtime/stage.js` 统一实现：

| 转场 ID | 视觉机制 | 推荐时长 | 配套调内音效（Score Engine） | 最佳适用 |
| --- | --- | --- | --- | --- |
| `cut` | 精准踩拍硬切（可选配合 `kinetic-punch` 的 120ms 微冲击） | `0ms` | 留白 或 重大章节 `impact` | 约 40–50% 普通镜头、章节重击 |
| `zoom-through` | **焦点穿镜**：读取上一镜 `focusAnchor` 矩形，沿焦点加速放大穿透，下一镜从中心缩放落稳 | `480ms` | `glide`（三角波滑升） | 榜单选中项 → 详情页、卡片 → 局部拆解 |
| `iris` | **焦点虹膜绽放**：以 `focusAnchor` 圆心 `(cx, cy)` 为中心，圆形/微光环遮罩径向扩张揭露下一镜 | `460ms` | `bloom`（钟声和弦） | 节点点亮 → 下一架构步骤、按钮点击 → 结果 |
| `whip-pan` | **方向动态模糊鞭摇**：沿 `direction`（左/右/上/下）高速位移叠加方向模糊（SVG `feGaussianBlur stdDeviation="x,0"`） | `340ms` | `hatRoll` 或 留白 | Fireship 快节奏切题、同级画面切换 |
| `slats` | **百叶切片揭露**：将画面分为 `6–8` 条平行带，按错落节拍滑移/翻开 | `480ms` | `harp`（调内琶音扫弦） | 流程/管线切换、数据章节翻页 |
| `grid` | **像素网格翻转**：`6×4` 矩阵单元格按对角波依次翻转切入下一镜 | `500ms` | `blip` 簇 或 留白 | 测试/评估矩阵、多维特征汇总收尾 |
| `push` | **电影推镜**：两镜无缝贴合同步推入推离（带微缩放纵深） | `420ms` | 留白 | 同级图表/对照页面自然过渡 |
| `slide-wipe` | 方向扫描擦除（带主题强调色细光边） | `380ms` | `hatRoll` | 扫描矩阵、对比页切换 |
| `ink-wipe` | **水彩/笔刷擦除**：有机锯齿墨迹遮罩横扫揭露下一镜 | `520ms` | `swell` / `bloom` | `painted-ink`、`editorial-paper`、`blueprint-chalk` |
| `glitch-cut` | **切片与 RGB 分色闪切**：3–5 帧横向行错位 + 红青微偏移 | `240ms` | `glitch` | `cyber-terminal`、`kinetic-punch` 硬核转折 |
| `crossfade` / `glow-dissolve` | 柔和叠化 / 克制光晕柔切（含 v3 `zoom-push` 兼容） | `400ms` | `swell` 或 留白 | `apple-ceramic`、`warm-studio` 优雅收尾与慢节奏叙述 |

**动态离场机制升级**：
- 改造 `stage.js` lines 218–227：在转场重叠窗口 `[scene.startMs, scene.startMs + durationMs]` 内，除 `zoom-through` 锁定上一镜焦点画面外，上一镜不再死板冻结在 `endMs - 1`，而是继续接收 `seek(prevLocalTime, { transitionRole: 'exiting', transitionProgress })` 播放平滑离场动画，同时下一镜接收 `{ transitionRole: 'entering', transitionProgress }` 同步入场，彻底消除“先定格再划走”的生硬感。
- **双管线一致性**：`packages/engine/render/planner.mjs` 已经将含跨场景转场（涉及 DOM 场景）的帧自动路由至 DOM 管线；对于 Skia-to-Skia 的新高级转场（如 `zoom-through` / `iris` / `whip-pan` / `ink-wipe`），仅在转场窗口的那 ~20 帧无缝交由 DOM Worker 合成，其余 95% 实操帧继续走 Skia 极速直通，兼顾画质与速度。

### 4.2 J-cut / L-cut 声画错峰协议

在 `packages/core/model.js` 对 `tracks.visual[]` 场景及 `tracks.audio.voiceovers[]` 增量增加可选字段：
```json
{
  "audioLeadMs": 180,
  "audioTailMs": 120
}
```
- **J-cut（先声后画，`audioLeadMs > 0`，上限 `600ms`）**：下一镜旁白在切镜前 `150–300ms` 提前响起，让观众大脑先进入语义预期再切画面，彻底消除“念完一句停半秒再翻页”的机械 PPT 感。
- **L-cut（画先声后，`audioTailMs > 0`，上限 `600ms`）**：当前镜尾音自然延续到下一镜建立画面之后，常用于展示结果或片尾收束。
- **安全约束**：`buildTimeline` 与 `audio-mixer.mjs` 自动校验错峰偏移不得导致相邻两段旁白波形重叠（若存在碰撞自动钳制至最大安全错峰量），字幕起止时间与实际语音 100% 同步。

---

## 5. 自动化视觉/动态审计与接触表/转场条（QA Gate）

在 `packages/engine/render/stage-composer.mjs` 中新增以下确定性审计能力（供 MCP 工具与自动化测试直接调用）：

### 5.1 自动化场景遥测审计（`auditSceneMotion`）

在无头 Chromium 中对目标场景采样 **9 个关键时间点**（`t = 0ms` 首帧、`enter` 中点、所有已解析的 `[cue:id]` 前后 `+180ms`、`50%`、`72%`、`88%`、`98%` 尾帧），同时采集 DOM 布局遥测与帧间像素差分：

| 审计维度 | 检测算法 | 告警阈值与建议 |
| --- | --- | --- |
| **1. 零空首帧检查** | 检查 `t = 0ms`（或第 1 帧）有效非背景像素占比与可见核心元素数 | 非背景像素 `< 1.5%` 或无可见元素 → **ERROR（禁止黑屏/空首帧）** |
| **2. 溢出与裁切检查** | 遍历场景 iframe 内所有文本与卡片节点 `getBoundingClientRect()` vs 视口及 `overflow: hidden` 父容器 `scrollWidth / scrollHeight` | 超出视口 `> 2px` 或文本被意外截断 → **ERROR（列出具体元素文本与坐标）** |
| **3. 字幕安全区碰撞检查** | 当项目含字幕或旁白时，检查非背景核心文本/图表元素与底部字幕带（`y ∈ [0.81, 0.96]`，顶部字幕模式则 `y ∈ [0.04, 0.17]`）的相交面积 | 重要文本/数值与字幕区重叠 → **WARN/ERROR（提示上移布局或改用顶部字幕）** |
| **4. 手机可读字号与对比度检查** | 读取可见文字节点的 `computedStyle.fontSize` 与前背景色对比度（WCAG 2.1 相对亮度比） | 1080p 下标签 `< 18px` / 正文 `< 24px`（即 `< 1cqw / 1.3cqw`）或主标题对比度 `< 4.5:1` → **WARN** |
| **5. 中段动态活跃度检查（防 PPT 僵死）** | 计算相邻采样帧（尤其 `30% → 85%` 中后段）之间的归一化像素变化率（MAE）与 DOM Transform 变化 | 超过 `35%` 连续中段时长帧间像素变化 `< 0.15%` → **WARN（中段画面僵死，建议补充运转机制、节拍响应或 `[cue]` 焦点推进）** |
| **6. 确定性倒拖与外网校验** | 复用既有 `reverse-seek` 逐字节比对 + `blockedRequests.length === 0` | 不一致或存在外网请求 → **FAIL（阻断写入）** |

### 5.2 6–9 格时间序列接触表 & 6 帧转场横条

- **接触表拼图（Contact Sheet）**：利用 `@napi-rs/canvas` 将上述 6–9 个采样时刻的画面拼为一张带时间戳、进度百分比、`[cue:id]` 标签与红色告警框（若有溢出/碰撞）的 `3×3` 或 `3×2` 高清接触表（总宽 `1920px` JPEG/PNG），**单张图即可让多模态 AI Agent 完整审阅“开场→踩点→中段机制→离场”全过程**，比逐张返回 9 张大图节省 ~70% 多模态 Token。
- **转场 6 帧连续横条（`renderTransitionStrip`）**：针对任意相邻两镜切换点 `[startMs - 60ms, startMs + durationMs + 60ms]` 均匀采样 6 帧，拼接为 `6×1` 横向条带（附带每帧相对切点毫秒数与转场类型标签），专门供 Agent 检验焦点穿镜是否对齐、有无黑帧断层或文字重叠闪跳。
