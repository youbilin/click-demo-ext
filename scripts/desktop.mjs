#!/usr/bin/env node
/**
 * Desktop lifecycle runner for ClickVideo Windows Tauri v2 app.
 *
 * Ensures the zero-dependency web payload (`apps/desktop/dist-web`) is up to
 * date before invoking Cargo inside `apps/desktop/src-tauri`. On Windows hosts
 * without MSVC Build Tools installed, automatically falls back to an installed
 * `stable-x86_64-pc-windows-gnu` toolchain with `-C link-self-contained=yes`.
 *
 * Usage:
 *   node scripts/desktop.mjs web
 *   node scripts/desktop.mjs check
 *   node scripts/desktop.mjs test
 *   node scripts/desktop.mjs dev
 *   node scripts/desktop.mjs build
 *   node scripts/desktop.mjs smoke
 */

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDesktopWeb } from './build-desktop-web.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const TAURI_DIR = resolve(ROOT, 'apps/desktop/src-tauri');

function hasCommandOnPath(name) {
  const res = spawnSync(process.platform === 'win32' ? 'where.exe' : 'which', [name], { stdio: 'pipe' });
  return res.status === 0;
}

function resolveCargoBin(name) {
  if (process.platform === 'win32') {
    if (hasCommandOnPath(`${name}.exe`)) return `${name}.exe`;
    const candidate = join(homedir(), '.cargo', 'bin', `${name}.exe`);
    if (existsSync(candidate)) return candidate;
  }
  return name;
}

function appendPathEntry(env, entry) {
  if (!entry || !existsSync(entry)) return;
  const pathKey = Object.keys(env).find((k) => k.toLowerCase() === 'path') || 'PATH';
  const sep = process.platform === 'win32' ? ';' : ':';
  const current = env[pathKey] || '';
  const parts = current.split(sep).filter(Boolean);
  if (!parts.some((p) => p.toLowerCase() === entry.toLowerCase())) {
    env[pathKey] = parts.length ? `${current}${sep}${entry}` : entry;
  }
}

function hasMsvcToolchain() {
  if (hasCommandOnPath('link.exe')) return true;
  const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const vswhere = join(pf86, 'Microsoft Visual Studio', 'Installer', 'vswhere.exe');
  if (!existsSync(vswhere)) return false;
  const res = spawnSync(
    vswhere,
    ['-all', '-products', '*', '-requires', 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64', '-property', 'installationPath'],
    { encoding: 'utf8', stdio: 'pipe' },
  );
  return res.status === 0 && Boolean(String(res.stdout || '').trim());
}

function resolveWindowsCargoEnv() {
  const env = { ...process.env };
  const cargoBin = resolveCargoBin('cargo');
  const rustupBin = resolveCargoBin('rustup');
  if (process.platform === 'win32') {
    appendPathEntry(env, join(homedir(), '.cargo', 'bin'));
  }

  const toolchainOverride = (env.CLICKDEMO_CARGO_TOOLCHAIN || '').trim();
  if (toolchainOverride) {
    return { cargoBin, toolchainArgs: [`+${toolchainOverride}`], env };
  }
  if (process.platform !== 'win32' || hasMsvcToolchain()) {
    return { cargoBin, toolchainArgs: [], env };
  }

  const toolchains = spawnSync(rustupBin, ['toolchain', 'list'], { encoding: 'utf8', stdio: 'pipe', env });
  const installedGnu = toolchains.status === 0 && /stable-x86_64-pc-windows-gnu/.test(toolchains.stdout || '');
  if (!installedGnu) {
    return { cargoBin, toolchainArgs: [], env };
  }

  const existingFlags = (env.RUSTFLAGS || '').trim();
  if (!existingFlags.includes('link-self-contained')) {
    env.RUSTFLAGS = existingFlags ? `${existingFlags} -C link-self-contained=yes` : '-C link-self-contained=yes';
  }
  if (!hasCommandOnPath('dlltool.exe')) {
    appendPathEntry(env, 'C:\\mingw64\\bin');
  }
  console.log('[desktop] MSVC linker not found — using stable-x86_64-pc-windows-gnu (-C link-self-contained=yes)');
  return { cargoBin, toolchainArgs: ['+stable-x86_64-pc-windows-gnu'], env };
}

const cmd = process.argv[2] || 'check';
const extraArgs = process.argv.slice(3);

buildDesktopWeb();

if (cmd === 'web') {
  process.exit(0);
}

if (cmd === 'smoke') {
  const smokeRes = spawnSync(process.execPath, [resolve(ROOT, 'scripts/desktop-smoke.mjs'), ...extraArgs], {
    cwd: ROOT,
    stdio: 'inherit',
  });
  process.exit(smokeRes.status ?? 1);
}

const CARGO_MAP = {
  check: ['check'],
  test: ['test'],
  dev: ['run'],
  'build-debug': ['build', '--features', 'tauri/custom-protocol'],
  build: ['build', '--release', '--features', 'tauri/custom-protocol'],
};

if (cmd === 'sidecars') {
  const res = spawnSync(process.execPath, [resolve(ROOT, 'scripts/prepare-sidecars.mjs'), ...extraArgs], {
    cwd: ROOT,
    stdio: 'inherit',
  });
  process.exit(res.status ?? 1);
}

if (cmd === 'bundle') {
  const cli = resolve(ROOT, 'tooling/node_modules/@tauri-apps/cli/tauri.js');
  if (!existsSync(cli)) {
    console.error('Install packaging tools with npm ci --prefix tooling.');
    process.exit(1);
  }
  const { cargoBin, toolchainArgs, env } = resolveWindowsCargoEnv();
  if (toolchainArgs.length) env.RUSTUP_TOOLCHAIN = toolchainArgs[0].slice(1);
  env.CARGO_TARGET_DIR ||= resolve(TAURI_DIR, 'target/production');
  const key = env.CLICKVIDEO_SIGNING_KEY_PATH || join(homedir(), '.clickvideo-signing', 'updater.key');
  if (!env.TAURI_SIGNING_PRIVATE_KEY && existsSync(key)) {
    env.TAURI_SIGNING_PRIVATE_KEY = readFileSync(key, 'utf8');
    env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD ||= '';
  }
  const override = {};
  if (!env.TAURI_SIGNING_PRIVATE_KEY) {
    override.bundle ||= {};
    override.bundle.createUpdaterArtifacts = false;
  }
  if (existsSync(resolve(TAURI_DIR, 'resources/sidecars-manifest.json'))) {
    override.bundle ||= {};
    override.bundle.resources = ['resources/**/*'];
  }
  if (env.CLICKVIDEO_SIGN_CERTIFICATE) {
    override.bundle ||= {};
    override.bundle.windows = { signCommand: `powershell -NoProfile -File "${resolve(ROOT, 'scripts/sign-windows.ps1')}" "%1"` };
  }
  const configArgs = Object.keys(override).length ? ['--config', JSON.stringify(override)] : [];
  const result = spawnSync(process.execPath, [cli, 'build', '--ci', '--bundles', 'nsis', '--runner', cargoBin, ...configArgs, ...extraArgs], {
    cwd: TAURI_DIR, env, stdio: 'inherit', shell: false,
  });
  if (result.error) console.error(result.error.message);
  process.exit(result.status ?? 1);
}

const cargoArgs = CARGO_MAP[cmd];
if (!cargoArgs) {
  console.error(`Unknown desktop command: ${cmd}. Use web | check | test | dev | build | build-debug | bundle | smoke.`);
  process.exit(1);
}

const { cargoBin, toolchainArgs, env } = resolveWindowsCargoEnv();
if (cmd === 'build-debug') {
  const previewConfig = env.TAURI_CONFIG ? JSON.parse(env.TAURI_CONFIG) : {};
  previewConfig.identifier = 'dev.clickvideo.desktop.preview';
  env.TAURI_CONFIG = JSON.stringify(previewConfig);
}
const result = spawnSync(cargoBin, [...toolchainArgs, ...cargoArgs, ...extraArgs], {
  cwd: TAURI_DIR,
  env,
  stdio: 'inherit',
  shell: false,
});

if (result.error) {
  console.error(`Failed to launch cargo: ${result.error.message}`);
  process.exit(1);
}

process.exit(result.status ?? 1);
