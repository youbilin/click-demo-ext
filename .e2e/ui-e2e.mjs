import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { resolve, dirname, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { pollPage } from './poll.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const output = resolve(root, 'output/playwright');
await mkdir(output, { recursive: true });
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
  await page.locator('#load-sample-btn').click();
  await page.locator('#editor').waitFor({ state: 'visible' });
  const send = (type, extra = {}) => page.evaluate(async ([type, extra]) => {
    const { getPlatformAdapter } = await import('./adapter.js');
    return getPlatformAdapter().send(type, extra);
  }, [type, extra]);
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
  for (const width of [1440, 1280, 1024]) {
    await page.setViewportSize({ width, height: 900 });
    await page.locator('#drawer-toggle-btn').click();
    await page.locator('#drawer-toggle-btn').click();
    const hit = await page.locator('#drawer-toggle-btn').evaluate((button) => {
      const rect = button.getBoundingClientRect();
      return button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
    });
    assert.equal(hit, true, `Project control must remain reachable at ${width}px`);
  }
  assert.deepEqual(errors, []);
  console.log('Responsive toolbar controls passed at 1440, 1280 and 1024px.');
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
}
