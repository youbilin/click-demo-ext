import { createHash } from 'node:crypto';
import { parseNarrationMarkup } from '../../core/captions.js';
import { animaticSize, checkRecording, planningInputs } from '../production.mjs';
import { resolveProjectAsset } from '../workspace.mjs';
import { defaultFfmpegBinary, runMediaCommand } from './media.mjs';
import { renderSceneKeyframes } from './stage-composer.mjs';

async function sampleRecording(dir, scene, signal) {
  await checkRecording(dir, scene);
  const path = resolveProjectAsset(dir, scene.src);
  const images = [];
  for (const progress of [0.05, 0.5, 0.95]) {
    const timeMs = Math.round(scene.durationMs * progress);
    const sourceMs = (scene.trimStartMs ?? 0) + timeMs * (scene.playbackRate ?? 1);
    const { stdout } = await runMediaCommand(defaultFfmpegBinary(), ['-v','error','-ss',String(sourceMs / 1000),
      '-i',path,'-map','0:v:0','-frames:v','1','-vf','scale=960:960:force_original_aspect_ratio=decrease',
      '-f','image2pipe','-c:v','png','pipe:1'], { signal, maxBytes: 5000000 });
    if (!stdout.length) throw new Error('No frame at recording offset ' + sourceMs);
    images.push({ progress, timeMs, sourceMs, bytes: stdout, mimeType: 'image/png' });
  }
  return images;
}

export async function reviewShot(path, { shotId, expectedRevision, privacyReviewed, signal, configDir }) {
  const inputs = planningInputs(path, { expectedRevision });
  const { project, projectDir, savedBoard, brief } = inputs;
  if (!savedBoard) throw new Error('Review requires an approved G3 storyboard.');
  const shot = savedBoard.shots.find(s => s.id === shotId);
  if (!shot) throw new Error('Unknown shotId.');
  const scene = project.tracks.visual.find(s => shot.captureId ? s.id === shot.captureId : s.props?.shotId === shot.id);
  if (!scene || scene.durationMs + (scene.type === 'capture-step' ? scene.holdMs ?? 1400 : 0) !== shot.durationMs) throw new Error('Build the matching scene first.');
  const recording = scene.type === 'video-clip';
  if (recording && privacyReviewed !== true) throw new Error('Review recording privacy locally before setting privacyReviewed.');
  const [width,height] = animaticSize(project);
  const images = recording ? await sampleRecording(projectDir, scene, signal) : (await renderSceneKeyframes(inputs,
    { sceneId: scene.id, progress: [0.05,0.5,0.95], width, height, titleCards: false, configDir, signal })).images;
  const current = planningInputs(path, { expectedRevision: project.revision });
  if (!current.savedBoard) throw new Error('Storyboard changed while sampling.');
  const block = project.script.blocks.find(b => b.id === shot.blockId);
  const narration = parseNarrationMarkup(block.text);
  const hashes = images.map(image => createHash('sha256').update(image.bytes).digest('hex'));
  return { revision: project.revision, shotId, sceneId: scene.id, source: recording ? 'recording-source' : 'stage',
    narration: narration.plainText, cues: narration.cues, expected: shot.captureGoal || shot.purpose || brief.outcome || brief.keyQuestion,
    images, hashes, warnings: new Set(hashes).size === 1 ? ['All sampled frames are identical. Check visible progress.'] : [],
    review: 'Inspect the images against narration and expected outcome. Cite a frame for each observation. Flag unreadable or missing results and privacy concerns. Samples alone do not approve this shot.' };
}
