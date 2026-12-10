# ClickVideo Architecture

## 1. Data flow

```text
[Any web app in Chrome]
   │  (activeTab, injected on demand — no <all_urls>)
   ▼
[Content recorder]  apps/extension/src/content/recorder.js
   │  click (x, y) + viewport + DPR + stable selector + PII rects
   ▼
[Service worker]    apps/extension/src/background/service-worker.js
   │  state machine in chrome.storage.session (survives the 30 s idle kill)
   │  chrome.tabs.captureVisibleTab → OffscreenCanvas → destructive redaction
   │  → WebP 0.82 → IndexedDB (sessions + frames stores)
   ▼
[Studio]            packages/studio/ (via adapter.js)
   ├─ timeline edit (add / reorder / delete / caption / zoom / duration)
   ├─ drag-to-redact (pixelate · blur · solid)
   └─ export
        ├─ single-file interactive HTML  (core/html-exporter.js)
        ├─ embeddable card HTML          (same exporter, mode: 'embed')
        ├─ animated GIF                  (core/gif-encoder.js)
        ├─ MP4                           (core/mp4-muxer.js + WebCodecs)
        └─ session JSON                  (text already redacted)
```

## 2. Module responsibilities

| Module | Responsibility | Pure? |
| --- | --- | --- |
| `packages/core/model.js` | Session/step/region/annotation model (schema v3), normalization, CRUD, `MAX_STEPS` guard | ✅ |
| `packages/core/motion-engine.js` | Camera math, cubic-bezier easing, cursor spline, playback timeline | ✅ |
| `packages/core/pii-redactor.js` | Regex PII detection + pixel-level redaction on `{data,width,height}` | ✅ |
| `packages/core/storage.js` | IndexedDB / pluggable custom backend + in-memory test backend + base64 helpers | ✅ |
| `packages/core/html-exporter.js` | Self-contained HTML, embed card, gallery, JSON, size report | ✅ |
| `packages/core/gif-encoder.js` | GIF89a: fixed palette, 32³ LUT quantizer, LZW writer | ✅ |
| `packages/core/mp4-muxer.js` | ISO-BMFF muxer + `renderMp4` (WebCodecs) + shared frame painter | mostly ✅ |
| `packages/core/frame-tools.js` | Frame decoding, destructive redaction, WebP canvas pipeline | browser |
| `packages/studio/adapter.js` | Host abstraction (`chrome-extension`, standalone `web`, desktop bridge) | browser |
| `packages/studio/studio.js` | Workbench UI, canvas preview, export orchestration | browser |
| `apps/extension/src/background/service-worker.js` | State machine, capture orchestration, message API | browser |
| `apps/extension/src/content/recorder.js` | Click/Enter capture, selector building, visible-PII scanning | browser |

"Pure" means it runs unchanged under Node.js, which is why 32 of the tests can run
with `node scripts/test.mjs` and zero dependencies.

## 3. Coordinate model

Every click is stored twice:

- **raw** `x`, `y` in CSS pixels — used by the inspector and for debugging;
- **normalized** `nx`, `ny` in `0..1` — the single source of truth for rendering.

`captureVisibleTab` returns *physical* pixels while `event.clientX` is in *CSS*
pixels, so the two only agree at DPR = 1. Storing normalized fractions removes the
entire class of High-DPI hotspot drift described in ROADMAP §4.2.

## 4. Camera model

A scene's camera is `translate(tx, ty) scale(s)` with `transform-origin: 0 0` over
a box that fills the stage. For a focus at fraction `fx`:

```text
tx = clamp(0.5 - s * fx, 1 - s, 0)
```

The clamp keeps the screenshot glued to the stage edges so a click near a corner
never reveals empty background. Because everything is a fraction, the same numbers
drive the 360 px embed card and a 1600 px MP4 render.

## 5. Redaction

Two independent layers:

1. **Text** — `detectPiiMatches` runs on step labels, notes, page titles and the
   recorder's snippets before anything is persisted.
2. **Pixels** — `applyRedactions` rewrites the RGBA buffer of the captured frame.
   The redaction is applied *before* the WebP encode, so the encoded frame simply
   does not contain the original pixels. Re-opening the export and deleting a DOM
   overlay cannot restore them (ROADMAP §4.4).

`redactionCoverage()` returns `{ total, changed, ratio }`, and the Studio surfaces
that number in the export toast — a visible proof the rewrite really happened.

## 6. State machine (MV3)

```text
idle ──START_RECORDING──▶ recording ──STOP_RECORDING──▶ idle
          │                    │
          │                    ├─ RECORD_STEP → capture frame → persist
          │                    └─ tab closed / navigated → auto stop
          └─ session row created immediately, so a worker restart loses nothing
```

All mutable state lives in `chrome.storage.session`; the worker never keeps
`let steps = []` in module scope, which is the single most common MV3 recording bug.

## 7. Export formats

| Format | Writer | Notes |
| --- | --- | --- |
| HTML | `exportInteractiveHtml` | Frames inlined as `data:` URLs, runtime inlined as a stringified function, JSON payload escaped (`<`, `>`, U+2028/9) so it cannot break out of `<script>`. |
| HTML (embed) | same, `mode: 'embed'` | Header/chips/footer markup omitted entirely, controls float over the stage. |
| GIF | `GifEncoder` | 216-colour web-safe cube + 40-step grey ramp; one nearest-colour LUT computed once and shared by every frame. |
| MP4 | `muxMp4` | `ftyp` → `mdat` → `moov`, single video track, `avcC` taken verbatim from WebCodecs. |

## 8. Testing strategy

`tests/core.test.js` covers:

- manifest shape and a no-broad-permissions assertion;
- coordinate round-trips and CRUD limits;
- easing monotonicity, camera clamping, trail bounds, timeline ordering;
- PII detection for 8 categories, overlap resolution, deep redaction;
- pixel redaction: coverage ratio, untouched-outside guarantee, mode mixing;
- storage round-trip through the in-memory backend;
- exporter: self-containment, XSS escaping, frame inlining, embed size delta;
- GIF byte layout and MP4 box order/mdat contents.
