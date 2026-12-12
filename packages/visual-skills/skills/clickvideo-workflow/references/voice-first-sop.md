# Voice-First MCP Production SOP

1. `create_project` (or `inspect_project` to read latest `revision`).
2. `list_style_skills` → `get_style_guide(styleId)` → `apply_style_preset(projectId, { styleId, brandOverride, expectedRevision })`.
3. `add_preset_scene` / `add_code_scene` for initial scene list (include `chapterId`, `energyLevel`, `groundVariant`, `transition`, `audioLeadMs`).
4. `set_script_blocks` with `[cue:id]` and `**emphasis**` tags cleanly placed at semantic beats.
5. `synthesize_voiceover` (or `launch_teleprompter_dubbing` + `transcribe_audio_track` for human ADR). Inspect returned `voiceovers[].cues` and aligned scene durations.
6. Refine scene props / custom code scenes against real `resolvedCues`.
7. `configure_score` (set `enabled: true`, `preset: 'auto'`, `chapterArc: true`, `transitionSfxMode: 'musical-restrained'`).
8. QA Gate: `audit_scene_motion`, `render_transition_strip`, `audit_project_audio`.
9. Create safety checkpoint (`create_checkpoint`), then `render_video` to incremented filename (`exports/video_v1.mp4`).
