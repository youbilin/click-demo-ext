import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { detectPiiMatches, redactText } from '../src/core/pii-redactor.js';
import { computeZoomKeyframe } from '../src/core/motion-engine.js';
import { exportInteractiveHtml } from '../src/core/html-exporter.js';

test('manifest.json is valid MV3 and all referenced files exist', () => {
  const manifest = JSON.parse(readFileSync(resolve('manifest.json'), 'utf8'));
  assert.equal(manifest.manifest_version, 3);
  assert.ok(existsSync(resolve(manifest.action.default_popup)));
  assert.ok(existsSync(resolve(manifest.background.service_worker)));
  assert.ok(existsSync(resolve('src/content/recorder.js')));
  assert.ok(existsSync(resolve('src/studio/studio.html')));
});

test('pii-redactor detects and masks emails and API keys', () => {
  const sample = 'Owner: alice@acme.dev | Token: sk-liveSecretKey9988';
  const matches = detectPiiMatches(sample);
  assert.equal(matches.length, 2);

  const redacted = redactText(sample);
  assert.ok(!redacted.includes('alice@acme.dev'));
  assert.ok(!redacted.includes('sk-liveSecretKey9988'));
  assert.match(redacted, /\[REDACTED\]/);
});

test('motion-engine clamps zoom coordinates and scale bounds', () => {
  const kf = computeZoomKeyframe({ x: 1600, y: -20 }, { width: 1280, height: 720 }, 5.0);
  assert.equal(kf.originXPercent, 100);
  assert.equal(kf.originYPercent, 0);
  assert.equal(kf.scale, 3.0);
});

test('html-exporter produces self-contained single-file HTML without external CDNs', () => {
  const html = exportInteractiveHtml({
    title: 'Billing Flow <Demo>',
    steps: [{ label: 'Contact admin@acme.io', x: 400, y: 200, viewport: { width: 1280, height: 720 } }],
  });

  assert.ok(html.startsWith('<!DOCTYPE html>'));
  assert.ok(html.includes('id="clickdemo-steps"'));
  assert.ok(!html.includes('admin@acme.io'));
  assert.ok(!html.includes('https://cdn'));
});
