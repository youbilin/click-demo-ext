# Cold-Read Stranger Visual Audit Protocol (`sn-code-video` Standard)

Never trust your own mental model of what the code *intended* to draw. Pixels are the only evidence.

## The 5-Question Cold-Read Gate (Run via `cold_read_audit` + `Read` on 1080p Still)
1. **3-Second Blind Read**: Look at the 1080p hero still as a total stranger. What is the main subject? Does it look like studio illustration / real high-poly 3D, or like crude geometric boxes / plastic plumbing pipes / toys?
2. **Anti-PPT Check**: Does the screen have a top title bar + 3-line subtitle paragraph + 2 static bordered cards? If you mute the video, is the screen *acting out an event* or asking viewers to *read a slide*?
3. **Audience Comprehension**: Would a non-programmer understand every single word on screen in 1.5 seconds?
4. **Palette & Exposure**: Is there at most 1 signature accent color? Are phone screens crisp and legible with zero white Bloom blowout?
5. **2–3 Second Action Cadence**: Look across the Contact Sheet — does a real causal visual change happen every 2–3 seconds, or does the same layout sit frozen for 10 seconds?

**Hard Gate**: If Q1 or Q2 fails, DO NOT render the full MP4. Switch to AI illustrated sprites (`generate_scene_art` + `createStage25D`), real `.glb` high-poly models (`loadModel3D`), or Blender `bpy` (`render_blender_shot`), then re-run `cold_read_audit`.
