# Desktop permissions

The workbench, capture selectors and recording HUD have separate local capabilities. Every application command is declared in `build.rs`; the test suite checks that newly registered commands cannot bypass this manifest. Selectors and HUD windows cannot save files, change app configuration, or erase projects. Remote origins receive no native capability.

The desktop Content Security Policy allows packaged scripts, local capture images, embedded media, and IPC. It blocks external scripts, executable objects, frames and form navigation. Inline styles remain enabled for canvas positioning and caption controls. App windows can navigate only within the packaged app origin. The capture image protocol serves the main workbench and checks request origins.

`node scripts/desktop.mjs build-debug` creates a separate preview app identifier so end-to-end tests can run while an installed copy is open. Set `CLICKVIDEO_E2E_EXECUTABLE` to that preview executable when running `.e2e/desktop-e2e.mjs`. The harness verifies that inline script injection is blocked and the HUD cannot invoke workspace deletion.

Generated permission manifests and schemas are build outputs. Source capabilities live in `src-tauri/capabilities/`.

Configuration follows the official [Tauri capabilities](https://v2.tauri.app/security/capabilities/) and [CSP](https://v2.tauri.app/security/csp/) references.
