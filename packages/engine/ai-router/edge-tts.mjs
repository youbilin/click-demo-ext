import { randomBytes, randomUUID } from 'node:crypto';
import WebSocket from 'ws';
import { edgeGec, EDGE_TOKEN } from './edge-gec.mjs';

const ENDPOINT = 'wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1';
const VERSION = '143.0.3650.75';
const escapeXml = (text) => String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
const unescapeXml = (text) => String(text).replace(/&(amp|lt|gt|quot|apos);/g, (_, name) => ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[name]));
const timestamp = () => new Date().toUTCString().replace(/^(\w+), (\d+) (\w+) (\d+)/, '$1 $3 $2 $4').replace('GMT', 'GMT+0000 (Coordinated Universal Time)');

export function parseEdgeMessage(raw, binary) {
  const buffer = Buffer.from(raw);
  if (binary && buffer.length < 2) throw new Error('Invalid Edge-TTS message.');
  const length = binary ? buffer.readUInt16BE(0) : buffer.indexOf('\r\n\r\n');
  if (length < 0 || length + (binary ? 2 : 4) > buffer.length) throw new Error('Invalid Edge-TTS message.');
  const headers = buffer.subarray(binary ? 2 : 0, (binary ? 2 : 0) + length).toString('utf8');
  const path = /^Path:(.*)$/im.exec(headers)?.[1]?.trim();
  const data = buffer.subarray(length + (binary ? 2 : 4));
  return { path, data };
}

/** No Python process: a bounded WebSocket turn with native word boundaries. */
export async function synthesizeEdge(text, { voice = 'zh-CN-YunxiNeural', rate = '+10%', pitch = '+0Hz',
  signal, timeoutMs = 45000, websocketFactory = (url, options) => new WebSocket(url, options) } = {}) {
  if (!/^[a-z]{2,3}-[A-Z]{2}-[A-Za-z0-9-]+$/.test(voice) || !/^[+-]\d{1,3}%$/.test(rate) || !/^[+-]\d{1,3}Hz$/.test(pitch)) throw new Error('Invalid Edge voice, rate or pitch.');
  const clean = String(text).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, ' ');
  if (!clean.trim() || Buffer.byteLength(escapeXml(clean)) > 50000) throw new Error('Edge-TTS expects a nonempty text chunk under 50KB.');
  let skewSeconds = 0;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await new Promise((resolve, reject) => {
        const id = randomUUID().replaceAll('-', '');
        const url = new URL(ENDPOINT);
        for (const [key, value] of Object.entries({ TrustedClientToken: EDGE_TOKEN, ConnectionId: id,
          'Sec-MS-GEC': edgeGec(Date.now() / 1000 + skewSeconds), 'Sec-MS-GEC-Version': `2-${VERSION}` })) url.searchParams.set(key, value);
        const socket = websocketFactory(url.href, { handshakeTimeout: Math.min(15000, timeoutMs), maxPayload: 8 * 1024 * 1024,
          headers: { Origin: 'chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold', 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0',
            'Accept-Language': 'en-US,en;q=0.9', Pragma: 'no-cache', 'Cache-Control': 'no-cache', Cookie: `muid=${randomBytes(16).toString('hex').toUpperCase()};` } });
        const chunks = [], words = []; let settled = false, bytes = 0;
        const finish = (error, value) => { if (settled) return; settled = true; clearTimeout(timer); signal?.removeEventListener('abort', abort); socket.terminate(); error ? reject(error) : resolve(value); };
        const abort = () => finish(new Error(signal?.aborted ? 'TTS cancelled.' : 'Edge-TTS timed out.'));
        const timer = setTimeout(abort, timeoutMs); signal?.addEventListener('abort', abort, { once: true });
        if (signal?.aborted) abort();
        socket.on('error', () => finish(new Error('Edge-TTS connection failed. Check network access or choose another provider.')));
        socket.on('unexpected-response', (_request, response) => {
          const error = new Error(`Edge-TTS handshake failed (${response.statusCode}).`);
          if (response.statusCode === 403 && response.headers.date) error.serverDate = Date.parse(response.headers.date);
          response.resume(); finish(error);
        });
        socket.on('close', () => finish(new Error('Edge-TTS closed before turn.end; incomplete audio was discarded.')));
        socket.on('open', () => {
          if (settled) return;
          socket.send(`X-Timestamp:${timestamp()}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n${JSON.stringify({ context: { synthesis: { audio: { metadataoptions: { sentenceBoundaryEnabled: 'false', wordBoundaryEnabled: 'true' }, outputFormat: 'audio-24khz-48kbitrate-mono-mp3' } } } })}\r\n`);
          const ssml = `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='en-US'><voice name='${voice}'><prosody pitch='${pitch}' rate='${rate}' volume='+0%'>${escapeXml(clean)}</prosody></voice></speak>`;
          socket.send(`X-RequestId:${id}\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:${timestamp()}Z\r\nPath:ssml\r\n\r\n${ssml}`);
        });
        socket.on('message', (raw, binary) => {
          if (settled) return;
          try {
            const { path, data } = parseEdgeMessage(raw, binary);
            if (binary && path === 'audio' && data.length) { bytes += data.length; if (bytes > 24 * 1024 * 1024) throw new Error('Edge audio exceeds the size limit.'); chunks.push(data); }
            else if (path === 'audio.metadata') {
              for (const item of JSON.parse(data.toString()).Metadata || []) if (item.Type === 'WordBoundary') {
                const event = item.Data;
                words.push({ word: unescapeXml(event.text?.Text || ''), startMs: Math.round(event.Offset / 10000), endMs: Math.round((event.Offset + event.Duration) / 10000), emphasis: false });
              }
            } else if (path === 'turn.end') {
              if (!bytes) throw new Error('Edge-TTS returned no audio.');
              finish(null, { audio: Buffer.concat(chunks), extension: 'mp3', words, alignment: 'provider' });
            }
          } catch (error) { finish(error); }
        });
      });
    } catch (error) {
      if (attempt || !Number.isFinite(error.serverDate) || signal?.aborted) throw error;
      skewSeconds = (error.serverDate - Date.now()) / 1000;
    }
  }
}
