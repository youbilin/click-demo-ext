# ClickVideo Studio 2.0 — Schema v4、核心算法与底层协议规范

> **文档目标**：定义跨端统一的 `.clickdemo` v4 工程目录与多轨数据结构、v3 无损迁移规范、防头晕运镜状态机数学规格、Input 打字捕获与脱敏协议、确定性 Code Scene 运行时契约，以及本机 Loopback Bridge 安全协议。

---

## 1. 统一工程目录规范（`.clickdemo` v4 Workspace）

为了同时服务 **Chrome 扩展、Windows Tauri、未来 macOS SwiftUI、以及 Codex MCP 直接读写**，所有本地工程采用透明、原子化、可直接查看的文件夹结构（默认位于 `Documents/ClickVideo/<projectId>/`）：

```text
<projectId>/
├── project.json              # Schema v4 主工程文件（原子写入：.tmp -> fsync -> rename）
├── project.lock              # 轻量短生命周期写锁（避免桌面端与 MCP 同时覆盖）
├── frames/                   # 步进截图（已脱敏 WebP/PNG）：step_<id>.webp, step_<id>_after.webp
├── clips/                    # 局部打字微帧或按需连续录像片段：clip_<id>.mp4 / micro_<id>.webm
├── camera/                   # 真人摄像头独立视频轨：cam_<takeId>.mp4 (+ 可选抠像 alpha)
├── audio/
│   ├── voice/                # 真人麦克风录音与 TTS 缓存：tts_<sha256_12>.mp3 + .words.json
│   ├── bgm/                  # 项目关联背景音乐（或引用全局资产库 ID）
│   └── sfx/                  # 音效引用
├── scenes/                   # Code Scene 源码与局部资源
│   └── scene_<id>/
│       ├── manifest.json     # 场景元信息、Props Schema、依赖声明
│       ├── index.html        # 确定性场景入口（可内联或引用局部 JS/CSS）
│       └── assets/           # 场景引用的本地截图、图标、数据 JSON
├── covers/                   # 封面工程、候选项渲染图与 AI 生成纯净背景
│   ├── cover.json            # 封面模板参数、素材槽绑定、多画幅配置
│   ├── bg_<id>.png           # AI/Agent 生成的无文字背景图
│   └── renders/              # 16x9.png, 3x4.png, 9x16.png 导出成品
├── history/                  # 自动版本快照（含 MCP 修改前的自动撤回点）
└── exports/                  # 导出历史（成片 MP4 / 交互 HTML / GIF / 博客包）
```

> **便携单文件包（`.clickdemo.json`）兼容性**：保留导出/导入 `.clickdemo.json` 单文件包，供跨设备分享或离线备份；导出时**强制过滤所有 `secretRef` / API Key 字段**，并执行像素级 PII 脱敏校验。

---

## 2. Schema v4 多轨数据模型（`project.json`）

### 2.1 顶层结构

```json
{
  "schemaVersion": 4,
  "projectId": "proj_01j9x7k...",
  "revision": 12,
  "updatedBy": "mcp:codex",
  "updatedAt": "2026-12-10T08:15:00.000Z",
  "title": "Acme Cloud — 60s Launch Video",
  "canvas": {
    "aspectRatio": "16:9",
    "width": 1920,
    "height": 1080,
    "fps": 60,
    "theme": "obsidian-glass"
  },
  "director": {
    "backdrop": { "preset": "aurora", "padding": 28, "radius": 16, "shadow": true, "windowChrome": true },
    "cursor": { "preset": "macos-dark", "size": 1.15, "springPhysics": true, "motionBlur": true, "hideIdle": false },
    "highlight": { "style": "halo", "accentColor": "#38bdf8", "spotlightDim": 0.36 },
    "cameraPolicy": {
      "mode": "calm",
      "safeZoneFraction": 0.70,
      "panMaxDiagonal": 0.35,
      "maxConsecutiveZoomSteps": 4,
      "pullOutOnPageChange": true,
      "defaultScale": 1.65
    },
    "captionStyle": {
      "template": "kinetic-pop",
      "position": "bottom-center",
      "autoAvoidTarget": true,
      "dualLang": false,
      "fontSize": 42,
      "accentColor": "#38bdf8"
    },
    "sfx": {
      "enabled": true,
      "clickStyle": "crisp",
      "typingStyle": "mechanical-soft",
      "transitionStyle": "subtle-whoosh",
      "volume": 0.45
    }
  },
  "script": {
    "pacingMode": "audio-driven",
    "gapBetweenBlocksMs": 220,
    "teleprompter": {
      "enabled": true,
      "dubbingMode": "scene-by-scene",
      "fontSizePx": 28,
      "scrollWpm": 180,
      "mirrorText": false,
      "countdownSec": 3
    },
    "blocks": [
      {
        "id": "blk_01",
        "sceneId": "scn_intro",
        "text": "还在手动剪产品宣传片？看我们如何用 60 秒自动做出发布会大片。",
        "cueNote": "微笑看镜头，语速轻快",
        "tags": [{ "offsetChar": 11, "type": "pause", "ms": 300 }],
        "voiceoverId": "vo_01",
        "dubbingStatus": "pending",
        "takes": [
          { "takeId": "tk_01", "audioSrc": "audio/voice/mic_blk01_tk1.wav", "webcamSrc": "camera/cam_blk01_tk1.mp4", "durationMs": 3420, "selected": true }
        ]
      }
    ]
  },
  "tracks": {
    "visual": [ "...VisualScene[]" ],
    "camera": [ "...CameraZoomBlock[]" ],
    "webcam": [ "...WebcamSegment[]" ],
    "captions": [ "...CaptionCue[]" ],
    "audio": {
      "voiceovers": [ "...VoiceoverClip[]" ],
      "bgm": [ "...BgmClip[]" ]
    }
  },
  "coverRef": "covers/cover.json",
  "compat": {
    "v3StepsAvailable": true
  }
}
```

### 2.2 V1 主视觉轨的三种异构场景（`tracks.visual[]`）

#### 类型 1：`capture-step`（实操点击 / 打字 / 滚动 / 结果总览）
向后兼容 v3 `step` 的全部字段，新增 `input` 打字结构与 `afterFrame`：

```json
{
  "id": "scn_step_01",
  "type": "capture-step",
  "source": "extension",
  "kind": "input",
  "startMs": 3200,
  "durationMs": 900,
  "holdMs": 2600,
  "frame": {
    "before": "frames/step_01.webp",
    "after": "frames/step_01_after.webp",
    "viewport": { "width": 1440, "height": 900 },
    "devicePixelRatio": 2
  },
  "target": {
    "nx": 0.482,
    "ny": 0.365,
    "nRect": { "x": 0.32, "y": 0.33, "w": 0.36, "h": 0.055 },
    "selector": "input[name=\"workspace\"]",
    "label": "输入工作区名称",
    "pageUrl": "https://app.acme.dev/onboarding"
  },
  "input": {
    "renderMode": "style-typewriter",
    "typedText": "acme-studio",
    "masked": false,
    "charDelayMs": 62,
    "jitterRatio": 0.25,
    "caretColor": "#0f172a",
    "computedStyle": {
      "fontFamily": "Inter, system-ui, sans-serif",
      "fontSizePx": 15,
      "fontWeight": 400,
      "color": "#0f172a",
      "backgroundColor": "#ffffff",
      "paddingPx": [8, 12, 8, 12],
      "textAlign": "left",
      "lineHeightPx": 22
    },
    "microClip": null
  },
  "regions": [],
  "annotations": [],
  "keystroke": null,
  "callout": { "title": "自动检测工作区", "body": "支持后期直接改字修正打字动画" }
}
```

> 当 `input.renderMode === "micro-clip"` 时，`input.microClip` 指向 `{ src: "clips/micro_01.webm", nRect: {...}, fps: 15, durationMs: 1850 }`，渲染器直接在对应框内叠放高帧率局部回放片段。

#### 类型 2：`code-scene`（Skills / 代码生成动效场景）

```json
{
  "id": "scn_github_01",
  "type": "code-scene",
  "skillId": "github-repo-showcase",
  "customCode": false,
  "entry": "scenes/scn_github_01/index.html",
  "startMs": 0,
  "durationMs": 6800,
  "transitionIn": { "type": "matched-zoom", "durationMs": 420 },
  "transitionOut": { "type": "cross-dissolve", "durationMs": 320 },
  "props": {
    "theme": "obsidian-glass",
    "repo": "youbilin/click-demo-ext",
    "stars": 14820,
    "weeklyDelta": "+3,420",
    "starSeries": [11200, 11850, 12400, 13100, 13980, 14820],
    "languages": [{ "name": "TypeScript", "pct": 62 }, { "name": "Rust", "pct": 28 }],
    "highlightText": "AI-Native 电影级产品视频工作室"
  }
}
```

#### 类型 3：`video-clip`（按需录制的连续 30/60fps 屏幕操作片段）

```json
{
  "id": "scn_scroll_01",
  "type": "video-clip",
  "src": "clips/clip_scroll_01.mp4",
  "trimStartMs": 400,
  "trimEndMs": 4200,
  "playbackRate": 1.25,
  "startMs": 12400,
  "durationMs": 3040,
  "pointerEvents": "clips/clip_scroll_01.events.json",
  "redactionTracks": []
}
```

### 2.3 Z1 镜头运镜轨、V2 摄像头与字幕轨、A1/A2 音频轨

```json
{
  "camera": [
    {
      "id": "cam_blk_01",
      "source": "auto",
      "startMs": 3600,
      "endMs": 11200,
      "keyframes": [
        { "timeMs": 3600, "fx": 0.48, "fy": 0.36, "scale": 1.65, "easing": "smooth" },
        { "timeMs": 7100, "fx": 0.52, "fy": 0.44, "scale": 1.65, "easing": "glide" }
      ],
      "pullOutAfterMs": 360
    }
  ],
  "webcam": [
    {
      "id": "wc_01",
      "src": "camera/cam_take_01.mp4",
      "trimStartMs": 0,
      "startMs": 0,
      "endMs": 45000,
      "shape": "circle",
      "matting": "none",
      "mirror": true,
      "audioRing": true,
      "layout": {
        "defaultCorner": "bottom-right",
        "sizeFraction": 0.22,
        "autoDodgeTarget": true,
        "overrides": [
          { "startMs": 0, "endMs": 3200, "mode": "split-left", "sizeFraction": 0.45 }
        ]
      }
    }
  ],
  "captions": [
    {
      "id": "cap_01",
      "voiceoverId": "vo_01",
      "startMs": 120,
      "endMs": 3100,
      "text": "还在手动剪产品宣传片？",
      "translation": "Still editing product demos manually?",
      "words": [
        { "word": "还在", "startMs": 120, "endMs": 480, "emphasis": false },
        { "word": "手动剪", "startMs": 480, "endMs": 1020, "emphasis": true }
      ]
    }
  ],
  "audio": {
    "voiceovers": [
      {
        "id": "vo_01",
        "origin": "tts",
        "provider": "openai-compatible",
        "cacheKey": "sha256:9f82b1...",
        "src": "audio/voice/tts_9f82b1.mp3",
        "startMs": 120,
        "durationMs": 2980,
        "volume": 1.0,
        "sceneId": "scn_intro"
      }
    ],
    "bgm": [
      {
        "id": "bgm_01",
        "src": "audio/bgm/minimal-tech-pulse.mp3",
        "startMs": 0,
        "endMs": 60000,
        "baseVolume": 0.22,
        "duckingDb": -14,
        "fadeInMs": 800,
        "fadeOutMs": 1500
      }
    ]
  }
}
```

### 2.4 Schema v3 → v4 无损迁移规则

位于 `packages/core/model.js` 中的 `migrateSessionV3ToV4(sessionV3)` 保证 100% 向后兼容：
1. `sessionV3.steps[]` 逐一映射为 `tracks.visual[]` 中 `type: 'capture-step'` 节点，保留原 `id`、`nx/ny`、`nRect`、`regions`、`annotations`、`keystroke`、`desktop`。
2. 已有 `step.audio` 自动迁移为 `tracks.audio.voiceovers[]` 并通过 `sceneId` 绑定。
3. 已有 `director.intro` / `director.outro` 保留在 `director` 中（或按需转换为首尾 `code-scene`）。
4. 未定义 `tracks.camera` 时，运行时自动调用防头晕运镜规划器动态生成 `tracks.camera[]`。

---

## 3. 防头晕智能运镜状态机（`planCameraTrack` 算法规格）

现有 [motion-engine.js](../../packages/core/motion-engine.js#L473-L501) 每步结束后强制将 `zoomFactor` 归零回 `1.0x`，是造成晕屏的根本原因。v2.0 在 `buildTimeline()` 中新增 `planCameraTrack(visualScenes, cameraPolicy, manualCameraBlocks)`：

### 3.1 数学定义：当前可视安全区（Safe Visible Box）

当镜头处于状态 $C = (scale, tx, ty)$（归一化坐标 $0..1$）时，当前画面显示的源图区域为：
$$
x_{min} = -\frac{tx}{scale},\quad x_{max} = \frac{1 - tx}{scale},\quad y_{min} = -\frac{ty}{scale},\quad y_{max} = \frac{1 - ty}{scale}
$$
宽 $W_{vis} = \frac{1}{scale}$，高 $H_{vis} = \frac{1}{scale}$。
取安全区系数 $\rho = \text{safeZoneFraction}$（默认 `0.70`），中心安全区边界为每边向内收缩 $\frac{1 - \rho}{2} = 15\%$：
$$
\text{SafeBox}(C) = \left[x_{min} + 0.15 W_{vis},\; x_{max} - 0.15 W_{vis}\right] \times \left[y_{min} + 0.15 H_{vis},\; y_{max} - 0.15 H_{vis}\right]
$$

### 3.2 四状态转换规则（`mode = 'calm'` 默认模式）

遍历相邻的两个实操步骤 $S_{i-1} \to S_i$，设当前镜头为 $C_{curr}$、步骤 $S_i$ 的建议目标镜头为 $C_{target}$、两点归一化欧氏距离为 $d = \sqrt{(nx_i - nx_{i-1})^2 + (ny_i - ny_{i-1})^2}$：

| 条件判定 | 镜头动作 | 具体插值行为 |
| --- | --- | --- |
| **1. 页面切换 / 跨类型 / 总览步**：$S_i.\text{kind} \in \{\text{result}, \text{overview}\}$ 或 $S_i.\text{pageUrl} \neq S_{i-1}.\text{pageUrl}$（且开启 `pullOutOnPageChange`）或连续放大步数 $\ge \text{maxConsecutiveZoomSteps}$ | **Pull-Out（拉远回 1.0x）** | $S_{i-1}$ 结尾平滑拉回 `1.0x`，$S_i$ 按需重新推进 |
| **2. 同区锁定（Deadzone Lock）**：$C_{curr}.\text{scale} > 1.04$ 且 $S_i$ 的点击点与目标框（若有）完全落在 $\text{SafeBox}(C_{curr})$ 内 | **Lock（纹丝不动）** | $S_{i-1}$ 结尾**不拉回**，$S_i$ 全程继承 $C_{curr}$（`scale, tx, ty` 保持常量），仅光标在放大画面中平滑移动与点击 |
| **3. 近距平滑平移（Smooth Dolly Pan）**：不在安全区内，但同页面且 $d \le \text{panMaxDiagonal}$（默认 `0.35`） | **Dolly Pan（同倍率滑轨平移）** | $S_{i-1}$ 结尾**不拉回**，$S_i$ 保持 $s = \text{clamp}(C_{curr}.\text{scale}, 0.92 \cdot C_{target}.\text{scale}, 1.08 \cdot C_{target}.\text{scale})$，使用 `EASINGS.glide` 将 $(fx, fy)$ 平滑移至新目标 |
| **4. 跨半屏大跳转**：$d > \text{panMaxDiagonal}$ | **Arc Pull-Out & Refocus（微拉远再推近）** | 中间平滑退至过渡倍率 $s_{mid} = \max(1.0, 0.72 \cdot C_{curr}.\text{scale})$ 再滑向 $C_{target}$，比生硬归 1.0x 更具电影感 |

### 3.3 人工 Z1 镜头轨覆盖优先级

- 自动生成的镜头块标记 `source: "auto"`；用户在时间轴 Z1 轨拖拽边界、合并相邻块、删掉某块或改倍率后，标记为 `source: "manual"`。
- 渲染时优先采用 `manual` 区间；未被 `manual` 覆盖的时间段由 `auto` 规划器补全，确保“默认不头晕，想调哪里就能精确调哪里”。

---

## 4. Input 打字捕获、IME 处理与渲染协议

### 4.1 浏览器扩展采集状态机（升级 `apps/extension/src/content/recorder.js`）

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> TypingSession: focusin / click on input|textarea|contenteditable
    TypingSession --> TypingSession: compositionstart (锁定 IME 组合态)
    TypingSession --> TypingSession: compositionend / input (追加确认文本 + 采样时间戳)
    TypingSession --> MicroClipUpgrade: MutationObserver 检测到输入框附近弹出下拉联想/菜单 (>1800px²)
    MicroClipUpgrade --> Finalize: blur / Enter / Tab / 点击其他元素
    TypingSession --> Finalize: blur / Enter / Tab / 点击其他元素
    Finalize --> [*]: 拍 afterFrame + PII 检查 + 产出 InputStep
```

- **进入 `TypingSession` 瞬间**：
  1. 复用已抓好的无遮罩 `beforeFrame`（或立即触发 `PRE_CAPTURE`）。
  2. 通过 `getComputedStyle(el)` 提取精确排版样式（字族、字号、字重、文字色、背景色、padding、行高、对齐）。
  3. 立即判定 `sensitive = isSensitiveInput(el)`（密码、邮箱、手机号、信用卡、token/key 字段）。
- **隐私脱敏铁律**：
  - 若 `sensitive === true`：**内存中仅记录字符长度 `len` 与时间戳数组，绝不保存真实字符**！落盘 `typedText` 固定为 `"•".repeat(Math.min(len, 16))`，`masked: true`。
  - 若 `sensitive === false`：在 `Finalize` 封口前用 `detectPiiMatches(typedText)` 二次扫描，一旦匹配到邮箱/API Key/JWT/卡号/手机号，强制对命中区间替换为脱敏掩码并同步给 `afterFrame` 加像素级脱敏框！
- **桌面端采集（Windows UIA / 未来 macOS AX）**：
  - 聚焦 `ControlType.Edit` / `AXTextField` 时拍 `beforeFrame` 并记录控件边界；
  - 若 `IsPassword == true` 或 `AXSecureTextField`，仅按按键次数生成掩码长度；
  - 若 UIA 无法读到 `ValuePattern` 变化（如 VS Code、终端、游戏或自绘输入框），焦点激活后自动以 15fps 截取控件周边扩边 40px 区域生成 `clips/micro_<id>.webm`，失焦封口。

### 4.2 样式贴合打字机渲染公式

在 `renderTypingStep(ctx, step, localMs)` 中：
1. `0 ~ moveEndMs`：绘制 `beforeFrame`，工字光标滑入输入框并点击激活，输入框描边亮起柔和焦点光环。
2. `typeStartMs ~ typeEndMs`：
   - 用 `beforeFrame` 在 `nRect` 内绘制纯净输入框背景（若原框有 placeholder，则用 `computedStyle.backgroundColor` 平滑覆盖原文字区域）。
   - 根据逐字累计延迟（带确定性伪随机种子抖动 `seed = hash(step.id)`，保证每次预览与导出帧完全一致，标点处延迟 ×1.8）计算当前可见字符数 $k$。
   - 按原 `computedStyle`（经镜头与画布比例缩放）绘制 `typedText.slice(0, k)` 与以 `530ms` 周期柔和闪烁的插入光标 `|`，并触发轻微机械敲击 SFX 时间点。
3. `typeEndMs ~ typeEndMs + 160ms`：交叉淡入 `afterFrame`（已脱敏），无缝承接真实页面最终渲染状态。

---

## 5. 确定性 Code Scene 运行时协议（`packages/scene-runtime`）

所有内置 Visual Skills 与 Agent 现场编写的自定义代码场景，统一遵守极简、零打包即可运行的 **Scene Contract v1**：

### 5.1 场景目录与入口规范

```html
<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <!-- 运行时自动注入 theme-tokens.css（Obsidian/Ceramic/Editorial/Cyber）与基础字体栈 -->
  <link rel="stylesheet" href="__CLICKVIDEO_RUNTIME__/tokens.css" />
</head>
<body>
  <div id="root"></div>
  <script type="module">
    import { spring, stagger, easeOutExpo, clamp01 } from '__CLICKVIDEO_RUNTIME__/motion.js';

    window.__CLICKVIDEO_SCENE__ = {
      async init(props, context) {
        // context: { width, height, fps, durationMs, theme, assetsBaseUrl }
        // 在此加载图片/Three.js 纹理/Shiki 高亮，完成后 resolve
      },
      seek(timeMs, frameState) {
        // frameState: { progress: 0..1, frameIndex, audioEnergy: 0..1, activeWord }
        // 必须是纯幂等函数：同一 timeMs 无论正播、倒拖还是跳跃调用，渲染结果 100% 一致！
      },
      destroy() {}
    };
  </script>
</body>
</html>
```

### 5.2 运行时强制约束与沙盒安全

1. **禁止依赖墙钟时间**：运行时自动冻结 `Date.now()` / `performance.now()` 为当前虚拟 `timeMs`，禁用未经控制的 `setInterval`，强制 CSS Animation 挂载到 `document.getAnimations()` 并同步设置 `anim.currentTime = timeMs`（确保纯 CSS 动画也能被精准逐帧渲染！）。
2. **本地离线与网络隔离**：
   - 运行时内置常用库本地镜像（`three.js`、`d3-shape`、`shiki` 核心、常用 Lucide 图标 SVG、精选开源中英文字体），Agent 无需请求外部 CDN 即可直接导入。
   - 渲染沙盒默认阻断任意外部未知域名请求（CSP 锁定本地 `127.0.0.1` 资产源），防止导出挂起或安全风险；需要展示的网络图片/官网截图须由 Agent/MCP 提前下载至 `scenes/<id>/assets/`。
3. **音频响应接口**：渲染管线预分析 `voiceovers` 与 `bgm` 音频包络，为每一帧预计算归一化音量 `audioEnergy ∈ [0, 1]` 传入 `seek()`，使波形、粒子、光晕能随人声自然律动。

---

## 6. 本机 Loopback Bridge 协议与安全规范

桌面 App 内置 Engine 服务仅监听 `127.0.0.1:<port>`，运行信息写入 `~/.clickvideo/runtime.json`（POSIX `0600` / Windows 仅当前用户 ACL）：

```json
{
  "version": "2.0.0",
  "port": 17321,
  "token": "cv_loc_7f9a3e...",
  "pid": 18420,
  "workspaceDir": "C:\\Users\\asus\\Documents\\ClickVideo"
}
```

### 核心 REST & WebSocket 端点

| 端点 | 方法 / 协议 | 用途 |
| --- | --- | --- |
| `/v1/health` | `GET` | 扩展与 MCP 探测桌面端在线状态、版本号与能力位 |
| `/v1/bridge/import-session` | `POST` (multipart/json) | Chrome 扩展一键推送刚录完的会话（帧 + Input 样式 + 脱敏区）至桌面端，并自动聚焦激活桌面 Studio 窗口 |
| `/v1/projects/:id/events` | `WS` | 推送文件监听热更新事件（`project.updated`, `mcp.activity`, `render.progress`, `tts.ready`, `dubbing.completed`） |
| `/v1/teleprompter/launch` | `POST` | MCP 唤起桌面端提词器浮窗或直接进入指定项目的「ADR 配音出镜棚（逐镜补录 / 一口气跟播）」 |
| `/v1/dubbing/status/:id` | `GET` | 查询真人补录摄像头/人声的完成进度（各分镜 `pending / recorded / retaken` 状态） |
| `/v1/ai/tts` | `POST` | 桌面端与 MCP 共用的统一 TTS 合成接口（含缓存命中） |
| `/v1/ai/image` | `POST` | 统一生图接口（支持云端 OpenAI 兼容 / 本地脚本） |
| `/v1/render/jobs` | `POST / GET` | 提交与查询确定性 60fps MP4 / 封面 / 关键帧自检渲染任务 |
| `/v1/settings/presets` | `GET / PATCH` | 桌面端与 MCP 共享读取/更新全局创作预设（敏感 Key 经密钥链隐藏返回脱敏态） |

**安全四道防线**：
1. 严格绑定 `127.0.0.1`（绝不暴露局域网）。
2. 所有非 `/health` 请求必须携带 `Authorization: Bearer <token>`。
3. 严格校验 `Origin`（仅白名单内的本地 WebView、已授权扩展 ID 或空 Origin 的本机 CLI/MCP 进程）。
4. 扩展端首次连接通过 Native Messaging Host 自动读取本机 `runtime.json` 配对，或由用户在扩展设置粘贴一次配对码完成绑定。
