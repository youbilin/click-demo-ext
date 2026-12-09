import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { buildExtension } from '../scripts/build-ext.mjs';
import { pollPage } from './poll.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const work = resolve(root, '.e2e');
const profile = resolve(work, 'profile-permissions');
if (!profile.startsWith(work + sep)) throw new Error('Invalid test profile path');
rmSync(profile, { recursive: true, force: true });
const extension = buildExtension();
const manifest = JSON.parse(readFileSync(resolve(extension, 'manifest.json'), 'utf8'));
assert.equal(manifest.host_permissions, undefined);
const results = [];
const pass = (name) => { results.push(name); console.log(`✔ ${name}`); };

let otherBase;
const fixture = (request, response) => {
  response.writeHead(200, { 'content-type': 'text/html' });
  response.end(`<!doctype html><title>Production permissions fixture</title><style>body{font:18px system-ui;padding:40px}button,a{display:inline-block;padding:20px;margin:12px}</style><h1>Recording permission test</h1><button id="click">Capture this click</button><a id="same" href="/next">Same origin</a><a id="cross" href="${otherBase || '/'}">Other origin</a>`);
};
const other = createServer(fixture);
const server = createServer(fixture);
await new Promise((resolve) => other.listen(0, '127.0.0.1', resolve));
otherBase = `http://127.0.0.1:${other.address().port}/`;
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}/`;
let context;
try {
  context = await chromium.launchPersistentContext(profile, {
    headless: false, viewport: { width: 1280, height: 800 },
    ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}),
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, '--no-first-run'],
  });
  let worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  const id = worker.url().split('/')[2];
  const studio = await context.newPage();
  await studio.goto(`chrome-extension://${id}/src/studio/studio.html`);
  await studio.waitForTimeout(1200);
  const page = await context.newPage();
  await page.goto(base);
  await page.bringToFront();
  const send = (type, extra = {}) => studio.evaluate(([type, extra]) => chrome.runtime.sendMessage({ type, ...extra }), [type, extra]);
  const activeTabId = await studio.evaluate(async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0].id);
  const withoutGesture = await send('START_RECORDING', { tabId: activeTabId });
  assert.equal(withoutGesture.ok, false, JSON.stringify(withoutGesture));
  pass('production manifest denies recording without an activeTab gesture');

  const shortcuts = await context.newPage();
  await shortcuts.goto('chrome://extensions/shortcuts');
  await shortcuts.locator('cr-icon-button#edit[aria-label*="Start / stop"]').click();
  await shortcuts.keyboard.press('Control+Shift+U');
  assert.equal((await worker.evaluate(() => chrome.commands.getAll())).find((item) => item.name === 'toggle-recording').shortcut, 'Ctrl+Shift+U');
  await shortcuts.close();
  await page.bringToFront();
  // CDP key events do not invoke browser-level shortcuts. Send the real shortcut
  // only to this test-owned browser window, using its unique fixture title.
  async function pressRecordingShortcut() {
    await page.bringToFront();
    await page.waitForTimeout(800);
    if (process.platform === 'win32') {
      execFileSync('powershell.exe', ['-NoProfile', '-File', resolve(work, 'send-shortcut.ps1')], {
        windowsHide: true, env: { ...process.env, CLICKVIDEO_PERMISSION_PROFILE: profile },
      });
    } else {
    const windowId = execFileSync('xdotool', ['search', '--onlyvisible', '--name', '^Production permissions fixture']).toString().trim().split('\n')[0];
    execFileSync('xdotool', ['windowfocus', windowId]);
    await page.waitForTimeout(300);
    execFileSync('xdotool', ['key', '--clearmodifiers', 'ctrl+shift+u']);
    }
  }
  await worker.evaluate(() => chrome.commands.onCommand.addListener((command) => { globalThis.__e2eCommand = command; }));
  await pressRecordingShortcut();
  await pollPage(studio, async () => (await chrome.runtime.sendMessage({ type: 'GET_STATUS' })).recording).catch(async (cause) => {
    console.error('Shortcut diagnostic:', JSON.stringify(await send('GET_STATUS')),
      await worker.evaluate(() => globalThis.__e2eCommand || 'command_not_received'));
    throw cause;
  });
  pass('the shipped keyboard command grants activeTab and starts recording');
  await page.locator('#click').click();
  await pollPage(studio, async () => (await chrome.runtime.sendMessage({ type: 'GET_STATUS' })).stepCount >= 1);

  await page.locator('#same').click();
  await page.waitForURL(`${base}next`);
  await page.waitForTimeout(700);
  const afterNavigation = await send('GET_STATUS');
  assert.equal(afterNavigation.recording, true, JSON.stringify(afterNavigation));
  await page.locator('#click').click();
  await pollPage(studio, async () => (await chrome.runtime.sendMessage({ type: 'GET_STATUS' })).stepCount >= 3);
  pass('same-origin navigation reinjects the recorder with production permissions');

  const debug = await context.newCDPSession(studio);
  const versions = new Map();
  debug.on('ServiceWorker.workerVersionUpdated', ({ versions: updates }) => {
    for (const version of updates) versions.set(version.versionId, version);
  });
  await debug.send('ServiceWorker.enable');
  await page.waitForTimeout(200);
  const version = [...versions.values()].find((item) => item.scriptURL.includes(id) && item.runningStatus === 'running');
  assert.ok(version, 'DevTools must identify the actual extension service worker');
  const beforeRestart = await send('GET_STATUS');
  await debug.send('ServiceWorker.stopWorker', { versionId: version.versionId });
  const recovered = await send('GET_STATUS');
  assert.equal(recovered.recording, true);
  assert.equal(recovered.sessionId, beforeRestart.sessionId);
  assert.equal(recovered.stepCount, beforeRestart.stepCount);
  pass('a real worker stop preserves recording identity and acknowledged steps');
  worker = context.serviceWorkers().find((item) => item.url().includes(id));
  await worker.evaluate(() => {
    const methods = { put: IDBObjectStore.prototype.put, add: IDBObjectStore.prototype.add };
    globalThis.restoreCaptureStore = () => Object.assign(IDBObjectStore.prototype, methods);
    for (const [method, original] of Object.entries(methods)) IDBObjectStore.prototype[method] = function (...args) {
      if (this.name === 'frames') throw new DOMException('Injected full disk', 'QuotaExceededError');
      return original.apply(this, args);
    };
  });
  await page.locator('#click').click();
  await pollPage(studio, async () => Boolean((await chrome.runtime.sendMessage({ type: 'GET_STATUS' })).storageError));
  const failed = await send('GET_STATUS');
  assert.equal(failed.stepCount, recovered.stepCount);
  await worker.evaluate(() => globalThis.restoreCaptureStore());
  const retried = await send('RETRY_RECORDING_SAVE');
  assert.equal(retried.ok, true, JSON.stringify(retried));
  assert.equal((await send('GET_STATUS')).stepCount, recovered.stepCount + 1);
  pass('a real IndexedDB write failure remains retryable without a phantom step');

  const rapid = await studio.evaluate(async (tabId) => {
    const [result] = await chrome.scripting.executeScript({ target: { tabId }, func: async () => {
      return Promise.all(Array.from({ length: 6 }, (_, index) => chrome.runtime.sendMessage({ type: 'RECORD_STEP', payload: {
        label: `Rapid ${index}`, pageUrl: location.href, viewport: { width: innerWidth, height: innerHeight }, nx: 0.5, ny: 0.5,
      } })));
    } });
    return result.result;
  }, activeTabId);
  assert.equal(rapid.filter((item) => item.ok).length, 6);
  const rapidState = await send('GET_STATUS');
  const project = (await send('GET_SESSION', { id: rapidState.sessionId })).session;
  assert.equal(project.steps.length, recovered.stepCount + 7);
  assert.equal(new Set(project.steps.map((step) => step.id)).size, project.steps.length);
  pass('rapid concurrent capture messages commit unique steps in order');

  await page.locator('#cross').click();
  await page.waitForURL(otherBase);
  await pollPage(studio, async () => !(await chrome.runtime.sendMessage({ type: 'GET_STATUS' })).recording);
  pass('cross-origin navigation revokes access and stops recording cleanly');
  const targetProject = (await send('GET_SESSION', { id: rapidState.sessionId })).session;
  const targetFrames = (await send('GET_SESSION_FRAMES', { id: targetProject.id })).frames;
  assert.equal((await send('QUEUE_RECORDING', { options: { resumeProjectId: targetProject.id,
    resumeBase: { revisionId: targetProject.revisionId, updatedAt: targetProject.updatedAt } } })).ok, true);
  const runningVersion = [...versions.values()].find((item) => item.scriptURL.includes(id) && item.runningStatus === 'running');
  await debug.send('ServiceWorker.stopWorker', { versionId: runningVersion.versionId });
  assert.equal((await send('GET_STATUS')).recordingIntent.sessionId, targetProject.id);
  pass('a queued continuation survives a real extension worker restart');
  const deniedContinuation = await send('START_RECORDING', { tabId: activeTabId });
  assert.equal(deniedContinuation.ok, false);
  assert.equal((await send('GET_STATUS')).recordingIntent.kind, 'continue');
  assert.deepEqual((await send('GET_SESSION', { id: targetProject.id })).session, targetProject);
  assert.deepEqual((await send('GET_SESSION_FRAMES', { id: targetProject.id })).frames, targetFrames);
  pass('continuation without a new activeTab gesture leaves the original and queued intent intact');
  await send('CANCEL_QUEUED_RECORDING');
  await page.bringToFront();
  await pressRecordingShortcut();
  await pollPage(studio, async () => (await chrome.runtime.sendMessage({ type: 'GET_STATUS' })).recording);
  const fresh = await send('GET_STATUS');
  assert.notEqual(fresh.sessionId, targetProject.id);
  assert.equal(fresh.baselineStepCount, 0);
  await send('STOP_RECORDING');
  pass('cancelling queued continuation restores normal gesture-started recording');
  const output = resolve(work, 'artifacts');
  mkdirSync(output, { recursive: true });
  writeFileSync(resolve(output, 'production-permissions.json'), `${JSON.stringify({ manifest, checks: results }, null, 2)}\n`);
  await debug.detach();
} finally {
  await context?.close();
  await Promise.all([new Promise((resolve) => server.close(resolve)), new Promise((resolve) => other.close(resolve))]);
}
