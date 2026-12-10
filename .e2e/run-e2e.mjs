/**
 * Browser end-to-end test — the part `node --test` cannot reach.
 *
 * It loads the unpacked extension into a real Chromium, records a flow on a local
 * page that contains a fake e-mail and a fake Stripe key, then asserts the things
 * that only break at runtime:
 *
 *   1. the click hotspot lands where the user clicked (DPR geometry)
 *   2. the PII inside input values is found (text-node walks miss them)
 *   3. the blur actually rewrites the pixels (text variance collapses)
 *   4. every export (HTML / embed / GIF / MP4) produces a playable artifact
 *   5. the exported HTML contains no PII and makes zero network requests
 *
 * The shipped manifest is activeTab-only, which cannot be scripted without a user
 * gesture, so the harness copies the extension to `.e2e/fixture` and adds
 * `host_permissions` for the test only. `scripts/check.mjs` keeps the real manifest
 * honest, and CI asserts the zip still has no host permissions.
 *
 * Usage:
 *   npm i -D playwright && npx playwright install chromium
 *   node .e2e/run-e2e.mjs
 */

import { chromium } from 'playwright';
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildExtension } from '../scripts/build-ext.mjs';
import { pollPage } from './poll.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const WORK = resolve(ROOT, '.e2e');
const FIXTURE = resolve(WORK, 'fixture');
const ARTIFACTS = resolve(WORK, 'artifacts');
const PROFILE = resolve(WORK, 'profile');

const results = [];
let failures = 0;

function check(name, condition, detail = '') {
  const ok = Boolean(condition);
  results.push({ name, ok, detail });
  if (!ok) {
    failures += 1;
    console.error(`✖ ${name}${detail ? ` — ${detail}` : ''}`);
  } else {
    console.log(`✔ ${name}${detail ? ` — ${detail}` : ''}`);
  }
  return ok;
}

/* ------------------------------ test fixture ------------------------------ */

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>Acme Billing</title>
<style>
 body{margin:0;font-family:ui-sans-serif,system-ui;background:#f6f8fb;color:#0f172a}
 header{display:flex;align-items:center;justify-content:space-between;padding:16px 28px;background:#fff;border-bottom:1px solid #e2e8f0}
 nav a{margin-right:18px;color:#475569;text-decoration:none;font-size:14px}
 main{max-width:820px;margin:40px auto;background:#fff;border:1px solid #e2e8f0;border-radius:14px;padding:28px}
 h1{font-size:22px;margin:0 0 6px} p.lead{color:#64748b;margin:0 0 24px;font-size:14px}
 label{display:block;font-size:12px;color:#475569;margin:14px 0 6px}
 input{width:100%;padding:9px 11px;border:1px solid #cbd5e1;border-radius:8px;font-size:14px;box-sizing:border-box}
 button{margin-top:22px;background:#0ea5e9;color:#fff;border:0;border-radius:9px;padding:10px 18px;font-weight:650}
</style></head><body>
<header><strong>Acme</strong><nav><a href="#">Dashboard</a><a href="#">Billing</a><a href="#">Team</a></nav></header>
<main>
  <h1>Invite a teammate</h1>
  <p class="lead">They will get access to the workspace you pick.</p>
  <label>Email address</label>
  <input id="email" type="email" value="alice@acme.dev" autocomplete="email" />
  <label>Stripe secret key</label>
  <input id="key" type="text" value="sk_live_51H8xQ2eZvKYlo2Cabc123" />
  <button id="send">Send invite</button>
</main>
</body></html>`;

function prepareFixture() {
  rmSync(FIXTURE, { recursive: true, force: true });
  const unpacked = buildExtension();
  cpSync(unpacked, FIXTURE, { recursive: true });
  const manifest = JSON.parse(readFileSync(resolve(FIXTURE, 'manifest.json'), 'utf8'));
  manifest.name += ' (e2e)';
  manifest.host_permissions = ['<all_urls>'];
  writeFileSync(resolve(FIXTURE, 'manifest.json'), JSON.stringify(manifest, null, 2));
}

/* --------------------------------- runner --------------------------------- */

prepareFixture();
rmSync(ARTIFACTS, { recursive: true, force: true });
mkdirSync(ARTIFACTS, { recursive: true });
rmSync(PROFILE, { recursive: true, force: true });

const server = createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(PAGE);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}/`;

/**
 * Prefers the Chromium that ships with Playwright, then falls back to a stable
 * Chrome install. Set `CHROME_PATH` to override. Extensions need a headed browser,
 * so this test is skipped on machines without a display.
 */
function resolveChromium() {
  const candidates = [
    process.env.CHROME_PATH,
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    process.env.LOCALAPPDATA && resolve(process.env.LOCALAPPDATA, 'ms-playwright'),
    process.env.HOME && resolve(process.env.HOME, '.cache/ms-playwright'),
    process.env.HOME && resolve(process.env.HOME, 'Library/Caches/ms-playwright'),
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  ].filter(Boolean);

  for (const root of candidates) {
    if (!existsSync(root)) continue;
    // A direct executable path (Chrome / Edge / CHROME_PATH).
    if (root.endsWith('.exe') || root.endsWith('/chrome') || root.endsWith('/chromium') || root.endsWith('/chromium-browser')) {
      return root;
    }
    // A Playwright browser cache: pick the newest chromium build that has a binary.
    try {
      const builds = readdirSync(root)
        .filter((name) => name.startsWith('chromium-'))
        .sort()
        .reverse();
      for (const build of builds) {
        for (const rel of ['chrome-linux/chrome', 'chrome-linux64/chrome', 'chrome-mac/Chromium.app/Contents/MacOS/Chromium', 'chrome-win64/chrome.exe', 'chrome-win/chrome.exe']) {
          const exe = resolve(root, build, rel);
          if (existsSync(exe)) return exe;
        }
      }
    } catch {
      /* not a directory */
    }
  }
  return undefined; // let Playwright use its own default
}

const executablePath = resolveChromium();
if (executablePath) console.log(`chromium: ${executablePath}`);

const ctx = await chromium.launchPersistentContext(PROFILE, {
  headless: false,
  ...(executablePath ? { executablePath } : {}),
  args: [
    `--disable-extensions-except=${FIXTURE}`,
    `--load-extension=${FIXTURE}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--force-device-scale-factor=1.5',
  ],
  viewport: { width: 1280, height: 800 },
  acceptDownloads: true,
});

let [sw] = ctx.serviceWorkers();
if (!sw) sw = await ctx.waitForEvent('serviceworker', { timeout: 30000 });
const extId = sw.url().split('/')[2];
check('extension loads and registers a service worker', Boolean(extId), extId);

const errors = [];
const page = await ctx.newPage();
await page.goto(base, { waitUntil: 'networkidle' });
await page.bringToFront();

const studio = await ctx.newPage();
studio.on('pageerror', (e) => errors.push(`studio: ${e.message}`));
await studio.goto(`chrome-extension://${extId}/src/studio/studio.html`, { waitUntil: 'load' });
await page.bringToFront();

const domBefore = await page.evaluate(() => {
  const r = (id) => document.getElementById(id).getBoundingClientRect();
  const e = r('email');
  return { innerW: innerWidth, innerH: innerHeight, dpr: devicePixelRatio, email: { left: e.left, top: e.top, w: e.width, h: e.height } };
});

const started = await studio.evaluate(async (b) => {
  const tabs = await chrome.tabs.query({});
  const tab = tabs.find((t) => t.url && t.url.startsWith(b));
  return chrome.runtime.sendMessage({ type: 'START_RECORDING', tabId: tab.id });
}, base);
check('START_RECORDING succeeds', started?.ok, JSON.stringify(started));

await page.click('#email');
await page.waitForTimeout(700);
await page.click('#send');
await page.waitForTimeout(1000);
const stopped = await studio.evaluate(() => chrome.runtime.sendMessage({ type: 'STOP_RECORDING' }));
check('STOP_RECORDING captures steps', stopped?.stepCount >= 2, `stepCount=${stopped?.stepCount}`);

const session = await studio.evaluate(async () => {
  const list = await chrome.runtime.sendMessage({ type: 'LIST_SESSIONS' });
  const detail = await chrome.runtime.sendMessage({ type: 'GET_SESSION', id: list.sessions[0].id });
  const frames = await chrome.runtime.sendMessage({ type: 'GET_SESSION_FRAMES', id: list.sessions[0].id });
  return { session: detail.session, frameIds: Object.keys(frames.frames) };
});
check('every step has a captured frame', session.session.steps.every((step) => session.frameIds.includes(step.id)), `${session.frameIds.length} assets / ${session.session.steps.length} steps`);

/* ------------------------- 1. DPR / hotspot geometry ----------------------- */

const firstStep = session.session.steps[0];
const frameW = session.session.viewport.width;
const frameH = session.session.viewport.height;
check(
  'click hotspot is normalized against the captured frame, not innerHeight',
  Math.abs(firstStep.ny - firstStep.y / (frameH * (domBefore.innerH / domBefore.innerH))) < 0.05,
  `ny=${firstStep.ny} y=${firstStep.y} frameH=${frameH}`,
);
if (Math.abs(domBefore.innerH - frameH) > 2) {
  check(
    'a viewport/frame height mismatch is corrected',
    Math.abs(firstStep.ny - firstStep.y / frameH) < 0.01,
    `innerH=${domBefore.innerH} frameH=${frameH} ny=${firstStep.ny} expected=${(firstStep.y / frameH).toFixed(5)}`,
  );
}

/* --------------------------- 2. PII detection ----------------------------- */

const regionsOnStep = session.session.steps[0].regions || [];
check('input values are scanned for PII (text-node walks miss them)', regionsOnStep.length >= 1, `regions=${regionsOnStep.length}`);
check(
  'the auto-redaction regions are normalised inside the frame',
  regionsOnStep.every((r) => r.x >= 0 && r.y >= 0 && r.x + r.w <= 1.0001 && r.y + r.h <= 1.0001),
  JSON.stringify(regionsOnStep.map((r) => [r.x, r.y, r.w, r.h])),
);

/* ------------------------ 3. blur actually redacts ------------------------ */

const redaction = await studio.evaluate(async () => {
  const mod = await import('../core/pii-redactor.js');
  const list = await chrome.runtime.sendMessage({ type: 'LIST_SESSIONS' });
  const detail = await chrome.runtime.sendMessage({ type: 'GET_SESSION', id: list.sessions[0].id });
  const frames = await chrome.runtime.sendMessage({ type: 'GET_SESSION_FRAMES', id: list.sessions[0].id });
  const step = detail.session.steps[0];

  const img = new Image();
  await new Promise((r) => { img.onload = r; img.src = frames.frames[step.id]; });
  const W = img.naturalWidth;
  const H = img.naturalHeight;
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const c = cv.getContext('2d', { willReadFrequently: true });
  c.drawImage(img, 0, 0);

  const before = c.getImageData(0, 0, W, H);

  // Row contrast inside each auto-redacted region on the *stored* frame itself:
  // unredacted text leaves >180 contrast; capture-time destructive blur leaves <45.
  const contrast = step.regions.map((r) => {
    const rect = { left: Math.round(r.x * W), top: Math.round(r.y * H), width: Math.max(1, Math.round(r.w * W)), height: Math.max(1, Math.round(r.h * H)) };
    let worst = 0;
    const inset = Math.min(8, Math.floor(rect.height / 4));
    for (let y = rect.top + inset; y < rect.top + rect.height - inset; y += 1) {
      let min = 255;
      let max = 0;
      for (let x = rect.left + inset; x < rect.left + rect.width - inset; x += 1) {
        const v = before.data[(y * W + x) * 4];
        if (v < min) min = v;
        if (v > max) max = v;
      }
      worst = Math.max(worst, max - min);
    }
    return { beforeContrast: worst, ...rect };
  });

  // Also verify manual redaction over a non-redacted UI element (the `#send` button)
  // rewrites >50% of its pixels destructively.
  const sendStep = detail.session.steps[1] || step;
  const r = sendStep.rect;
  const vp = sendStep.viewport || { width: 1280, height: 800 };
  const manualRegions = r
    ? [{ x: r.left / vp.width, y: r.top / vp.height, w: r.width / vp.width, h: r.height / vp.height, mode: 'pixelate' }]
    : [{ x: 0.18, y: 0.43, w: 0.08, h: 0.045, mode: 'pixelate' }];
  const working = { data: new Uint8ClampedArray(before.data), width: W, height: H };
  mod.applyRedactions(working, manualRegions, {});
  const after = new ImageData(working.data, W, H);
  const report = mod.redactionCoverage(before, after, manualRegions);

  return { report, contrast };
});
check(
  'capture-time auto-redaction destroys text edges in the stored frame',
  redaction.contrast.length >= 1 && redaction.contrast.every((c) => c.beforeContrast < 60),
  JSON.stringify(redaction.contrast.map((c) => c.beforeContrast)),
);
check('destructive manual redaction rewrites the covered pixels', redaction.report.ratio > 0.5, `ratio=${redaction.report.ratio.toFixed(3)}`);

/* ------------------------------ 4. exports -------------------------------- */

// Recording happened with the Studio already open, so reload it to pick the session
// up the same way a real user's next visit would.
await studio.reload({ waitUntil: 'load' });
await studio.waitForTimeout(2800);
const editorReady = await studio.evaluate(() => !document.getElementById('editor')?.hidden);
check('studio opens the recorded session', editorReady);
await studio.locator('#play-btn').click();
await studio.waitForFunction(() => document.querySelector('#step-counter')?.textContent.startsWith('2 /'), null, { timeout: 10000 });
await studio.locator('#play-btn').click();
check('Studio playback reaches the adjacent preloaded step', true);

const workflowBefore = await studio.evaluate(async (id) => (await chrome.runtime.sendMessage({ type: 'GET_SESSION', id })).session, session.session.id);
await studio.locator('#guide-btn').click();
await studio.locator('#onboarding-dialog [data-workflow="tutorial"]').click();
await pollPage(studio, async () => (await chrome.runtime.sendMessage({ type: 'GET_SETTINGS' })).settings.workflowPreset === 'tutorial');
await studio.locator('#workflow-apply-btn').click();
await studio.locator('#onboarding-dialog').waitFor({ state: 'hidden' });
const workflowAfter = await studio.evaluate(async (id) => (await chrome.runtime.sendMessage({ type: 'GET_SESSION', id })).session, session.session.id);
check('guided workflow changes presentation while retaining step content, audio and timing',
  workflowAfter.workflowPreset === 'tutorial' && workflowAfter.director.pacing.preset === 'tutorial-calm'
  && JSON.stringify(workflowAfter.steps) === JSON.stringify(workflowBefore.steps));
await studio.locator('#undo-btn').click();
await pollPage(studio, async ({ id, preset }) => (await chrome.runtime.sendMessage({ type: 'GET_SESSION', id })).session.workflowPreset === preset,
  { id: session.session.id, preset: workflowBefore.workflowPreset });
check('workflow application can be undone', true);
await studio.locator('#guide-btn').click();
await studio.locator('#onboarding-dialog [data-workflow="product"]').click();
await pollPage(studio, async () => (await chrome.runtime.sendMessage({ type: 'GET_SETTINGS' })).settings.workflowPreset === 'product');
await studio.locator('#guide-close-btn').click();
await studio.reload({ waitUntil: 'load' });
await studio.locator('#guide-btn').click();
check('dismissed guide reopens with the saved recording workflow',
  await studio.locator('#onboarding-dialog [data-workflow="product"]').getAttribute('aria-pressed') === 'true');
await studio.locator('#guide-close-btn').click();

const autosave = await studio.evaluate(async (id) => {
  const send = chrome.runtime.sendMessage.bind(chrome.runtime);
  const title = document.querySelector('#demo-title');
  let started;
  const saving = new Promise((resolve) => { started = resolve; });
  let release;
  let held = false;
  chrome.runtime.sendMessage = async (message, ...args) => {
    if (message.type === 'COMMIT_PROJECT' && !held) {
      held = true;
      const pending = send(message, ...args);
      await new Promise((resolve) => { release = resolve; started(); });
      return pending;
    }
    return send(message, ...args);
  };
  const edit = (value) => {
    title.value = value;
    title.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const original = title.value;
  try {
    edit('Older title');
    title.dispatchEvent(new Event('blur'));
    await saving;
    edit('Newer title');
    release();
    for (let attempt = 0; attempt < 30; attempt += 1) {
      const detail = await send({ type: 'GET_SESSION', id });
      if (detail.session.title === 'Newer title') return true;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return false;
  } finally {
    chrome.runtime.sendMessage = send;
    edit(original);
    title.dispatchEvent(new Event('blur'));
  }
}, session.session.id);
check('a delayed save response preserves edits made after it started', autosave);

async function downloadVia(clicker, filename) {
  const pending = studio.waitForEvent('download', { timeout: 180000 });
  await clicker();
  const dl = await pending.catch(async (error) => {
    const detail = await studio.locator('.toast').allTextContents().catch(() => []);
    throw new Error(`Could not download ${filename}: ${detail.join(' ')}`, { cause: error });
  });
  const path = resolve(ARTIFACTS, filename);
  await dl.saveAs(path);
  return path;
}

const repairFixture = await studio.evaluate(async (originalId) => {
  const { session } = await chrome.runtime.sendMessage({ type: 'GET_SESSION', id: originalId });
  return chrome.runtime.sendMessage({ type: 'IMPORT_BUNDLE', bundle: { format: 'clickdemo-bundle', version: 1,
    session: { title: 'Missing screenshot fixture', steps: [{ ...session.steps[0], frameId: null, captureStatus: 'missing', captureError: 'Unavailable' }] }, frames: {} } });
}, session.session.id);
await studio.goto(`chrome-extension://${extId}/src/studio/studio.html?session=${repairFixture.session.id}`, { waitUntil: 'load' });
await studio.locator('#repair-issues-btn').waitFor({ state: 'visible' });
await studio.locator('#repair-issues-btn').click();
check('missing screenshots appear in the repair list', await studio.locator('[data-repair-step]').count() === 1);
await studio.locator('[data-repair-step]').click();
const replacementImage = await studio.evaluate(() => {
  const canvas = document.createElement('canvas'); canvas.width = 640; canvas.height = 400;
  const ctx = canvas.getContext('2d'); ctx.fillStyle = '#f5f5f7'; ctx.fillRect(0, 0, 640, 400);
  ctx.fillStyle = '#0066cc'; ctx.fillRect(100, 100, 300, 120);
  return canvas.toDataURL('image/png');
});
const replacementFile = { name: 'Replacement.png', mimeType: 'image/png', buffer: Buffer.from(replacementImage.split(',')[1], 'base64') };
await studio.locator('#frame-upload-input').setInputFiles(replacementFile);
const repaired = await pollPage(studio, async (id) => {
  const { session } = await chrome.runtime.sendMessage({ type: 'GET_SESSION', id });
  return session?.steps[0].captureStatus === 'ready' && session.steps[0].frameId && session;
}, repairFixture.session.id);
check('uploaded repair clears missing status and preserves text, audio and timing',
  repaired.steps[0].captureError === '' && repaired.steps[0].label === repairFixture.session.steps[0].label
  && repaired.steps[0].durationMs === repairFixture.session.steps[0].durationMs
  && JSON.stringify(repaired.steps[0].audio) === JSON.stringify(repairFixture.session.steps[0].audio));
const repairedPath = await downloadVia(() => studio.click('#export-html-btn'), 'repaired.html');
check('a repaired project exports with its replacement screenshot', readFileSync(repairedPath, 'utf8').includes('data:image/webp'));
await studio.locator('#undo-btn').click();
await pollPage(studio, async (id) => (await chrome.runtime.sendMessage({ type: 'GET_SESSION', id })).session.steps[0].captureStatus === 'missing', repairFixture.session.id);
await studio.locator('#redo-btn').click();
await pollPage(studio, async (id) => (await chrome.runtime.sendMessage({ type: 'GET_SESSION', id })).session.steps[0].captureStatus === 'ready', repairFixture.session.id);
await studio.reload({ waitUntil: 'load' });
await studio.locator('#stage-empty').waitFor({ state: 'hidden' });
check('repair undo, redo and reload retain the correct screenshot', true);

// Continue an existing project through the Studio handoff; its earlier steps and
// screenshots must remain identical, including a continuation with no new clicks.
const sendRecording = (type, extra = {}) => studio.evaluate(([type, extra]) => chrome.runtime.sendMessage({ type, ...extra }), [type, extra]);
const originalContinuation = (await sendRecording('GET_SESSION', { id: repairFixture.session.id })).session;
const continuationPixels = (await sendRecording('GET_SESSION_FRAMES', { id: originalContinuation.id })).frames;
const recordingTabId = await studio.evaluate(async (url) => (await chrome.tabs.query({})).find((tab) => tab.url?.startsWith(url)).id, base);
await studio.locator('#continue-recording-btn').click();
await studio.locator('#recording-handoff').waitFor({ state: 'visible' });
check('Studio queues continuation with an explicit target-page gesture handoff', (await sendRecording('GET_STATUS')).recordingIntent.kind === 'continue');
await studio.locator('#handoff-ready').click();
await page.bringToFront();
const continuedStart = await sendRecording('START_RECORDING', { tabId: recordingTabId });
check('continuation retains project identity and its original step baseline', continuedStart.ok && continuedStart.sessionId === originalContinuation.id && continuedStart.baselineStepCount === originalContinuation.steps.length);
await page.locator('#send').click();
await pollPage(studio, async (count) => (await chrome.runtime.sendMessage({ type: 'GET_STATUS' })).stepCount > count, originalContinuation.steps.length);
await sendRecording('STOP_RECORDING');
await pollPage(studio, async () => document.querySelector('#retake-step-btn')?.disabled === false);
const continuedProject = (await sendRecording('GET_SESSION', { id: originalContinuation.id })).session;
check('continuation preserves all prior captions, audio, timing and screenshot pixels',
  JSON.stringify(continuedProject.steps.slice(0, originalContinuation.steps.length)) === JSON.stringify(originalContinuation.steps)
  && (await sendRecording('GET_SESSION_FRAMES', { id: originalContinuation.id })).frames[originalContinuation.steps[0].id] === continuationPixels[originalContinuation.steps[0].id]);
await studio.locator('#continue-recording-btn').click();
await studio.locator('#handoff-ready').click();
await sendRecording('START_RECORDING', { tabId: recordingTabId });
await sendRecording('STOP_RECORDING');
check('an empty continuation keeps every existing step', JSON.stringify((await sendRecording('GET_SESSION', { id: originalContinuation.id })).session.steps) === JSON.stringify(continuedProject.steps));

await studio.goto(`chrome-extension://${extId}/src/studio/studio.html?session=${originalContinuation.id}`, { waitUntil: 'load' });
await studio.locator('.step-item').first().click();
await studio.locator('#retake-step-btn').click();
await studio.locator('#recording-handoff').waitFor({ state: 'visible' });
await studio.locator('#handoff-ready').click();
await page.bringToFront();
const retakeStart = await sendRecording('START_RECORDING', { tabId: recordingTabId });
check('retake captures into an independent source project', retakeStart.ok && retakeStart.sessionId !== originalContinuation.id);
await page.locator('#email').click();
await pollPage(studio, async () => (await chrome.runtime.sendMessage({ type: 'GET_STATUS' })).stepCount > 0);
await sendRecording('STOP_RECORDING');
await studio.locator('#retake-dialog').waitFor({ state: 'visible' });
await studio.locator('[data-retake-source-step]').first().click();
await studio.locator('#retake-dialog').waitFor({ state: 'hidden' });
const retakenProject = (await sendRecording('GET_SESSION', { id: originalContinuation.id })).session;
const retakenPixels = (await sendRecording('GET_SESSION_FRAMES', { id: originalContinuation.id })).frames;
check('partial retake changes only the selected capture and preserves editorial fields',
  retakenPixels[originalContinuation.steps[0].id] !== continuationPixels[originalContinuation.steps[0].id]
  && ['id', 'originId', 'label', 'note', 'durationMs', 'holdMs', 'audio', 'annotations'].every((key) => JSON.stringify(retakenProject.steps[0][key]) === JSON.stringify(continuedProject.steps[0][key]))
  && JSON.stringify(retakenProject.steps.slice(1)) === JSON.stringify(continuedProject.steps.slice(1)));
await pollPage(studio, async (id) => (await chrome.runtime.sendMessage({ type: 'GET_SESSION', id })).session.retakeTarget.applied, retakeStart.sessionId);
check('the retake source remains saved with its applied status', true);

// Cancelling the gesture handoff clears intent, so the next normal recording is new.
await studio.locator('#continue-recording-btn').click();
await studio.locator('#handoff-cancel').click();
check('cancelling the handoff clears queued continuation', !(await sendRecording('GET_STATUS')).recordingIntent);
await page.bringToFront();
const freshStart = await sendRecording('START_RECORDING', { tabId: recordingTabId });
check('a subsequent normal recording gets a fresh project after cancellation', freshStart.ok && freshStart.sessionId !== originalContinuation.id && freshStart.baselineStepCount === 0);
await sendRecording('STOP_RECORDING');

await studio.goto(`chrome-extension://${extId}/src/studio/studio.html?session=${session.session.id}`, { waitUntil: 'load' });
await studio.locator('#editor').waitFor({ state: 'visible' });
await studio.locator('.step-item').first().click();
const oldPixels = await studio.evaluate(async (id) => (await chrome.runtime.sendMessage({ type: 'GET_SESSION_FRAMES', id })).frames, session.session.id);
await studio.locator('#frame-upload-input').setInputFiles(replacementFile);
await pollPage(studio, async ({ id, stepId, old }) => (await chrome.runtime.sendMessage({ type: 'GET_SESSION_FRAMES', id })).frames[stepId] !== old,
  { id: session.session.id, stepId: session.session.steps[0].id, old: oldPixels[session.session.steps[0].id] });
await studio.locator('#undo-btn').click();
await pollPage(studio, async ({ id, stepId, old }) => (await chrome.runtime.sendMessage({ type: 'GET_SESSION_FRAMES', id })).frames[stepId] === old,
  { id: session.session.id, stepId: session.session.steps[0].id, old: oldPixels[session.session.steps[0].id] });
check('replacement undo restores the original image bytes', true);

const htmlPath = await downloadVia(() => studio.click('#export-html-btn'), 'demo.html');
const html = readFileSync(htmlPath, 'utf8');
check('HTML export inlines its frames', html.includes('data:image/webp'));
check('HTML export leaks no e-mail', !html.includes('alice@acme.dev') && !html.includes('owner@acme.dev'));
check('HTML export leaks no API key', !/sk_live_/.test(html));
check('HTML export references no remote resource', !/<(script|link|img)[^>]+src="https?:/i.test(html) && !html.includes('@import'));

await studio.click('#export-more-btn');
await studio.waitForTimeout(150);
const gifPath = await downloadVia(() => studio.click('[data-export="gif"]'), 'demo.gif');
const gif = readFileSync(gifPath);
check('GIF export is a real GIF89a', gif.subarray(0, 6).toString('ascii') === 'GIF89a', `${gif.length} bytes`);

await studio.click('#export-more-btn');
await studio.waitForTimeout(150);
const audioCapability = await studio.evaluate(async () => {
  const module = await import('./../core/mp4-muxer.js');
  const config = { codec: 'mp4a.40.2', sampleRate: 48000, numberOfChannels: 1, bitrate: 128000 };
  const supported = typeof AudioEncoder !== 'undefined' && typeof AudioData !== 'undefined'
    && (await AudioEncoder.isConfigSupported(config)).supported;
  let code;
  try {
    await module.prepareTimelineAudio({ totalMs: 1000, scenes: [{ id: 'bad-audio', kind: 'click', startMs: 0, audio: { dataUrl: 'data:audio/wav;base64,aW52YWxpZA==' } }] });
  } catch (error) { code = error.code; }
  return { supported, code };
});
check('audio preflight reports unreadable clips or unsupported audio before video encoding',
  audioCapability.code === (audioCapability.supported ? 'audioClipFailed' : 'audioUnsupported'));
if (!audioCapability.supported) await studio.locator('#export-audio').uncheck();
const mp4Path = await downloadVia(() => studio.click('[data-export="mp4"]'), 'demo.mp4');
const mp4 = readFileSync(mp4Path);
check('MP4 export starts with an ftyp box', mp4.subarray(4, 8).toString('ascii') === 'ftyp', `${mp4.length} bytes`);
check('MP4 contains the explicitly requested audio track', mp4.includes(Buffer.from('soun')) === Boolean(audioCapability.supported));

await studio.click('#export-more-btn');
const bundlePath = await downloadVia(() => studio.click('[data-export="bundle"]'), 'browser.clickdemo.json');
const bundle = JSON.parse(readFileSync(bundlePath, 'utf8'));
check('project bundle includes every captured frame', Object.keys(bundle.frames).length === session.frameIds.length);
check('project bundle carries a portable revision', bundle.projectHistory === 1 && Boolean(bundle.session.revisionId));

await studio.locator('#step-note').fill('Browser-edited subtitle');
await studio.locator('#demo-title').focus();
await studio.click('#export-more-btn');
const branchPath = await downloadVia(() => studio.click('[data-export="bundle"]'), 'browser-edited.clickdemo.json');
const branch = JSON.parse(readFileSync(branchPath, 'utf8'));
check('browser edit descends from the shared revision', branch.session.ancestors.includes(bundle.session.revisionId));

await studio.locator('#import-input').setInputFiles(process.env.CLICKVIDEO_E2E_IMPORT || bundlePath);
const incoming = JSON.parse(readFileSync(process.env.CLICKVIDEO_E2E_IMPORT || bundlePath, 'utf8'));
if (!process.env.CLICKVIDEO_E2E_IMPORT) {
  await studio.locator('[data-project-action="open-local"]').waitFor();
  check('the earlier transfer can be opened or copied from its import preview',
    await studio.locator('[data-project-action="open-local"]').isVisible());
  await studio.locator('[data-project-action="copy"]').click();
} else {
  await studio.locator('[data-project-action="import"]').click();
}
const importedId = await pollPage(studio, async ({ originalId, title }) => {
  const result = await chrome.runtime.sendMessage({ type: 'LIST_SESSIONS' });
  return result.sessions.find((row) => row.id !== originalId && row.title === title)?.id;
}, { originalId: bundle.session.id, title: incoming.session.title });
const imported = await studio.evaluate(async (id) => {
  const [detail, frames] = await Promise.all([
    chrome.runtime.sendMessage({ type: 'GET_SESSION', id }),
    chrome.runtime.sendMessage({ type: 'GET_SESSION_FRAMES', id }),
  ]);
  return { session: detail.session, frames: frames.frames };
}, importedId);
check('extension imports project frames without changing their bytes',
  JSON.stringify(Object.values(imported.frames).sort()) === JSON.stringify(Object.values(incoming.frames).sort()));
check('extension imports project editing data',
  JSON.stringify(imported.session.steps.map((step) => [step.label, step.note, step.annotations]))
    === JSON.stringify(incoming.session.steps.map((step) => [step.label, step.note, step.annotations])));

await studio.locator('#project-dialog').waitFor({ state: 'hidden' });
await studio.locator('.session-item[aria-current="true"]').first().waitFor();
if (process.env.CLICKVIDEO_E2E_IMPORT) {
  check('Windows steps retain their source in Chromium', imported.session.steps.some((step) => step.source === 'desktop'));
  const original = studio.locator(`.session-item[data-session-id="${bundle.session.id}"]`);
  if (await studio.locator('#sidebar').evaluate((sidebar) => sidebar.classList.contains('is-collapsed'))) await studio.locator('#drawer-toggle-btn').click();
  await original.click();
  await studio.locator('#project-append-btn').click();
  await studio.locator(`.project-row[data-session-id="${importedId}"] [data-project-action="append-local"]`).click();
  await pollPage(studio, async ({ id, n }) => {
    const { session } = await chrome.runtime.sendMessage({ type: 'GET_SESSION', id });
    return session?.steps.length === n && session.steps.at(-1).source === 'desktop';
  }, { id: bundle.session.id, n: bundle.session.steps.length + incoming.session.steps.length });
  check('extension combines its recording and the Windows recording', true);
}

await studio.locator('#project-dialog').waitFor({ state: 'hidden' });
await studio.click('#export-more-btn');
await studio.locator('#export-theme').selectOption('light');
await studio.locator('#export-preset').selectOption('compact');
await studio.locator('[data-export="presets"]').click();
await studio.locator('#export-preset-name').fill('Documentation');
await studio.locator('.preset-form button[type="submit"]').click();
await studio.locator('[data-deliverable-action="preset-apply"]').waitFor();
await studio.locator('#deliverables-close').click();
await studio.reload({ waitUntil: 'load' });
await studio.locator('#export-more-btn').click();
await studio.locator('[data-export="presets"]').click();
await studio.locator('[data-deliverable-action="preset-apply"]').click();
await studio.locator('#deliverables-dialog').waitFor({ state: 'hidden' });
check('brand preset survives a reload and restores the export options',
  await studio.locator('#export-theme').inputValue() === 'light' && await studio.locator('#export-preset').inputValue() === 'compact');
await studio.locator('#export-more-btn').click();
// A reload resets the export panel. Choose a silent batch on platforms without AAC.
if (!audioCapability.supported) await studio.locator('#export-audio').uncheck();
await studio.locator('[data-export="batch"]').click();
const zipPath = await downloadVia(() => studio.locator('[data-deliverable-action="batch-create"]').click(), 'deliverables.zip');
const zip = readFileSync(zipPath);
const entries = new Map();
for (let offset = 0; zip.readUInt32LE(offset) === 0x04034b50;) {
  const size = zip.readUInt32LE(offset + 18);
  const nameLength = zip.readUInt16LE(offset + 26);
  const start = offset + 30 + nameLength;
  entries.set(zip.toString('utf8', offset + 30, start), zip.subarray(start, start + size));
  offset = start + size;
}
const findEntry = (extension) => [...entries].find(([name]) => name.endsWith(extension))?.[1];
const markdown = findEntry('.md')?.toString();
check('batch ZIP contains interactive HTML, a valid MP4, and Markdown with all its linked images',
  findEntry('.html')?.toString().includes('data:image/webp')
  && findEntry('.mp4')?.subarray(4, 8).toString() === 'ftyp'
  && markdown?.includes('./assets/')
  && [...markdown.matchAll(/\.\/(assets\/[^)]+)/g)].every((match) => entries.has(match[1])));

await page.bringToFront();
await studio.evaluate(async (b) => {
  const tab = (await chrome.tabs.query({})).find((item) => item.url?.startsWith(b));
  await chrome.runtime.sendMessage({ type: 'START_RECORDING', tabId: tab.id });
}, base);
const queuedStep = await studio.evaluate(async (b) => {
  const tab = (await chrome.tabs.query({})).find((item) => item.url?.startsWith(b));
  await chrome.tabs.update(tab.id, { active: true });
  const [{ result }] = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: () => {
      globalThis.queuedClick = new Promise((resolve) => {
        setTimeout(() => resolve(chrome.runtime.sendMessage({
          type: 'RECORD_STEP',
          payload: { pageUrl: location.href, label: 'Queued from hidden tab', viewport: { width: innerWidth, height: innerHeight } },
        })), 250);
      });
      return true;
    },
  });
  const [studio] = (await chrome.tabs.query({})).filter((item) => item.url?.includes('/studio/studio.html'));
  await chrome.tabs.update(studio.id, { active: true });
  const [response] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => globalThis.queuedClick });
  return result && response.result;
}, base);
const closed = await studio.evaluate(() => chrome.runtime.sendMessage({ type: 'STOP_RECORDING' }));
check('queued step cannot capture the tab the user switched to', queuedStep.ok && queuedStep.frameId === null, JSON.stringify(queuedStep));
check('stopping drains previously queued steps', closed.ok && closed.stepCount === 1);

/* --------------------------- 5. player playback --------------------------- */

const player = await ctx.newPage();
const network = [];
player.on('request', (r) => network.push(r.url()));
await player.goto(`file://${htmlPath.replaceAll('\\', '/')}`, { waitUntil: 'load' });
await player.waitForTimeout(1200);

const firstFrame = await player.evaluate(() => document.querySelector('.cd-counter')?.textContent);
const hotspotVisible = await player.evaluate(() => document.querySelector('[data-cd="hotspot"]')?.classList.contains('is-visible'));
check('player renders a visible clickable hotspot', hotspotVisible);
await player.click('[data-cd="hotspot"]');
await player.waitForTimeout(1200);
const secondFrame = await player.evaluate(() => document.querySelector('.cd-counter')?.textContent);
check('player advances by clicking the hotspot', firstFrame?.startsWith('1 /') && secondFrame?.startsWith('2 /'), `${firstFrame} → ${secondFrame}`);
await player.keyboard.press('ArrowLeft');
await player.waitForTimeout(800);
const backFrame = await player.evaluate(() => document.querySelector('.cd-counter')?.textContent);
check('player navigates back with the keyboard', backFrame?.startsWith('1 /'), `${secondFrame} → ${backFrame}`);
check('player makes zero network requests', network.filter((u) => !u.startsWith('file:')).length === 0, network.slice(0, 3).join(', '));

if (process.env.CLICKVIDEO_E2E_LONG_EXPORT === '1') {
  const longBundle = await studio.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 1920;
    canvas.height = 1080;
    const context = canvas.getContext('2d');
    const steps = [];
    const frames = {};
    for (let i = 0; i < 40; i += 1) {
      const id = `fixture-${i}`;
      context.fillStyle = `hsl(${i * 9} 60% 30%)`;
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.fillStyle = 'white';
      context.font = '96px sans-serif';
      context.fillText(`Step ${i + 1}`, 100, 200);
      steps.push({ id, durationMs: 200, holdMs: 400, viewport: { width: 1920, height: 1080 } });
      frames[id] = canvas.toDataURL('image/webp');
    }
    return chrome.runtime.sendMessage({
      type: 'IMPORT_BUNDLE',
      bundle: { format: 'clickdemo-bundle', version: 1, session: { title: '40-step export', steps, viewport: { width: 1920, height: 1080 } }, frames },
    });
  });
  await studio.goto(`chrome-extension://${extId}/src/studio/studio.html?session=${longBundle.session.id}`);
  await studio.locator('#demo-title').waitFor();
  const benchmark = {};
  for (const format of ['gif', 'mp4']) {
    const peak = { jsHeap: 0 };
    const cdp = await ctx.newCDPSession(studio);
    await cdp.send('Performance.enable');
    const poll = setInterval(async () => {
      const result = await cdp.send('Performance.getMetrics').catch(() => null);
      peak.jsHeap = Math.max(peak.jsHeap, result?.metrics.find((metric) => metric.name === 'JSHeapUsedSize')?.value || 0);
    }, 250);
    await studio.click('#export-more-btn');
    if (!audioCapability.supported) await studio.locator('#export-audio').uncheck();
    const start = performance.now();
    const path = await downloadVia(() => studio.click(`[data-export="${format}"]`), `40-steps.${format}`);
    clearInterval(poll);
    await cdp.detach();
    benchmark[format] = {
      durationMs: Math.round(performance.now() - start),
      peakJsHeapMiB: Math.round(peak.jsHeap / 1024 ** 2),
      bytes: readFileSync(path).length,
    };
  }
  await studio.click('#export-more-btn');
  await studio.click('[data-export="mp4"]');
  await studio.locator('#progress').waitFor();
  benchmark.cancelMs = await studio.evaluate(() => new Promise((resolve) => {
    const progress = document.querySelector('#progress');
    const start = performance.now();
    const observer = new MutationObserver(() => {
      if (!progress.hidden) return;
      observer.disconnect();
      resolve(Math.round(performance.now() - start));
    });
    observer.observe(progress, { attributes: true, attributeFilter: ['hidden'] });
    document.querySelector('#progress-cancel').click();
  }));
  writeFileSync(resolve(ARTIFACTS, 'long-export.json'), JSON.stringify(benchmark, null, 2));
  console.log('40-step 1080p source benchmark', JSON.stringify(benchmark));
}

/* -------------------------------- verdict -------------------------------- */

await page.goto(base);
await page.evaluate(() => {
  const container = document.createElement('div');
  container.innerHTML = '<label for="typing">Workspace</label><input id="typing" placeholder="Workspace" /><label for="ime">Name</label><input id="ime" /><button id="finish-typing">Done</button>';
  document.querySelector('main').prepend(container);
});
await page.bringToFront();
const typingStarted = await studio.evaluate(async (url) => {
  const tab = (await chrome.tabs.query({})).find((item) => item.url?.startsWith(url));
  return chrome.runtime.sendMessage({ type: 'START_RECORDING', tabId: tab.id });
}, base);
await page.fill('#typing', 'acme-stduio');
await page.waitForTimeout(700);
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
await studio.evaluate(() => chrome.runtime.sendMessage({ type: 'STOP_RECORDING' }));
const typingRecorded = await studio.evaluate(async (id) => ({
  session: (await chrome.runtime.sendMessage({ type: 'GET_SESSION', id })).session,
  frames: (await chrome.runtime.sendMessage({ type: 'GET_SESSION_FRAMES', id })).frames,
}), typingStarted.sessionId);
const inputs = typingRecorded.session.steps.filter((step) => step.input);
check('typing records focus and text once per field', inputs.length === 2, `${inputs.length} input steps`);
check('IME records confirmed text and excludes composition candidates', inputs.some((step) => step.input.typedText === '中文工作室') && !JSON.stringify(typingRecorded.session).includes('candidate-only'));
check('stopping finalizes the focused input with its after-frame', inputs.every((step) => typingRecorded.frames[`${step.id}:after`]));
await studio.goto(`chrome-extension://${extId}/src/studio/studio.html?session=${typingStarted.sessionId}`);
await studio.locator('#step-input-text').waitFor({ state: 'visible' });
await studio.fill('#step-input-text', 'acme-studio');
await studio.locator('#step-input-text').blur();
await pollPage(studio, async (id) => {
  const result = await chrome.runtime.sendMessage({ type: 'GET_SESSION', id });
  return result.session?.steps[0]?.input?.typedText === 'acme-studio';
}, typingStarted.sessionId);
const corrected = await studio.evaluate(async (id) => (await chrome.runtime.sendMessage({ type: 'GET_SESSION', id })).session.steps[0].input, typingStarted.sessionId);
check('Studio edits persist corrected typing and retain undo support', corrected.edited && corrected.typedText === 'acme-studio');
await studio.screenshot({ path: resolve(ARTIFACTS, 'typing-studio.png') });
const typingHtml = await downloadVia(() => studio.click('#export-html-btn'), 'typing.html');
await player.goto(`file://${typingHtml.replaceAll('\\', '/')}`, { waitUntil: 'load' });
await player.waitForTimeout(2800);
const typingPlayer = await player.evaluate(() => {
  const data = JSON.parse(document.querySelector('#clickdemo-data').textContent);
  const canvas = document.querySelector('.cd-typing');
  const region = data.scenes[0].nRect;
  const pixels = canvas.getContext('2d').getImageData(Math.floor(region.x * canvas.width), Math.floor(region.y * canvas.height), Math.max(1, Math.floor(region.w * canvas.width)), Math.max(1, Math.floor(region.h * canvas.height))).data;
  return { text: data.scenes[0].input.typedText, after: Boolean(data.frames['f0:after']), painted: pixels.some((value, i) => i % 4 === 3 && value > 0) };
});
check('single-file HTML renders corrected typing with its after-frame', typingPlayer.text === 'acme-studio' && typingPlayer.after && typingPlayer.painted);
await player.screenshot({ path: resolve(ARTIFACTS, 'typing-player.png') });

check('no uncaught page errors', errors.length === 0, errors.join(' | '));

writeFileSync(resolve(ARTIFACTS, 'report.json'), JSON.stringify({ results, session: session.session }, null, 2));

await ctx.close();
server.close();

console.log('');
const passed = results.filter((r) => r.ok).length;
console.log(`${passed}/${results.length} browser checks passed.`);
if (failures) process.exitCode = 1;
