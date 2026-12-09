#!/usr/bin/env node
/**
 * Repository sanity check — runs before packaging and in CI.
 *
 * Verifies: every JS file parses, the manifest is loadable, no forbidden
 * dependency/`<all_urls>` regressions, no secret-ish strings committed, and the
 * docs referenced by README actually exist.
 *
 * Run: node scripts/check.mjs
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, resolve, relative, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Recursive file walk with extension filtering.
 *
 * `fs.globSync` only exists from Node 22, and CI runs this on Node 20 too, so the
 * walk is hand-rolled to keep the script version-independent.
 */
const SKIP_DIRS = new Set(['node_modules', 'dist', 'dist-unpacked', 'dist-web', 'target', '.git', '.e2e', 'coverage']);

function walk(dir, extensions, { skipDirs = SKIP_DIRS } = {}) {
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    if (name.startsWith('.') && name !== '.github') continue;
    const full = join(dir, name);
    const stats = statSync(full);
    if (stats.isDirectory()) {
      if (skipDirs.has(name)) continue;
      out.push(...walk(full, extensions, { skipDirs }));
      continue;
    }
    if (extensions.some((ext) => name.endsWith(ext))) out.push(full);
  }
  return out;
}

let failures = 0;
const fail = (msg) => {
  failures += 1;
  console.error(`✖ ${msg}`);
};
const ok = (msg) => console.log(`✔ ${msg}`);

/* ------------------------------ 1. JS parses ------------------------------ */

const jsFiles = walk(ROOT, ['.js', '.mjs']).filter(
  (file) => !relative(ROOT, file).startsWith('tests' + (process.platform === 'win32' ? '\\' : '/')),
);

for (const file of jsFiles) {
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  } catch (error) {
    fail(`${relative(ROOT, file)}: ${String(error.stderr || error.message).split('\n')[0]}`);
  }
}
if (failures === 0) ok(`${jsFiles.length} JavaScript files parse`);

/* ----------------------------- 2. manifest ------------------------------- */

const EXT_ROOT = resolve(ROOT, 'apps/extension');
const STUDIO_HTML = 'packages/studio/studio.html';
const POPUP_HTML = 'apps/extension/src/popup/popup.html';

let manifest;
try {
  manifest = JSON.parse(readFileSync(resolve(EXT_ROOT, 'manifest.json'), 'utf8'));
} catch (error) {
  fail(`apps/extension/manifest.json is not valid JSON: ${error.message}`);
}

function resolveExtensionSourceRef(rel) {
  if (rel.startsWith('src/studio/')) {
    return resolve(ROOT, 'packages/studio', rel.slice('src/studio/'.length));
  }
  if (rel.startsWith('src/core/')) {
    return resolve(ROOT, 'packages/core', rel.slice('src/core/'.length));
  }
  if (rel.startsWith('src/')) {
    return resolve(EXT_ROOT, rel);
  }
  return resolve(ROOT, rel);
}

if (manifest) {
  if (manifest.manifest_version !== 3) fail('manifest.manifest_version must be 3');
  if (manifest.host_permissions) fail('manifest must not declare host_permissions');
  if (JSON.stringify(manifest).includes('<all_urls>')) fail('manifest must not reference <all_urls>');

  const allowed = new Set(['activeTab', 'storage', 'scripting', 'unlimitedStorage']);
  for (const perm of manifest.permissions || []) {
    if (!allowed.has(perm)) fail(`unexpected permission: ${perm}`);
  }

  const referenced = [
    manifest.action?.default_popup,
    manifest.background?.service_worker,
    ...Object.values(manifest.icons || {}),
    ...Object.values(manifest.action?.default_icon || {}),
  ].filter(Boolean);

  for (const rel of referenced) {
    if (!existsSync(resolveExtensionSourceRef(rel))) fail(`manifest references missing file: ${rel}`);
  }
  if (!failures) ok(`manifest valid — ${referenced.length} referenced files present, ${manifest.permissions.length} permissions`);

  // The popup/studio HTML must not reference missing local assets.
  for (const page of [POPUP_HTML, STUDIO_HTML]) {
    const html = readFileSync(resolve(ROOT, page), 'utf8');
    for (const match of html.matchAll(/(?:src|href)="([^"]+)"/g)) {
      const ref = match[1];
      if (ref.startsWith('http') || ref.startsWith('data:') || ref.startsWith('#')) continue;
      if (!existsSync(resolve(ROOT, dirname(page), ref))) fail(`${page} references missing ${ref}`);
    }
  }
  ok('HTML entry points resolve every local asset');
}

/* --------------------- 2b. platform decoupling check --------------------- */

const CHROME_API_RE = /(?<![.-])\bchrome\.[a-zA-Z_]/;
const coreFiles = walk(resolve(ROOT, 'packages/core'), ['.js', '.mjs']);
const studioPlatformFree = [
  resolve(ROOT, 'packages/studio/studio.js'),
  resolve(ROOT, 'packages/studio/annotations.js'),
  resolve(ROOT, 'packages/studio/blog-view.js'),
];
for (const file of [...coreFiles, ...studioPlatformFree]) {
  const code = readFileSync(file, 'utf8');
  if (CHROME_API_RE.test(code)) {
    fail(`${relative(ROOT, file)} must stay platform-agnostic (found chrome.* API reference)`);
  }
}
ok('packages/core and Studio UI modules contain zero chrome.* calls');

/* --------------------------- 3. no runtime deps -------------------------- */

const pkg = JSON.parse(readFileSync(resolve(ROOT, 'package.json'), 'utf8'));
if (Object.keys(pkg.dependencies || {}).length || Object.keys(pkg.devDependencies || {}).length) {
  fail('package.json must stay dependency-free');
} else {
  ok('zero npm dependencies');
}

/* ----------------------------- 4. no secrets ----------------------------- */

const SECRET_PATTERNS = [
  /\bsk-(?:live|proj)_[A-Za-z0-9]{16,}/, // real-looking Stripe keys
  /\bghp_[A-Za-z0-9]{30,}/, // GitHub PAT
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
];

const scanned = walk(ROOT, ['.js', '.mjs', '.json', '.html', '.css', '.md']).filter(
  (file) => !relative(ROOT, file).startsWith('tests'),
);

let secretHits = 0;
for (const file of scanned) {
  const text = readFileSync(file, 'utf8');
  for (const pattern of SECRET_PATTERNS) {
    if (pattern.test(text)) {
      secretHits += 1;
      fail(`${relative(ROOT, file)} matches ${pattern}`);
    }
  }
}
if (!secretHits) ok(`${scanned.length} files scanned — no credential-shaped strings`);

/* ------------------------------ 5. docs --------------------------------- */

for (const doc of ['README.md', 'ROADMAP.md', 'LICENSE', 'docs/ARCHITECTURE.md', 'docs/PRIVACY.md', 'docs/USAGE.md']) {
  if (!existsSync(resolve(ROOT, doc))) fail(`missing ${doc}`);
}
ok('documentation set complete');

/* ------------------------------ verdict --------------------------------- */

console.log('');
if (failures) {
  console.error(`${failures} check(s) failed.`);
  process.exitCode = 1;
} else {
  console.log('All checks passed.');
}
