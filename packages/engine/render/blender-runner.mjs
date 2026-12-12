/**
 * ClickVideo v5 Optional Headless Blender (`bpy`) Offline Ray-Traced Render Bridge.
 *
 * Auto-detects local Blender installation (zero hard dependency — gracefully reports unavailable
 * so callers fall back cleanly to `.glb` Three.js GPU WebGL).
 * Supports sandboxed static validation of `bpy` scripts, fast preview still rendering, and full
 * MP4 clip rendering attached directly onto `tracks.visual[]` as a `video-clip`.
 */

import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createProject } from '../../core/model.js';
import { atomicWrite, readProject, resolveProjectAsset, writeProject } from '../workspace.mjs';
import { defaultFfmpegBinary, probeMedia, runMediaCommand } from './media.mjs';

const FORBIDDEN_PY_RE = [
  { re: /\bimport\s+subprocess\b|\bfrom\s+subprocess\b/i, msg: 'Blender script must not import subprocess.' },
  { re: /\b(?:urllib|requests|http\.client|socket|ftplib|smtplib)\b/i, msg: 'Blender script must be offline (no network libraries).' },
  { re: /\bos\.(?:system|popen|spawn|exec|remove|unlink)\b|\bshutil\.rmtree\b/i, msg: 'Blender script must not execute OS shell commands or delete files.' },
];

export function validateBlenderScript(source) {
  if (typeof source !== 'string' || !source.trim() || Buffer.byteLength(source) > 512 * 1024) {
    throw new Error('Blender Python script must be non-empty and under 512KB.');
  }
  for (const rule of FORBIDDEN_PY_RE) {
    if (rule.re.test(source)) throw new Error(rule.msg);
  }
  return { valid: true };
}

function candidateBlenderPaths(explicit) {
  const list = [explicit, process.env.CLICKVIDEO_BLENDER_PATH].filter(Boolean);
  if (process.platform === 'win32') {
    const base = 'C:\\Program Files\\Blender Foundation';
    if (existsSync(base)) {
      try {
        for (const sub of readdirSync(base).sort().reverse()) {
          const exe = join(base, sub, 'blender.exe');
          if (existsSync(exe)) list.push(exe);
        }
      } catch {}
    }
  } else if (process.platform === 'darwin') {
    list.push('/Applications/Blender.app/Contents/MacOS/Blender');
  }
  list.push('blender');
  return list;
}

/** Probes local Blender installation without throwing. */
export function detectBlender(explicitPath) {
  for (const bin of candidateBlenderPaths(explicitPath)) {
    try {
      const out = execFileSync(bin, ['--version'], { stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000, windowsHide: true }).toString('utf8');
      const m = /Blender\s+([\d.]+)/i.exec(out);
      if (m) {
        return { available: true, path: bin, version: m[1] };
      }
    } catch {}
  }
  return { available: false, path: null, version: null };
}

/**
 * Executes a validated Blender `bpy` script in headless background mode.
 * - If `previewFrames` is provided (e.g. `[1, 30, 60]`), renders fast PNG stills for Cold-Read approval.
 * - Otherwise renders all `frames` and encodes a clean H.264 MP4 clip, optionally attaching to `tracks.visual[]`.
 */
export async function renderBlenderShot(projectPath, {
  script = '',
  scriptPath = null,
  width = 1920,
  height = 1080,
  fps = 30,
  frames = 90,
  previewFrames = null,
  attachToTimeline = false,
  index,
  blenderPath,
  ffmpeg = defaultFfmpegBinary(),
  signal,
  timeoutMs = 300000,
} = {}) {
  const source = script || (scriptPath ? readFileSync(resolve(scriptPath), 'utf8') : '');
  validateBlenderScript(source);

  const info = detectBlender(blenderPath);
  if (!info.available) {
    return {
      ok: false,
      available: false,
      error: 'Blender is not installed on this machine. Install Blender 4.x or fall back to ClickVideo .glb Three.js GPU rendering.',
    };
  }

  const { project, projectDir } = readProject(projectPath);
  const runId = randomUUID().slice(0, 8);
  const workDir = resolveProjectAsset(projectDir, `clips/.blender_${runId}`);
  mkdirSync(workDir, { recursive: true });
  const pyFile = join(workDir, 'shot.py');
  atomicWrite(pyFile, source);

  try {
    const args = [
      '--background', '--factory-startup',
      '--python', pyFile,
      '--',
      '--output', workDir,
      '--width', String(Math.round(width)),
      '--height', String(Math.round(height)),
      '--fps', String(Math.round(fps)),
      '--frames', String(Math.max(1, Math.round(frames))),
      ...(Array.isArray(previewFrames) && previewFrames.length ? ['--preview-frames', previewFrames.join(',')] : []),
    ];
    await runMediaCommand(info.path, args, { signal, timeoutMs });

    const pngs = readdirSync(workDir).filter((f) => f.toLowerCase().endsWith('.png')).sort();
    if (!pngs.length) throw new Error('Blender script produced no PNG frames in the output directory.');

    if (Array.isArray(previewFrames) && previewFrames.length) {
      const images = pngs.slice(0, 12).map((name) => {
        const full = join(workDir, name);
        return { name, path: full, bytes: readFileSync(full), mimeType: 'image/png' };
      });
      return { ok: true, mode: 'preview', blenderVersion: info.version, images };
    }

    // Encode PNG sequence into H.264 MP4 clip inside project clips/
    const clipRel = `clips/blender_${runId}.mp4`;
    const clipAbs = resolveProjectAsset(projectDir, clipRel);
    mkdirSync(resolveProjectAsset(projectDir, 'clips'), { recursive: true });
    await runMediaCommand(ffmpeg, [
      '-v', 'error', '-y',
      '-framerate', String(Math.round(fps)),
      '-pattern_type', 'sequence',
      '-i', join(workDir, pngs[0].replace(/\d+(?=\.png$)/i, (d) => `%0${d.length}d`)),
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '18', '-movflags', '+faststart',
      clipAbs,
    ], { signal, timeoutMs: 180000 });

    const probed = await probeMedia(clipAbs, { signal });
    let sceneId = null;
    let revision = project.revision;
    if (attachToTimeline) {
      sceneId = `scn_bl_${runId}`;
      const scene = {
        id: sceneId,
        type: 'video-clip',
        src: clipRel,
        durationMs: Math.max(500, Math.round(probed.durationMs)),
        trimStartMs: 0,
        playbackRate: 1,
        label: `Blender 3D (${runId})`,
      };
      const pos = Number.isInteger(index) ? Math.max(0, Math.min(project.tracks.visual.length, index)) : project.tracks.visual.length;
      project.tracks.visual.splice(pos, 0, scene);
      const saved = writeProject(projectDir, createProject(project), { expectedRevision: project.revision, updatedBy: 'blender' });
      revision = saved.revision;
    }

    return {
      ok: true,
      mode: 'render',
      blenderVersion: info.version,
      src: clipRel,
      outputPath: clipAbs,
      durationMs: Math.round(probed.durationMs),
      frameCount: pngs.length,
      sceneId,
      revision,
    };
  } finally {
    try { if (existsSync(pyFile)) unlinkSync(pyFile); } catch {}
  }
}
