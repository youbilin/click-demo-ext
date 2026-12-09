# ClickVideo production upgrade

Requested scope: complete P0 and P1 fixes, push each verified step to GitHub, then improve onboarding, recording repair, project management, and the desktop/Studio interface.

| Step | Status | Validation |
| --- | --- | --- |
| P0: shared pixel redaction for every export and agent screenshot | Complete | 79 JS tests, repository checks, 32 browser checks |
| P0: private project metadata | Complete | 82 JS tests; repository checks; URLs, nested credentials and all public text sanitized |
| P0: atomic capture, visible storage failures and recovery | Complete | 86 JS tests; 22 Rust tests; browser recording/export regression; durable capture journal, metadata backup, retry and orphan cleanup |
| P0: desktop CSP and command permissions | Complete | 88 JS tests; real desktop recording, OCR, transfer, CSP injection and HUD permission-denial checks |
| P0: installer packaging and signed update flow | Complete | 90 JS tests; 22 Rust tests; real desktop recording/transfer; NSIS installer, version-bound update signature, ZIP and SHA256 manifest built; Authenticode certificate remains external |
| P1: bounded image caches and long project performance | Complete | 92 JS tests; 33 browser checks including adjacent-step playback; source cache 96 MiB, preview canvas cache 64 MiB, 1920px previews and six-frame encoder backpressure; forty-step cap retained |
| P1: audio preflight and explicit export warnings | Complete | 94 JS tests; 35 browser checks; damaged clips fail before video encoding, requested MP4 audio track verified, explicit silent exports supported, audio queue/cancellation bounded |
| P1: production permissions and failure/long-project CI coverage | Complete | 94 JS tests; 35 browser checks; 7 actual shipped-manifest permission/restart/IndexedDB failure checks; native disk retry and physical monitor geometry at 150% scale; forty-step benchmark and CI coverage; Pages artifact visibility and collapsed-drawer test fixes |
| Guided first use and workflow presets | Complete | 97 JS tests; 23 Rust tests; 38 browser checks; real desktop preset recording, OCR, undo and transfers; guide dismissal/reopening and content-preserving preset application |
| Missing frame repair, retakes and continued recording | Complete | 103 JS tests, 25 Rust tests, 52 browser checks, 10 shipped-permission/restart checks; real Windows continuation, protected Undo baseline, empty continuation, partial retake, OCR chooser refresh and cancellation; atomic replacement and independent history images |
| P1 follow-up: responsive toolbar hit targets | Complete | Real Windows CI exposed overlapping controls; Studio action row wraps before the library button is squeezed; headless checks at 1440, 1280 and 1024 pixels |
| Project search, archive, backups and cleanup | Complete | 106 JS tests, 26 Rust tests, 52 browser checks; standalone and real Windows search/archive persistence/restore, safe bulk ZIP backup and reimport, independent retake source retention, orphan cleanup preserving projects/history; 128 MiB backup cap |
| CI follow-up: deterministic library refresh and append target | Complete | Standalone library suite and 53 browser checks including importing and appending a Windows recording; wait for the refreshed row and select append sources by project ID |
| Apple-inspired desktop, Studio and extension UI | Complete | 106 JS tests, 26 Rust tests, 53 browser checks and 10 shipped-permission checks; light/dark and English/Chinese layout from 390 to 1440px, keyboard drawer isolation, export bounds, contrast and reduced motion; actual Windows Studio/settings/HUD/selector, failed-save retry button and 150% display geometry |
| UI follow-up: native HUD font metrics | Complete | Linux CI exposed English Resume clipping; adjusted spacing and checked every language/theme/recording state with both system and Arial fallback metrics in the 424×56 window |
| CI follow-up: preserve project transfer artifact layout | Complete | Browser project artifacts retain their flat download layout; interface captures upload separately; Windows validates the transfer fixture before compiling |
| Version upgrade and local deliverables | Complete | 1.1.0 aligned across application, extension, recorder, Cargo lock and MCP; 106 JS tests and 26 Rust tests; rebuilt NSIS installer, extension ZIP, version-bound updater signature/manifest and verified SHA256 checksums; installer product/file versions checked |

Design direction: a local creative workbench with a quiet translucent library sidebar, a generous canvas, compact editing controls, system typography, neutral light/dark surfaces, blue selection states, and purposeful motion. Controls remain keyboard accessible and respect reduced motion.

The Node agent tools use a separately installed local raster renderer (`npm ci --prefix mcp`). The browser extension and desktop Studio have no npm runtime dependencies.
