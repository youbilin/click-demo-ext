/** Shared v4 workspace persistence for Engine, MCP and desktop clients. */
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { createProject, createSession, projectKey, safeAssetSource } from '../core/model.js';
import { bytesToDataUrl } from '../core/storage.js';
import { prepareExportFrames } from '../core/export-safety.js';
import { redactMetadata } from '../core/privacy-metadata.js';
import { stepFrameAssets } from '../core/frame-assets.js';

export const DEFAULT_WORKSPACE = join(homedir(), 'Documents', 'ClickVideo');
export const WORKSPACE_DIRS = ['frames', 'clips', 'camera', 'audio/voice', 'audio/bgm', 'audio/sfx', 'scenes', 'covers/renders', 'history', 'exports'];
const IMAGE_MIMES = { '.webp': 'image/webp', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg' };

function inside(root, path) {
  const rel = relative(root, path);
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`));
}

/** Checks existing parent symlinks as well as lexical traversal. */
export function resolveProjectAsset(projectDir, source) {
  const safe = safeAssetSource(source);
  if (!safe || safe.startsWith('data:')) throw new Error('Asset must be a relative workspace path.');
  const root = realpathSync(projectDir);
  const path = resolve(root, safe);
  if (!inside(root, path)) throw new Error('Asset path escapes the project workspace.');
  let parent = path;
  while (!existsSync(parent) && parent !== dirname(parent)) parent = dirname(parent);
  if (!inside(root, realpathSync(parent))) throw new Error('Asset symlink escapes the project workspace.');
  return path;
}

export function atomicWrite(path, bytes, { mode = 0o600 } = {}) {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = join(dirname(path), `.${basename(path)}.${randomUUID()}.tmp`);
  let fd;
  try {
    fd = openSync(temporary, 'wx', mode);
    writeFileSync(fd, bytes);
    fsyncSync(fd);
    closeSync(fd); fd = undefined;
    renameSync(temporary, path);
  } finally {
    if (fd !== undefined) closeSync(fd);
    if (existsSync(temporary)) unlinkSync(temporary);
  }
}

export function ensureWorkspace(projectDir) {
  mkdirSync(projectDir, { recursive: true });
  for (const dir of WORKSPACE_DIRS) mkdirSync(resolveProjectAsset(projectDir, dir), { recursive: true });
  return resolve(projectDir);
}

function withProjectLock(projectDir, operation) {
  ensureWorkspace(projectDir);
  const lockPath = resolveProjectAsset(projectDir, 'project.lock');
  let fd;
  try { fd = openSync(lockPath, 'wx', 0o600); } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    // An abandoned lock can only be recovered after its owner has exited.
    let lock;
    try { lock = JSON.parse(readFileSync(lockPath, 'utf8')); } catch { /* A writer may be initializing it. */ }
    let alive = true;
    if (lock?.pid && Date.now() - lock.createdAt > 60000) {
      try { process.kill(lock.pid, 0); } catch (error) { alive = error.code !== 'ESRCH'; }
    }
    if (alive) throw new Error('Project is being written by another process. Retry after it completes.');
    unlinkSync(lockPath);
    fd = openSync(lockPath, 'wx', 0o600);
  }
  try {
    writeFileSync(fd, JSON.stringify({ pid: process.pid, createdAt: Date.now() }));
    fsyncSync(fd);
    return operation();
  } finally { closeSync(fd); unlinkSync(lockPath); }
}

export function projectFile(projectPath) {
  const path = resolve(projectPath);
  if (!existsSync(path)) throw new Error(`Project not found: ${path}`);
  if (!statSync(path).isDirectory()) return path;
  for (const name of ['project.json', 'session.json']) {
    const file = resolveProjectAsset(path, name);
    if (existsSync(file)) return file;
  }
  throw new Error(`Workspace has no project.json or session.json: ${path}`);
}

export function readProject(projectPath) {
  const file = projectFile(projectPath);
  const raw = JSON.parse(readFileSync(file, 'utf8'));
  const source = raw.session || raw;
  if (Number(source.schemaVersion || source.schema) > 4) throw new Error('Unsupported project schema version.');
  const project = Number(source.schemaVersion) === 4 && source.tracks ? createProject(source) : createSession(source);
  return { project, projectDir: dirname(file), file, bundleFrames: raw.frames || null };
}

/** A successful write advances one revision and preserves the previous bytes. */
export function writeProject(projectDir, input, options = {}) {
  return withProjectLock(projectDir, () => {
    const file = resolveProjectAsset(projectDir, 'project.json');
    const legacy = resolveProjectAsset(projectDir, 'session.json');
    const currentText = existsSync(file) ? readFileSync(file, 'utf8') : existsSync(legacy) ? readFileSync(legacy, 'utf8') : null;
    const rawCurrent = currentText ? JSON.parse(currentText) : null;
    const current = rawCurrent ? createSession(rawCurrent.session || rawCurrent) : null;
    const expected = options.expectedRevision ?? input.revision ?? 0;
    if ((current?.revision || 0) !== expected) throw new Error('The project changed on disk. Reload before saving.');
    if (current && current.projectId !== input.projectId) throw new Error('Project identity cannot change during an update.');
    const project = createProject(input);
    // A normal edit / checkpoint restore must not downgrade the current production policy.
    if (current && !options.commitProduction) project.production = current.production;
    project.revision = (current?.revision || 0) + 1;
    project.updatedAt = Math.max(Date.now(), (Number(current?.updatedAt) || 0) + 1);
    project.updatedBy = options.updatedBy || input.updatedBy || 'local';
    if (currentText) atomicWrite(resolveProjectAsset(projectDir, `history/revision_${current.revision}_${randomUUID()}.json`), currentText);
    // Sidecars are published only after revision/identity checks, under the same writer lock.
    options.commitProduction?.(project);
    atomicWrite(file, JSON.stringify(redactMetadata(project), null, 2));
    return project;
  });
}

/** Content addressed files keep both edit history and TTS caches immutable. */
export function writeAsset(projectDir, folder, bytes, extension, prefix = 'asset') {
  ensureWorkspace(projectDir);
  if (!/^[a-z0-9]+$/i.test(extension) || !projectKey(prefix)) throw new Error('Invalid asset name.');
  const digest = createHash('sha256').update(bytes).digest('hex');
  const source = `${folder}/${prefix}_${digest.slice(0, 24)}.${extension}`;
  const path = resolveProjectAsset(projectDir, source);
  if (!existsSync(path) || createHash('sha256').update(readFileSync(path)).digest('hex') !== digest) atomicWrite(path, bytes);
  return source;
}

export function readProjectFrames(info) {
  const { project, projectDir, bundleFrames } = typeof info === 'string' ? readProject(info) : info;
  if (bundleFrames) return { ...bundleFrames };
  const frames = {};
  for (const scene of project.tracks.visual.filter((item) => item.type === 'capture-step')) {
    for (const asset of stepFrameAssets(scene)) {
      const { key, role: variant, src: source } = asset;
      if (source?.startsWith('data:')) { frames[key] = source; continue; }
      let file = source ? resolveProjectAsset(projectDir, source) : null;
      if (!file && variant === 'before') {
        for (const id of [asset.frameId, scene.id].filter(Boolean)) {
          for (const extension of Object.keys(IMAGE_MIMES)) {
            const candidate = resolveProjectAsset(projectDir, `frames/${id}${extension}`);
            if (existsSync(candidate)) { file = candidate; break; }
          }
          if (file) break;
        }
      }
      if (file && existsSync(file)) {
        const mime = IMAGE_MIMES[extname(file).toLowerCase()];
        if (!mime) throw new Error(`Unsupported capture image: ${source}`);
        frames[key] = bytesToDataUrl(readFileSync(file), mime);
      }
    }
  }
  return frames;
}

export async function importSessionBundle(workspaceDir, bundle, options = {}) {
  const session = createSession(bundle.session || bundle);
  const safe = await prepareExportFrames(session, bundle.frames || {}, { renderFrame: options.renderFrame, transformAll: options.transformAll });
  const project = createProject({ ...safe.session, projectId: options.projectId || session.projectId });
  const projectDir = join(resolve(workspaceDir), project.projectId);
  if (existsSync(join(projectDir, 'project.json'))) throw new Error('This project already exists.');
  ensureWorkspace(projectDir);
  for (const scene of project.tracks.visual.filter((item) => item.type === 'capture-step')) {
    for (const asset of stepFrameAssets(scene)) {
      const url = safe.frames[asset.key];
      if (!url) continue;
      const match = /^data:image\/(webp|png|jpeg);base64,([\s\S]+)$/.exec(url);
      if (!match) throw new Error('Invalid imported frame.');
      const src = writeAsset(projectDir, 'frames', Buffer.from(match[2], 'base64'), match[1], `step_${scene.id}`);
      if (asset.role === 'micro') scene.input.microFrames[asset.index].src = src;
      else scene.frame[asset.role] = src;
    }
  }
  return { project: writeProject(projectDir, project, options), projectDir };
}

export function createCheckpoint(projectDir, label = '') {
  return withProjectLock(projectDir, () => {
    const { project } = readProject(projectDir);
    const id = `checkpoint_${randomUUID().replaceAll('-', '')}`;
    const file = resolveProjectAsset(projectDir, `history/${id}.json`);
    atomicWrite(file, JSON.stringify({ label: String(label).slice(0, 240), project }, null, 2));
    return { id, revision: project.revision, label, path: file };
  });
}

export function restoreCheckpoint(projectDir, checkpointId, options = {}) {
  if (!projectKey(checkpointId) || !checkpointId.startsWith('checkpoint_')) throw new Error('Invalid checkpoint ID.');
  const current = readProject(projectDir).project;
  const raw = JSON.parse(readFileSync(resolveProjectAsset(projectDir, `history/${checkpointId}.json`), 'utf8'));
  if (raw.project?.projectId !== current.projectId) throw new Error('Checkpoint belongs to another project.');
  return writeProject(projectDir, raw.project, { ...options, expectedRevision: options.expectedRevision ?? current.revision });
}

export function listWorkspaceProjects(workspaceDir = DEFAULT_WORKSPACE) {
  if (!existsSync(workspaceDir)) return [];
  return readdirSync(workspaceDir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).flatMap((entry) => {
    try {
      const { project, projectDir } = readProject(join(workspaceDir, entry.name));
      return [{ projectPath: projectDir, projectId: project.projectId, title: project.title, revision: project.revision,
        updatedAt: project.updatedAt, sceneCount: project.tracks.visual.length,
        durationMs: project.tracks.visual.reduce((sum, scene) => sum + scene.durationMs + (scene.holdMs || 0), 0) }];
    } catch { return []; }
  }).sort((a, b) => b.updatedAt - a.updatedAt);
}
