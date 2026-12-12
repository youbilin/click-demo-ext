# Musical Transition SFX Mapping & Restraint Rules

| Visual Transition | Default Musical SFX | Behavior |
|---|---|---|
| Chapter start (`chapter-divider` / new `chapterId`) | `swell` + `impact` | Reverse chord swell into downbeat impact (capped at `maxImpacts`, then `softImpact`) |
| `iris` | `bloom` | Soft in-key 3-note bell arpeggio |
| `zoom-through` | `glide` | Gentle upward triangle-wave pitch glide (+4 semitones) |
| `slats` | `harp` | Fast in-key harp sweep (alternates ascending/descending) |
| `slide-wipe` / `whip-pan` | `hatRoll` | Tight 4-hit crescendo closed-to-open hi-hat roll |
| `glitch-cut` | `glitch` | 95ms controlled square-wave micro-glitch burst |
| `ink-wipe` | `bloom` / `swell` | Soft bell bloom or short reverse chord swell |
| `cut` / `push` / `crossfade` | **Silence (Preferred)** | Lets narration and downbeat carry the edit cleanly |

**Hard Rules**:
- Keep ~40–50% of cuts silent (`cutsWithSfx / totalCuts <= 0.72`).
- Never trigger two identical transition SFX consecutively.
- Never use `soft-whoosh` > 2 times in a video.
