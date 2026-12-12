# 2.5D Multi-Plane Parallax Cinema Stage (`cv/stage-25d`)

Use `createStage25D` whenever combining AI-illustrated transparent PNG sprites (`generate_scene_art`) and wide backdrops into a continuous, non-PPT animated story:

- `createStage25D(container, context, { worldWidth, worldHeight, bgColor, dust, dustColor })`
- `await stage.addLayer(id, { src, parallax: 0.25..0.6, opacity })` — Far/mid depth backdrops
- `await stage.addSprite(id, { src, x, y, width, z, shadow })` — Transparent PNG hero sprites
- `stage.setCamera({ x, y, zoom, tiltDeg })` — Continuous panoramic camera tracking
- `stage.moveSpriteOnPath(id, points, u, { alignRotation, squashStretch, trailColor })` — Smooth Catmull-Rom flight with physical squash/stretch & luminous trail
- `stage.animateSprite(id, { x, y, scale, rotationDeg, opacity, glowColor, glowRadius })`
- `stage.drawVectorPath(points, { progress, color, width, dash, glow })`
- `stage.addPinLabel({ x, y, text, sub, accent, alpha, offsetY })` — Crisp 2–6 char anchor tag (never a paragraph!)
- `stage.render(timeMs)` & `stage.dispose()`
