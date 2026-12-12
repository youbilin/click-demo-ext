/**
 * ClickVideo v5 Three-Tier `.glb` 3D High-Poly Asset Library.
 *
 * Manages built-in CC0/MIT models (`packages/visual-skills/models-3d/`), local user hot-discovery
 * (`~/.clickvideo/models-3d/`), and project-local models (`<projectDir>/assets/models/`).
 * Enforces strict GLB binary header validation, 32MB size limit, and path-traversal isolation.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { projectKey } from '../core/model.js';
import { DEFAULT_CONFIG_DIR } from './config/index.mjs';
import { atomicWrite, resolveProjectAsset, writeAsset } from './workspace.mjs';

export const BUILTIN_MODELS_3D_ROOT = resolve(fileURLToPath(new URL('../visual-skills/models-3d', import.meta.url)));
const MAX_GLB_BYTES = 32 * 1024 * 1024;
const GLB_MAGIC = 0x46546c67; // 'glTF'

function insideRoot(root, candidate) {
  const r = existsSync(root) ? realpathSync(root) : resolve(root);
  const c = existsSync(candidate) ? realpathSync(candidate) : resolve(candidate);
  const rel = relative(r, c);
  return !rel.startsWith('..') && !isAbsolute(rel);
}

/** Validates that a Buffer is a genuine binary glTF 2.0 (.glb) payload under 32MB. */
export function validateGlbBuffer(bytes) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes || []);
  if (buf.length < 20 || buf.length > MAX_GLB_BYTES) {
    throw new Error('GLB model must be between 20 bytes and 32MB.');
  }
  const magic = buf.readUInt32LE(0);
  const version = buf.readUInt32LE(4);
  const declaredLen = buf.readUInt32LE(8);
  if (magic !== GLB_MAGIC || version !== 2) {
    throw new Error('File is not a valid binary glTF 2.0 (.glb) asset.');
  }
  if (declaredLen > buf.length) {
    throw new Error('GLB file appears truncated.');
  }
  return { valid: true, version, byteLength: buf.length };
}

export function userModels3dDir(configDir = DEFAULT_CONFIG_DIR) {
  return join(resolve(configDir || DEFAULT_CONFIG_DIR), 'models-3d');
}

/**
 * Lists built-in + ~/.clickvideo/models-3d/ + optional projectDir/assets/models/ `.glb` assets.
 */
export function list3dAssets({ projectDir = null, configDir = DEFAULT_CONFIG_DIR } = {}) {
  const out = [];
  const builtinIds = new Set();

  // 1. Built-in models-3d catalog
  const manifestPath = join(BUILTIN_MODELS_3D_ROOT, 'manifest.json');
  if (existsSync(manifestPath)) {
    try {
      const items = JSON.parse(readFileSync(manifestPath, 'utf8'));
      for (const item of Array.isArray(items) ? items : items.models || []) {
        const file = join(BUILTIN_MODELS_3D_ROOT, item.file || `${item.id}.glb`);
        if (!existsSync(file) || !insideRoot(BUILTIN_MODELS_3D_ROOT, file)) continue;
        const st = statSync(file);
        builtinIds.add(item.id);
        out.push({
          id: item.id,
          name: item.name || item.id,
          category: item.category || 'prop',
          license: item.license || 'MIT',
          screenMaterialName: item.screenMaterialName || null,
          src: `models-3d/${encodeURIComponent(item.id)}`,
          filePath: file,
          sizeBytes: st.size,
          source: 'builtin',
        });
      }
    } catch {}
  }

  // 2. Local user ~/.clickvideo/models-3d/ (supports direct .glb files or <id>/model.glb folders)
  const uDir = userModels3dDir(configDir);
  if (existsSync(uDir)) {
    for (const entry of readdirSync(uDir).sort()) {
      if (entry.startsWith('.')) continue;
      const full = join(uDir, entry);
      if (!insideRoot(uDir, full)) continue;
      try {
        const st = statSync(full);
        if (st.isFile() && extname(entry).toLowerCase() === '.glb') {
          const baseId = projectKey(basename(entry, '.glb')) || basename(entry, '.glb').replace(/[^a-zA-Z0-9_-]/g, '_');
          const id = builtinIds.has(baseId) ? `user:${baseId}` : baseId;
          out.push({
            id,
            name: baseId,
            category: 'custom',
            license: 'user',
            screenMaterialName: null,
            src: `models-3d/${encodeURIComponent(id)}`,
            filePath: full,
            sizeBytes: st.size,
            source: 'user',
          });
        } else if (st.isDirectory()) {
          const glbFile = join(full, 'model.glb');
          if (!existsSync(glbFile) || !insideRoot(full, glbFile)) continue;
          let meta = {};
          const metaPath = join(full, 'meta.json');
          if (existsSync(metaPath)) { try { meta = JSON.parse(readFileSync(metaPath, 'utf8')); } catch {} }
          const baseId = projectKey(meta.id || entry) || entry;
          const id = builtinIds.has(baseId) ? `user:${baseId}` : baseId;
          out.push({
            id,
            name: meta.name || baseId,
            category: meta.category || 'custom',
            license: meta.license || 'user',
            screenMaterialName: meta.screenMaterialName || null,
            src: `models-3d/${encodeURIComponent(id)}`,
            filePath: glbFile,
            sizeBytes: statSync(glbFile).size,
            source: 'user',
          });
        }
      } catch {}
    }
  }

  // 3. Project-local assets/models/*.glb
  if (projectDir) {
    const pDir = join(resolve(projectDir), 'assets/models');
    if (existsSync(pDir)) {
      for (const name of readdirSync(pDir).sort()) {
        if (extname(name).toLowerCase() !== '.glb') continue;
        const full = join(pDir, name);
        if (!insideRoot(pDir, full)) continue;
        out.push({
          id: `project:${basename(name, '.glb')}`,
          name: basename(name, '.glb'),
          category: 'project',
          license: 'project',
          screenMaterialName: null,
          src: `assets/models/${name}`,
          filePath: full,
          sizeBytes: statSync(full).size,
          source: 'project',
        });
      }
    }
  }

  return out;
}

export function resolve3dAssetFile(id, { projectDir = null, configDir = DEFAULT_CONFIG_DIR } = {}) {
  const all = list3dAssets({ projectDir, configDir });
  const found = all.find((item) => item.id === id);
  if (!found || !existsSync(found.filePath)) throw new Error(`Unknown 3D model asset: ${id}`);
  return found;
}

/**
 * Validates and imports a `.glb` file into either `~/.clickvideo/models-3d/` (global library)
 * or `<projectDir>/assets/models/` (project-scoped asset).
 */
export function import3dAsset({
  sourcePath = null,
  bytes = null,
  id,
  name,
  category = 'custom',
  screenMaterialName = null,
  scope = 'library',
  projectDir = null,
  configDir = DEFAULT_CONFIG_DIR,
} = {}) {
  const rawBytes = bytes ? (Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes)) : (sourcePath ? readFileSync(resolve(sourcePath)) : null);
  if (!rawBytes) throw new Error('Provide sourcePath or bytes for GLB import.');
  validateGlbBuffer(rawBytes);

  const safeId = projectKey(String(id || (sourcePath ? basename(sourcePath, '.glb') : 'model')).replace(/^user:/, ''));
  if (!safeId) throw new Error('Invalid 3D model ID.');

  if (scope === 'project' && projectDir) {
    const src = writeAsset(projectDir, 'assets/models', rawBytes, 'glb', safeId);
    return {
      ok: true,
      id: `project:${safeId}`,
      name: name || safeId,
      src,
      path: resolveProjectAsset(projectDir, src),
      source: 'project',
      sizeBytes: rawBytes.length,
    };
  }

  const targetDir = join(userModels3dDir(configDir), safeId);
  mkdirSync(targetDir, { recursive: true });
  atomicWrite(join(targetDir, 'model.glb'), rawBytes);
  atomicWrite(join(targetDir, 'meta.json'), JSON.stringify({
    id: safeId,
    name: String(name || safeId).slice(0, 120),
    category: String(category || 'custom').slice(0, 40),
    ...(screenMaterialName ? { screenMaterialName: String(screenMaterialName).slice(0, 80) } : {}),
  }, null, 2));

  const listed = list3dAssets({ configDir }).find((item) => item.filePath === join(targetDir, 'model.glb'));
  return { ok: true, ...(listed || { id: safeId, name: name || safeId, source: 'user', sizeBytes: rawBytes.length }) };
}
