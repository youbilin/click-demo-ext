"""Worked Example C: Deterministic Headless Blender (`bpy`) Studio Shot for ClickVideo v5."""
import math
import os
import sys
import bpy

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
def get_arg(flag, default):
    return argv[argv.index(flag) + 1] if flag in argv and argv.index(flag) + 1 < len(argv) else default

out_dir = get_arg("--output", ".")
width = int(get_arg("--width", "1920"))
height = int(get_arg("--height", "1080"))
fps = int(get_arg("--fps", "30"))
frames = int(get_arg("--frames", "60"))
preview_raw = get_arg("--preview-frames", "")
target_frames = [int(x) for x in preview_raw.split(",") if x.strip()] if preview_raw else list(range(1, frames + 1))

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.engine = "BLENDER_EEVEE_NEXT" if "BLENDER_EEVEE_NEXT" in dir(bpy.types) else "CYCLES"
if scene.render.engine == "CYCLES":
    scene.cycles.samples = 32 if preview_raw else 64
    scene.cycles.use_denoising = True
scene.render.resolution_x = width
scene.render.resolution_y = height
scene.render.fps = fps
scene.render.image_settings.file_format = "PNG"

# Minimal studio key light + camera + chamfered architectural subject
bpy.ops.mesh.primitive_cube_add(size=2.0, location=(0, 0, 1.0))
hero = bpy.context.active_object
bpy.ops.object.modifier_add(type="BEVEL")
hero.modifiers["Bevel"].width = 0.14
hero.modifiers["Bevel"].segments = 4

bpy.ops.object.light_add(type="AREA", location=(4.0, -4.0, 5.5))
bpy.context.active_object.data.energy = 600.0

bpy.ops.object.camera_add(location=(0.0, -6.5, 2.4))
cam = bpy.context.active_object
cam.rotation_euler = (math.radians(78), 0.0, 0.0)
scene.camera = cam

for frame in target_frames:
    u = (frame - 1) / max(1, frames - 1)
    hero.rotation_euler = (0.0, 0.0, u * math.pi * 0.65)
    scene.frame_set(frame)
    scene.render.filepath = os.path.join(out_dir, f"frame_{frame:04d}.png")
    bpy.ops.render.render(write_still=True)
