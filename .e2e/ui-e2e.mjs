import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { resolve, dirname, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { pollPage } from './poll.mjs';
import { buildExtension } from '../scripts/build-ext.mjs';
import { buildDesktopWeb } from '../scripts/build-desktop-web.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const output = resolve(root, 'output/playwright');
await mkdir(output, { recursive: true });
buildExtension();
buildDesktopWeb();
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png' };
const server = createServer(async (request, response) => {
  const path = resolve(root, '.' + new URL(request.url, 'http://localhost').pathname);
  if (!path.startsWith(root + sep)) { response.writeHead(403); response.end(); return; }
  try {
    const body = await readFile(path);
    response.writeHead(200, { 'content-type': types[extname(path)] || 'application/octet-stream' });
    response.end(body);
  } catch { response.writeHead(404); response.end(); }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/packages/studio/studio.html`);
  await page.locator('#load-sample-btn').waitFor({ state: 'visible' });
  await page.screenshot({ path: resolve(output, 'studio-welcome.png'), animations: 'disabled' });
  await page.locator('#load-sample-btn').click();
  await page.locator('#editor').waitFor({ state: 'visible' });
  const send = (type, extra = {}) => page.evaluate(async ([type, extra]) => {
    const { getPlatformAdapter } = await import('./adapter.js');
    return getPlatformAdapter().send(type, extra);
  }, [type, extra]);
  const sampleId = (await send('LIST_SESSIONS')).sessions[0].id;
  for (const theme of ['light', 'dark']) {
    await send('SET_SETTINGS', { patch: { theme, lang: 'zh' } });
    await page.reload();
    await page.locator('#editor').waitFor({ state: 'visible' });
    await page.screenshot({ path: resolve(output, `studio-showcase-${theme}.png`), animations: 'disabled' });
  }
  const libraryFixture = await page.evaluate(async () => {
    const { getPlatformAdapter } = await import('./adapter.js');
    const canvas = document.createElement('canvas'); canvas.width = 320; canvas.height = 200;
    const ctx = canvas.getContext('2d'); ctx.fillStyle = '#f5f5f7'; ctx.fillRect(0, 0, 320, 200);
    ctx.fillStyle = '#0066cc'; ctx.fillRect(0, 100, 320, 100);
    ctx.fillStyle = '#000'; ctx.fillText('private@example.com', 20, 50);
    return getPlatformAdapter().send('IMPORT_BUNDLE', { bundle: { format: 'clickdemo-bundle', version: 1,
      session: { title: 'Library tutorial', steps: [{ label: 'Keep caption', note: 'Keep note', durationMs: 2400, holdMs: 3500,
        viewport: { width: 320, height: 200 }, regions: [{ x: 0, y: 0, w: 1, h: .5, mode: 'solid' }] }] },
      frames: { f0: canvas.toDataURL('image/png') } } });
  });
  assert.equal(libraryFixture.ok, true);
  if (await page.locator('#sidebar').evaluate((node) => node.classList.contains('is-collapsed'))) await page.locator('#drawer-toggle-btn').click();
  await page.locator('#refresh-btn').click();
  await page.locator('#project-search').fill('LIBRARY tutorial');
  await pollPage(page, (id) => {
    const rows = document.querySelectorAll('#session-list .session-item');
    return rows.length === 1 && rows[0].dataset.sessionId === id;
  }, libraryFixture.session.id);
  assert.equal(await page.locator('#session-list .session-item').count(), 1);
  await page.locator('#session-list .session-item').click();
  await page.locator('#archive-project-btn').click();
  await pollPage(page, async (id) => {
    const { getPlatformAdapter } = await import('./adapter.js');
    return (await getPlatformAdapter().send('GET_SESSION', { id })).session.archivedAt;
  }, libraryFixture.session.id);
  const libraryUrl = new URL(page.url()); libraryUrl.search = `?session=${libraryFixture.session.id}`;
  await page.goto(libraryUrl.href);
  await page.locator('#editor').waitFor({ state: 'visible' });
  assert.equal(await page.locator('[data-library-view="archived"]').getAttribute('aria-pressed'), 'true');
  await page.locator('#archive-project-btn').click();
  await pollPage(page, async (id) => {
    const { getPlatformAdapter } = await import('./adapter.js');
    return !(await getPlatformAdapter().send('GET_SESSION', { id })).session.archivedAt;
  }, libraryFixture.session.id);
  await page.locator('#archive-project-btn').waitFor({ state: 'visible' });
  if (await page.locator('#sidebar').evaluate((node) => node.classList.contains('is-collapsed'))) await page.locator('#drawer-toggle-btn').click();
  await page.locator('#select-projects-btn').click();
  await page.locator('#library-select-all').check();
  const download = page.waitForEvent('download');
  await page.locator('#library-backup-btn').click();
  const zipFile = await download;
  const zipPath = resolve(output, 'library-backup.zip');
  await zipFile.saveAs(zipPath);
  const bytes = new Uint8Array(await readFile(zipPath));
  const data = new DataView(bytes.buffer);
  const entries = new Map();
  for (let offset = 0; data.getUint32(offset, true) === 0x04034b50;) {
    const length = data.getUint16(offset + 26, true);
    const size = data.getUint32(offset + 18, true);
    const name = new TextDecoder().decode(bytes.subarray(offset + 30, offset + 30 + length));
    entries.set(name, new TextDecoder().decode(bytes.subarray(offset + 30 + length, offset + 30 + length + size)));
    offset += 30 + length + size;
  }
  assert.equal(JSON.parse(entries.get('backup-index.json')).projects.length, 2);
  const [backupName, backupData] = [...entries].find(([name]) => name.includes('library-tutorial'));
  const backup = JSON.parse(backupData);
  assert.equal(backup.session.steps[0].regions[0].baked, true);
  const pixels = await page.evaluate(async (url) => {
    const image = new Image(); image.src = url; await image.decode();
    const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height;
    const ctx = canvas.getContext('2d'); ctx.drawImage(image, 0, 0);
    return [...ctx.getImageData(30, 30, 1, 1).data];
  }, Object.values(backup.frames)[0]);
  assert.ok(pixels[0] < 70 && pixels[1] < 70 && pixels[2] < 70, 'Backup pixels must contain the solid privacy mask');
  await page.locator('#import-input').setInputFiles({ name: backupName, mimeType: 'application/json', buffer: Buffer.from(backupData) });
  await page.locator('[data-project-action="copy"]').click();
  await page.locator('#project-dialog').waitFor({ state: 'hidden' });
  const rows = (await send('LIST_SESSIONS')).sessions;
  assert.equal(rows.length, 3);
  const originalFrames = (await send('GET_SESSION_FRAMES', { id: libraryFixture.session.id })).frames;
  await send('SAVE_FRAME', { sessionId: libraryFixture.session.id, stepId: 'unused_test_frame', dataUrl: Object.values(originalFrames)[0], width: 320, height: 200 });
  const beforeClean = (await send('STORAGE_USAGE')).usage.frames;
  if (await page.locator('#sidebar').evaluate((node) => node.classList.contains('is-collapsed'))) await page.locator('#drawer-toggle-btn').click();
  await page.locator('#library-cleanup-btn').click();
  await pollPage(page, async (count) => {
    const { getPlatformAdapter } = await import('./adapter.js');
    return (await getPlatformAdapter().send('STORAGE_USAGE')).usage.frames === count - 1;
  }, beforeClean);
  assert.deepEqual((await send('GET_SESSION_FRAMES', { id: libraryFixture.session.id })).frames, originalFrames);
  const target = (await send('GET_SESSION', { id: libraryFixture.session.id })).session;
  const source = await send('IMPORT_BUNDLE', { bundle: { format: 'clickdemo-bundle', version: 1,
    session: { title: 'Keep retake source', retakeTarget: { sessionId: target.id, stepId: target.steps[0].id,
      base: { revisionId: target.revisionId, updatedAt: target.updatedAt } }, steps: [target.steps[0]] }, frames: originalFrames } });
  const sourceUrl = new URL(page.url()); sourceUrl.search = `?session=${source.session.id}`;
  await page.goto(sourceUrl.href);
  await page.locator('#retake-apply-btn').click();
  await page.locator('#retake-keep-btn').click();
  await pollPage(page, async (id) => {
    const { getPlatformAdapter } = await import('./adapter.js');
    return !(await getPlatformAdapter().send('GET_SESSION', { id })).session.retakeTarget;
  }, source.session.id);
  assert.deepEqual((await send('GET_SESSION', { id: target.id })).session.steps, target.steps);
  assert.deepEqual((await send('GET_SESSION_FRAMES', { id: target.id })).frames, originalFrames);
  console.log('Project search, persisted archive/restore, safe bulk backups, reimport, orphan cleanup and keeping retake sources passed.');
  const sampleUrl = new URL(page.url()); sampleUrl.search = `?session=${sampleId}`;
  await page.goto(sampleUrl.href);
  await page.locator('#editor').waitFor({ state: 'visible' });
  for (const theme of ['light', 'dark']) {
    for (const lang of ['en', 'zh']) {
      await send('SET_SETTINGS', { patch: { theme, lang } });
      await page.reload();
      await page.locator('#editor').waitFor({ state: 'visible' });
      assert.equal(await page.locator('html').getAttribute('data-theme'), theme);
      const contrast = await page.locator('#export-html-btn').evaluate((button) => {
        const luminance = (color) => {
          const channels = color.match(/[\d.]+/g).slice(0, 3).map((n) => Number(n) / 255)
            .map((n) => n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4);
          return channels[0] * .2126 + channels[1] * .7152 + channels[2] * .0722;
        };
        const style = getComputedStyle(button);
        const a = luminance(style.color), b = luminance(style.backgroundColor);
        return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
      });
      assert.ok(contrast >= 4.5, `${theme} primary action must retain readable contrast`);
      await page.screenshot({ path: resolve(output, `studio-${theme}-${lang}.png`), animations: 'disabled' });
    }
  }
  for (const width of [1440, 1280, 1024, 768, 390]) {
    await page.setViewportSize({ width, height: 900 });
    if (await page.locator('#drawer-toggle-btn').getAttribute('aria-expanded') === 'true') await page.locator('#drawer-toggle-btn').click();
    for (const id of ['drawer-toggle-btn', 'new-demo-btn', 'export-html-btn', 'export-more-btn', 'import-btn', 'cmd-palette-btn', 'theme-btn', 'lang-btn']) {
      const hit = await page.locator('#' + id).evaluate((button) => {
        const r = button.getBoundingClientRect();
        return r.width >= 28 && r.height >= 28 && r.left >= 0 && r.right <= innerWidth
          && button.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      });
      assert.equal(hit, true, `${id} must remain reachable at ${width}px`);
    }
    await page.locator('#project-search').evaluate((node) => node.focus());
    assert.equal(await page.locator('#sidebar').evaluate((node) => node.contains(document.activeElement)), false, 'Collapsed library must not receive keyboard focus');
    await page.locator('#export-more-btn').click();
    const inside = await page.locator('#export-menu').evaluate((menu) => {
      const r = menu.getBoundingClientRect();
      return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight;
    });
    assert.equal(inside, true, `Export panel must fit the ${width}px viewport`);
    await page.locator('#export-more-btn').click();
    await page.locator('#drawer-toggle-btn').focus();
    await page.keyboard.press('Enter');
    if (width <= 1180) {
      assert.equal(await page.locator('#main-surface').evaluate((node) => node.inert), true);
      await page.keyboard.press('Escape');
      assert.equal(await page.locator('#drawer-toggle-btn').getAttribute('aria-expanded'), 'false');
      assert.equal(await page.locator('#drawer-toggle-btn').evaluate((node) => node === document.activeElement), true);
    } else {
      await page.locator('#drawer-close-btn').click();
    }
    await page.screenshot({ path: resolve(output, `studio-${width}.png`), fullPage: true, animations: 'disabled' });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.locator('[data-view-mode="blog"]').click();
  await page.locator('#blog-view').waitFor({ state: 'visible' });
  await page.screenshot({ path: resolve(output, 'studio-article.png'), animations: 'disabled' });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.locator('#guide-btn').click();
  const duration = await page.locator('#onboarding-dialog').evaluate((node) => parseFloat(getComputedStyle(node).animationDuration));
  assert.ok(duration <= .001, 'Reduced motion must disable the dialog entrance');
  await page.keyboard.press('Escape');
  const popup = await browser.newPage({ viewport: { width: 360, height: 620 } });
  popup.on('pageerror', (error) => errors.push(error.message));
  await popup.addInitScript(() => {
    const query = new URLSearchParams(location.search);
    const settings = { theme: query.get('theme'), lang: 'zh', autoRedact: true, captureFrames: true };
    window.__uiSettings = settings;
    window.chrome = {
      runtime: { sendMessage: async (message) => {
        if (message.type === 'GET_STATUS') return { ok: true, recording: query.get('recording') === '1', stepCount: 8, settings };
        if (message.type === 'SET_SETTINGS') { Object.assign(settings, message.patch); return { ok: true }; }
        return { ok: true, usage: { sessions: 4, frames: 8, bytes: 1048576 } };
      } },
      storage: { onChanged: { addListener() {} } },
    };
  });
  const hud = await browser.newPage({ viewport: { width: 424, height: 56 } });
  const selector = await browser.newPage({ viewport: { width: 1280, height: 820 } });
  for (const surface of [hud, selector]) {
    surface.on('pageerror', (error) => errors.push(error.message));
    await surface.addInitScript(() => {
      window.__TAURI__ = {
        core: { invoke: async (command) => {
          const query = new URLSearchParams(location.search);
          if (command === 'workspace_get_settings') return { ok: true, settings: { theme: query.get('theme'), lang: query.get('lang') || 'zh' } };
          if (command === 'desktop_list_capture_targets') return { ok: true, targets: { virtualScreen: { x: 0, y: 0, width: innerWidth, height: innerHeight }, windows: [], monitors: [] } };
          return { ok: true, snapshot: { stepCount: 8, initialStepCount: 0, paused: query.get('state') !== 'recording', canRetry: query.get('state') === 'failed' } };
        } }, event: { listen: async () => () => {}, emit: async () => {} },
      };
    });
  }
  for (const theme of ['light', 'dark']) {
    for (const recording of [0, 1]) {
      await popup.goto(`http://127.0.0.1:${server.address().port}/apps/extension/dist-unpacked/src/popup/popup.html?theme=${theme}&recording=${recording}`);
      await pollPage(popup, (theme) => document.documentElement.dataset.theme === theme, theme);
      await popup.locator('#auto-redact').uncheck();
      await pollPage(popup, () => window.__uiSettings.autoRedact === false);
      await popup.locator('#auto-redact').check();
      await pollPage(popup, () => window.__uiSettings.autoRedact === true);
      assert.equal(await popup.locator(recording ? '#stop-btn' : '#start-btn').isVisible(), true);
      await popup.screenshot({ path: resolve(output, `popup-${theme}-${recording ? 'recording' : 'idle'}.png`), fullPage: true, animations: 'disabled' });
    }
    for (const lang of ['en', 'zh']) {
      for (const state of ['recording', 'paused', 'failed']) {
        await hud.goto(`http://127.0.0.1:${server.address().port}/apps/desktop/dist-web/overlay/hud.html?theme=${theme}&lang=${lang}&state=${state}`);
        await pollPage(hud, (theme) => document.documentElement.dataset.theme === theme, theme);
        await hud.screenshot({ path: resolve(output, `hud-${theme}-${lang}-${state}.png`), animations: 'disabled' });
        for (const font of ['system', 'Arial, sans-serif']) {
          if (font !== 'system') await hud.locator('html').evaluate((node, family) => node.style.setProperty('--font-ui', family), font);
          const bounds = await hud.locator('#capsule').evaluate((node) => {
            const r = node.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: innerWidth, height: innerHeight };
          });
          assert.ok(bounds.left >= 0 && bounds.top >= 0 && bounds.right <= bounds.width && bounds.bottom <= bounds.height,
            `${lang} ${state} controls must fit the native window with ${font}: ${JSON.stringify(bounds)}`);
        }
      }
    }
    await selector.goto(`http://127.0.0.1:${server.address().port}/apps/desktop/dist-web/overlay/selector.html?theme=${theme}`);
    await pollPage(selector, (theme) => document.documentElement.dataset.theme === theme, theme);
    await selector.locator('[data-mode="region"]').click();
    await selector.mouse.move(220, 210); await selector.mouse.down();
    await selector.mouse.move(1000, 660); await selector.mouse.up();
    await selector.locator('#region-actions').waitFor({ state: 'visible' });
    assert.equal(await selector.locator('[data-mode="region"]').getAttribute('aria-pressed'), 'true');
    await selector.screenshot({ path: resolve(output, `selector-${theme}.png`), animations: 'disabled' });
  }
  assert.deepEqual(errors, []);
  console.log('Light/dark and English/Chinese appearance, action contrast, keyboard drawers, export bounds, article view and reduced motion passed from 390 to 1440px.');
  console.log('Built popup and native overlay appearance previews passed; actual permissions and Windows recording are covered by their integration suites.');
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
}
