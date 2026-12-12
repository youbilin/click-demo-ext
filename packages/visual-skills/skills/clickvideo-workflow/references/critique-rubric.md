# 10-Point Multimodal Critique Rubric

Score every inspected scene Contact Sheet, Transition Strip, and Audio Spectrogram from 1–10:

1. **Clarity & Hierarchy (0–2)**: Can a viewer read the main claim in 1.5s on a phone screen?
2. **Mechanism Vitality (0–2)**: Does the middle 30%–85% show live progression rather than frozen PPT text?
3. **Cue & Beat Sync (0–2)**: Do visual peaks land within `< 150ms` of `[cue:id]` and musical beats?
4. **Layout, Contrast & Safe Zone (0–2)**: Zero overflow, zero bottom-18% caption overlap, WCAG contrast >= 4.5:1, zero empty first frame (`t = 0ms`).
5. **Transitions & Soundscape (0–2)**: Smooth focus continuity on transition strips, `deep-dive` 3–6 dB calmer than `lead`, zero noise whoosh spam, SNR >= 7 dB, LUFS within `[-16, -12]`.

**Repair Rule**: Any scene scoring `< 8/10` or containing any audit `ERROR` must list its worst 3 defects, fix them, and re-run `audit_scene_motion` / `audit_project_audio` before `render_video`.
