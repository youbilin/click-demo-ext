---
name: scene-authoring
description: Legacy redirect — use the v4 modular skill suite (clickvideo-workflow, clickvideo-style, clickvideo-motion, clickvideo-sound) for ClickVideo v4 production.
---

This legacy skill has been superseded by the ClickVideo v4 four-skill suite in `packages/visual-skills/skills/`:
- `clickvideo-workflow` — Voice-first SOP, fact grounding, critique loop, and delivery.
- `clickvideo-style` — 9 Style Skills, ground rotation, `brandOverride`, anti-slop rules.
- `clickvideo-motion` — Motion Kit (`cv/kit`), Contract v2 (`[cue:id]`, `focusAnchor`), Painted-Ink, Three.js layers, deterministic pitfalls.
- `clickvideo-sound` — Score Engine arrangement, musical in-key transitions, and spectrogram audio audit.

Install all four skills across Claude Code / Codex / Gemini / Agents with:
`npm run install:skills`
