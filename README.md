# ClickDemo / ClickVideo — local interactive demos and step-by-step guides

<p align="center">
  <img src="assets/icons/icon-128.png" width="88" height="88" alt="ClickDemo icon" />
</p>

<p align="center">
  <a href="https://github.com/youbilin/click-demo-ext/actions/workflows/ci.yml"><img src="https://github.com/youbilin/click-demo-ext/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-38bdf8.svg" alt="MIT" /></a>
  <img src="https://img.shields.io/badge/manifest-v3-38bdf8.svg" alt="Manifest V3" />
  <img src="https://img.shields.io/badge/dependencies-0-34d399.svg" alt="zero dependencies" />
  <a href="https://youbilin.github.io/click-demo-ext/"><img src="https://img.shields.io/badge/live%20demo-GitHub%20Pages-38bdf8.svg" alt="Live demo" /></a>
</p>

<p align="center">
  <img src="docs/assets/demo.gif" width="720" alt="A demo recorded, redacted and exported by ClickDemo itself" />
  <br />
  <sub>The GIF above was recorded, auto-redacted and exported by ClickDemo — no other tool touched it.</sub>
</p>

**Record a walkthrough and turn it into a clickable demo, a video, or a step-by-step guide.** The browser extension records web pages. ClickVideo Desktop records Windows apps, regions, and displays. Both include Studio for local editing, redaction, and export.

> 浏览器扩展和 Windows 桌面端均可独立录制、编辑和导出。用 `.clickdemo.json` 跨端转移截图、步骤、标注和动效，再继续编辑。

v2 development adds a shared multi-track workspace, editable typing, calmer camera motion, an isolated audio/video Engine, deterministic visual scenes, cover composition and automatic Web recording. The extension can pair with the local Bridge and push recordings into the shared workspace. The [MCP v2 server](docs/MCP.md) exposes 43 tools, including real scene preflight, cached narration, human ASR and cancellable video export. See [Engine commands](packages/engine/README.md) and [verified implementation status](docs/v2/IMPLEMENTATION_STATUS.md).

The [React / TypeScript Studio 2.0](packages/studio-app/README.md) provides a project hub, a six-track editing timeline, live Agent updates with undo, narration scripts, the cover workshop, separate microphone/camera ADR takes, and a queue for MP4, GIF, interactive HTML and article packages. On Windows, ClickVideo Desktop automatically hosts the local Engine process, mounts Studio 2.0 inside the desktop window, adds an invisible capture-excluded teleprompter (`WDA_EXCLUDEFROMCAPTURE`), native UIA typing capture with micro-frame fallback, on-demand continuous screen recording (`video-clip`), and native Explorer OLE drag-out for exported files. The Chrome extension features a 2.0 compact popup and Shadow DOM Dynamic Island HUD while keeping the extension and shared core strictly zero-dependency. macOS native SwiftUI remains planned for Phase 4.

The 1.1.0 upgrade includes production fixes, guided workflows, recording repair, project management and an Apple-inspired interface. See [1.1.0 notes](docs/RELEASE_NOTES_1.1.0.md) and [installer instructions](docs/RELEASE.md).

| Choose | Capture | Local storage |
| --- | --- | --- |
| Browser extension | Web pages and browser interactions | Extension IndexedDB |
| Windows desktop | Application windows, screen regions, and full displays | Workspace folders |
| Both | Export and import a portable project bundle | Each import creates an editable copy |

## See it running

| | |
| --- | --- |
| **[Live demo](https://youbilin.github.io/click-demo-ext/acme-billing-demo.html)** | A real recording: 4 steps, camera moves, auto-redacted e-mail + Stripe key |
| [Gallery](https://youbilin.github.io/click-demo-ext/) | Index of every published demo |
| [`docs/demos/acme-billing-demo.html`](docs/demos/acme-billing-demo.html) | The same single file, in the repo, openable from `file://` |
| [`docs/demos/acme-billing-embed.html`](docs/demos/acme-billing-embed.html) | Embed card variant |
| [`docs/demos/acme-billing-demo.gif`](docs/demos/acme-billing-demo.gif) | The GIF export |

## Why this exists

| | Arcade / Supademo | Scribe / Tango | ClickDemo |
| --- | --- | --- | --- |
| Price | ~$27 / seat / month | ~$30–40 / seat / month | **$0** |
| PII blur | paid tier | paid tier | **always on, pixel-level** |
| Watermark-free export | paid tier | paid tier | **yes** |
| Single-file HTML you can host yourself | no | no | **yes** |
| Where the screenshots live | their cloud | their cloud | **local IndexedDB or desktop workspace** |
| Runtime dependencies | SaaS | SaaS | **0 npm runtime dependencies** |

## What it does

| Capability | How it works |
| --- | --- |
| **Click recording** | `activeTab` injection of a small content script — no `<all_urls>`, no always-on capture |
| **Camera moves** | Each click becomes a `translate + scale` keyframe with a cubic-bezier curve and a spline cursor trail |
| **Pixel-level redaction** | 8 PII categories detected in text *and input values*, then mosaic / blur / solid fill **rewritten into the pixels** before encoding |
| **Single-file HTML** | Frames inlined as `data:` URLs, player inlined as code, 0 network requests, opens from `file://` |
| **Embed card** | `mode: 'embed'` drops the chrome for an `<iframe>` in your docs |
| **GIF** | Hand-written GIF89a encoder (palette + LZW), 640 px, loops forever, drops straight into a README |
| **MP4** | WebCodecs H.264 muxed into an ISO-BMFF container by ~200 lines of array math |
| **Timeline editing** | Reorder, delete, rewrite captions, tune zoom and pacing, drag new redaction boxes |
| **Telemetry** | none. Optional desktop transfer uses a paired loopback connection. |

## Quick start

### Windows Desktop App (**ClickVideo** · Tauri v2)

Record **any Windows application, screen region, or full display** — with Windows UI Automation, offline Windows OCR PII blur, non-destructive vector annotations, Light/Dark Studio, and **Blog Trio** export (Markdown + assets folder, one-click rich article copy for WeChat/Zhihu/Juejin/Notion, vertical long guide PNG):

```bash
git clone https://github.com/youbilin/click-demo-ext.git
cd click-demo-ext
node scripts/desktop.mjs dev   # launch ClickVideo Desktop locally
node scripts/desktop.mjs build # build standalone Windows release .exe
```

See [apps/desktop/README.md](apps/desktop/README.md) for details.

### Chrome Extension (MV3)

```bash
node scripts/test.mjs          # unit tests, zero dependencies
node scripts/export-sample.mjs # writes dist/sample-demo.html (open it directly)
```

Load it:

1. `node scripts/build-ext.mjs` → builds `apps/extension/dist-unpacked/`
2. `chrome://extensions/` → enable **Developer mode**
3. **Load unpacked** → pick `apps/extension/dist-unpacked/`
4. Open any http(s) page → click the toolbar icon → **Start recording** (or <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>R</kbd>)
5. Click through the flow → press the shortcut again to stop
6. **Open Studio** to blur anything private and export

Full walkthrough and troubleshooting: [docs/USAGE.md](docs/USAGE.md).

## Editing in the Studio

<p align="center"><img src="docs/assets/studio.png" width="100%" alt="ClickDemo Studio" /></p>

- **Timeline** — every click with its caption, duration, detected PII types and region count
- **Preview** — the same camera math as the exported player, with redaction applied live
- **Drag to redact** — press <kbd>B</kbd> or hit **+ Blur region**, then drag a box; pick pixelate / blur / solid
- **Inspector** — caption, note, zoom, duration, and a list of regions you can delete individually
- **Exports** — HTML · embed card · GIF · MP4 · session JSON, each with a size/proof toast

Studio, the desktop app, popup and recording controls share an Apple-inspired light/dark appearance with system typography, translucent navigation and reduced-motion support. The library supports search, archive, safe bulk backups and unused-image cleanup. Guided workflows, continued recording and partial retakes are described in [Recording workflows](docs/WORKFLOWS.md); interface details are in [Appearance](docs/UI_DESIGN.md).

## The redaction is not cosmetic

Most tools draw `backdrop-filter: blur(12px)` over the screenshot. Open DevTools, delete the element, and the account number is back — it was always in the file.

ClickDemo rewrites the frame's `ImageData` *before* encoding: a separable two-pass box blur whose radius scales with the region, or a mosaic average, or a solid fill. The exported bytes never contained the private pixels.

<p align="center"><img src="docs/assets/redaction.png" width="640" alt="Auto-detected e-mail and API key, blurred in the pixels" /></p>

That screenshot is the Studio preview of a real recording: the e-mail field and the Stripe key were found automatically, and both boxes show the *rewritten* pixels — not an overlay.

The Studio proves it after every export ("74% of redacted pixels rewritten"), and the test-suite asserts the property directly — a source with row contrast 228 must come out below 40:

```js
// tests/core.test.js
const before = makeTextImage(240, 60);
applyRedactions(before, [{ x: 8/240, y: 10/60, w: 224/240, h: 36/60, mode: 'blur' }]);
assert.ok(maxRowContrast(before, interior) < 40); // text edges are gone
```

Detected automatically: e-mails, Stripe/GitHub/AWS/Google keys (both `sk-live_` and `sk_live_` spellings), JWTs, bearer tokens, card numbers, phone numbers, SSN-shaped numbers, IPv4 addresses, plus the full box of any password / e-mail / tel / `cc-*` input on screen at click time — including values typed into inputs, which a text-node walk cannot see.

Details and limits: [docs/PRIVACY.md](docs/PRIVACY.md).

## Exports

| Format | Size (4-step 1280×800 demo) | Use it for |
| --- | --- | --- |
| Single-file HTML | ~165 KB | Send it, host it, double-click it |
| Embed card | ~165 KB | `<iframe>` inside your docs |
| GIF (640 px, 10 s) | ~830 KB | GitHub README |
| MP4 (1280×800, 30 fps) | ~2.4 MB | Social, landing pages |
| Session JSON | few KB | Version control, bug reports |
| Project bundle | Varies with screenshots | Continue editing on either client |

```md
![Onboarding flow](docs/demos/onboarding.gif)
```

```html
<iframe src="https://your.site/demos/onboarding-embed.html" width="100%" height="480"
        style="border:0;border-radius:12px" loading="lazy" title="Onboarding demo"></iframe>
```

## Transfer projects between clients

In the source Studio, choose **More → Transfer project (.clickdemo.json)**. Open **Import project** in the other client to preview the changes. The bundle carries a project ID and revision along with its redacted screenshots, step order, captions, annotations, and Director settings. Both clients can import a new project, apply a newer version, or save an independently edited version to local history. Use **Versions** to create and restore checkpoints.

Use **Append recording** to combine browser and Windows steps in one timeline. The original step source, screenshot dimensions, click targets, and annotations travel with each step.

Use **More → Brand presets** to save and transfer reusable styling and export options. **Batch export ZIP** packages your choice of interactive HTML, MP4, and illustrated Markdown in one file after a shared redaction pass.

## Architecture

```text
Browser extension → tab capture and DOM redaction → IndexedDB
Windows desktop   → desktop capture and offline OCR → workspace folders
                                      ↓
                                Shared Studio
                                      ↓
             HTML / GIF / MP4 / guides / .clickdemo.json project bundle
```

| Module | Role |
| --- | --- |
| `packages/core/model.js` | session/step/region/annotation/multi-track model (Schema v4, v3 backwards compatible), normalized coordinates, frame reconciliation |
| `packages/core/motion-engine.js` | calm camera clustering, easing, cursor spline, playback timeline |
| `packages/core/pii-redactor.js` | PII detection + destructive pixel redaction |
| `packages/core/storage.js` | IndexedDB / pluggable storage backend (sessions + frames) with an in-memory test backend |
| `packages/core/html-exporter.js` | single-file player, embed card, gallery, JSON |
| `packages/core/gif-encoder.js` | GIF89a: palette, 32³ quantizer LUT, LZW writer |
| `packages/core/mp4-muxer.js` | AVC level selection, ISO-BMFF muxer, WebCodecs renderer |
| `packages/engine/` | local Engine HTTP/WebSocket Bridge, deterministic scene renderer, Visual Skills, TTS/ASR/Cover/Auto-Recorder |
| `packages/studio-app/` | React + TypeScript Studio 2.0 multi-track NLE, Cover Workshop, ADR Dubbing Room |
| `packages/studio/` | zero-dependency lite Studio UI (`adapter.js` isolates extension/desktop host APIs) |
| `apps/extension/src/background/service-worker.js` | MV3 state machine, capture orchestration, pause/undo/result capture, Bridge push |
| `apps/extension/src/content/recorder.js` | Dynamic Island HUD, click/typing/IME capture, stable selectors, on-screen PII scan |
| `apps/desktop/` | Windows Tauri v2 desktop app: Engine supervisor, Studio 2.0 mount, UIA typing/micro-frames, continuous `video-clip` capture, invisible teleprompter, OLE drag-out |

Deeper write-up, including the coordinate model and why `innerHeight` lies: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Development

```bash
node scripts/test.mjs      # unit tests (Node 20+, zero deps)
node scripts/check.mjs     # manifest, permissions, platform decoupling, stray secrets, docs
node scripts/build-ext.mjs # assemble unpacked Chrome MV3 bundle → apps/extension/dist-unpacked/
node scripts/make-icons.mjs
node scripts/export-sample.mjs
node scripts/package.mjs   # reproducible Web Store zip → dist/

cd .e2e && npm i && npx playwright install chromium && node run-e2e.mjs
```

The Chromium harness exercises capture, redaction, HTML/GIF/MP4 export, playback, and project transfer. The Windows harness exercises capture, undo, OCR, export, and import against the built desktop app.

CI runs Node and Rust tests, browser and desktop end-to-end checks, and validates the extension ZIP.

## Roadmap

See [ROADMAP.md](ROADMAP.md) for the two-client roadmap and implementation history.

## License

MIT — see [LICENSE](LICENSE).
