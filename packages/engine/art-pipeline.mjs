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
 * Pure-Node deterministic border flood-fill + feathered anti-aliased alpha matting.
 * Removes solid studio backgrounds from AI-generated sprite images while keeping interior subject
 * highlights 100% intact (never punches holes inside the subject!).
 */
export async function matteSolidBackgroundToAlpha(imageBytes, { tolerance = 38, feather = 22 } = {}) {
  const img = await loadImage(imageBytes);
  const W = img.width;
  const H = img.height;
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0, W, H);
  const imgData = ctx.getImageData(0, 0, W, H);
  const data = imgData.data;

  // Estimate studio background color from 4 corners
  const corners = [0, (W - 1) * 4, ((H - 1) * W) * 4, (W * H - 1) * 4];
  let br = 0, bg = 0, bb = 0;
  for (const idx of corners) { br += data[idx]; bg += data[idx + 1]; bb += data[idx + 2]; }
  br /= 4; bg /= 4; bb /= 4;

  const dist = (px) => {
    const o = px * 4;
    const dr = data[o] - br;
    const dg = data[o + 1] - bg;
    const db = data[o + 2] - bb;
    return Math.sqrt(dr * dr + dg * dg + db * db);
  };

  // BFS flood-fill from all 4 borders across pixels within (tolerance + feather)
  const total = W * H;
  const visited = new Uint8Array(total);
  const bgMask = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0, tail = 0;

  const maxD = tolerance + feather;
  const push = (idx) => {
    if (visited[idx]) return;
    visited[idx] = 1;
    if (dist(idx) <= maxD) {
      bgMask[idx] = 1;
      queue[tail++] = idx;
    }
  };

  for (let x = 0; x < W; x += 1) { push(x); push((H - 1) * W + x); }
  for (let y = 0; y < H; y += 1) { push(y * W); push(y * W + (W - 1)); }

  while (head < tail) {
    const idx = queue[head++];
    const x = idx % W;
    const y = (idx - x) / W;
    if (x > 0) push(idx - 1);
    if (x + 1 < W) push(idx + 1);
    if (y > 0) push(idx - W);
    if (y + 1 < H) push(idx + W);
  }

  // Apply smooth feathered alpha onto flooded background region
  for (let i = 0; i < total; i += 1) {
    if (!bgMask[i]) continue;
    const d = dist(i);
    const o = i * 4;
    if (d <= tolerance) {
      data[o + 3] = 0;
    } else {
      const alpha = Math.max(0, Math.min(1, (d - tolerance) / Math.max(1, feather)));
      data[o + 3] = Math.round(data[o + 3] * alpha);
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

  if (activeProv === 'dashscope-image') {
    const profile = resolveDashScopeProfile(config, config.providers.imageGen.dashscopeImage);
    const apiKey = await secretStore.get(profile.secretRef);
    if (apiKey) {
      const size = kind === 'backdrop' ? '1280*720' : '1024*1024';
      const generated = await requestDashScopeImage(built.prompt, { ...profile, negativePrompt: built.negativePrompt, size }, {
        apiKey,
        fetchImpl,
        signal,
      });
      let bytes = generated.bytes;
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
