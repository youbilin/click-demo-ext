# ClickDemo Architecture

1. **Popup (`src/popup/`)**: Starts/stops recording on the active tab and opens the local Studio page.
2. **Content Recorder (`src/content/recorder.js`)**: Programmatically injected via `activeTab` + `chrome.scripting`; captures click coordinates, `devicePixelRatio`, DOM selectors, and element bounds.
3. **MV3 Service Worker (`src/background/service-worker.js`)**: Persists active recording state in `chrome.storage.session` (survives worker idle sleep) and captures tab frames.
4. **Pure Core Modules (`src/core/`)**:
   - `storage.js`: IndexedDB local session persistence.
   - `pii-redactor.js`: Email/token detection and text/DOM redaction.
   - `motion-engine.js`: Click-to-zoom keyframe & cursor smoothing calculations.
   - `html-exporter.js`: Emits a zero-dependency self-contained single-file HTML player.
5. **Local Studio (`src/studio/`)**: Timeline preview, PII blur controls, and offline HTML/MP4/GIF export.
