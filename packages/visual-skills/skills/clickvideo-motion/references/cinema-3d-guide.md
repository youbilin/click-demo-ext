# ClickVideo v4.5 Cinema 3D Engine (`cv/stage-3d` & `cv/prefabs-3d`)

## 1. Stage Setup (`createCinemaStage3D`)
```js
const stage = createCinemaStage3D(document.getElementById('root'), context, {
  theme: 'studio-dark', // 'studio-dark' | 'studio-light' | 'cyber-deep' | 'clay-warm'
  bloom: true,
  shadows: true,
  fov: 36,
});
```
Provides: `stage.scene`, `stage.camera`, `stage.renderer`, `stage.composer`, `stage.labels`, `stage.render()`, `stage.dispose()`.

## 2. Reusable PBR 3D Prefabs (`cv/prefabs-3d`)
- **`createSmartphone3D({ chassisColor, frameColor, scale })`**: Brushed titanium phone with camera island, Dynamic Island, and `512×1024` CanvasTexture screen via `.updateScreen((ctx, W, H) => drawChatPhoneScreen(ctx, W, H, ...))`.
- **`createServerRack3D({ blades: 8, accentColor, scale })`**: Matte dark cabinet + physical glass door + 8 blade servers + 24 animated LEDs via `.update(timeMs, activity)`.
- **`createDatabase3D({ accentColor, platters: 4, scale })`**: 4-platter chamfered titanium cylinder + glowing rings + write-pulse halo via `.update(timeMs, writePulse)`.
- **`createPadlock3D({ bodyColor, scale })`**: Brushed gold rounded lock body + steel shackle + security shield ring via `.setLocked(0..1)`.
- **`createCellTower3D({ accentColor, scale })`**: Architectural relay spire + 3 expanding 3D radio rings via `.update(timeMs, active)`.
- **`createFiberTunnel3D(points, { radius, color, ringCount })`**: Smooth 3D `CatmullRomCurve3` glass conduit + glowing inner optical core + collar rings (exposes `.curve`).
- **`createDataPacket3D({ coreColor, shieldColor, scale, trailCount })`**: Emissive 3D capsule + wireframe encryption shell (`.setEncrypted(0..1)`) + luminous particle tail (`.placeOnCurve(curve, u, timeMs)`).
- **`createCityPlinth3D({ width, depth, baseColor, towerColor, accentColor, seed })`**: Architectural miniature city diorama base grounding devices in tangible 3D space.

## 3. Multi-Act Camera Director (`createCameraDirector`)
```js
const director = createCameraDirector(stage.camera, [
  { atMs: 0, pos: [-11.5, 3.2, 5.2], lookAt: [-14, 2.2, 0], fov: 32, transitionMs: 0 },
  { atMs: ch.cueTime('tunnel', 0.25), pos: (u) => [lerp(-10, -2, u), 3.6, 5.4], lookAt: (u) => [lerp(-7, 0, u), 2.4, 0], fov: 40, transitionMs: 1100 },
]);
// In seek(timeMs):
director.seek(timeMs);
stage.render();
stage.labels.render([{ worldPos: [0, 5.2, 0], title: '接入网关机房', sub: 'Gateway + Router', offset: [0, -40], alpha: 1 }]);
```
