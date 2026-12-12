---
name: clickvideo-sound
description: ClickVideo v4 Score Engine, musical in-key transition SFX, local BGM beat-grid sync, and spectrogram audio auditing guide.
---

# ClickVideo v4 Music & Sound Design

## Core Sound Philosophy
1. **Shared-Timeline Procedural Score (`configure_score`)**: Prefer Score Engine (`enabled: true, preset: 'auto', chapterArc: true`) over looping static ambient clips — it composes multi-track drums, bass, plucks, pads, and bells locked to your project's chapters, `[cue:id]` hits, and BPM.
2. **Chapter Dynamic Arc**: Assign each scene an `energyLevel`:
   - `intro`: atmospheric opening leaving room for hook narration;
   - `lead`: full groove driving main product showcases;
   - `deep-dive`: half-time arrangement sitting **3–6 dB RMS quieter** than `lead` so technical explanations stay crystal clear;
   - `climax`: heightened pads + bells + chord stabs;
   - `outro`: strips heavy drums for a warm, breathing close.
3. **Retire White-Noise Whooshes**: Default to `transitionSfxMode: 'musical-restrained'`. Pitched in-key cues (`swell`, `bloom`, `glide`, `harp`, `hatRoll`, `glitch`) automatically transpose to the active bar's chord. Keep ~40–50% of ordinary cuts silent, cap `impact` at `maxImpacts: 4`, and never repeat identical transition SFX back-to-back.
4. **Always Audit Audio**: Run `audit_project_audio` and inspect LUFS (`[-16, -12]`), True Peak (`<= -0.5 dBTP`), Voice-to-BGM SNR (`>= 7 dB`), `lead` vs `deep-dive` dB delta, and the annotated spectrogram PNG.

## Progressive References
- `references/score-arrangement.md` — All 9 style musical presets & section energy guide.
- `references/transition-sfx-rules.md` — Visual transition → musical SFX mapping & restraint rules.
- `references/audio-audit-guide.md` — Reading `showspectrumpic` spectrograms and fixing mix warnings.
