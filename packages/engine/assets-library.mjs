import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, unlinkSync, watch } from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { projectKey, SCENE_THEMES } from '../core/model.js';
import { DEFAULT_CONFIG_DIR } from './config/index.mjs';
import { atomicWrite } from './workspace.mjs';
import { pcmToWav, probeMedia } from './render/media.mjs';
import { analyzeBgmBeatGrid } from './render/beat-grid.mjs';

export const BUILTIN_SKILLS_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../visual-skills');
const ALLOWED_BGM_EXTS = new Set(['.mp3', '.wav', '.ogg', '.m4a', '.flac']);
const MAX_BGM_BYTES = 64 * 1024 * 1024;
const MAX_SKILL_BYTES = 2 * 1024 * 1024;

const DEFAULT_SKILL_META = {
  'hero-title': { category: 'intro', tags: ['title', 'hero', 'opener'] },
  'outro-cta': { category: 'outro', tags: ['cta', 'ending', 'brand'] },
  'ranking-board': { category: 'data', tags: ['ranking', 'list', 'leaderboard'] },
  'github-repo-showcase': { category: 'code', tags: ['github', 'repo', 'stars'] },
  'code-magic-move': { category: 'code', tags: ['code', 'diff', 'shiki'] },
  'terminal-replay': { category: 'code', tags: ['terminal', 'cli', 'command'] },
  'metric-counter': { category: 'data', tags: ['metric', 'kpi', 'chart'] },
  'device-3d-stage': { category: 'product', tags: ['3d', 'device', 'mockup'] },
  'split-compare': { category: 'comparison', tags: ['before-after', 'compare', 'slider'] },
  'news-editorial': { category: 'editorial', tags: ['news', 'quote', 'article'] },
};

export const BUILTIN_BGM_TRACKS = Object.freeze([
  { id: 'builtin:aurora-ambient', name: 'Aurora Ambient · 极光微风', mood: 'calm', bpm: 92, durationMs: 16000, source: 'builtin', chords: [[220, 277.18, 329.63, 415.3], [196, 246.94, 293.66, 369.99], [174.61, 220, 261.63, 329.63], [164.81, 207.65, 246.94, 329.63]] },
  { id: 'builtin:keynote-pulse', name: 'Keynote Pulse · 发布会律动', mood: 'upbeat', bpm: 116, durationMs: 16000, source: 'builtin', chords: [[261.63, 329.63, 392, 493.88], [220, 261.63, 329.63, 392], [174.61, 220, 261.63, 349.23], [196, 246.94, 293.66, 392]] },
  { id: 'builtin:focus-lofi', name: 'Focus Lo-Fi · 专注节奏', mood: 'focus', bpm: 86, durationMs: 16000, source: 'builtin', chords: [[196, 246.94, 293.66, 349.23], [164.81, 196, 246.94, 293.66], [146.83, 174.61, 220, 261.63], [196, 246.94, 293.66, 392]] },
  { id: 'builtin:tech-horizon', name: 'Tech Horizon · 科技地平线', mood: 'cinematic', bpm: 104, durationMs: 16000, source: 'builtin', chords: [[146.83, 220, 293.66, 369.99], [164.81, 246.94, 329.63, 392], [196, 293.66, 392, 493.88], [146.83, 220, 293.66, 440]] },
]);

export function assetsPaths(configDir = DEFAULT_CONFIG_DIR) {
  const base = resolve(configDir || DEFAULT_CONFIG_DIR);
  return {
    base,
    skillsDir: join(base, 'skills'),
    stylesDir: join(base, 'styles'),
    artDir: join(base, 'art'),
    models3dDir: join(base, 'models-3d'),
    bgmDir: join(base, 'bgm'),
    builtinBgmCacheDir: join(base, 'bgm', '.builtin-cache'),
  };
}

function insideRoot(root, candidate) {
  const resolvedRoot = existsSync(root) ? realpathSync(root) : resolve(root);
  const resolvedPath = existsSync(candidate) ? realpathSync(candidate) : resolve(candidate);
  const rel = relative(resolvedRoot, resolvedPath);
  return !rel.startsWith('..') && !isAbsolute(rel);
}

export function validateSceneHtml(source) {
  if (typeof source !== 'string' || Buffer.byteLength(source) > MAX_SKILL_BYTES) throw new Error('Scene source must be HTML under 2MB.');
  if (!/window\.__CLICKVIDEO_SCENE__\s*=/.test(source)) throw new Error('Scene source must assign window.__CLICKVIDEO_SCENE__.');
  if (/\b(?:setInterval|setTimeout)\s*\(/.test(source)) throw new Error('Derive scene state from seek(timeMs); timers are unsupported.');
  if (/while\s*\(\s*true\s*\)|for\s*\(\s*;\s*;/.test(source)) throw new Error('Unbounded scene loops are unsupported.');
  if (/<(?:script|iframe|object|embed)[^>]+(?:src|data)\s*=\s*["'](?:https?:)?\/\//i.test(source) || /@import\s*(?:url\()?\s*["']https?:/i.test(source)) {
    throw new Error('Scene executable dependencies must be local.');
  }
  return { valid: true, contractVersion: 1 };
}

function normalizeSkillManifest(raw, { source, fallbackId }) {
  if (!raw || typeof raw !== 'object') throw new Error('Invalid skill manifest.');
  const baseId = projectKey(raw.id) || projectKey(fallbackId);
  if (!baseId) throw new Error('Invalid skill ID.');
  const meta = DEFAULT_SKILL_META[baseId] || { category: 'custom', tags: [] };
  const entry = typeof raw.entry === 'string' && raw.entry.trim() ? raw.entry.trim() : 'index.html';
  if (entry.includes('..') || isAbsolute(entry) || !entry.endsWith('.html')) throw new Error('Invalid skill entry HTML.');
  const propsSchema = raw.propsSchema && typeof raw.propsSchema === 'object'
    ? raw.propsSchema
    : { type: 'object', properties: {}, required: [], additionalProperties: true };
  return {
    ...raw,
    id: baseId,
    name: String(raw.name || baseId).slice(0, 120),
    description: String(raw.description || '').slice(0, 400),
    category: String(raw.category || meta.category).slice(0, 40),
    tags: Array.isArray(raw.tags) ? raw.tags.slice(0, 12).map((t) => String(t).slice(0, 32)) : meta.tags,
    durationMs: Math.max(500, Math.min(300000, Number(raw.durationMs) || 4000)),
    entry,
    propsSchema,
    contractVersion: Number(raw.contractVersion) || 1,
    themes: Array.isArray(raw.themes) && raw.themes.length ? raw.themes.filter((t) => SCENE_THEMES.includes(t)) : [...SCENE_THEMES],
    source,
  };
}

/**
 * Lists built-in visual skills merged with validated user skills in ~/.clickvideo/skills/.
 */
export function listAllVisualSkills({ configDir = DEFAULT_CONFIG_DIR } = {}) {
  const builtinRoot = join(BUILTIN_SKILLS_ROOT, 'scenes');
  const builtins = [];
  const builtinIds = new Set();

  for (const folder of readdirSync(builtinRoot).sort()) {
    const manifestPath = join(builtinRoot, folder, 'manifest.json');
    if (!existsSync(manifestPath)) continue;
    const raw = JSON.parse(readFileSync(manifestPath, 'utf8'));
    const normalized = normalizeSkillManifest(raw, { source: 'builtin', fallbackId: folder });
    builtinIds.add(normalized.id);
    builtins.push(normalized);
  }

  const { skillsDir } = assetsPaths(configDir);
  const users = [];
  if (existsSync(skillsDir)) {
    for (const folder of readdirSync(skillsDir).sort()) {
      if (folder.startsWith('.')) continue;
      const dir = join(skillsDir, folder);
      try {
        if (!statSync(dir).isDirectory() || !insideRoot(skillsDir, dir)) continue;
        const manifestPath = join(dir, 'manifest.json');
        if (!existsSync(manifestPath)) continue;
        const raw = JSON.parse(readFileSync(manifestPath, 'utf8'));
        const normalized = normalizeSkillManifest(raw, { source: 'user', fallbackId: folder });
        const entryPath = join(dir, normalized.entry);
        if (!existsSync(entryPath) || !insideRoot(dir, entryPath)) continue;
        const html = readFileSync(entryPath, 'utf8');
        validateSceneHtml(html);
        // Never allow a user skill to silently hijack a built-in ID.
        if (builtinIds.has(normalized.id)) normalized.id = `user:${normalized.id}`;
        normalized.folder = folder;
        users.push(normalized);
      } catch {
        /* Skip malformed or unsafe user skills without breaking the catalog. */
      }
    }
  }

  return [...builtins, ...users];
}

export function resolveSkillEntry(skillId, { configDir = DEFAULT_CONFIG_DIR } = {}) {
  const builtinRoot = join(BUILTIN_SKILLS_ROOT, 'scenes');
  if (typeof skillId !== 'string' || !skillId) throw new Error('Unknown visual skill.');

  if (!skillId.startsWith('user:')) {
    const directDir = join(builtinRoot, skillId);
    if (existsSync(join(directDir, 'manifest.json')) && insideRoot(builtinRoot, directDir)) {
      const manifest = normalizeSkillManifest(JSON.parse(readFileSync(join(directDir, 'manifest.json'), 'utf8')), { source: 'builtin', fallbackId: skillId });
      return { manifest, dir: directDir, entryFile: join(directDir, manifest.entry), source: 'builtin' };
    }
  }

  const { skillsDir } = assetsPaths(configDir);
  const all = listAllVisualSkills({ configDir });
  const found = all.find((item) => item.id === skillId);
  if (!found) throw new Error('Unknown visual skill.');
  if (found.source === 'builtin') {
    const dir = join(builtinRoot, found.id);
    return { manifest: found, dir, entryFile: join(dir, found.entry), source: 'builtin' };
  }
  const dir = join(skillsDir, found.folder || found.id.replace(/^user:/, ''));
  if (!insideRoot(skillsDir, dir)) throw new Error('Skill path is outside the permitted directory.');
  return { manifest: found, dir, entryFile: join(dir, found.entry), source: 'user' };
}

export function importUserSkill({ configDir = DEFAULT_CONFIG_DIR, id, manifest, source, assets = [] }) {
  validateSceneHtml(source);
  const safeId = projectKey(String(id || manifest?.id || '').replace(/^user:/, ''));
  if (!safeId) throw new Error('Invalid user skill ID.');
  const normalized = normalizeSkillManifest({ ...manifest, id: safeId, entry: 'index.html' }, { source: 'user', fallbackId: safeId });
  const { skillsDir } = assetsPaths(configDir);
  const targetDir = join(skillsDir, safeId);
  mkdirSync(targetDir, { recursive: true });
  atomicWrite(join(targetDir, 'manifest.json'), JSON.stringify({
    id: normalized.id,
    name: normalized.name,
    description: normalized.description,
    category: normalized.category,
    tags: normalized.tags,
    durationMs: normalized.durationMs,
    propsSchema: normalized.propsSchema,
    entry: 'index.html',
    contractVersion: 1,
    themes: normalized.themes,
  }, null, 2));
  atomicWrite(join(targetDir, 'index.html'), source);
  for (const item of assets) {
    const name = String(item.name || '').replaceAll('\\', '/');
    if (!name || name.startsWith('/') || name.includes(':') || name.split('/').some((p) => !p || p === '.' || p === '..')) {
      throw new Error('Invalid skill asset name.');
    }
    const bytes = Buffer.isBuffer(item.bytes) ? item.bytes : Buffer.from(item.data || '', 'base64');
    if (bytes.length > 16 * 1024 * 1024) throw new Error('Skill asset exceeds 16MB.');
    const dest = join(targetDir, 'assets', name);
    mkdirSync(dirname(dest), { recursive: true });
    atomicWrite(dest, bytes);
  }
  return listAllVisualSkills({ configDir }).find((s) => s.folder === safeId) || normalized;
}

/**
 * Generates a warm, seamlessly loopable stereo ambient WAV for built-in BGM tracks.
 */
function synthesizeBuiltinBgm(track) {
  const sampleRate = 48000;
  const totalSamples = Math.round((track.durationMs / 1000) * sampleRate);
  const stereo = new Float32Array(totalSamples * 2);
  const chords = track.chords;
  const beatHz = track.bpm / 60;

  for (let i = 0; i < totalSamples; i += 1) {
    const t = i / sampleRate;
    const progress = i / totalSamples;
    const chordFloat = progress * chords.length;
    const chordIdx = Math.floor(chordFloat) % chords.length;
    const nextIdx = (chordIdx + 1) % chords.length;
    const chordFrac = chordFloat - Math.floor(chordFloat);
    const blend = chordFrac > 0.85 ? (chordFrac - 0.85) / 0.15 : 0;

    const currentChord = chords[chordIdx];
    const nextChord = chords[nextIdx];
    const pulse = 0.78 + 0.22 * Math.sin(2 * Math.PI * beatHz * 0.5 * t);
    let left = 0;
    let right = 0;

    for (let n = 0; n < currentChord.length; n += 1) {
      const freqA = currentChord[n];
      const freqB = nextChord[n];
      const detune = (n % 2 === 0 ? 0.35 : -0.35);
      const voiceA = (Math.sin(2 * Math.PI * freqA * t) + 0.25 * Math.sin(4 * Math.PI * freqA * t)) * (1 - blend);
      const voiceB = (Math.sin(2 * Math.PI * freqB * t) + 0.25 * Math.sin(4 * Math.PI * freqB * t)) * blend;
      const panL = n % 2 === 0 ? 0.62 : 0.38;
      const panR = 1 - panL;
      const val = (voiceA + voiceB) * 0.095;
      left += val * panL * Math.cos(detune * 0.1) + Math.sin(2 * Math.PI * (freqA + detune) * t) * 0.015 * (1 - blend);
      right += val * panR + Math.sin(2 * Math.PI * (freqA - detune) * t) * 0.015 * (1 - blend);
    }

    // Soft rhythmic pluck shimmer synchronized to BPM
    const beatPhase = (t * beatHz) % 1;
    const pluckEnv = Math.exp(-beatPhase * 9) * 0.032;
    const arpFreq = currentChord[Math.floor(t * beatHz) % currentChord.length] * 2;
    const pluck = Math.sin(2 * Math.PI * arpFreq * t) * pluckEnv;

    // Gentle edge crossfade envelope for click-free loop boundaries
    const edgeSamples = Math.round(sampleRate * 0.04);
    const loopEnv = i < edgeSamples ? i / edgeSamples : i > totalSamples - edgeSamples ? (totalSamples - i) / edgeSamples : 1;

    stereo[i * 2] = (left * pulse + pluck * 0.8) * loopEnv;
    stereo[i * 2 + 1] = (right * pulse + pluck * 1.1) * loopEnv;
  }

  return pcmToWav(stereo, sampleRate, 2);
}

export function ensureBuiltinBgmFile(trackId, { configDir = DEFAULT_CONFIG_DIR } = {}) {
  const track = BUILTIN_BGM_TRACKS.find((item) => item.id === trackId);
  if (!track) throw new Error('Unknown built-in BGM track.');
  const { builtinBgmCacheDir } = assetsPaths(configDir);
  mkdirSync(builtinBgmCacheDir, { recursive: true });
  const safeName = `${track.id.replace(/[^a-zA-Z0-9_-]/g, '_')}.wav`;
  const filePath = join(builtinBgmCacheDir, safeName);
  if (!existsSync(filePath)) {
    atomicWrite(filePath, synthesizeBuiltinBgm(track));
  }
  return { track, filePath };
}

function readBgmCache(bgmDir) {
  const file = join(bgmDir, 'manifest.json');
  if (!existsSync(file)) return {};
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * Lists built-in + user BGM tracks in ~/.clickvideo/bgm/.
 */
export async function listBgmTracks({ configDir = DEFAULT_CONFIG_DIR, ffprobe } = {}) {
  const { bgmDir } = assetsPaths(configDir);
  const builtins = BUILTIN_BGM_TRACKS.map(({ chords, ...rest }) => ({
    ...rest,
    path: `builtin://${rest.id}`,
  }));

  const users = [];
  if (existsSync(bgmDir)) {
    const cache = readBgmCache(bgmDir);
    let cacheDirty = false;
    for (const fileName of readdirSync(bgmDir).sort()) {
      if (fileName.startsWith('.') || fileName === 'manifest.json') continue;
      const ext = extname(fileName).toLowerCase();
      if (!ALLOWED_BGM_EXTS.has(ext)) continue;
      const fullPath = join(bgmDir, fileName);
      try {
        if (!insideRoot(bgmDir, fullPath)) continue;
        const stat = statSync(fullPath);
        if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_BGM_BYTES) continue;
        const stamp = `${Math.round(stat.mtimeMs)}:${stat.size}`;
        let meta = cache[fileName];
        if (!meta || meta.stamp !== stamp) {
          const probed = await probeMedia(fullPath, { ffprobe });
          if (!probed.streams.some((s) => s.codec_type === 'audio')) continue;
          let beat = null;
          try { beat = await analyzeBgmBeatGrid(fullPath); } catch {}
          meta = {
            stamp,
            durationMs: probed.durationMs,
            name: meta?.name || basename(fileName, ext),
            mood: meta?.mood || 'custom',
            bpm: meta?.bpm || beat?.bpm || null,
            beatOffsetMs: beat?.offsetMs ?? meta?.beatOffsetMs ?? 0,
          };
          cache[fileName] = meta;
          cacheDirty = true;
        }
        users.push({
          id: `user:${fileName}`,
          name: meta.name || basename(fileName, ext),
          fileName,
          path: fullPath,
          source: 'user',
          durationMs: meta.durationMs,
          mood: meta.mood || 'custom',
          bpm: meta.bpm || null,
          beatOffsetMs: meta.beatOffsetMs || 0,
        });
      } catch {
        /* Skip unreadable or non-audio files cleanly. */
      }
    }
    if (cacheDirty) {
      try { atomicWrite(join(bgmDir, 'manifest.json'), JSON.stringify(cache, null, 2)); } catch {}
    }
  }

  return [...builtins, ...users];
}

export async function resolveBgmFile(trackId, { configDir = DEFAULT_CONFIG_DIR, ffprobe } = {}) {
  if (typeof trackId !== 'string' || !trackId) throw new Error('Unknown BGM track.');
  if (trackId.startsWith('builtin:')) {
    return ensureBuiltinBgmFile(trackId, { configDir });
  }
  const tracks = await listBgmTracks({ configDir, ffprobe });
  const track = tracks.find((item) => item.id === trackId || item.fileName === trackId);
  if (!track) throw new Error('Unknown BGM track.');
  const { bgmDir } = assetsPaths(configDir);
  if (!insideRoot(bgmDir, track.path)) throw new Error('BGM path is outside the permitted directory.');
  return { track, filePath: track.path };
}

export async function importUserBgm({ configDir = DEFAULT_CONFIG_DIR, name, bytes, mood = 'custom', bpm = null, ffprobe }) {
  const safeBase = basename(String(name || 'track.mp3')).replace(/[^a-zA-Z0-9._一-鿿-]/g, '_');
  const ext = extname(safeBase).toLowerCase();
  if (!ALLOWED_BGM_EXTS.has(ext)) throw new Error('Unsupported BGM format. Use mp3, wav, ogg, m4a, or flac.');
  const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  if (!buffer.length || buffer.length > MAX_BGM_BYTES) throw new Error('BGM file must be between 1B and 64MB.');

  const { bgmDir } = assetsPaths(configDir);
  mkdirSync(bgmDir, { recursive: true });
  const dest = join(bgmDir, safeBase);
  if (!insideRoot(bgmDir, dest)) throw new Error('Invalid BGM filename.');
  atomicWrite(dest, buffer);

  try {
    const probed = await probeMedia(dest, { ffprobe });
    if (!probed.streams.some((s) => s.codec_type === 'audio')) throw new Error('File does not contain a valid audio stream.');
    const stat = statSync(dest);
    const cache = readBgmCache(bgmDir);
    let beat = null;
    try { beat = await analyzeBgmBeatGrid(dest); } catch {}
    const resolvedBpm = Number.isFinite(Number(bpm)) ? Math.round(Number(bpm)) : (beat?.bpm || null);
    cache[safeBase] = {
      stamp: `${Math.round(stat.mtimeMs)}:${stat.size}`,
      durationMs: probed.durationMs,
      name: basename(safeBase, ext),
      mood: String(mood || 'custom').slice(0, 32),
      bpm: resolvedBpm,
      beatOffsetMs: beat?.offsetMs ?? 0,
    };
    atomicWrite(join(bgmDir, 'manifest.json'), JSON.stringify(cache, null, 2));
    return {
      id: `user:${safeBase}`,
      name: cache[safeBase].name,
      fileName: safeBase,
      path: dest,
      source: 'user',
      durationMs: probed.durationMs,
      mood: cache[safeBase].mood,
      bpm: cache[safeBase].bpm,
      beatOffsetMs: cache[safeBase].beatOffsetMs,
    };
  } catch (error) {
    try { if (existsSync(dest)) unlinkSync(dest); } catch {}
    throw error;
  }
}

const HEX_RE = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;

export function validateStyleTokensCss(css) {
  if (typeof css !== 'string' || Buffer.byteLength(css) > 256 * 1024) throw new Error('Style tokens.css must be under 256KB.');
  if (/@import\s*(?:url\()?\s*["']?(?:https?:)?\/\//i.test(css) || /url\(\s*["']?(?:https?:)?\/\//i.test(css)) {
    throw new Error('Style tokens.css must not load external remote URLs.');
  }
  return true;
}

export function validateStyleBackdropJs(code) {
  if (typeof code !== 'string' || Buffer.byteLength(code) > 512 * 1024) throw new Error('Style backdrop.js must be under 512KB.');
  if (!/export\s+(?:async\s+)?function\s+drawBackdrop\b|export\s+const\s+drawBackdrop\b/.test(code)) {
    throw new Error('Style backdrop.js must export drawBackdrop.');
  }
  if (/\b(?:setInterval|setTimeout|fetch|XMLHttpRequest|WebSocket)\s*\(/.test(code)) {
    throw new Error('Style backdrop.js must be deterministic and offline (no timers or network calls).');
  }
  if (/while\s*\(\s*true\s*\)|for\s*\(\s*;\s*;/.test(code)) {
    throw new Error('Unbounded loops are unsupported in style backdrop.js.');
  }
  return true;
}

function normalizeStyleManifest(raw, { source, fallbackId }) {
  if (!raw || typeof raw !== 'object') throw new Error('Invalid style.json.');
  const baseId = projectKey(raw.id) || projectKey(fallbackId);
  if (!baseId) throw new Error('Invalid style ID.');
  const primary = raw.grounds?.primary;
  if (!primary || !HEX_RE.test(primary.bg || '') || !HEX_RE.test(primary.ink || '') || !HEX_RE.test(primary.accent || '')) {
    throw new Error(`Style "${baseId}" requires valid hex grounds.primary.{bg,ink,accent}.`);
  }
  const grounds = {};
  for (const key of ['primary', 'alt', 'contrast', 'accent']) {
    const g = raw.grounds?.[key] || primary;
    grounds[key] = {
      bg: HEX_RE.test(g.bg || '') ? g.bg : primary.bg,
      surface: HEX_RE.test(g.surface || '') ? g.surface : primary.surface || primary.bg,
      ink: HEX_RE.test(g.ink || '') ? g.ink : primary.ink,
      muted: HEX_RE.test(g.muted || '') ? g.muted : primary.muted || primary.ink,
      accent: HEX_RE.test(g.accent || '') ? g.accent : primary.accent,
      line: HEX_RE.test(g.line || '') ? g.line : primary.line || primary.muted || primary.ink,
      danger: HEX_RE.test(g.danger || '') ? g.danger : '#EF4444',
      mark: HEX_RE.test(g.mark || '') ? g.mark : primary.accent,
    };
  }
  return {
    ...raw,
    id: baseId,
    name: String(raw.name || baseId).slice(0, 120),
    tagline: String(raw.tagline || '').slice(0, 280),
    contractVersion: Number(raw.contractVersion) || 2,
    bestFor: Array.isArray(raw.bestFor) ? raw.bestFor.slice(0, 8).map((s) => String(s).slice(0, 60)) : [],
    grounds,
    groundRotation: Array.isArray(raw.groundRotation) && raw.groundRotation.length
      ? raw.groundRotation.filter((k) => ['primary', 'alt', 'contrast', 'accent'].includes(k))
      : ['primary', 'alt', 'primary', 'contrast'],
    source,
  };
}

function dirSizeBytes(dir) {
  let total = 0;
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) total += dirSizeBytes(full);
    else total += st.size;
    if (total > MAX_SKILL_BYTES) return total;
  }
  return total;
}

/** Lists 9 built-in Style Skills merged with validated ~/.clickvideo/styles/ user styles. */
export function listAllStyleSkills({ configDir = DEFAULT_CONFIG_DIR } = {}) {
  const builtinRoot = join(BUILTIN_SKILLS_ROOT, 'styles');
  const builtins = [];
  const builtinIds = new Set();

  if (existsSync(builtinRoot)) {
    for (const folder of readdirSync(builtinRoot).sort()) {
      const styleJson = join(builtinRoot, folder, 'style.json');
      if (!existsSync(styleJson)) continue;
      const raw = JSON.parse(readFileSync(styleJson, 'utf8'));
      const normalized = normalizeStyleManifest(raw, { source: 'builtin', fallbackId: folder });
      builtinIds.add(normalized.id);
      builtins.push(normalized);
    }
  }

  const { stylesDir } = assetsPaths(configDir);
  const users = [];
  if (existsSync(stylesDir)) {
    for (const folder of readdirSync(stylesDir).sort()) {
      if (folder.startsWith('.')) continue;
      const dir = join(stylesDir, folder);
      try {
        if (!statSync(dir).isDirectory() || !insideRoot(stylesDir, dir)) continue;
        if (dirSizeBytes(dir) > MAX_SKILL_BYTES) continue;
        const styleJson = join(dir, 'style.json');
        if (!existsSync(styleJson)) continue;
        const raw = JSON.parse(readFileSync(styleJson, 'utf8'));
        const normalized = normalizeStyleManifest(raw, { source: 'user', fallbackId: folder });
        const tokensFile = join(dir, 'tokens.css');
        if (existsSync(tokensFile)) validateStyleTokensCss(readFileSync(tokensFile, 'utf8'));
        const backdropFile = join(dir, 'backdrop.js');
        if (existsSync(backdropFile)) validateStyleBackdropJs(readFileSync(backdropFile, 'utf8'));
        if (builtinIds.has(normalized.id)) normalized.id = `user:${normalized.id}`;
        normalized.folder = folder;
        users.push(normalized);
      } catch {
        /* Skip malformed or unsafe user styles without breaking the catalog. */
      }
    }
  }

  return [...builtins, ...users];
}

export function resolveStyleSkill(styleId, { configDir = DEFAULT_CONFIG_DIR } = {}) {
  const builtinRoot = join(BUILTIN_SKILLS_ROOT, 'styles');
  const id = typeof styleId === 'string' && styleId ? styleId : 'obsidian-glass';
  if (!id.startsWith('user:')) {
    const dir = join(builtinRoot, id);
    if (existsSync(join(dir, 'style.json')) && insideRoot(builtinRoot, dir)) {
      const manifest = normalizeStyleManifest(JSON.parse(readFileSync(join(dir, 'style.json'), 'utf8')), { source: 'builtin', fallbackId: id });
      return {
        manifest,
        dir,
        source: 'builtin',
        tokensFile: existsSync(join(dir, 'tokens.css')) ? join(dir, 'tokens.css') : null,
        backdropFile: existsSync(join(dir, 'backdrop.js')) ? join(dir, 'backdrop.js') : null,
        guideFile: existsSync(join(dir, 'STYLE.md')) ? join(dir, 'STYLE.md') : null,
      };
    }
  }
  const { stylesDir } = assetsPaths(configDir);
  const all = listAllStyleSkills({ configDir });
  const found = all.find((item) => item.id === id);
  if (!found) throw new Error(`Unknown style skill: ${id}`);
  const dir = found.source === 'builtin' ? join(builtinRoot, found.id) : join(stylesDir, found.folder || found.id.replace(/^user:/, ''));
  if (!insideRoot(found.source === 'builtin' ? builtinRoot : stylesDir, dir)) throw new Error('Style path is outside permitted directory.');
  return {
    manifest: found,
    dir,
    source: found.source,
    tokensFile: existsSync(join(dir, 'tokens.css')) ? join(dir, 'tokens.css') : null,
    backdropFile: existsSync(join(dir, 'backdrop.js')) ? join(dir, 'backdrop.js') : null,
    guideFile: existsSync(join(dir, 'STYLE.md')) ? join(dir, 'STYLE.md') : null,
  };
}

export function importUserStyleSkill({ configDir = DEFAULT_CONFIG_DIR, id, style, tokensCss = '', backdropJs = '', styleMd = '' }) {
  const safeId = projectKey(String(id || style?.id || '').replace(/^user:/, ''));
  if (!safeId) throw new Error('Invalid user style ID.');
  const normalized = normalizeStyleManifest({ ...style, id: safeId }, { source: 'user', fallbackId: safeId });
  if (tokensCss) validateStyleTokensCss(tokensCss);
  if (backdropJs) validateStyleBackdropJs(backdropJs);
  const { stylesDir } = assetsPaths(configDir);
  const targetDir = join(stylesDir, safeId);
  mkdirSync(targetDir, { recursive: true });
  const { source, folder, ...serializable } = normalized;
  atomicWrite(join(targetDir, 'style.json'), JSON.stringify(serializable, null, 2));
  if (tokensCss) atomicWrite(join(targetDir, 'tokens.css'), tokensCss);
  if (backdropJs) atomicWrite(join(targetDir, 'backdrop.js'), backdropJs);
  if (styleMd) atomicWrite(join(targetDir, 'STYLE.md'), String(styleMd).slice(0, 64000));
  return listAllStyleSkills({ configDir }).find((s) => s.folder === safeId) || normalized;
}

/**
 * Watches ~/.clickvideo/skills, ~/.clickvideo/styles and ~/.clickvideo/bgm with debounce for hot discovery.
 */
export function watchAssetsLibrary(configDir = DEFAULT_CONFIG_DIR, onChange = () => {}) {
  const { skillsDir, stylesDir, bgmDir } = assetsPaths(configDir);
  mkdirSync(skillsDir, { recursive: true });
  mkdirSync(stylesDir, { recursive: true });
  mkdirSync(bgmDir, { recursive: true });
  const watchers = [];
  let timer = null;
  let pendingKind = null;
  const trigger = (kind) => {
    pendingKind = pendingKind && pendingKind !== kind ? 'all' : kind;
    clearTimeout(timer);
    timer = setTimeout(() => {
      const k = pendingKind || 'all';
      pendingKind = null;
      onChange({ kind: k });
    }, 120);
  };
  for (const [dir, kind] of [[skillsDir, 'skills'], [stylesDir, 'styles'], [bgmDir, 'bgm']]) {
    try {
      const w = watch(dir, { persistent: false }, (_event, fileName) => {
        if (fileName && String(fileName).startsWith('.')) return;
        trigger(kind);
      });
      w.on('error', () => {});
      watchers.push(w);
    } catch { /* Ignore unsupported watch environments. */ }
  }
  return {
    close() {
      clearTimeout(timer);
      for (const w of watchers) try { w.close(); } catch {}
    },
  };
}

/**
 * Optional user-triggered asset pack downloader with HTTPS + SHA-256 verification.
 */
export async function downloadAssetPack({ url, sha256, kind = 'bgm', name, configDir = DEFAULT_CONFIG_DIR, fetchImpl = fetch, ffprobe }) {
  const parsed = new URL(String(url));
  if (parsed.protocol !== 'https:') throw new Error('Asset pack downloads require HTTPS.');
  if (!/^[a-f0-9]{64}$/i.test(String(sha256 || ''))) throw new Error('Asset pack requires a 64-character SHA-256 digest.');
  const response = await fetchImpl(parsed.toString());
  if (!response.ok) throw new Error(`Asset pack download failed (${response.status}).`);
  const bytes = Buffer.from(await response.arrayBuffer());
  const actual = createHash('sha256').update(bytes).digest('hex');
  if (actual.toLowerCase() !== sha256.toLowerCase()) throw new Error('Asset pack SHA-256 mismatch.');
  if (kind === 'bgm') return importUserBgm({ configDir, name: name || basename(parsed.pathname) || 'pack.mp3', bytes, ffprobe });
  throw new Error('Unsupported asset pack kind.');
}
