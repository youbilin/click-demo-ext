# Visual Anti-Patterns (Real Failures We Permanently Ban)

1. **The PPT Slide Skeleton**: Top kicker (`01 · STEP`) + big headline + 3-line explanatory paragraph + 2 bordered cards sitting static for 12 seconds.
   - *Fix*: Full-bleed animated stage (`createStage25D` or continuous world). Move all prose into voiceover + calm subtitles; keep only 2–4 char anchor pins on screen.
2. **Primitive 3D Plumbing & Toy Models**: Hand-coding `TubeGeometry` plastic pipes with grey rings, `BoxGeometry` toy cities, or `TorusGeometry` cartoon padlocks in Three.js.
   - *Fix*: Use `drawSystemMap` for routes, `createPhone25DElement` for crisp app UI, AI-illustrated transparent sprites (`generate_scene_art` + `createStage25D`) for expressive objects, and real `.glb` models (`loadModel3D`) or Blender `bpy` for industrial 3D.
3. **Carnival Multi-Color Glow**: Green base + cyan tube + gold tube + green cylinder + purple glow all competing in one frame.
   - *Fix*: Monochrome ground + off-white/slate architecture + **1 signature accent** (e.g. `#07C160`).
4. **Over-Bloomed White Light Bulbs**: Setting `UnrealBloomPass` threshold `< 1.0` with bright emissive screens, turning phones and plinths into blinding white glare.
   - *Fix*: Keep `bloomThreshold >= 1.08` and phone screen material `toneMapped: false` with non-emissive crisp diffuse `#E2E6EC`.
5. **Naked Jargon Walls for General Audiences**: Dumping `Protobuf`, `TLS 1.3 AEAD`, `SyncKey`, `APNs` onto non-technical viewers.
   - *Fix*: Run `plan_story_brief(audience: 'general-public')` and dramatize everyday physical analogies first.
