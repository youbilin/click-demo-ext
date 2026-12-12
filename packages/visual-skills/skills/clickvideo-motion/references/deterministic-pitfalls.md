# Deterministic Rendering & SwiftShader Pitfalls

1. **Negative Radius Crash**: `easeOutBack` or underdamped springs can briefly dip `< 0`. Always wrap Canvas `arc()` radii with `safeRadius(r)`.
2. **Chromium Reverse-Seek Determinism**:
   - Prefer 2D `translateY(...)` / `translate(...)` over `translate3d(...)` on elements with large `box-shadow`s.
   - Avoid dynamically mutating `box-shadow` blur radius or fractional `scale(1.0123)` on large DOM text containers.
   - Keep layout heights invariant inside `will-change: transform` containers (use `<canvas>` or `scaleY` for animated equalizer bars).
3. **SwiftShader WebGL Budget**: Use `resolveRenderQuality(context)` when creating Three.js canvases so 1080p60 software WebGL stays `< 18ms/frame` while 2D text stays crisp at 1.0x.
4. **Zero Empty First Frame**: Bias entrance progress slightly at `t = 0ms` (or render backdrop + structural frame immediately) so frame 0 is never blank.
5. **Cleanup**: Always dispose Three.js geometries, materials, textures, and renderers inside `destroy()`.
