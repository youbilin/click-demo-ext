import assert from 'node:assert/strict';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { chromium } from 'playwright';
import { chromiumPath } from '../packages/engine/browser.mjs';
import { buildExtension } from '../scripts/build-ext.mjs';
import { startBridge } from '../packages/engine/bridge/index.mjs';
import { readProject, readProjectFrames } from '../packages/engine/workspace.mjs';
import { createSession } from '../packages/core/model.js';
import { pollPage } from './poll.mjs';

const temp = mkdtempSync(join(tmpdir(), 'clickvideo-bridge-e2e-'));
const fixture = join(temp, 'extension');
cpSync(buildExtension(), fixture, { recursive: true });
const manifest = JSON.parse(readFileSync(join(fixture, 'manifest.json'), 'utf8'));
manifest.host_permissions = ['<all_urls>']; // Test-only activeTab gesture and capture grant.
writeFileSync(join(fixture, 'manifest.json'), JSON.stringify(manifest));
const site = createServer((req, res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.end('<!doctype html><title>Typing test</title><style>body{font:18px system-ui;padding:80px}input{display:block;margin:20px;padding:12px}</style><label>Workspace<input id="typing"></label><label>Name<input id="ime"></label>');
});
site.listen(0, '127.0.0.1'); await once(site, 'listening');
const base = `http://127.0.0.1:${site.address().port}/`;
let ctx, bridge;
try {
  bridge = await startBridge({ port: 0, configDir: join(temp, 'config'), workspaceDir: join(temp, 'workspace') });
  bridge.server.on('request', (req, res) => {
    res.on('finish', () => console.log(`bridge ${req.method} ${req.url} origin=${req.headers.origin || '(absent)'} status=${res.statusCode}`));
  });
  ctx = await chromium.launchPersistentContext(join(temp, 'profile'), {
    executablePath: chromiumPath(process.env.CHROME_PATH),
    headless: false, args: [`--disable-extensions-except=${fixture}`, `--load-extension=${fixture}`, '--no-first-run'],
    viewport: { width: 1280, height: 800 },
  });
  let [sw] = ctx.serviceWorkers(); sw ||= await ctx.waitForEvent('serviceworker');
  const extId = sw.url().split('/')[2];
  const popup = await ctx.newPage();
  await popup.goto(`chrome-extension://${extId}/src/popup/popup.html`);
  const page = await ctx.newPage(); await page.goto(base); await page.bringToFront();
  for (let iteration = 0; iteration < 3; iteration++) {
    await page.goto(base); await page.bringToFront();
    const started = await popup.evaluate(async (url) => {
      const tab = (await chrome.tabs.query({})).find((item) => item.url?.startsWith(url));
      return chrome.runtime.sendMessage({ type: 'START_RECORDING', tabId: tab.id });
    }, base);
    assert.equal(started.ok, true, JSON.stringify(started));
    await page.fill('#typing', 'acme-stduio'); await page.waitForTimeout(700);
    await page.click('#ime');
    await page.evaluate(() => {
      const field = document.querySelector('#ime');
      field.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      field.value = 'candidate-only';
      field.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true }));
      field.value = '中文工作室';
      field.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: field.value }));
      field.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: false }));
    });
    await page.waitForTimeout(650);
    await popup.evaluate(() => chrome.runtime.sendMessage({ type: 'STOP_RECORDING' }));
    const recorded = await popup.evaluate(async (id) => ({
      session: (await chrome.runtime.sendMessage({ type: 'GET_SESSION', id })).session,
      frames: (await chrome.runtime.sendMessage({ type: 'GET_SESSION_FRAMES', id })).frames,
    }), started.sessionId);
    const inputs = recorded.session.steps.filter((step) => step.input);
    assert.equal(inputs.length, 2);
    assert.equal(inputs[1].input.typedText, '中文工作室');
    assert.ok(inputs.every((step) => recorded.frames[`${step.id}:after`]), JSON.stringify({ inputs, keys: Object.keys(recorded.frames) }));
    console.log(`PASS input finalization ${iteration + 1}`);
  }
  await popup.bringToFront();
  await popup.click('#mode-presenter-btn');
  await pollPage(popup, () => !document.querySelector('#presenter-bar').hidden);
  await popup.click('#mode-smart-btn');
  await pollPage(popup, () => document.querySelector('#presenter-bar').hidden);
  await popup.click('#theme-btn');
  await pollPage(popup, () => ['dark', 'light'].includes(document.documentElement.dataset.theme));
  console.log('PASS popup 2.0 mode segmented control and theme toggle');
  // Verify Dynamic Island HUD pause/resume, manual result capture, and undo during live recording.
  await page.goto(base); await page.bringToFront();
  const hudStart = await popup.evaluate(async (url) => {
    const tab = (await chrome.tabs.query({})).find((item) => item.url?.startsWith(url));
    return chrome.runtime.sendMessage({ type: 'START_RECORDING', tabId: tab.id });
  }, base);
  assert.equal(hudStart.ok, true);
  await pollPage(page, () => Boolean(document.querySelector('[data-clickdemo-overlay]')?.shadowRoot?.querySelector('.cd-pill')));
  const pausedRes = await popup.evaluate(() => chrome.runtime.sendMessage({ type: 'PAUSE_RECORDING' }));
  assert.equal(pausedRes.paused, true);
  await page.click('#typing');
  await page.waitForTimeout(300);
  const statusPaused = await popup.evaluate(() => chrome.runtime.sendMessage({ type: 'GET_STATUS' }));
  assert.equal(statusPaused.stepCount, 0, 'clicks while paused must not record steps');
  const resumedRes = await popup.evaluate(() => chrome.runtime.sendMessage({ type: 'RESUME_RECORDING' }));
  assert.equal(resumedRes.paused, false);
  const resultRes = await popup.evaluate(() => chrome.runtime.sendMessage({ type: 'CAPTURE_RESULT_STEP', payload: { label: 'Overview beat', viewport: { width: 1280, height: 800 } } }));
  assert.equal(resultRes.ok, true);
  assert.equal(resultRes.stepCount, 1);
  const undoRes = await popup.evaluate(() => chrome.runtime.sendMessage({ type: 'UNDO_LAST_STEP' }));
  assert.equal(undoRes.ok, true);
  assert.equal(undoRes.stepCount, 0);
  await popup.evaluate(() => chrome.runtime.sendMessage({ type: 'STOP_RECORDING' }));
  console.log('PASS Dynamic Island HUD pause/resume, manual result capture and undo');
  await popup.bringToFront();
  await popup.click('#pair-desktop-btn');
  await popup.fill('#desktop-pair-code', bridge.pairingCode);
  await popup.click('#desktop-pair-submit');
  await pollPage(popup, () => document.querySelector('#desktop-status').dataset.connected === 'true');
  console.log('PASS extension pairing and authenticated health');
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas'); canvas.width = 800; canvas.height = 500;
    const c = canvas.getContext('2d'); c.fillStyle = '#ffffff'; c.fillRect(0, 0, 800, 500);
    c.fillStyle = '#1e293b'; c.font = '32px sans-serif'; c.fillText('Workspace: Studio', 80, 100);
    return canvas.toDataURL('image/png');
  });
  const session = createSession({ projectId: 'extension_push_test', title: 'Bridge project', recordingState: 'stopped',
    steps: [{ id: 'typing_step', frameId: 'before', afterFrameId: 'after', kind: 'input', captureStatus: 'ready',
      input: { typedText: 'Studio', renderMode: 'micro-clip', microFrames: [{ timeMs: 200, src: 'sample' }] } }],
  });
  const imported = await popup.evaluate((bundle) => chrome.runtime.sendMessage({ type: 'IMPORT_BUNDLE', bundle }),
    { session, frames: { typing_step: png, 'typing_step:after': png, 'typing_step:micro:0': png } });
  assert.equal(imported.ok, true, JSON.stringify(imported));
  await popup.reload();
  await pollPage(popup, () => Array.from(document.querySelectorAll('#recent-recordings .recent-recording')).some((row) => row.textContent.includes('Bridge project')));
  const row = popup.locator('.recent-recording').filter({ hasText: 'Bridge project' });
  await row.locator('button').last().click();
  await pollPage(popup, () => /已发送|Sent to desktop/.test(document.querySelector('#hint').textContent), undefined, { timeout: 60000 });
  const info = readProject(bridge.projectPath(imported.session.projectId));
  const frames = readProjectFrames(info);
  assert.equal(info.project.steps[0].input.typedText, 'Studio');
  assert.ok(info.project.tracks.visual[0].frame.after);
  const stepId = info.project.steps[0].id;
  assert.deepEqual(Object.keys(frames).sort(), [stepId, `${stepId}:after`, `${stepId}:micro:0`]);
  assert.ok(readFileSync(join(info.projectDir, 'project.json'), 'utf8').includes('Studio'));
  console.log('PASS popup push preserves input and before/after/micro assets in project.json');
} finally {
  await ctx?.close(); await bridge?.close(); await new Promise((resolve) => site.close(resolve));
  rmSync(temp, { recursive: true, force: true });
}
