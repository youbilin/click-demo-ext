# ClickDemo 开发实施路线图（ROADMAP）

## 1. 核心架构与数据流转

ClickDemo 采用 **“Chrome MV3 本地采集 + IndexedDB 零后端持久化 + 客户端动效/脱敏引擎 + 单文件/无水印媒体导出”** 的纯前端架构：

```text
[用户在任意 Web 应用点击操作]
   │
   ▼ (activeTab 按需注入，不申请 <all_urls> 全局监控)
[1. Content Recorder (src/content/recorder.js)]
   │  采集 clientX/Y, devicePixelRatio, DOM 边界框, 可见文本摘要
   ▼
[2. MV3 Service Worker (src/background/service-worker.js)]
   │  状态存入 chrome.storage.session（防 30s 休眠丢失）
   │  调用 captureVisibleTab 抓取高清帧 ──▶ 写入 IndexedDB (src/core/storage.js)
   ▼
[3. Local Demo Studio (src/studio/)]
   ├──▶ [PII 脱敏引擎]  正则自动扫描邮箱/Token + 点选指定 DOM 区域高斯模糊
   ├──▶ [动效引擎]      Screen Studio 风格平滑光标插值 + 点击焦点缩放关键帧
   ▼
[4. 零外部依赖导出器]
   ├──▶ 单文件交互 HTML（可点热点导航，嵌入产品官网 / 文档站 / GitHub Pages）
   └──▶ 无水印 MP4 / GIF（WebCodecs / Canvas 客户端纯本地合成）
```

### 关键模块职责
- **`src/background/service-worker.js`**：负责协调弹窗状态、按需注入 `recorder.js`，并通过 `chrome.storage.session` 保证录制状态跨休眠不丢失。
- **`src/core/pii-redactor.js`**：先在纯文本与热点元数据中拦截邮箱/密钥，再配合 Studio 中的边界框列表为隐私区域叠加不可逆模糊遮罩。
- **`src/core/motion-engine.js`**：根据点击坐标与 `devicePixelRatio` 计算平滑的缩放原点（`transform-origin`）、放大倍率与过渡曲线。
- **`src/core/html-exporter.js`**：将脱敏后的图像帧与交互热点打包为单个零 CDN 依赖的 HTML 文件。

---

## 2. 分阶段实施计划

### P0：最小可用 MVP（Week 1–2，可用闭环）
- **具体任务**：
  1. 在 `service-worker.js` 中接入 `chrome.tabs.captureVisibleTab`，在每次点击前后自动抓帧并连同热点坐标存入 IndexedDB。
  2. 在 `studio.html/studio.js` 中完成步骤时间轴（增删步、修改热点文案气泡）与本地预览播放器。
  3. 完善 `html-exporter.js`，将真实抓拍帧（WebP 压缩）与可点击热点脉冲圈一起打包进单文件 HTML，支持键盘左右键与点击热点跳转。
- **验收标准**：
  - 安装未打包插件后，在任意 SaaS 网页录制 5 步点击操作，打开 Studio 可回放带点击聚焦缩放的交互演示，并导出一份双击即开的独立 HTML 文件。

### P1：核心亮点（Week 3，Screen Studio 质感 + 隐私模糊）
- **具体任务**：
  1. 升级 `motion-engine.js`：增加贝塞尔平滑光标轨迹动画、点击波纹反馈与自定义缩放倍率/时长。
  2. 升级 `pii-redactor.js` 与 Studio 画布：支持自动识别邮箱/API Key/手机号并一键打码，同时支持用户在截图上框选或点选 DOM 元素追加永久高斯模糊（真正像素擦除，而非仅 CSS 遮盖导出原图）。
  3. 增加 **README / 文档站嵌入卡片模式**（支持生成精简预览卡片与自适应 iframe 片段）。
- **验收标准**：
  - 导出的单文件 HTML 内已脱敏区域的原始像素被 Canvas 彻底重绘覆盖，查看源码无法还原被模糊的敏感数据。

### P2：完善与发布（Week 4，MP4/GIF 导出与商店上架）
- **具体任务**：
  1. 基于浏览器原生 Canvas + WebCodecs（或轻量客户端编码器）离线渲染带平滑缩放与光标动画的无水印 MP4 与 GitHub README 友好的 GIF。
  2. 补齐扩展图标集、快捷键（Alt+Shift+R 启停录制）与完整使用文档，上架 Chrome Web Store，并部署纯静态在线示例站（GitHub Pages）。
- **验收标准**：
  - 导出的 GIF 可直接贴入 GitHub README 流畅播放；Chrome Web Store 审核通过且权限说明清晰透明。

---

## 3. 高星增长点与差异化定位

- **长青与抗收编双料冠军**：在量化评估中，本方向“抗上游 AI 厂商收编与长青度”拿下了全场最高的 **9.5/10**——大模型升级不会替 SaaS 团队免费做好交互式点击产品导览，且完全脱离 AI API 依赖。
- **差异化卖点**：
  - 对比 `openscreen`（3.4 万★，2026-10 已归档）：放弃重型桌面端，彻底免除跨 OS 录屏/签名/音频灾难。
  - 对比 `mimik`（~800★，偏静态图文手册）：主打 **Screen Studio 级交互缩放动效 + 可点击热区引导**。
  - 对比商业 SaaS（Arcade / Supademo $27/人/月）：**免费解锁全部 PII 模糊与无水印导出**。
- **病毒式传播飞轮**：
  - **用产品自身做官网 Demo**：使用 ClickDemo 自己录制一段“15 秒制作一份带聚焦缩放和隐私打码的产品演示”并嵌入 GitHub Pages 首屏——每一个用它录制发布新品的独立开发者，都会在传播自己产品时顺带成为 ClickDemo 的分发节点。
  - 推广阵地精准命中 `Product Hunt`、`r/selfhosted`、`r/SideProject`、`Show HN` 与 `V2EX`。

---

## 4. 技术难点与避坑指南

1. **Chrome MV3 Service Worker 30 秒休眠丢失录制状态**：
   - *风险*：如果将 `recording` 状态和步骤暂存在全局变量 `let steps = []`，用户停顿 30 秒看页面时 Worker 休眠重启会导致录制中断。
   - *对策*：所有状态必须读写 `chrome.storage.session` + `IndexedDB`，切忌依赖 Worker 内存全局变量。
2. **高 DPI 屏幕（Retina / Windows 125%–200% 缩放）热点错位**：
   - *风险*：`captureVisibleTab` 返回物理像素截图，而 `event.clientX/Y` 是 CSS 逻辑像素，直接叠加缩放会导致热点偏离按钮。
   - *对策*：在 `recorder.js` 采集坐标时同步记录 `window.devicePixelRatio` 与 `innerWidth/innerHeight`，所有坐标一律归一化为百分比（`0%–100%`）存储与回放。
3. **单文件 HTML 体积膨胀控制**：
   - *风险*：连续录制 15 步全屏 PNG 可能导致导出 HTML 超过 20MB，无法顺利托管或打开卡顿。
   - *对策*：抓帧后立即在客户端 OffscreenCanvas / Canvas 转为高性价比 WebP（质量 `0.82`），对未发生局部变化的静态区域按需降采样，控制 10 步演示在 `1–3MB` 以内。
4. **隐私模糊必须“真破坏原图像素”**：
   - *风险*：若仅在导出 HTML 里叠一层 `backdrop-filter: blur()`，别人打开 DevTools 删掉遮罩就能看见原图敏感信息。
   - *对策*：导出前必须用 Canvas 对模糊框选区域执行像素级马赛克/高斯重绘再编码生成脱敏帧，确保原图数据不进入导出产物。
