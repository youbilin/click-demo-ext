#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { createSecretStore, getUserPresets, writeUserConfig } from './config/index.mjs';
import { synthesizeVoiceover } from './ai-router/tts.mjs';
import { mixProjectAudio, exportMuxedVideo } from './render/audio-mixer.mjs';
import { addPresetScene, listVisualSkills } from './scenes.mjs';
import { renderVideo, renderSceneKeyframes } from './render/stage-composer.mjs';
import { initProduction, gateStatus } from './production.mjs';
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
    case 'create': result = initProduction(args[0], { title: args[1] || 'New video', genreId: args[2], expectedRevision: 0 }); break;
    case 'gate-status': result = gateStatus(args[0]); break;
    case 'skills': result = listVisualSkills(); break;
    case 'add-scene': result = addPresetScene(args[0], { skillId: args[1], props: JSON.parse(readFileSync(args[2], 'utf8')) }); break;
    case 'keyframes': result = await renderSceneKeyframes(args[0], { sceneId: args[1] === '--force' ? undefined : args[1], force: args.includes('--force') }); result.images = result.images.map(({ bytes, ...image }) => image); break;
    case 'render': {
      const renderOpts = { force: args.includes('--force'), outputPath: args[1] && !args[1].startsWith('--') ? args[1] : undefined };
      for (let i = 1; i < args.length; i += 1) {
        if (args[i] === '--preset' && args[i + 1]) renderOpts.preset = args[++i];
        else if (args[i] === '--encoder' && args[i + 1]) renderOpts.encoder = args[++i];
        else if (args[i] === '--pipeline' && args[i + 1]) renderOpts.pipeline = args[++i];
        else if (args[i] === '--workers' && args[i + 1]) renderOpts.workers = Number(args[++i]);
        else if (args[i] === '--fps' && args[i + 1]) renderOpts.fps = Number(args[++i]);
      }
      result = await renderVideo(args[0], { ...renderOpts, onProgress: (event) => { if (event.frame % 60 === 1 || event.frame === event.frameCount) console.error(`Rendering ${Math.round(event.progress * 100)}% (${event.pipeline || 'auto'} · ${event.encoder || 'auto'} · ${event.fpsMeasured || 0} fps)`); } });
      break;
    }
    case 'cover-frames': result = await selectBestCoverFrames(args[0]); break;
    case 'cover-plan': result = await planCoverAssets(args[0], args[1] ? JSON.parse(readFileSync(args[1], 'utf8')) : {}); break;
    case 'cover': result = await composeCover(args[0], args[1] ? JSON.parse(readFileSync(args[1], 'utf8')) : {}); break;
    case 'record-web': result = await autoRecorder.autoRecordWebFlow(args[0], JSON.parse(readFileSync(args[1], 'utf8'))); break;
    case 'transcribe': result = await transcribeAudioTrack(args[0], args[1] ? JSON.parse(readFileSync(args[1], 'utf8')) : {}); break;
    default: result = { commands: ['presets [configDir]', 'configure patch.json [configDir]', 'set-secret secretRef [configDir] (credential on stdin)', 'create projectDir [title] [genreId]', 'gate-status projectDir', 'skills', 'add-scene projectDir skillId props.json', 'keyframes projectDir [sceneId] [--force]', 'tts projectDir [configDir]', 'mix-audio projectDir [output.wav]', 'mux-audio video.mp4 audio.wav output.mp4', 'render projectDir [output.mp4] [--force]'] };
  }
  console.log(JSON.stringify(result, (key, value) => key === 'previewBytes' ? undefined : value, 2));
} catch (error) { console.error(JSON.stringify({ error: error.message })); process.exitCode = 1; }
