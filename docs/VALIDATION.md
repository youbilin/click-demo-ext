# Production validation

Run `node scripts/test.mjs`, `node scripts/check.mjs` and `node scripts/desktop.mjs test --locked` for pure logic, repository boundaries and native workspace behavior. JavaScript tests cover the forty-step limit, destructive export redaction, metadata privacy, atomic writes, history preservation, bounded caches, encoder backpressure, audio preflight and release preparation.

## Browser

Install the harness with `npm install --prefix .e2e`, then install Chromium from that directory with `npx playwright install chromium`. `node .e2e/run-e2e.mjs` tests recording, captured pixels, project transfers, presets, playback and all export formats. Its existing raster/export fixture adds host access only within the generated test fixture.

`node .e2e/permissions-e2e.mjs` separately loads the **unchanged shipped manifest**. It proves denial before a gesture, real keyboard-command activation, same-origin reinjection, cross-origin revocation, an actual service-worker stop, an injected IndexedDB transaction failure with retry, and concurrent step writes. It assigns a shortcut through Chrome's settings inside the isolated test profile, then sends a native keyboard event to the test browser. Linux needs `xdotool` and a display such as Xvfb. `CHROME_PATH` can select an installed Chromium executable.

Asynchronous page conditions are explicitly polled with `pollPage`; a Promise is awaited before its result is tested. A pending Promise alone cannot make a test pass.

The browser harness probes AAC encoding support. On unsupported platforms it explicitly chooses silent video after a page reload before testing a batch download; an audio preflight error must not be mistaken for a missing download event.

`node .e2e/ui-e2e.mjs` checks the appearance in light/dark and English/Chinese, action contrast, toolbar hit targets at 390, 768, 1024, 1280 and 1440 pixels, export-panel bounds, hidden-drawer keyboard isolation, Escape/focus return, article view and reduced motion. It checks the HUD's recording, paused and failed-save states with system and Arial fallback fonts. It previews the built popup and native overlay assets; those preview adapters do not replace actual permission and Windows integration checks. Screenshots are saved in `output/playwright/` and uploaded with CI artifacts.

Set `CLICKVIDEO_E2E_LONG_EXPORT=1` for the forty-step 1920×1080 source benchmark. CI enables it. One local Windows run measured GIF 5352 ms, MP4 4648 ms and cancellation 51 ms. These are measurements from that machine, not performance guarantees. DevTools reported an 8 MiB peak JavaScript heap; that metric excludes native decoded-image and GPU memory. Source-image and preview-canvas cache budgets are independently tested.

## Windows desktop

Build a preview with `node scripts/desktop.mjs build-debug --locked`, set `CLICKVIDEO_E2E_EXECUTABLE` to the preview executable, then run `node .e2e/desktop-e2e.mjs .e2e/artifacts/browser.clickdemo.json`. The preview uses a separate app identity, so an existing production instance can remain open.

The harness uses a dedicated temporary workspace and captures its test window, checks OCR redaction, undo, CSP and restricted HUD commands, transfers browser/desktop projects, restores history and exports a mixed timeline. It deliberately blocks frame-directory writes inside its temporary workspace, verifies a visible failure and unchanged acknowledged step count, then restores the directory and verifies retry.

The same native harness verifies saved light/dark appearance after reloading, opens the workspace settings, checks localized copy without raw registration diagnostics, and captures Studio, settings, selector and HUD screenshots. It checks the failed-save HUD within the actual native window and uses its Retry save button to complete the recovered write.

It captures a small physical rectangle on every monitor available to the runner and verifies frame dimensions and normalized center coordinates. The local machine supplied one monitor at scale factor 1.5. Negative-origin and mixed-size monitor math is additionally covered by Rust tests. Additional physical display arrangements still need hardware qualification on those machines.

GitHub CI runs the browser and Windows checks. Pages build/upload and deployment use separate jobs; deployment waits for artifact metadata visibility before requesting publication.

Browser transfer fixtures upload as `e2e-artifacts` from `.e2e/artifacts/`, while interface captures upload separately as `ui-artifacts`. Windows downloads and checks the project bundle before compiling. Combining both source directories in one upload changes the artifact root and can omit the hidden `.e2e` project directory.
