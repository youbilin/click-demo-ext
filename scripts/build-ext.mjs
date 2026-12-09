#!/usr/bin/env node
/**
 * Assembles the loadable Chrome MV3 extension bundle with zero dependencies.
 *
 * Combines `apps/extension/`, `packages/core/`, `packages/studio/`, and
 * `assets/icons/` into a self-contained directory (`apps/extension/dist-unpacked`
 * by default) suitable for `chrome://extensions` → Load unpacked, E2E testing,
 * and Chrome Web Store zip packaging.
 *
 * Run: node scripts/build-ext.mjs [--out apps/extension/dist-unpacked]
 */

import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_EXT_OUT_DIR = resolve(ROOT, 'apps/extension/dist-unpacked');

/** Copies extension shell + shared core/studio modules into `outDir`. */
export function buildExtension({ outDir = DEFAULT_EXT_OUT_DIR } = {}) {
  const dest = resolve(ROOT, outDir);
  rmSync(dest, { recursive: true, force: true });
  mkdirSync(dest, { recursive: true });

  const mappings = [
    [resolve(ROOT, 'apps/extension/manifest.json'), resolve(dest, 'manifest.json')],
    [resolve(ROOT, 'assets/icons'), resolve(dest, 'assets/icons')],
    [resolve(ROOT, 'apps/extension/src/background'), resolve(dest, 'src/background')],
    [resolve(ROOT, 'apps/extension/src/content'), resolve(dest, 'src/content')],
    [resolve(ROOT, 'apps/extension/src/popup'), resolve(dest, 'src/popup')],
    [resolve(ROOT, 'packages/core'), resolve(dest, 'src/core')],
    [resolve(ROOT, 'packages/studio'), resolve(dest, 'src/studio')],
  ];

  for (const [src, target] of mappings) {
    if (!existsSync(src)) {
      throw new Error(`Missing build source: ${src}`);
    }
    mkdirSync(dirname(target), { recursive: true });
    cpSync(src, target, { recursive: true });
  }

  // Classic content scripts cannot import modules. Embed the same local appearance
  // tokens used by Studio without adding a remote font or stylesheet permission.
  const recorderPath = resolve(dest, 'src/content/recorder.js');
  const recorder = readFileSync(recorderPath, 'utf8');
  const marker = "const RECORDING_UI_TOKENS = /* @clickvideo-ui-tokens */ '';";
  if (!recorder.includes(marker)) throw new Error('Recording appearance marker is missing');
  const tokens = readFileSync(resolve(ROOT, 'packages/core/ui-tokens.css'), 'utf8');
  writeFileSync(recorderPath, recorder.replace(marker, `const RECORDING_UI_TOKENS = ${JSON.stringify(tokens)};`), 'utf8');

  return dest;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const idx = process.argv.indexOf('--out');
  const outDir = idx > -1 && process.argv[idx + 1] ? process.argv[idx + 1] : DEFAULT_EXT_OUT_DIR;
  const built = buildExtension({ outDir });
  console.log(`Built unpacked Chrome extension → ${built}`);
}
