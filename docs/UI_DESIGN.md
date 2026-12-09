# ClickVideo appearance

Studio, the Windows app, the extension popup, and recording controls share a restrained Apple-inspired appearance. The workspace uses system typography, neutral surfaces, blue selection, and translucent navigation. Existing recordings retain their chosen backdrops, captions, cursor styles and motion.

## Layout and controls

The top bar contains the project title, Demo/Article switch and workspace utilities. A separate toolbar contains recording, undo, AI Director and export. This leaves room for the title and keeps actions reachable when the window narrows.

The project library remains available beside the canvas on wide screens. At widths of 1180 pixels or less it opens as a sheet. The sheet supports keyboard opening, Escape dismissal and focus return; collapsed controls cannot receive focus. Small screens stack the inspector below the canvas and timeline. Export options stay within the viewport.

The inspector groups related fields with quiet dividers. Selection and export controls use blue, while stop recording uses red. Buttons, panels and dialogs have different corner radii. Native Windows title-bar, save-dialog, close-to-tray and shortcut behavior remain available.

## Shared appearance

`packages/core/ui-tokens.css` defines light and dark colors, font stacks, focus, materials, shadows and motion. Light surfaces use `#F5F5F7`, white and `#1D1D1F`; dark surfaces use neutral charcoal with readable gray and blue. No external fonts or remote decorative assets are required.

Studio and the extension popup resolve the saved theme or system preference. Native capture selector and HUD also use the saved preference. The extension build embeds the same tokens in the classic content recorder, which cannot import modules.

Menus and dialogs have short entrance transitions. The project drawer uses a 240 ms easing curve. The system's reduced-motion preference disables nonessential CSS transitions and animation. All surfaces retain visible keyboard focus and readable primary-action contrast.

Workspace settings describe storage, startup behavior and recording shortcuts in plain language. Unavailable shortcuts show their names and a suggested action; registration diagnostics remain in logs. The native HUD fits its 424×56 window in English and Chinese with system or Arial fallback fonts. During a failed save, it prioritizes Retry save and Stop.

## Verification and images

`node .e2e/ui-e2e.mjs` checks light/dark and English/Chinese Studio, action hit targets from 390 to 1440 pixels, keyboard drawers, export bounds, action contrast, article view and reduced motion. It also checks the built popup and overlay assets with preview adapters. Actual extension permissions and Windows recording run in their separate integration suites.

Generated screenshots are in `output/playwright/` and are uploaded as the separate `ui-artifacts` CI artifact. Browser project fixtures keep their existing download layout. The README images in `docs/assets/` are selected screenshots from this interface.

![Studio in dark appearance](assets/studio-dark.png)

![Native recording controls](assets/recording-hud.png)
