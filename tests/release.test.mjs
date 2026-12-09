import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { makeUpdateManifest, prepareRelease } from '../scripts/prepare-release.mjs';

const signature = (version) => Buffer.from(`untrusted comment: test\nRWTest\ntrusted comment: timestamp:1\tfile:setup.exe\tversion:${version}\ntest\n`).toString('base64');

test('updates bind the signed artifact to its announced version and reject unsafe filenames', () => {
  const manifest = makeUpdateManifest('1.1.0', 'ClickVideo_1.1.0_x64-setup.exe', signature('1.1.0'), new Date('2026-12-10T00:00:00Z'));
  assert.equal(manifest.version, '1.1.0');
  assert.equal(manifest.platforms['windows-x86_64-nsis'].signature, signature('1.1.0'));
  assert.match(manifest.platforms['windows-x86_64'].url, /v1\.1\.0\/ClickVideo_1\.1\.0_x64-setup\.exe$/);
  assert.throws(() => makeUpdateManifest('1.1.0', 'setup.exe', signature('1.0.0')), /bound/);
  assert.throws(() => makeUpdateManifest('1.1.0', '../setup.exe', signature('1.1.0')), /filename/);
  assert.throws(() => makeUpdateManifest('1.1.0', '..\\setup.exe', signature('1.1.0')), /filename/);
  assert.throws(() => makeUpdateManifest('invalid', 'setup.exe', signature('1.1.0')), /version/);
});

test('release preparation collects the matching installer, signature, extension and checksums', () => {
  const dir = mkdtempSync(join(tmpdir(), 'clickvideo-release-test-'));
  try {
    const bundleDir = join(dir, 'bundle');
    mkdirSync(bundleDir);
    const installer = join(bundleDir, 'ClickVideo_1.1.0_x64-setup.exe');
    const zip = join(dir, 'click-demo-ext-1.1.0.zip');
    writeFileSync(installer, 'MZ installer fixture');
    writeFileSync(`${installer}.sig`, signature('1.1.0'));
    writeFileSync(zip, 'zip fixture');
    writeFileSync(join(bundleDir, 'ClickVideo_1.0.0_x64-setup.exe'), 'old installer');
    const output = join(dir, 'out');
    const result = prepareRelease({ bundleDir, outputDir: output, version: '1.1.0', extensionZip: zip });
    assert.equal(result.signedUpdate, true);
    assert.equal(result.files.length, 3);
    assert.ok(!result.files.some((file) => file.includes('1.0.0')));
    const checksum = createHash('sha256').update(readFileSync(installer)).digest('hex');
    assert.ok(readFileSync(join(output, 'SHA256SUMS.txt'), 'utf8').includes(`${checksum}  ClickVideo_1.1.0_x64-setup.exe`));
    assert.equal(JSON.parse(readFileSync(join(output, 'latest.json'))).version, '1.1.0');
    rmSync(`${installer}.sig`);
    const unsigned = prepareRelease({ bundleDir, outputDir: join(dir, 'unsigned'), version: '1.1.0' });
    assert.equal(unsigned.signedUpdate, false);
    assert.equal(existsSync(join(dir, 'unsigned/latest.json')), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
