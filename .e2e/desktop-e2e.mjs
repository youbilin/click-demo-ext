import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile, readdir, rename, unlink } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { stepFrameAssets } from '../packages/core/frame-assets.js';

if (process.platform !== 'win32') throw new Error('Desktop E2E requires Windows');
const root = new URL('../', import.meta.url);
const exe = process.env.CLICKVIDEO_E2E_EXECUTABLE || fileURLToPath(new URL('apps/desktop/src-tauri/target/release/clickdemo-desktop.exe', root));
const dir = await mkdtemp(join(tmpdir(), 'clickvideo-e2e-'));
const fixtureReady = join(dir, 'fixture-ready.json');
const bundlePath = join(dir, 'desktop-round-trip.clickdemo.json');
const outputPath = process.env.CLICKVIDEO_E2E_OUTPUT || bundlePath;
const uiOutput = fileURLToPath(new URL('output/playwright/', root));
await mkdir(uiOutput, { recursive: true });
const fixtureSource = `
Add-Type -AssemblyName System.Windows.Forms,System.Drawing
$form = New-Object Windows.Forms.Form
$form.Text = 'ClickVideo E2E Capture'
$form.StartPosition = 'CenterScreen'
$form.Width = 620
$form.Height = 270
$form.TopMost = $true
$form.BackColor = [Drawing.Color]::White
$label = New-Object Windows.Forms.Label
$label.Text = '192.168.12.34'
$label.Font = New-Object Drawing.Font('Arial', 28)
$label.SetBounds(24, 40, 530, 80)
$form.Controls.Add($label)
$form.Add_Shown({
  $form.Activate()
  $rect = @{x=$form.Left; y=$form.Top; width=$form.Width; height=$form.Height; hwnd=$form.Handle.ToInt64(); pid=$PID}
  $rect | ConvertTo-Json -Compress | Set-Content -Encoding Ascii -LiteralPath $env:CLICKVIDEO_FIXTURE_READY
})
[void]$form.ShowDialog()
`;

async function getDebugPort() {
  const requested = Number(process.env.CLICKVIDEO_E2E_DEBUG_PORT || 0);
  const server = createServer();
  await new Promise((resolve, reject) => server.once('error', reject).listen(requested, '127.0.0.1', resolve));
  const { port } = server.address();
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return port;
}

const port = await getDebugPort();
const target = spawn('powershell.exe', [
  '-NoProfile', '-STA', '-EncodedCommand', Buffer.from(fixtureSource, 'utf16le').toString('base64'),
], {
  env: { ...process.env, CLICKVIDEO_FIXTURE_READY: fixtureReady },
  stdio: ['ignore', 'inherit', 'inherit'],
});
const app = spawn(exe, [], {
  stdio: ['ignore', 'inherit', 'inherit'],
  env: {
    ...process.env,
    CLICKVIDEO_DATA_DIR: dir,
    CLICKVIDEO_DESKTOP_UI: 'lite',
    WEBVIEW2_USER_DATA_FOLDER: join(dir, 'webview'),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`,
  },
});

function killTree(child) {
  if (child.pid && child.exitCode === null) {
    try { execFileSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); }
    catch { child.kill(); }
  }
}

async function waitFor(label, probe, timeout = 25_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await probe();
    if (value) return value;
    await delay(150);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

let browser;
try {
  const endpoint = `http://127.0.0.1:${port}`;
  await waitFor(`WebView2 on ${endpoint}`, async () => {
    if (app.exitCode !== null) throw new Error(`Desktop executable exited with ${app.exitCode}`);
    const response = await fetch(`${endpoint}/json/version`, { signal: AbortSignal.timeout(600) }).catch(() => null);
    return response?.ok;
  }, 60_000);
  browser = await chromium.connectOverCDP(endpoint);
  const studio = await waitFor('Studio page', () => browser.contexts()[0]?.pages().find((page) => page.url().includes('/studio/studio.html')));
  const errors = [];
  studio.on('pageerror', (error) => errors.push(error.message));
  const invoke = (cmd, args = {}) => studio.evaluate(([command, payload]) => window.__TAURI__.core.invoke(command, payload), [cmd, args]);
  const inlineScriptBlocked = await studio.evaluate(() => {
    const script = document.createElement('script');
    script.textContent = 'window.__CSP_PROBE__ = true';
    document.body.append(script);
    script.remove();
    return window.__CSP_PROBE__ !== true;
  });
  assert.equal(inlineScriptBlocked, true, 'CSP must block untrusted inline scripts');
  const snapshot = async () => (await invoke('desktop_get_recording_status')).snapshot;
  assert.equal((await invoke('workspace_set_settings', { patch: { theme: 'light', lang: 'en' } })).ok, true);
  await studio.reload();
  await studio.locator('#load-sample-btn').waitFor({ state: 'visible' });
  await waitFor('saved native appearance', () => studio.locator('html').getAttribute('data-theme').then((theme) => theme === 'light'));
  await studio.screenshot({ path: join(uiOutput, 'desktop-welcome-light.png'), animations: 'disabled' });
  const captureWindow = await waitFor('fixture window', async () => {
    if (target.exitCode !== null) throw new Error(`Capture fixture exited with ${target.exitCode}`);
    const ready = await readFile(fixtureReady, 'utf8').catch(() => null);
    if (!ready) return null;
    const { targets } = await invoke('desktop_list_capture_targets');
    return targets.windows.find((window) => window.title === 'ClickVideo E2E Capture');
  });
  const { x, y, width, height, hwnd, pid } = captureWindow;
  await studio.locator('#guide-btn').click();
  await studio.locator('#onboarding-dialog [data-workflow="tutorial"]').click();
  await waitFor('desktop recording preset', async () => (await invoke('workspace_get_settings')).settings.workflowPreset === 'tutorial');
  await studio.locator('#guide-close-btn').click();
  const result = await invoke('desktop_confirm_capture_target', {
    target: { mode: 'window', hwnd, pid, title: 'ClickVideo E2E Capture', appName: 'Fixture', rect: { x, y, width, height } },
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  const hud = await waitFor('recording HUD', () => browser.contexts()[0]?.pages().find((page) => page.url().includes('/overlay/hud.html')));
  await waitFor('HUD theme', () => hud.locator('html').getAttribute('data-theme').then((theme) => theme === 'light'));
  assert.equal(await hud.locator('#capsule').evaluate((node) => {
    const r = node.getBoundingClientRect(); return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight;
  }), true, 'Actual HUD controls must fit the native window');
  await hud.screenshot({ path: join(uiOutput, 'desktop-hud-light.png'), animations: 'disabled' });
  const denied = await hud.evaluate(async () => {
    try { await window.__TAURI__.core.invoke('workspace_clear'); return ''; }
    catch (error) { return String(error); }
  });
  assert.match(denied, /not allowed|denied|permission/i, 'HUD must not be able to erase workspace projects');
  for (const count of [1, 2]) {
    assert.equal((await invoke('desktop_capture_result_step')).ok, true);
    await waitFor(`${count} recorded frame(s)`, async () => (await snapshot())?.stepCount === count);
  }
  assert.equal((await invoke('desktop_undo_last_step')).ok, true);
  await waitFor('undo', async () => (await snapshot())?.stepCount === 1);
  const stopped = await invoke('desktop_stop_recording');
  assert.equal(stopped.snapshot?.stepCount, 1, JSON.stringify(stopped));
  const id = stopped.snapshot.sessionId;
  const styled = (await invoke('workspace_get_session', { id })).session;
  assert.equal(styled.workflowPreset, 'tutorial');
  assert.equal(styled.director.pacing.preset, 'tutorial-calm');
  const step = await waitFor('desktop OCR', async () => {
    const current = (await invoke('workspace_get_session', { id })).session?.steps[0];
    return current?.ocrStatus !== 'pending' ? current : null;
  });
  assert.equal(step.ocrStatus, 'done');
  assert.ok(step.regions.some((region) => region.baked && region.piiTypes.includes('ip')), JSON.stringify(step.piiTypes));
  assert.equal(Object.keys((await invoke('workspace_get_session_frames', { id })).frames).length, 1);

  const beforeRepair = (await invoke('workspace_get_session_frames', { id })).frames[step.id];
  const repairImage = await studio.evaluate(() => {
    const canvas = document.createElement('canvas'); canvas.width = 640; canvas.height = 400;
    const ctx = canvas.getContext('2d'); ctx.fillStyle = '#f5f5f7'; ctx.fillRect(0, 0, 640, 400);
    ctx.fillStyle = '#0066cc'; ctx.fillRect(100, 100, 300, 120);
    return canvas.toDataURL('image/png');
  });
  await studio.locator('#frame-upload-input').setInputFiles({ name: 'Replacement.png', mimeType: 'image/png', buffer: Buffer.from(repairImage.split(',')[1], 'base64') });
  await waitFor('atomic native screenshot replacement', async () => (await invoke('workspace_get_session_frames', { id })).frames[step.id] !== beforeRepair);
  const repairedStep = (await invoke('workspace_get_session', { id })).session.steps[0];
  assert.equal(repairedStep.id, step.id);
  assert.equal(repairedStep.captureStatus, 'ready');
  await studio.locator('#undo-btn').click();
  await waitFor('native replacement undo restores pixels', async () => (await invoke('workspace_get_session_frames', { id })).frames[step.id] === beforeRepair);

  // Exercise the real export controller while replacing the native save dialog.
  await studio.evaluate(() => {
    const adapter = globalThis.__CLICKDEMO_ADAPTER__;
    adapter.saveFile = async (filename, contents) => {
      globalThis.__exportedFile = { filename, contents: typeof contents === 'string' ? contents : await contents.text() };
      return { ok: true };
    };
  });
  await studio.locator('#export-more-btn').click();
  await studio.locator('[data-export="bundle"]').click();
  const exported = await waitFor('desktop project export', () => studio.evaluate(() => globalThis.__exportedFile));
  assert.ok(exported.filename.endsWith('.clickdemo.json'));
  const bundle = JSON.parse(exported.contents);
  assert.equal(bundle.session.steps.length, 1);
  assert.match(Object.values(bundle.frames)[0], /^data:image\/webp;base64,/);
  await writeFile(bundlePath, exported.contents);
  if (outputPath !== bundlePath) {
    await mkdir(dirname(outputPath), { recursive: true });
    await writeFile(outputPath, exported.contents);
  }

  const extensionBundle = process.argv[2] || bundlePath;
  const expected = JSON.parse(await readFile(extensionBundle, 'utf8'));
  await studio.locator('#import-input').setInputFiles(extensionBundle);
  if (process.argv[2]) await studio.locator('[data-project-action="import"]').click();
  else await studio.locator('[data-project-action="copy"]').click();
  let browserId;
  await waitFor('imported project', async () => {
    const list = await invoke('workspace_list_sessions');
    const item = list.sessions?.find((session) => session.id !== id && session.title === expected.session.title);
    if (!item) return false;
    browserId = item.id;
    const [{ frames }, { session }] = await Promise.all([
      invoke('workspace_get_session_frames', { id: item.id }),
      invoke('workspace_get_session', { id: item.id }),
    ]);
    const editingFields = (steps) => steps.map(({ label, note, viewport }) => [label, note, viewport.width, viewport.height]);
    return JSON.stringify(Object.values(frames).sort()) === JSON.stringify(Object.values(expected.frames).sort())
      && JSON.stringify(editingFields(session.steps)) === JSON.stringify(editingFields(expected.session.steps));
  });

  if (process.argv[2]) {
    await studio.locator('#project-dialog').waitFor({ state: 'hidden' });
    if (await studio.locator('#sidebar').evaluate((sidebar) => sidebar.classList.contains('is-collapsed'))) await studio.locator('#drawer-toggle-btn').click();
    await studio.locator('.session-item').filter({ hasText: expected.session.title }).click();
    const history = async () => (await invoke('workspace_list_project_versions', { id: browserId })).versions;
    const project = async () => (await invoke('workspace_get_session', { id: browserId })).session;
    const initialId = (await project()).steps[0].originId;
    await studio.locator('.step-item[data-index="0"] button[title="Move later"]').click();
    const desktopBranch = await waitFor('desktop reorder', async () => {
      const session = await project();
      return session.steps[1]?.originId === initialId ? session : null;
    });

    const editedPath = join(dirname(extensionBundle), 'browser-edited.clickdemo.json');
    const edited = JSON.parse(await readFile(editedPath, 'utf8'));
    await studio.locator('#import-input').setInputFiles(editedPath);
    await studio.locator('[data-project-action="keep"]').click();
    const saved = await waitFor('preserved browser version', async () =>
      (await history()).find((row) => row.revisionId === edited.session.revisionId));
    assert.equal((await project()).revisionId, desktopBranch.revisionId);

    await studio.locator('#project-history-btn').click();
    await studio.locator(`[data-revision="${saved.revisionId}"] [data-project-action="restore"]`).click();
    await waitFor('restored browser edit', async () => {
      const session = await project();
      return session.steps[0].originId === initialId && session.steps.some((step) => step.note === 'Browser-edited subtitle');
    });
    assert.ok((await history()).some((row) => row.revisionId === desktopBranch.revisionId));
    await studio.locator('#project-dialog').waitFor({ state: 'hidden' });
    await studio.locator('#import-input').setInputFiles(editedPath);
    await studio.locator('[data-project-action="open-local"]').waitFor();
    assert.equal(await studio.locator('[data-project-action="keep"]').count(), 0);
    await studio.locator('#project-dialog-close').click();

    await studio.locator('#project-append-btn').click();
    await studio.locator('[data-project-action="append-local"]').click();
    const merged = await waitFor('mixed browser and desktop recording', async () => {
      const session = await project();
      return session.steps.at(-1)?.source === 'desktop' ? session : null;
    });
    assert.equal(merged.steps.at(-1).viewport.width, bundle.session.steps[0].viewport.width);
    assert.equal(merged.steps.at(-1).viewport.height, bundle.session.steps[0].viewport.height);
    await studio.locator('#project-dialog').waitFor({ state: 'hidden' });
    await studio.locator(`.step-item[data-index="${merged.steps.length - 1}"] button[title="Move earlier"]`).click();
    await waitFor('browser → desktop → browser timeline', async () => {
      const sources = (await project()).steps.map((step) => step.source);
      return sources.join(',') === 'browser,desktop,browser';
    });
    await studio.locator('#export-more-btn').click();
    await studio.locator('[data-export="batch"]').click();
    await studio.evaluate(() => {
      globalThis.__exportedFile = null;
      globalThis.__CLICKDEMO_ADAPTER__.saveFile = async (filename, blob) => {
        const bytes = new Uint8Array(await blob.arrayBuffer());
        const view = new DataView(bytes.buffer);
        const names = [];
        for (let offset = 0; view.getUint32(offset, true) === 0x04034b50;) {
          const length = view.getUint16(offset + 26, true);
          names.push(new TextDecoder().decode(bytes.subarray(offset + 30, offset + 30 + length)));
          offset += 30 + length + view.getUint32(offset + 18, true);
        }
        globalThis.__exportedFile = { filename, names };
        return { ok: true };
      };
    });
    await studio.locator('[data-deliverable-action="batch-create"]').click();
    const zip = await waitFor('desktop mixed project batch ZIP', () => studio.evaluate(() => globalThis.__exportedFile), 180_000);
    for (const suffix of ['.html', '.mp4', '.md']) assert.ok(zip.names.some((entry) => entry.endsWith(suffix)), zip.names.join(', '));
    assert.ok(zip.names.some((entry) => entry.startsWith('assets/')));
  }
  // Continue and retake through the real Studio controls and selector, with the
  // original native project protected by a persisted version and undo baseline.
  const studioUrl = new URL(studio.url());
  studioUrl.search = `?session=${id}`;
  await studio.goto(studioUrl.href);
  await studio.locator('#continue-recording-btn').waitFor({ state: 'visible' });
  const originalProject = (await invoke('workspace_get_session', { id })).session;
  const originalFrames = (await invoke('workspace_get_session_frames', { id })).frames;
  const confirmFixture = () => invoke('desktop_confirm_capture_target', { target: { mode: 'window', hwnd, pid,
    title: 'ClickVideo E2E Capture', appName: 'Fixture', rect: { x, y, width, height } } });
  const stale = await invoke('desktop_start_recording', { options: { resumeProjectId: id,
    resumeBase: { revisionId: originalProject.revisionId, updatedAt: originalProject.updatedAt - 1 } } });
  assert.equal(stale.ok, false);
  assert.deepEqual((await invoke('workspace_get_session', { id })).session.steps, originalProject.steps);
  await studio.locator('#continue-recording-btn').click();
  const continuationSelector = await waitFor('continuation selector', () => browser.contexts()[0]?.pages().find((page) => page.url().includes('/overlay/selector.html')));
  await waitFor('selector theme', () => continuationSelector.locator('html').getAttribute('data-theme').then((theme) => theme === 'light'));
  await continuationSelector.screenshot({ path: join(uiOutput, 'desktop-selector-light.png'), animations: 'disabled' });
  const continuation = await confirmFixture();
  assert.equal(continuation.snapshot.sessionId, id);
  assert.equal(continuation.snapshot.initialStepCount, originalProject.steps.length);
  const continuationHud = await waitFor('continuation HUD', () => browser.contexts()[0]?.pages().find((page) => page.url().includes('/overlay/hud.html')));
  await waitFor('HUD protects original steps', () => continuationHud.locator('#undo-btn').isDisabled());
  assert.equal((await invoke('desktop_undo_last_step')).ok, false);
  await invoke('desktop_capture_result_step');
  await waitFor('continued frame', async () => (await snapshot()).stepCount === originalProject.steps.length + 1);
  await invoke('desktop_undo_last_step');
  await waitFor('continued undo baseline', async () => (await snapshot()).stepCount === originalProject.steps.length);
  const emptyContinuation = await invoke('desktop_stop_recording');
  assert.equal(emptyContinuation.snapshot.sessionId, id);
  assert.deepEqual((await invoke('workspace_get_session', { id })).session.steps, originalProject.steps);
  assert.deepEqual((await invoke('workspace_get_session_frames', { id })).frames, originalFrames);

  await waitFor('continuation editor ready', () => studio.locator('#continue-recording-btn').isEnabled());
  await studio.locator('#continue-recording-btn').click();
  await waitFor('second selector', () => browser.contexts()[0]?.pages().find((page) => page.url().includes('/overlay/selector.html')));
  await confirmFixture();
  await invoke('desktop_capture_result_step');
  await waitFor('new appended native frame', async () => (await snapshot()).stepCount === originalProject.steps.length + 1);
  await invoke('desktop_stop_recording');
  await waitFor('continued OCR complete', async () => !(await invoke('workspace_get_session', { id })).session.steps.some((step) => step.ocrStatus === 'pending'));
  const appendedProject = await studio.evaluate(async (id) => {
    const { createSession } = await import('../core/model.js');
    return createSession((await window.__TAURI__.core.invoke('workspace_get_session', { id })).session);
  }, id);
  assert.deepEqual(appendedProject.steps.slice(0, originalProject.steps.length), originalProject.steps);
  assert.equal((await invoke('workspace_get_session_frames', { id })).frames[step.id], originalFrames[step.id]);
  await waitFor('retake enabled', () => studio.locator('#retake-step-btn').isEnabled());
  await studio.locator('.step-item').first().click();
  await studio.locator('#retake-step-btn').click();
  await waitFor('retake selector', () => browser.contexts()[0]?.pages().find((page) => page.url().includes('/overlay/selector.html')));
  const sourceStart = await confirmFixture();
  assert.notEqual(sourceStart.snapshot.sessionId, id);
  await invoke('desktop_capture_result_step');
  await waitFor('retake frame', async () => (await snapshot()).stepCount === 1);
  await invoke('desktop_stop_recording');
  await studio.locator('#retake-dialog').waitFor({ state: 'visible' });
  await waitFor('OCR refresh enables the retake chooser', () => studio.locator('[data-retake-source-step]').first().isEnabled());
  await studio.locator('[data-retake-source-step]').first().click();
  await studio.locator('#retake-dialog').waitFor({ state: 'hidden' });
  const retaken = (await invoke('workspace_get_session', { id })).session;
  assert.notEqual(retaken.steps[0].frameId, appendedProject.steps[0].frameId);
  for (const field of ['id', 'originId', 'label', 'note', 'annotations', 'audio', 'durationMs', 'holdMs']) {
    assert.deepEqual(retaken.steps[0][field], appendedProject.steps[0][field]);
  }
  assert.deepEqual(retaken.steps.slice(1), appendedProject.steps.slice(1));
  await waitFor('retake source applied', async () => (await invoke('workspace_get_session', { id: sourceStart.snapshot.sessionId })).session.retakeTarget.applied);
  await studio.locator('#continue-recording-btn').click();
  await waitFor('cancel selector', () => browser.contexts()[0]?.pages().find((page) => page.url().includes('/overlay/selector.html')));
  await invoke('desktop_cancel_selector');
  const fresh = await confirmFixture();
  assert.notEqual(fresh.snapshot.sessionId, id);
  assert.equal(fresh.snapshot.initialStepCount, 0);
  await invoke('desktop_stop_recording');
  console.log('Native continuation, protected undo, empty sessions, partial retake, OCR refresh and cancellation passed.');

  await studio.goto(studioUrl.href);
  await studio.locator('#archive-project-btn').click();
  await waitFor('native project archive', async () => (await invoke('workspace_get_session', { id })).session.archivedAt);
  await studio.goto(studioUrl.href);
  await studio.locator('#editor').waitFor({ state: 'visible' });
  assert.equal(await studio.locator('[data-library-view="archived"]').getAttribute('aria-pressed'), 'true');
  assert.ok((await invoke('workspace_list_sessions')).sessions.find((row) => row.id === id).archivedAt);
  await studio.locator('#archive-project-btn').click();
  await waitFor('native archive restore', async () => !(await invoke('workspace_get_session', { id })).session.archivedAt);
  await waitFor('library ready after restore', () => studio.locator('#archive-project-btn').isEnabled());
  if (await studio.locator('#sidebar').evaluate((node) => node.classList.contains('is-collapsed'))) await studio.locator('#drawer-toggle-btn').click();
  await studio.evaluate(() => {
    globalThis.__libraryBackup = null;
    globalThis.__CLICKDEMO_ADAPTER__.saveFile = async (filename, blob) => {
      const bytes = new Uint8Array(await blob.arrayBuffer()); const data = new DataView(bytes.buffer); const projects = [];
      for (let offset = 0; data.getUint32(offset, true) === 0x04034b50;) {
        const length = data.getUint16(offset + 26, true); const size = data.getUint32(offset + 18, true);
        const name = new TextDecoder().decode(bytes.subarray(offset + 30, offset + 30 + length));
        if (name.endsWith('.clickdemo.json')) projects.push(JSON.parse(new TextDecoder().decode(bytes.subarray(offset + 30 + length, offset + 30 + length + size))));
        offset += 30 + length + size;
      }
      globalThis.__libraryBackup = { filename, projects };
      return { ok: true };
    };
  });
  await studio.locator('#select-projects-btn').click();
  for (const projectId of [id, browserId]) await studio.locator(`[data-session-selection="${projectId}"]`).check();
  await studio.locator('#library-backup-btn').click();
  const nativeBackup = await waitFor('native bulk backup', () => studio.evaluate(() => globalThis.__libraryBackup));
  assert.equal(nativeBackup.projects.length, 2);
  for (const project of nativeBackup.projects) {
    assert.equal(Object.keys(project.frames).length, project.session.steps.flatMap(stepFrameAssets).filter((asset) => asset.frameId).length);
    assert.ok(project.session.steps.every((step) => step.regions.every((region) => region.baked)));
  }
  const preservedFrames = (await invoke('workspace_get_session_frames', { id })).frames;
  const unusedFrame = await invoke('workspace_save_frame', { sessionId: id, stepId: 'unused_library_test', dataUrl: Object.values(preservedFrames)[0] });
  assert.equal(unusedFrame.ok, true);
  assert.ok((await invoke('workspace_get_frame', { id: unusedFrame.frameId })).frame);
  await waitFor('cleanup enabled', () => studio.locator('#library-cleanup-btn').isEnabled());
  await studio.locator('#library-cleanup-btn').click();
  await waitFor('native unused image cleanup', async () => !(await invoke('workspace_get_frame', { id: unusedFrame.frameId })).frame);
  assert.deepEqual((await invoke('workspace_get_session_frames', { id })).frames, preservedFrames);
  console.log('Native library archive/restore, portable bulk backup and orphan cleanup passed.');

  // Exercise real disk failure inside this test's isolated workspace only.
  const startedForFailure = await invoke('desktop_confirm_capture_target', {
    target: { mode: 'window', hwnd, pid, title: 'Storage failure fixture', appName: 'Fixture', rect: { x, y, width, height } },
  });
  assert.equal(startedForFailure.ok, true);
  const failedId = startedForFailure.snapshot.sessionId;
  const workspaceDir = (await invoke('desktop_get_config')).config.workspaceDir;
  assert.ok(resolve(workspaceDir).toLowerCase().startsWith((resolve(dir) + sep).toLowerCase()));
  const folders = await readdir(workspaceDir);
  let framesPath;
  for (const folder of folders) {
    const current = await readFile(join(workspaceDir, folder, 'session.json'), 'utf8').catch(() => null);
    if (current && JSON.parse(current).id === failedId) framesPath = join(workspaceDir, folder, 'frames');
  }
  assert.ok(framesPath);
  const previousFrames = `${framesPath}.e2e-backup`;
  let failedHud;
  await rename(framesPath, previousFrames);
  await writeFile(framesPath, 'Test fixture preventing directory writes');
  try {
    assert.equal((await invoke('desktop_capture_result_step')).ok, true);
    await waitFor('visible native disk failure', async () => (await snapshot()).canRetry);
    assert.equal((await snapshot()).stepCount, 0);
    failedHud = await waitFor('failed save HUD', () => browser.contexts()[0]?.pages().find((page) => page.url().includes('/overlay/hud.html')));
    await waitFor('retry save control', () => failedHud.locator('#pause-label').textContent().then((label) => label === 'Retry save'));
    assert.equal(await failedHud.locator('#capsule').evaluate((node) => node.getBoundingClientRect().right <= innerWidth), true);
    await failedHud.screenshot({ path: join(uiOutput, 'desktop-hud-save-failed.png'), animations: 'disabled' });
  } finally {
    await unlink(framesPath);
    await rename(previousFrames, framesPath);
  }
  await failedHud.locator('#pause-btn').click();
  await waitFor('native save retry', async () => {
    const current = await snapshot();
    return current.stepCount === 1 && !current.canRetry;
  });
  assert.equal((await invoke('desktop_stop_recording')).snapshot.stepCount, 1);

  const inventory = (await invoke('desktop_list_capture_targets')).targets;
  for (const monitor of inventory.monitors) {
    const region = { x: monitor.x + 40, y: monitor.y + 40, width: 120, height: 80 };
    const start = await invoke('desktop_confirm_capture_target', { target: { mode: 'region', monitorId: monitor.id, rect: region } });
    assert.equal(start.ok, true, JSON.stringify(start));
    await invoke('desktop_capture_result_step');
    await waitFor(`physical capture on ${monitor.name}`, async () => (await snapshot()).stepCount === 1);
    const final = await invoke('desktop_stop_recording');
    const captured = (await invoke('workspace_get_session', { id: final.snapshot.sessionId })).session.steps[0];
    assert.equal(captured.viewport.width, region.width);
    assert.equal(captured.viewport.height, region.height);
    assert.equal(captured.nx, 0.5);
    assert.equal(captured.ny, 0.5);
  }
  console.log(`Native disk recovery and ${inventory.monitors.length} monitor geometry checks passed. Scale factors: ${inventory.monitors.map((monitor) => monitor.scaleFactor).join(', ')}`);
  for (const theme of ['light', 'dark']) {
    await invoke('workspace_set_settings', { patch: { theme, lang: 'zh' } });
    await studio.reload();
    await studio.locator('#editor').waitFor({ state: 'visible' });
    assert.equal(await studio.locator('html').getAttribute('data-theme'), theme);
    await studio.screenshot({ path: join(uiOutput, `desktop-studio-${theme}.png`), animations: 'disabled' });
    await studio.locator('#desktop-settings-btn').click();
    await studio.locator('#desktop-settings-modal').waitFor({ state: 'visible' });
    assert.equal(await studio.locator('#desktop-settings-title').textContent(), '工作区设置');
    assert.doesNotMatch(await studio.locator('#desktop-settings-modal').textContent(), /session\.json|frames\/|MCP|Failed to register|Invalid shortcut|HotKey|Error \{/);
    await studio.screenshot({ path: join(uiOutput, `desktop-settings-${theme}.png`), animations: 'disabled' });
    await studio.locator('#ds-close-btn').click();
  }
  console.log('Actual Windows light/dark Studio, workspace settings, HUD and selector appearance passed.');
  assert.deepEqual(errors, []);
  console.log(`Desktop recording, undo, OCR, project transfer, and requested version workflows passed. Export: ${outputPath}`);
} finally {
  killTree(app);
  killTree(target);
  await browser?.close().catch(() => {});
}
