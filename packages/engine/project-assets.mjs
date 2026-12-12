import { existsSync, readdirSync, lstatSync, copyFileSync, constants, mkdirSync, unlinkSync, realpathSync } from 'node:fs';
import { extname } from 'node:path';
import { readProject, resolveProjectAsset, writeProject } from './workspace.mjs';
import { digest } from './production.mjs';
import { captureKind, frameInputs } from './visual-plan.mjs';

const extensions = { image: /\.(png|jpe?g|webp|svg|avif|gif)$/i, video: /\.(mp4|mov|webm|mkv)$/i,
  model: /\.glb$/i, audio: /\.(wav|mp3|aac|m4a|ogg|flac)$/i, events: /\.events\.json$/i };
const kindOf = src => Object.keys(extensions).find(k => extensions[k].test(src));
const mediaDirs = ['assets', 'clips', 'audio', 'camera', 'frames', 'scenes', 'covers'];
const isMedia = src => typeof src === 'string' && mediaDirs.includes(src.split('/')[0]) && kindOf(src);

// Discovery is opt-in: search credited files in explicitly named projects only.
function reusable(row) {
  return isMedia(row.src) && kindOf(row.src) !== 'events' && row.license.trim() && row.source.trim();
}

export function searchAssets({ projectPaths, query = '', kind, offset = 0, limit = 50 }) {
  const groups = new Map();
  for (const path of new Set(projectPaths)) {
    const { project, projectDir } = readProject(path);
    for (const row of project.assetCredits || []) {
      if (!reusable(row) || (kind && kindOf(row.src) !== kind)) continue;
      if (![row.src, row.source, row.license].some(s => s.toLowerCase().includes(query.toLowerCase()))) continue;
      const src = resolveProjectAsset(projectDir, row.src);
      if (digest(src) !== row.digest) continue;
      if (!groups.has(row.digest)) groups.set(row.digest, { digest: row.digest, copies: [] });
      groups.get(row.digest).copies.push({ projectPath: projectDir, revision: project.revision, kind: kindOf(row.src), ...row });
    }
  }
  const items = [...groups.values()].slice(offset, offset + limit);
  return { items, total: groups.size, nextOffset: offset + items.length < groups.size ? offset + items.length : null };
}

export function reuseAsset(path, { sourceProjectPath, sourceRevision, expectedRevision, src, digest: hash, rightsConfirmed }) {
  if (rightsConfirmed !== true) throw new Error('Confirm permission and privacy for this use.');
  const source = readProject(sourceProjectPath);
  const target = readProject(path);
  if (source.project.revision !== sourceRevision || target.project.revision !== expectedRevision) throw new Error('Project changed. Refresh the selection.');
  if (realpathSync(source.projectDir) === realpathSync(target.projectDir)) throw new Error('Choose a different source project.');
  const row = source.project.assetCredits?.find(c => c.src === src && c.digest === hash && reusable(c));
  if (!row || digest(resolveProjectAsset(source.projectDir, src)) !== hash) throw new Error('Source missing, changed or undocumented.');
  const dest = `assets/reused/${hash.slice(7)}${extname(src).toLowerCase()}`;
  const file = resolveProjectAsset(target.projectDir, dest);
  const existing = target.project.assetCredits?.find(c => c.src === dest);
  if (existing && (existing.digest !== hash || existing.license !== row.license || existing.source !== row.source)) throw new Error('Conflicting provenance. Review existing credit.');
  const copied = !existsSync(file);
  if (copied) {
    mkdirSync(resolveProjectAsset(target.projectDir, 'assets/reused'), { recursive: true });
    copyFileSync(resolveProjectAsset(source.projectDir, src), file, constants.COPYFILE_EXCL);
  }
  try {
    if (digest(file) !== hash || readProject(source.projectDir).project.revision !== sourceRevision) throw new Error('Media or source project changed during reuse.');
    if (existing && !copied) return { revision: expectedRevision, src: dest, digest: hash, copied };
    if (!existing) (target.project.assetCredits ??= []).push({ ...row, src: dest });
    const saved = writeProject(target.projectDir, target.project, { expectedRevision, updatedBy: 'mcp' });
    return { revision: saved.revision, src: dest, digest: hash, copied };
  } catch (error) {
    if (copied && !readProject(target.projectDir).project.assetCredits?.some(c => c.src === dest)) unlinkSync(file);
    throw error;
  }
}

export function inventory(path, { expectedRevision, offset = 0, limit = 100, kind } = {}) {
  const { project, projectDir } = readProject(path);
  if (expectedRevision != null && project.revision !== expectedRevision) throw new Error('Project changed. Reload inventory.');
  const refs = new Map();
  function add(src, ref) {
    if (!src || typeof src !== 'string' || src.startsWith('data:')) return;
    if (!refs.has(src)) refs.set(src, []);
    if (ref) refs.get(src).push(ref);
  }
  function scan(base, ref) {
    const folder = resolveProjectAsset(projectDir, base);
    if (!existsSync(folder) || !lstatSync(folder).isDirectory()) return;
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      if (entry.isSymbolicLink() || entry.name.startsWith('.')) continue;
      const src = `${base}/${entry.name}`;
      if (entry.isDirectory()) scan(src, ref);
      else if (entry.isFile() && kindOf(src)) add(src, ref);
    }
  }
  for (const scene of project.tracks.visual) {
    const ref = { sceneId: scene.id, origin: captureKind(scene) || scene.type };
    if (scene.type === 'capture-step') {
      for (const f of frameInputs(scene)) add(f.src, { ...ref, role: f.role });
    } else if (scene.type === 'video-clip') {
      add(scene.src, ref);
      add(scene.eventsSrc, { ...ref, role: 'events' });
    } else if (scene.assetsBase) scan(scene.assetsBase.replace(/\/$/, ''), ref);
  }
  for (const [track, clips] of Object.entries({ ...project.tracks.audio, webcam: project.tracks.webcam })) {
    if (Array.isArray(clips)) for (const clip of clips) add(clip.src, { track, sceneId: clip.sceneId });
  }
  add(project.coverRef, { role: 'cover' });
  for (const base of mediaDirs) scan(base);
  const credits = new Map((project.assetCredits || []).map(c => [c.src, c]));
  for (const src of credits.keys()) if (isMedia(src)) add(src);
  const keys = [...refs.keys()].filter(src => !kind || kindOf(src) === kind).sort();
  const items = keys.slice(offset,offset + limit).map(src => {
    const hash = digest(resolveProjectAsset(projectDir, src)), credit = credits.get(src);
    return { src, kind: kindOf(src) || 'other', references: refs.get(src), digest: hash,
      status: !hash ? 'missing' : !credit ? 'unreviewed' : credit.digest === hash ? 'documented' : 'changed',
      ...(hash && credit?.digest === hash ? { source: credit.source, license: credit.license } : {}) };
  });
  return { revision: project.revision, total: keys.length, items, nextOffset: offset + items.length < keys.length ? offset + items.length : null };
}

export function documentAsset(path, { src, digest: expected, source, license, expectedRevision }) {
  const { project, projectDir } = readProject(path);
  if (!Number.isInteger(expectedRevision) || expectedRevision !== project.revision) throw new Error('Project changed. Reload inventory.');
  if (!source.trim() || !license.trim()) throw new Error('Source and license are required.');
  if (!isMedia(src) || !expected || digest(resolveProjectAsset(projectDir, src)) !== expected) {
    throw new Error('Asset missing or changed. Reload inventory.');
  }
  project.assetCredits = [...(project.assetCredits || []).filter(row => row.src !== src), { src, digest: expected, source, license }];
  const saved = writeProject(projectDir, project, { updatedBy: 'mcp', expectedRevision });
  return { revision: saved.revision, src, digest: expected };
}
