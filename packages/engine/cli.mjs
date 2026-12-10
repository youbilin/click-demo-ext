#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { createSecretStore, getUserPresets, writeUserConfig } from './config/index.mjs';
import { synthesizeVoiceover } from './ai-router/tts.mjs';
import { mixProjectAudio, exportMuxedVideo } from './render/audio-mixer.mjs';
import { addPresetScene, listVisualSkills } from './scenes.mjs';
import { renderVideo, renderSceneKeyframes } from './render/stage-composer.mjs';
import { createProject } from '../core/model.js';
import { writeProject } from './workspace.mjs';
import { selectBestCoverFrames, composeCover } from './cover-engine/index.mjs';
import { planCoverAssets } from './ai-router/image.mjs';
import { autoRecorder } from './auto-recorder/index.mjs';
import { transcribeAudioTrack } from './ai-router/asr.mjs';

const [command = 'help', ...args] = process.argv.slice(2);
try {
  let result;
  switch (command) {
    case 'presets': result = getUserPresets(args[0]); break;
    case 'configure': result = writeUserConfig(JSON.parse(readFileSync(args[0], 'utf8')), { configDir: args[1] }); result = getUserPresets(args[1]); break;
    case 'set-secret': result = await createSecretStore(args[1]).set(args[0], readFileSync(0, 'utf8').trim()); break;
    case 'tts': result = await synthesizeVoiceover(args[0], { configDir: args[1] }); break;
    case 'mix-audio': result = await mixProjectAudio(args[0], { outputPath: args[1] }); break;
    case 'mux-audio': result = await exportMuxedVideo(args[0], args[1], args[2]); break;
    case 'create': result = writeProject(args[0], createProject({ title: args[1] || 'New video' })); break;
    case 'skills': result = listVisualSkills(); break;
    case 'add-scene': result = addPresetScene(args[0], { skillId: args[1], props: JSON.parse(readFileSync(args[2], 'utf8')) }); break;
    case 'keyframes': result = await renderSceneKeyframes(args[0], { sceneId: args[1] }); result.images = result.images.map(({ bytes, ...image }) => image); break;
    case 'render': result = await renderVideo(args[0], { outputPath: args[1], onProgress: (event) => { if (event.frame % 60 === 1) console.error(`Rendering ${Math.round(event.progress * 100)}%`); } }); break;
    case 'cover-frames': result = await selectBestCoverFrames(args[0]); break;
    case 'cover-plan': result = await planCoverAssets(args[0], args[1] ? JSON.parse(readFileSync(args[1], 'utf8')) : {}); break;
    case 'cover': result = await composeCover(args[0], args[1] ? JSON.parse(readFileSync(args[1], 'utf8')) : {}); break;
    case 'record-web': result = await autoRecorder.autoRecordWebFlow(args[0], JSON.parse(readFileSync(args[1], 'utf8'))); break;
    case 'transcribe': result = await transcribeAudioTrack(args[0], args[1] ? JSON.parse(readFileSync(args[1], 'utf8')) : {}); break;
    default: result = { commands: ['presets [configDir]', 'configure patch.json [configDir]', 'set-secret secretRef [configDir] (credential on stdin)', 'create projectDir [title]', 'skills', 'add-scene projectDir skillId props.json', 'keyframes projectDir [sceneId]', 'tts projectDir [configDir]', 'mix-audio projectDir [output.wav]', 'mux-audio video.mp4 audio.wav output.mp4', 'render projectDir [output.mp4]'] };
  }
  console.log(JSON.stringify(result, (key, value) => key === 'previewBytes' ? undefined : value, 2));
} catch (error) { console.error(JSON.stringify({ error: error.message })); process.exitCode = 1; }
