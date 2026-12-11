# ClickVideo v3 M4 技术方案：Windows 硬件采集、零门槛安装包与发版收口

> **目标**：让普通 Windows 用户 **下载安装包双击即用（免装 Node、免装 FFmpeg、免装 Playwright 浏览器）**，同时把桌面连续录屏升级到 **WGC 60fps + WASAPI 系统音频内录**，并完成 GitHub Release 自动发版、Chrome 商店上架准备与历史包名收口。

---

## 1. Windows 硬件级采集深度升级

当前 `apps/desktop/src-tauri/src/video_capture.rs` 使用 GDI 20fps 轮询抓屏且不含系统声音。M4 升级为原生硬件采集管线：

### 1.1 WGC（Windows Graphics Capture）60fps 抓屏

- **模块规划**：新增 `apps/desktop/src-tauri/src/wgc_capture.rs`，在 `Cargo.toml` 启用 `windows` crate 的 `Graphics_Capture`、`Graphics_DirectX_Direct3D11` 与 `Win32_Graphics_Direct3D11` 特性。
- **采集能力**：
  - 支持通过 `IGraphicsCaptureItemInterop::CreateForWindow`（锁定单窗口）与 `CreateForMonitor`（全屏/裁切区域）创建硬件采集会话；
  - 利用 D3D11 纹理帧池（`Direct3D11CaptureFramePool::CreateFreeThreaded`）以稳定 30/60 fps 获取帧，配合 staging texture 读取 BGRA 帧直推 FFmpeg 编码管道（优先硬件编码，失败回退 `libx264`）；
  - **天然优势**：窗口被部分遮挡仍可完整采集目标窗口内容、高 DPI 无模糊、系统级原生排除带 `WDA_EXCLUDEFROMCAPTURE` 属性的 ClickVideo 隐身提词器与悬浮 HUD；
  - **降级兜底**：在不支持 WGC 的老旧环境或窗口句柄受限时，自动回退现有 GDI BitBlt 采集器并在 UI 提示当前采集后端。

### 1.2 WASAPI Loopback 系统音频内录

- **模块规划**：新增 `apps/desktop/src-tauri/src/audio_capture.rs`（基于 `Win32_Media_Audio` `IMMDeviceEnumerator` + `IAudioClient` `AUDCLNT_STREAMFLAGS_LOOPBACK`）。
- **分轨落盘与工程集成**：
  - 录屏前选择器工具栏（`apps/desktop/overlay/selector.{html,css,js}`）增加「内录系统声音」开关（与麦克风开关独立）；
  - 录制时实时采集系统默认输出设备音频，统一重采样为 `48kHz stereo PCM` 写入 `clips/clip_XX_sysaudio.wav`（与视频同源单调时钟打点对齐）；
  - 结束录制写入 Schema v4 `project.json` 时，将系统音作为独立音轨挂入 `tracks.audio.sfx` / 伴音轨（带 `origin: "system-audio"`, `volume: 0.85`, `muted: false`），用户在 Studio 时间轴中可自由静音、调音量或参与人声闪避。

---

## 2. 零门槛 Windows 安装包（下载双击即用）

### 2.1 运行时依赖自包含策略

新用户安装 ClickVideo 后，**无需手工安装 Node.js、FFmpeg 或下载 300MB Playwright 浏览器**：

| 依赖项 | 打包与运行时解析策略 |
| --- | --- |
| **FFmpeg / FFprobe** | 构建脚本（`scripts/prepare-sidecars.mjs`）在打包前拉取并校验固定版本精简静态版 `ffmpeg.exe` + `ffprobe.exe`（仅含 H.264/AAC/WAV/WebP/PNG/Filter 常用编解码，约 25–35 MB），通过 Tauri `bundle.resources` 打入安装目录 `resources/bin/`。 |
| **Node Engine Sidecar** | 打包便携版 `node.exe`（或精简运行时）与预构建的 `packages/engine`（含 `node_modules` 精简裁剪，剔除未用的 Playwright 浏览器二进制、测试与文档）到 `resources/engine/`。 |
| **Chromium DOM 渲染器** | `packages/engine/browser.mjs` 优先探测并直接复用 Windows 10/11 几乎 100% 预装的 **Microsoft Edge（`msedge.exe`）** 或 **Google Chrome（`chrome.exe`）**；仅当两者均不存在时才引导用户一键安装或下载 Chromium。 |
| **Studio 前端** | `scripts/build-desktop-web.mjs` 已将 React/TS `packages/studio-app/dist` 打包进 `apps/desktop/dist-web/studio-app/`，由 Tauri 原生 WebView2 直接加载。 |

### 2.2 路径解析优先级（开发态与安装态统一）

- **`apps/desktop/src-tauri/src/engine.rs`**：
  1. 环境变量 `CLICKVIDEO_NODE_PATH` / `CLICKVIDEO_ENGINE_ENTRY`；
  2. 安装包内置 `resources/bin/node.exe` + `resources/engine/bridge/serve.mjs`；
  3. 开发仓库路径 `packages/engine/bridge/serve.mjs` + 系统 `PATH` 中的 `node`。
- **`apps/desktop/src-tauri/src/video_capture.rs` & `packages/engine/render/media.mjs`**：
  1. 环境变量 `CLICKVIDEO_FFMPEG_PATH` / `CLICKVIDEO_FFPROBE_PATH`；
  2. 安装包内置 `resources/bin/ffmpeg.exe` / `ffprobe.exe`（Engine 启动时由 Rust 宿主通过环境变量注入给 Node 子进程，确保两者永远共用同一份 FFmpeg）；
  3. 系统 `PATH` 中的 `ffmpeg` / `ffprobe`。
- **首启环境自检**：Bridge `/v1/health` 返回 `capabilities: { ffmpeg, browser, hwEncoder, wgc, wasapi }`，Studio 全局设置中直观展示本机硬件加速与依赖就绪状态。

---

## 3. GitHub Actions 自动发版流水线

升级 `.github/workflows/release.yml`：

1. **双触发方式**：保留 `workflow_dispatch`（手动预演），新增 `push: tags: ['v*']` 自动发版；
2. **版本号一致性校验**：构建前强制校验 Git Tag（如 `v3.0.0`）与 `package.json`、`apps/desktop/src-tauri/tauri.conf.json`、`apps/desktop/src-tauri/Cargo.toml`、`apps/extension/manifest.json` 版本号完全一致；
3. **完整构建流水线**：
   - 运行 `node scripts/check.mjs` + `node scripts/test.mjs` + `node scripts/desktop.mjs test --locked`；
   - 执行 `npm ci --prefix packages/engine`、`npm ci --prefix packages/studio-app`、`npm --prefix packages/studio-app run build`；
   - 执行 `node scripts/prepare-sidecars.mjs` 准备并校验 FFmpeg + Engine 资源；
   - 执行 `node scripts/desktop.mjs bundle -- --locked` 生成 NSIS 安装包与更新签名；
   - 执行 `node scripts/package.mjs` 生成可复现的 Chrome 扩展 ZIP；
   - 执行 `node scripts/prepare-release.mjs` 生成 `latest.json`（Tauri 自动更新清单）与 `SHA256SUMS.txt`；
4. **自动发布 GitHub Release**：在 Tag 触发时调用 `softprops/action-gh-release` 上传全部产物（`.exe` 安装包、`.sig`、Chrome 扩展 `.zip`、`latest.json`、`SHA256SUMS.txt`），并自动附带校验说明与安装指引。

---

## 4. Chrome Web Store 上架准备与命名收口

### 4.1 Chrome Web Store 上架清单（新增 `docs/STORE_LISTING.md`）

- **权限最小化声明**：明确仅使用 `activeTab`、`storage`、`scripting`、`unlimitedStorage`，无 `<all_urls>`、无 `host_permissions`、无远端脚本执行；
- **隐私合规说明**：声明 100% 本地录制存储、像素级 PII 脱敏、零遥测与零后台上传，并提供可公开访问的隐私政策链接（托管于 GitHub Pages）；
- **商店展示素材**：准备 `1280×800` 功能截图（扩展弹窗、灵动岛 HUD、自动脱敏效果、一键推送 Studio）与 `440×280` 宣传图；
- **多浏览器兼容预检**：保持扩展零依赖 MV3 结构，确保安装包同时可直接上架 Microsoft Edge Add-ons。

### 4.2 历史 `clickdemo` 标识收口（保持 100% 向后兼容）

| 范围 | M4 调整动作 | 兼容保障 |
| --- | --- | --- |
| `apps/desktop/src-tauri/Cargo.toml` | `name = "clickvideo-desktop"`、`[lib] name = "clickvideo_desktop_lib"` | 同步更新 `src/main.rs` 与 `scripts/desktop.mjs` 引用，并跑通 `cargo test --locked` |
| `scripts/package.mjs` / `prepare-release.mjs` | 产物命名统一为 `clickvideo-extension-<ver>.zip` 与 `ClickVideo_<ver>_x64-setup.exe` | 更新 `tests/release.test.mjs` 断言 |
| 项目导入与工作区扫描 | **保持兼容**：继续支持导入 `.clickdemo.json` 便携包、扫描旧目录 `~/Documents/ClickDemo/` | 确保老用户既有录制工程零损失无缝迁移 |
| MCP Server 名称 | 支持 `clickvideo` 推荐配置键名，文档注明兼容既有 `clickdemo` 配置 | 不破坏已有用户的 MCP 配置文件 |
