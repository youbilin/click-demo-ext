# Using ClickVideo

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
4. Pin the ClickVideo icon to the toolbar

Requirements: Chrome / Edge 116+ (Manifest V3, `OffscreenCanvas` in service
workers, WebCodecs for MP4).

For the Windows app, follow the [desktop quick start](../apps/desktop/README.md).

## 2. Record

1. Open the page you want to explain, in a normal tab.
2. Click the toolbar icon → **Start recording**, or press <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>R</kbd>.
3. A small `ClickVideo · N steps` pill appears bottom-right of the page — that is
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

The top bar holds your project title, Demo/Article view and preferences. Recording and export actions sit in the toolbar below it. Open **Demos** to search projects, archive completed work, select several projects for ZIP backups, or clean unused storage. The library stays beside the canvas in wide windows and opens as a keyboard-accessible sheet in smaller windows.

Use the theme button to cycle through system, light and dark appearance. Windows recording controls use the same saved preference. See [Recording workflows](WORKFLOWS.md) for guided presets, screenshot repair, partial retakes and continued recording, and [Appearance](UI_DESIGN.md) for the shared interface.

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
| More → **Transfer project** | `*.clickdemo.json` | Move an editable project or revision between the extension and Desktop |
| More → **Batch export ZIP** | `*.zip` | Package HTML, MP4, and illustrated Markdown with its images |

Export options in the **More** menu: theme (auto/dark/light), autoplay, captions,
and "verify pixel redaction" (adds the coverage check to the toast).

### Move a project between clients

Choose **More → Transfer project** in the source Studio and **Import project** in the destination Studio. The preview shows the incoming step count and source, plus additions, removals, edits, and order changes when there is a matching local project. Legacy bundles can still be imported as separate projects.

- Use **Update local project** for an incoming revision based on the local version. Studio checkpoints the local version before applying the update.
- Use **Keep in version history** when the same project was edited in both clients. The incoming revision can be restored later from **Versions**.
- Use **Import as a copy** to start a separate project. Use **Versions → Save checkpoint** to capture the current version. Restoring a checkpoint creates a new revision and keeps the version you were working on.
- Use **Append recording** to add steps from a local project, or **Append imported steps** in the import preview. Studio keeps each step’s source and its original screenshot geometry. Reorder the steps in the timeline to interleave the recordings. A project can hold up to 40 steps.

### Reuse styles and export multiple formats

Choose **More → Brand presets** to save Director styling and export options from the current project. Apply a preset in another project or export a preset JSON file and import it in the other client. Each client stores its presets locally.

Choose **More → Batch export ZIP** and select the formats to include. The formats share the same redacted screenshots. Unzip the archive and keep the Markdown file beside its `assets/` folder so the image links resolve. MP4 requires WebCodecs H.264 encoding.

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
