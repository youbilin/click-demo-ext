import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';

const DEFAULT_DASHSCOPE_WS = 'wss://dashscope.aliyuncs.com/api-ws/v1/inference';
const DASHSCOPE_HOST_RE = /(?:^|\.)(?:dashscope(?:-intl)?|maas)\.aliyuncs\.com$/i;
const CONTROL_TAG_RE = /\[\s*(?:excited|serious|happy|sad|angry|calm|gentle|cheerful|empathetic|whispers?|whispering|very\s+slowly|slowly|fast|quickly|laughing|laughter|chuckle|snicker|sighing|sigh|gasp|cough|breath|crying|yawn|pause(?::\s*[\d.]+\s*(?:ms|s)?)?)\s*\]/gi;

/** Strip Bailian/DashScope emotion & paralinguistic control tags from subtitle/fallback text. */
export function stripSpeechControlTags(text) {
  return String(text ?? '')
    .replace(CONTROL_TAG_RE, ' ')
    .replace(/\s+/g, ' ')
    .replace(/\s+([，。！？、；：,.!?;:])/gu, '$1')
    .trim();
}

export function hasSpeechControlTags(text) {
  CONTROL_TAG_RE.lastIndex = 0;
  return CONTROL_TAG_RE.test(String(text ?? ''));
}

/** Detect Alibaba Cloud Bailian / DashScope endpoints (workspace or shared region hosts). */
export function isDashScopeUrl(raw) {
  if (!raw) return false;
  try {
    const url = new URL(raw);
    return DASHSCOPE_HOST_RE.test(url.hostname) || url.pathname.includes('/api-ws/v1/inference');
  } catch {
    return false;
  }
}

/** Derive the DashScope duplex WebSocket URL from either an OpenAI-compatible HTTPS URL or a direct WSS URL. */
export function resolveDashScopeWsUrl(raw) {
  if (!raw) return DEFAULT_DASHSCOPE_WS;
  const url = new URL(raw);
  if (url.username || url.password || url.search || url.hash) {
    throw new Error('DashScope provider URL must not contain credentials, queries or fragments.');
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol === 'wss:' || (url.protocol === 'ws:' && local)) {
    return url.pathname && url.pathname !== '/' ? url.href : `${url.origin}/api-ws/v1/inference`;
  }
  if (url.protocol === 'https:' || (url.protocol === 'http:' && local)) {
    const proto = url.protocol === 'http:' ? 'ws:' : 'wss:';
    return `${proto}//${url.host}/api-ws/v1/inference`;
  }
  throw new Error('Use HTTPS/WSS or a local loopback DashScope endpoint.');
}

/** Normalize DashScope sentence word lists into clean monotonic ClickVideo word timings, stripping control tags. */
export function normalizeDashScopeWords(sentences) {
  const ordered = [...sentences.entries()].sort((a, b) => a[0] - b[0]).map(([, words]) => words);
  const raw = [];
  for (const list of ordered) {
    const items = list || [];
    let i = 0;
    while (i < items.length) {
      const item = items[i];
      const text = String(item?.text ?? '');
      // Handle control tag split across multiple tokens: "[" + "excited" + "]"
      if (text.trim() === '[') {
        let j = i + 1;
        let combined = '[';
        while (j < items.length && j <= i + 5) {
          const piece = String(items[j]?.text ?? '');
          combined += piece;
          if (piece.includes(']')) break;
          j += 1;
        }
        if (combined.includes(']') && hasSpeechControlTags(combined)) {
          i = j + 1;
          continue;
        }
      }
      const cleaned = stripSpeechControlTags(text);
      const startMs = Math.round(Number(item?.begin_time));
      const endMs = Math.round(Number(item?.end_time));
      i += 1;
      if (!cleaned || !Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) continue;
      raw.push({ word: cleaned, startMs, endMs, emphasis: false });
    }
  }
  // Attach leading punctuation (e.g. "！ClickVideo" -> attach "！" to previous token) cleanly.
  const words = [];
  for (const item of raw) {
    let text = item.word.trim();
    const leadPunct = /^([，。！？、；：,.!?;:]+)/u.exec(text);
    if (leadPunct && words.length) {
      words[words.length - 1].word += leadPunct[1];
      text = text.slice(leadPunct[1].length).trim();
    }
    if (!text) continue;
    if (/^[，。！？、；：,.!?;:]+$/u.test(text) && words.length) {
      words[words.length - 1].word += text;
      words[words.length - 1].endMs = Math.max(words[words.length - 1].endMs, item.endMs);
      continue;
    }
    const prev = words.at(-1);
    const startMs = prev ? Math.max(prev.endMs, item.startMs) : item.startMs;
    const endMs = Math.max(startMs + 1, item.endMs);
    words.push({ word: text, startMs, endMs, emphasis: false });
  }
  return words;
}

/**
 * Alibaba Cloud Bailian / DashScope realtime duplex WebSocket TTS
 * (supports Qwen-Audio-TTS 3.1/3.0, CosyVoice v3.5/v3/v2, with native word timestamps).
 */
export async function synthesizeDashScope(text, {
  apiKey,
  baseUrl,
  model = 'qwen-audio-3.1-tts-flash',
  voice = 'longanhuan_v3.1',
  speed = 1,
  pitch = 1,
  volume = 60,
  format = 'mp3',
  sampleRate = 24000,
  instructions = '',
  enableMarkdownFilter = false,
  extraBody = {},
  extraHeaders = {},
  signal,
  timeoutMs = 60000,
  websocketFactory = (url, options) => new WebSocket(url, options),
} = {}) {
  const clean = String(text ?? '').trim();
  if (!clean) throw new Error('DashScope TTS expects nonempty narration text.');
  if (!apiKey) throw new Error('Configure your Alibaba Cloud Bailian / DashScope API Key in the OS vault first.');
  const wsUrl = resolveDashScopeWsUrl(baseUrl);
  const rate = Math.min(2, Math.max(0.5, Number.isFinite(Number(speed)) ? Number(speed) : 1));
  const pitchNum = typeof pitch === 'string' && pitch.endsWith('Hz')
    ? 1
    : Math.min(2, Math.max(0.5, Number.isFinite(Number(pitch)) ? Number(pitch) : 1));
  const taskId = randomUUID().replaceAll('-', '');

  return new Promise((resolve, reject) => {
    const headers = { ...extraHeaders, Authorization: `bearer ${apiKey}` };
    const socket = websocketFactory(wsUrl, { handshakeTimeout: Math.min(15000, timeoutMs), maxPayload: 16 * 1024 * 1024, headers });
    const chunks = [];
    const sentences = new Map();
    let settled = false;
    let totalBytes = 0;
    let started = false;

    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      try { socket.terminate(); } catch {}
      error ? reject(error) : resolve(value);
    };

    const abort = () => {
      if (started && socket.readyState === 1) {
        try {
          socket.send(JSON.stringify({
            header: { action: 'finish-task', task_id: taskId, streaming: 'duplex' },
            payload: { input: { directive: 'cancel' } },
          }));
        } catch {}
      }
      finish(new Error(signal?.aborted ? 'TTS cancelled.' : 'DashScope TTS timed out.'));
    };

    const timer = setTimeout(abort, timeoutMs);
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) { abort(); return; }

    socket.on('error', () => finish(new Error('DashScope TTS connection failed. Check network access, endpoint URL, and API key.')));
    socket.on('unexpected-response', (_req, res) => {
      res.resume();
      finish(new Error(`DashScope TTS handshake failed (HTTP ${res.statusCode}). Check workspace URL and API key.`));
    });
    socket.on('close', () => finish(new Error('DashScope TTS closed before task-finished; incomplete audio was discarded.')));

    socket.on('open', () => {
      if (settled) return;
      const parameters = {
        text_type: 'PlainText',
        voice,
        format,
        sample_rate: sampleRate,
        volume,
        rate,
        pitch: pitchNum,
        word_timestamp_enabled: true,
        ...(enableMarkdownFilter ? { enable_markdown_filter: true } : {}),
        ...(instructions ? { instruction: instructions } : {}),
        ...(extraBody && typeof extraBody === 'object' ? extraBody : {}),
      };
      socket.send(JSON.stringify({
        header: { action: 'run-task', task_id: taskId, streaming: 'duplex' },
        payload: { task_group: 'audio', task: 'tts', function: 'SpeechSynthesizer', model, parameters, input: {} },
      }));
    });

    socket.on('message', (raw, isBinary) => {
      if (settled) return;
      try {
        if (isBinary) {
          const buf = Buffer.from(raw);
          if (!buf.length) return;
          totalBytes += buf.length;
          if (totalBytes > 48 * 1024 * 1024) throw new Error('DashScope TTS audio exceeds the size limit.');
          chunks.push(buf);
          return;
        }
        const message = JSON.parse(raw.toString('utf8'));
        const event = message.header?.event;
        if (event === 'task-started') {
          started = true;
          socket.send(JSON.stringify({
            header: { action: 'continue-task', task_id: taskId, streaming: 'duplex' },
            payload: { input: { text: clean } },
          }));
          socket.send(JSON.stringify({
            header: { action: 'finish-task', task_id: taskId, streaming: 'duplex' },
            payload: { input: {} },
          }));
        } else if (event === 'result-generated') {
          const sentence = message.payload?.output?.sentence;
          if (sentence && Array.isArray(sentence.words) && sentence.words.length) {
            const idx = Number.isFinite(sentence.index) ? sentence.index : 0;
            const existing = sentences.get(idx);
            if (!existing || sentence.words.length >= existing.length || message.payload?.output?.type === 'sentence-end') {
              sentences.set(idx, sentence.words);
            }
          }
        } else if (event === 'task-finished') {
          if (!totalBytes) throw new Error('DashScope TTS returned no audio.');
          const words = normalizeDashScopeWords(sentences);
          finish(null, {
            audio: Buffer.concat(chunks),
            extension: format === 'wav' ? 'wav' : format === 'ogg' ? 'ogg' : 'mp3',
            words,
            alignment: words.length ? 'provider' : 'vad-estimated',
          });
        } else if (event === 'task-failed') {
          const code = message.header?.error_code ? `${message.header.error_code}: ` : '';
          throw new Error(`DashScope TTS failed (${code}${message.header?.error_message || 'unknown error'}).`);
        }
      } catch (error) {
        finish(error);
      }
    });
  });
}
