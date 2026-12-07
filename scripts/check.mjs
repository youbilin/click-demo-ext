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
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { globSync } from 'node:fs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

let failures = 0;
const fail = (msg) => {
  failures += 1;
  console.error(`✖ ${msg}`);
};
const ok = (msg) => console.log(`✔ ${msg}`);

/* ------------------------------ 1. JS parses ------------------------------ */

const jsFiles = globSync(['src/**/*.js', 'test*/**/*.js', 'scripts/*.mjs'], { cwd: ROOT })
  .map((p) => resolve(ROOT, p))
  .filter((p) => statSync(p).isFile());

for (const file of jsFiles) {
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  } catch (error) {
    fail(`${relative(ROOT, file)}: ${String(error.stderr || error.message).split('\n')[0]}`);
  }
}
if (failures === 0) ok(`${jsFiles.length} JavaScript files parse`);

/* ----------------------------- 2. manifest ------------------------------- */

let manifest;
try {
  manifest = JSON.parse(readFileSync(resolve(ROOT, 'manifest.json'), 'utf8'));
} catch (error) {
  fail(`manifest.json is not valid JSON: ${error.message}`);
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
    if (!existsSync(resolve(ROOT, rel))) fail(`manifest references missing file: ${rel}`);
  }
  if (!failures) ok(`manifest valid — ${referenced.length} referenced files present, ${manifest.permissions.length} permissions`);

  // The popup/studio HTML must not reference missing local assets.
  for (const page of ['src/popup/popup.html', 'src/studio/studio.html']) {
    const html = readFileSync(resolve(ROOT, page), 'utf8');
    for (const match of html.matchAll(/(?:src|href)="([^"]+)"/g)) {
      const ref = match[1];
      if (ref.startsWith('http') || ref.startsWith('data:') || ref.startsWith('#')) continue;
      if (!existsSync(resolve(ROOT, dirname(page), ref))) fail(`${page} references missing ${ref}`);
    }
  }
  ok('HTML entry points resolve every local asset');
}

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

const scanned = globSync(['**/*.{js,mjs,json,html,css,md}'], {
  cwd: ROOT,
  exclude: ['node_modules/**', 'dist/**', '.git/**', 'test*/**'], // test fixtures contain deliberate fake keys
}).map((p) => resolve(ROOT, p));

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
