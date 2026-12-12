---
name: clickvideo-story
description: ClickVideo v6 audience planning and plain-language scripts for real desktop workflows, browser demonstrations and illustrated explanations.
---

# ClickVideo v6 Story & Audience Craft (`Checkpoint 0`)

Match each verb to what the viewer can actually verify. A guide can demonstrate where an option is documented. Claim a successful action only with evidence of its outcome. Check `render_capture_preview` early for subtitle occlusion and missing actions. On an approved storyboard, cite the frame and issue for `rework_production_shot` and check that the revision addresses it.

Read the user's phrasing for exclusions, intent and visible success criteria. In `plan_production`, keep stated constraints in `requirements` and inferred actions in `interpretation.workflow`. Each entry needs an action, a source kind (`desktop`, `continuous` or `browser`) and a distinct visible result. Set `access` to `unknown` when unverified. Resolve `nextQuestion` and preserve the order even when the workflow returns to an earlier app. Use one block per recorded segment and cue the relevant moments. After G3 compare `review_production_shot` frames with the actual words. Cite frame times and revise unsupported claims. Watch `render_rough_cut` for pacing before final delivery.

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
