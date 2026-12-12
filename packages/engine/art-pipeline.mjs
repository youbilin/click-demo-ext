/**
 * ClickVideo v5 AI Illustrated Art Pipeline & Local Reusable Art Library (`~/.clickvideo/art/`).
 *
 * Bridges DashScope Wanx / Qwen-Image, OpenAI-compatible ImageGen, or Agent-supplied images with
 * Style-Direction Locking (`clay-diorama`, `editorial-gouache`, `isometric-studio`, `ink-cutout`),
 * SHA-256 caching, and pure-Node border flood-fill / MODNet transparent alpha matting for 2.5D sprites.
 */

import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { createSecretStore, DEFAULT_CONFIG_DIR, readUserConfig, resolveDashScopeProfile } from './config/index.mjs';
import { atomicWrite, readProject, resolveProjectAsset, writeAsset } from './workspace.mjs';
import { requestDashScopeImage } from './ai-router/image.mjs';

const requireEngine = createRequire(new URL('./package.json', import.meta.url));
const { createCanvas, loadImage } = requireEngine('@napi-rs/canvas');

export const ART_DIRECTION_PRESETS = Object.freeze({
  'clay-diorama': {
    id: 'clay-diorama',
    name: '黏土微缩手办 · Clay Diorama',
    prefix: 'Cute refined matte polymer clay miniature 3D illustration, soft studio softbox lighting, tactile smooth rounded forms, Pixar/Kurzgesagt craft quality, harmonious warm palette,',
    spriteSuffix: 'isolated centered single object on pure solid flat #F4F0E6 background, clean sharp silhouette, soft minimal floor contact, no text, no letters, no watermark',
    backdropSuffix: 'wide 16:9 atmospheric miniature studio backdrop, generous clean breathing space in center and bottom, soft depth of field, no text, no letters, no watermark',
    negativePrompt: 'text, letters, watermark, logo, busy cluttered background, photorealistic harsh noise, distorted anatomy, ugly low-poly',
  },
  'editorial-gouache': {
    id: 'editorial-gouache',
    name: '温暖绘本水粉 · Editorial Gouache',
    prefix: 'Warm hand-painted editorial gouache storybook illustration, fine cotton paper texture, restrained Morandi cream, forest green and terracotta accents, New Yorker magazine art direction,',
    spriteSuffix: 'isolated centered single illustrated object on pure solid flat #F6F1E4 paper background, crisp outer contour, no text, no letters, no watermark',
    backdropSuffix: 'wide 16:9 serene editorial gouache landscape backdrop, warm paper texture, clean uncluttered horizon, no text, no letters, no watermark',
    negativePrompt: 'text, letters, watermark, neon cyber glow, harsh 3d plastic, photorealistic stock photo',
  },
  'isometric-studio': {
    id: 'isometric-studio',
    name: '精密微缩工业 · Isometric Studio',
    prefix: 'Ultra-clean isometric miniature industrial product design render, Apple/Spline studio aesthetic, brushed aluminum and matte dark slate surfaces, subtle emerald accent light, soft diffused shadow,',
    spriteSuffix: 'isolated centered single isometric object on pure solid flat #0D1117 background, clean edges, no text, no labels, no watermark',
    backdropSuffix: 'wide 16:9 minimal architectural dark studio environment, subtle horizon falloff, clean negative space, no text, no watermark',
    negativePrompt: 'text, letters, watermark, messy wires, rainbow neon, cheap low-poly, blurry',
  },
  'ink-cutout': {
    id: 'ink-cutout',
    name: '复古纸艺剪贴 · Ink Cutout',
    prefix: 'Tactile editorial paper-cutout collage illustration with delicate black ink contours, layered thick kraft and cream paper craft, studio overhead shadow, modern Vox/documentary art direction,',
    spriteSuffix: 'isolated centered single paper-cutout object on pure solid flat #F4F0E6 background, crisp cut edge, no text, no letters, no watermark',
    backdropSuffix: 'wide 16:9 textured archival paper collage backdrop, subtle tonal layers, clean open space, no text, no watermark',
    negativePrompt: 'text, letters, watermark, 3d glossy plastic, neon gradients, photographic clutter',
  },
});

const ALLOWED_ART_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp']);

function insideRoot(root, candidate) {
  const r = existsSync(root) ? realpathSync(root) : resolve(root);
  const c = existsSync(candidate) ? realpathSync(candidate) : resolve(candidate);
  const rel = relative(r, c);
  return !rel.startsWith('..') && !isAbsolute(rel);
}

export function buildArtPrompt(subjectPrompt, { artDirection = 'clay-diorama', kind = 'sprite' } = {}) {
  const preset = ART_DIRECTION_PRESETS[artDirection] || ART_DIRECTION_PRESETS['clay-diorama'];
  const suffix = kind === 'backdrop' ? preset.backdropSuffix : preset.spriteSuffix;
  return {
    artDirection: preset.id,
    prompt: `${preset.prefix} ${String(subjectPrompt || '').trim()}, ${suffix}`.slice(0, 1200),
    negativePrompt: preset.negativePrompt,
  };
}

/**
 * Pure-Node deterministic gradient-aware border flood-fill + feathered anti-aliased alpha matting.
 * Walks inward from all 4 borders across smooth studio wall gradients & soft shadows (local step
 * similarity + border palette match), stopping cleanly at crisp subject silhouettes so interior
 * subject highlights are NEVER punched out and rectangular sticker borders disappear completely.
 */
export async function matteSolidBackgroundToAlpha(imageBytes, { tolerance = 56, feather = 26, stepLimit = 22 } = {}) {
  const img = await loadImage(imageBytes);
  const W = img.width;
  const H = img.height;
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0, W, H);
  const imgData = ctx.getImageData(0, 0, W, H);
  const data = imgData.data;

  // Sample border palette along all 4 edges (32 anchor swatches) to handle studio wall gradients
  const borderSamples = [];
  for (let i = 0; i < 8; i += 1) {
    const fx = Math.round(((i + 0.5) / 8) * (W - 1));
    const fy = Math.round(((i + 0.5) / 8) * (H - 1));
    for (const idx of [fx, (H - 1) * W + fx, fy * W, fy * W + (W - 1)]) {
      const o = idx * 4;
      borderSamples.push([data[o], data[o + 1], data[o + 2]]);
    }
  }

  const distToBorderPalette = (px) => {
    const o = px * 4;
    const r = data[o], g = data[o + 1], b = data[o + 2];
    let best = 9999;
    for (let i = 0; i < borderSamples.length; i += 1) {
      const s = borderSamples[i];
      const dr = r - s[0], dg = g - s[1], db = b - s[2];
      const d = Math.sqrt(dr * dr + dg * dg + db * db);
      if (d < best) best = d;
    }
    return best;
  };

  const pairDist = (a, b) => {
    const oa = a * 4, ob = b * 4;
    const dr = data[oa] - data[ob], dg = data[oa + 1] - data[ob + 1], db = data[oa + 2] - data[ob + 2];
    return Math.sqrt(dr * dr + dg * dg + db * db);
  };

  const total = W * H;
  const visited = new Uint8Array(total);
  const bgMask = new Uint8Array(total);
  const bgDist = new Float32Array(total);
  const queue = new Int32Array(total);
  let head = 0, tail = 0;
  const maxD = tolerance + feather;

  const seedBorder = (idx) => {
    if (visited[idx]) return;
    visited[idx] = 1;
    const d = distToBorderPalette(idx);
    bgMask[idx] = 1;
    bgDist[idx] = d;
    queue[tail++] = idx;
  };
  for (let x = 0; x < W; x += 1) { seedBorder(x); seedBorder((H - 1) * W + x); }
  for (let y = 0; y < H; y += 1) { seedBorder(y * W); seedBorder(y * W + (W - 1)); }

  const tryStep = (fromIdx, toIdx) => {
    if (visited[toIdx]) return;
    const dBorder = distToBorderPalette(toIdx);
    const dStep = pairDist(fromIdx, toIdx);
    if (dBorder <= maxD && (dBorder <= tolerance * 0.72 || dStep <= stepLimit)) {
      visited[toIdx] = 1;
      bgMask[toIdx] = 1;
      bgDist[toIdx] = dBorder;
      queue[tail++] = toIdx;
    }
  };

  while (head < tail) {
    const idx = queue[head++];
    const x = idx % W;
    const y = (idx - x) / W;
    if (x > 0) tryStep(idx, idx - 1);
    if (x + 1 < W) tryStep(idx, idx + 1);
    if (y > 0) tryStep(idx, idx - W);
    if (y + 1 < H) tryStep(idx, idx + W);
  }

  // Soft outer 5% vignette fade so no faint rectangular boundary seam can ever survive
  const edgeX = Math.max(4, Math.round(W * 0.05));
  const edgeY = Math.max(4, Math.round(H * 0.05));

  for (let i = 0; i < total; i += 1) {
    const o = i * 4;
    if (bgMask[i]) {
      const d = bgDist[i];
      if (d <= tolerance) {
        data[o + 3] = 0;
      } else {
        const alpha = Math.max(0, Math.min(1, (d - tolerance) / Math.max(1, feather)));
        data[o + 3] = Math.round(data[o + 3] * alpha);
      }
    } else {
      const x = i % W;
      const y = (i - x) / W;
      const fx = Math.min(1, x / edgeX, (W - 1 - x) / edgeX);
      const fy = Math.min(1, y / edgeY, (H - 1 - y) / edgeY);
      const ef = Math.min(fx, fy);
      if (ef < 1) data[o + 3] = Math.round(data[o + 3] * ef * ef);
    }
  }

  ctx.putImageData(imgData, 0, 0);
  return { bytes: canvas.toBuffer('image/png'), width: W, height: H };
}

/**
 * Lists reusable art assets from ~/.clickvideo/art/ and optional projectDir/assets/art/.
 */
export function listArtAssets({ projectDir = null, configDir = DEFAULT_CONFIG_DIR } = {}) {
  const results = [];
  const collectDir = (dir, source, prefix = '') => {
    if (!dir || !existsSync(dir)) return;
    for (const name of readdirSync(dir).sort()) {
      if (name.startsWith('.')) continue;
      const full = join(dir, name);
      if (!insideRoot(dir, full)) continue;
      const st = statSync(full);
      if (st.isDirectory()) {
        collectDir(full, source, prefix ? `${prefix}/${name}` : name);
        continue;
      }
      const ext = extname(name).toLowerCase();
      if (!ALLOWED_ART_EXTS.has(ext)) continue;
      const rel = prefix ? `${prefix}/${name}` : name;
      results.push({
        id: `${source}:${rel}`,
        name: basename(name, ext),
        src: source === 'project' ? `assets/art/${rel}` : full,
        source,
        sizeBytes: st.size,
      });
    }
  };
  collectDir(join(resolve(configDir || DEFAULT_CONFIG_DIR), 'art'), 'user');
  if (projectDir) collectDir(join(resolve(projectDir), 'assets/art'), 'project');
  return results;
}

/**
 * Generates or attaches a Style-Locked illustrated art asset (backdrop or matted transparent sprite).
 */
export async function generateSceneArt(projectPath, {
  prompt = '',
  name = 'art',
  kind = 'sprite',
  artDirection = 'clay-diorama',
  matteSubject = true,
  saveToLibrary = false,
  sourceImagePath = null,
  provider = null,
  configDir = DEFAULT_CONFIG_DIR,
  fetchImpl = fetch,
  signal,
} = {}) {
  const { project, projectDir } = readProject(projectPath);
  const dirStyle = artDirection || project.brief?.artDirection || 'clay-diorama';
  const built = buildArtPrompt(prompt, { artDirection: dirStyle, kind });
  const slug = String(name || 'art').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48) || 'art';

  // Mode 1: Direct attach of an Agent-generated or local image file (with optional automatic alpha matting!)
  if (sourceImagePath) {
    const abs = resolve(sourceImagePath);
    if (!existsSync(abs)) throw new Error('Source art image not found.');
    let bytes = readFileSync(abs);
    let matted = false;
    if (kind === 'sprite' && matteSubject !== false) {
      const res = await matteSolidBackgroundToAlpha(bytes);
      bytes = res.bytes;
      matted = true;
    }
    const src = writeAsset(projectDir, 'assets/art', bytes, 'png', slug);
    if (saveToLibrary) {
      const libDir = join(resolve(configDir || DEFAULT_CONFIG_DIR), 'art', built.artDirection);
      mkdirSync(libDir, { recursive: true });
      atomicWrite(join(libDir, `${slug}.png`), bytes);
    }
    return { ok: true, src, path: resolveProjectAsset(projectDir, src), kind, artDirection: built.artDirection, matted, cached: false, bytes, mimeType: 'image/png' };
  }

  if (!String(prompt || '').trim()) throw new Error('Provide a descriptive art prompt or sourceImagePath.');

  const cacheKey = createHash('sha256')
    .update(JSON.stringify({ prompt: built.prompt, negativePrompt: built.negativePrompt, kind, matteSubject: kind === 'sprite' && matteSubject !== false }))
    .digest('hex')
    .slice(0, 20);
  const cacheManifest = resolveProjectAsset(projectDir, `assets/art/.cache_${cacheKey}.json`);
  if (existsSync(cacheManifest)) {
    try {
      const cached = JSON.parse(readFileSync(cacheManifest, 'utf8'));
      const file = resolveProjectAsset(projectDir, cached.src);
      if (existsSync(file)) {
        return { ...cached, ok: true, path: file, cached: true, bytes: readFileSync(file), mimeType: 'image/png' };
      }
    } catch {}
  }

  const config = readUserConfig(configDir);
  const activeProv = provider || config.providers.imageGen.activeProvider;
  const secretStore = createSecretStore(configDir);

  if (activeProv === 'dashscope-image' || provider === 'dashscope-image') {
    const profile = resolveDashScopeProfile(config, config.providers.imageGen.dashscopeImage);
    let secretRef = profile.secretRef;
    let apiKey = await secretStore.get(secretRef);
    if (!apiKey && config.providers.tts?.dashscopeTts?.secretRef) {
      secretRef = config.providers.tts.dashscopeTts.secretRef;
      apiKey = await secretStore.get(secretRef);
    }
    if (apiKey) {
      const size = kind === 'backdrop' ? '1280*720' : '1024*1024';
      const baseUrl = profile.baseUrl || config.providers.tts?.dashscopeTts?.baseUrl || 'https://dashscope.aliyuncs.com/compatible-mode/v1';
      const rawBuf = await requestDashScopeImage(built.prompt, {
        ...profile,
        baseUrl,
        secretRef,
        model: profile.model || 'wanx2.1-t2i-turbo',
      }, {
        secretStore,
        negativePrompt: built.negativePrompt,
        size,
        fetchImpl,
        signal,
      });
      let bytes = Buffer.isBuffer(rawBuf) ? rawBuf : Buffer.from(rawBuf.bytes || rawBuf);
      let matted = false;
      if (kind === 'sprite' && matteSubject !== false) {
        const res = await matteSolidBackgroundToAlpha(bytes);
        bytes = res.bytes;
        matted = true;
      }
      const src = writeAsset(projectDir, 'assets/art', bytes, 'png', `${slug}_${cacheKey.slice(0, 8)}`);
      const meta = { src, kind, artDirection: built.artDirection, prompt: built.prompt, matted, provider: 'dashscope-image' };
      atomicWrite(cacheManifest, JSON.stringify(meta, null, 2));
      if (saveToLibrary) {
        const libDir = join(resolve(configDir || DEFAULT_CONFIG_DIR), 'art', built.artDirection);
        mkdirSync(libDir, { recursive: true });
        atomicWrite(join(libDir, `${slug}.png`), bytes);
      }
      return { ...meta, ok: true, path: resolveProjectAsset(projectDir, src), cached: false, bytes, mimeType: 'image/png' };
    }
  }

  // Graceful delegation when no paid image API key is configured
  return {
    ok: true,
    delegated: true,
    kind,
    artDirection: built.artDirection,
    prompt: built.prompt,
    negativePrompt: built.negativePrompt,
    instructions: 'Generate this image with your native image tool or configure DashScope ImageGen, then re-call generate_scene_art with sourceImagePath to auto-matte and attach it into assets/art/.',
  };
}
