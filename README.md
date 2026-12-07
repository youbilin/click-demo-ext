# click-demo-ext

> **Open-source, zero-backend Arcade & Supademo alternative inside a Chrome extension.**
> 纯前端零后端交互式产品演示 Chrome 插件（Manifest V3 + IndexedDB）：点击自动缩放、内置 PII 隐私模糊，一键导出零依赖单文件可交互 HTML 与无水印 MP4/GIF。

## 一句话定位

一个完全运行在浏览器本地的交互式产品演示工作室（Chrome MV3 + IndexedDB），彻底替代按人头订阅且把“隐私模糊”和“去水印导出”锁在昂贵付费档的商业演示工具（Arcade / Supademo / Scribe / TangoPro）。

## 解决的痛点

1. **高昂的 SaaS 订阅税与功能阉割**：Arcade / Supademo（$27/人/月）、Scribe（约 $30–40/人/月）等产品普遍将隐私脱敏模糊与无水印独立 HTML 导出锁入高价企业档。
2. **桌面端录屏软件的跨 OS 维护泥潭**：桌面端替代品（如已归档的 `openscreen` 3.4 万★）长期困于 Windows 录屏挂起、macOS 签名权限、Linux Wayland 碎裂与音频驱动兼容问题。
3. **静态截图教程缺乏互动感**：现有开源浏览器插件（如 `mimik` ~800★）偏重静态图文 SOP，缺少类似 Screen Studio 的点击聚焦缩放动效与交互式 HTML 导出演示。

## 技术选型理由

- **100% 纯前端 Chrome Extension (Manifest V3) + Vanilla ES Modules + IndexedDB**：
  - 零服务器、零账号体系、零数据库运维成本；且彻底避开操作系统底层的音视频驱动与系统签名泥潭。
  - 纯原生 ESM 无重型前端构建依赖，在 Chrome 中“加载已解压的扩展程序”即可直接调试，核心动效/脱敏/导出逻辑亦可在 Node.js 下直接跑单元测试。
  - 抗上游大模型厂商收编能力极强（调研评估抗收编 9.5/10，长青度最高）。

## 目录结构说明

```text
click-demo-ext/
├── .env.example                       # 缩放倍率、动画时长与自动模糊开关配置示例
├── .gitignore                         # 忽略打包压缩包与临时文件
├── manifest.json                      # Chrome Manifest V3 清单（activeTab 最小权限）
├── package.json                       # 零依赖 Node 测试与样例导出脚本配置
├── README.md                          # 项目定位、痛点、技术选型与本地使用步骤
├── ROADMAP.md                         # 核心架构、P0/P1/P2 计划、高星增长点与避坑指南
├── docs/
│   ├── ARCHITECTURE.md                # MV3 采集、Service Worker 状态与本地 Studio 架构说明
│   └── PRIVACY.md                     # 最小权限声明与 100% IndexedDB 本地存储保证
├── src/
│   ├── background/
│   │   └── service-worker.js          # MV3 后台协调（chrome.storage.session 状态持久化）
│   ├── content/
│   │   └── recorder.js                # 注入式点击热点采集器（坐标/DPR/DOM 选择器）
│   ├── core/
│   │   ├── storage.js                 # IndexedDB 本地会话读写封装
│   │   ├── pii-redactor.js            # 邮箱与 API Key 正则识别及脱敏掩码
│   │   ├── motion-engine.js           # 点击聚焦缩放关键帧计算引擎
│   │   └── html-exporter.js           # 零外部依赖单文件交互 HTML 导出器
│   ├── popup/
│   │   ├── popup.html                 # 扩展弹窗界面（开始/停止录制、打开 Studio）
│   │   ├── popup.css                  # 弹窗基础样式
│   │   └── popup.js                   # 弹窗控制逻辑
│   └── studio/
│       ├── studio.html                # 本地 Demo 编排工作台界面占位
│       └── studio.js                  # 工作台预览与单文件导出触发器
└── tests/
    └── core.test.js                   # manifest 校验、PII 脱敏、缩放边界与 HTML 导出测试
```

## 本地启动与验证

1. **运行核心引擎与 Manifest 校验测试**（零外部依赖，Node.js >= 20）：
```bash
cd click-demo-ext

# 1. 运行单元测试
node --test tests/core.test.js

# 2. 试运行样例单文件交互 HTML 导出
node src/core/html-exporter.js --sample
```

2. **加载到 Chrome 浏览器预览插件骨架**：
   - 打开 `chrome://extensions/`
   - 开启右上角 **开发者模式（Developer mode）**
   - 点击 **加载已解压的扩展程序（Load unpacked）**，选择本项目的 `click-demo-ext/` 目录即可。
