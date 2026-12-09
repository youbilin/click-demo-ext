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

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const UNPACKED_DIR = buildExtension();
const manifest = JSON.parse(readFileSync(resolve(UNPACKED_DIR, 'manifest.json'), 'utf8'));

const INCLUDE = ['manifest.json', 'src', 'assets'];
const OUT_DIR = resolve(ROOT, 'dist');
const OUT_FILE = resolve(OUT_DIR, `click-demo-ext-${manifest.version}.zip`);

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

/* -------------------------------- zip core -------------------------------- */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let c = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) c = CRC_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * Writes a ZIP archive using a fixed DOS timestamp (1980-01-01) so the output is
 * byte-for-byte reproducible — a fresh clone produces the same checksum.
 */
function makeZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = Buffer.from(entry.name, 'utf8');
    const crc = crc32(entry.data);
    const compressed = deflateRawSync(entry.data, { level: 9 });

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt16LE(0, 10); // time
    local.writeUInt16LE(0x21, 12); // date: 1980-01-01
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28);

    locals.push(local, nameBytes, compressed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4); // version made by
    central.writeUInt16LE(20, 6); // version needed
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0x21, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(entry.data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt16LE(0, 30); // extra
    central.writeUInt16LE(0, 32); // comment
    central.writeUInt16LE(0, 34); // disk
    central.writeUInt16LE(0, 36); // internal attrs
    central.writeUInt32LE(0o644 << 16, 38); // external attrs
    central.writeUInt32LE(offset, 42);

    centrals.push(central, nameBytes);
    offset += local.length + nameBytes.length + compressed.length;
  }

  const centralSize = centrals.reduce((sum, b) => sum + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);

  return Buffer.concat([...locals, ...centrals, end]);
}

/* -------------------------------- build ---------------------------------- */

const entries = files.map((file) => ({ name: file.rel.replaceAll('\\', '/'), data: readFileSync(file.abs) }));
const zip = makeZip(entries);

if (!existsSync(OUT_DIR)) mkdirSync(OUT_DIR, { recursive: true });
writeFileSync(OUT_FILE, zip);

const raw = entries.reduce((sum, e) => sum + e.data.length, 0);
console.log(`Packaged ${entries.length} files → ${relative(ROOT, OUT_FILE)}`);
console.log(`  raw       : ${(raw / 1024).toFixed(1)} KB`);
console.log(`  zip       : ${(zip.length / 1024).toFixed(1)} KB`);
console.log(`  version   : ${manifest.version}`);
for (const entry of entries) console.log(`    ${entry.name}`);
