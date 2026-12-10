import { createHash } from 'node:crypto';
import { existsSync, readFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { atomicWrite } from './workspace.mjs';
import { DEFAULT_CONFIG_DIR } from './config/index.mjs';
import { runMediaCommand } from './render/media.mjs';

export const MODNET = Object.freeze({ id: 'modnet-fp32', license: 'Apache-2.0',
  url: 'https://huggingface.co/Xenova/modnet/resolve/fa2fa546052fba4c08921230a26cc69a333fca12/onnx/model.onnx',
  size: 25888640, sha256: '07c308cf0fc7e6e8b2065a12ed7fc07e1de8febb7dc7839d7b7f15dd66584df9', filename: 'modnet.onnx' });

export async function boundedResponse(response, maxBytes, signal) {
  if (!response.ok || !response.body) throw new Error(`Provider request failed (${response.status}).`);
  if (Number(response.headers.get('content-length')) > maxBytes) throw new Error('Response exceeds the size limit.');
  const chunks = []; let length = 0;
  for await (const chunk of response.body) {
    signal?.throwIfAborted(); length += chunk.length;
    if (length > maxBytes) { await response.body.cancel().catch(() => {}); throw new Error('Response exceeds the size limit.'); }
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

export async function ensureModel(model = MODNET, { configDir = DEFAULT_CONFIG_DIR, autoDownload = true, signal, onProgress } = {}) {
  const root = join(resolve(configDir), 'models'); mkdirSync(root, { recursive: true });
  const path = join(root, model.filename);
  const valid = (bytes) => bytes.length === model.size && createHash('sha256').update(bytes).digest('hex') === model.sha256;
  if (existsSync(path) && valid(readFileSync(path))) return path;
  if (!autoDownload) throw new Error(`Download the ${model.id} model before using portrait matting.`);
  onProgress?.({ phase: 'model.download', modelId: model.id, bytes: model.size });
  let bytes;
  try {
    const timeout = AbortSignal.timeout(15000), requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
    bytes = await boundedResponse(await fetch(model.url, { signal: requestSignal }), model.size, requestSignal);
  } catch (error) {
    signal?.throwIfAborted();
    // Windows' native downloader uses the system trust/proxy settings. The
    // bytes still must pass the pinned SHA-256 before they enter the cache.
    const result = await runMediaCommand(process.platform === 'win32' ? 'curl.exe' : 'curl', ['--fail', '--location', '--silent', '--show-error', '--max-time', '180', model.url], { signal, timeoutMs: 190000, maxBytes: model.size });
    bytes = result.stdout;
  }
  if (!valid(bytes)) throw new Error('Model checksum verification failed.');
  atomicWrite(path, bytes); return path;
}
