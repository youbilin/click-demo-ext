---
name: clickvideo-story
description: ClickVideo v5 Audience Profiling (Checkpoint 0) & Plain-Language Scriptwriter — enforces decode-explainer's everyday analogy ladder so non-technical viewers effortlessly grasp abstract concepts with zero PPT text walls.
---

# ClickVideo v6 Story & Audience Craft (`Checkpoint 0`)

Use `plan_production` before writing. Keep user statements separate from hypotheses, refine the viewer outcome and resolve access to evidence. Give each mandatory point a G1 fact with `covers`, then reference its ID in the relevant block's `factRefs`. Write a block per intended shot with timed `[cue:id]` markers; verify the final result against real pixels. Check the returned `review.coverage` after G2. A link proves traceability, not truth. The explanation recipes below never mandate an animation in place of real evidence.

## Mandatory Rule: Lock Audience Before Writing One Word of Script
For v6 follow `clickvideo-workflow` first. Preview `plan_story_brief` with `previewOnly: true`. Establish audience, the viewer question, intended outcome and visual sources before writing. For tasks inspect the actual starting state, action and result before narrating. Never invent UI, measurements or a fictional scenario to fill missing requirements. Ask for material or revise scope with the user if a required result cannot be shown. Analogy rules below apply only to explanations.
- **`general-public`** *(default for Vibe 知识大赏 & explainers)*:
  - **Analogy First**: Every abstract concept MUST be acted out through a concrete everyday physical metaphor first (locked safe box, express slide, numbered cubby, bookmark, butler knocking on the door).
  - **Zero Naked Acronyms**: Never drop `Protobuf`, `TLS 1.3 AEAD`, `TCP`, `ACK`, `SyncKey`, `APNs`, `RTT`, `B-rep` without first making the everyday physical intuition crystal clear.
  - **≤ 12 On-Screen Characters**: Put ZERO explanatory paragraphs on screen! The screen acts out the story; narration + calm Songti/Kaiti subtitles explain it.
- **`tech-curious`**: Show the everyday intuition for 2 seconds, then pair it cleanly with the real technical label (`书签游标 · SyncKey`).
- **`engineer`**: Direct technical precision (code, protocol fields, benchmarks) while still obeying Video ≠ PPT (dynamic action every 2–3s, no static paragraph walls).

## Progressive References
- `references/analogy-cookbook.md` — Concrete everyday physical metaphors for networking, security, AI, databases, and compilers.
- `references/jargon-banlist.md` — Terms forbidden to appear naked in `general-public` mode and their plain-language replacements.
