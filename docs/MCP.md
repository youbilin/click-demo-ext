# ClickVideo MCP Server v2 (Codex / Claude / Gemini / Cursor)

`mcp/server.mjs` provides 43 local **Model Context Protocol (MCP)** tools: the original 18 recording/editor tools and 25 v2 tools for script-first video production. It reads Schema v4 workspaces, legacy `session.json` folders and portable bundles. v4 writes use optimistic revisions, atomic replacement and immutable history/media.

## Quick Setup

Requires **Node.js 20.3+**. Install the image renderer and isolated Engine once:

```bash
npm ci --prefix mcp
npm ci --prefix packages/engine
```

FFmpeg/FFprobe and local Chrome/Edge (or Engine's Playwright Chromium) are required for professional video rendering. Manual redactions are baked into exported images and agent screenshots. The root package and extension retain zero third-party dependencies.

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

1. Record your product flow with the **ClickVideo** browser extension or **ClickVideo Desktop** on Windows.
2. In Studio, choose **More → Transfer project (.clickdemo.json)** to save `my-demo.clickdemo.json`.
3. Ask Claude / Gemini:
   > *"Inspect `my-demo.clickdemo.json`, look at the screenshots of each step so nothing overlaps, switch to `snappy-saas` motion at `1.2x` speed, use the `neon-cyan` cursor, place bold 18px captions at top-center, write punchy launch callouts + intro/outro title cards, and export `launch-demo.html` (plus unpack Remotion assets into `./remotion-assets`)."*
4. Open `launch-demo.html` immediately — or re-import the updated `my-demo.clickdemo.json` back into Studio to export GIF/MP4!

## Original tools (18, compatible with v4)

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

## v2 tools (25)

| Tools | Purpose |
| --- | --- |
| `get_user_presets`, `create_project` | Read public defaults; create an empty v4 workspace |
| `create_checkpoint`, `restore_checkpoint` | Keep a recoverable baseline and restore it as a new revision |
| `set_script_blocks`, `synthesize_voiceover`, `transcribe_audio_track`, `set_bgm_and_sfx` | Scene-bound narration, incremental TTS, microphone/SRT/ASR captions and audio settings |
| `plan_camera_clusters`, `update_input_step`, `set_webcam_layout` | Calm camera clusters, editable typing and independent camera layout |
| `list_visual_skills`, `add_preset_scene`, `add_code_scene`, `render_scene_keyframes` | Offline preset/custom scenes with real three-frame preflight, reverse-seek validation and multimodal images |
| `select_best_cover_frames`, `plan_cover_assets`, `compose_cover` | Redacted frame selection, native-agent image delegation/attachment and cover composition |
| `render_video` | Deterministic mixed-track MP4 with verified frame count and real audio |
| `open_auth_browser`, `auto_record_web_flow`, `record_browser_step` | Encrypted login-state reuse, batch recording and interactive browser exploration |
| `set_teleprompter_script`, `launch_teleprompter_dubbing`, `get_dubbing_status` | Scene-bound human narration and authenticated desktop recording-room events |

The v2 design document says “24 new tools” but enumerates 25. All listed capabilities are retained, giving 43 total. `plan_cover_assets` with `action: "attach"` imports a delegated image; no extra alias tool is needed.

For an empty project, call `create_project`, inspect `list_visual_skills`, add scenes, then bind their IDs with `set_script_blocks`. Call `synthesize_voiceover`, inspect `render_scene_keyframes`, compose covers and `render_video` with integer `fps: 60`. For existing recordings, `inspect_project` returns the complete tracks, script blocks and voice coverage alongside the legacy compact script. `set_caption_style` additionally accepts the five word-caption `template` values, `wordFontSize`, `fontFamily` and `avoidUiTargets`.

Use `expectedRevision` for edits based on previously inspected data. A conflicting update fails without replacing the project. Scene validation failures leave `project.json` unchanged. Replacing scenes or deleting capture steps retains old media for checkpoints. Asset export v2 includes before/after/micro frames, all tracks, scene files, voice/BGM/webcam assets and source-time cuts.

The stdio transport supports legacy `initialize` negotiation (2024-11-05 through 2025-11-25), 2026-07-28 `server/discover`, version metadata, progress notifications and `notifications/cancelled`. Requests dispatch independently so cancellation is processed during long renders. Successful calls publish best-effort activity to a running Bridge; the server can also operate independently. Provider keys and `secretRef` never appear in public tool results.
