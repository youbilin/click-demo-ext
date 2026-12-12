# Motion Kit API (`import { ... } from 'cv/kit'`)

## Choreography & Math
- `createChoreographer(context)`: `.cueTime(id, fallbackRatio)`, `.atCue(id, { fallbackRatio, durationMs, preset })`, `.window(startMs, endMs, timeMs)`, `.activeIndex({ count, cuePrefix, enterRatio, exitRatio }, timeMs)`, `.exitFactor(timeMs, { leadMs })`.
- `springPreset(timeMs, presetName, delayMs)`: `'apple-smooth' | 'snappy-pop' | 'editorial-calm' | 'punch-slam' | 'hand-bounce'`.
- Easings: `clamp01`, `lerp`, `smoothstep`, `easeOutExpo`, `easeOutCubic`, `easeInOutCubic`, `easeInOutQuart`, `easeOutQuint`, `easeOutBack`, `easeInOutCirc`.
- Safety & RNG: `safeRadius(v)`, `hash(seed)`, `seededRandom(seed, index)`, `microFloat(timeMs, opts)`, `beatPulse(frameState, opts)`.

## Kinetic Typography
- `splitTextUnits(text)`, `maskRevealLines(el, progress, opts)`, `dropWord(ctx, text, x, y, opts)`, `lettersTransform(el, timeMs, fn)`.
- `odometerValue(el, from, to, progress, { prefix, suffix, decimals, comma })`.
- `texWindow(ctx, drawMaskFn, sourceCanvas)`, `scrollingTape(ctx, timeMs, opts)`, `highlightSweep(el, progress, { mode })`, `redactedBlock(ctx, x, y, w, h, seed, color)`.

## SVG, Icons & HUD
- `iconSvg(name, { size, strokeWidth, color })` (250+ offline Lucide icons, ISC), `hasIcon(name)`, `listIcons()`.
- `svgStrokeDraw(pathEl, progress)`, `svgPointAt(pathEl, progress)`, `drawThread(ctx, p0, p1, progress, opts)`, `mountHud(container, context, state, opts)`.

## Three.js Generative Layers & Post-FX
- `resolveRenderQuality(context)` — Automatic SwiftShader offscreen resolution scaling.
- `createTerrainLayer(opts)`, `createLiquidLayer(opts)`, `createChromeKnotLayer(opts)`, `createParticleCloudLayer(opts)` (with `.project(i, timeMs, morph)` returning 2D screen coords!), `createDevice3DRig(opts)` (with `.getScreenBounds()`).
- `applyPostFx(ctx, timeMs, { grain, vignette, hardCutGlitchMs, transitionActive })`.
