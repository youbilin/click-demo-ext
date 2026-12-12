import { existsSync, readdirSync, lstatSync } from 'node:fs';
import { readProject, resolveProjectAsset, writeProject } from './workspace.mjs';
import { digest } from './production.mjs';
import { captureKind, frameInputs } from './visual-plan.mjs';

const extensions = { image: /\.(png|jpe?g|webp|svg|avif|gif)$/i, video: /\.(mp4|mov|webm|mkv)$/i,
  model: /\.glb$/i, audio: /\.(wav|mp3|aac|m4a|ogg|flac)$/i, events: /\.events\.json$/i };
const kindOf = src => Object.keys(extensions).find(k => extensions[k].test(src));
const mediaDirs = ['assets', 'clips', 'audio', 'camera', 'frames', 'scenes', 'covers'];
const isMedia = src => typeof src === 'string' && mediaDirs.includes(src.split('/')[0]) && kindOf(src);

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
