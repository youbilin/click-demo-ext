import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { randomBytes, createCipheriv, createDecipheriv } from 'node:crypto';
import { createRequire } from 'node:module';
import { createProject } from '../packages/core/model.js';
import { writeProject, readProject, readProjectFrames } from '../packages/engine/workspace.mjs';
import { AutoRecorder } from '../packages/engine/auto-recorder/index.mjs';
import { createPixelScanner } from '../packages/engine/auto-recorder/privacy.mjs';
import { createAuthStore } from '../packages/engine/auto-recorder/auth-store.mjs';
import { chromiumPath, launchBrowser } from '../packages/engine/browser.mjs';
let hasBrowser = false; try { hasBrowser = !!chromiumPath(); } catch {}
const { chromium } = createRequire(new URL('../packages/engine/package.json', import.meta.url))('playwright');
function workspace(t) { const root = mkdtempSync(join(tmpdir(), 'clickvideo-auto-')); t.after(() => rmSync(root, { recursive: true, force: true })); writeProject(root, createProject({ projectId: 'auto' })); return root; }
test('auth-state persists encrypted cookies and IndexedDB separately from project assets', async (t) => {
  const root = workspace(t), key = randomBytes(32), adapter = {
    protect: (bytes) => { const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv), result = Buffer.concat([cipher.update(bytes), cipher.final()]); return Buffer.concat([iv, cipher.getAuthTag(), result]); },
    unprotect: (bytes) => { const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12)); decipher.setAuthTag(bytes.subarray(12, 28)); return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]); },
  };
  const auth = createAuthStore({ configDir: join(root, 'private'), adapter }), state = { cookies: [{ name: 'session', value: 'private-auth-fixture' }], origins: [{ indexedDB: [{ name: 'auth', version: 1 }] }] };
  await auth.save('product', state); assert.deepEqual(await auth.load('product'), state); assert.ok(!readFileSync(join(root, 'private/auth-state/product.bin')).includes(Buffer.from('private-auth-fixture')));
  await assert.rejects(auth.save('../escape', state), /Invalid/);
});
test('real pixel OCR detects PII printed on a canvas, independently of the DOM scanner', { skip: !hasBrowser }, async (t) => {
  const root = workspace(t), browser = await launchBrowser(), context = await browser.newContext({ viewport: { width: 640, height: 400 }, deviceScaleFactor: 2 }), page = await context.newPage(), scanner = await createPixelScanner({ configDir: join(root, 'private') });
  try { await page.setContent('<canvas width="640" height="400"></canvas>'); await page.evaluate(() => { const c = document.querySelector('canvas').getContext('2d'); c.fillStyle = 'white'; c.fillRect(0, 0, 640, 400); c.fillStyle = 'black'; c.font = '32px Arial'; c.fillText('192.168.12.34', 70, 160); }); const bytes = await page.screenshot(); const regions = await scanner.scan(bytes, 1280, 800); assert.ok(regions.some((region) => region.piiTypes.includes('ip') || region.piiTypes.includes('private_ip'))); }
  finally { await scanner.close(); await browser.close(); }
});
test('automatic recording saves Retina before/after frames, editable Unicode input, masked secrets and safe exploration results', { skip: !hasBrowser }, async (t) => {
  const root = workspace(t), server = createServer((req, res) => { res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end('<!doctype html><style>body{font:18px Arial;padding:20px}input{font:22px Arial;margin:12px;display:block}button{font:22px Arial}</style><h1>Product</h1><p>private@example.test</p><input id="name" placeholder="Project name"><input id="password" type="password"><button id="save" onclick="this.textContent=\'Saved\'">Save</button>'); }); server.listen(0, '127.0.0.1'); await once(server, 'listening'); t.after(() => server.close());
  const recorder = new AutoRecorder({ configDir: join(root, 'private') }), opened = await recorder.open({ url: `http://127.0.0.1:${server.address().port}/`, viewport: { width: 640, height: 400 } });
  try {
    const result = await recorder.autoRecordWebFlow(root, { sessionId: opened.sessionId, autoRedact: false, actions: [{ type: 'capture_result' }, { type: 'type', selector: '#name', text: '发布 Studio', charDelayMs: 12 }, { type: 'type', selector: '#password', text: 'private-password-value', charDelayMs: 12 }, { type: 'click', selector: '#save' }] });
    assert.equal(result.steps.length, 4); assert.ok(result.steps.every((step) => step.privacy.domScanned && step.privacy.pixelScanned));
    const project = readProject(root).project, frames = readProjectFrames(root); assert.equal(project.steps.length, 4); assert.equal(project.steps[1].input.typedText, '发布 Studio'); assert.ok(project.steps[1].input.timestamps.length > 3); assert.ok(project.steps[2].input.masked); assert.ok(!JSON.stringify(project).includes('private-password-value')); assert.ok(!JSON.stringify(project).includes('private@example.test'));
    assert.ok(project.steps.every((step) => step.regions.every((region) => region.baked))); assert.ok(frames[`${project.steps[1].id}:after`]); assert.equal(Object.keys(frames).length, 7);
    const explored = await recorder.recordStep(root, { sessionId: opened.sessionId, action: { type: 'capture_result' } }); assert.ok(explored.elements.some((element) => element.id === 'save')); assert.ok(!JSON.stringify({ ...explored, image: undefined }).includes('private-password-value'));
    await assert.rejects(recorder.recordStep(root, { sessionId: opened.sessionId, expectedRevision: 0, action: { type: 'capture_result' } }), /changed/);
    assert.equal(readProject(root).project.steps.length, 5);
  } finally { await recorder.closeAll(); }
});
test('an unavailable pixel scanner refuses to commit screenshots, and remote CDP endpoints are rejected', { skip: !hasBrowser }, async (t) => {
  const root = workspace(t), recorder = new AutoRecorder({ scannerFactory: async () => { throw new Error('OCR unavailable'); } }), opened = await recorder.open();
  try { await assert.rejects(recorder.recordStep(root, { sessionId: opened.sessionId, action: { type: 'capture_result' } }), /OCR unavailable/); assert.equal(readProject(root).project.steps.length, 0); await assert.rejects(recorder.open({ cdpUrl: 'http://example.test:9222' }), /loopback/); }
  finally { await recorder.closeAll(); }
});
test('local CDP takeover records an existing tab and disconnects without closing the user browser', { skip: !hasBrowser }, async (t) => {
  const root = workspace(t), portServer = createServer(); portServer.listen(0, '127.0.0.1'); await once(portServer, 'listening'); const port = portServer.address().port; await new Promise((resolve) => portServer.close(resolve));
  const browser = await chromium.launch({ executablePath: chromiumPath(), headless: true, args: [`--remote-debugging-port=${port}`] }), context = await browser.newContext({ viewport: { width: 640, height: 400 } }), page = await context.newPage();
  await page.setContent('<h1>Existing product tab</h1>'); const recorder = new AutoRecorder({ configDir: join(root, 'private') });
  try { const opened = await recorder.open({ cdpUrl: `http://127.0.0.1:${port}`, url: page.url() }); const result = await recorder.recordStep(root, { sessionId: opened.sessionId, action: { type: 'capture_result' } }); assert.equal(result.stepCount, 1); await recorder.close(opened.sessionId); assert.equal(browser.isConnected(), true); assert.equal(page.isClosed(), false); }
  finally { await recorder.closeAll(); await browser.close(); }
});
