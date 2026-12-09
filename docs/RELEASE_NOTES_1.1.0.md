# ClickVideo / ClickDemo 1.1.0

This upgrade covers the Windows app, browser extension, Studio and local agent tools. Existing editable projects and portable bundles remain supported.

## Changes

- Privacy regions are baked into every exported screenshot. Public project metadata also removes credentials and private URL details.
- Captures commit screenshots and project metadata together. Storage failures are visible and retryable; interrupted recordings recover without changing acknowledged steps.
- Desktop commands and executable content use explicit permissions and a local content policy. The extension retains gesture-based page access.
- Image caches and encoding queues have memory budgets. Audio is checked before encoding, and silent exports require an explicit choice when requested audio cannot be used. The forty-step recording limit remains.
- Guided first use and tutorial, product-demo and article presets share recording and editing preferences while preserving existing project content.
- Missing screenshots can be repaired atomically. Continued recording protects the original timeline, and partial retakes can replace selected captures or remain independent projects. Undo restores the earlier pixels.
- The project library supports search, reversible archive, privacy-safe bulk ZIP backups and unused-image cleanup that preserves projects and history.
- Studio, Windows recording controls and the extension popup share an Apple-inspired light/dark appearance. The interface adds responsive navigation, keyboard focus, short transitions and reduced-motion support. HUD controls fit English and Chinese with system and fallback fonts.
- Application, recorder and MCP version information is aligned at 1.1.0. Windows installer and signed updater artifacts use that version.

## Validation

The upgrade passed 106 JavaScript tests, 26 Rust tests, 53 browser checks and 10 shipped-manifest permission/recovery checks. The interface suite covers light/dark, English/Chinese, 390–1440px layouts, keyboard navigation, export bounds, contrast, article view, fallback fonts and reduced motion. Actual Windows checks cover recording, OCR, repair, continuation, retakes, transfers, archive/backup/cleanup, saved appearance, failed-save retry and a monitor at 150% scale.

See [Validation](VALIDATION.md), [Recording workflows](WORKFLOWS.md), [Appearance](UI_DESIGN.md) and [Upgrade status](UPGRADE_STATUS.md) for details.

## Deliverables

Local build artifacts are collected in `dist/releases/1.1.0/`:

- `ClickVideo_1.1.0_x64-setup.exe`
- `ClickVideo_1.1.0_x64-setup.exe.sig`
- `click-demo-ext-1.1.0.zip`
- `latest.json`
- `SHA256SUMS.txt`

Generated binaries remain outside Git. The manually dispatched **Build installable software** workflow produces downloadable GitHub artifacts. Its updater signing depends on configured repository secrets; the local build uses the existing private key stored outside the repository.

Building and pushing this version does not publish a public release or activate the update endpoint. Windows publisher signing still requires an Authenticode certificate. See [Installers and updates](RELEASE.md) for packaging and publication requirements.
