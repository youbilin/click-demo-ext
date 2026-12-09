#!/usr/bin/env node
/**
 * Automated Windows Desktop runtime smoke test for ClickVideo.
 *
 * Launches the compiled `clickdemo-desktop.exe` binary, verifies that:
 *  1. It boots cleanly without panicking or crashing,
 *  2. Windows creates a live, responsive main window (`Responding === true` and
 *     non-zero `MainWindowHandle` — catching UI-thread deadlocks immediately),
 *  3. Cleans up the test process cleanly afterwards.
 *
 * Run: node scripts/desktop-smoke.mjs
 */

import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const RELEASE_EXE = resolve(ROOT, 'apps/desktop/src-tauri/target/release/clickdemo-desktop.exe');
const DEBUG_EXE = resolve(ROOT, 'apps/desktop/src-tauri/target/debug/clickdemo-desktop.exe');

if (process.platform !== 'win32') {
  console.log('[smoke] Skipping Windows desktop smoke test on non-Windows host.');
  process.exit(0);
}

const exePath = existsSync(RELEASE_EXE) ? RELEASE_EXE : existsSync(DEBUG_EXE) ? DEBUG_EXE : null;
if (!exePath) {
  console.error('[smoke] No compiled clickdemo-desktop.exe found. Run `node scripts/desktop.mjs build` first.');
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

function killPid(pid) {
  spawnSync('powershell.exe', ['-NoProfile', '-Command', `Stop-Process -Id ${pid} -Force -ErrorAction SilentlyContinue`], {
    stdio: 'pipe',
  });
}

async function run() {
  console.log(`[smoke] Launching ${exePath}`);
  const child = spawn(exePath, [], { stdio: 'ignore', detached: false });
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
      if (info && info.responding && info.hwnd !== 0) {
        healthy = info;
        break;
      }
    }
    if (!healthy) {
      throw new Error('Desktop main window did not become visible & responsive within 6s');
    }
    console.log(`✔ ClickVideo desktop smoke test passed (pid=${pid}, title="${healthy.title}", responding=true)`);
  } finally {
    killPid(pid);
  }
}

run().catch((err) => {
  console.error(`✖ Desktop smoke test failed: ${err?.message || err}`);
  process.exit(1);
});
