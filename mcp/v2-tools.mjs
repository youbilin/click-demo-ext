import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createProject, SCENE_THEMES } from '../packages/core/model.js';
import { readProject, writeProject, createCheckpoint, restoreCheckpoint } from '../packages/engine/workspace.mjs';
import { readUserConfig, getUserPresets } from '../packages/engine/config/index.mjs';
import { setScriptBlocks, setTeleprompterScript, planCameraClusters, updateInputStep, setWebcamLayout, setBgmAndSfx, dubbingStatus } from '../packages/engine/editing.mjs';
import { listVisualSkills, addCodeSceneChecked, addPresetSceneChecked } from '../packages/engine/scenes.mjs';
import { listBgmTracks } from '../packages/engine/assets-library.mjs';
import { bridgeRequest, readRuntime } from '../packages/engine/bridge/client.mjs';

const string = { type: 'string' }, boolean = { type: 'boolean' }, object = { type: 'object' };
const number = (minimum, maximum) => ({ type: 'number', minimum, maximum });
const enumeration = (values) => ({ type: 'string', enum: values });
const common = { projectPath: string, expectedRevision: { type: 'integer', minimum: 0 }, configDir: string };
const block = { type: 'object', required: ['sceneId', 'text'], properties: { id: string, sceneId: string, text: { ...string, maxLength: 16000 }, cueNote: string } };
const blocks = { type: 'array', maxItems: 400, items: block };
const cameraBlock = { type: 'object', required: ['startMs', 'endMs', 'keyframes'], properties: { id: string, startMs: number(0, 1800000), endMs: number(1, 1800000),
  keyframes: { type: 'array', minItems: 1, items: { type: 'object', properties: { timeMs: number(0, 1800000), fx: number(0, 1), fy: number(0, 1), scale: number(1, 2.6), easing: string } } } } };
function tool(name, description, properties = {}, required = ['projectPath'], readOnly = false) {
  return { name, description, inputSchema: { type: 'object', properties: { ...common, ...properties }, required },
    annotations: { readOnlyHint: readOnly, destructiveHint: name === 'restore_checkpoint', idempotentHint: readOnly,
      openWorldHint: ['synthesize_voiceover', 'transcribe_audio_track', 'plan_cover_assets', 'open_auth_browser', 'auto_record_web_flow', 'record_browser_step'].includes(name) } };
}
export const V2_TOOLS = [
  tool('get_user_presets', 'Read public AI/style/brand defaults and credential availability. Secrets and secretRef are excluded.', {}, [], true),
  tool('create_project', 'Create an empty Schema v4 workspace with project.json and immutable media folders.', { workspaceDir: string, title: string, description: string,
    aspectRatio: enumeration(['16:9', '9:16', '3:4', '1:1', '4:3']), theme: enumeration(SCENE_THEMES), canvas: object }, []),
  tool('create_checkpoint', 'Snapshot the current project before a batch edit. Returns a checkpoint ID for restore_checkpoint.', { label: string }),
  tool('restore_checkpoint', 'Restore a checkpoint as a new revision while retaining the previous project and immutable media.', { checkpointId: string }, ['projectPath', 'checkpointId']),
  tool('set_script_blocks', 'Bind narration and [pause] cues to visual scene IDs. Replace all blocks or merge by block ID; preserve recorded takes.', { blocks, merge: boolean, script: object }, ['projectPath', 'blocks']),
  tool('synthesize_voiceover', 'Generate incremental cached TTS, measured durations and word captions through the configured provider (supports Bailian/DashScope expressive tags stripped from captions).', { blockIds: { type: 'array', items: string },
    provider: enumeration(['dashscope-tts', 'openai-compatible', 'edge-tts-builtin', 'edge-tts-python', 'custom-script']), voice: string, speed: number(.5, 2), instructions: string, alignTimeline: boolean, concurrency: number(1, 5) }),
  tool('transcribe_audio_track', 'Generate word captions from a microphone/voice track using known-script VAD, native SenseVoice, Bailian/DashScope ASR, a compatible ASR API, or SRT/VTT. Explicit silence/retake cuts are reversible and synchronize picture/audio.', {
    trackId: string, audioPath: string, sceneId: string, script: string, provider: enumeration(['script-vad', 'sensevoice-onnx', 'dashscope-asr', 'openai-compatible']),
    subtitlePath: string, subtitles: string, preferScript: boolean, scriptAwareCorrection: boolean, removeSilence: boolean, removeRetakes: boolean, alignTimeline: boolean,
    language: string, autoDownload: boolean }),
  tool('set_bgm_and_sfx', 'Import/configure BGM (by file path or library bgmTrackId) and ducking, and select deterministic click/typing/transition sound styles.', { bgmPath: string, bgmTrackId: string, bgm: { type: 'array', items: object }, volume: number(0, 1), duckingDb: number(-40, 0), sfx: object }),
  tool('list_bgm_tracks', 'List all built-in and local user (~/.clickvideo/bgm/) BGM tracks with duration, mood, BPM and source metadata.', {}, [], true),
  tool('plan_camera_clusters', 'Plan calm/dynamic-pan/classic camera blocks or replace manual Z1 blocks. Nearby targets share a stable scale.', {
    mode: enumeration(['calm', 'dynamic-pan', 'classic']), policy: object, blocks: { type: 'array', items: cameraBlock } }),
  tool('update_input_step', 'Correct recorded typing, its speed or style/micro-frame replay. Protected fields remain masked.', { stepId: string, stepIndex: { type: 'integer', minimum: 1 },
    typedText: { ...string, maxLength: 16000 }, charDelayMs: number(12, 500), renderMode: enumeration(['style-typewriter', 'micro-clip']), input: object }),
  tool('set_webcam_layout', 'Set camera mask, corner, size, target avoidance and timed half/full-screen layout overrides.', { trackId: string, mask: enumeration(['circle', 'rounded-rect', 'none', 'portrait']), layout: object }),
  tool('list_visual_skills', 'List all 15 built-in offline visual skills merged with local user (~/.clickvideo/skills/) skills, including props schemas, source, category, tags and themes.', {}, [], true),
  tool('add_preset_scene', 'Insert or replace a visual preset after three actual Chromium keyframe checks and deterministic reverse-seek validation.', {
    skillId: string, props: object, durationMs: number(1, 1800000), theme: enumeration(SCENE_THEMES), index: { type: 'integer', minimum: 0 }, replaceSceneId: string,
  }, ['projectPath', 'skillId']),
  tool('add_code_scene', 'Inject custom HTML/CSS/Canvas/Three.js implementing init/seek/destroy. Validate three frames before changing project head; invalid or cumulative scenes leave the head unchanged.', {
    source: { ...string, maxLength: 2097152 }, sourcePath: string, props: object, durationMs: number(1, 1800000), theme: enumeration(SCENE_THEMES),
    index: { type: 'integer', minimum: 0 }, replaceSceneId: string, assets: { type: 'array', maxItems: 100, items: { type: 'object', required: ['name', 'dataUrl'], properties: { name: string, dataUrl: string } } },
  }),
  tool('render_scene_keyframes', 'Render multimodal keyframes at 15%, 50%, 85% for a scene or the complete video; inspect overflow and target occlusion.', {
    sceneId: string, progress: { type: 'array', minItems: 1, maxItems: 12, items: number(0, 1) }, outputDir: string, width: number(2, 7680), height: number(2, 7680),
  }, ['projectPath'], true),
  tool('select_best_cover_frames', 'Score redacted product frames and camera candidates, returning Top 3 with 200px multimodal previews.', {}, ['projectPath'], true),
  tool('plan_cover_assets', 'Plan a cover background. Default agent policy returns a native image generation delegation; configured/procedural routes save local assets. action=attach imports the agent image.', {
    action: enumeration(['plan', 'attach']), imagePath: string, kind: enumeration(['background', 'portrait']), prompt: string, negativePrompt: string, aspectRatio: string,
    agentCall: boolean, provider: string,
  }),
  tool('compose_cover', 'Compose one to four cover templates with real product UI, optional portrait matting, local background and readable titles; return 200px feed previews.', {
    title: string, subtitle: string, badge: string, metric: string, productSrc: string, backgroundSrc: string, portraitSrc: string, backgroundImagePath: string, portraitImagePath: string,
    mattePortrait: boolean, templates: { type: 'array', maxItems: 4, items: enumeration(['tech-creator-split', 'keynote-hero-float', 'github-radar-card', 'editorial-magazine']) },
    aspectRatios: { type: 'array', maxItems: 3, items: enumeration(['16:9', '3:4', '9:16']) },
  }),
  tool('render_video', 'Render deterministic MP4 with unified dual-pipeline (Skia Fast Track + parallel Chromium DOM workers), hardware-probed H.264, typing, camera, word captions, TTS/BGM/SFX. Verify exact frame count and AAC; cancellation preserves earlier exports.', {
    outputPath: string, fps: { type: 'integer', enum: [24, 25, 30, 50, 60] }, width: number(2, 7680), height: number(2, 7680), audio: boolean,
    preset: enumeration(['draft', 'master']),
    encoder: enumeration(['auto', 'libx264', 'h264_nvenc', 'h264_qsv', 'h264_amf', 'h264_videotoolbox', 'h264_vaapi']),
    workers: { type: 'integer', minimum: 1, maximum: 4 },
    pipeline: enumeration(['auto', 'chromium']),
  }),
  tool('open_auth_browser', 'Open a visible login browser; action=save stores encrypted cookies/localStorage/IndexedDB outside the project, action=close disconnects. No credentials are returned.', {
    action: enumeration(['open', 'save', 'close']), url: string, sessionId: string, authProfile: string, cdpUrl: string, close: boolean,
  }, []),
  tool('auto_record_web_flow', 'Record 1..300 navigate/click/type/wait/scroll/capture_result actions in a 2x browser or local CDP tab. All before/after pixels pass DOM and OCR redaction.', {
    url: string, cdpUrl: string, authProfile: string, sessionId: string, keepOpen: boolean, headless: boolean,
    actions: { type: 'array', minItems: 1, maxItems: 300, items: { type: 'object', required: ['type'], properties: { type: enumeration(['navigate', 'click', 'type', 'wait', 'scroll', 'capture_result']),
      selector: string, url: string, text: string, label: string, waitMs: number(0, 10000), x: number(-100000, 100000), y: number(-100000, 100000), charDelayMs: number(12, 200) } } },
  }, ['projectPath', 'actions']),
  tool('record_browser_step', 'Execute one safe exploratory browser action and return its image plus interactive DOM summary. Retain sessionId between calls; action=close ends an owned session.', {
    sessionId: string, url: string, cdpUrl: string, authProfile: string, headless: boolean, action: object,
  }),
  tool('set_teleprompter_script', 'Bind narration/cue notes to scenes and set font, scroll WPM, countdown, mirror and scene-by-scene/continuous dubbing.', { blocks,
    mode: enumeration(['scene-by-scene', 'continuous']), teleprompter: object }),
  tool('launch_teleprompter_dubbing', 'Ask the authenticated running desktop Engine to open its invisible teleprompter or ADR recording room.', {
    mode: enumeration(['scene-by-scene', 'continuous', 'teleprompter']), blockId: string,
  }),
  tool('get_dubbing_status', 'Return scene recording/retake status and take counts so an agent can continue captioning and exporting after human recording.', {}, ['projectPath'], true),
];
const recorders = new Map();
async function recorderFor(configDir) {
  const key = configDir || process.env.CLICKVIDEO_CONFIG_DIR || 'default';
  if (!recorders.has(key)) { const { AutoRecorder } = await import('../packages/engine/auto-recorder/index.mjs'); recorders.set(key, new AutoRecorder({ configDir })); }
  return recorders.get(key);
}
export async function closeBrowserSessions() { for (const recorder of recorders.values()) await recorder.closeAll(); recorders.clear(); }
const compact = ({ project, ...rest }) => rest;
function mediaResult(value, textResult) {
  const images = value.images || value.candidates || [...(value.products || []), ...(value.portraits || [])];
  const summary = JSON.parse(JSON.stringify(value, (key, item) => key === 'bytes' || key.endsWith('Bytes') ? undefined : item));
  const result = textResult(summary);
  for (const row of images.slice(0, 12)) { const bytes = row.previewBytes || row.bytes; if (bytes) result.content.push({ type: 'image', mimeType: row.mimeType || 'image/png', data: Buffer.from(bytes).toString('base64') }); }
  return result;
}
export async function handleV2Tool(name, args, context) {
  const { resolvePath, textResult } = context, configDir = args.configDir || process.env.CLICKVIDEO_CONFIG_DIR;
  const options = { ...args, configDir, updatedBy: 'mcp', signal: context.signal, onProgress: context.onProgress };
  const path = args.projectPath && resolvePath(args.projectPath);
  if (path && name !== 'create_project' && args.expectedRevision !== undefined && readProject(path).project.revision !== args.expectedRevision) throw new Error('The project changed. Reload before editing.');
  switch (name) {
    case 'get_user_presets': return textResult(getUserPresets(configDir));
    case 'create_project': {
      const config = readUserConfig(configDir), project = createProject({ title: args.title || 'New video', description: args.description,
        canvas: { aspectRatio: args.aspectRatio || config.stylePresets.defaultAspectRatio, theme: args.theme || config.stylePresets.defaultTheme, ...args.canvas } });
      const dir = path || join(resolvePath(args.workspaceDir || config.workspaceDir), project.projectId);
      if (existsSync(join(dir, 'project.json')) || existsSync(join(dir, 'session.json'))) throw new Error('Choose a new project directory.');
      const saved = writeProject(dir, project, { updatedBy: 'mcp' }); return textResult({ projectId: saved.projectId, projectPath: dir, revision: saved.revision, schemaVersion: 4 });
    }
    case 'create_checkpoint': return textResult(createCheckpoint(path, args.label));
    case 'restore_checkpoint': { const project = restoreCheckpoint(path, args.checkpointId, options); return textResult({ ok: true, projectId: project.projectId, revision: project.revision }); }
    case 'set_script_blocks': return textResult(compact(setScriptBlocks(path, options)));
    case 'set_teleprompter_script': return textResult(compact(setTeleprompterScript(path, options)));
    case 'plan_camera_clusters': { const result = planCameraClusters(path, options); return textResult({ ...compact(result), camera: result.project.tracks.camera }); }
    case 'update_input_step': { const result = updateInputStep(path, options); return textResult({ ...compact(result), input: (args.stepId ? result.project.steps.find((step) => step.id === args.stepId) : result.project.steps[(args.stepIndex || 1) - 1])?.input }); }
    case 'set_webcam_layout': { const result = setWebcamLayout(path, options); return textResult({ ...compact(result), webcam: result.project.tracks.webcam }); }
    case 'set_bgm_and_sfx': return textResult(compact(await setBgmAndSfx(path, { ...options, ...(args.bgmPath ? { bgmPath: resolvePath(args.bgmPath) } : {}) })));
    case 'list_bgm_tracks': return textResult({ tracks: await listBgmTracks({ configDir }) });
    case 'list_visual_skills': return textResult({ skills: listVisualSkills({ configDir }) });
    case 'add_code_scene': return mediaResult(await addCodeSceneChecked(path, { ...options, source: args.source || (args.sourcePath ? readFileSync(resolvePath(args.sourcePath), 'utf8') : '') }), textResult);
    case 'add_preset_scene': return mediaResult(await addPresetSceneChecked(path, options), textResult);
    case 'synthesize_voiceover': { const { synthesizeVoiceover } = await import('../packages/engine/ai-router/tts.mjs'); return textResult(await synthesizeVoiceover(path, options)); }
    case 'transcribe_audio_track': { const { transcribeAudioTrack } = await import('../packages/engine/ai-router/asr.mjs'); return textResult(await transcribeAudioTrack(path, {
      ...options, ...(args.audioPath ? { audioPath: resolvePath(args.audioPath) } : {}), ...(args.subtitlePath ? { subtitlePath: resolvePath(args.subtitlePath) } : {}),
    })); }
    case 'render_scene_keyframes': { const { renderSceneKeyframes } = await import('../packages/engine/render/stage-composer.mjs'); return mediaResult(await renderSceneKeyframes(path, {
      ...options, ...(args.outputDir ? { outputDir: resolvePath(args.outputDir) } : {}),
    }), textResult); }
    case 'render_video': { const { renderVideo } = await import('../packages/engine/render/stage-composer.mjs'); return textResult(await renderVideo(path, {
      ...options, fps: args.fps ? Number(args.fps) : undefined, ...(args.outputPath ? { outputPath: resolvePath(args.outputPath) } : {}),
    })); }
    case 'select_best_cover_frames': { const { selectBestCoverFrames } = await import('../packages/engine/cover-engine/index.mjs'); return mediaResult(await selectBestCoverFrames(path, options), textResult); }
    case 'plan_cover_assets': { const { planCoverAssets, attachCoverAsset } = await import('../packages/engine/ai-router/image.mjs');
      return textResult(args.action === 'attach' ? await attachCoverAsset(path, resolvePath(args.imagePath), options) : await planCoverAssets(path, { ...options, agentCall: args.agentCall !== false })); }
    case 'compose_cover': { const { composeCover } = await import('../packages/engine/cover-engine/index.mjs'); return mediaResult(await composeCover(path, {
      ...options, ...(args.backgroundImagePath ? { backgroundImagePath: resolvePath(args.backgroundImagePath) } : {}), ...(args.portraitImagePath ? { portraitImagePath: resolvePath(args.portraitImagePath) } : {}),
    }), textResult); }
    case 'open_auth_browser': return textResult(await (await recorderFor(configDir)).openAuthBrowser(options));
    case 'auto_record_web_flow': return textResult(await (await recorderFor(configDir)).autoRecordWebFlow(path, options));
    case 'record_browser_step': {
      const recorder = await recorderFor(configDir); if (args.action?.type === 'close') { await recorder.close(args.sessionId); return textResult({ status: 'closed' }); }
      const sessionId = args.sessionId || (await recorder.open(options)).sessionId;
      const value = await recorder.recordStep(path, { ...options, sessionId }), result = textResult({ ...value, image: undefined });
      result.content.push({ type: 'image', mimeType: value.image.mimeType, data: value.image.bytes.toString('base64') }); return result;
    }
    case 'launch_teleprompter_dubbing': {
      const { project } = readProject(path), runtime = readRuntime(configDir); if (!runtime) throw new Error('Open desktop Studio before launching the recording room.');
      return textResult(await bridgeRequest('/v1/teleprompter/launch', { runtime, method: 'POST', body: { projectId: project.projectId, mode: args.mode || project.script.teleprompter.dubbingMode, blockId: args.blockId } }));
    }
    case 'get_dubbing_status': return textResult(dubbingStatus(path));
    default: throw new Error(`Unknown v2 tool: ${name}`);
  }
}
