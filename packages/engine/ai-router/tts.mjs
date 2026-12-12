import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, unlinkSync } from 'node:fs';
import { createProject } from '../../core/model.js';
import { buildTimeline } from '../../core/motion-engine.js';
import { alignKnownScript, applyEmphasisToWords, captionsForVoiceover, parseNarrationMarkup, parseSubtitles, rejoinSubwordsWithScript, resolveCuesFromWords, stripCueMarkup, stripEmphasisMarkup } from '../../core/captions.js';
import { atomicWrite, readProject, resolveProjectAsset, writeAsset, writeProject } from '../workspace.mjs';
import { createSecretStore, readUserConfig, resolveDashScopeProfile, validateProviderUrl } from '../config/index.mjs';
import { decodeAudio, pcmToWav, probeMedia, runMediaCommand } from '../render/media.mjs';
import { synthesizeEdge } from './edge-tts.mjs';
import { isDashScopeUrl, stripSpeechControlTags, synthesizeDashScope } from './dashscope-tts.mjs';

const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const pending = new Map();
const canonical = (value) => value && typeof value === 'object' && !Array.isArray(value)
  ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])])) : Array.isArray(value) ? value.map(canonical) : value;
export const normalizedNarration = (text) => String(text).normalize('NFC').replace(/\s+/g, ' ').trim();

export function narrationParts(text) {
  const parts = []; let cursor = 0;
  for (const match of String(text).matchAll(/\[pause(?::\s*(\d+(?:\.\d+)?)(ms|s)?)?\]/gi)) {
    const chunk = normalizedNarration(text.slice(cursor, match.index)); if (chunk) parts.push({ text: chunk });
    const number = Number(match[1] || 450); parts.push({ pauseMs: Math.min(5000, Math.max(0, number * (match[2] === 's' ? 1000 : 1))) });
    cursor = match.index + match[0].length;
  }
  const last = normalizedNarration(text.slice(cursor)); if (last) parts.push({ text: last });
  return parts.flatMap((part) => {
    if (!part.text || Buffer.byteLength(part.text) < 12000) return [part];
    const chunks = []; let chunk = '';
    for (const character of part.text) { if (Buffer.byteLength(chunk + character) > 12000) { chunks.push({ text: chunk }); chunk = ''; } chunk += character; }
    if (chunk) chunks.push({ text: chunk }); return chunks;
  });
}

function settings(config, options) {
  const provider = options.provider || config.providers.tts.activeProvider;
  const rawBase = provider === 'openai-compatible' ? config.providers.tts.openaiCompatible
    : provider === 'dashscope-tts' ? resolveDashScopeProfile(config, config.providers.tts.dashscopeTts)
    : provider === 'custom-script' ? config.providers.tts.customScript : config.providers.tts.edgeTts;
  return { ...rawBase, provider, voice: options.voice || rawBase.voice, speed: options.speed ?? rawBase.speed ?? (1 + (parseInt(rawBase.rate) || 0) / 100),
    pitch: options.pitch || rawBase.pitch || '+0Hz', instructions: options.instructions ?? config.stylePresets.ttsStylePrompt ?? '',
    baseUrl: provider === 'openai-compatible' || provider === 'dashscope-tts' ? validateProviderUrl(rawBase.baseUrl) : '', extraBody: rawBase.extraBody || {}, extraHeaders: rawBase.extraHeaders || {} };
}

export async function requestCompatibleSpeech(text, profile, { secretStore, signal, fetchImpl = fetch } = {}) {
  if (!profile.baseUrl) throw new Error('Configure the TTS provider URL first.');
  const secret = await secretStore?.get(profile.secretRef);
  const body = { ...profile.extraBody, model: profile.model, input: text, voice: profile.voice, response_format: 'mp3', speed: profile.speed,
    ...(profile.instructions ? { instructions: profile.instructions } : {}) };
  let response;
  try {
    response = await fetchImpl(`${profile.baseUrl}/audio/speech`, { method: 'POST', headers: { ...profile.extraHeaders, 'Content-Type': 'application/json', ...(secret ? { Authorization: `Bearer ${secret}` } : {}) },
      body: JSON.stringify(body), signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(45000)]) : AbortSignal.timeout(45000), redirect: 'error' });
  } catch { throw new Error(signal?.aborted ? 'TTS cancelled.' : 'TTS provider could not be reached.'); }
  if (!response.ok) throw new Error(`TTS provider returned HTTP ${response.status}. Check the model, voice and credentials.`);
  const declared = Number(response.headers.get('content-length'));
  if (declared > 48 * 1024 * 1024) throw new Error('TTS response exceeds the size limit.');
  const chunks = []; let total = 0;
  for await (const chunk of response.body) { total += chunk.length; if (total > 48 * 1024 * 1024) throw new Error('TTS response exceeds the size limit.'); chunks.push(chunk); }
  const audio = Buffer.concat(chunks);
  if (audio.length < 16) throw new Error('TTS returned an empty or invalid audio response.');
  const extension = audio.subarray(0, 4).toString() === 'RIFF' ? 'wav' : audio.subarray(0, 4).toString() === 'OggS' ? 'ogg'
    : audio.subarray(0, 3).toString() === 'ID3' || audio[0] === 0xff ? 'mp3' : null;
  if (!extension) throw new Error('TTS provider did not return a supported audio stream.');
  return { audio, extension, words: [], alignment: 'vad-estimated' };
}

async function providerRequest(text, profile, options) {
  if (options.providerRequest) return options.providerRequest(text, profile);
  if (profile.provider === 'dashscope-tts' || (profile.provider === 'openai-compatible' && isDashScopeUrl(profile.baseUrl))) {
    const apiKey = await options.secretStore?.get(profile.secretRef);
    return synthesizeDashScope(text, { ...options, apiKey, baseUrl: profile.baseUrl, model: profile.model, voice: profile.voice,
      speed: profile.speed, pitch: profile.pitch, format: profile.format || 'mp3', sampleRate: profile.sampleRate || 24000,
      instructions: profile.instructions, extraBody: profile.extraBody, extraHeaders: profile.extraHeaders });
  }
  if (profile.provider === 'openai-compatible') return requestCompatibleSpeech(text, profile, options);
  if (profile.provider === 'edge-tts-builtin') return synthesizeEdge(text, { ...options, voice: profile.voice,
    rate: `${profile.speed >= 1 ? '+' : ''}${Math.round((profile.speed - 1) * 100)}%`, pitch: profile.pitch });
  if (profile.provider === 'edge-tts-python') {
    const output = resolveProjectAsset(options.projectDir, `audio/voice/.python_${randomUUID()}.mp3`), subtitles = `${output}.vtt`;
    try {
      await runMediaCommand(profile.pythonBin || 'python', ['-m', 'edge_tts', '--text', text, '--voice', profile.voice,
        `--rate=${profile.speed >= 1 ? '+' : ''}${Math.round((profile.speed - 1) * 100)}%`, `--pitch=${profile.pitch}`, '--write-media', output, '--write-subtitles', subtitles], options);
      return { audio: readFileSync(output), extension: 'mp3', words: existsSync(subtitles) ? parseSubtitles(readFileSync(subtitles, 'utf8')).flatMap((cue) => cue.words) : [], alignment: 'subtitle-estimated' };
    } finally { for (const file of [output, subtitles]) if (existsSync(file)) unlinkSync(file); }
  }
  if (profile.provider === 'custom-script') {
    if (!profile.command || !Array.isArray(profile.args)) throw new Error('Configure a custom TTS executable and an argument array.');
    const { stdout } = await runMediaCommand(profile.command, profile.args, { ...options, maxBytes: 1024 * 1024,
      input: JSON.stringify({ text, voice: profile.voice, speed: profile.speed, outputDir: resolveProjectAsset(options.projectDir, 'audio/voice') }) });
    const result = JSON.parse(stdout.toString());
    const audio = readFileSync(result.audioPath);
    if (audio.length > 48 * 1024 * 1024) throw new Error('Custom TTS audio exceeds the size limit.');
    return { audio, extension: result.extension || 'wav', words: result.words || [], alignment: result.alignment || 'provider' };
  }
  throw new Error('Unknown TTS provider.');
}

/** Cache manifests are checksummed; history references immutable audio and word files. */
export async function synthesizeText(projectDir, text, options = {}) {
  const config = options.config || readUserConfig(options.configDir), profile = settings(config, options);
  if (!Number.isFinite(profile.speed) || profile.speed < 0.5 || profile.speed > 2) throw new Error('TTS speed must be between 0.5 and 2.');
  const normalized = normalizedNarration(text); if (!normalized) throw new Error('Narration text is empty.');
  const parsedCues = parseNarrationMarkup(stripSpeechControlTags(normalized)).cues;
  const normalizedWithoutCues = stripCueMarkup(normalized);
  if (!normalizedWithoutCues) throw new Error('Narration text is empty.');
  const cacheKey = hash(JSON.stringify(canonical({ ...profile, secretRef: undefined, text: normalized, cacheVersion: 4 })));
  const manifestSrc = `audio/voice/cache_${cacheKey}.json`, manifestFile = resolveProjectAsset(projectDir, manifestSrc);
  if (existsSync(manifestFile)) {
    try {
      const cached = JSON.parse(readFileSync(manifestFile, 'utf8'));
      const audio = readFileSync(resolveProjectAsset(projectDir, cached.src)), wordData = readFileSync(resolveProjectAsset(projectDir, cached.wordsSrc));
      if (hash(audio) === cached.audioHash && hash(wordData) === cached.wordsHash) return { ...cached, ...JSON.parse(wordData), cacheHit: true };
    } catch { /* A damaged cache is regenerated; never accepted as valid media. */ }
  }
  const pendingKey = `${projectDir}:${cacheKey}`;
  if (pending.has(pendingKey)) return pending.get(pendingKey);
  const job = (async () => {
    const parts = narrationParts(normalizedWithoutCues), rendered = [];
    const secretStore = options.secretStore || createSecretStore(options.configDir);
    for (const part of parts) {
      if (part.pauseMs !== undefined) { rendered.push({ ...part, samples: new Float32Array(Math.round(part.pauseMs * 48)) }); continue; }
      const isDashScope = profile.provider === 'dashscope-tts' || (profile.provider === 'openai-compatible' && isDashScopeUrl(profile.baseUrl));
      const cleanForSubtitles = stripSpeechControlTags(stripCueMarkup(part.text));
      const speakText = isDashScope ? stripEmphasisMarkup(stripCueMarkup(part.text)) : stripSpeechControlTags(stripEmphasisMarkup(stripCueMarkup(part.text)));
      if (!speakText.trim()) continue;
      const result = await providerRequest(speakText, profile, { ...options, secretStore, projectDir });
      const temporary = resolveProjectAsset(projectDir, `audio/voice/.tts_${randomUUID()}.${result.extension}`);
      try {
        atomicWrite(temporary, result.audio);
        const measured = await probeMedia(temporary, options);
        if (!measured.streams.some((stream) => stream.codec_type === 'audio')) throw new Error('TTS response has no audio track.');
        const decoded = await decodeAudio(temporary, options);
        const validWords = (result.words || [])
          .map((word) => ({ ...word, word: stripSpeechControlTags(stripCueMarkup(word.word)) }))
          .filter((word) => word.word && Number.isFinite(word.startMs) && word.endMs > word.startMs && word.startMs < measured.durationMs)
          .map((word) => ({ ...word, endMs: Math.min(measured.durationMs, word.endMs) }));
        const timing = validWords.length
          ? { words: applyEmphasisToWords(rejoinSubwordsWithScript(validWords, cleanForSubtitles), cleanForSubtitles), alignment: result.alignment || 'provider' }
          : alignKnownScript(cleanForSubtitles, decoded.samples, decoded.sampleRate);
        rendered.push({ ...result, ...timing, samples: decoded.samples, durationMs: decoded.durationMs });
      } finally { if (existsSync(temporary)) unlinkSync(temporary); }
    }
    let offset = 0; const words = [], samples = new Float32Array(rendered.reduce((sum, part) => sum + part.samples.length, 0));
    for (const part of rendered) {
      samples.set(part.samples, offset);
      for (const word of part.words || []) words.push({ ...word, startMs: Math.round(word.startMs + offset / 48), endMs: Math.round(word.endMs + offset / 48) });
      offset += part.samples.length;
    }
    const single = rendered.length === 1 && rendered[0].audio;
    const audio = single ? rendered[0].audio : pcmToWav(samples);
    const extension = single ? rendered[0].extension : 'wav';
    const src = writeAsset(projectDir, 'audio/voice', audio, extension, `tts_${cacheKey.slice(0, 16)}`);
    const measured = await probeMedia(resolveProjectAsset(projectDir, src), options);
    const labels = [...new Set(rendered.filter((part) => part.pauseMs === undefined).map((part) => part.alignment))];
    const alignment = labels.length === 1 ? labels[0] : 'mixed-estimated';
    const cues = resolveCuesFromWords(parsedCues, words, measured.durationMs);
    const wordBytes = Buffer.from(JSON.stringify({ words, cues, alignment }));
    const wordsSrc = writeAsset(projectDir, 'audio/voice', wordBytes, 'json', `words_${cacheKey.slice(0, 16)}`);
    const manifest = { src, wordsSrc, durationMs: measured.durationMs, provider: profile.provider, cacheKey: `sha256:${cacheKey}`, audioHash: hash(audio), wordsHash: hash(wordBytes) };
    atomicWrite(manifestFile, JSON.stringify(manifest));
    return { ...manifest, words, cues, alignment, cacheHit: false };
  })();
  pending.set(pendingKey, job);
  try { return await job; } finally { pending.delete(pendingKey); }
}

/** Keep every scene long enough for its actual audio, then anchor captions to the shared timeline. */
export function alignProjectVoiceovers(input, wordMap = new Map()) {
  const project = createProject(input);
  for (const scene of project.tracks.visual) {
    let offsetMs = 120;
    for (const block of project.script.blocks.filter((item) => item.sceneId === scene.id)) {
      const voice = project.tracks.audio.voiceovers.find((clip) => clip.id === block.voiceoverId);
      if (voice) { voice.offsetMs = offsetMs; offsetMs += voice.durationMs + project.script.gapBetweenBlocksMs; }
    }
  }
  const timeline = buildTimeline(project);
  for (const scene of project.tracks.visual) {
    const timing = timeline.scenes.find((item) => item.id === scene.id);
    if (scene.type === 'capture-step') scene.holdMs = Math.max(scene.holdMs || 0, timing.holdMs * (project.director?.pacing?.speed || 1));
    else scene.durationMs = timing.durationMs;
    scene.startMs = timing.startMs;
  }
  const voiceIds = new Set(wordMap.keys());
  project.tracks.captions = project.tracks.captions.filter((cue) => !voiceIds.has(cue.voiceoverId));
  for (const voice of project.tracks.audio.voiceovers) {
    const scene = timeline.scenes.find((item) => item.id === voice.sceneId);
    if (scene) {
      const leadMs = Math.max(0, Math.min(600, Number(scene.audioLeadMs) || 0));
      voice.startMs = Math.max(0, scene.startMs + (voice.offsetMs ?? 120) - leadMs);
    }
    const data = wordMap.get(voice.id);
    if (data) {
      project.tracks.captions.push(...captionsForVoiceover(voice, data.words, { alignment: data.alignment }));
      const block = project.script.blocks.find((item) => item.voiceoverId === voice.id || (voice.blockId && item.id === voice.blockId));
      const clipCues = Array.isArray(data.cues)
        ? data.cues
        : (block ? resolveCuesFromWords(parseNarrationMarkup(stripSpeechControlTags(block.text)).cues, data.words, voice.durationMs) : []);
      if (clipCues.length) {
        const sceneOffset = scene ? Math.max(0, voice.startMs - scene.startMs) : (voice.offsetMs ?? 120);
        voice.cues = clipCues.map((c) => ({ ...c, sceneAtMs: Math.round(sceneOffset + c.atMs) }));
        if (block) {
          block.resolvedCues = clipCues.map((c) => ({
            id: c.id,
            atMs: Math.round(sceneOffset + c.atMs),
            clipAtMs: c.atMs,
            wordIndex: c.wordIndex,
            word: c.word,
          }));
        }
      }
    }
  }
  return createProject(project);
}

export async function synthesizeVoiceover(projectPath, options = {}) {
  const { project, projectDir } = readProject(projectPath);
  const blocks = project.script.blocks.filter((block) => block.text.trim() && (!options.blockIds || options.blockIds.includes(block.id)));
  if (blocks.some((block) => !project.tracks.visual.some((scene) => scene.id === block.sceneId))) throw new Error('Every script block must be bound to an existing scene.');
  const results = new Array(blocks.length); let next = 0;
  const worker = async () => { while (next < blocks.length) { const index = next++; results[index] = await synthesizeText(projectDir, blocks[index].text, options); options.onProgress?.({ done: results.filter(Boolean).length, total: blocks.length }); } };
  const work = await Promise.allSettled(Array.from({ length: Math.min(blocks.length, Math.max(1, Math.min(5, options.concurrency || 3))) }, worker));
  const failed = work.find((result) => result.status === 'rejected'); if (failed) throw failed.reason;
  const wordMap = new Map();
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i], result = results[i], id = block.voiceoverId || `vo_${block.id}`;
    block.voiceoverId = id;
    project.tracks.audio.voiceovers = project.tracks.audio.voiceovers.filter((clip) => clip.id !== id);
    project.tracks.audio.voiceovers.push({ id, origin: 'tts', sceneId: block.sceneId, blockId: block.id, volume: 1,
      src: result.src, wordsSrc: result.wordsSrc, durationMs: result.durationMs, cacheKey: result.cacheKey, provider: result.provider,
      ...(result.cues?.length ? { cues: result.cues } : {}) });
    wordMap.set(id, result);
  }
  for (const clip of project.tracks.audio.voiceovers) if (!wordMap.has(clip.id) && clip.wordsSrc) {
    wordMap.set(clip.id, JSON.parse(readFileSync(resolveProjectAsset(projectDir, clip.wordsSrc), 'utf8')));
  }
  const aligned = options.alignTimeline === false ? project : alignProjectVoiceovers(project, wordMap);
  if (options.alignTimeline === false) for (const clip of aligned.tracks.audio.voiceovers) if (wordMap.has(clip.id)) {
    aligned.tracks.captions = aligned.tracks.captions.filter((cue) => cue.voiceoverId !== clip.id);
    aligned.tracks.captions.push(...captionsForVoiceover(clip, wordMap.get(clip.id).words, { alignment: wordMap.get(clip.id).alignment }));
  }
  const saved = writeProject(projectDir, aligned, { expectedRevision: project.revision, updatedBy: options.updatedBy || 'tts' });
  return { projectId: saved.projectId, revision: saved.revision, synthesized: blocks.length, cacheHits: results.filter((result) => result.cacheHit).length,
    durationMs: buildTimeline(saved).totalMs, voiceovers: saved.tracks.audio.voiceovers, alignment: [...new Set(results.map((result) => result.alignment))] };
}
