# ClickDemo MCP Server (Claude / Gemini / Cursor / Antigravity)

`mcp/server.mjs` is a 100% local **Model Context Protocol (MCP)** stdio server that gives AI models full 1:1 creative control over your ClickDemo recordings — including **multimodal screenshot vision**, custom cursor styles, motion choreography & speed templates, full subtitle position/size/color controls, floating callout styling, wallpaper/macOS window chrome, single-file HTML export, and Remotion/FFmpeg asset unpacking.

## Quick Setup

Requires **Node.js 20+**. Install the local image renderer once:

```bash
npm ci --prefix mcp
```

Manual redactions are baked into exported images and agent screenshots. The renderer accepts local PNG/JPEG/WebP bytes and never downloads images. The extension and desktop workbench retain zero npm runtime dependencies.

### Claude Desktop (`claude_desktop_config.json`) / Cursor / Antigravity

```json
{
  "mcpServers": {
    "clickdemo": {
      "command": "node",
      "args": ["/ABSOLUTE/PATH/TO/click-demo-ext/mcp/server.mjs", "--dir", "/PATH/TO/YOUR/DEMOS"]
    }
  }
}
```

### Claude Code CLI

```bash
claude mcp add clickdemo -- node /ABSOLUTE/PATH/TO/click-demo-ext/mcp/server.mjs
```

### Gemini CLI (`~/.gemini/settings.json`)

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

## Recommended Workflow

1. Record your product flow with the **ClickDemo** browser extension or **ClickVideo Desktop** on Windows.
2. In Studio, choose **More → Transfer project (.clickdemo.json)** to save `my-demo.clickdemo.json`.
3. Ask Claude / Gemini:
   > *"Inspect `my-demo.clickdemo.json`, look at the screenshots of each step so nothing overlaps, switch to `snappy-saas` motion at `1.2x` speed, use the `neon-cyan` cursor, place bold 18px captions at top-center, write punchy launch callouts + intro/outro title cards, and export `launch-demo.html` (plus unpack Remotion assets into `./remotion-assets`)."*
4. Open `launch-demo.html` immediately — or re-import the updated `my-demo.clickdemo.json` back into Studio to export GIF/MP4!

## Available MCP Tools (18)

| Tool | What it does |
|------|--------------|
| `list_projects` | Discover `.clickdemo.json` bundles and workspace folders (`session.json + frames/`) |
| `inspect_project` | Read compact semantic timeline & full `director` styling config |
| `diagnose_demo` | Analyze a project for OCR pending frames, PII leaks, form-input streaks, pacing outliers, and oversized zoom, returning issues + `suggestedPatch` |
| `get_step_screenshot` | Return the actual step screenshot as a **multimodal image** for AI vision |
| `set_cursor_style` | Choose preset (`macos-dark`, `macos-light`, `neon-cyan`, `minimal-dot`, `ring-pointer`), size (`0.75–1.8×`), fill/stroke/click hex colors, ripple mode, and `springPhysics` / `motionBlur` / `hideIdle` toggles |
| `set_highlight_style` | Configure target highlight box `style` (`halo`, `brackets`, `lift`, `outline`, `none`), accent color, stroke width, padding, corner radius, pulse, and spotlight dimming |
| `set_aspect_ratio` | Set output canvas framing ratio (`auto`, `16:9`, `9:16`, `1:1`, `4:3`) for widescreen, square, or vertical social players |
| `set_motion_preset` | Switch choreography template (`apple-keynote`, `snappy-saas`, `cinematic`, `tutorial-calm`, `punchy-social`), global speed (`0.5–2.0×`), easing, pull-out duration |
| `set_caption_style` | Full subtitle layout: `position` (`bottom-center`, `top-center`, corners, `custom` X/Y%), `fontSize` (`12–28px`), `fontWeight`, `textColor`, `bgColor`, `bgOpacity`, `radius`, `maxWidth`, `animation` |
| `set_callout_style` | Floating callout `style`, `placement` (`auto`, `top`, `bottom`, `left`, `right`), `theme` (`dark-glass`, `light-frosted`, `accent`), `fontSize`, `maxWidth`, `accentColor` |
| `set_backdrop` | Wallpaper preset (`aurora`, `midnight`, `sunset`, `ocean`, `emerald`, `pearl`, `none`), padding, radius, shadow, macOS window chrome, spotlight dimming |
| `set_title_cards` | Enable/edit Intro & Outro promo title cards + CTA link |
| `update_step` | Edit any step's caption, note, callout title/body, step `kind`, highlight toggle, zoom scale, timing, spotlight, or coordinates |
| `reorder_steps` | Move or delete steps cleanly |
| `add_redaction` | Add manual `pixelate`, `blur`, or `solid` redaction boxes |
| `apply_director_patch` | Batch-apply a complete AI Director JSON patch in one call |
| `export_html` | Render a self-contained zero-backend interactive HTML file (including optional `guided: true` click-to-advance Guided Tour mode) |
| `export_remotion_assets` | Unpack `frames/step-XX.webp` + `timeline.json` for Remotion / FFmpeg custom video workflows |
