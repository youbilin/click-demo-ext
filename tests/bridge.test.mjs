import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, statSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, request as httpRequest } from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { startBridge } from '../packages/engine/bridge/index.mjs';
import { handleToolCall } from '../mcp/server.mjs';
import { isSafeBrowserPort, listenLoopback } from '../packages/engine/net.mjs';
import { readProject, writeProject } from '../packages/engine/workspace.mjs';
import { createSession } from '../packages/core/model.js';
const { WebSocket } = createRequire(new URL('../packages/engine/package.json', import.meta.url))('ws');
async function setup(t, options = {}) { const root = mkdtempSync(join(tmpdir(), 'clickvideo-bridge-')); const bridge = await startBridge({ port: 0, configDir: join(root, 'private'), workspaceDir: join(root, 'workspace'), ...options }); t.after(async () => { await bridge.close(); rmSync(root, { recursive: true, force: true }); }); const url = `http://127.0.0.1:${bridge.runtime.port}`, headers = { Authorization: `Bearer ${bridge.runtime.token}`, 'Content-Type': 'application/json' }; return { root, bridge, url, headers, request: (path, method = 'GET', body, extra = {}) => fetch(url + path, { method, headers: { ...headers, ...extra }, ...(body ? { body: JSON.stringify(body) } : {}) }) }; }
test('desktop flow checks the live recorder and waits for each operator observation and new capture', async t => {
  const snapshot = { sessionId: 'take', recording: true, stepCount: 0, captureMode: 'display' };
  const { root } = await setup(t, { onRecording: async ({ action }) => ({ ok: action === 'status', snapshot }) });
  const call = async args => JSON.parse((await handleToolCall('desktop_flow', { configDir: join(root,'private'), sessionId: 'take', ...args })).content[0].text);
  const workflow = ['open','save'].map(action => ({ action, result: action+' done', kind: 'desktop', access: 'available' }));
  await assert.rejects(call({ scope: 'window', workflow }), /scope/);
  const { flowId } = await call({ scope: 'display', workflow });
  const report = { flowId, index: 0, observation: 'dialog open', visible: true };
  assert.equal((await call(report)).next, 'await-capture');
  assert.equal((await call({})).next, 'await-capture');
  snapshot.stepCount++;
  const advanced = await call({ flowId });
  assert.equal(advanced.current.action, 'save');
  assert.equal(advanced.next, 'perform');
  assert.deepEqual(advanced.reports, [{ index: 0, observation: 'dialog open', retries: 0, stepCount: 1 }]);
  await assert.rejects(call(report), /current/);
  snapshot.paused = true;
  await assert.rejects(call({}), /unpaused/);
  snapshot.paused = false;
  assert.equal((await call({ ...report, index: 1, visible: false })).next, 'inspect-before-retry');
  assert.equal((await call({})).next, 'inspect-before-retry');
  assert.equal((await call({ ...report, index: 1, visible: false })).next, 'request-help');
  snapshot.stepCount++;
  assert.equal((await call({})).next, 'request-help');
  assert.equal((await call({ ...report, index: 1, observation: 'file saved' })).next, 'stop-and-review');
  assert.equal((await call({})).reports[1].retries, 2);
  snapshot.sessionId = 'other';
  await assert.rejects(call({}), /active/);
});
test('a corrected desktop observation cancels a pending capture and keeps retries on the same step', async t => {
  const snapshot = { sessionId: 'edit', recording: true, stepCount: 3, captureMode: 'window' };
  const { root } = await setup(t, { onRecording: async () => ({ ok: true, snapshot }) });
  const call = async args => JSON.parse((await handleToolCall('desktop_flow', { configDir: join(root, 'private'), sessionId: 'edit', ...args })).content[0].text);
  const workflow = [{ action: 'export', result: 'exported', kind: 'desktop', access: 'available' }];
  const { flowId } = await call({ scope: 'window', workflow });
  const report = { flowId, index: 0, observation: 'exported', visible: true };
  assert.equal((await call(report)).next, 'await-capture');
  await call({ ...report, observation: 'export dialog still open', visible: false });
  snapshot.stepCount++;
  assert.equal((await call({})).next, 'inspect-before-retry');
  assert.equal((await call({})).reports.length, 0);
  assert.equal((await call(report)).next, 'stop-and-review');
});
test('standalone Bridge does not pretend to control a recorder', async t => {
  const { root } = await setup(t);
  await assert.rejects(handleToolCall('desktop_recording', { configDir: join(root,'private'), action: 'selector' }), /updated ClickVideo Desktop/);
});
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
test('serve.mjs --stdio-ipc announces runtime, forwards events and cleans up on stdin close', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'clickvideo-serve-ipc-'));
  const configDir = join(root, 'config');
  const workspaceDir = join(root, 'workspace');
  const serveScript = fileURLToPath(new URL('../packages/engine/bridge/serve.mjs', import.meta.url));
  const child = spawn(process.execPath, [serveScript, '--stdio-ipc', '--port', '0', '--config-dir', configDir, '--workspace', workspaceDir], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  t.after(() => {
    try { child.kill(); } catch {}
    rmSync(root, { recursive: true, force: true });
  });
  const lines = [];
  let buffer = '';
  child.stdout.on('data', (chunk) => {
    buffer += chunk.toString('utf8');
    let nl;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (line) lines.push(JSON.parse(line));
    }
  });
  const deadline = Date.now() + 10000;
  while (!lines.some((msg) => msg.type === 'ready') && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  const ready = lines.find((msg) => msg.type === 'ready');
  assert.ok(ready?.runtime?.port > 0 && ready.runtime.token);
  const url = `http://127.0.0.1:${ready.runtime.port}`;
  const headers = { Authorization: `Bearer ${ready.runtime.token}`, 'Content-Type': 'application/json' };
  assert.equal((await fetch(`${url}/v1/health`, { headers })).status, 200);
  const created = await (await fetch(`${url}/v1/projects`, { method: 'POST', headers, body: JSON.stringify({ title: 'IPC Test' }) })).json();
  const tpRes = await fetch(`${url}/v1/teleprompter/launch`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ projectId: created.project.projectId, mode: 'teleprompter' }),
  });
  assert.equal(tpRes.status, 200);
  const evDeadline = Date.now() + 3000;
  while (!lines.some((msg) => msg.type === 'event' && msg.event?.type === 'teleprompter.launch') && Date.now() < evDeadline) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.ok(lines.some((msg) => msg.type === 'event' && msg.event?.type === 'teleprompter.launch'));
  await assert.rejects(handleToolCall('desktop_recording', { configDir, action: 'stop' }), /sessionId/);
  for (const action of ['selector','status','pause','resume','result','stop']) {
    const sessionId = created.project.projectId;
    const promise = handleToolCall('desktop_recording', { configDir, action, scope: 'display', sessionId });
    const deadline = Date.now() + 3000;
    const command = () => lines.find(m => m.type === 'recording' && m.action === action);
    while (!command() && Date.now() < deadline) await new Promise(r => setTimeout(r, 10));
    assert.equal(command().scope,'display');
    const result = { ok: true, status: action === 'selector' ? 'selecting' : 'queued' };
    if (!['selector','result'].includes(action)) result.snapshot = { recording: action !== 'stop', paused: action === 'pause', sessionId, message: 'private' };
    child.stdin.write(JSON.stringify({ id: 'unrelated', result: { ok: false } }) + '\n');
    child.stdin.write(JSON.stringify({ id: command().id, result }) + '\n');
    const reply = JSON.parse((await promise).content[0].text);
    assert.equal(reply.message, undefined);
    if (result.snapshot) assert.equal(reply.paused, action === 'pause');
    else assert.equal(reply.status,result.status);
    if (action === 'stop') assert.equal(reply.projectPath,created.projectPath);
  }
  child.stdin.end();
  const [code] = await once(child, 'exit');
  assert.equal(code, 0);
  assert.equal(existsSync(join(configDir, 'runtime.json')), false);
});
