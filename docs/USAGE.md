# Using ClickDemo

The browser extension and Windows desktop app each record, edit, and export independently. Both open the same portable project format.

## 1. Install

```bash
git clone https://github.com/youbilin/click-demo-ext.git
cd click-demo-ext
node scripts/build-ext.mjs
```

1. Open `chrome://extensions/`
2. Turn on **Developer mode** (top right)
3. **Load unpacked** → pick `apps/extension/dist-unpacked/`
4. Pin the ClickDemo icon to the toolbar

Requirements: Chrome / Edge 116+ (Manifest V3, `OffscreenCanvas` in service
workers, WebCodecs for MP4).

For the Windows app, follow the [desktop quick start](../apps/desktop/README.md).

## 2. Record

1. Open the page you want to explain, in a normal tab.
2. Click the toolbar icon → **Start recording**, or press <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>R</kbd>.
3. A small `ClickDemo · N steps` pill appears bottom-right of the page — that is
   the recorder confirming it is live.
4. Click through the flow at normal speed. Each click waits ~220 ms so the page can
   finish re-rendering before the screenshot is taken.
5. Stop with the shortcut or the popup's **Stop** button.

Recording rules of thumb:

- **Do** click the thing you are explaining; do not hover-narrate.
- **Do** keep the browser window at the size you want the demo to look.
- **Don't** click faster than ~8 clicks/second — steps closer than 120 ms apart are
  intentionally dropped so a double-click does not create two steps.
- **Don't** resize the window mid-recording: the camera is normalized per step, but
  the frames will have different aspect ratios.

## 3. Edit in the Studio

Open **Open Studio** from the popup (or `chrome-extension://<id>/src/studio/studio.html`).

| What | How |
| --- | --- |
| Rename | Click the title, type, click away |
| Reorder | Drag a step row, or hover → ↑ / ↓ |
| Duplicate / Delete | Click **Duplicate step** in the inspector, or hover → ✕ |
| Undo / Redo | <kbd>Ctrl</kbd>+<kbd>Z</kbd> / <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Z</kbd> (or toolbar ↶ / ↷) |
| Rewrite a caption or note | Select the step → edit **Caption** / **Note** |
| Reposition hotspot | Switch stage tool to **Hotspot** (<kbd>H</kbd>) and click on the preview |
| Replace screenshot | Click **Replace frame…** or paste an image with <kbd>Ctrl</kbd>+<kbd>V</kbd> |
| Zoom on a step | Drag the **Zoom** slider, click **Auto**, or use + / − above the timeline |
| Change pacing & curve | **Transition / Hold (ms)** in the inspector, and **Motion** in the **More** menu |
| Preview | **Play**, click the progress bar, or <kbd>←</kbd> / <kbd>→</kbd> / <kbd>Space</kbd> |

### Redacting something

Two ways, both end up as real pixel rewrites:

1. **Automatic** — every click runs a visible-text scan. E-mails, keys, tokens,
   card numbers, phone numbers and sensitive input fields become `blur` regions
   automatically (the step gets a red dot in the timeline). Turn it off in the
   popup if you want full control.
2. **Manual** — press <kbd>B</kbd> or click **+ Blur region**, then drag a box over
   anything private on the preview. Pick `pixelate`, `blur` or `solid` from
   **+ Pixelate / + Blur / + Solid** in the inspector. Click an existing box on the
   preview to delete it.

The preview already shows the redacted result, so what you see is what ships.

## 4. Export

| Button | Output | Use it for |
| --- | --- | --- |
| **Export HTML** | `*.html` | Send it, host it, double-click it. Full player with step chips. |
| More → **Embeddable card (HTML)** | `*-embed.html` | `<iframe>` inside a docs site or README |
| More → **Animated GIF** | `*.gif` | Drag straight into a GitHub README |
| More → **MP4 (WebCodecs)** | `*.mp4` | Twitter/X, YouTube, a landing page |
| More → **Session JSON** | `*.json` | Metadata for version control and bug reports |
| More → **Transfer project** | `*.clickdemo.json` | Move an editable copy between the extension and Desktop |

Export options in the **More** menu: theme (auto/dark/light), autoplay, captions,
and "verify pixel redaction" (adds the coverage check to the toast).

### Move a project between clients

Choose **More → Transfer project** in the source Studio and **Import project** in the destination Studio. Each import creates an editable copy with the step order, redacted screenshots, annotations, and settings. Either client can export the edited copy for the return trip.

### Embedding the card

```html
<iframe
  src="https://your.site/demos/onboarding-embed.html"
  title="Onboarding demo"
  width="100%"
  height="480"
  style="border:0;border-radius:12px"
  loading="lazy"
></iframe>
```

For a README, a GIF is still the only format GitHub renders inline:

```md
![Onboarding flow](docs/demos/onboarding.gif)
```

## 5. Keyboard shortcuts

| Where | Keys | Action |
| --- | --- | --- |
| Any page | <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>R</kbd> | Start / stop recording |
| Studio | <kbd>←</kbd> <kbd>→</kbd> | Previous / next step |
| Studio | <kbd>Space</kbd> | Play / pause |
| Studio | <kbd>B</kbd> | Draw a redaction region |
| Studio | <kbd>Esc</kbd> | Cancel the region being drawn |
| Exported HTML | <kbd>←</kbd> <kbd>→</kbd> <kbd>Space</kbd> <kbd>Home</kbd> <kbd>End</kbd> | Navigation |

## 6. Troubleshooting

| Symptom | Cause / fix |
| --- | --- |
| "Chrome blocked injection on this page" | `chrome://`, the Web Store, and other extensions' pages cannot be scripted. Use a normal http(s) page. |
| Steps appear but frames are blank | The tab was in the background, or `captureVisibleTab` hit its rate limit (~2 calls/second). Keep the recorded tab focused. |
| Hotspots look offset | The page changed zoom between the click and the screenshot (e.g. a CSS transition). Re-record that step. |
| Studio shows "worker is not reachable" | The MV3 worker was killed while idle. Reload the extension on `chrome://extensions`. |
| MP4 export says WebCodecs is unavailable | Chrome < 94 or a build without H.264. Use GIF. |
| Export is huge | Fewer steps, or drop the WebP quality in `SET_SETTINGS` (`webpQuality: 0.7`). A 10-step 1440p demo is typically 1–3 MB. |
