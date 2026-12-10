#!/usr/bin/env node
/**
 * Assembles the zero-dependency web payload loaded by Tauri WebView2 (`apps/desktop/dist-web`).
 *
 * Copies `packages/core/`, `packages/studio/`, `apps/desktop/bridge/`, and `assets/icons/`
 * into a self-contained directory, rewrites bridge module specifiers to local paths inside
 * `dist-web/`, and patches the copy of `studio.html` to boot via `../bridge/boot.js`.
 *
 * Run: node scripts/build-desktop-web.mjs [--out apps/desktop/dist-web]
 */

import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_DESKTOP_WEB_DIR = resolve(ROOT, 'apps/desktop/dist-web');

function rewriteBridgeImports(dir) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (!name.endsWith('.js')) continue;
    const source = readFileSync(full, 'utf8');
    const rewritten = source
      .replaceAll('../../../packages/core/', '../core/')
      .replaceAll('../../../packages/studio/', '../studio/');
    writeFileSync(full, rewritten, 'utf8');
  }
}

/** Assembles `apps/desktop/dist-web` from shared Monorepo packages and desktop bridge. */
export function buildDesktopWeb({ outDir = DEFAULT_DESKTOP_WEB_DIR } = {}) {
  const dest = resolve(ROOT, outDir);
  rmSync(dest, { recursive: true, force: true });
  mkdirSync(dest, { recursive: true });

  const mappings = [
    [resolve(ROOT, 'packages/core'), resolve(dest, 'core')],
    [resolve(ROOT, 'packages/studio'), resolve(dest, 'studio')],
    [resolve(ROOT, 'apps/desktop/bridge'), resolve(dest, 'bridge')],
    [resolve(ROOT, 'apps/desktop/overlay'), resolve(dest, 'overlay')],
    [resolve(ROOT, 'assets/icons'), resolve(dest, 'assets/icons')],
  ];

  for (const [src, target] of mappings) {
    if (!existsSync(src)) {
      throw new Error(`Missing desktop web source: ${src}`);
    }
    mkdirSync(dirname(target), { recursive: true });
    cpSync(src, target, { recursive: true });
  }

  // Rewrite monorepo imports inside dist-web/bridge/ to self-contained relative paths.
  rewriteBridgeImports(resolve(dest, 'bridge'));

  // Patch dist-web/studio/studio.html to bootstrap via ../bridge/boot.js.
  const studioHtmlPath = resolve(dest, 'studio/studio.html');
  const studioHtml = readFileSync(studioHtmlPath, 'utf8');
  const patchedHtml = studioHtml.replace(
    '<script type="module" src="studio.js"></script>',
    '<script type="module" src="../bridge/boot.js"></script>',
  );
  if (patchedHtml === studioHtml) {
    throw new Error('Could not patch studio.js script tag inside dist-web/studio/studio.html');
  }
  writeFileSync(studioHtmlPath, patchedHtml, 'utf8');

  // Copy React/TypeScript Studio 2.0 production bundle when present (or build if installed).
  const studioAppRoot = resolve(ROOT, 'packages/studio-app');
  const studioAppDist = resolve(studioAppRoot, 'dist');
  if (!existsSync(resolve(studioAppDist, 'index.html')) && existsSync(resolve(studioAppRoot, 'node_modules'))) {
    const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const buildRes = spawnSync(npmBin, ['run', 'build'], { cwd: studioAppRoot, stdio: 'inherit', shell: false });
    if (buildRes.status !== 0) {
      throw new Error('Failed to build packages/studio-app for desktop web payload.');
    }
  }
  const hasStudioApp = existsSync(resolve(studioAppDist, 'index.html'));
  if (hasStudioApp) {
    cpSync(studioAppDist, resolve(dest, 'studio-app'), { recursive: true });
  }

  // Fallback root index redirect in case Tauri or a browser opens `/` directly.
  const defaultEntry = hasStudioApp ? 'studio-app/index.html' : 'studio/studio.html';
  writeFileSync(
    resolve(dest, 'index.html'),
    `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8" /><meta http-equiv="refresh" content="0;url=${defaultEntry}" /><title>ClickVideo Studio</title></head><body></body></html>\n`,
    'utf8',
  );

  // Ensure Tauri bundle icons exist if assets/icons was populated without re-running make-icons.
  const tauriIconsDir = resolve(ROOT, 'apps/desktop/src-tauri/icons');
  mkdirSync(tauriIconsDir, { recursive: true });
  const iconCopies = [
    [resolve(ROOT, 'assets/icons/icon-32.png'), resolve(tauriIconsDir, '32x32.png')],
    [resolve(ROOT, 'assets/icons/icon-128.png'), resolve(tauriIconsDir, '128x128.png')],
    [resolve(ROOT, 'assets/icons/icon-128.png'), resolve(tauriIconsDir, 'icon.png')],
    [resolve(ROOT, 'assets/icons/icon.ico'), resolve(tauriIconsDir, 'icon.ico')],
  ];
  for (const [src, target] of iconCopies) {
    if (existsSync(src) && !existsSync(target)) {
      cpSync(src, target);
    }
  }

  return dest;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const idx = process.argv.indexOf('--out');
  const outDir = idx > -1 && process.argv[idx + 1] ? process.argv[idx + 1] : DEFAULT_DESKTOP_WEB_DIR;
  const built = buildDesktopWeb({ outDir });
  console.log(`Built desktop web bundle → ${built}`);
}
