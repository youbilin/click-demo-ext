# ClickVideo (`click-demo-ext`)

<p align="center">
  <img src="assets/icons/icon-128.png" width="88" height="88" alt="ClickVideo icon" />
</p>

<p align="center">
  <a href="https://github.com/youbilin/click-demo-ext/actions/workflows/ci.yml"><img src="https://github.com/youbilin/click-demo-ext/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-38bdf8.svg" alt="MIT" /></a>
  <img src="https://img.shields.io/badge/Studio-React%2FTS-6366f1.svg" alt="ClickVideo Studio" />
  <img src="https://img.shields.io/badge/MCP-43%20Tools-10b981.svg" alt="MCP 43 Tools" />
  <img src="https://img.shields.io/badge/extension%20%26%20core-0%20deps-34d399.svg" alt="zero dependencies" />
  <a href="https://youbilin.github.io/click-demo-ext/"><img src="https://img.shields.io/badge/live%20demo-GitHub%20Pages-38bdf8.svg" alt="Live demo" /></a>
</p>

<p align="center">
  <strong>AI-Native, 100% Local Product Demo &amp; Tech Video Studio</strong><br />
  <em>Calm-camera screen capture + deterministic code motion scenes + script-first neural TTS &amp; smooth captions + 43-tool MCP Agent co-piloting.</em>
</p>

> **中文简介**：**ClickVideo** 是一款 **100% 本地优先、开源免费** 的产品演示与科技内容视频工作室。项目包含 **零依赖 Chrome MV3 扩展**、**Windows Tauri 原生桌面端**、**React / TypeScript 多轨 Studio**、**确定性渲染与音频引擎**，以及面向 AI Agent 的 **43 工具 MCP 服务**。支持在同一条时间轴里混编实操点击/打字步骤、连续录屏、HTML/Canvas/Three.js 代码动效场景、真人提词配音/摄像头、阿里云百炼 / 微软神经网络配音、丝滑逐词字幕与三明治封面合成。

<p align="center">
  <img src="docs/assets/demo.gif" width="760" alt="ClickVideo product demo preview: multi-track timeline, calm camera, destructive pixel redaction, and code motion scenes" />
  <br />
  <sub>Produced locally by ClickVideo — zero cloud upload, zero watermark, MIT open source.</sub>
</p>

---

## Core Capabilities

| Capability | Highlights |
| --- | --- |
| **Unified Multi-Track Studio** | Mix `capture-step` (clicks + editable typing), `video-clip` (continuous screen recordings), and `code-scene` (HTML/CSS/Canvas 2D/Three.js) on a single `V1 / Z1 / V2 / T1 / A1 / A2` timeline with undoable splits, live waveforms, and atomic local workspace saves. |
| **Calm Camera Choreography** | Eliminates zoom-in / zoom-out motion sickness: deadzone locking keeps focus rock-steady across nearby form actions, smooth panning bridges close targets, and the camera pulls back cleanly on page changes. |
| **Editable Typing & Micro-Frames** | Captures before/after frames + computed input styles across Web (IME-aware) and Windows UIA `ValuePattern`, renders realistic typewriter animations that stay editable after recording, falls back to local `micro-clip` frames on custom-drawn apps/IDEs, and strictly masks passwords & PII. |
| **Deterministic Code Scenes & 10 Visual Skills** | Virtual-clock `init / seek / destroy` runtime with 10 offline presets (`hero-title`, `github-repo-showcase`, `ranking-board`, `code-magic-move`, `terminal-replay`, `metric-counter`, `device-3d-stage`, `split-compare`, `news-editorial`, `outro-cta`) and 4 design themes (`obsidian-glass`, `apple-ceramic`, `editorial-paper`, `cyber-terminal`). |
| **Neural TTS, Smooth Captions & ADR Dubbing** | Bind scripts per scene with incremental cached TTS — supporting **Alibaba Cloud Bailian / DashScope** (`qwen-audio-3.1-tts-flash`, `cosyvoice-v3-flash` with native word timestamps), built-in **Microsoft Edge-TTS**, OpenAI-compatible BYOK APIs, and local custom scripts — paired with smooth karaoke-sweep captions, `-14 LUFS` voice loudness normalization, `-14 dB` BGM auto-ducking, known-script VAD / offline SenseVoice ONNX ASR, and an immutable-take ADR dubbing room. |
| **Sandwich Cover Workshop** | Auto-ranks redacted UI frames and portrait assets, composes procedural/BYOK/agent-delegated backgrounds with 4 magazine templates across `16:9` / `3:4` / `9:16`, and previews at 200px feed scale. |
| **Windows Desktop Native Integration** | Auto-hosts the local Engine process, embeds Studio, provides a capture-excluded invisible teleprompter (`WDA_EXCLUDEFROMCAPTURE`), native UIA typing capture, on-demand FFmpeg `video-clip` capture, and Windows Shell/OLE file drag-out for exports. |
| **Chrome Extension (MV3 · Zero Deps)** | Compact popup (`Smart Steps` / `Presenter`, desktop bridge pairing status, optional webcam/mic strip) and a Shadow DOM Dynamic Island HUD (`Snap / Undo / Pause / Hover / Done`) with one-click push to Desktop Studio. |
| **43-Tool Local MCP Server** | Full co-pilot control for AI coding agents — autonomous Playwright/CDP Web recording (`auto_record_web_flow`), 3-frame deterministic scene preflight, TTS/ASR, cover composition, teleprompter launch, and cancellable 60fps MP4 rendering with live Studio hot reload. |

---

## End-to-End Workflows

1. **Agent-Directed Tech & GitHub Videos** — Fetch repository or product metrics, assemble Visual Skills and custom Canvas/Three.js Code Scenes, synthesize neural narration, compose a cover, and render a deterministic 60fps MP4.
2. **Product Capture + Motion Hybrid** — Record a real walkthrough in the Chrome extension or Windows app, push to ClickVideo Studio, mix in Code Scene intros/comparisons, edit any typed text, and export MP4, offline interactive HTML, or illustrated Markdown.
3. **Autonomous Web Recording** — Hand an Agent a URL (with encrypted login state reuse or local CDP tab takeover) to run `auto_record_web_flow` with mandatory DOM + offline pixel OCR PII redaction and password masking.
4. **Human–AI Relay (ADR Dubbing Room)** — Let an Agent record visuals and draft scene-bound scripts, launch the invisible desktop teleprompter via MCP, and record your own takes with automatic caption alignment and silence cuts.

---

## Live Demos & Comparison

| | |
| --- | --- |
| **[Live demo](https://youbilin.github.io/click-demo-ext/acme-billing-demo.html)** | Interactive walkthrough with camera moves and pixel-level PII redaction |
| **[Gallery](https://youbilin.github.io/click-demo-ext/)** | Published interactive demos |
| [`docs/demos/acme-billing-demo.html`](docs/demos/acme-billing-demo.html) | Self-contained offline HTML (opens from `file://`, zero network requests) |
| [`docs/demos/acme-billing-embed.html`](docs/demos/acme-billing-embed.html) | Lightweight `<iframe />` embed variant |
| [`docs/demos/acme-billing-demo.gif`](docs/demos/acme-billing-demo.gif) | Looping GIF export for READMEs |

| | Commercial SaaS Demo Tools | ClickVideo |
| --- | --- | --- |
| **Price** | ~$27–$40 / seat / month | **$0 (MIT Open Source)** |
| **PII redaction** | Paid tier or CSS overlay | **Always on, destructive pixel rewrite (DOM + offline OCR)** |
| **Code scenes + real UI** | Separate tools | **Unified deterministic multi-track timeline** |
| **Voice & Captions** | Cloud-locked | **Alibaba Bailian / Edge-TTS / BYOK / Local scripts / Human ADR** |
| **AI Agent automation** | Limited / cloud-locked | **43 local MCP tools + live Studio hot reload + undo** |
| **Data residency** | Vendor cloud | **100% local workspace folders / IndexedDB + OS DPAPI vault** |
| **Extension & core deps** | Bundled telemetry / SaaS SDKs | **0 runtime npm dependencies** |

---

## Quick Start

### 1. Windows Desktop App (**ClickVideo Desktop** · Tauri)

```bash
git clone https://github.com/youbilin/click-demo-ext.git
cd click-demo-ext

# Install isolated Engine & Studio dependencies once
npm ci --prefix packages/engine
npm ci --prefix packages/studio-app
npm ci --prefix mcp

# Launch ClickVideo Desktop (auto-hosts Engine & mounts Studio)
node scripts/desktop.mjs dev

# Or build standalone Windows installer / release executable
node scripts/desktop.mjs build
```

See [apps/desktop/README.md](apps/desktop/README.md) and [docs/RELEASE.md](docs/RELEASE.md) for toolchain and signing details.

### 2. Standalone Local Studio + Engine Bridge

```bash
npm --prefix packages/studio-app run build
node packages/engine/bridge/serve.mjs
```

Open the authenticated pairing URL printed in the terminal to use the full React/TS ClickVideo Studio in any modern browser. See [packages/studio-app/README.md](packages/studio-app/README.md) and [packages/engine/README.md](packages/engine/README.md).

### 3. Chrome Extension (MV3 · Zero Dependencies)

```bash
node scripts/build-ext.mjs # builds apps/extension/dist-unpacked/
```

1. Open `chrome://extensions/` and enable **Developer mode**.
2. Click **Load unpacked** and select `apps/extension/dist-unpacked/` (contains the `manifest.json` MV3 bundle with `activeTab`-only permissions — no `<all_urls>` or `host_permissions`).
3. Visit any `http(s)` page, click the toolbar icon (or press <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>R</kbd>), click/type through your flow, and stop recording.
4. Edit directly in the built-in lite Studio or click **Push to Desktop** to continue in ClickVideo Studio.

See [docs/USAGE.md](docs/USAGE.md) and [docs/WORKFLOWS.md](docs/WORKFLOWS.md) for recording workflows, continuation, and partial retakes.

### 4. Connect AI Agents via MCP (43 Tools)

Add `mcp/server.mjs` to your MCP client config (Cursor, Gemini CLI, or any stdio MCP desktop client):

```json
{
  "mcpServers": {
    "clickdemo": {
      "command": "node",
      "args": ["/ABSOLUTE/PATH/TO/click-demo-ext/mcp/server.mjs"]
    }
  }
}
```

Full tool reference and protocol details: [docs/MCP.md](docs/MCP.md).

---

## Studio & Destructive Pixel Redaction

<p align="center"><img src="docs/assets/studio-dark.png" width="100%" alt="ClickVideo Studio multi-track interface" /></p>

Privacy redaction in ClickVideo is **not** a cosmetic CSS filter. Before encoding any frame or export, pixels inside every detected or manual region (emails, API keys, JWTs, bearer tokens, Luhn-validated cards, phone numbers, SSNs, private IPs, and password inputs) are destructively rewritten in `ImageData` / RGBA buffers via multi-pass box blur, mosaic pixelation, or solid fill. Password fields never persist plaintext across the browser extension, Windows UIA `ValuePattern`, or Playwright autonomous recorder.

<p align="center"><img src="docs/assets/redaction.png" width="640" alt="Auto-detected e-mail and API key blurred in the pixels" /></p>

Details and privacy boundaries: [docs/PRIVACY.md](docs/PRIVACY.md).

---

## Architecture & Repository Layout

```text
Chrome Extension (MV3, 0 deps) ──(paired loopback push)──┐
Windows Desktop (Tauri, UIA, OCR, FFmpeg video-clip) ────┼─► Local Engine Bridge (HTTP + WS)
AI Agents (43-tool MCP Server + Playwright recorder) ────┘          │
                                                                    ▼
                                                   ClickVideo Studio (React/TS NLE + Cover + ADR)
                                                                    │
                                                                    ▼
                                     60fps MP4 / GIF / Offline HTML / Illustrated Markdown / Covers
```

| Module | Role |
| --- | --- |
| `packages/core/model.js` | Multi-track project/session/step/region/input model, normalized coordinates, frame reconciliation |
| `packages/core/motion-engine.js` | Calm camera clustering, cubic-bezier & spring easing, cursor spline, playback timeline |
| `packages/core/pii-redactor.js` | 8-category PII detection + destructive pixel redaction |
| `packages/core/storage.js` | IndexedDB / pluggable storage backend (sessions + frames) with in-memory test backend |
| `packages/core/html-exporter.js` | Zero-request self-contained interactive player, guided tour, embed card, gallery & JSON |
| `packages/core/gif-encoder.js` | Pure JS GIF89a encoder (32³ quantizer LUT + LZW) |
| `packages/core/mp4-muxer.js` | WebCodecs H.264 + ISO-BMFF muxer |
| `packages/engine/` | Local Engine HTTP/WS Bridge (`--stdio-ipc`), deterministic Chromium + FFmpeg renderer, 10 Visual Skills, Alibaba Bailian / Edge-TTS / BYOK TTS, SenseVoice / VAD ASR, Cover Workshop, Auto-Recorder, OS DPAPI secret vault |
| `packages/studio-app/` | React + TypeScript ClickVideo Studio multi-track NLE, Cover Workshop, ADR Dubbing Room, Settings Center |
| `packages/studio/` | Zero-dependency lite Studio UI (`adapter.js` isolates extension/desktop host APIs) |
| `apps/extension/src/background/service-worker.js` | MV3 state machine, capture orchestration, pause/undo/result capture, Bridge push |
| `apps/extension/src/content/recorder.js` | Shadow DOM Dynamic Island HUD, click/typing/IME capture, stable selectors, on-screen PII scan |
| `apps/desktop/` | Windows Tauri desktop app: Engine supervisor, embedded Studio, UIA typing/micro-frames, continuous `video-clip` capture, invisible teleprompter, OLE drag-out |
| `mcp/server.mjs` | 43-tool stdio MCP server with cancellable renders and live Bridge hot reload |

Deeper technical docs: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), [docs/UI_DESIGN.md](docs/UI_DESIGN.md), and [docs/MCP.md](docs/MCP.md).

---

## Development & Verification

```bash
node scripts/check.mjs                     # JS parse, MV3 manifest, zero-dep & decoupling checks, secrets scan
node scripts/test.mjs                      # Full Node unit & end-to-end test suite
node scripts/desktop.mjs test --locked     # Rust desktop unit tests (UIA, OCR, Engine IPC, teleprompter, OLE drag, FFmpeg)
npm --prefix packages/studio-app run build # TypeScript strict check + Vite production build
node scripts/build-ext.mjs                 # Assemble unpacked Chrome MV3 bundle
node scripts/export-sample.mjs             # Write dist/sample-demo.html
node scripts/package.mjs                   # Reproducible Chrome Web Store ZIP → dist/
```

Browser end-to-end suites (`.e2e/`):

```bash
cd .e2e && npm i && npx playwright install chromium
node run-e2e.mjs    # Extension capture, redaction & export checks
node bridge-e2e.mjs # Extension popup, Dynamic Island HUD & Bridge push checks
node studio-e2e.mjs # ClickVideo Studio NLE, Cover & ADR workbench checks
```

## Roadmap

See [ROADMAP.md](ROADMAP.md) and the [ClickVideo v3 upgrade plan](docs/v3/ROADMAP.md) for upcoming milestones (including dual-pipeline fast rendering, local Skills/BGM libraries, full Alibaba Cloud Bailian integration, Windows WGC/WASAPI capture & zero-setup installer, and native macOS SwiftUI support).

## License

MIT — see [LICENSE](LICENSE).
