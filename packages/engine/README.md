# ClickVideo Engine

Engine dependencies are isolated from the dependency-free core and Chrome extension.
Use Node 20.3 or later, Chromium/Chrome/Edge, and FFmpeg with FFprobe.

Studio 2.0 uses its own React / TypeScript package and requires Node 20.19+ or 22.12+. Install it with `npm ci --prefix packages/studio-app`, build with `npm run build --prefix packages/studio-app`, and start the Bridge below. The Bridge serves the built interface, authenticates project/media requests, and supplies isolated Stage preview capabilities. Project creation follows current global style presets. Every editor mutation requires a revision; file events update the workbench without refreshing.

```powershell
npm ci --prefix packages/engine
node packages/engine/cli.mjs presets
node packages/engine/cli.mjs tts C:\path\to\project
node packages/engine/cli.mjs mix-audio C:\path\to\project
node packages/engine/cli.mjs mux-audio silent.mp4 mix.wav final.mp4
node packages/engine/cli.mjs skills
node packages/engine/cli.mjs add-scene C:\path\to\project hero-title props.json
node packages/engine/cli.mjs keyframes C:\path\to\project
node packages/engine/cli.mjs render C:\path\to\project final.mp4
```

The default provider is the built-in Edge read-aloud WebSocket client. Python is
optional. OpenAI-compatible speech endpoints accept a `baseUrl` ending in `/v1`,
model, voice, speed, instructions, and extra non-credential headers/body fields.
Provider responses must contain a supported audio stream. FFprobe measures the
actual duration before timeline alignment. Native word boundaries are preferred;
otherwise subtitles are explicitly labelled `vad-estimated` or `duration-estimated`.

Configuration lives in `~/.clickvideo/app-config.json`, outside all projects.
Credentials are stored using Windows DPAPI and referenced by `secretRef`. To set
one through the CLI, pass its value on stdin to `set-secret`; never put it in an
argument or a project file. Other platforms can inject an OS vault adapter.

`configure patch.json [configDir]` updates settings with atomic writes and revision
checks. `presets` returns only public settings and credential availability.
Custom TTS executables receive JSON on stdin and return JSON containing `audioPath`,
optional `extension`, and optional millisecond `words`; no shell is involved.

The audio mixer uses two-pass FFmpeg loudness normalization targeting -14 LUFS,
stereo 48 kHz PCM, smooth BGM ducking, and deterministic click/typing/transition
effects. The final MP4 rename is atomic, so cancellation preserves prior exports.

Professional rendering uses the shared `packages/scene-runtime/stage.js` for
capture/typing Canvas, sandboxed code scenes, exact media seeks, webcam overlays,
and active-word captions. Chromium samples every output frame and pipes PNGs to
FFmpeg with encoder backpressure. The finished file is checked for frame count
and audio tracks. The default encoder is `libx264`; the API also accepts NVENC,
QSV and VideoToolbox when those encoders are installed. Title cards are included.

Ten presets and their parameter schemas live in `packages/visual-skills/scenes`.
Custom scene guidance lives in `packages/visual-skills/skills/scene-authoring`.
Runtime libraries and fonts are bundled locally during Engine installation.

Run the repository tests with `node scripts/test.mjs`. Media tests require FFmpeg;
the Windows vault test runs on Windows. External provider latency/availability
depends on the network; cached synthesis makes subsequent edits incremental.
# 封面工坊

`node packages/engine/cli.mjs cover-frames PROJECT` 选择经过像素脱敏的产品帧。
`cover-plan PROJECT` 默认返回 Agent 生图委托；传入 `{ "agentCall": false }` 的 JSON 参数使用配置的兼容接口或本地 procedural 背景。
`cover PROJECT options.json` 合成四套模板，支持 `aspectRatios: ["16:9", "3:4", "9:16"]`，保存原图和 200px 信息流预览。

人像图片以 `portraitImagePath` 导入；首次抠图下载固定版本、SHA-256 校验的 Apache-2.0 MODNet（25.9MB），之后离线使用并缓存透明 PNG。摄像头候选只按图像清晰度/对比度评分，目前未提供人脸朝向或表情检测。

## 自动网页录制

`node packages/engine/cli.mjs record-web PROJECT flow.json` 接受 `{ "url": "https://product.example", "actions": [{ "type": "capture_result" }, { "type": "type", "selector": "#name", "text": "Studio" }, { "type": "click", "selector": "#save" }] }`。
支持 navigate/click/type/wait/scroll/capture_result、2x 截图与本机 CDP 接管。DOM 和本地 Tesseract 像素 OCR 强制脱敏，OCR 模型随独立 Engine 安装，失败时不保存原始截图。密码仅保存掩码与输入时序。
`openAuthBrowser` 返回可视浏览器会话；登录后以 `action: "save"` 保存加密 cookies/localStorage/IndexedDB。Windows 使用当前用户 DPAPI，其他系统需要 OS vault 适配器；登录态不会进入工程和导出。

## 本机桥接与扩展配对

`node packages/engine/bridge/serve.mjs` 启动本机 Engine。可用 `--workspace PATH` 和 `--config-dir PATH` 指定工作区与配置目录。服务只监听 `127.0.0.1`，默认端口被占用时自动回落；`runtime.json` 仅当前用户可读，退出时删除。

将终端中的一次性配对码粘贴到扩展的「连接桌面端」。扩展只在配对时申请可选本机访问权限，获得独立的导入权限令牌；配置中只保存令牌摘要。录完后可单次推送或开启自动推送。接收端再次执行像素 OCR 脱敏，保存 before/after/微帧和可编辑输入。

`bridge/client.mjs` 为本机 MCP 和原生宿主提供鉴权请求。项目写入必须提供 `expectedRevision`；文件监听通过一次性 WebSocket ticket 推送更新。渲染、封面、配音采用可查询和取消的任务队列，设置与提词器接口共用同一用户配置。

React 工作台还提供安全图文/互动预览、FFmpeg 真解码波形、实际混音预听、素材导入和不可变 ADR take。HTML、图文 ZIP、GIF 与全套交付包通过同一可查询任务队列导出；GIF 和 MP4 共用 Stage，封面与导出文件只通过鉴权素材接口访问。浏览器设备录制支持 48MB 以内的独立 microphone/webcam WebM，先无损补齐容器时长再附着到场景。

## 真人字幕与剪除气口

`node packages/engine/cli.mjs transcribe PROJECT options.json` 对 `trackId` 指定的人声轨生成字幕。有稿默认使用零模型 VAD；`provider: "sensevoice-onnx"` 使用固定版本的本地量化 SenseVoice，首次下载校验 SHA-256，原生 CPU 在独立线程识别。无原生词时间戳的响应明确标记为估算。

支持配置的 OpenAI 兼容 `/audio/transcriptions`、`subtitlePath` 的 SRT/VTT、文稿品牌拼写校正和重复短句候选。偏离文稿较大的内容保留并标记复核，不自动插入未说出的词。`removeSilence` 和 `removeRetakes` 显式应用剪除，采用 `director.timelineCuts` 保存源时间区间，统一影响专业视频、字幕和混音，原录音与画面素材不变。
