import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { ART_DIRECTIONS, AUDIENCE_PROFILES, createProject, ENERGY_LEVELS, GROUND_VARIANTS, normalizeScoreConfig, SCENE_THEMES, TRANSITION_SFX, TRANSITION_TYPES } from '../packages/core/model.js';
import { readProject, writeProject, createCheckpoint, restoreCheckpoint } from '../packages/engine/workspace.mjs';
import { readUserConfig, getUserPresets } from '../packages/engine/config/index.mjs';
import { setScriptBlocks, setTeleprompterScript, planCameraClusters, updateInputStep, setWebcamLayout, setBgmAndSfx, dubbingStatus } from '../packages/engine/editing.mjs';
import { listVisualSkills, addCodeSceneChecked, addPresetSceneChecked } from '../packages/engine/scenes.mjs';
import { listAllStyleSkills, listBgmTracks, resolveStyleSkill } from '../packages/engine/assets-library.mjs';
import { applyStylePresetToProject } from '../packages/engine/style-resolver.mjs';
import { initProduction, gateStatus, submitGateArtifact, approveGate, planningInputs, renderRoughCut, renderCapturePreview, GATES } from '../packages/engine/production.mjs';
import { planStoryboard } from '../packages/engine/storyboard-planner.mjs';
import { inventory, documentAsset, searchAssets, reuseAsset } from '../packages/engine/project-assets.mjs';
import { desktopFlow } from '../packages/engine/desktop-flow.mjs';
import { GENRES } from '../packages/engine/genre-resolver.mjs';
import { planStoryBrief } from '../packages/engine/story-brief.mjs';
import { planRequest, sourceKinds } from '../packages/engine/production-planner.mjs';
import { captureKinds, visualModes } from '../packages/engine/visual-plan.mjs';
import { generateSceneArt, listArtAssets } from '../packages/engine/art-pipeline.mjs';
import { import3dAsset, list3dAssets } from '../packages/engine/models-3d-library.mjs';
import { renderBlenderShot } from '../packages/engine/render/blender-runner.mjs';
import { bridgeRequest, readRuntime } from '../packages/engine/bridge/client.mjs';

const string = { type: 'string' }, boolean = { type: 'boolean' }, object = { type: 'object' };
const number = (minimum, maximum) => ({ type: 'number', minimum, maximum });
const enumeration = (values) => ({ type: 'string', enum: values });
const common = { projectPath: string, expectedRevision: { type: 'integer', minimum: 0 }, configDir: string };
const block = { type: 'object', required: ['text'], properties: { id: string, sceneId: string, factRefs: { type: 'array', items: string }, beats: { type: 'array', items: object }, text: { ...string, maxLength: 16000 }, cueNote: string } };
const blocks = { type: 'array', maxItems: 400, items: block };
const cameraBlock = { type: 'object', required: ['startMs', 'endMs', 'keyframes'], properties: { id: string, startMs: number(0, 1800000), endMs: number(1, 1800000),
  keyframes: { type: 'array', minItems: 1, items: { type: 'object', properties: { timeMs: number(0, 1800000), fx: number(0, 1), fy: number(0, 1), scale: number(1, 2.6), easing: string } } } } };
function tool(name, description, properties = {}, required = ['projectPath'], readOnly = false) {
  return { name, description, inputSchema: { type: 'object', properties: { ...common, ...properties }, required },
    annotations: { readOnlyHint: readOnly, destructiveHint: name === 'restore_checkpoint', idempotentHint: readOnly,
      openWorldHint: ['synthesize_voiceover', 'transcribe_audio_track', 'plan_cover_assets', 'open_auth_browser', 'auto_record_web_flow', 'record_browser_step'].includes(name) } };
}
const production = { genreId: enumeration(GENRES), mode: enumeration(['strict', 'draft']) };
const phrases = { type: 'array', maxItems: 100, items: { ...string, minLength: 1, maxLength: 1000 } };
const purposes = { type: 'array', items: enumeration(sourceKinds), maxItems: sourceKinds.length };
const workflow = { type: 'array', minItems: 1, maxItems: 100, items: { type: 'object', additionalProperties: false,
  required: ['action','kind','result'], properties: { action: phrases.items, kind: enumeration(captureKinds), result: phrases.items,
    access: enumeration(['available','unknown','blocked']) } } };
export const V2_TOOLS = [
  tool('render_capture_preview', 'Review recorded footage with audio after G0 machine checks. Capture-only, no webcam, DRAFT mark, no approvals. Confirm local privacy review first.',
    { privacyReviewed: boolean }, ['projectPath','expectedRevision','privacyReviewed']),
  tool('search_project_assets', 'Search documented media in selected projects by name, attribution or license. Group exact copies by SHA-256. Excludes missing, modified and raw event files.', {
    projectPaths: { type: 'array', minItems: 1, maxItems: 32, items: phrases.items }, query: string, kind: enumeration(['image','video','audio','model']),
    offset: { type: 'integer', minimum: 0 }, limit: { type: 'integer', minimum: 1, maximum: 100 },
  }, ['projectPaths'], true),
  tool('reuse_project_asset', 'Copy one documented asset to another project after privacy and rights confirmation. Preserve attribution without adding a timeline clip or recording evidence.', {
    sourceProjectPath: phrases.items, sourceRevision: common.expectedRevision, src: string, digest: string, rightsConfirmed: boolean,
  }, ['projectPath','expectedRevision','sourceProjectPath','sourceRevision','src','digest','rightsConfirmed']),
  tool('rework_production_shot', 'After review, supply the three frame hashes, issue and complete revised scene source with all its assets. Recheck before committing and return a checkpoint and replacement frames. Recorded evidence requests a retake. No approval.', {
    shotId: string, issue: phrases.items, hashes: { type: 'array', minItems: 3, maxItems: 3, items: string },
    source: { ...string, maxLength: 2097152 }, props: object,
    assets: { type: 'array', maxItems: 100, items: { type: 'object', required: ['name', 'dataUrl'], properties: { name: string, dataUrl: string } } },
  }, ['projectPath','expectedRevision','shotId','issue']),
  tool('desktop_flow', 'Coordinate one active native take. Start with sessionId, scope and available workflow. On perform, operate the current action through an authorized desktop tool or human. Report flowId, index, observation and visible. On await-capture, poll with sessionId until a new frame advances the step. Never repeat an action for a frame. Inspect before retry and stop on request-help. Does not send keystrokes or approve evidence.', {
    sessionId: string, scope: enumeration(['window','display','region']), workflow, flowId: string,
    index: { type: 'integer', minimum: 0 }, observation: phrases.items, visible: boolean,
  }, ['sessionId']),
  tool('list_project_assets', 'List local project assets, references, SHA-256, missing files and credit status. Follow nextOffset. No image bytes or recorded events included.', {
    kind: enumeration(['image','video','audio','model','events']), offset: { type: 'integer', minimum: 0 }, limit: { type: 'integer', minimum: 1, maximum: 200 },
  }, ['projectPath'], true),
  tool('document_project_asset', 'Record a supplied source and license note for one exact project asset. Use the digest and revision from list_project_assets. Never infer permission.', {
    src: string, digest: string, source: phrases.items, license: phrases.items,
  }, ['projectPath','expectedRevision','src','digest','source','license']),
  tool('render_rough_cut', 'After G3 and scene construction, render a separate 540p30 DRAFT MP4 with audio for user review. Never overwrites the animatic or supplies a release receipt.'),
  tool('review_production_shot', 'After G3, return three real frames, narration, cue offsets and intended result for visual review. For raw recording frames confirm local privacy review first. No automatic QA pass.',
    { shotId: string, privacyReviewed: boolean }, ['projectPath','shotId']),
  tool('desktop_recording', 'Control ClickVideo Desktop. selector opens the visible picker only; the user chooses scope, steps/video and audio and confirms. Check status for sessionId before pause/resume/result/stop. result queues a step, not a video snapshot. Never retry blindly after a timeout.', {
    action: enumeration(['selector','status','pause','resume','result','stop']), scope: enumeration(['window','display','region']), sessionId: string,
  }, ['action']),
  tool('plan_production', 'Read-only: pass request plus explicit requirements for a proposal OR projectPath for material gaps, G3 draft and review. Bind each verified capture to a block and goal via bindings; pass storyboard to review edits. No approval or writes.', {
    bindings: { type: 'array', maxItems: 400, items: { type: 'object', required: ['blockId'], additionalProperties: false,
      properties: { blockId: string, kind: enumeration(sourceKinds), captureId: string, captureGoal: string, purpose: string } } },
    storyboard: { type: 'object', required: ['shots'], properties: { shots: { type: 'array', maxItems: 400, items: object } } },
    request: { ...string, maxLength: 16000 }, purposes,
    interpretation: { type: 'object', additionalProperties: false, description: 'Agent hypotheses, separate from explicit requirements. Supply ordered actions and visible results. Resolve nextQuestion and replan.',
      properties: { workflow, audience: enumeration(AUDIENCE_PROFILES), outcome: phrases.items, scope: enumeration(['window','region','display']) } },
    requirements: { type: 'object', additionalProperties: false, properties: { topic: string, genreId: production.genreId,
      audience: enumeration(AUDIENCE_PROFILES), keyQuestion: string, outcome: string, durationTargetSec: number(1, 1800),
      visualMode: enumeration(visualModes), captureGoals: phrases, mustInclude: phrases, mustAvoid: phrases } },
  }, [], true),
  tool('init_production', 'Create or upgrade a workspace to a v6 production. Default: strict. Draft skips G4/G5 and watermarks renders.', { ...production, title: string, canvas: object }, ['projectPath','genreId']),
  tool('gate_status', 'Check gates and captures by kind: desktop or browser steps (including hold), continuous native recordings (timeline duration). Bind captureId=sceneId and G0 captureGoal. Review steps via get_step_screenshot and recordings in Studio.', {}, ['projectPath'], true),
  tool('submit_gate_artifact', 'Submit v6 gate JSON. G2 reads script blocks, G4/G5 read production media, G6 checks actual scenes. Submit {} for these gates.', { gate: enumeration(GATES), artifact: object }, ['projectPath','gate','artifact']),
  tool('approve_gate', 'Only after explicit user review: approve or reject a gate with a note. For G8 release supply renderHash from render_video.production.renderHash.', { gate: enumeration(GATES), confirmed: boolean, reject: boolean, note: string, renderHash: string }, ['projectPath','gate','confirmed','note','expectedRevision']),
  tool('get_user_presets', 'Read public AI/style/brand defaults and credential availability. Secrets and secretRef are excluded.', {}, [], true),
  tool('create_project', 'Create a strict v6 production workspace (product-demo by default).', { ...production, workspaceDir: string, title: string, description: string,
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
  tool('list_visual_skills', 'List all 20 built-in offline visual skills merged with local user (~/.clickvideo/skills/) skills, including props schemas, variants, cuesHint, source, category, tags and themes.', {}, [], true),
  tool('add_preset_scene', 'Insert or replace a visual preset after three actual Chromium keyframe checks and deterministic reverse-seek validation.', {
    skillId: string, props: object, durationMs: number(1, 1800000), theme: string, index: { type: 'integer', minimum: 0 }, replaceSceneId: string,
    transition: object, groundVariant: enumeration(GROUND_VARIANTS), energyLevel: enumeration(ENERGY_LEVELS), chapterId: string, chapterTitle: string,
    audioLeadMs: number(0, 600), audioTailMs: number(0, 600),
  }, ['projectPath', 'skillId']),
  tool('add_code_scene', 'Inject custom HTML/CSS/Canvas/Three.js implementing init/seek/destroy. Validate three frames before changing project head; invalid or cumulative scenes leave the head unchanged.', {
    source: { ...string, maxLength: 2097152 }, sourcePath: string, props: object, durationMs: number(1, 1800000), theme: string,
    index: { type: 'integer', minimum: 0 }, replaceSceneId: string, transition: object, groundVariant: enumeration(GROUND_VARIANTS),
    energyLevel: enumeration(ENERGY_LEVELS), chapterId: string, chapterTitle: string, audioLeadMs: number(0, 600), audioTailMs: number(0, 600),
    assets: { type: 'array', maxItems: 100, items: { type: 'object', required: ['name', 'dataUrl'], properties: { name: string, dataUrl: string } } },
  }),
  tool('render_scene_keyframes', 'Render multimodal keyframes at 15%, 50%, 85% for a scene or the complete video; inspect overflow and target occlusion.', {
    force: boolean, sceneId: string, progress: { type: 'array', minItems: 1, maxItems: 12, items: number(0, 1) }, outputDir: string, width: number(2, 7680), height: number(2, 7680),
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
    force: boolean, outputPath: string, fps: { type: 'integer', enum: [24, 25, 30, 50, 60] }, width: number(2, 7680), height: number(2, 7680), audio: boolean,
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
  tool('list_style_skills', 'List all 9 built-in integrated Style Skills merged with local ~/.clickvideo/styles/ user styles (grounds, typography, transitions, music, captureSkin).', {}, [], true),
  tool('get_style_guide', 'Read a Style Skill full STYLE.md art direction guide, style.json tokens, and cv/kit quick reference so agents always follow current visual rules.', { styleId: string }, ['styleId'], true),
  tool('apply_style_preset', 'Apply a Style Skill and optional WCAG-safe brandOverride across the entire project (canvas, unlocked code-scenes, capture-step styleSkin, captions, and Score Engine defaults).', {
    styleId: string, brandOverride: object, syncScenes: boolean, syncCapture: boolean, syncScore: boolean, syncCaptions: boolean,
  }, ['projectPath', 'styleId']),
  tool('configure_score', 'Configure shared-timeline Score Engine procedural music (preset, key, bpm, intensity, chapterArc, musical-restrained SFX) and per-scene energy levels, or switch to a local BGM track with beat-grid metadata.', {
    enabled: boolean, preset: string, key: string, bpm: number(60, 180), intensity: number(0.1, 1), seed: { type: 'integer', minimum: 1 },
    chapterArc: boolean, transitionSfxMode: enumeration(['musical-restrained', 'musical-full', 'legacy', 'none']), maxImpacts: { type: 'integer', minimum: 0, maximum: 16 },
    baseVolume: number(0, 1), duckingDb: number(-30, 0), sceneEnergyLevels: object, bgmTrackId: string,
  }),
  tool('audit_scene_motion', 'Run deterministic 6-9 timestamp DOM/visual/motion telemetry audit (empty first frame, overflow, caption safe-zone collision, contrast, mid-section static deadness, reverse-seek determinism) and return a 3x3 Contact Sheet PNG.', {
    sceneId: string, outputDir: string, width: number(2, 7680), height: number(2, 7680),
  }, ['projectPath'], true),
  tool('render_transition_strip', 'Render a 6-frame horizontal transition strip across [startMs - 60ms, startMs + durationMs + 60ms] for inspecting zoom-through, iris, slats, whip-pan, and cut continuity.', {
    sceneId: string, frames: { type: 'integer', minimum: 4, maximum: 8 }, outputDir: string, width: number(2, 7680), height: number(2, 7680),
  }, ['projectPath'], true),
  tool('audit_project_audio', 'Mix and audit project audio: integrated LUFS, true peak dBTP, NaN/clipping count, voice-to-BGM SNR, section RMS contrast, transition SFX stats, and an annotated showspectrumpic spectrogram PNG.', {
    outputDir: string, spectrogram: boolean,
  }, ['projectPath'], true),
  tool('plan_story_brief', 'Start with previewOnly=true for incomplete briefs. Resolve questions with user before G0. Product and tech require keyQuestion and visualMode. For real UI prefer capture or mixed; captureGoals list visible results to record before G3. Never silently substitute mock UI.', {
    previewOnly: boolean, visualMode: enumeration(visualModes), captureGoals: { type: 'array', items: string }, outcome: string, purposes, workflow,
    subStyle: string, durationTargetSec: number(0.1, 1800), sensitivity: string, keyQuestion: string,
    mustInclude: { type: 'array', items: string }, mustAvoid: { type: 'array', items: string }, deliverables: { type: 'array', items: string },
    topic: string, audience: enumeration(AUDIENCE_PROFILES), tone: string, maxOnScreenChars: { type: 'integer', minimum: 6, maximum: 80 },
    jargonPolicy: enumeration(['analogy-first', 'dual-label', 'direct-technical']), artDirection: enumeration(ART_DIRECTIONS),
    analogyMap: { type: 'array', maxItems: 40, items: object }, facts: { type: 'array', maxItems: 60, items: object },
  }, ['projectPath']),
  tool('generate_scene_art', 'Generate or attach Style-Locked illustrated art (backdrop or auto-matted transparent PNG sprite) via DashScope Wanx/Qwen-Image or Agent delegation for 2.5D parallax stages.', {
    prompt: string, name: string, kind: enumeration(['sprite', 'backdrop']), artDirection: enumeration(ART_DIRECTIONS),
    matteSubject: boolean, saveToLibrary: boolean, sourceImagePath: string, provider: string,
  }, ['projectPath']),
  tool('list_art_assets', 'List reusable illustrated sprites & backdrops from ~/.clickvideo/art/ and the current project assets/art/.', {}, [], true),
  tool('list_3d_assets', 'List built-in CC0/MIT + local ~/.clickvideo/models-3d/ + project .glb high-poly 3D model assets.', {}, [], true),
  tool('import_3d_asset', 'Validate binary glTF 2.0 (.glb) header and import a 3D model into ~/.clickvideo/models-3d/ or the current project assets/models/.', {
    sourcePath: string, id: string, name: string, category: string, screenMaterialName: string, scope: enumeration(['library', 'project']),
  }, ['sourcePath']),
  tool('render_blender_shot', 'Detect local Blender and execute a validated offline bpy script (fast previewFrames stills for Cold-Read approval or full H.264 MP4 clip attached to timeline).', {
    script: { ...string, maxLength: 524288 }, scriptPath: string, width: number(2, 7680), height: number(2, 7680), fps: { type: 'integer', enum: [24, 25, 30, 50, 60] },
    frames: { type: 'integer', minimum: 1, maximum: 3600 }, previewFrames: { type: 'array', maxItems: 12, items: { type: 'integer', minimum: 1 } },
    attachToTimeline: boolean, index: { type: 'integer', minimum: 0 },
  }, ['projectPath']),
  tool('cold_read_audit', 'v5 Cold-Read QA Gate: runs full motion + PPT-slop + jargon telemetry audit AND returns a native 1920x1080 hero still alongside the 5-point stranger Cold-Read checklist.', {
    sceneId: string, heroProgress: number(0.05, 0.95), outputDir: string, nativeWidth: number(320, 3840), nativeHeight: number(180, 2160),
  }, ['projectPath'], true),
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
  const singleBytes = value.contactSheetBytes || value.stripBytes || value.spectrogramBytes || null;
  const summary = JSON.parse(JSON.stringify(value, (key, item) => key === 'bytes' || key.endsWith('Bytes') ? undefined : item));
  const result = textResult(summary);
  if (singleBytes) {
    result.content.push({ type: 'image', mimeType: value.mimeType || 'image/png', data: Buffer.from(singleBytes).toString('base64') });
  }
  for (const row of images.slice(0, 12)) { const bytes = row.previewBytes || row.bytes; if (bytes) result.content.push({ type: 'image', mimeType: row.mimeType || 'image/png', data: Buffer.from(bytes).toString('base64') }); }
  return result;
}
export async function handleV2Tool(name, args, context) {
  const { resolvePath, textResult } = context, configDir = args.configDir || process.env.CLICKVIDEO_CONFIG_DIR;
  const options = { ...args, configDir, updatedBy: 'mcp', signal: context.signal, onProgress: context.onProgress };
  const path = args.projectPath && resolvePath(args.projectPath);
  if (path && !['create_project','init_production'].includes(name) && args.expectedRevision !== undefined && readProject(path).project.revision !== args.expectedRevision) throw new Error('The project changed. Reload before editing.');
  switch (name) {
    case 'get_user_presets': return textResult(getUserPresets(configDir));
    case 'init_production': {
      const saved = initProduction(path, { genreId: args.genreId, mode: args.mode, title: args.title, canvas: args.canvas, expectedRevision: args.expectedRevision });
      return textResult({ ...gateStatus(path), projectPath: path, revision: saved.revision });
    }
    case 'gate_status': return textResult(gateStatus(path, options));
    case 'desktop_flow': return textResult(await desktopFlow(options));
    case 'rework_production_shot': {
      const { reworkShot } = await import('../packages/engine/render/director-review.mjs');
      return mediaResult(await reworkShot(path, options), textResult);
    }
    case 'list_project_assets': return textResult(inventory(path, options));
    case 'search_project_assets': return textResult(searchAssets({ ...options, projectPaths: args.projectPaths.map(p => resolvePath(p)) }));
    case 'reuse_project_asset': return textResult(reuseAsset(path, { ...options, sourceProjectPath: resolvePath(args.sourceProjectPath) }));
    case 'document_project_asset': return textResult(documentAsset(path, options));
    case 'render_rough_cut': return textResult(await renderRoughCut(path, options));
    case 'render_capture_preview': return textResult(await renderCapturePreview(path, options));
    case 'review_production_shot': {
      const { reviewShot } = await import('../packages/engine/render/director-review.mjs');
      return mediaResult(await reviewShot(path, options), textResult);
    }
    case 'desktop_recording': return textResult(await bridgeRequest('/v1/desktop/recording', { configDir, method: 'POST', timeoutMs: 50000,
      body: { action: args.action, scope: args.scope, sessionId: args.sessionId } }));
    case 'plan_production': {
      if (path && (args.request != null || args.requirements || args.purposes || args.interpretation)) throw new Error('Use projectPath or request separately.');
      if (!path && (args.bindings || args.storyboard)) throw new Error('Review requires projectPath.');
      return textResult(path ? planStoryboard(planningInputs(path, options), args) : planRequest(args));
    }
    case 'submit_gate_artifact': return textResult(await submitGateArtifact(path, options));
    case 'approve_gate': return textResult(approveGate(path, options));
    case 'create_project': {
      const config = readUserConfig(configDir), project = createProject({ title: args.title || 'New video', description: args.description,
        canvas: { aspectRatio: args.aspectRatio || config.stylePresets.defaultAspectRatio, theme: args.theme || config.stylePresets.defaultTheme, ...args.canvas } });
      const dir = path || join(resolvePath(args.workspaceDir || config.workspaceDir), project.projectId);
      if (existsSync(join(dir, 'project.json')) || existsSync(join(dir, 'session.json'))) throw new Error('Choose a new project directory.');
      const saved = initProduction(dir, { project, mode: args.mode, genreId: args.genreId, expectedRevision: 0 });
      return textResult({ projectId: saved.projectId, projectPath: dir, revision: saved.revision, schemaVersion: 4, production: saved.production });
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
    case 'list_style_skills': return textResult({ styles: listAllStyleSkills({ configDir }) });
    case 'get_style_guide': {
      const resolved = resolveStyleSkill(args.styleId, { configDir });
      const guide = resolved.guideFile && existsSync(resolved.guideFile) ? readFileSync(resolved.guideFile, 'utf8') : '';
      return textResult({
        id: resolved.manifest.id,
        source: resolved.source,
        style: resolved.manifest,
        guideMarkdown: guide,
        kitImports: ['cv/kit', 'cv/icons', 'cv/motion', 'cv/style-backdrop', 'three', 'd3-shape', 'shiki'],
        supportedTransitions: TRANSITION_TYPES,
        supportedTransitionSfx: TRANSITION_SFX,
      });
    }
    case 'apply_style_preset': {
      const { project, projectDir } = readProject(path);
      const { project: next, style } = applyStylePresetToProject(project, {
        styleId: args.styleId,
        brandOverride: args.brandOverride,
        configDir,
        syncScenes: args.syncScenes !== false,
        syncCapture: args.syncCapture !== false,
        syncScore: args.syncScore !== false,
        syncCaptions: args.syncCaptions !== false,
      });
      const saved = writeProject(projectDir, next, { expectedRevision: project.revision, updatedBy: 'mcp' });
      return textResult({
        ok: true,
        projectId: saved.projectId,
        revision: saved.revision,
        theme: saved.canvas.theme,
        brandOverride: saved.canvas.brandOverride || null,
        derivedColors: style.derivedColors,
        captureSkin: saved.director?.styleSkin || null,
        score: saved.tracks.audio.score || null,
      });
    }
    case 'configure_score': {
      if (args.bgmTrackId && args.enabled === false) {
        const res = await setBgmAndSfx(path, { ...options, bgmTrackId: args.bgmTrackId });
        const loaded = readProject(path);
        if (loaded.project.tracks.audio.score) loaded.project.tracks.audio.score.enabled = false;
        const saved = writeProject(loaded.projectDir, loaded.project, { expectedRevision: loaded.project.revision, updatedBy: 'mcp' });
        return textResult({ ok: true, projectId: saved.projectId, revision: saved.revision, mode: 'bgm', bgm: saved.tracks.audio.bgm, score: saved.tracks.audio.score || null });
      }
      const { project, projectDir } = readProject(path);
      const mergedScore = normalizeScoreConfig({ ...(project.tracks.audio.score || {}), ...args });
      project.tracks.audio.score = mergedScore;
      if (args.sceneEnergyLevels && typeof args.sceneEnergyLevels === 'object') {
        for (const scene of project.tracks.visual) {
          const lvl = args.sceneEnergyLevels[scene.id];
          if (ENERGY_LEVELS.includes(lvl)) scene.energyLevel = lvl;
        }
      }
      const saved = writeProject(projectDir, createProject(project), { expectedRevision: project.revision, updatedBy: 'mcp' });
      return textResult({ ok: true, projectId: saved.projectId, revision: saved.revision, mode: mergedScore.enabled ? 'score-engine' : 'bgm', score: saved.tracks.audio.score });
    }
    case 'audit_scene_motion': {
      const { auditSceneMotion } = await import('../packages/engine/render/stage-composer.mjs');
      return mediaResult(await auditSceneMotion(path, {
        ...options, ...(args.outputDir ? { outputDir: resolvePath(args.outputDir) } : {}),
      }), textResult);
    }
    case 'render_transition_strip': {
      const { renderTransitionStrip } = await import('../packages/engine/render/stage-composer.mjs');
      return mediaResult(await renderTransitionStrip(path, {
        ...options, ...(args.outputDir ? { outputDir: resolvePath(args.outputDir) } : {}),
      }), textResult);
    }
    case 'audit_project_audio': {
      const { auditProjectAudio } = await import('../packages/engine/render/audio-audit.mjs');
      return mediaResult(await auditProjectAudio(path, {
        ...options, ...(args.outputDir ? { outputDir: resolvePath(args.outputDir) } : {}),
      }), textResult);
    }
    case 'plan_story_brief': return textResult(await planStoryBrief(path, args, options));
    case 'generate_scene_art': return mediaResult(await generateSceneArt(path, {
      ...options, ...(args.sourceImagePath ? { sourceImagePath: resolvePath(args.sourceImagePath) } : {}),
    }), textResult);
    case 'list_art_assets': return textResult({ assets: listArtAssets({ projectDir: path || null, configDir }) });
    case 'list_3d_assets': return textResult({ models: list3dAssets({ projectDir: path || null, configDir }) });
    case 'import_3d_asset': return textResult(import3dAsset({
      ...options, sourcePath: resolvePath(args.sourcePath), projectDir: path || null,
    }));
    case 'render_blender_shot': return mediaResult(await renderBlenderShot(path, {
      ...options, ...(args.scriptPath ? { scriptPath: resolvePath(args.scriptPath) } : {}),
    }), textResult);
    case 'cold_read_audit': {
      const { coldReadAudit } = await import('../packages/engine/render/stage-composer.mjs');
      return mediaResult(await coldReadAudit(path, {
        ...options, ...(args.outputDir ? { outputDir: resolvePath(args.outputDir) } : {}),
      }), textResult);
    }
    default: throw new Error(`Unknown v2 tool: ${name}`);
  }
}
