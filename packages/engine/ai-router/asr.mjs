import { Worker } from 'node:worker_threads';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import WebSocket from 'ws';
import { alignKnownScript, captionsForVoiceover, parseNarrationMarkup, parseSubtitles, resolveCuesFromWords, silenceCuts, speechRegions } from '../../core/captions.js';
import { createProject } from '../../core/model.js';
import { normalizeTimeCuts, cutContains } from '../../core/time-edits.js';
import { redactMetadata } from '../../core/privacy-metadata.js';
import { atomicWrite, readProject, resolveProjectAsset, writeAsset, writeProject } from '../workspace.mjs';
import { readUserConfig, createSecretStore, DEFAULT_CONFIG_DIR, resolveDashScopeProfile, validateProviderUrl } from '../config/index.mjs';
import { boundedResponse, ensureModel } from '../models.mjs';
import { decodeAudio, probeMedia, runMediaCommand } from '../render/media.mjs';
import { alignProjectVoiceovers } from './tts.mjs';
import { correctScriptWords, detectRetakes } from './script-correction.mjs';
import { normalizeDashScopeWords, resolveDashScopeWsUrl, stripSpeechControlTags } from './dashscope-tts.mjs';

export const SENSEVOICE = Object.freeze({ id: 'sensevoice-int8-2025-09-09', license: 'Apache-2.0',
  filename: 'sensevoice-int8-2025-09-09.tar.bz2', size: 165783878,
  sha256: '7305f7905bfcf77fa0b39388a313f3da35c68d971661a65475b56fb2162c8e63',
  url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2025-09-09.tar.bz2',
  archiveRoot: 'sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2025-09-09' });
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex'), downloads = new Map();
export async function ensureSenseVoice(options = {}) {
  const configDir = resolve(options.configDir || DEFAULT_CONFIG_DIR), root = join(configDir, 'models'), modelDir = join(root, SENSEVOICE.id);
  const valid = () => {
    try { const manifest = JSON.parse(readFileSync(join(modelDir, 'manifest.json'), 'utf8'));
      return manifest.archiveHash === SENSEVOICE.sha256 && ['model.int8.onnx', 'tokens.txt'].every((name) => digest(readFileSync(join(modelDir, name))) === manifest.files[name]);
    } catch { return false; }
  };
  if (valid()) return { model: join(modelDir, 'model.int8.onnx'), tokens: join(modelDir, 'tokens.txt'), modelDir };
  if (downloads.has(configDir)) return downloads.get(configDir);
  const pending = (async () => {
    const archive = await ensureModel(SENSEVOICE, options); mkdirSync(root, { recursive: true });
    const stage = mkdtempSync(join(root, '.sensevoice-'));
    try {
      const names = ['model.int8.onnx', 'tokens.txt'];
      await runMediaCommand('tar', ['-xf', archive, '-C', stage, ...names.map((name) => `${SENSEVOICE.archiveRoot}/${name}`)], options);
      const extracted = join(stage, SENSEVOICE.archiveRoot), files = Object.fromEntries(names.map((name) => [name, digest(readFileSync(join(extracted, name)))]));
      atomicWrite(join(extracted, 'manifest.json'), JSON.stringify({ modelId: SENSEVOICE.id, license: SENSEVOICE.license, archiveHash: SENSEVOICE.sha256, files }));
      if (existsSync(modelDir)) { // A corrupted cache is retained for diagnosis; never used for inference.
        renameSync(modelDir, join(root, `.invalid_${SENSEVOICE.id}_${randomUUID()}`));
      }
      renameSync(extracted, modelDir);
      return { model: join(modelDir, names[0]), tokens: join(modelDir, names[1]), modelDir };
    } finally { rmSync(stage, { recursive: true, force: true }); }
  })(); downloads.set(configDir, pending);
  try { return await pending; } finally { downloads.delete(configDir); }
}
function nativeWords(result, startMs, durationMs) {
  const words = [], tokens = result.tokens || [], timestamps = result.timestamps || [], durations = result.durations || [];
  if (!tokens.length || timestamps.length !== tokens.length) return [];
  for (let i = 0; i < tokens.length; i++) {
    const raw = String(tokens[i]); if (/^<\|.*\|>$/.test(raw)) continue;
    const word = raw.replaceAll('▁', ' ').trim(); if (!word) continue;
    const from = startMs + Math.max(0, timestamps[i] * 1000), to = Math.min(startMs + durationMs,
      startMs + (durations[i] ? timestamps[i] + durations[i] : timestamps[i + 1] ?? durationMs / 1000) * 1000);
    if (to <= from) continue;
    const previous = words.at(-1);
    if (previous && !raw.startsWith('▁') && !/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(word + previous.word)) {
      previous.word += word; previous.endMs = Math.round(to);
    } else words.push({ word, startMs: Math.round(from), endMs: Math.round(to) });
  }
  return words;
}
export async function transcribeSenseVoice(samples, sampleRate, options = {}) {
  if (sampleRate !== 16000) throw new Error('SenseVoice input must be decoded to 16kHz mono PCM.');
  const files = await ensureSenseVoice(options), regions = speechRegions(samples, sampleRate, { minSilenceMs: 450 });
  if (!regions.length) return { words: [], text: '', alignment: 'sensevoice-ctc', modelId: SENSEVOICE.id };
  const chunks = [];
  for (const region of regions) for (let start = Math.max(0, region.startMs - 100); start < region.endMs; start += 28000) {
    const end = Math.min(samples.length / 16, region.endMs + 120, start + 28000);
    chunks.push({ startMs: start, samples: samples.slice(Math.floor(start * 16), Math.ceil(end * 16)) });
  }
  const responses = await new Promise((resolveResults, reject) => {
    const worker = new Worker(new URL('./sensevoice-worker.mjs', import.meta.url), { workerData: { ...files, chunks,
      language: options.language, numThreads: Math.max(1, Math.min(8, options.numThreads || 2)) }, resourceLimits: { maxOldGenerationSizeMb: 256 } });
    const rows = []; let settled = false;
    const finish = (error) => { if (settled) return; settled = true; clearTimeout(timer); options.signal?.removeEventListener('abort', abort);
      worker.terminate().then(() => error ? reject(error) : resolveResults(rows)); };
    const abort = () => finish(new Error('ASR cancelled.'));
    const timer = setTimeout(() => finish(new Error('SenseVoice inference timed out.')), options.timeoutMs || 180000);
    options.signal?.addEventListener('abort', abort, { once: true }); if (options.signal?.aborted) abort();
    worker.on('message', (message) => { if (message.error) return finish(new Error('SenseVoice inference failed. Check the local model and native runtime.'));
      if (message.done) return finish(); rows.push(message); options.onProgress?.({ phase: 'asr', done: rows.length, total: chunks.length }); });
    worker.on('error', (error) => finish(new Error(`SenseVoice worker failed: ${error.message.split('\n')[0]}`)));
    worker.on('exit', (code) => { if (!settled) finish(new Error(`SenseVoice worker exited before completion (${code}).`)); });
  });
  let estimated = false; const words = [], texts = [];
  for (const row of responses) {
    texts.push(row.result.text || ''); let timed = nativeWords(row.result, row.startMs, row.durationMs);
    if (!timed.length && row.result.text) { estimated = true;
      const chunk = chunks[row.index], aligned = alignKnownScript(row.result.text, chunk.samples, sampleRate);
      timed = aligned.words.map((word) => ({ ...word, startMs: word.startMs + row.startMs, endMs: word.endMs + row.startMs }));
    }
    words.push(...timed);
  }
  return { words, text: texts.join(' '), alignment: estimated ? 'sensevoice-vad-estimated' : 'sensevoice-ctc', modelId: SENSEVOICE.id };
}
export async function requestCompatibleTranscription(bytes, profile, options = {}) {
  const baseUrl = validateProviderUrl(profile.baseUrl); if (!baseUrl) throw new Error('Configure an ASR provider URL.');
  const key = await (options.secretStore || createSecretStore(options.configDir)).get(profile.secretRef);
  const form = new FormData(); form.append('file', new Blob([bytes], { type: 'audio/wav' }), 'narration.wav');
  form.append('model', profile.model || 'whisper-1'); form.append('response_format', 'verbose_json');
  form.append('timestamp_granularities[]', 'word'); if (options.language) form.append('language', options.language);
  let response;
  try { response = await (options.fetchImpl || fetch)(`${baseUrl}/audio/transcriptions`, { method: 'POST', body: form,
    headers: key ? { Authorization: `Bearer ${key}` } : {}, redirect: 'error',
    signal: options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(120000)]) : AbortSignal.timeout(120000) });
  } catch { throw new Error(options.signal?.aborted ? 'ASR cancelled.' : 'ASR provider could not be reached.'); }
  if (!response.ok) throw new Error(`ASR provider returned HTTP ${response.status}. Check its transcription model and credentials.`);
  const result = JSON.parse((await boundedResponse(response, 4 * 1024 * 1024, options.signal)).toString('utf8'));
  const words = (result.words || result.segments?.flatMap((segment) => segment.words || []) || []).map((word) => ({
    word: String(word.word || word.text || ''), startMs: Math.round((word.start ?? 0) * 1000), endMs: Math.round((word.end ?? 0) * 1000),
  })).filter((word) => word.word && word.endMs > word.startMs);
  return { text: String(result.text || ''), words, alignment: words.length ? 'provider' : 'vad-estimated' };
}

function float32ToPcm16(samples) {
  const out = Buffer.allocUnsafe(samples.length * 2);
  for (let i = 0; i < samples.length; i += 1) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    out.writeInt16LE(Math.round(s * (s < 0 ? 32768 : 32767)), i * 2);
  }
  return out;
}

/**
 * Alibaba Cloud Bailian / DashScope realtime duplex WebSocket ASR
 * (supports paraformer-realtime-v2 / fun-asr-realtime with word-level timestamps).
 */
export async function transcribeDashScopeAsr(samples, sampleRate, profile, {
  secretStore,
  configDir,
  language,
  signal,
  timeoutMs = 120000,
  websocketFactory = (url, opts) => new WebSocket(url, opts),
} = {}) {
  if (sampleRate !== 16000) throw new Error('DashScope ASR input must be decoded to 16kHz mono PCM.');
  const apiKey = await (secretStore || createSecretStore(configDir)).get(profile.secretRef);
  if (!apiKey) throw new Error('Configure your Alibaba Cloud Bailian / DashScope API Key in the OS vault first.');
  const wsUrl = resolveDashScopeWsUrl(profile.baseUrl);
  const pcm = float32ToPcm16(samples);
  const taskId = randomUUID().replaceAll('-', '');

  return new Promise((resolveResult, reject) => {
    const socket = websocketFactory(wsUrl, {
      handshakeTimeout: Math.min(15000, timeoutMs),
      maxPayload: 16 * 1024 * 1024,
      headers: { Authorization: `bearer ${apiKey}` },
    });
    const sentences = new Map();
    const texts = new Map();
    let settled = false;
    let started = false;

    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      try { socket.terminate(); } catch {}
      error ? reject(error) : resolveResult(value);
    };

    const abort = () => {
      if (started && socket.readyState === 1) {
        try {
          socket.send(JSON.stringify({
            header: { action: 'finish-task', task_id: taskId, streaming: 'duplex' },
            payload: { input: {} },
          }));
        } catch {}
      }
      finish(new Error(signal?.aborted ? 'ASR cancelled.' : 'DashScope ASR timed out.'));
    };

    const timer = setTimeout(abort, timeoutMs);
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) { abort(); return; }

    socket.on('error', () => finish(new Error('DashScope ASR connection failed. Check network access, endpoint URL, and API key.')));
    socket.on('unexpected-response', (_req, res) => {
      res.resume();
      finish(new Error(`DashScope ASR handshake failed (HTTP ${res.statusCode}). Check workspace URL and API key.`));
    });
    socket.on('close', () => finish(new Error('DashScope ASR closed before task-finished.')));

    socket.on('open', () => {
      if (settled) return;
      const parameters = {
        format: 'pcm',
        sample_rate: 16000,
        ...(language ? { language_hints: [language] } : {}),
        ...(profile.parameters || {}),
      };
      socket.send(JSON.stringify({
        header: { action: 'run-task', task_id: taskId, streaming: 'duplex' },
        payload: {
          task_group: 'audio',
          task: 'asr',
          function: 'recognition',
          model: profile.model || 'paraformer-realtime-v2',
          parameters,
          input: {},
        },
      }));
    });

    socket.on('message', (raw) => {
      if (settled) return;
      try {
        const message = JSON.parse(raw.toString('utf8'));
        const event = message.header?.event;
        if (event === 'task-started') {
          started = true;
          const chunkSize = 3200; // 100ms of 16kHz 16-bit mono PCM
          for (let offset = 0; offset < pcm.length; offset += chunkSize) {
            if (settled || signal?.aborted) return;
            socket.send(pcm.subarray(offset, Math.min(pcm.length, offset + chunkSize)));
          }
          socket.send(JSON.stringify({
            header: { action: 'finish-task', task_id: taskId, streaming: 'duplex' },
            payload: { input: {} },
          }));
        } else if (event === 'result-generated') {
          const sentence = message.payload?.output?.sentence;
          if (sentence) {
            const idx = Number.isFinite(sentence.sentence_id) ? sentence.sentence_id
              : Number.isFinite(sentence.index) ? sentence.index
              : sentences.size;
            const isFinal = sentence.sentence_end === true || sentence.end_time != null;
            if (sentence.text) texts.set(idx, String(sentence.text));
            if (Array.isArray(sentence.words) && sentence.words.length) {
              const prev = sentences.get(idx);
              if (!prev || isFinal || sentence.words.length >= prev.length) {
                sentences.set(idx, sentence.words);
              }
            }
          }
        } else if (event === 'task-finished') {
          const words = normalizeDashScopeWords(sentences);
          const fullText = [...texts.entries()].sort((a, b) => a[0] - b[0]).map(([, t]) => t).join(' ').trim()
            || words.map((w) => w.word).join('');
          finish(null, { text: fullText, words, alignment: words.length ? 'provider' : 'vad-estimated' });
        } else if (event === 'task-failed') {
          const code = message.header?.error_code ? `${message.header.error_code}: ` : '';
          throw new Error(`DashScope ASR failed (${code}${message.header?.error_message || 'unknown error'}).`);
        }
      } catch (error) {
        finish(error);
      }
    });
  });
}
export async function transcribeAudioTrack(projectPath, options = {}) {
  const started = Date.now(), { project, projectDir } = readProject(projectPath), config = options.config || readUserConfig(options.configDir);
  if (options.expectedRevision !== undefined && options.expectedRevision !== project.revision) throw new Error('The project changed. Reload before transcription.');
  let voice = project.tracks.audio.voiceovers.find((row) => row.id === (options.trackId || options.voiceoverId));
  if (!voice && !options.audioPath) voice = project.tracks.audio.voiceovers.find((row) => row.origin === 'recorded') || project.tracks.audio.voiceovers[0];
  if (!voice && !options.audioPath) throw new Error('Select a voice or microphone track first.');
  let file;
  if (options.audioPath) {
    file = resolve(options.audioPath); const measured = await probeMedia(file, options);
    if (measured.durationMs > 1800000 || statSync(file).size > 128 * 1024 * 1024) throw new Error('Imported narration exceeds the 30 minute or 128MB limit.');
    const src = writeAsset(projectDir, 'audio/voice', readFileSync(file), 'wav', 'mic');
    voice = { id: `vo_${randomUUID().replaceAll('-', '')}`, origin: 'recorded', src, sceneId: options.sceneId || null,
      startMs: options.startMs || 0, durationMs: measured.durationMs, volume: 1 }; project.tracks.audio.voiceovers.push(voice);
  } else file = voice.src?.startsWith('data:') ? null : resolveProjectAsset(projectDir, voice.src);
  const temporary = !file ? resolveProjectAsset(projectDir, `audio/.asr_${randomUUID()}.wav`) : null;
  if (temporary) { const match = /^data:audio\/[\w.+-]+;base64,([\s\S]+)$/.exec(voice.src || ''); if (!match) throw new Error('Unsupported audio source.'); atomicWrite(temporary, Buffer.from(match[1], 'base64')); file = temporary; }
  try {
    const decoded = await decodeAudio(file, { ...options, sampleRate: 16000 });
    const offset = Math.max(0, voice.trimStartMs || 0), limit = Math.min(decoded.durationMs - offset, voice.durationMs || decoded.durationMs);
    if (limit <= 0 || limit > 30 * 60 * 1000) throw new Error('Transcription requires 0 to 30 minutes of audio.');
    const samples = decoded.samples.slice(Math.round(offset * 16), Math.round((offset + limit) * 16));
    const text = options.script ?? project.script.blocks.find((block) => block.voiceoverId === voice.id || block.sceneId === voice.sceneId)?.text ?? '';
    const provider = options.subtitlePath || options.subtitles ? 'import' : options.provider || (text && options.preferScript !== false ? 'script-vad' : config.providers.asr.activeProvider === 'script-vad' ? 'sensevoice-onnx' : config.providers.asr.activeProvider);
    let result;
    const parsedScript = parseNarrationMarkup(stripSpeechControlTags(text));
    const cleanText = parsedScript.plainText;
    if (provider === 'import') {
      const cues = parseSubtitles(options.subtitles || readFileSync(options.subtitlePath, 'utf8'));
      result = { words: cues.flatMap((cue) => cue.words), text: cues.map((cue) => cue.text).join(' '), alignment: 'subtitle-estimated' };
    } else if (provider === 'script-vad') { if (!cleanText.trim()) throw new Error('Known-script alignment needs a narration block.'); result = { ...alignKnownScript(text, samples, 16000), text: cleanText }; }
    else if (provider === 'sensevoice-onnx') result = await transcribeSenseVoice(samples, 16000, { ...config.providers.asr.sensevoiceOnnx, ...options });
    else if (provider === 'dashscope-asr') {
      const profile = resolveDashScopeProfile(config, config.providers.asr.dashscopeAsr);
      result = await transcribeDashScopeAsr(samples, 16000, profile, options);
      if (!result.words.length && result.text) result = { ...result, ...alignKnownScript(result.text, samples, 16000) };
    }
    else if (provider === 'openai-compatible') {
      const { pcmToWav } = await import('../render/media.mjs');
      result = await requestCompatibleTranscription(pcmToWav(samples, 16000), config.providers.asr.openaiCompatible, options);
      if (!result.words.length && result.text) result = { ...result, ...alignKnownScript(result.text, samples, 16000) };
    } else throw new Error('Unknown ASR provider.');
    result.words = result.words.filter((word) => word.endMs > word.startMs && word.startMs < limit).map((word) => ({ ...word, endMs: Math.min(limit, word.endMs) }));
    const retakes = config.providers.asr.autoDetectRetakes !== false ? detectRetakes(result.words) : [];
    const correction = cleanText && provider !== 'script-vad' && (options.scriptAwareCorrection ?? config.providers.asr.scriptAwareCorrection) !== false
      ? correctScriptWords(cleanText, result.words) : { words: result.words, corrections: [], confidence: provider === 'script-vad' ? null : 1 };
    const cuts = normalizeTimeCuts([...(options.removeSilence ? silenceCuts(samples, 16000) : []), ...(options.removeRetakes ? retakes : [])], limit);
    const words = correction.words.filter((word) => !cutContains((word.startMs + word.endMs) / 2, cuts));
    const cues = resolveCuesFromWords(parsedScript.cues, words, limit);
    const wordsSrc = writeAsset(projectDir, 'audio/voice', Buffer.from(JSON.stringify(redactMetadata({ words, cues, alignment: result.alignment, retakes, corrections: correction.corrections, confidence: correction.confidence }))), 'json', 'transcript');
    voice.wordsSrc = wordsSrc; voice.durationMs = Math.round(limit); voice.startMs ||= 0;
    if (cues.length) voice.cues = cues;
    const wordMap = new Map([[voice.id, { words, cues, alignment: result.alignment }]]);
    let next = options.alignTimeline === false || !voice.sceneId ? createProject(project) : alignProjectVoiceovers(project, wordMap);
    if (options.alignTimeline === false || !voice.sceneId) {
      next.tracks.captions = next.tracks.captions.filter((cue) => cue.voiceoverId !== voice.id);
      next.tracks.captions.push(...captionsForVoiceover(voice, words, { alignment: result.alignment }));
    }
    const boundVoice = next.tracks.audio.voiceovers.find((row) => row.id === voice.id), startMs = boundVoice.startMs || 0;
    if (cuts.length) next.director = { ...next.director, timelineCuts: normalizeTimeCuts([...(next.director?.timelineCuts || []), ...cuts.map((cut) => ({ ...cut, startMs: cut.startMs + startMs, endMs: cut.endMs + startMs }))]) };
    const saved = writeProject(projectDir, next, { expectedRevision: project.revision, updatedBy: options.updatedBy || 'asr' });
    return redactMetadata({ projectId: saved.projectId, revision: saved.revision, trackId: voice.id, wordsSrc, provider, alignment: result.alignment,
      wordCount: words.length, words, retakes, cuts, corrections: correction.corrections, scriptConfidence: correction.confidence,
      reviewRequired: correction.reviewRequired || false, missingScriptTokens: correction.missingScriptTokens || [], elapsedMs: Date.now() - started });
  } finally { if (temporary) rmSync(temporary); }
}
