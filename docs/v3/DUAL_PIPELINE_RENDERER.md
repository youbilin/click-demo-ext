# ClickVideo v3 M1 技术方案：Engine 统一双管线极速渲染器

> **目标**：把 60 秒成片导出从当前的 **~4–5 分钟（720p30）** 压缩到 **30–60 秒级（含 1080p60）**，同时保持 MCP、CLI 与桌面端 Studio **100% 同源渲染、确定性逐帧一致、隐私与沙盒边界零妥协**。

---

## 1. 现状性能瓶颈诊断

基于 `packages/engine/render/stage-composer.mjs` 与 `packages/engine/browser.mjs` 的实测数据（1280×720 30fps，1804 帧耗时 290 秒，约 6.2 fps）：

| 瓶颈环节 | 当前实现 | 耗时占比与影响 |
| --- | --- | --- |
| **逐帧 PNG 编解码** | `page.screenshot({ type: 'png' })` → `image2pipe` | 每帧 Chromium 压缩 PNG + FFmpeg 解码 PNG，CPU 开销极大 |
| **无差别走 Chromium** | `capture-step`、`video-clip` 与纯 Canvas 场景也必须走 Headless 浏览器截屏 | 录屏和 Canvas 场景本身就能在 Node Skia 直接出像素 |
| **单进程串行调度** | 单个 Page 按 `frame = 0..N-1` 顺序执行，每帧等两次 `requestAnimationFrame` | 无法利用多核 CPU，多场景项目线性变慢 |
| **强制软件渲染与软编** | `--use-angle=swiftshader` + 固定 `libx264` | GPU 空闲，WebGL 场景频繁触发 `GPU stall due to ReadPixels` |

---

## 2. 总体架构：Engine 统一双管线

在 `packages/engine/render/` 下引入统一的 **Render Planner（分段调度器）**，将时间轴按场景与转场切分为连续片段，按能力路由到两条管线，最后由 FFmpeg 一次性完成硬件/软件编码与多轨音视频合轨：

```text
project.json (Schema v4) + Redacted Safe Frames + Mixed Audio (48kHz WAV)
                                  │
                                  ▼
                   [1. Render Planner & Segmenter]
            按场景类型 + 转场边界 + timelineCuts 拆分为渲染片段
                 ┌────────────────┴────────────────┐
                 ▼                                 ▼
      [2A. Fast Track (Native Skia)]    [2B. DOM/WebGL Track (Parallel Chromium)]
      - capture-step (含打字机/运镜)     - HTML/CSS/SVG/Shiki 预设与自定义场景
      - video-clip (FFmpeg 解码帧)       - Three.js / WebGL 场景
      - renderBackend:'canvas2d' 场景    - 2–4 个独立 Worker 按段并行渲染
      - @napi-rs/canvas 原始 RGBA 直出   - CDP Page.captureScreenshot 高速抓帧
                 │                                 │
                 └───────────────┬─────────────────┘
                                 ▼
              [3. Transition & Caption Compositor]
          统一叠层：摄像头 PiP（自动避让）+ 丝滑词级字幕 + 场景转场
                                 │
                                 ▼
               [4. Hardware-Probed FFmpeg Muxer]
     nvenc / qsv / amf（自动探测，失败回退 libx264）+ AAC 192k + faststart
                                 │
                                 ▼
           atomic rename → exports/<name>.mp4 + ffprobe 帧数/音轨校验
```

### 为什么选择“Engine 统一双管线”而非前端 WebCodecs 分叉？
- **单一事实来源**：桌面端点击导出、MCP `render_video` 后台出片、CLI 批处理全部调用同一个 `renderVideo()`，杜绝“预览和导出两套样式”的维护灾难；
- **复用既有依赖**：`packages/engine/package.json` 已经内置 Rust Skia 绑定的 `@napi-rs/canvas` 和 `ffmpeg` 管线，零新增重型运行时依赖；
- **严格隔离保留**：不受信任的自定义 HTML/DOM 场景依然运行在沙盒 `iframe` + CSP + 资产白名单内，安全红线不放松。

---

## 3. 核心模块设计

### 3.1 硬件编码器自动探测（`packages/engine/render/hw-encoder.mjs`）

启动后按平台优先级缓存一次探测结果（支持 `options.encoder` 显式覆盖与 `CLICKVIDEO_ENCODER` 环境变量）：

1. **Windows 探测顺序**：`h264_nvenc` → `h264_qsv` → `h264_amf` → `libx264`；
2. **macOS 探测顺序**（提前兼容）：`h264_videotoolbox` → `libx264`；
3. **Linux 探测顺序**：`h264_nvenc` → `h264_vaapi` → `libx264`。

**真机实测探测原则**（不只看 `ffmpeg -encoders` 列表，因为无对应显卡时列表仍会显示编码器）：
- 对候选编码器执行一次 `64×64`、2 帧极速空编码（`-f lavfi -i color=c=black:s=64x64:r=30:d=0.07 -frames:v 2 -f null -`，超时 3000ms）；
- 仅在退出码为 `0` 时标记可用，并按进程生命周期缓存结果；
- 若正式编码途中硬件编码器异常退出（如驱动重置/并发会话上限），自动降级为 `libx264` 重试并向进度回调发出提示事件。

### 3.2 Fast Track：原生 Skia 极速管线（`packages/engine/render/skia-renderer.mjs`）

承接三类无需浏览器 DOM 布局的场景：
1. **`capture-step`**（点击步骤、防头晕镜头、光标样条、点击波纹、样式打字机、局部微帧、矢量标注与脱敏安全帧）；
2. **`video-clip`**（连续录屏片段）：通过 FFmpeg 顺序解码出目标分辨率与帧率的原始 `rgba` 帧流（避免每帧 `seek` 带来的关键帧重解开销），再经 Skia 叠入画框、聚光灯、镜头缩放与鼠标事件；
3. **声明 `renderBackend: "canvas2d"` 的纯画布代码场景**：仅在安全白名单与静态校验通过且运行于受限 `vm` / Worker 沙盒时启用；未声明或使用 DOM/WebGL 的场景自动回落到 DOM Track。

**关键加速点**：
- 直接读取 Skia `canvas.data()` 的原始 **`rgba` Buffer**，通过 `-f rawvideo -pix_fmt rgba -s WxH -r FPS -i pipe:0` 喂给 FFmpeg，**彻底消除每帧 PNG 编码与解码**；
- 复用 `packages/core/mp4-muxer.js` 中的 `drawTimelineFrame` 数学与绘制逻辑，并新增共享的 Skia 字幕与摄像头 PiP 绘制器（`packages/engine/render/overlay-skia.mjs`），确保与 `stage.js` 的毛玻璃胶囊、渐进扫色和防遮挡避让保持像素级视觉对齐；
- 字体加载直接注册 `packages/scene-runtime/dist/fonts/` 中的本地 `Inter`、`Noto Sans SC`、`IBM Plex Mono` 字体文件到 `GlobalFonts`，保证离线中文字体一致性。

### 3.3 DOM / WebGL Track：并行 Chromium Worker 切片（`packages/engine/render/dom-workers.mjs`）

针对必须使用浏览器排版引擎或 WebGL 的 `code-scene`（如 Shiki 代码高亮、CSS Grid/Typography 预设、Three.js 3D 设备舞台）：

1. **按场景/时间块分片**：
   - 计算并发度：`workerCount = Math.min(4, Math.max(1, Math.floor(os.cpus().length / 2)), domSegments.length)`（`draft` 或短片段自动降为 1–2）；
   - 共享同一个 `createAssetHost` 本地回环资产服务，减少重复准备安全帧的开销；
   - 每个 Worker 负责连续帧区间 `[startFrame, endFrame)`，输出独立临时中间片 `.seg_<idx>.mp4`（或直接流式合入），保证每帧时间点 `frame / fps * 1000` 与单线程完全一致。
2. **高速抓帧与帧等待优化**：
   - 复用同一个 CDP Session 调用 `Page.captureScreenshot`（`draft` 档位使用 `jpeg` Q90，`master` 档位使用无损/高速管线并跳过 Playwright 每次截图附加的布局/动画等待）；
   - `stage.js` 仅在场景首次显隐或字体未就绪时等待双 `rAF`，稳态连续帧仅执行单次同步刷新，减少约 40% 等待时间；
   - 浏览器启动参数优先尝试系统可用 GPU（仅在无头 GPU 不可用或 WebGL 上下文创建失败时自动回退 `--use-angle=swiftshader`），并记录确定性预检是否与实际渲染后端一致。

### 3.4 统一合轨与转场衔接

- 当所有片段均属于 Fast Track 时，**单进程单管道**直接输出最终 MP4（零临时视频分段，最快路径）；
- 当项目同时包含 Fast Track 与 DOM Track 时：
  1. 各段按一致的分辨率、帧率、色彩空间（`bt709` / `yuv420p`）与关键帧间隔输出分段；
  2. 若段间为 `cut`，使用 FFmpeg `concat` demuxer 极速拼接并一次合入 `mixProjectAudio` 产出的 48kHz 立体声音轨；
  3. 若段间配置了转场（M2 引入的 `crossfade / zoom-push / slide-wipe / glow-dissolve`），仅对跨越转场窗口（典型 250–450ms）的少量边界帧执行合成或通过 FFmpeg `xfade` 滤镜无缝衔接，避免整片重编码。

---

## 4. 导出档位预设与接口扩展

在 `renderVideo(projectPath, options)`、Bridge `/v1/projects/:id/render`、Studio `ExportPanel.tsx` 与 MCP `render_video` 中新增可选参数（保持全向后兼容）：

| 参数 | 默认值 | 说明 |
| --- | --- | --- |
| `preset` | `'master'` | `'draft'`（720p30、快速编码、适合快速审片） / `'master'`（按项目画布 1080p/720p 30–60fps 高质成片） |
| `encoder` | `'auto'` | `'auto'`（自动探测硬编并回退 `libx264`）或显式指定 `'libx264' / 'h264_nvenc' / 'h264_qsv' / 'h264_amf'` |
| `workers` | `'auto'` | 并行 DOM Worker 上限（1–4） |
| `pipeline` | `'auto'` | `'auto'`（双管线智能路由） / `'chromium'`（强制兼容旧全浏览器路径，便于视觉对比与排查） |

进度回调 `onProgress` 补充 `pipeline`（`'skia' | 'dom-parallel' | 'hybrid'`）、`encoder`（实际生效编码器）与 `fpsMeasured`（实时渲染帧率），让 Studio 导出进度条展示预计剩余时间。

---

## 5. 确定性、安全与测试验证计划

1. **安全与取消保证**：
   - 任意时刻触发 `AbortSignal`，立即中止所有 Skia 循环、Chromium Worker 与 FFmpeg 子进程，并清理全部 `.seg_*.mp4` / `.render_*.mp4` 临时文件，绝不覆盖已有成片；
   - DOM Track 的 CSP、资产白名单与 2000ms 单帧 watchdog 在每个 Worker 上独立生效；
   - `capture-step` 永远只读取经过 `prepareExportFrames` 像素破坏性脱敏后的安全帧。
2. **新增测试覆盖（`tests/render-dual-pipeline.test.mjs`）**：
   - 硬件编码器探测与失败回退 `libx264` 验证；
   - 纯 `capture-step` 项目走 Skia Fast Track 产出精确 `nb_frames` 与音轨，并与 Chromium 路径做关键帧结构一致性校验；
   - 混合项目（`capture-step` + `code-scene` + `video-clip` + `timelineCuts`）双管线合轨精确总帧数、音画同步与中途取消清理验证；
   - 性能基准脚本（`scripts/bench-render.mjs`）：记录同一 60 秒工程在旧单管线 vs v3 双管线的耗时对比。
