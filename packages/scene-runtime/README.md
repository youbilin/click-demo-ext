# Scene Runtime v1

Each scene exposes `window.__CLICKVIDEO_SCENE__ = { init, seek, destroy }`.
`seek(timeMs, frameState)` must set its entire visual state from the supplied time.
Scene frames receive `progress`, `frameIndex`, `audioEnergy`, and `activeWord`.
Timers and intervals are disabled, wall-clock APIs are virtualized, and CSS/Web
Animations are paused and sampled at the requested time. Use `motion.js` for springs.

Scenes run in an opaque-origin iframe with a restrictive CSP. Network requests,
workers, popups, nested frames, and parent access are unavailable. Local images,
fonts, styles and modules are provided by the render asset server. Scene assets
must be attached before rendering. A watchdog closes the browser if a frame hangs.

`node packages/scene-runtime/build.mjs` bundles Three.js, Shiki, d3-shape and open
source fonts from the isolated Engine dependencies. Engine installation runs this
build automatically. No CDN or model download is needed for built-in scenes.
