import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { createReadStream, existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import { listenLoopback } from '../net.mjs';
import { resolveProjectAsset } from '../workspace.mjs';
import { SKILLS_ROOT, validateSceneSource } from '../scenes.mjs';
import { stepFrameAssets } from '../../core/frame-assets.js';
import { redactMetadata } from '../../core/privacy-metadata.js';
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..'), RUNTIME = join(ROOT, 'packages/scene-runtime'), CORE = join(ROOT, 'packages/core');
const MIME = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.woff': 'font/woff', '.woff2': 'font/woff2', '.mp4': 'video/mp4', '.webm': 'video/webm', '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg' };
function localFile(root, name) {
  const path = resolve(root, name), rel = relative(realpathSync(root), existsSync(path) ? realpathSync(path) : path);
  if (rel.startsWith('..') || isAbsolute(rel) || !existsSync(path) || !statSync(path).isFile()) throw new Error('Asset is outside its permitted directory.');
  return path;
}
export function sceneDocument(source, baseUrl) {
  validateSceneSource(source);
  const runtime = `${baseUrl}runtime/`, skills = `${baseUrl}skills/`;
  const imports = JSON.stringify({ imports: { three: `${runtime}dist/three.js`, 'd3-shape': `${runtime}dist/d3-shape.js`, shiki: `${runtime}dist/shiki.js` } });
  const head = `<script src="${runtime}clock.js"></script><link rel="stylesheet" href="${runtime}dist/fonts.css"><link rel="stylesheet" href="${runtime}tokens.css"><link rel="stylesheet" href="${skills}scenes.css"><script type="importmap">${imports}</script>`;
  const html = source.replaceAll('__CLICKVIDEO_RUNTIME__', runtime.replace(/\/$/, '')).replaceAll('__CLICKVIDEO_SKILLS__', skills.replace(/\/$/, ''));
  const body = /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (match) => match + head) : `<html><head>${head}</head><body>${html}</body></html>`;
  return body.replace(/<\/body>/i, `<script src="${runtime}bootstrap.js"></script></body>`);
}

/** A per-render capability exposes only safe media and scene/runtime files. */
export async function createAssetHost(info, safeFrames = {}) {
  const capability = randomBytes(24).toString('hex'), prefix = `/${capability}/`, safePaths = new Map();
  for (const scene of info.project.tracks.visual.filter((item) => item.type === 'capture-step')) for (const frame of stepFrameAssets(scene)) if (frame.src && safeFrames[frame.key]) safePaths.set(frame.src, safeFrames[frame.key]);
  let origin;
  const server = createServer((req, res) => {
    try {
      if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); res.end(); return; }
      const path = decodeURIComponent(new URL(req.url, origin).pathname);
      if (!path.startsWith(prefix)) { res.writeHead(404); res.end(); return; }
      const route = path.slice(prefix.length), name = route.slice(route.indexOf('/') + 1);
      res.setHeader('Access-Control-Allow-Origin', '*'); res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Cache-Control', 'no-store');
      const csp = `default-src 'none'; script-src 'self' 'unsafe-inline' ${origin}; style-src 'self' 'unsafe-inline' ${origin}; img-src 'self' data: blob: ${origin}; media-src 'self' blob: ${origin}; font-src 'self' data: ${origin}; connect-src ${route === 'stage' && info.embed ? "'self'" : "'none'"}; frame-src ${route === 'stage' ? `'self' ${origin}` : "'none'"}; object-src 'none'; base-uri 'none'; form-action 'none'; worker-src 'none'`;
      res.setHeader('Content-Security-Policy', csp);
      if (route === 'stage') {
        const parent = String(info.embed?.parentOrigin || '').replaceAll('&', '&amp;').replaceAll('"', '&quot;');
        res.setHeader('Content-Type', 'text/html'); res.end(`<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="${prefix}runtime/dist/fonts.css"><link rel="stylesheet" href="${prefix}runtime/stage.css"></head><body data-base="${prefix}" data-parent-origin="${parent}"><div id="visual"><canvas id="capture"></canvas><video id="clip" muted playsinline></video></div><canvas id="webcam"></canvas><div id="captions"></div><script type="module" src="${prefix}runtime/${info.embed ? 'stage-embed' : 'stage'}.js"></script></body></html>`); return;
      }
      if (route === 'stage-input' && info.embed) { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(redactMetadata({ project: info.project, frames: safeFrames, baseUrl: `${origin}${prefix}`, width: info.embed.width, height: info.embed.height }))); return; }
      if (route.startsWith('scene/')) {
        const scene = info.project.tracks.visual.find((item) => item.id === name);
        if (!scene || scene.type !== 'code-scene') throw new Error('Scene not found.');
        const file = scene.virtualSkill ? localFile(SKILLS_ROOT, `scenes/${scene.virtualSkill}/index.html`) : resolveProjectAsset(info.projectDir, scene.entry);
        res.setHeader('Content-Type', 'text/html'); res.end(sceneDocument(readFileSync(file, 'utf8'), `${origin}${prefix}`)); return;
      }
      let file;
      if (route.startsWith('runtime/')) file = localFile(RUNTIME, name);
      else if (route.startsWith('core/')) file = localFile(CORE, name);
      else if (route.startsWith('skills/')) file = localFile(SKILLS_ROOT, name);
      else if (route.startsWith('asset/')) {
        if (name.startsWith('frames/')) {
          const safe = safePaths.get(name); if (!safe) throw new Error('Unreviewed frame is unavailable.');
          res.setHeader('Content-Type', `image/${/^data:image\/([^;]+)/.exec(safe)[1]}`); res.end(Buffer.from(safe.split(',')[1], 'base64')); return;
        }
        if (!/^(?:scenes|assets|clips|camera|audio|covers)\//.test(name) || !MIME[extname(name).toLowerCase()]) throw new Error('Asset type is not permitted.');
        file = resolveProjectAsset(info.projectDir, name);
      } else throw new Error('Unknown asset route.');
      const type = MIME[extname(file).toLowerCase()]; if (!type) throw new Error('Asset type is not permitted.');
      const stat = statSync(file); res.setHeader('Content-Type', type); res.setHeader('Accept-Ranges', 'bytes');
      const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
      if (range) {
        const start = Number(range[1]), end = Math.min(stat.size - 1, range[2] ? Number(range[2]) : stat.size - 1);
        if (start > end || start >= stat.size) { res.writeHead(416); res.end(); return; }
        res.writeHead(206, { 'Content-Range': `bytes ${start}-${end}/${stat.size}`, 'Content-Length': end - start + 1 });
        createReadStream(file, { start, end }).on('error', () => res.destroy()).pipe(res);
      } else { res.setHeader('Content-Length', stat.size); if (req.method === 'HEAD') res.end(); else createReadStream(file).on('error', () => res.destroy()).pipe(res); }
    } catch { if (!res.headersSent) res.writeHead(404); res.end(); }
  });
  const boundPort = await listenLoopback(server, 0); origin = `http://127.0.0.1:${boundPort}`;
  return { origin, baseUrl: `${origin}${prefix}`, stageUrl: `${origin}${prefix}stage`, server,
    async close() { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); } };
}
