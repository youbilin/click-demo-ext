import { createServer } from 'node:http';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, mkdirSync, watch, unlinkSync } from 'node:fs';
import { dirname, join, resolve, extname, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { WebSocketServer } from 'ws';
import { initProduction } from '../production.mjs';
import { createProject, projectKey } from '../../core/model.js';
import { normalizeDirector, resolveAspectViewport } from '../../core/director.js';
import { redactMetadata } from '../../core/privacy-metadata.js';
import { readUserConfig, writeUserConfig, getUserPresets, DEFAULT_CONFIG_DIR, createSecretStore } from '../config/index.mjs';
import { atomicWrite, readProject, writeProject, listWorkspaceProjects, importSessionBundle, resolveProjectAsset, readProjectFrames } from '../workspace.mjs';
import { renderRedactedFrame } from '../raster.mjs';
import { synthesizeVoiceover } from '../ai-router/tts.mjs';
import { planCoverAssets } from '../ai-router/image.mjs';
import { composeCover } from '../cover-engine/index.mjs';
import { renderVideo, renderSceneKeyframes, openStage } from '../render/stage-composer.mjs';
import { probeHardwareEncoders } from '../render/hw-encoder.mjs';
import { detectMediaBinaries } from '../render/media.mjs';
import { detectBrowserInfo } from '../browser.mjs';
import { exportInteractiveHtml } from '../../core/html-exporter.js';
import { prepareExportFrames } from '../../core/export-safety.js';
import { createPixelScanner } from '../auto-recorder/privacy.mjs';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { createStudioService } from './studio.mjs';
import { transcribeAudioTrack } from '../ai-router/asr.mjs';
import { exportHtml, exportArticle, exportGif, exportDelivery } from '../render/deliverables.mjs';
import { listenLoopback } from '../net.mjs';
import { watchAssetsLibrary } from '../assets-library.mjs';

const root = dirname(fileURLToPath(import.meta.url)), sha = (value) => createHash('sha256').update(value).digest('hex');
function equal(a, b) { const x = Buffer.from(a || ''), y = Buffer.from(b || ''); return x.length === y.length && timingSafeEqual(x, y); }
function privateRuntime(file, value) {
  if (process.platform === 'win32') {
    const identity = spawnSync('whoami.exe', [], { encoding: 'utf8', windowsHide: true });
    if (identity.status !== 0) throw new Error('Cannot determine current user for runtime permissions.');
    const result = spawnSync('icacls.exe', [dirname(file), '/inheritance:r', '/grant:r', `${identity.stdout.trim()}:(OI)(CI)F`], { windowsHide: true, stdio: 'pipe' });
    if (result.status !== 0) throw new Error('Cannot restrict runtime.json to the current Windows user.');
  }
  atomicWrite(file, JSON.stringify(value, null, 2));
}
async function jsonBody(req) {
  if (!String(req.headers['content-type']).startsWith('application/json')) throw Object.assign(new Error('Use application/json.'), { status: 415 });
  const chunks = []; let size = 0; for await (const chunk of req) { size += chunk.length; if (size > 96 * 1024 * 1024) throw Object.assign(new Error('Request exceeds 96MB.'), { status: 413 }); chunks.push(chunk); }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
function send(res, status, value) { res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }); res.end(JSON.stringify(value, (key, item) => key.endsWith('Bytes') || key === 'bytes' ? undefined : item)); }
export async function startBridge(options = {}) {
  const configDir = resolve(options.configDir || DEFAULT_CONFIG_DIR), config = options.config || readUserConfig(configDir), workspaceDir = resolve(options.workspaceDir || config.workspaceDir);
  mkdirSync(workspaceDir, { recursive: true }); mkdirSync(configDir, { recursive: true });
  const runtimeFile = join(configDir, 'runtime.json');
  if (existsSync(runtimeFile)) {
    let previous; try { previous = JSON.parse(readFileSync(runtimeFile, 'utf8')); } catch {}
    if (previous?.pid && previous.pid !== process.pid) { let alive = true; try { process.kill(previous.pid, 0); } catch (e) { alive = e.code !== 'ESRCH'; } if (alive) throw new Error('An Engine is already running for this user configuration.'); }
  }
  const token = `cv_loc_${randomBytes(32).toString('base64url')}`, instanceId = randomUUID(), clients = new Map(), watchers = new Map(), tickets = new Map(), jobs = new Map(), activity = [];
  let port, closed = false, activeJob = null, pendingJobs = [], pairing = { code: randomBytes(24).toString('base64url'), expires: Date.now() + 300000 }, stagePreview, importScanner;
  const nativeOrigins = new Set(config.bridge.allowedOrigins || []), extensionPairs = new Map((config.bridge.extensions || []).map((item) => [item.origin, item.digest]));
  const projectPath = (id) => { if (!projectKey(id)) throw new Error('Invalid project ID.'); const row = listWorkspaceProjects(workspaceDir).find((row) => row.projectId === id); if (!row) throw Object.assign(new Error('Project not found.'), { status: 404 }); return row.projectPath; };
  const broadcast = (projectId, event) => { for (const [ws, subscription] of clients) if (!projectId || subscription.projectId === '*' || subscription.projectId === projectId) { if (ws.bufferedAmount > 4 * 1024 * 1024) ws.terminate(); else if (ws.readyState === 1) ws.send(JSON.stringify(redactMetadata(event))); } };
  const emit = (projectId, type, detail = {}) => broadcast(projectId, { type, projectId, ...detail, at: Date.now() });
  function refreshWatchers() {
    for (const row of listWorkspaceProjects(workspaceDir)) if (!watchers.has(row.projectPath)) {
      let debounce, signature = ''; const notify = () => { clearTimeout(debounce); debounce = setTimeout(() => { try { const { project } = readProject(row.projectPath), bytes = readFileSync(join(row.projectPath, existsSync(join(row.projectPath, 'project.json')) ? 'project.json' : 'session.json')), digest = sha(bytes); if (digest === signature) return; signature = digest; emit(project.projectId, 'project.updated', { revision: project.revision, updatedBy: project.updatedBy }); } catch { /* Atomic rename or an external edit may still be completing. */ } }, 35); };
      const watcher = watch(row.projectPath, (_, file) => { if (!file || ['project.json', 'session.json'].includes(String(file))) notify(); }); watcher.on('error', () => {}); watchers.set(row.projectPath, { watcher, stop: () => clearTimeout(debounce) }); notify();
    }
  }
  const allowedOrigin = (origin) => !origin || nativeOrigins.has(origin) || origin === `http://127.0.0.1:${port}` || extensionPairs.has(origin);
  function authorize(req, pathname) {
    const origin = req.headers.origin; if (!allowedOrigin(origin)) throw Object.assign(new Error('Origin is not authorized.'), { status: 403 });
    const provided = String(req.headers.authorization || '').replace(/^Bearer /, '');
    if (equal(provided, token)) return 'studio';
    // Chrome omits Origin on privileged service-worker GETs. The same scoped
    // bearer proof is valid without Origin; supplied origins must still match.
    const candidates = origin ? [extensionPairs.get(origin)] : [...extensionPairs.values()];
    if (provided && candidates.some((digest) => digest && equal(sha(provided), digest)) &&
      (pathname === '/v1/health' || pathname === '/v1/bridge/import-session')) return 'extension';
    throw Object.assign(new Error('Authentication required.'), { status: 401 });
  }
  const audit = (tool, projectId) => { activity.push({ tool, projectId, at: Date.now() }); if (activity.length > 20) activity.shift(); emit(projectId, 'mcp.activity', { tool }); };
  async function processJobs() {
    if (activeJob || closed) return; const job = pendingJobs.shift(); if (!job) return; activeJob = job; job.status = 'running';
    try {
      const path = projectPath(job.projectId), settings = { ...job.options, configDir, signal: job.controller.signal, onProgress: (event) => { job.progress = event; emit(job.projectId, 'render.progress', { jobId: job.id, ...event }); } };
      if (job.kind === 'video') job.result = await renderVideo(path, settings);
      else if (job.kind === 'cover') job.result = await composeCover(path, settings);
      else if (job.kind === 'keyframes') job.result = await renderSceneKeyframes(path, settings);
      else if (job.kind === 'tts') job.result = await synthesizeVoiceover(path, settings);
      else if (job.kind === 'asr') job.result = await transcribeAudioTrack(path, settings);
      else if (job.kind === 'html') job.result = await exportHtml(path);
      else if (job.kind === 'article') job.result = await exportArticle(path);
      else if (job.kind === 'gif') job.result = await exportGif(path, settings);
      else if (job.kind === 'delivery') job.result = await exportDelivery(path, settings);
      else throw new Error('Unsupported job kind.');
      if (job.result?.outputPath && !job.result.src) { const src = relative(path, job.result.outputPath).replaceAll('\\', '/'); if (src.startsWith('exports/') && !src.includes('../')) job.result.src = src; }
      job.status = 'complete'; emit(job.projectId, job.kind === 'tts' ? 'tts.ready' : 'render.completed', { jobId: job.id });
    } catch (error) { job.status = job.controller.signal.aborted ? 'cancelled' : 'failed'; job.error = redactMetadata(error.message).slice(0, 1600); emit(job.projectId, 'render.failed', { jobId: job.id, error: job.error }); }
    finally { delete job.controller; activeJob = null; processJobs(); }
  }
  function submitJob(input) {
    projectPath(input.projectId); if (!['video', 'cover', 'keyframes', 'tts', 'asr', 'html', 'article', 'gif', 'delivery'].includes(input.kind || 'video')) throw new Error('Unknown job kind.');
    if (pendingJobs.length >= 20) throw new Error('The render queue is full.');
    const id = `job_${randomUUID().replaceAll('-', '')}`, job = { id, projectId: input.projectId, kind: input.kind || 'video', options: input.options || {}, status: 'queued', controller: new AbortController() }; jobs.set(id, job); pendingJobs.push(job); processJobs(); return { id, status: job.status };
  }
  const jobView = (job) => job && ({ id: job.id, projectId: job.projectId, kind: job.kind, status: job.status, progress: job.progress, result: job.result, error: job.error });
  const studio = createStudioService({ studioDir: options.studioDir, configDir, projectPath });
  const server = createServer(async (req, res) => {
    try {
      if (![`127.0.0.1:${port}`, `localhost:${port}`].includes(req.headers.host)) throw Object.assign(new Error('Invalid loopback host.'), { status: 403 });
      const url = new URL(req.url, `http://127.0.0.1:${port}`), path = url.pathname, origin = req.headers.origin;
      if (origin && (allowedOrigin(origin) || (path === '/v1/bridge/pair' && /^chrome-extension:\/\/[a-p]{32}$/.test(origin)))) { res.setHeader('Access-Control-Allow-Origin', origin); res.setHeader('Vary', 'Origin'); }
      if (req.method === 'OPTIONS') { if (!allowedOrigin(origin) && !(path === '/v1/bridge/pair' && /^chrome-extension:\/\/[a-p]{32}$/.test(origin))) throw Object.assign(new Error('Origin denied.'), { status: 403 }); res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,DELETE'); res.setHeader('Access-Control-Allow-Headers', 'Authorization,Content-Type'); res.writeHead(204); res.end(); return; }
      if (allowedOrigin(origin) && studio.staticFile(req, res, url)) return;
      if (path === '/health' && req.method === 'GET') { if (!allowedOrigin(origin)) throw Object.assign(new Error('Origin denied.'), { status: 403 }); return send(res, 200, { ok: true, version: '2.0.0', instanceId }); }
      if (path === '/v1/bridge/pair' && req.method === 'POST') {
        if (!(origin === `http://127.0.0.1:${port}` || /^chrome-extension:\/\/[a-p]{32}$/.test(origin || ''))) throw Object.assign(new Error('Pairing requires the local Studio or an extension origin.'), { status: 403 });
        const body = await jsonBody(req); if (Date.now() > pairing.expires || !equal(body.code, pairing.code)) throw Object.assign(new Error('Pairing code is invalid or expired.'), { status: 401 });
        pairing = { code: randomBytes(24).toString('base64url'), expires: Date.now() + 300000 };
        if (origin.startsWith('chrome-extension:')) { const extensionToken = randomBytes(32).toString('base64url'); extensionPairs.set(origin, sha(extensionToken)); writeUserConfig({ bridge: { extensions: [...extensionPairs].map(([origin, digest]) => ({ origin, digest })) } }, { configDir }); return send(res, 200, { token: extensionToken, port, scope: 'import-session' }); }
        return send(res, 200, { token, port, scope: 'studio' });
      }
      authorize(req, path);
      if (path === '/v1/desktop/recording' && req.method === 'POST') {
        if (!options.onRecording) throw new Error('Open an updated ClickVideo Desktop, not the standalone Engine.');
        const { action, scope = 'window', sessionId } = await jsonBody(req);
        if (!['selector','status','pause','resume','result','stop'].includes(action) || !['window','display','region'].includes(scope)) throw new Error('Invalid recording request.');
        if (!['selector','status'].includes(action) && (typeof sessionId !== 'string' || !sessionId.trim() || sessionId.length > 256)) throw new Error('Read status first and supply sessionId.');
        const reply = await options.onRecording({ action, scope, sessionId });
        if (!reply?.ok) throw new Error(reply?.message || 'Recorder did not confirm the operation.');
        const s = reply.snapshot;
        return send(res, 200, s ? { status: s.status, recording: s.recording, paused: s.paused, sessionId: s.sessionId,
          captureMode: s.captureMode, stepCount: s.stepCount, canRetry: s.canRetry,
          ...(action === 'stop' && !s.recording && !s.canRetry && s.sessionId === sessionId && projectKey(sessionId)
            ? { projectPath: listWorkspaceProjects(workspaceDir).find(row => row.projectId === sessionId)?.projectPath } : {}) } : { status: reply.status });
      }
      if (await studio.route(req, res, url, { body: jsonBody, send, origin: `http://127.0.0.1:${port}` })) return;
      if (path === '/v1/events/ws-ticket' && req.method === 'POST') { const ticket = randomBytes(24).toString('base64url'); tickets.set(ticket, { projectId: '*', origin, expires: Date.now() + 10000 }); return send(res, 200, { ticket }); }
      if (path === '/v1/health') { const hw = await probeHardwareEncoders().catch(() => ({ selected: 'libx264', available: ['libx264'] })); const media = detectMediaBinaries(); return send(res, 200, { ok: true, version: '3.0.0', workspaceDir, capabilities: ['projects', 'events', 'tts', 'covers', 'render', 'dubbing'], runtime: { ...media, browser: detectBrowserInfo(), hwEncoder: hw.selected, availableEncoders: hw.available } }); }
      if (path === '/v1/projects' && req.method === 'GET') return send(res, 200, { projects: listWorkspaceProjects(workspaceDir) });
      if (path === '/v1/projects' && req.method === 'POST') {
        const body = await jsonBody(req), defaults = readUserConfig(configDir).stylePresets;
        const director = normalizeDirector({ aspectRatio: defaults.defaultAspectRatio, cameraPolicy: { mode: defaults.defaultCameraMode }, captionStyle: { template: defaults.defaultCaptionTemplate }, ...body.director });
        const project = createProject({ ...body, director, canvas: { ...resolveAspectViewport(defaults.defaultAspectRatio), aspectRatio: defaults.defaultAspectRatio, theme: defaults.defaultTheme, ...body.canvas }, projectId: `project_${randomUUID().replaceAll('-', '')}` });
        const dir = join(workspaceDir, project.projectId); const saved = initProduction(dir, { project, genreId: body.genreId, mode: body.mode, expectedRevision: 0 }); refreshWatchers(); return send(res, 201, { project: saved, projectPath: dir });
      }
      const match = /^\/v1\/projects\/([\w-]+)(?:\/(.*))?$/.exec(path);
      if (match) {
        const dir = projectPath(match[1]), resource = match[2];
        if (!resource && req.method === 'GET') return send(res, 200, { project: readProject(dir).project });
        if (!resource && req.method === 'PATCH') { const body = await jsonBody(req), latest = readProject(dir).project; if (!Number.isInteger(body.expectedRevision)) throw new Error('expectedRevision is required.'); const project = writeProject(dir, { ...latest, ...body.project, projectId: latest.projectId }, { expectedRevision: body.expectedRevision, updatedBy: body.updatedBy || 'studio' }); return send(res, 200, { project }); }
        if (resource === 'frames') { const info = readProject(dir), safe = await prepareExportFrames(info.project, readProjectFrames(info), { renderFrame: renderRedactedFrame }); return send(res, 200, { frames: safe.frames }); }
        if (resource === 'ws-ticket' && req.method === 'POST') { const ticket = randomBytes(24).toString('base64url'); tickets.set(ticket, { projectId: match[1], origin, expires: Date.now() + 10000 }); return send(res, 200, { ticket }); }
        if (resource === 'preview') { if (stagePreview && (stagePreview.dir !== dir || stagePreview.revision !== readProject(dir).project.revision)) { await stagePreview.stage.close(); stagePreview = null; } if (!stagePreview) stagePreview = { dir, revision: readProject(dir).project.revision, stage: await openStage(dir, { width: 960, height: 540 }) }; await stagePreview.stage.seek(Number(url.searchParams.get('timeMs')) || 0); const bytes = await stagePreview.stage.screenshot(); res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' }); res.end(bytes); return; }
        if (resource === 'export-html' && req.method === 'POST') { const info = readProject(dir), safe = await prepareExportFrames(info.project, readProjectFrames(info), { renderFrame: renderRedactedFrame }); const src = 'exports/demo.html'; atomicWrite(resolveProjectAsset(dir, src), exportInteractiveHtml(safe.session, { frames: safe.frames })); return send(res, 200, { src }); }
        if (resource?.startsWith('assets/')) {
          const src = decodeURIComponent(resource.slice(7)); if (!/^(frames|clips|camera|audio|covers|exports)\//.test(src)) throw new Error('This asset category is private.');
          if (src.startsWith('frames/')) {
            const info = readProject(dir), safe = await prepareExportFrames(info.project, readProjectFrames(info), { renderFrame: renderRedactedFrame });
            const { stepFrameAssets } = await import('../../core/frame-assets.js');
            const asset = info.project.steps.flatMap(stepFrameAssets).find((frame) => frame.src === src), dataUrl = asset && safe.frames[asset.key];
            if (!dataUrl) throw new Error('This frame is not referenced by the current project.');
            res.writeHead(200, { 'Content-Type': /^data:([^;]+)/.exec(dataUrl)[1], 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }); res.end(Buffer.from(dataUrl.split(',')[1], 'base64')); return;
          }
          const file = resolveProjectAsset(dir, src); if (!existsSync(file)) throw Object.assign(new Error('Asset not found.'), { status: 404 });
          const mime = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.zip': 'application/zip', '.mp4': 'video/mp4', '.webm': 'video/webm', '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.ogg': 'audio/ogg', '.flac': 'audio/flac', '.html': 'text/html', '.json': 'application/json' }[extname(file)] || 'application/octet-stream';
          res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': 'private, max-age=60', 'X-Content-Type-Options': 'nosniff' }); res.end(readFileSync(file)); return;
        }
      }
      if (path === '/v1/bridge/import-session' && req.method === 'POST') {
        const body = await jsonBody(req), bundle = body.bundle || body;
        if (!importScanner) importScanner = await createPixelScanner({ configDir });
        const result = await importSessionBundle(workspaceDir, bundle, { transformAll: true, renderFrame: async (url, regions, { step }) => {
          const bytes = Buffer.from(url.split(',')[1], 'base64'), image = await loadImage(bytes), detected = await importScanner.scan(bytes, image.width, image.height);
          step.regions.push(...detected); return renderRedactedFrame(url, [...regions, ...detected]);
        }, ...(body.asCopy ? { projectId: `project_${randomUUID().replaceAll('-', '')}` } : {}) });
        refreshWatchers(); emit(result.project.projectId, 'project.open', { projectPath: result.projectDir }); options.onOpenProject?.(result.project); return send(res, 201, { projectId: result.project.projectId, projectPath: result.projectDir, revision: result.project.revision });
      }
      if (path === '/v1/settings/presets' && req.method === 'GET') return send(res, 200, getUserPresets(configDir));
      if (path === '/v1/settings/presets' && req.method === 'PATCH') { const body = await jsonBody(req); writeUserConfig(body.patch || body, { configDir, expectedRevision: body.expectedRevision }); return send(res, 200, getUserPresets(configDir)); }
      if (path === '/v1/settings/secret' && req.method === 'POST') { const body = await jsonBody(req); await createSecretStore(configDir).set(body.secretRef, body.secret); return send(res, 200, { ok: true }); }
      if (path === '/v1/settings/pairing-code') return send(res, 200, { pairingCode: Buffer.from(JSON.stringify({ port, code: pairing.code })).toString('base64url'), expires: pairing.expires });
      if (path === '/v1/activity' && req.method === 'GET') return send(res, 200, { activity });
      if (path === '/v1/activity' && req.method === 'POST') { const body = await jsonBody(req); audit(body.tool, body.projectId); return send(res, 200, { ok: true }); }
      if (path === '/v1/ai/tts' && req.method === 'POST') { const body = await jsonBody(req); return send(res, 202, submitJob({ ...body, kind: 'tts' })); }
      if (path === '/v1/ai/asr' && req.method === 'POST') { const body = await jsonBody(req); return send(res, 202, submitJob({ ...body, kind: 'asr' })); }
      if (path === '/v1/ai/image' && req.method === 'POST') { const body = await jsonBody(req); return send(res, 200, await planCoverAssets(projectPath(body.projectId), { ...body.options, configDir })); }
      if (path === '/v1/render/jobs' && req.method === 'POST') return send(res, 202, submitJob(await jsonBody(req)));
      if (path === '/v1/render/jobs' && req.method === 'GET') return send(res, 200, { jobs: [...jobs.values()].map(jobView) });
      const jobMatch = /^\/v1\/render\/jobs\/([\w-]+)$/.exec(path); if (jobMatch) { const job = jobs.get(jobMatch[1]); if (!job) throw Object.assign(new Error('Job not found.'), { status: 404 }); if (req.method === 'DELETE') { job.controller?.abort(); if (job.status === 'queued') { job.status = 'cancelled'; pendingJobs = pendingJobs.filter((row) => row !== job); } } return send(res, 200, jobView(job)); }
      if (path === '/v1/teleprompter/launch' && req.method === 'POST') { const body = await jsonBody(req); projectPath(body.projectId); emit(body.projectId, 'teleprompter.launch', body); options.onTeleprompter?.(body); return send(res, 200, { status: 'requested', projectId: body.projectId, mode: body.mode || 'scene-by-scene' }); }
      const dubbing = /^\/v1\/dubbing\/status\/([\w-]+)$/.exec(path); if (dubbing) { const project = readProject(projectPath(dubbing[1])).project; return send(res, 200, { projectId: project.projectId, blocks: project.script.blocks.map(({ id, sceneId, dubbingStatus, takeId }) => ({ id, sceneId, dubbingStatus, takeId })), pending: project.script.blocks.filter((row) => row.dubbingStatus === 'pending').length }); }
      throw Object.assign(new Error('Endpoint not found.'), { status: 404 });
    } catch (error) { if (!res.headersSent) send(res, error.status || (/changed|already exists/.test(error.message) ? 409 : 400), { error: redactMetadata(error.message).slice(0, 1600) }); else res.end(); }
  });
  server.requestTimeout = 30000; server.headersTimeout = 10000;
  const wss = new WebSocketServer({ noServer: true, maxPayload: 4096 });
  server.on('upgrade', (req, socket, head) => {
    try {
      const url = new URL(req.url, `http://127.0.0.1:${port}`), match = /^\/v1\/projects\/([\w-]+)\/events$/.exec(url.pathname), projectId = url.pathname === '/v1/events' ? '*' : match?.[1]; if (!projectId || req.headers.host !== `127.0.0.1:${port}`) throw new Error('Invalid socket endpoint.');
      const ticket = url.searchParams.get('ticket'), proof = tickets.get(ticket); if (!proof || proof.projectId !== projectId || proof.origin !== req.headers.origin || proof.expires < Date.now()) throw new Error('Invalid socket ticket.'); tickets.delete(ticket); if (projectId !== '*') projectPath(projectId);
      wss.handleUpgrade(req, socket, head, (ws) => { clients.set(ws, { projectId }); ws.on('error', () => {}); ws.on('close', () => clients.delete(ws)); ws.send(JSON.stringify({ type: 'connected', projectId })); });
    } catch { socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); socket.destroy(); }
  });
  async function listen(requested) { port = await listenLoopback(server, requested); }
  try { await listen(options.port ?? config.bridge.port); } catch (e) { if (e.code !== 'EADDRINUSE') throw e; await listen(0); }
  const runtime = { version: '2.0.0', port, token, pid: process.pid, workspaceDir, instanceId }; privateRuntime(runtimeFile, runtime); refreshWatchers();
  const workspaceWatcher = watch(workspaceDir, refreshWatchers); workspaceWatcher.on('error', () => {});
  const assetsWatcher = watchAssetsLibrary(configDir, ({ kind }) => emit(null, 'assets.updated', { kind }));
  const maintenance = setInterval(() => { for (const [ticket, proof] of tickets) if (proof.expires < Date.now()) tickets.delete(ticket); refreshWatchers(); }, 1500); maintenance.unref();
  return { runtime, server, wss, projectPath, audit, emit, submitJob,
    get pairingCode() { return Buffer.from(JSON.stringify({ port, code: pairing.code })).toString('base64url'); },
    async close() { closed = true; clearInterval(maintenance); workspaceWatcher.close(); assetsWatcher.close(); for (const { watcher, stop } of watchers.values()) { watcher.close(); stop(); } for (const ws of clients.keys()) ws.terminate(); await new Promise((resolve) => wss.close(resolve)); for (const job of jobs.values()) job.controller?.abort(); if (stagePreview) await stagePreview.stage.close(); await studio.close(); await importScanner?.close(); await new Promise((resolve) => server.close(resolve)); if (existsSync(runtimeFile) && JSON.parse(readFileSync(runtimeFile, 'utf8')).instanceId === instanceId) unlinkSync(runtimeFile); },
  };
}
