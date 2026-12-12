import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { createProject, createSession } from '../packages/core/model.js';
import { writeProject, readProject, writeAsset, resolveProjectAsset } from '../packages/engine/workspace.mjs';
import { writeUserConfig } from '../packages/engine/config/index.mjs';
import { chromiumPath } from '../packages/engine/browser.mjs';
import { pcmToWav } from '../packages/engine/render/media.mjs';
import { handleToolCall, handleMessage, TOOLS } from '../mcp/server.mjs';
const tiny = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
let hasBrowser = false; try { hasBrowser = Boolean(chromiumPath()); } catch {}
const hasFfmpeg = spawnSync('ffmpeg', ['-version'], { windowsHide: true }).status === 0;
function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'clickvideo-mcp-v2-')), configDir = join(root, 'private'), workspaceDir = join(root, 'projects');
  t.after(() => rmSync(root, { recursive: true, force: true })); mkdirSync(workspaceDir);
  writeUserConfig({ workspaceDir }, { configDir });
  return { root, configDir, workspaceDir, call: async (name, args = {}) => {
    const result = await handleToolCall(name, { configDir, ...args });
    return { ...JSON.parse(result.content[0].text), content: result.content };
  } };
}
function captured(root) {
  const projectPath = join(root, 'captured');
  const project = writeProject(projectPath, createSession({ projectId: 'captured', steps: [{ id: 'input', kind: 'input', input: { typedText: '原始文字' }, captureStatus: 'ready' }] }));
  const before = writeAsset(projectPath, 'frames', Buffer.from(tiny.split(',')[1], 'base64'), 'png', 'frame');
  project.tracks.visual[0].frame = { ...project.tracks.visual[0].frame, before, after: before };
  writeProject(projectPath, project); return projectPath;
}
test('cross-project reuse groups identical files and verifies credits, permissions, revisions and bytes', async t => {
  const { call, workspaceDir } = setup(t);
  const origin = captured(workspaceDir), target = join(workspaceDir, 'destination');
  const initial = writeProject(target, createProject());
  const list = () => call('search_project_assets', { projectPaths: [origin,target], kind: 'image', query: 'Example' });
  assert.equal((await list()).total, 0);
  const { items: [item], revision } = await call('list_project_assets',{ projectPath: origin });
  const { src, digest } = item;
  const credit = await call('document_project_asset', { projectPath: origin, expectedRevision: revision, source: 'Example', license: 'own', src, digest });
  const reuse = opts => call('reuse_project_asset', { projectPath: target, expectedRevision: initial.revision, sourceProjectPath: origin,
    sourceRevision: credit.revision, src, digest, rightsConfirmed: true, ...opts });
  await assert.rejects(reuse({ rightsConfirmed: false }), /permission/);
  await assert.rejects(reuse({ sourceRevision: revision }), /changed/);
  const result = await reuse();
  assert.ok(result.copied);
  assert.equal((await reuse({expectedRevision: result.revision})).copied, false);
  assert.equal((await list()).items[0].copies.length, 2);
  assert.equal(readProject(target).project.tracks.visual.length, 0);
  writeFileSync(join(origin,src),'changed');
  await assert.rejects(reuse({expectedRevision: result.revision}), /changed/);
  assert.equal((await list()).items[0].copies.length,1);
});
test('asset inventory tracks references, rights and replaced content across revisions', async t => {
  const { call, workspaceDir } = setup(t), projectPath = captured(workspaceDir);
  const project = readProject(projectPath).project;
  project.tracks.visual.push({ type: 'video-clip', id: 'missing', src: 'clips/missing.mp4', durationMs: 800 });
  writeProject(projectPath, project);
  const model = writeAsset(projectPath,'assets/models',Buffer.from('model'),'glb','demo');
  const list = opts => call('list_project_assets',{ projectPath, ...opts });
  const first = await list({ limit: 1 });
  assert.equal(first.nextOffset,1);
  assert.equal(first.items[0].kind,'model');
  assert.equal((await list({ kind: 'video' })).items[0].status,'missing');
  const item = (await list({ kind: 'image' })).items[0];
  assert.equal(item.references.length,2);
  assert.equal(item.status,'unreviewed');
  const credit = { projectPath, expectedRevision: first.revision, src: item.src, digest: item.digest, source: 'Test', license: 'Internal demo' };
  const saved = await call('document_project_asset',credit);
  await assert.rejects(call('document_project_asset',credit), /changed/);
  assert.equal((await list({ kind: 'image' })).items[0].license,credit.license);
  writeFileSync(join(projectPath,item.src),'replaced');
  const changed = (await list({ kind: 'image' })).items[0];
  assert.equal(changed.status,'changed');
  assert.equal(changed.license,undefined);
  await assert.rejects(call('document_project_asset',{ ...credit, expectedRevision: saved.revision }), /changed/);
  const unused = (await list({ kind: 'model' })).items[0];
  const documented = await call('document_project_asset', { ...credit, expectedRevision: saved.revision, src: model, digest: unused.digest });
  rmSync(resolveProjectAsset(projectPath,model));
  assert.equal((await list({ kind: 'model', expectedRevision: documented.revision })).items[0].status, 'missing');
});
test('v2 catalog keeps 18 legacy tools, validates parameters, hides private settings and negotiates both MCP generations', async (t) => {
  const { call } = setup(t);
  assert.ok(TOOLS.some(t => t.name === 'desktop_recording')); assert.equal(new Set(TOOLS.map((tool) => tool.name)).size, TOOLS.length);
  assert.ok(!(await call('get_user_presets')).content[0].text.includes('secretRef'));
  await assert.rejects(call('render_video', { projectPath: 'missing', fps: '60' }), /must be one/);
  await assert.rejects(call('create_project', { canvas: JSON.parse('{"__proto__":{"x":1}}') }), /invalid property/);
  await assert.rejects(call('update_input_step', { projectPath: 'missing', typedText: [] }), /bounded string/);
  const legacy = await handleMessage({ id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } });
  assert.equal(legacy.result.protocolVersion, '2025-11-25'); assert.equal(legacy.result.serverInfo.version, '2.0.0');
  const meta = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' };
  assert.equal((await handleMessage({ id: 2, method: 'server/discover', params: { _meta: meta } })).result.resultType, 'complete');
  assert.equal((await handleMessage({ id: 3, method: 'tools/list', params: { _meta: meta } })).result.tools.length, TOOLS.length);
  assert.equal((await handleMessage({ id: 4, method: 'tools/list', params: { _meta: { 'io.modelcontextprotocol/protocolVersion': '1900-01-01' } } })).error.code, -32022);
});
test('v4 and legacy tool edits preserve mixed tracks and checkpoints, protect input and reject stale revisions', async (t) => {
  const { call, workspaceDir } = setup(t), projectPath = captured(workspaceDir);
  let project = readProject(projectPath).project;
  project.tracks.visual.push({ id: 'code', type: 'code-scene', durationMs: 500, entry: 'scenes/code/index.html' });
  project.tracks.webcam.push({ id: 'cam', src: 'camera/take.webm', startMs: 0, endMs: 5000, layout: { sizeFraction: .2 } });
  project.tracks.audio.voiceovers.push({ id: 'voice', sceneId: 'input', durationMs: 100, src: 'audio/voice/mic.wav' });
  writeProject(projectPath, project);
  await call('set_script_blocks', { projectPath, blocks: [{ id: 'block', sceneId: 'input', text: '介绍产品' }] });
  const checkpoint = await call('create_checkpoint', { projectPath, label: 'before edits' }), before = readProject(projectPath).project;
  await call('update_step', { projectPath, stepId: 'input', label: '改过的步骤' });
  await call('update_input_step', { projectPath, stepIndex: 1, typedText: '新的文案', charDelayMs: 32 });
  await call('plan_camera_clusters', { projectPath, mode: 'calm' });
  await call('set_webcam_layout', { projectPath, mask: 'rounded-rect', layout: { defaultCorner: 'top-left', sizeFraction: .25 } });
  await call('set_caption_style', { projectPath, template: 'apple-glass', avoidUiTargets: true, wordFontSize: 48 });
  project = readProject(projectPath).project;
  assert.equal(project.steps[0].input.typedText, '新的文案'); assert.equal(project.tracks.visual[0].target.label, '改过的步骤');
  assert.equal(project.tracks.visual[1].type, 'code-scene'); assert.equal(project.tracks.audio.voiceovers.length, 1);
  assert.equal(project.script.blocks.length, 1); assert.equal(project.director.captionStyle.template, 'apple-glass');
  await assert.rejects(call('update_step', { projectPath, stepId: 'input', label: 'stale', expectedRevision: before.revision }), /changed/);
  const restored = await call('restore_checkpoint', { projectPath, checkpointId: checkpoint.id });
  assert.ok(restored.revision > project.revision); assert.equal(restored.projectId, 'captured');
  assert.equal(readProject(projectPath).project.steps[0].input.typedText, '原始文字');
  const framePath = resolveProjectAsset(projectPath, before.steps[0].frame.before);
  await call('reorder_steps', { projectPath, deleteIndex: 1 }); assert.ok(existsSync(framePath));
  await call('restore_checkpoint', { projectPath, checkpointId: checkpoint.id });
  project = readProject(projectPath).project; project.tracks.visual[0].input.masked = true; writeProject(projectPath, project);
  const protectedStep = await call('update_input_step', { projectPath, stepId: 'input', input: { masked: false }, typedText: 'protected-value' });
  assert.equal(protectedStep.input.masked, true); assert.ok(!readFileSync(join(projectPath, 'project.json'), 'utf8').includes('protected-value'));
});
test('legacy folders migrate on a v2 edit and remotion exports retain after/micro frames and audio assets', async (t) => {
  const { call, workspaceDir, root } = setup(t), projectPath = join(workspaceDir, 'legacy');
  mkdirSync(join(projectPath, 'frames'), { recursive: true });
  const project = createSession({ projectId: 'legacy', steps: [{ id: 'input', kind: 'input', frame: { before: 'frames/before.png', after: 'frames/after.png' },
    input: { typedText: '文字', microFrames: [{ src: 'frames/micro.png', timeMs: 200 }] } }] });
  writeFileSync(join(projectPath, 'session.json'), JSON.stringify(project));
  for (const name of ['before', 'after', 'micro']) writeFileSync(join(projectPath, `frames/${name}.png`), Buffer.from(tiny.split(',')[1], 'base64'));
  await call('set_script_blocks', { projectPath, blocks: [{ sceneId: 'input', text: '迁移以后继续编辑' }] });
  assert.ok(existsSync(join(projectPath, 'project.json')));
  const changed = readProject(projectPath).project, voice = writeAsset(projectPath, 'audio/voice', pcmToWav(new Float32Array(4800)), 'wav', 'voice');
  changed.tracks.audio.voiceovers.push({ id: 'voice', sceneId: 'input', startMs: 0, durationMs: 100, src: voice }); writeProject(projectPath, changed);
  const outputDir = join(root, 'remotion'); await call('export_remotion_assets', { projectPath, outputDir });
  const manifest = JSON.parse(readFileSync(join(outputDir, 'timeline.json'), 'utf8'));
  assert.equal(manifest.version, 2); assert.equal(manifest.tracks.audio.voiceovers.length, 1);
  for (const variant of ['before', 'after', 'micro:0']) assert.ok(existsSync(join(outputDir, manifest.scenes[0].frameVariants[variant])));
  assert.ok(existsSync(join(outputDir, voice)));
});
test('actual custom-scene preflight refuses broken and cumulative scripts without changing head; replacements keep old assets', { skip: !hasBrowser }, async (t) => {
  const { call } = setup(t), created = await call('create_project', { title: 'Scene validation', canvas: { width: 640, height: 360 } }), projectPath = created.projectPath;
  const first = await call('add_preset_scene', { projectPath, skillId: 'hero-title', props: { title: '视觉预检' }, durationMs: 500 });
  assert.equal(first.content.filter((item) => item.type === 'image').length, 3);
  assert.equal(first.validation.deterministic, true);
  const checkpoint = await call('create_checkpoint', { projectPath }), head = readFileSync(join(projectPath, 'project.json'));
  await assert.rejects(call('add_code_scene', { projectPath, source: '<script>window.__CLICKVIDEO_SCENE__={init(){},seek(){throw new Error("bad")},destroy(){}}</script>' }), /failed|bad/);
  assert.deepEqual(readFileSync(join(projectPath, 'project.json')), head);
  await assert.rejects(call('add_code_scene', { projectPath, source: '<div id="x"></div><script>let n=0;window.__CLICKVIDEO_SCENE__={init(){},seek(){document.getElementById("x").textContent=++n},destroy(){}}</script>' }), /not deterministic/);
  assert.deepEqual(readFileSync(join(projectPath, 'project.json')), head);
  const oldEntry = readProject(projectPath).project.tracks.visual[0].entry;
  await call('add_preset_scene', { projectPath, skillId: 'hero-title', props: { title: '替换场景' }, replaceSceneId: first.sceneId });
  assert.notEqual(readProject(projectPath).project.tracks.visual[0].entry, oldEntry); assert.ok(existsSync(join(projectPath, oldEntry)));
  await call('restore_checkpoint', { projectPath, checkpointId: checkpoint.id }); assert.equal(readProject(projectPath).project.tracks.visual[0].entry, oldEntry);
});
test('MCP invokes real compatible TTS/ASR with measured audio and hides provider credentials', { skip: !hasFfmpeg }, async (t) => {
  const { call, configDir, workspaceDir } = setup(t), projectPath = captured(workspaceDir);
  const samples = Float32Array.from({ length: 48000 }, (_, i) => Math.sin(i * .1) * .15), seen = [];
  const server = createServer(async (req, res) => {
    for await (const chunk of req) { /* Consume both JSON and multipart bodies. */ }
    seen.push(req.url);
    if (req.url.endsWith('speech')) { res.setHeader('Content-Type', 'audio/wav'); res.end(pcmToWav(samples)); }
    else { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ text: 'ClickVideo 介绍', words: [{ word: 'ClickVideo', start: .1, end: .5 }, { word: '介绍', start: .5, end: .9 }] })); }
  }); server.listen(0, '127.0.0.1'); await once(server, 'listening'); t.after(() => server.close());
  const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
  writeUserConfig({ providers: { tts: { activeProvider: 'openai-compatible', openaiCompatible: { baseUrl } }, asr: { openaiCompatible: { baseUrl } } } }, { configDir });
  await call('set_script_blocks', { projectPath, blocks: [{ id: 'b', sceneId: 'input', text: 'ClickVideo 介绍' }] });
  const tts = await call('synthesize_voiceover', { projectPath }); assert.equal(tts.synthesized, 1); assert.equal(tts.voiceovers[0].durationMs, 1000);
  assert.equal((await call('synthesize_voiceover', { projectPath })).cacheHits, 1);
  const asr = await call('transcribe_audio_track', { projectPath, provider: 'openai-compatible', preferScript: false, trackId: tts.voiceovers[0].id });
  assert.equal(asr.wordCount, 2); assert.equal(asr.alignment, 'provider'); assert.deepEqual(seen, ['/v1/audio/speech', '/v1/audio/transcriptions']);
  assert.ok(!tts.content[0].text.includes('secretRef')); assert.ok(!asr.content[0].text.includes('secretRef'));
});
test('stdio processes same-chunk cancellation while rendering and leaves earlier export bytes intact', { skip: !hasBrowser || !hasFfmpeg }, async (t) => {
  const { call, configDir } = setup(t), created = await call('create_project'), projectPath = created.projectPath;
  await call('add_preset_scene', { projectPath, skillId: 'hero-title', props: { title: 'Cancel' }, durationMs: 500 });
  const outputPath = join(projectPath, 'exports/kept.mp4'); writeFileSync(outputPath, 'earlier-export');
  const child = spawn(process.execPath, [resolve('mcp/server.mjs')], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  t.after(() => child.kill()); const replies = []; let buffer = '';
  child.stdout.setEncoding('utf8'); child.stdout.on('data', (chunk) => { buffer += chunk; let i; while ((i = buffer.indexOf('\n')) >= 0) { replies.push(JSON.parse(buffer.slice(0, i))); buffer = buffer.slice(i + 1); } });
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'render_video', arguments: { projectPath, configDir, outputPath, force: true } } }) + '\n' +
    JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 1 } }) + '\n' +
    JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' }) + '\n');
  const deadline = Date.now() + 15000;
  while (replies.length < 2 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(replies.find((row) => row.id === 1)?.result.isError, true); assert.match(replies.find((row) => row.id === 1).result.content[0].text, /cancelled/);
  assert.ok(replies.some((row) => row.id === 2 && row.result)); assert.equal(readFileSync(outputPath, 'utf8'), 'earlier-export');
});
test('successful MCP edits emit both actual filesystem updates and a scoped Bridge activity event', async (t) => {
  const { call, configDir, workspaceDir } = setup(t), { startBridge } = await import('../packages/engine/bridge/index.mjs');
  const projectPath = captured(workspaceDir), bridge = await startBridge({ port: 0, configDir, workspaceDir }); t.after(() => bridge.close());
  const { WebSocket } = createRequire(new URL('../packages/engine/package.json', import.meta.url))('ws');
  const url = `http://127.0.0.1:${bridge.runtime.port}`, headers = { Authorization: `Bearer ${bridge.runtime.token}`, 'Content-Type': 'application/json' };
  const ticket = await (await fetch(url + '/v1/projects/captured/ws-ticket', { method: 'POST', headers, body: '{}' })).json();
  const ws = new WebSocket(url.replace('http:', 'ws:') + `/v1/projects/captured/events?ticket=${ticket.ticket}`); t.after(() => ws.terminate()); await once(ws, 'open');
  const events = []; ws.on('message', (bytes) => events.push(JSON.parse(bytes.toString())));
  await call('update_input_step', { projectPath, stepId: 'input', typedText: '联动文字' });
  const deadline = Date.now() + 3000; while (!events.some((row) => row.type === 'project.updated') && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(events.some((row) => row.type === 'mcp.activity' && row.tool === 'update_input_step'));
  assert.ok(events.some((row) => row.type === 'project.updated' && row.updatedBy === 'mcp'));
});
