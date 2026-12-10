import { createCanvas, loadImage } from '@napi-rs/canvas';
import { readFileSync } from 'node:fs';
import { readProject, writeAsset, resolveProjectAsset } from '../workspace.mjs';
import { readUserConfig, createSecretStore, validateProviderUrl } from '../config/index.mjs';
import { boundedResponse } from '../models.mjs';

const SIZES = { '16:9': [1920, 1080], '3:4': [1242, 1656], '9:16': [1080, 1920] };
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
  if (options.agentCall !== false && config.providers.imageGen.agentCallPolicy === 'delegate-to-agent') {
    return { status: 'delegated', capability: 'image-generation', prompt, negativePrompt: config.stylePresets.imageNegativePrompt,
      size: { width, height }, targetPath: resolveProjectAsset(projectDir, 'covers/agent-background.png'),
      nextStep: { tool: 'compose_cover', args: { projectPath: projectDir, backgroundImagePath: resolveProjectAsset(projectDir, 'covers/agent-background.png') } } };
  }
  let bytes;
  if (config.providers.imageGen.activeProvider === 'openai-compatible') {
    const provider = config.providers.imageGen.openaiCompatible, baseUrl = validateProviderUrl(provider.baseUrl);
    if (!baseUrl) throw new Error('Configure an image provider URL first.');
    const secret = await (options.secretStore || createSecretStore(options.configDir)).get(provider.secretRef);
    const signal = options.signal || AbortSignal.timeout(180000);
    const response = await fetch(`${baseUrl}/images/generations`, { method: 'POST', signal,
      headers: { 'Content-Type': 'application/json', ...(secret ? { Authorization: `Bearer ${secret}` } : {}) },
      body: JSON.stringify({ model: provider.model, prompt, n: 1, size: provider.size || (width > height ? '1536x1024' : '1024x1536'), ...(provider.extraBody || {}) }) });
    const payload = JSON.parse((await boundedResponse(response, 48 * 1024 * 1024, signal)).toString('utf8'));
    const item = payload.data?.[0];
    if (item?.b64_json) bytes = Buffer.from(item.b64_json, 'base64');
    else if (item?.url) {
      const url = new URL(item.url), providerUrl = new URL(baseUrl);
      if (url.username || url.password || (url.protocol !== 'https:' && url.origin !== providerUrl.origin)) throw new Error('Image provider returned an unsafe asset URL.');
      bytes = await boundedResponse(await fetch(url, { signal }), 32 * 1024 * 1024, signal);
    } else throw new Error('Image provider returned no image.');
  } else if (config.providers.imageGen.activeProvider === 'procedural') {
    const canvas = createCanvas(width, height), ctx = canvas.getContext('2d');
    const gradient = ctx.createLinearGradient(0, 0, width, height); gradient.addColorStop(0, '#101923'); gradient.addColorStop(.65, '#102e3b'); gradient.addColorStop(1, '#071017'); ctx.fillStyle = gradient; ctx.fillRect(0, 0, width, height);
    ctx.strokeStyle = '#ffffff0b'; ctx.lineWidth = 1;
    for (let x = -height; x < width; x += 72) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x + height, height); ctx.stroke(); }
    bytes = await canvas.encode('png');
  } else throw new Error('Unsupported image provider.');
  const image = await loadImage(bytes); if (!image.width || image.width * image.height > 24000000) throw new Error('Generated image exceeds the pixel limit.');
  const canvas = createCanvas(image.width, image.height); canvas.getContext('2d').drawImage(image, 0, 0);
  return { status: 'ready', provider: config.providers.imageGen.activeProvider, src: writeAsset(projectDir, 'covers/assets', await canvas.encode('png'), 'png', 'background'), width: image.width, height: image.height };
}
