#!/usr/bin/env node
/**
 * Builds the Chrome Web Store upload zip with zero dependencies.
 *
 * Only the files Chrome actually needs are included, so the package stays small
 * and no dev-only file (tests, scripts, docs, node_modules) ever ships.
 *
 * Run: node scripts/package.mjs
 */

import { readFileSync, writeFileSync, readdirSync, statSync, mkdirSync, existsSync } from 'node:fs';
import { resolve, dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync } from 'node:zlib';
import { buildExtension } from './build-ext.mjs';
import { zipParts } from '../packages/core/zip.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const UNPACKED_DIR = buildExtension();
const manifest = JSON.parse(readFileSync(resolve(UNPACKED_DIR, 'manifest.json'), 'utf8'));

const INCLUDE = ['manifest.json', 'src', 'assets'];
const OUT_DIR = resolve(ROOT, 'dist');
const OUT_FILE = resolve(OUT_DIR, `clickvideo-extension-${manifest.version}.zip`);

/* ------------------------------ file walk -------------------------------- */

function walk(path, base = path) {
  const stats = statSync(path);
  if (stats.isDirectory()) {
    return readdirSync(path).flatMap((name) => walk(join(path, name), base));
  }
  return [{ abs: path, rel: relative(base, path), size: stats.size }];
}

const files = INCLUDE.flatMap((entry) => walk(resolve(UNPACKED_DIR, entry), UNPACKED_DIR))
  .filter((file) => !file.rel.endsWith('.map'))
  .sort((a, b) => a.rel.localeCompare(b.rel));

/* -------------------------------- build ---------------------------------- */

const entries = files.map((file) => ({ name: file.rel.replaceAll('\\', '/'), data: readFileSync(file.abs) }));
const zip = Buffer.concat(zipParts(entries, { deflate: (bytes) => deflateRawSync(bytes, { level: 9 }) }));

if (!existsSync(OUT_DIR)) mkdirSync(OUT_DIR, { recursive: true });
writeFileSync(OUT_FILE, zip);

const raw = entries.reduce((sum, e) => sum + e.data.length, 0);
console.log(`Packaged ${entries.length} files → ${relative(ROOT, OUT_FILE)}`);
console.log(`  raw       : ${(raw / 1024).toFixed(1)} KB`);
console.log(`  zip       : ${(zip.length / 1024).toFixed(1)} KB`);
console.log(`  version   : ${manifest.version}`);
for (const entry of entries) console.log(`    ${entry.name}`);
