# ClickVideo v4 M3 技术方案：一体化 Style Skills 体系、9 套标杆风格与实操联动

> **目标**：把 v3 仅 15 行的 `tokens.css` 换色系统升级为 **“运行时美学材质 + 动效/转场/配乐联动 + Agent 美术指导规范”三位一体** 的 Style Skills 架构；首批内置 **9 套高辨识度标杆风格**，开放 `~/.clickvideo/styles/` 本地热扩展，支持项目级 **`brandOverride`**，并彻底打通实操录屏（`capture-step` / `video-clip`）与代码场景的视觉统一。

---

## 1. 一体化 Style Skill 目录规范

内置风格位于 `packages/visual-skills/styles/<style-id>/`，用户自定义扩展位于 `~/.clickvideo/styles/<style-id>/`，两者遵循完全一致的封装结构：

```text
<style-id>/
├── style.json        # 机器可读全维度规格（色板轮转、字体、材质参数、动效性格、转场族、配乐预设、实操皮肤）
├── tokens.css        # 风格专属 CSS Design Tokens 与材质/边框/玻璃/纸纹微类
├── backdrop.js       # 确定性程序化背景与纹理绘制器：export function drawBackdrop(canvas, timeMs, ctx, state)
├── STYLE.md          # 给 AI Agent 阅读的美术指导手册（构图语法、镜头轮转策略、反 AI 味禁令）
└── assets/           # 可选本地静态纹理（如无缝噪点图、SVG 纹理，严格离线且总包 < 2MB）
```

### 1.1 `style.json` 核心契约

```json
{
  "id": "kinetic-punch",
  "name": "高能排版快剪 · Kinetic Punch",
  "tagline": "黑/米白/酸橙/钴蓝高对比底色轮转、压缩粗黑大字、HUD 进度条与强节拍卡点",
  "contractVersion": 2,
  "bestFor": ["产品宣传片", "Fireship 式科技快剪", "Showreel", "功能爆发盘点"],
  "grounds": {
    "primary":  { "bg": "#0E0F0E", "surface": "#171917", "ink": "#F1EEE6", "muted": "#8B908A", "accent": "#DDF53D", "line": "#2B2E2A", "danger": "#E8412F" },
    "contrast": { "bg": "#F1EEE6", "surface": "#FFFFFF", "ink": "#0E0F0E", "muted": "#5E625D", "accent": "#2F3CFF", "line": "#D6D1C4", "danger": "#E8412F" },
    "accent":   { "bg": "#DDF53D", "surface": "#0E0F0E", "ink": "#0E0F0E", "muted": "#3A4014", "accent": "#0E0F0E", "line": "#B8CE29", "danger": "#E8412F" },
    "alt":      { "bg": "#2F3CFF", "surface": "#1E28C8", "ink": "#F1EEE6", "muted": "#B8C2FF", "accent": "#DDF53D", "line": "#5762FF", "danger": "#FF6B5B" }
  },
  "groundRotation": ["primary", "accent", "primary", "contrast", "alt"],
  "typography": {
    "display": "'Anton', 'Noto Sans SC', sans-serif",
    "slam": "'Archivo Black', 'Noto Sans SC', sans-serif",
    "serifVoice": "'Instrument Serif', 'Noto Serif SC', serif",
    "body": "'Inter', 'Noto Sans SC', sans-serif",
    "mono": "'JetBrains Mono', 'IBM Plex Mono', monospace",
    "headlineWeight": 900,
    "letterSpacing": "-0.03em"
  },
  "surface": {
    "radiusPx": 8,
    "borderWidthPx": 1,
    "glassBlurPx": 0,
    "grainOpacity": 0.035,
    "vignetteOpacity": 0.18
  },
  "hud": {
    "enabled": true,
    "cornerBrackets": true,
    "traceBar": "bottom-segmented",
    "schematicBadge": true
  },
  "motionPersonality": {
    "springPreset": "punch-slam",
    "entranceStyle": "drop-slam",
    "staggerMs": 55,
    "beatLock": true,
    "hardCutGlitchMs": 110
  },
  "transitions": {
    "default": "zoom-through",
    "family": ["cut", "zoom-through", "iris", "slats", "grid", "whip-pan", "glitch-cut"],
    "defaultDurationMs": 420
  },
  "music": {
    "scorePreset": "kinetic-punch",
    "key": "Am",
    "bpm": 120,
    "mood": "upbeat"
  },
  "caption": {
    "template": "kinetic-pop",
    "accentColor": "#DDF53D",
    "position": "bottom-center"
  },
  "captureSkin": {
    "backdropStops": ["#0E0F0E", "#191C18", "#0B0D0C"],
    "backdropGrid": "micro-cross",
    "windowChrome": "flat-minimal",
    "windowFrameColor": "#171917",
    "windowBorderColor": "#2B2E2A",
    "highlightColor": "#DDF53D",
    "highlightStyle": "brackets",
    "calloutTheme": "dark-glass",
    "cursorPreset": "macos-light"
  }
}
```

### 1.2 镜头底色轮转（Ground Rotation）机制

借鉴 `opus-video-skills` 的视觉节奏控制：**绝不让观众连续 60 秒盯着同一种静态暗底**。
- 每套 Style Skill 均定义 `primary / alt / contrast / accent` 4 组经过 WCAG 对比度校验的协调底色；
- 单个场景支持显式配置 `groundVariant`（默认 `'auto'`，由编排器按 `style.groundRotation` 与章节转折自动轮换，例如暗黑主底 → 章节强调底 → 暗黑深潜底 → 浅色反白结论页），每一次切镜在色彩与明暗上都立刻形成清晰节奏锚点，同时整片仍保持统一美术 DNA。

---

## 2. 首批 9 套内置标杆 Style Skills 全景矩阵

完整保留 v3 既有的 4 个主题 ID（100% 向后兼容）并彻底重制材质与动效，同时新增 5 套高辨识度标杆流派：

| # | Style ID | 美学定位与视觉参考 | 专属材质/背景 (`backdrop.js`) | 排版与底色轮转 | 动效性格 & 默认转场族 | 专属默认配乐 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `obsidian-glass` *(重制)* | **Linear / Vercel 精密暗黑科技**（产品发布、AI 工程、DevTools） | 微流动 Three.js 粒子地形 / 顶部精密射灯 + 1px 玻璃内高光 + 极微坐标刻度 + 2.5% 胶片噪点 | Inter ExtraBold + JetBrains Mono；深黑曜 / 深靛蓝 / 冰雾浅反白轮转 | `apple-smooth` 丝滑阻尼 + 遮罩揭露；`zoom-through / iris / push / crossfade` | `Dm · 104 BPM` 精密电子脉冲 |
| 2 | `apple-ceramic` *(重制)* | **Apple Keynote 温润极简发布**（消费级产品、SaaS 首秀、设计工具） | 柔光棚漫反射渐变 + 轻透白瓷浮层 + 大尺度扩散软投影 + 极洁净留白（≥40%） | Inter Display 800 + Noto Sans SC Bold；温白 `#F5F5F7` / 纯白 / 深炭黑高潮页轮转 | `apple-smooth` 优雅缓推 + 机械里程表数字；`crossfade / zoom-through / push` | `C · 96 BPM` 温润玻璃钟声与拨弦 |
| 3 | `editorial-paper` *(重制)* | **Vox / 杂志社论深度解读**（行业观察、技术复盘、人物/资讯评论） | 程序化温暖棉纸肌理 + 细印刷网点 + 经典双栏/三分栏报刊分割线 + 荧光马克笔划重点 | Instrument Serif / Noto Serif SC + Mono 批注；米白纸底 / 暖灰 / 墨绿强调底 | `editorial-calm` 克制节奏 + 荧光笔扫光 + 引线标注；`ink-wipe / slide-wipe / push / cut` | `G · 90 BPM` 人文柔和轻打击与留白 |
| 4 | `cyber-terminal` *(重制)* | **硬核极客终端与系统工程**（CLI、安全、编译原理、底层性能优化） | CRT 极微扫描线 + 矩阵微点阵 + 磷光边缘辉光 + 终端状态栏 HUD | JetBrains Mono 全等宽排版；墨黑 / 暗翠绿 / 琥珀警报底轮转 | `snappy-pop` 脆快切入 + 逐字终端打字 + 硬切微故障；`glitch-cut / slats / grid / cut` | `Em · 114 BPM` 硬核合成器琶音 |
| 5 | `blueprint-chalk` *(新增)* | **3Blue1Brown / 工程蓝图原理科普**（算法、架构拆解、数学与机制推导） | 深普鲁士蓝/石墨黑板颗粒 + 精密工程毫米网格 + 坐标十字准星 + 粉笔/白线实时描边 | Inter + JetBrains Mono 标尺；深蓝图 / 黑板炭灰 / 暖羊皮纸注解页 | `editorial-calm` SVG 路径绘制 + 逐步机制推演；`ink-wipe / iris / push / cut` | `F#m · 88 BPM` 清透 Half-time 思考律动 |
| 6 | `kinetic-punch` *(新增)* | **`opus-video-skills` 高能排版快剪**（Fireship 节奏、爆款宣传片、Showreel） | Three.js 液态大理石/金属环结 + 文字 Shader 镂空窗 + 四角 HUD 括号 + 分段 Trace 进度条 | Anton / Archivo Black 超粗重击 + Mono 微标；黑 / 酸橙 / 米白 / 钴蓝强烈轮转 | `punch-slam` 强卡拍坠字 + 标语带 + 硬切 110ms 微 RGB 分色；`cut / zoom-through / iris / slats / grid / whip-pan` | `Am · 120 BPM` 强 4 拍动感编曲 |
| 7 | `warm-studio` *(新增)* | **Notion / Arc 暖调人文品牌**（效率工具、创作者经济、温和教程） | 暖陶土/奶油米柔和漫射光晕 + 细腻颗粒 + 圆润厚实卡片阴影 + 亲和微弹 | Inter Bold + Noto Serif SC 金句点缀；奶油米 / 暖砂 / 焦糖深棕反差页 | `apple-smooth` 松弛呼吸感 + 柔和浮动；`crossfade / push / iris / slide-wipe` | `F · 92 BPM` 温暖微摇摆 Lo-Fi |
| 8 | `broadcast-data` *(新增)* | **Bloomberg / 商业数据播报**（周榜趋势、基准评测、财报与行业洞察） | 深海军蓝精密刻度背景 + 实时坐标轴与水平参考线 + 底部微信息跑马标尺 | Inter Bold + 等宽 Tabular-nums 巨幅数据；深海蓝 / 浅银灰 / 暖金高亮页 | `snappy-pop` 数据精准落地（配 `odo` + `stab` 音效）；`slide-wipe / slats / grid / push` | `Cm · 108 BPM` 精密推进数据律动 |
| 9 | `painted-ink` *(新增)* | **手绘水彩与沸腾墨线科普故事**（吸收 `painted-animation`，历史/概念隐喻/轻松故事） | 自研 MIT Canvas 纸纹底 + 多层水彩晕染（边缘颜料沉积）+ 8fps 确定性沸腾墨线（`boilSeed` 隔离防乱抖） | 温润衬线/手写感排版 + 手绘圈重点/波浪线/情绪微符号；宣纸暖白 / 靛青夜幕 / 赭石暖黄轮转 | `hand-bounce` 有机微弹 + 预备动作与缓冲；`ink-wipe / iris / whip-pan / cut` | `D · 94 BPM` 轻盈竖琴琶音与温润钟声 |

---

## 3. 项目级品牌覆写机制（`brandOverride`）

为解决“风格很好看，但要贴合客户或自家产品的品牌 VI”这一高频诉求，在 `project.canvas` 新增可选字段 `brandOverride`：

```json
{
  "canvas": {
    "theme": "obsidian-glass",
    "brandOverride": {
      "enabled": true,
      "accent": "#7C3AED",
      "secondaryAccent": "#22D3EE",
      "logoSrc": "assets/brand/logo.png",
      "brandName": "Acme Cloud",
      "watermarkCorner": "top-right"
    }
  }
}
```

### 自动对比度与安全色推导（防止覆写毁掉可读性）
`packages/engine/style-resolver.mjs` 在合并 `Style Skill + brandOverride` 时执行确定性安全推导：
1. 校验所有 Hex 颜色格式合法（仅 `#RGB` / `#RRGGBB`）；
2. 自动计算 `accent` 与目标 `bg` 的 WCAG 相对亮度比——若在浅底上过浅或暗底上过暗，自动在 HSL 空间微调明度生成 `accentOnDark` 与 `accentOnLight` 两个派生令牌，并自动计算 `inkOnAccent`（`#090D16` 或 `#FFFFFF`），保证按钮、高亮胶囊、字幕强调词对比度始终 `>= 4.5:1`；
3. `logoSrc` 经 `resolveProjectAsset()` 本地沙箱校验，自动注入 `hero-title`、`outro-cta` 与可选 HUD 角标。

---

## 4. 双层本地热扩展与安全边界（`packages/engine/assets-library.mjs`）

在现有 `skills/` 与 `bgm/` 双层热发现基础上，对称扩展第三类资产目录 **`~/.clickvideo/styles/`**：

1. **发现与防劫持**：
   - `listAllStyleSkills({ configDir })` 合并内置 9 套（`source: 'builtin'`）与 `~/.clickvideo/styles/<id>/`（`source: 'user'`）；
   - 用户风格若与内置 ID 重名，自动重命名为 `user:<id>`，防止静默劫持内置风格。
2. **安全静态校验**：
   - `style.json` 通过严格 JSON Schema 校验；
   - `tokens.css` 禁止 `@import url(http...)` 与外部 `url(https://...)`；
   - `backdrop.js` 通过复用增强的 `validateSceneModule()`（禁止 `setInterval` / `setTimeout` / `fetch` / `XMLHttpRequest` / 死循环 / 外网脚本，整个风格包体积 `< 2MB`）；
   - `assets/` 严格限制在风格目录内部（`insideRoot` 防路径穿越）。
3. **热更新推送**：
   - `watchAssetsLibrary()` 同步监听 `~/.clickvideo/styles/`，变更时通过 Bridge WebSocket 推送 `assets.updated { kind: 'styles' }`，Studio 与 MCP 零重启立即可见。

---

## 5. 实操录屏（`capture-step` / `video-clip`）全链路风格联动

解决 v3 中“实操步骤永远是紫蓝 `aurora` 渐变，和前后 `apple-ceramic` / `editorial-paper` / `kinetic-punch` 动画场景严重割裂”的核心问题。

### 5.1 零依赖同步方案（守住 `packages/core/` 零依赖红线）

1. 在 `packages/core/director.js` 的 `director.backdrop` 中新增魔术预设 **`"style-auto"`**，并新增轻量可序列化字段 `director.styleSkin`（直接存放从 `style.json` + `brandOverride` 编译出的纯 JSON 视觉参数：`backdropStops`、`backdropGrid`、`windowChrome`、`windowFrameColor`、`windowBorderColor`、`highlightColor`、`highlightStyle`、`calloutTheme`、`cursorPreset`、`captionAccent`）。
2. 当用户或 Agent 调用 `apply_style_preset` 或在 Studio 切换 Style Skill / 修改 `brandOverride` 时：
   - 更新 `project.canvas.theme`（与 `brandOverride`）；
   - 同步刷新所有未显式锁定的 `code-scene.theme`；
   - 自动将风格计算出的 `captureSkin` 写入 `project.director.styleSkin`，并将未手工覆写的 `backdrop.preset` 设为 `"style-auto"`、高亮色与字幕强调色对齐当前风格；
   - 自动将未手工改动的 `tracks.audio.score.preset` 设为 `"auto"`（联动对应风格默认配乐）。
3. `packages/core/mp4-muxer.js` 与 `packages/engine/render/skia-renderer.mjs` 在渲染 `capture-step` / `video-clip` 时，若 `backdrop.preset === 'style-auto'` 且存在 `director.styleSkin`，直接绘制风格匹配的渐变/纹理网点背景、对应明暗的窗口边框与圆角、匹配的高亮框样式与标注卡片颜色！
   - **实操帧与 Skia Fast Track 100% 兼容**：全部纯 Canvas 2D / Skia 原生绘制，**0 额外性能损耗**；
   - **导出单文件 HTML 与 Chrome 扩展预览完全一致**：因为 `styleSkin` 已序列化在 `.clickdemo.json` 中，无需依赖外部引擎文件。
