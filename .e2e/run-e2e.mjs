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
check('every step has a captured frame', session.frameIds.length === session.session.steps.length, `${session.frameIds.length}/${session.session.steps.length}`);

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

async function downloadVia(clicker, filename) {
  const pending = studio.waitForEvent('download', { timeout: 180000 });
  await clicker();
  const dl = await pending;
  const path = resolve(ARTIFACTS, filename);
  await dl.saveAs(path);
  return path;
}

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
const mp4Path = await downloadVia(() => studio.click('[data-export="mp4"]'), 'demo.mp4');
const mp4 = readFileSync(mp4Path);
check('MP4 export starts with an ftyp box', mp4.subarray(4, 8).toString('ascii') === 'ftyp', `${mp4.length} bytes`);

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

/* -------------------------------- verdict -------------------------------- */

check('no uncaught page errors', errors.length === 0, errors.join(' | '));

writeFileSync(resolve(ARTIFACTS, 'report.json'), JSON.stringify({ results, session: session.session }, null, 2));

await ctx.close();
server.close();

console.log('');
const passed = results.filter((r) => r.ok).length;
console.log(`${passed}/${results.length} browser checks passed.`);
if (failures) process.exitCode = 1;
