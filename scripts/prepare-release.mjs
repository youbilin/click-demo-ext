#!/usr/bin/env node
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export function makeUpdateManifest(version, filename, signature, now = new Date()) {
  if (!/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(version)) throw new Error('Invalid release version.');
  if (!/^[A-Za-z0-9._-]+\.exe$/.test(filename)) throw new Error('Invalid installer filename.');
  if (!/^[A-Za-z0-9+/=\r\n]+$/.test(signature.trim())) throw new Error('Invalid update signature.');
  const signedVersion = Buffer.from(signature.trim(), 'base64').toString('utf8')
    .split('\n').find((line) => line.startsWith('trusted comment: '))
    ?.split('\t').find((field) => field.startsWith('version:'))?.slice(8).trim();
  if (signedVersion !== version) throw new Error('The update signature must be bound to the release version.');
  const update = {
    signature: signature.trim(),
    url: `https://github.com/youbilin/click-demo-ext/releases/download/v${version}/${encodeURIComponent(filename)}`,
  };
  return { version, notes: `ClickVideo ${version}`, pub_date: now.toISOString(), platforms: {
    'windows-x86_64': update, 'windows-x86_64-nsis': update,
  } };
}

export function validateVersionConsistency(repoRoot, expectedVersion) {
  const pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')).version;
  const tauri = JSON.parse(readFileSync(join(repoRoot, 'apps/desktop/src-tauri/tauri.conf.json'), 'utf8')).version;
  const ext = JSON.parse(readFileSync(join(repoRoot, 'apps/extension/manifest.json'), 'utf8')).version;
  const cargoToml = readFileSync(join(repoRoot, 'apps/desktop/src-tauri/Cargo.toml'), 'utf8');
  const cargoMatch = /^version\s*=\s*"([^"]+)"/m.exec(cargoToml);
  const cargo = cargoMatch ? cargoMatch[1] : null;
  const versions = { packageJson: pkg, tauriConf: tauri, cargoToml: cargo, extensionManifest: ext };
  const target = expectedVersion || pkg;
  for (const [name, ver] of Object.entries(versions)) {
    if (ver !== target) {
      throw new Error(`Version mismatch in ${name}: expected ${target}, got ${ver}.`);
    }
  }
  return { version: target, versions };
}

export function prepareRelease({ bundleDir, outputDir, version, extensionZip }) {
  mkdirSync(outputDir, { recursive: true });
  const files = [];
  const visit = (dir) => {
    if (resolve(dir) === resolve(outputDir)) return;
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const file = join(dir, entry.name);
      if (entry.isDirectory()) visit(file);
      else if (entry.name.includes(`_${version}_`) && /\.(exe|msi|sig)$/.test(entry.name)) files.push(file);
    }
  };
  visit(bundleDir);
  if (!files.some((file) => file.endsWith('.exe'))) throw new Error('Build the Windows installer before preparing a release.');
  if (extensionZip && existsSync(extensionZip)) files.push(extensionZip);
  const checksums = [];
  for (const file of files) {
    const name = basename(file);
    copyFileSync(file, join(outputDir, name));
    checksums.push(`${createHash('sha256').update(readFileSync(file)).digest('hex')}  ${name}`);
  }
  const installer = files.find((file) => file.endsWith('.exe') && existsSync(`${file}.sig`));
  if (installer) {
    const manifest = makeUpdateManifest(version, basename(installer), readFileSync(`${installer}.sig`, 'utf8'));
    writeFileSync(join(outputDir, 'latest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  }
  writeFileSync(join(outputDir, 'SHA256SUMS.txt'), `${checksums.join('\n')}\n`);
  return { files: files.map((file) => basename(file)), signedUpdate: Boolean(installer), outputDir };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const tagArg = process.argv.find((arg) => arg.startsWith('--tag='))?.slice(6);
  const expectedTagVersion = tagArg ? tagArg.replace(/^v/, '') : undefined;
  const { version } = validateVersionConsistency(root, expectedTagVersion);
  if (process.argv.includes('--check-versions')) {
    console.log(JSON.stringify({ ok: true, version }));
    process.exit(0);
  }
  const target = process.env.CARGO_TARGET_DIR || join(root, 'apps/desktop/src-tauri/target/production');
  const primaryZip = join(root, 'dist', `clickvideo-extension-${version}.zip`);
  const legacyZip = join(root, 'dist', `click-demo-ext-${version}.zip`);
  const result = prepareRelease({
    bundleDir: join(target, 'release/bundle'), outputDir: join(root, 'dist/releases', version), version,
    extensionZip: existsSync(primaryZip) ? primaryZip : legacyZip,
  });
  console.log(JSON.stringify(result, null, 2));
}
