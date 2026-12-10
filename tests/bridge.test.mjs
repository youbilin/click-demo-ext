import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, statSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, request as httpRequest } from 'node:http';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { startBridge } from '../packages/engine/bridge/index.mjs';
import { isSafeBrowserPort, listenLoopback } from '../packages/engine/net.mjs';
import { readProject, writeProject } from '../packages/engine/workspace.mjs';
import { createSession } from '../packages/core/model.js';
const { WebSocket } = createRequire(new URL('../packages/engine/package.json', import.meta.url))('ws');
async function setup(t, options = {}) { const root = mkdtempSync(join(tmpdir(), 'clickvideo-bridge-')); const bridge = await startBridge({ port: 0, configDir: join(root, 'private'), workspaceDir: join(root, 'workspace'), ...options }); t.after(async () => { await bridge.close(); rmSync(root, { recursive: true, force: true }); }); const url = `http://127.0.0.1:${bridge.runtime.port}`, headers = { Authorization: `Bearer ${bridge.runtime.token}`, 'Content-Type': 'application/json' }; return { root, bridge, url, headers, request: (path, method = 'GET', body, extra = {}) => fetch(url + path, { method, headers: { ...headers, ...extra }, ...(body ? { body: JSON.stringify(body) } : {}) }) }; }
test('bridge authenticates Bearer, origin and host; runtime has private permissions and port collisions fall back', async (t) => {
  const occupied = createServer(); occupied.listen(0, '127.0.0.1'); await once(occupied, 'listening'); t.after(() => occupied.close()); const { root, bridge, url, request } = await setup(t, { port: occupied.address().port }); assert.notEqual(bridge.runtime.port, occupied.address().port);
  assert.equal((await fetch(url + '/health')).status, 200); assert.equal((await fetch(url + '/v1/projects')).status, 401); assert.equal((await request('/v1/projects', 'GET', null, { Origin: 'https://evil.example' })).status, 403);
  const rebound = await new Promise((resolve, reject) => { const req = httpRequest(url + '/v1/projects', { headers: { Host: 'evil.example', Authorization: `Bearer ${bridge.runtime.token}` } }, (res) => { res.resume(); resolve(res.statusCode); }); req.on('error', reject); req.end(); }); assert.equal(rebound, 403);
  const file = join(root, 'private/runtime.json'); assert.equal(JSON.parse(readFileSync(file)).port, bridge.runtime.port); if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.ok(!JSON.stringify(await (await request('/v1/settings/presets')).json()).includes(bridge.runtime.token));
});
test('one-time extension pairing persists only token digests and restricts extension access', async (t) => {
  const { root, bridge, url } = await setup(t), origin = `chrome-extension://${'a'.repeat(32)}`, code = JSON.parse(Buffer.from(bridge.pairingCode, 'base64url').toString()).code;
  const pairing = await fetch(url + '/v1/bridge/pair', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ code }) }); assert.equal(pairing.status, 200); const proof = await pairing.json();
  const health = await fetch(url + '/v1/health', { headers: { Origin: origin, Authorization: `Bearer ${proof.token}` } }); assert.equal(health.status, 200);
  assert.equal((await fetch(url + '/v1/health', { headers: { Authorization: `Bearer ${proof.token}` } })).status, 200);
  assert.equal((await fetch(url + '/v1/settings/presets', { headers: { Authorization: `Bearer ${proof.token}` } })).status, 401);
  assert.equal((await fetch(url + '/v1/settings/presets', { headers: { Origin: origin, Authorization: `Bearer ${proof.token}` } })).status, 401);
  assert.ok(!readFileSync(join(root, 'private/app-config.json'), 'utf8').includes(proof.token));
  assert.equal((await fetch(url + '/v1/bridge/pair', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ code }) })).status, 401);
});
test('revision conflicts preserve projects and external atomic writes produce scoped WebSocket updates', async (t) => {
  const { bridge, url, request } = await setup(t); const created = await (await request('/v1/projects', 'POST', { title: 'Realtime' })).json(), id = created.project.projectId;
  const ticket = await (await request(`/v1/projects/${id}/ws-ticket`, 'POST', {})).json(), ws = new WebSocket(url.replace('http:', 'ws:') + `/v1/projects/${id}/events?ticket=${ticket.ticket}`); t.after(() => ws.terminate()); await once(ws, 'open');
  const events = []; ws.on('message', (data) => events.push(JSON.parse(data.toString())));
  const next = readProject(created.projectPath).project; next.title = 'Agent edit'; const saved = writeProject(created.projectPath, next, { updatedBy: 'mcp' });
  const deadline = Date.now() + 3000; while (!events.some((event) => event.type === 'project.updated' && event.revision === saved.revision) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 25));
  assert.ok(events.some((event) => event.type === 'project.updated' && event.revision === saved.revision));
  const stale = await request(`/v1/projects/${id}`, 'PATCH', { expectedRevision: 1, project: { title: 'stale' } }); assert.equal(stale.status, 409); assert.equal(readProject(created.projectPath).project.title, 'Agent edit');
  const preset = await (await request('/v1/settings/presets')).json(); assert.equal((await request('/v1/settings/presets', 'PATCH', { expectedRevision: preset.revision, patch: { stylePresets: { defaultTheme: 'editorial-paper' } } })).status, 200);
  bridge.audit('add_preset_scene', id); assert.ok((await (await request('/v1/activity')).json()).activity.some((row) => row.tool === 'add_preset_scene'));
});
test('extension import preserves editable input and all safe frame variants in the shared v4 workspace', async (t) => {
  const { request } = await setup(t), tiny = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const session = createSession({ projectId: 'pushed', title: 'Browser capture', steps: [{ id: 'input', frameId: 'before', afterFrameId: 'after', kind: 'input', input: { typedText: 'Studio' }, captureStatus: 'ready' }] });
  const result = await request('/v1/bridge/import-session', 'POST', { session, frames: { input: tiny, 'input:after': tiny } }); assert.equal(result.status, 201); const imported = await result.json(); const project = readProject(imported.projectPath).project; assert.equal(project.steps[0].input.typedText, 'Studio'); assert.ok(project.steps[0].frame.after); assert.ok(existsSync(join(imported.projectPath, 'project.json')));
  assert.equal((await request('/v1/bridge/import-session', 'POST', { session, frames: { input: tiny, 'input:after': tiny } })).status, 409);
});
test('listenLoopback binds a safe non-restricted browser port', async (t) => {
  assert.equal(isSafeBrowserPort(1723), false);
  assert.equal(isSafeBrowserPort(6000), false);
  assert.equal(isSafeBrowserPort(17321), true);
  const server = createServer((_req, res) => res.end('ok'));
  const port = await listenLoopback(server, 0);
  t.after(() => server.close());
  assert.equal(isSafeBrowserPort(port), true);
});
