# `.glb` High-Poly Asset Library & Optional Blender (`bpy`) Guide

## 1. Loading Real `.glb` Models (`cv/models-3d`)
- Call `list_3d_assets` to discover built-in CC0/MIT models + `~/.clickvideo/models-3d/` + project `assets/models/`.
- Call `import_3d_asset` to validate and import local `.glb` models.
- Inside any `code-scene`, load and auto-normalize with:
  ```js
  import { loadModel3D } from 'cv/models-3d';
  const model = await loadModel3D('models-3d/monolith-rack', {
    context,
    targetHeight: 4.0,
    restOnFloor: true,
    screenMaterialName: 'Screen',
    screenCanvas, // optional dynamic CanvasTexture
  });
  ```
- **Hard Ban**: Never hand-craft plastic `TubeGeometry` pipes or toy `Padlock` meshes with raw Three.js primitives.

## 2. Optional Headless Blender (`render_blender_shot`)
- Always pass `previewFrames: [1, 30, 60]` first for fast Cold-Read approval before rendering full sequences.
- When `attachToTimeline: true`, the encoded H.264 MP4 attaches cleanly as a `video-clip` on ClickVideo's shared timeline (sharing voiceover, Songti/Kaiti subtitles, and Score Engine music).
- If Blender is not installed on the machine, `render_blender_shot` cleanly reports `{ available: false }` so you seamlessly fall back to `.glb` Three.js GPU WebGL or `createStage25D`.
