---
name: scene-authoring
description: Write or refine a custom ClickVideo HTML, Canvas or Three.js video scene and verify it with rendered keyframes.
---

Use the project's configured theme and narration. Inspect `list_visual_skills`
before writing a custom scene; a preset is useful when its layout fits the story.

Expose `window.__CLICKVIDEO_SCENE__ = { async init(props, context), seek(timeMs,
frameState), destroy() }`. The context supplies width, height, fps, durationMs,
theme and assetsBaseUrl. Frame state supplies progress, frameIndex, audioEnergy
and activeWord. Set every visible position, angle, color and opacity from the
requested time. Reverse seeking and repeating a time must produce identical pixels.

Import springs from `__CLICKVIDEO_RUNTIME__/motion.js`, Three.js from `three`,
and the offline highlighter from `__CLICKVIDEO_RUNTIME__/dist/shiki.js`.
Use `--cv-font-display`, `--cv-font-body`, `--cv-font-mono` and the theme tokens.
Use local attached assets; the sandbox blocks external requests and parent access.
Do not use intervals, timers or an accumulating animation loop. Release textures,
materials, geometries and event handlers in `destroy()`.

Compose around the actual content. Keep at least 35% breathing room and title
contrast at least 7:1. Product scenes should use real captured UI. Resolve long
titles and portrait layouts before export.

Add the source with `add_code_scene`, then call `render_scene_keyframes` at
progress 0.15, 0.5 and 0.85. Inspect the images for clipping, overlap, missing
fonts/assets and illegible text. Correct the source and repeat the affected
keyframes before calling `render_video`.
