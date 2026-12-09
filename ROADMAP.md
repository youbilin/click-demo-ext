# ClickDemo 开发实施路线图（ROADMAP）

浏览器扩展负责网页录制，ClickVideo Desktop 负责 Windows 窗口、区域和屏幕录制。两端都自带 Studio，可以独立录制、编辑、脱敏和导出。通过 `.clickdemo.json` 双向交接项目，每次导入创建一份独立副本。

## 下一阶段建议

1. **项目交接与恢复**。增加稳定的跨端项目标识、导入预览和版本历史。导入时可创建副本或更新本地版本。双端从同一版本各自修改时，导入应展示两个版本并保留原有编辑。重复导入同一版本时应提示已导入。旧项目包仍可作为副本导入。
2. **混合录制**。允许把另一项目的步骤追加到当前项目。先覆盖「网页操作 → Windows 应用操作 → 网页验证」场景，保留步骤来源、截图尺寸和标注。
3. **批量交付**。提供可保存的品牌与导出预设，一次生成交互 HTML、视频和图文稿，共用导出前的脱敏检查。

以下是浏览器扩展的首期实施记录。

> 状态约定：**✅ 已完成** · **🚧 进行中** · **⏳ 计划中**

## 1. 核心架构与数据流转

浏览器扩展使用 Chrome MV3 采集并写入 IndexedDB。Windows 桌面端使用 Tauri 调用原生录制与 OCR，将项目保存在本地工作区。两端共用 Studio、项目文件格式和导出逻辑。下图记录浏览器扩展的首期数据流。

```text
[用户在任意 Web 应用点击操作]
   │
   ▼ (activeTab 按需注入，不申请 <all_urls> 全局监控)
[1. Content Recorder (src/content/recorder.js)]
   │  采集 clientX/Y, devicePixelRatio, DOM 边界框, 可见文本摘要, 屏上 PII 矩形
   ▼
[2. MV3 Service Worker (src/background/service-worker.js)]
   │  状态存入 chrome.storage.session（防 30s 休眠丢失）
   │  调用 captureVisibleTab 抓取高清帧
   │  → OffscreenCanvas 逐像素脱敏 → WebP 0.82 ──▶ 写入 IndexedDB (src/core/storage.js)
   ▼
[3. Local Demo Studio (src/studio/)]
   ├──▶ [PII 脱敏引擎]  文本+输入框自动识别 + 拖拽框选，逐像素重绘
   ├──▶ [动效引擎]      贝塞尔相机关键帧 + 三次样条光标轨迹 + 点击涟漪
   ▼
[4. 零外部依赖导出器]
   ├──▶ 单文件交互 HTML（可点热点导航，嵌入官网 / 文档站 / GitHub Pages）
   ├──▶ 嵌入卡片 HTML（iframe，去壳）
   ├──▶ 无水印 GIF（自研 GIF89a 编码器 / Canvas 纯本地合成）
   └──▶ 无水印 MP4（WebCodecs H.264 + 自研 ISO-BMFF 封装）
```

### 关键模块职责

- **`src/background/service-worker.js`**：协调弹窗状态、按需注入 `recorder.js`，通过 `chrome.storage.session` 保证录制状态跨休眠不丢失；每步抓帧后调用 `reconcileStepToFrame` 用真实帧尺寸校正归一化坐标。
- **`src/core/pii-redactor.js`**：先在纯文本与输入框值中拦截邮箱/密钥，再用分离式两遍箱式模糊、马赛克或纯色填充**重写像素**。
- **`src/core/motion-engine.js`**：计算 camera（`translate + scale`）、缓动曲线、光标样条与整条播放时间轴。
- **`src/core/html-exporter.js`**：把脱敏后的帧与播放器运行时内联为单个零 CDN 依赖的 HTML 文件。

---

## 2. 分阶段实施计划

### P0：最小可用 MVP ✅

- **已完成**：
  1. `service-worker.js` 接入 `chrome.tabs.captureVisibleTab`，每次点击抓帧、脱敏、压缩为 WebP 并连同热点坐标存入 IndexedDB。
  2. `studio.html/studio.js` 完成步骤时间轴（增删步、排序、修改热点文案、调整缩放/时长）与本地预览播放器。
  3. `html-exporter.js` 将真实抓拍帧与可点击热点一起打包进单文件 HTML，支持键盘方向键、Home/End、空格与步骤 chip 跳转。
- **验收**：安装未打包插件后录制多步点击，Studio 可回放带聚焦缩放的交互演示，并导出一份双击即开的独立 HTML。**已通过 `.e2e/run-e2e.mjs` 在真实 Chromium 中验证。**

### P1：核心亮点 ✅

- **已完成**：
  1. `motion-engine.js`：三次贝塞尔缓动、光标样条轨迹、点击涟漪、可调缩放倍率与时长。
  2. `pii-redactor.js` + Studio 画布：自动识别邮箱/API Key/手机号/卡号/JWT/私网 IP，并支持在预览上拖拽框选追加马赛克/模糊/纯色；**导出前用 Canvas 像素级重写**，而非 CSS 遮盖。
  3. **嵌入卡片模式**：`exportInteractiveHtml(..., { mode: 'embed' })`，去掉标题与步骤条，适合 iframe。
- **验收**：导出 HTML 内已脱敏区域的原始像素被彻底覆盖。测试断言：源图行对比度 228 → 处理后 < 40；`redactionCoverage` 覆盖率 > 50%。

### P2：完善与发布 🚧

- **已完成**：
  1. 无水印 GIF（自研 GIF89a：固定调色板 + 32³ 最近色 LUT + 4×4 Bayer 抖动 + LZW）与无水印 MP4（WebCodecs + 自研 ISO-BMFF，按分辨率自动选 AVC level，修正 `tkhd` 时长刻度）。
  2. GIF / MP4 质量预设（`Compact` / `Balanced` / `High`）、5 种动效曲线选择、Studio 撤销/重做、拖拽排序、热区重定位、替换/粘贴帧、可便携导入导出的项目包（`.clickdemo.json`）以及一键复制 `<iframe>` / README Markdown 代码。
  3. 导出单文件 HTML 内置真正与相机缩放同步的**可点击热点（`.cd-hotspot`）**、步骤备注展示、进度条拖拽跳转、全屏播放与彻底去页脚无水印开关。
  4. 图标集（零依赖 PNG 生成器）、`Alt+Shift+R` 快捷键、完整使用文档。
  5. GitHub Actions CI（Node 20/22/24 单测 + xvfb 下的真实浏览器 E2E + 商店 zip 校验）与 GitHub Pages 示例站。
- **⏳ 待办**：
  1. 上架 Chrome Web Store（zip 已可用：`node scripts/package.mjs`）。
  2. Firefox / Edge 构建（需替换 `chrome.*` 命名空间并调整 MV3 后台模型）。
  3. 继续补齐中英文提示和帮助文档。Studio 已支持中英文界面切换。
- **验收**：导出的 GIF 可直接贴入 GitHub README 流畅播放；商店审核通过且权限说明清晰透明。**前者已验证（120 帧、10.0s、830KB，Pillow 解码确认 78 帧互不相同）。**

---

## 3. 高星增长点与差异化定位

- **长青与抗收编**：大模型升级不会替 SaaS 团队免费做好交互式点击产品导览，且完全脱离 AI API 依赖。
- **差异化卖点**：
  - 浏览器扩展适合网页操作，Windows 桌面端适合应用窗口、区域和整屏。用户可选装任一端，也可在两端接力编辑同一项目的副本。
  - 对比 `mimik`（~800★，偏静态图文手册）：主打 **Screen Studio 级交互缩放动效 + 可点击热区引导**。
  - 对比商业 SaaS（Arcade / Supademo $27/人/月）：**免费解锁全部 PII 模糊与无水印导出**。
- **病毒式传播飞轮**：
  - **用产品自身做官网 Demo**：本仓库的 README 首图就是 ClickDemo 自己录制、脱敏、导出、再用 Pillow 转成的 GIF——每一个用它录制发布新品的独立开发者，都会在传播自己产品时顺带成为 ClickDemo 的分发节点。
  - 推广阵地精准命中 `Product Hunt`、`r/selfhosted`、`r/SideProject`、`Show HN` 与 `V2EX`。

---

## 4. 技术难点与避坑指南（含实战结论）

1. **MV3 Service Worker 30 秒休眠丢失录制状态** ✅
   - *风险*：把 `recording` 状态和步骤暂存在 `let steps = []`，用户停顿 30 秒看页面时 Worker 休眠重启会导致录制中断。
   - *对策*：所有状态读写 `chrome.storage.session` + IndexedDB，不依赖 Worker 内存全局变量。**已实现并有测试覆盖。**

2. **高 DPI 屏幕（Retina / Windows 125%–200%）热点错位** ✅
   - *风险*：`captureVisibleTab` 返回物理像素截图，`event.clientX/Y` 是 CSS 逻辑像素。
   - *对策*：坐标一律归一化为 `0..1`。**实战补充**：`window.innerHeight` 与实际抓帧高度可能相差 16px（滚动条/浏览器 chrome 取整），因此抓帧后必须用 `frameWidth / viewportWidth` 推出缩放比再校正 Y 轴（`reconcileStepToFrame`）。已在 DPR 1、1.5、2 三档实测通过。

3. **单文件 HTML 体积膨胀控制** ✅
   - *对策*：抓帧后立即用 OffscreenCanvas 转 WebP（质量 0.82），4 步 1280×800 演示导出约 165 KB；10 步典型 1–3 MB。

4. **隐私模糊必须「真破坏原图像素」** ✅
   - *风险*：只叠一层 `backdrop-filter: blur()`，删掉遮罩就能看见原图。
   - *对策*：导出前用 Canvas 对框选区域执行像素级重绘再编码。
   - *实战教训*：第一版 `blurRegion` 把邻域采样 clamp 在矩形内部，导致 40px 高的框配 10px 半径时几乎只平均自己，**文字仍然可读**。修正为「采样可越界 + 半径随框高缩放 + 分离式两遍模糊」，并新增回归测试断言行对比度必须塌陷。

5. **WebCodecs 的 AVC level 限制** ✅
   - *风险*：写死 `avc1.42001f`（Level 3.1）在 1280×800 下直接抛错——1,024,000 像素超过 921,600 的宏块上限。
   - *对策*：`chooseAvcLevel()` 按分辨率遍历等级表选最低可行 level，并用 `VideoEncoder.isConfigSupported` 兜底降级。

6. **`Buffer` 在浏览器里不存在** ✅
   - *风险*：`estimateExportSize` 用了 `Buffer.byteLength`，Studio（页面上下文）里直接抛 `Buffer is not defined`。
   - *对策*：改用 `TextEncoder`，Node 与浏览器同源。
