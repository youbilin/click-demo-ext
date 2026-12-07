# click-demo-ext

<p align="center">
  <img src="assets/icons/icon-128.png" width="96" height="96" alt="ClickDemo icon" />
</p>

<p align="center">
  <strong>Open-source, zero-backend Arcade &amp; Supademo alternative inside a Chrome extension.</strong><br />
  纯前端零后端交互式产品演示 Chrome 插件（Manifest V3 + IndexedDB）：点击自动缩放、破坏式 PII 像素脱敏，一键导出零依赖单文件可交互 HTML、无水印 GIF / MP4。
</p>

---

## 一句话定位

一个完全运行在浏览器本地的交互式产品演示工作室（Chrome MV3 + IndexedDB），彻底替代按人头订阅、并把“隐私模糊”和“去水印导出”锁进昂贵付费档的商业演示工具（Arcade / Supademo / Scribe / Tango）。

## 解决的痛点

1. **高昂的 SaaS 订阅税与功能阉割**：Arcade / Supademo（约 $27/人/月）、Scribe（约 $30–40/人/月）普遍把隐私脱敏模糊与无水印独立 HTML 导出锁进高价企业档。
2. **桌面端录屏软件的跨 OS 维护泥潭**：桌面端替代品（如已归档的 `openscreen`）长期困于 Windows 录屏挂起、macOS 签名权限、Linux Wayland 碎裂与音频驱动兼容问题。
3. **静态截图教程缺乏互动感**：现有开源浏览器插件（如 `mimik`）偏重静态图文 SOP，缺少 Screen Studio 式的点击聚焦缩放动效与可交互 HTML 导出。

## 技术选型理由

- **100% 纯前端 Chrome Extension (Manifest V3) + Vanilla ES Modules + IndexedDB**
  - 零服务器、零账号体系、零数据库运维成本；彻底避开操作系统底层的音视频驱动与系统签名泥潭。
  - 纯原生 ESM，无构建步骤、无 npm 依赖：在 Chrome 里“加载已解压的扩展程序”即可调试；核心动效 / 脱敏 / 导出逻辑同一套代码也能在 Node.js 下直接跑单元测试。
  - 抗上游大模型厂商收编能力强（调研评估抗收编 9.5/10，长青度最高）。

## 功能

| 能力 | 实现要点 |
| --- | --- |
| 点击录制 | `activeTab` 按需注入 `src/content/recorder.js`，记录归一化坐标、DPR、稳定选择器与隐私扫描结果 |
| 自动缩放动效 | `src/core/motion-engine.js` 计算 camera（`translate + scale`）、贝塞尔光标轨迹、点击涟漪 |
| 破坏式 PII 脱敏 | `src/core/pii-redactor.js` 逐像素重绘（马赛克 / 高斯模糊 / 纯色），源码级不可还原 |
| 单文件交互 HTML | `src/core/html-exporter.js`，内联全部帧与播放器运行时，0 外部请求 |
| 嵌入卡片模式 | 同上的 `mode: 'embed'`，去掉标题/步骤条，可直接塞进 README 或文档站 iframe |
| 无水印 GIF / MP4 | `src/core/gif-encoder.js`（自研 GIF89a LZW 编码）+ `src/core/mp4-muxer.js`（WebCodecs H.264 → ISO-BMFF） |
| 本地工作台 | `src/studio/`：时间轴增删排序、拖拽框选脱敏区、播放/预览、多格式导出 |

## 目录结构

```text
click-demo-ext/
├── .env.example                        # 缩放倍率、动画时长、自动脱敏、WebP 质量等配置示例
├── .gitignore
├── LICENSE                             # MIT
├── manifest.json                       # Chrome Manifest V3（activeTab 最小权限 + Alt+Shift+R）
├── package.json                        # 零依赖 Node 脚本：测试、样例导出、图标生成
├── README.md
├── ROADMAP.md                          # 架构、P0/P1/P2 计划、增长点与避坑指南
├── assets/
│   └── icons/                          # 16/32/48/128 图标 + 商店 128
├── docs/
│   ├── ARCHITECTURE.md                 # 采集 → 存储 → 动效 → 导出的数据流
│   ├── PRIVACY.md                      # 最小权限声明与本地存储保证
│   └── USAGE.md                        # 5 分钟上手与录制最佳实践
├── scripts/
│   ├── make-icons.mjs                  # 零依赖 PNG 图标生成器
│   └── export-sample.mjs               # 用样例会话产出可直接打开的单文件 HTML
├── src/
│   ├── background/
│   │   └── service-worker.js           # MV3 协调：状态机、截帧、脱敏、IndexedDB 落盘
│   ├── content/
│   │   └── recorder.js                 # 注入式点击采集器（经典脚本，无 ESM 依赖）
│   ├── core/
│   │   ├── model.js                    # 会话/步骤/脱敏区的归一化数据模型
│   │   ├── motion-engine.js            # camera 关键帧、缓动、光标轨迹、时间轴
│   │   ├── pii-redactor.js             # 文本识别 + 逐像素破坏式脱敏
│   │   ├── frame-tools.js              # OffscreenCanvas 截帧 → WebP 管线
│   │   ├── storage.js                  # IndexedDB 持久化（含 Node 内存适配器）
│   │   ├── html-exporter.js            # 单文件交互 HTML / 嵌入卡片 / 画廊 / JSON
│   │   ├── gif-encoder.js              # GIF89a 编码器
│   │   └── mp4-muxer.js                # WebCodecs H.264 + MP4 封装
│   ├── popup/
│   │   ├── popup.html · popup.css · popup.js
│   └── studio/
│       ├── studio.html · studio.css · studio.js
└── tests/
    └── core.test.js                    # 32 项：manifest、模型、动效、脱敏、导出、编码器
```

## 本地启动与验证

```bash
# 1) 单元测试（Node.js >= 20，零外部依赖）
node scripts/test.mjs

# 2) 生成样例单文件交互 HTML（输出到 dist/）
node scripts/export-sample.mjs

# 3) 重新生成图标（仅在改设计时）
node scripts/make-icons.mjs
```

在 Chrome 中加载：

1. 打开 `chrome://extensions/`
2. 打开右上角 **开发者模式**
3. **加载已解压的扩展程序** → 选择本仓库根目录
4. 打开任意 http(s) 页面 → 点扩展图标 → **Start recording**（或 <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>R</kbd>）
5. 点几下页面 → 再按一次快捷键停止 → 点 **Open Studio** 做脱敏与导出

## 导出格式

| 目标 | 产物 | 特点 |
| --- | --- | --- |
| 完整 HTML | `*.html` | 单文件、双击即开、支持键盘与热点跳转、可托管到 GitHub Pages |
| 嵌入卡片 | `*-embed.html` | 只留播放器与控制条，适合 `iframe` |
| GIF | `*.gif` | 640px 宽、12fps，直接贴进 README |
| MP4 | `*.mp4` | WebCodecs H.264，无水印 |
| JSON | `*.json` | 会话结构（文本已脱敏），便于版本管理与 issue 复现 |

## 隐私承诺

- 仅申请 `activeTab`，不申请 `<all_urls>` 常驻注入。
- 截图、会话、脱敏结果全部存在本机 IndexedDB，扩展不做任何网络请求。
- 导出的图片是**重绘后**的像素，删掉 DOM 遮罩也拿不到原文（见 `docs/PRIVACY.md`）。

## License

MIT
