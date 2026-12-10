import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { startBridge } from '../packages/engine/bridge/index.mjs';
import { createProject } from '../packages/core/model.js';
import { readProject, writeProject, writeAsset, resolveProjectAsset } from '../packages/engine/workspace.mjs';
import { pcmToWav, runMediaCommand } from '../packages/engine/render/media.mjs';
import { writeUserConfig } from '../packages/engine/config/index.mjs';
const require = createRequire(new URL('../packages/engine/package.json', import.meta.url)), { WebSocket } = require('ws'), { createCanvas } = require('@napi-rs/canvas');
async function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'clickvideo-studio-')), workspaceDir = join(root, 'workspace'), configDir = join(root, 'private'), dir = join(workspaceDir, 'studio_test');
  const canvas = createCanvas(128, 72), ctx = canvas.getContext('2d'); ctx.fillStyle = '#204766'; ctx.fillRect(0, 0, 128, 72); ctx.fillStyle = '#fff'; ctx.fillRect(20, 20, 80, 25);
  const frame = writeAsset(dir, 'frames', await canvas.encode('png'), 'png');
  writeProject(dir, createProject({ projectId: 'studio_test', title: 'Test workbench', tracks: { visual: [{ id: 'capture', type: 'capture-step', frame: { before: frame, viewport: { width: 128, height: 72 } }, captureStatus: 'ready', durationMs: 900, holdMs: 1000 }] }, script: { blocks: [{ id: 'block', sceneId: 'capture', text: 'A known narration script.' }] } }));
  const bridge = await startBridge({ port: 0, configDir, workspaceDir }), url = `http://127.0.0.1:${bridge.runtime.port}`;
  t.after(async () => { await bridge.close(); rmSync(root, { recursive: true, force: true }); });
  const request = (path, method = 'GET', body) => fetch(url + path, { method, headers: { Authorization: `Bearer ${bridge.runtime.token}`, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { dir, configDir, bridge, url, request, project: () => readProject(dir).project };
}
test('Studio preview capabilities expose safe frames, enforce parent origin and expire when released', async (t) => {
  const { request, url } = await setup(t);
  assert.equal((await fetch(url + '/v1/skills')).status, 401); assert.equal((await request('/v1/skills')).status, 200);
  const response = await request('/v1/projects/studio_test/stage-session', 'POST', { width: 640 }), session = await response.json(); assert.equal(response.status, 200);
  const stage = await fetch(session.stageUrl), html = await stage.text(); assert.ok(html.includes(`data-parent-origin="${url}"`)); assert.ok(html.includes('stage-embed.js')); assert.ok(stage.headers.get('content-security-policy').includes("connect-src 'self'"));
  const input = await (await fetch(session.stageUrl.replace(/stage$/, 'stage-input'))).json(); assert.equal(input.width, 640); assert.ok(input.frames.capture); assert.equal(input.project.projectId, 'studio_test');
  const unscoped = await fetch(session.origin + '/stage-input'); assert.equal(unscoped.status, 404);
  await request(`/v1/stage-sessions/${session.id}`, 'DELETE'); await assert.rejects(fetch(session.stageUrl));
  const interactive = await (await request('/v1/projects/studio_test/interactive-session', 'POST', {})).json(), preview = await fetch(interactive.url); assert.equal(preview.status, 200); assert.ok(preview.headers.get('content-security-policy').includes("connect-src 'none'"));
});
test('global one-use WebSocket tickets receive project edits across the workspace', async (t) => {
  const { bridge, url, request, dir, project } = await setup(t), proof = await (await request('/v1/events/ws-ticket', 'POST', {})).json();
  const ws = new WebSocket(url.replace('http:', 'ws:') + `/v1/events?ticket=${proof.ticket}`); t.after(() => ws.terminate()); const events = []; ws.on('message', (bytes) => events.push(JSON.parse(bytes.toString()))); await once(ws, 'open');
  const next = project(); next.title = 'Agent changed the title'; const saved = writeProject(dir, next, { updatedBy: 'mcp' });
  const deadline = Date.now() + 2500; while (!events.some((event) => event.revision === saved.revision) && Date.now() < deadline) await new Promise((done) => setTimeout(done, 30)); assert.ok(events.some((event) => event.type === 'project.updated' && event.projectId === 'studio_test'));
  const duplicate = new WebSocket(url.replace('http:', 'ws:') + `/v1/events?ticket=${proof.ticket}`); await assert.rejects(once(duplicate, 'open'));
  bridge.emit('other_project', 'teleprompter.launch', { mode: 'continuous' }); await new Promise((done) => setTimeout(done, 20)); assert.ok(events.some((event) => event.projectId === 'other_project'));
});
test('new Studio projects use the current global creation defaults', async (t) => {
  const { request, configDir } = await setup(t);
  writeUserConfig({ stylePresets: { defaultTheme: 'apple-ceramic', defaultAspectRatio: '9:16', defaultCameraMode: 'dynamic-pan', defaultCaptionTemplate: 'minimal-outline' } }, { configDir });
  const response = await request('/v1/projects', 'POST', { title: 'Preset defaults' }), { project } = await response.json();
  assert.equal(response.status, 201); assert.equal(project.canvas.theme, 'apple-ceramic'); assert.equal(project.canvas.aspectRatio, '9:16'); assert.ok(project.canvas.height > project.canvas.width);
  assert.equal(project.director.cameraPolicy.mode, 'dynamic-pan'); assert.equal(project.director.captionStyle.template, 'minimal-outline');
});
test('waveforms decode actual audio and immutable ADR retakes preserve both source takes', async (t) => {
  const { dir, request, project } = await setup(t), samples = Float32Array.from({ length: 16000 }, (_, i) => i < 8000 ? .25 * Math.sin(i * 2 * Math.PI * 300 / 16000) : 0), wav = pcmToWav(samples, 16000);
  const imported = await (await request('/v1/projects/studio_test/import-asset', 'POST', { dataUrl: `data:audio/wav;codecs=pcm;base64,${wav.toString('base64')}`, name: 'mic.wav', kind: 'voice' })).json(); assert.equal(imported.durationMs, 1000);
  const waveform = await (await request(`/v1/projects/studio_test/waveform?src=${imported.src}&bins=64`)).json(); assert.equal(waveform.peaks.length, 64); assert.ok(waveform.peaks[0] > .2); assert.equal(waveform.peaks.at(-1), 0);
  const cameraSrc = 'camera/synthetic.mp4'; await runMediaCommand('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=160x90:rate=30', '-t', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', resolveProjectAsset(dir, cameraSrc)]);
  const first = await (await request('/v1/projects/studio_test/dubbing-take', 'POST', { expectedRevision: project().revision, blockId: 'block', audioSrc: imported.src, webcamSrc: cameraSrc })).json(); assert.ok(first.takeId); assert.equal(first.project.tracks.webcam.length, 1);
  const second = await (await request('/v1/projects/studio_test/dubbing-take', 'POST', { expectedRevision: first.project.revision, blockId: 'block', audioSrc: imported.src, webcamSrc: cameraSrc })).json(); assert.equal(second.project.script.blocks[0].takes.length, 2); assert.equal(second.project.script.blocks[0].dubbingStatus, 'retaken'); assert.equal(second.project.tracks.audio.voiceovers.length, 1); assert.equal(second.project.tracks.webcam.length, 1); assert.ok(existsSync(resolveProjectAsset(dir, imported.src)));
  assert.equal((await request('/v1/projects/studio_test/dubbing-take', 'POST', { expectedRevision: first.project.revision, blockId: 'block', audioSrc: imported.src })).status, 409);
});
test('HTML and article jobs produce downloadable bytes and preserve private configuration', async (t) => {
  const { dir, bridge, request } = await setup(t);
  for (const kind of ['html', 'article']) { const job = await (await request('/v1/render/jobs', 'POST', { projectId: 'studio_test', kind })).json(); const deadline = Date.now() + 10000; let view;
    do { view = await (await request(`/v1/render/jobs/${job.id}`)).json(); if (view.status === 'complete' || view.status === 'failed') break; await new Promise((done) => setTimeout(done, 40)); } while (Date.now() < deadline);
    assert.equal(view.status, 'complete', view.error); const bytes = readFileSync(resolveProjectAsset(dir, view.result.src)); assert.ok(bytes.length > 100); assert.ok(!bytes.includes(Buffer.from(bridge.runtime.token)));
    if (kind === 'article') assert.equal(bytes.readUInt32LE(), 0x04034b50); const asset = await request(`/v1/projects/studio_test/assets/${view.result.src}`); assert.equal(asset.status, 200);
  }
});
