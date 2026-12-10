# ClickVideo Studio 2.0

React / TypeScript 工作台，通过已鉴权的本机 Engine 读写 v4 工程。包含项目大厅、V1/Z1/V2/T1/A1/A2 时间轴、逐镜脚本、上下文属性、封面工坊、图文导览、分轨 ADR 与导出队列。预览和导出使用同一套 Stage、虚拟片头片尾、非破坏裁切与音频混音。

```powershell
npm ci --prefix packages/engine
npm ci --prefix packages/studio-app
npm run build --prefix packages/studio-app
node packages/engine/bridge/serve.mjs
```

在浏览器打开终端显示的 `http://127.0.0.1:<port>`，粘贴 Engine 的配对码。配对码五分钟内有效；Bearer 凭据保存在当前标签页会话中。默认工程路径由全局 `app-config.json` 提供。

工作台自动保存修改。`Ctrl+Z` / `Ctrl+Shift+Z` 撤销与重做；`Space` 播放；方向键逐帧移动；`Delete` 删除选中的片段。时间轴支持 Ctrl+滚轮缩放、6px 磁吸、场景重排、代码/视频拆分、右边界裁切和手动镜头合并。左右移动按钮为拖动提供键盘替代。

ADR 用独立 MediaRecorder 保存麦克风与摄像头。逐镜模式按 Space 保存并下一镜，R 重录本镜；旧 take 文件保留。连续模式保存整段音视频，已知文稿可做 VAD 对齐，自由口述可选 SenseVoice 或兼容云端 ASR。浏览器媒体导入限制 48MB；录制棚需浏览器设备权限。

验证：

```powershell
npm run build --prefix packages/studio-app
node --test tests/editor-operations.test.mjs tests/studio-bridge.test.mjs
node .e2e/studio-e2e.mjs
```

E2E 使用真实 Chromium、真实 FFmpeg 与模拟音视频设备；截图输出到 `output/playwright/studio/`。Windows 浮动提词器、Engine 进程托管和系统文件拖出在桌面集成模块中接线。
