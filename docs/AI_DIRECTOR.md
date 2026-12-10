# AI Director Protocol & Agent CLI

ClickVideo separates **raw recording data** (screenshots, coordinates, redaction boxes) from a clean, declarative **`director` JSON layer** so any LLM or Coding Agent (Antigravity, Claude Code, Cursor, ChatGPT, Gemini) can handle post-production automatically — writing promo copy, subtitles, anchored floating callouts, intro/outro cards, backdrop styling, and zoom pacing with zero manual clicking.

## 1. Studio Workflow (Zero API Key)

1. Record your product flow in Chrome and open **ClickVideo Studio**.
2. Click **✨ AI Director** (`✨ AI 导演`) in the editor toolbar.
3. (Optional) Enter your promo goal/audience and click **1. Copy script & prompt for AI**.
   - ClickVideo strips heavy base64 screenshots so the prompt stays tiny and token-efficient.
4. Paste into any AI chat or Coding Agent, then paste the returned JSON (or ```` ```json ```` block) back into Studio and click **Apply AI Director Script**.
5. Studio updates the live stage immediately (with full `Ctrl+Z` Undo) — ready to export as **Interactive HTML**, **GIF**, or **MP4**.

## 2. Coding Agent CLI Workflow (`scripts/director.mjs`)

From the repository root, any Coding Agent can inspect a `.clickdemo.json` project bundle, apply an AI-written director patch, and render a self-contained single-file HTML demo with zero npm dependencies:

```bash
# 1. Inspect semantic timeline (no base64 frames)
node scripts/director.mjs inspect my-demo.clickdemo.json

# 2. Generate a ready-to-use prompt
node scripts/director.mjs prompt my-demo.clickdemo.json --lang zh --goal "Product Hunt launch"

# 3. Apply an AI director patch & export single-file HTML
node scripts/director.mjs apply my-demo.clickdemo.json director-patch.json \
  --out edited.clickdemo.json \
  --html dist/product-tour.html \
  --lang zh
```

## 3. Declarative `director` Patch Schema

```json
{
  "title": "Acme Cloud — 30s Product Tour",
  "motion": "smooth",
  "director": {
    "backdrop": {
      "preset": "aurora",
      "padding": 24,
      "radius": 14,
      "shadow": true,
      "windowChrome": true,
      "windowTitle": "app.acme.dev"
    },
    "spotlight": {
      "enabled": true,
      "dimOpacity": 0.42
    },
    "callout": {
      "style": "floating"
    },
    "intro": {
      "enabled": true,
      "badge": "PRODUCT TOUR",
      "title": "Ship billing in 30 seconds",
      "subtitle": "Zero backend, 100% local privacy",
      "durationMs": 1800
    },
    "outro": {
      "enabled": true,
      "title": "Ready to try it?",
      "subtitle": "Open-source Chrome extension",
      "ctaLabel": "Replay tour",
      "ctaUrl": "https://github.com/youbilin/click-demo-ext"
    },
    "clickSound": {
      "enabled": true,
      "style": "crisp"
    }
  },
  "steps": [
    {
      "index": 1,
      "id": "step_abc123",
      "label": "Enter teammate email",
      "calloutTitle": "Auto PII protection",
      "calloutBody": "Sensitive emails are destructively blurred right in the browser.",
      "scale": 1.65,
      "holdMs": 1600
    }
  ]
}
```

### Supported Values
- `director.backdrop.preset`: `aurora` | `midnight` | `sunset` | `ocean` | `emerald` | `pearl` | `none`
- `director.callout.style`: `floating` | `bar` | `both` | `none`
- `director.clickSound.style`: `crisp` | `soft` | `pop`
- `motion`: `smooth` | `spring` | `glide` | `snap` | `linear`
