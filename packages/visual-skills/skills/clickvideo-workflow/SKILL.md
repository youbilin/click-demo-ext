---
name: clickvideo-workflow
description: End-to-end ClickVideo v4.5 Hybrid 2D+3D Video Director — 80% high-craft 2D/2.5D motion graphics + 20% restrained matte 3D, shape-continuity transitions, voice-first SOP, Cold-Read visual critique gate, and versioned delivery.
---

# ClickVideo v4.5 Hybrid 2D+3D Video Director

## Core Craft Laws (Synthesized from `opus-video-skills`, `case-file-explainer`, `explainer-video`, `sn-code-video`)
1. **Video ≠ PPT, AND 3D ≠ Plastic Toys**:
   - **Never** build crude 2D box-and-arrow PowerPoint slides.
   - **Never** force every object into ugly low-poly 3D (NO plastic plumbing tubes, NO toy padlocks, NO carnival rainbow LEDs!).
   - **Use the 80 / 20 Hybrid Golden Ratio**:
     - **80% Razor-Sharp 2D / 2.5D**: authentic HTML/CSS/SVG 2.5D perspective glass UI (`createPhone25DElement`), dark editorial system street-maps (`drawSystemMap`), crisp vector mechanisms (byte cipher matrices, sliding SyncKey cursors, Shiki code morphs), and bold editorial typography.
     - **20% Selective Restrained 3D**: Three.js ONLY where 3D genuinely elevates taste — subtle generative backdrops (`createTerrainLayer` / `createParticleCloudLayer`), or **monochrome matte architectural 3D dioramas (`createMinimalistServerDiorama3D`)** with a **single** signature accent light!
2. **Restrained 1-Accent Palette**: Ground + monochrome off-white/slate + **1 primary signature accent** (e.g., WeChat green `#07C160` or editorial vermilion `#C84B31`). Restraint is what separates cinema from AI slop.
3. **Shape-Continuity Transitions**: Connect 2D/2.5D and 3D shots via `zoom-through` / `iris` / `push` anchored to the focal UI element (`getFocusAnchor()`).
4. **Voice-First Timing + Calm Subtitles**: Synthesize voice first (`synthesize_voiceover`) so `[cue:id]` resolves via character-offset accuracy. Use rock-steady Songti (`editorial-serif`) or Kaiti (`editorial-kai`) captions — NEVER robotic per-word bounce!
5. **Cold-Read Visual QA Gate (Mandatory)**: Render 1080p stills BEFORE full video render and inspect every image with `Read` as a **stranger who doesn't know the code**. If a stranger sees "a plastic pipe" or "crude boxes" or "blown-out white glow", mark FAIL and redesign immediately.

## 6-Step Production SOP
1. **Discover & Ground**: Read `get_user_presets`, `list_style_skills`, `get_style_guide`. Lock 1 restrained color palette.
2. **Storyboard**: Assign each shot its exact medium (`2.5D HTML UI` / `Dark System Map` / `2D Vector Mechanism` / `Minimalist Matte 3D Diorama`) + shape-continuity transition + `[cue:id]` narration beats.
3. **Voice First**: Set script blocks & run `synthesize_voiceover` to capture exact durations & `resolvedCues`.
4. **Build Shots & Score**: Author scenes using `cv/kit`, `cv/stage-3d`, `cv/prefabs-3d`, and `configure_score` (`musical-restrained`, 0 noise whoosh).
5. **Cold-Read 1080p Stills & Audio Audit**: Render 1080p keyframes + `audit_project_audio`, perform Cold-Read visual review, fix defects until every frame looks studio-grade.
6. **Master Render & Cover**: Render versioned MP4 (`video_v1.mp4`) + `compose_cover`.
