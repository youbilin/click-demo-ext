#!/usr/bin/env node
/**
 * Automated Windows Desktop runtime smoke test for ClickVideo.
 *
 * Launches the compiled `clickvideo-desktop.exe` binary, verifies that:
 *  1. It boots cleanly without panicking or crashing,
 *  2. Windows creates a live, responsive main window (`Responding === true` and
 *     non-zero `MainWindowHandle` — catching UI-thread deadlocks immediately),
 *  3. The native recorder answers an MCP status request without capturing anything.
 *
 * Run: node scripts/desktop-smoke.mjs
 */

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const RELEASE_EXE = resolve(ROOT, 'apps/desktop/src-tauri/target/release/clickvideo-desktop.exe');
const DEBUG_EXE = resolve(ROOT, 'apps/desktop/src-tauri/target/debug/clickvideo-desktop.exe');

if (process.platform !== 'win32') {
  console.log('[smoke] Skipping Windows desktop smoke test on non-Windows host.');
  process.exit(0);
}

const exePath = process.argv.includes('--debug') || !existsSync(RELEASE_EXE) ? DEBUG_EXE : RELEASE_EXE;
if (!existsSync(exePath)) {
  console.error('[smoke] No compiled clickvideo-desktop.exe found. Run `node scripts/desktop.mjs build` first.');
  process.exit(1);
}

function queryWindowState(pid) {
  const res = spawnSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-Command',
      `$p = Get-Process -Id ${pid} -ErrorAction SilentlyContinue; if ($p) { "$($p.Responding)|$($p.MainWindowHandle)|$($p.MainWindowTitle)" }`,
    ],
    { encoding: 'utf8', stdio: 'pipe' },
  );
  const line = String(res.stdout || '').trim();
  if (!line) return null;
  const [responding, hwnd, ...titleParts] = line.split('|');
  return {
    responding: responding === 'True',
    hwnd: Number(hwnd) || 0,
    title: titleParts.join('|'),
  };
}

async function run() {
  const { handleToolCall } = await import('../mcp/server.mjs');
  console.log(`[smoke] Launching ${exePath}`);
  const root = mkdtempSync(join(tmpdir(), 'clickvideo-smoke-'));
  const configDir = join(root, 'config');
  const child = spawn(exePath, [], { stdio: 'ignore', windowsHide: true, env: { ...process.env,
    CLICKVIDEO_DATA_DIR: root, CLICKVIDEO_CONFIG_DIR: configDir, WEBVIEW2_USER_DATA_FOLDER: join(root, 'webview'),
    CLICKVIDEO_ENGINE_ENTRY: resolve(ROOT, 'packages/engine/bridge/serve.mjs'), CLICKVIDEO_NODE_PATH: process.execPath,
  } });
  const pid = child.pid;
  let exitedEarly = false;
  child.on('exit', () => {
    exitedEarly = true;
  });

  try {
    let healthy = null;
    for (let attempt = 0; attempt < 20; attempt += 1) {
      if (exitedEarly) {
        throw new Error(`Process exited prematurely (code=${child.exitCode})`);
      }
      await new Promise((r) => setTimeout(r, 300));
      const info = queryWindowState(pid);
      if (info && info.responding && info.hwnd !== 0 && existsSync(join(configDir, 'runtime.json'))) {
        healthy = info;
        break;
      }
    }
    if (!healthy) {
      throw new Error('Desktop main window or isolated Engine did not become ready');
    }
    const result = await handleToolCall('desktop_recording', { action: 'status', configDir });
    const state = JSON.parse(result.content[0].text);
    if (state.recording !== false || state.sessionId != null) throw new Error('Expected idle recorder');
    console.log(`[smoke] MCP → Desktop recorder: ${state.status}`);
    console.log(`✔ ClickVideo desktop smoke test passed (pid=${pid}, title="${healthy.title}", responding=true)`);
  } finally {
    if (!exitedEarly) child.kill();
    if (!exitedEarly) await new Promise(done => child.once('exit', done));
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

run().catch((err) => {
  console.error(`✖ Desktop smoke test failed: ${err?.message || err}`);
  process.exit(1);
});
