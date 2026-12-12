# Painted-Ink Engine Guide (`cv/kit`)

Use for `painted-ink` style or hand-crafted explainer metaphors:
- **Isolate Every Element's Boil Seed**: Always pass a unique `elementKey` (`'box-a'`, `'arrow-1'`, `'frame'`) to `inkLine`, `inkRect`, `inkCircle`, `inkArrow`, `inkPath`. Never share a global random counter — moving a foreground arrow must never make background borders jitter.
- **8fps Boil Cadence**: Default `fps: 8` (`Math.floor(timeMs / 125)`) gives authentic cel-animated boil without frantic flicker.
- **Watercolor Wash**: Call `watercolorWash(ctx, polygonPoints, { elementKey, color, alpha: 0.22, layers: 4 })` for layered translucent pigment with edge pooling.
- **Additive Light Only**: Call `additiveGlow(ctx, x, y, radius, color, alpha)` (`globalCompositeOperation = 'lighter'`) so warm yellow light over indigo sky glows cleanly instead of turning muddy green.
- **Emphasis Marks**: Use `inkEmphasis(ctx, 'circle' | 'underline' | 'spark' | 'exclaim', x, y, size, progress)` to highlight concepts on `[cue:id]`.
