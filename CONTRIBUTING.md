# Contributing

ClickDemo is deliberately small: no build step, no npm dependencies, no bundler. A
change is a text edit plus a test.

## Setup

```bash
git clone https://github.com/youbilin/click-demo-ext.git
cd click-demo-ext

node scripts/test.mjs    # 37 unit tests, zero dependencies
node scripts/check.mjs   # manifest/permissions/secrets/docs
```

To exercise the UI, load the folder as an unpacked extension:

1. `chrome://extensions/` → **Developer mode** → **Load unpacked**
2. Pick the repository root
3. After editing a file, hit the ↻ button on the extension card

Browser E2E (needed when you touch recording, redaction or export):

```bash
cd .e2e
npm install
npx playwright install chromium
node run-e2e.mjs          # on Linux CI this runs under xvfb-run
```

## Ground rules

1. **No dependencies.** Anything the extension ships must be hand-written. If you
   need a PNG encoder, write ~80 lines (see `scripts/make-icons.mjs`); do not add a
   package.
2. **No network.** The extension, the Studio and every export must work offline.
   `scripts/check.mjs` scans for credential-shaped strings; keep remote URLs out of
   shipped code.
3. **No new permissions.** `activeTab` + `storage` + `scripting` + `unlimitedStorage`
   is the whole budget. A test asserts there is no `host_permissions` and CI asserts
   the store zip still lacks it.
4. **Redaction must stay destructive.** Never replace a pixel rewrite with a CSS
   overlay. If you touch `pii-redactor.js`, the blur-strength tests must still pass:
   a source with row contrast 228 has to come out below 40.
5. **Pure modules stay pure.** `src/core/` must run under Node with no `window`,
   `document` or `chrome`. That is what lets the test-suite cover the hard parts.

## Where things live

| Change | File |
| --- | --- |
| Capture behaviour, selectors, PII scanning | `src/content/recorder.js` |
| Recording state, frame capture, message API | `src/background/service-worker.js` |
| Coordinates, session model | `src/core/model.js` |
| Camera, easing, cursor trail | `src/core/motion-engine.js` |
| PII patterns, pixel redaction | `src/core/pii-redactor.js` |
| HTML player, embed card, gallery | `src/core/html-exporter.js` |
| GIF encoder | `src/core/gif-encoder.js` |
| MP4 muxer + WebCodecs renderer | `src/core/mp4-muxer.js` |
| Studio UI | `src/studio/` |
| Popup | `src/popup/` |

## Tests

- **Unit** (`tests/core.test.js`) — pure logic, pixel math, exporters, encoders. Add a
  test for every behaviour change; a bug fix without a failing-then-passing test will
  be asked to add one.
- **Browser** (`.e2e/run-e2e.mjs`) — real Chromium, real extension, real exports.
  Extend it when a change only manifests at runtime (DPR, capture, WebCodecs).

## Commit messages

`type(scope): summary` in the imperative mood, with a body that explains *why* when
the change is not obvious. Types in use: `feat`, `fix`, `test`, `docs`, `ci`, `chore`.

## Releasing

```bash
# 1. align versions in package.json, the extension manifest and recorder,
#    Tauri config, Cargo.toml/Cargo.lock, and MCP server information
# 2. verify
node scripts/test.mjs && node scripts/check.mjs
# 3. build the store artifact
node scripts/package.mjs     # → dist/click-demo-ext-<version>.zip
# 4. build native installers and signed update artifacts
node scripts/desktop.mjs bundle -- --locked
node scripts/prepare-release.mjs
```

CI uploads the extension ZIP on every push. After pushing the verified version,
dispatch **Build installable software** for downloadable Windows artifacts.
Public release publication and Windows publisher signing are separate steps;
see [Installers and updates](docs/RELEASE.md).
