import { createCanvas, loadImage } from '@napi-rs/canvas';
import { readFileSync } from 'node:fs';
import { readProject, writeAsset, resolveProjectAsset } from '../workspace.mjs';
import { readUserConfig, createSecretStore, resolveDashScopeProfile, validateProviderUrl } from '../config/index.mjs';
import { boundedResponse } from '../models.mjs';
import { isDashScopeUrl } from './dashscope-tts.mjs';

const SIZES = { '16:9': [1920, 1080], '3:4': [1242, 1656], '9:16': [1080, 1920] };
const DASHSCOPE_SIZES = { '16:9': '1280*720', '3:4': '768*1024', '9:16': '720*1280' };

export function resolveDashScopeApiOrigin(baseUrl) {
  const clean = validateProviderUrl(baseUrl || 'https://dashscope.aliyuncs.com/compatible-mode/v1');
  const url = new URL(clean);
  return url.origin;
}

async function sleepAbortable(ms, signal) {
  if (signal?.aborted) throw new Error('Image generation cancelled.');
  await new Promise((resolve, reject) => {
    const onAbort = () => { clearTimeout(timer); reject(new Error('Image generation cancelled.')); };
    const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function downloadSafeImage(imageUrl, providerOrigin, signal, fetchImpl = fetch) {
  const url = new URL(imageUrl);
  if (url.username || url.password || (url.protocol !== 'https:' && url.origin !== providerOrigin)) {
    throw new Error('Image provider returned an unsafe asset URL.');
  }
  const res = await fetchImpl(url.toString(), { signal, redirect: 'error' });
  if (!res.ok) throw new Error(`Failed to download generated image (HTTP ${res.status}).`);
  return boundedResponse(res, 32 * 1024 * 1024, signal);
}

/**
 * Alibaba Cloud Bailian / DashScope Wanx / Qwen-Image asynchronous & synchronous image generation.
 */
export async function requestDashScopeImage(prompt, profile, {
  ratio = '16:9',
  negativePrompt = '',
  secretStore,
  configDir,
  signal,
  timeoutMs = 180000,
  pollDelayMs = 600,
  fetchImpl = fetch,
} = {}) {
  const origin = resolveDashScopeApiOrigin(profile.baseUrl);
  const apiKey = await (secretStore || createSecretStore(configDir)).get(profile.secretRef);
  if (!apiKey) throw new Error('Configure your Alibaba Cloud Bailian / DashScope API Key in the OS vault first.');
  const combinedSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs);
  const submitUrl = `${origin}/api/v1/services/aigc/text2image/image-synthesis`;
  const size = profile.size || DASHSCOPE_SIZES[ratio] || '1280*720';

  let submitRes;
  try {
    submitRes = await fetchImpl(submitUrl, {
      method: 'POST',
      signal: combinedSignal,
      redirect: 'error',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
        'X-DashScope-Async': 'enable',
      },
      body: JSON.stringify({
        model: profile.model || 'wanx2.1-t2i-turbo',
        input: { prompt, ...(negativePrompt ? { negative_prompt: negativePrompt } : {}) },
        parameters: { size, n: 1, ...(profile.parameters || {}) },
      }),
    });
  } catch {
    throw new Error(signal?.aborted ? 'Image generation cancelled.' : 'DashScope image provider could not be reached.');
  }
  if (!submitRes.ok) throw new Error(`DashScope image submission failed (HTTP ${submitRes.status}). Check model and credentials.`);
  const submitted = JSON.parse((await boundedResponse(submitRes, 4 * 1024 * 1024, combinedSignal)).toString('utf8'));

  // Handle direct synchronous result if returned immediately
  const direct = submitted.output?.results?.[0];
  if (direct?.b64_image) return Buffer.from(direct.b64_image, 'base64');
  if (direct?.url) return downloadSafeImage(direct.url, origin, combinedSignal, fetchImpl);

  const taskId = submitted.output?.task_id;
  if (!taskId) throw new Error('DashScope image submission returned neither an image nor a task_id.');

  const taskUrl = `${origin}/api/v1/tasks/${encodeURIComponent(taskId)}`;
  const deadline = Date.now() + timeoutMs;
  let delay = Math.max(10, Number(pollDelayMs) || 600);

  while (Date.now() < deadline) {
    await sleepAbortable(delay, combinedSignal);
    let pollRes;
    try {
      pollRes = await fetchImpl(taskUrl, {
        method: 'GET',
        signal: combinedSignal,
        redirect: 'error',
        headers: { Authorization: `Bearer ${apiKey}` },
      });
    } catch {
      throw new Error(signal?.aborted ? 'Image generation cancelled.' : 'DashScope image task polling timed out.');
    }
    if (!pollRes.ok) throw new Error(`DashScope image task status failed (HTTP ${pollRes.status}).`);
    const task = JSON.parse((await boundedResponse(pollRes, 4 * 1024 * 1024, combinedSignal)).toString('utf8'));
    const status = String(task.output?.task_status || '').toUpperCase();
    if (status === 'SUCCEEDED') {
      const item = task.output?.results?.[0];
      if (item?.b64_image) return Buffer.from(item.b64_image, 'base64');
      if (item?.url) return downloadSafeImage(item.url, origin, combinedSignal, fetchImpl);
      throw new Error('DashScope image task succeeded without returning an image.');
    }
    if (status === 'FAILED' || status === 'CANCELED' || status === 'UNKNOWN') {
      throw new Error(`DashScope image task ${status.toLowerCase()}: ${task.output?.message || task.message || 'unknown error'}`);
    }
    delay = Math.min(3000, Math.round(delay * 1.5));
  }
  throw new Error('DashScope image generation timed out.');
}

export async function attachCoverAsset(projectPath, sourcePath, { kind = 'background' } = {}) {
  const { projectDir } = readProject(projectPath);
  const bytes = readFileSync(sourcePath), image = await loadImage(bytes);
  if (!image.width || image.width * image.height > 24000000 || bytes.length > 32 * 1024 * 1024) throw new Error('Cover image exceeds the size limit.');
  const canvas = createCanvas(image.width, image.height); canvas.getContext('2d').drawImage(image, 0, 0);
  const src = writeAsset(projectDir, 'covers/assets', await canvas.encode('png'), 'png', kind === 'portrait' ? 'portrait' : 'background');
  return { src, width: image.width, height: image.height };
}

export async function planCoverAssets(projectPath, options = {}) {
  const { project, projectDir } = readProject(projectPath), config = options.config || readUserConfig(options.configDir);
  const ratio = options.aspectRatio || project.canvas.aspectRatio, [width, height] = SIZES[ratio] || SIZES['16:9'];
  const prompt = [config.stylePresets.imageStylePrompt, options.prompt, 'Backdrop only. No text, letters, logos, interface, or people.', `Leave empty space for a real product screenshot and ${ratio} typography.`].filter(Boolean).join('\n');
  const negativePrompt = options.negativePrompt ?? config.stylePresets.imageNegativePrompt ?? '';

  if (!options.provider && options.agentCall !== false && config.providers.imageGen.agentCallPolicy === 'delegate-to-agent') {
    return { status: 'delegated', capability: 'image-generation', prompt, negativePrompt,
      size: { width, height }, targetPath: resolveProjectAsset(projectDir, 'covers/agent-background.png'),
      nextStep: { tool: 'compose_cover', args: { projectPath: projectDir, backgroundImagePath: resolveProjectAsset(projectDir, 'covers/agent-background.png') } } };
  }

  const activeProvider = options.provider || config.providers.imageGen.activeProvider;
  const fetchImpl = options.fetchImpl || fetch;
  let bytes;

  if (activeProvider === 'dashscope-image' || (activeProvider === 'openai-compatible' && isDashScopeUrl(config.providers.imageGen.openaiCompatible?.baseUrl))) {
    const profile = activeProvider === 'dashscope-image'
      ? resolveDashScopeProfile(config, config.providers.imageGen.dashscopeImage)
      : config.providers.imageGen.openaiCompatible;
    bytes = await requestDashScopeImage(prompt, profile, {
      ratio,
      negativePrompt,
      secretStore: options.secretStore,
      configDir: options.configDir,
      signal: options.signal,
      timeoutMs: options.timeoutMs,
      pollDelayMs: options.pollDelayMs,
      fetchImpl,
    });
  } else if (activeProvider === 'openai-compatible') {
    const provider = config.providers.imageGen.openaiCompatible, baseUrl = validateProviderUrl(provider.baseUrl);
    if (!baseUrl) throw new Error('Configure an image provider URL first.');
    const secret = await (options.secretStore || createSecretStore(options.configDir)).get(provider.secretRef);
    const signal = options.signal || AbortSignal.timeout(180000);
    const response = await fetchImpl(`${baseUrl}/images/generations`, { method: 'POST', signal,
      headers: { 'Content-Type': 'application/json', ...(secret ? { Authorization: `Bearer ${secret}` } : {}) },
      body: JSON.stringify({ model: provider.model, prompt, n: 1, size: provider.size || (width > height ? '1536x1024' : '1024x1536'), ...(provider.extraBody || {}) }) });
    const payload = JSON.parse((await boundedResponse(response, 48 * 1024 * 1024, signal)).toString('utf8'));
    const item = payload.data?.[0];
    if (item?.b64_json) bytes = Buffer.from(item.b64_json, 'base64');
    else if (item?.url) {
      bytes = await downloadSafeImage(item.url, new URL(baseUrl).origin, signal, fetchImpl);
    } else throw new Error('Image provider returned no image.');
  } else if (activeProvider === 'procedural') {
    const canvas = createCanvas(width, height), ctx = canvas.getContext('2d');
    const gradient = ctx.createLinearGradient(0, 0, width, height); gradient.addColorStop(0, '#101923'); gradient.addColorStop(.65, '#102e3b'); gradient.addColorStop(1, '#071017'); ctx.fillStyle = gradient; ctx.fillRect(0, 0, width, height);
    ctx.strokeStyle = '#ffffff0b'; ctx.lineWidth = 1;
    for (let x = -height; x < width; x += 72) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x + height, height); ctx.stroke(); }
    bytes = await canvas.encode('png');
  } else throw new Error('Unsupported image provider.');

  const image = await loadImage(bytes); if (!image.width || image.width * image.height > 24000000) throw new Error('Generated image exceeds the pixel limit.');
  const canvas = createCanvas(image.width, image.height); canvas.getContext('2d').drawImage(image, 0, 0);
  return { status: 'ready', provider: activeProvider, src: writeAsset(projectDir, 'covers/assets', await canvas.encode('png'), 'png', 'background'), width: image.width, height: image.height };
}
