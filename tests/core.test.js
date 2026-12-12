import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { execFileSync, spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeExportPreset } from '../packages/core/export-presets.js';
import { filterCommands } from '../packages/studio/command-palette.js';

import {
  addAnnotation,
  addRegion,
  addStep,
  ANNOTATION_TYPES,
  CAPTURE_MODES,
  clamp,
  createSession,
  createStep,
  denormalizePoint,
  duplicateStep,
  insertKeyframeStep,
  MAX_STEPS,
  moveStep,
  moveStepTo,
  normalizeAnnotation,
  normalizeDesktopMeta,
  normalizeKeystroke,
  normalizePoint,
  normalizeRegion,
  OCR_STATUSES,
  reconcileRegionsToFrame,
  reconcileStepToFrame,
  regionToRect,
  removeAnnotation,
  removeRegion,
  removeStep,
  SESSION_SCHEMA_VERSION,
  syncRegionsAcrossSteps,
  updateAnnotation,
  updateRegion,
  updateStep,
} from '../packages/core/model.js';
import {
  buildTimeline,
  buildTrail,
  computeCamera,
  computeZoomKeyframe,
  cubicBezierEase,
  cursorGesturesForStep,
  cursorKindForStep,
  EASINGS,
  lerpCamera,
  projectPoint,
  sampleTimelineState,
  sceneAtTime,
  springEase,
  suggestScale,
  suggestScaleForStep,
} from '../packages/core/motion-engine.js';
import { detectLang, MESSAGES, pluralS, t } from '../packages/core/i18n.js';
import {
  buildMarkdownBlogPackage,
  buildRichBlogHtml,
  computeSmartCropRect,
  drawKeystrokeBadge,
  drawStepAnnotations,
  slugifyTitle,
} from '../packages/core/blog-exporter.js';
import {
  applyDirectorPatch,
  ASPECT_RATIOS,
  BACKDROP_PRESETS,
  buildAiDirectorPrompt,
  CURSOR_PRESETS,
  diagnoseDemoSession,
  extractCompactScript,
  HIGHLIGHT_STYLES,
  MOTION_PRESETS,
  normalizeDirector,
  resolveAspectViewport,
  resolveCursorStyle,
  resolveHighlightStyle,
  resolveMotionPacing,
} from '../packages/core/director.js';
import {
  applyRedactions,
  blurRegion,
  deepRedact,
  detectPiiMatches,
  detectPiiTypes,
  maskEmail,
  mergeRegions,
  pixelateRegion,
  redactText,
  redactionCoverage,
} from '../packages/core/pii-redactor.js';
import {
  bytesToBase64,
  createMemoryBackend,
  dataUrlToBytes,
  deleteFrame,
  getBackend,
  getCustomBackend,
  loadSessionFrames,
  parseImportedBundle,
  resetMemoryBackend,
  saveFrame,
  saveSession,
  setCustomBackend,
  listSessions,
  deleteSession,
  sanitizeImportedSession,
} from '../packages/core/storage.js';
import { exportGalleryHtml, exportInteractiveHtml, exportSessionJson, estimateExportSize } from '../packages/core/html-exporter.js';
import { GifEncoder, GIF_PRESETS, encodeGif } from '../packages/core/gif-encoder.js';
import {
  buildAacAudioSpecificConfig,
  chooseAvcLevel,
  fitFrameSize,
  muxMp4,
  drawTimelineFrame,
  synthesizeTimelineAudioPcm,
  MP4_PRESETS,
} from '../packages/core/mp4-muxer.js';
import { createStandaloneWebAdapter, getPlatformAdapter, setPlatformAdapter } from '../packages/studio/adapter.js';
import { createTauriAdapter, createTauriStorageBackend } from '../apps/desktop/bridge/tauri-adapter.js';
import { buildExtension } from '../scripts/build-ext.mjs';
import { buildDesktopWeb } from '../scripts/build-desktop-web.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/* ------------------------------- manifest -------------------------------- */

test('manifest.json is valid MV3 with minimal permissions', () => {
  const manifest = JSON.parse(readFileSync(resolve(ROOT, 'apps/extension/manifest.json'), 'utf8'));
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.background.type, 'module');

  // No broad host permissions: activeTab only.
  assert.ok(!manifest.host_permissions, 'must not request host_permissions');
  assert.ok(!manifest.permissions.includes('<all_urls>'));
  for (const perm of manifest.permissions) {
    assert.ok(['activeTab', 'storage', 'scripting', 'unlimitedStorage'].includes(perm), `unexpected permission: ${perm}`);
  }

  assert.ok(existsSync(resolve(ROOT, 'apps/extension', manifest.action.default_popup)));
  assert.ok(existsSync(resolve(ROOT, 'apps/extension', manifest.background.service_worker)));
  assert.ok(existsSync(resolve(ROOT, 'apps/extension/src/content/recorder.js')));
  assert.ok(existsSync(resolve(ROOT, 'packages/studio/studio.html')));
  assert.ok(existsSync(resolve(ROOT, 'packages/studio/studio.css')));
  assert.ok(existsSync(resolve(ROOT, 'packages/studio/adapter.js')));

  for (const size of ['16', '32', '48', '128']) {
    assert.ok(existsSync(resolve(ROOT, manifest.icons[size])), `missing icon ${size}`);
  }

  assert.ok(manifest.commands['toggle-recording'].suggested_key.default, 'recording shortcut must be declared');
});

test('every HTML entry point references files that exist', () => {
  for (const page of ['apps/extension/src/popup/popup.html', 'packages/studio/studio.html']) {
    const html = readFileSync(resolve(ROOT, page), 'utf8');
    const refs = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1]).filter((p) => !p.startsWith('http'));
    for (const ref of refs) {
      if (ref.startsWith('#')) {
        assert.ok(html.includes(`id="${ref.slice(1)}"`), `${page} references missing anchor ${ref}`);
        continue;
      }
      const target = resolve(ROOT, dirname(page), ref);
      assert.ok(existsSync(target), `${page} references missing file ${ref}`);
    }
  }
});

/* -------------------------------- model ---------------------------------- */

test('normalizePoint/denormalizePoint round-trip and clamp out-of-range input', () => {
  const vp = { width: 1280, height: 800 };
  const p = normalizePoint(640, 400, vp);
  assert.equal(p.x, 0.5);
  assert.equal(p.y, 0.5);

  const back = denormalizePoint(p.x, p.y, vp);
  assert.equal(back.x, 640);
  assert.equal(back.y, 400);

  const clamped = normalizePoint(5000, -90, vp);
  assert.equal(clamped.x, 1);
  assert.equal(clamped.y, 0);
});

test('createStep keeps raw px and normalized coordinates in sync', () => {
  const step = createStep({ x: 320, y: 240, viewport: { width: 1280, height: 960 }, label: 'Click Save' });
  assert.equal(step.nx, 0.25);
  assert.equal(step.ny, 0.25);
  assert.equal(step.x, 320);
  assert.equal(step.y, 240);
  assert.equal(step.label, 'Click Save');
  assert.ok(step.scale >= 1 && step.scale <= 2.6);
});

test('session step CRUD respects MAX_STEPS and keeps updatedAt monotonic', () => {
  let session = createSession({ title: 'CRUD' });
  session.createdAt = 1000;
  session.updatedAt = 1000;

  for (let i = 0; i < MAX_STEPS; i += 1) {
    const res = addStep(session, { x: 10 + i, y: 10, label: `step ${i}` });
    assert.equal(res.added, true);
    session = res.session;
  }
  assert.equal(session.steps.length, MAX_STEPS);
  assert.equal(addStep(session, { x: 1, y: 1 }).added, false);

  const target = session.steps[1].id;
  session = updateStep(session, target, { label: 'renamed' }).session;
  assert.equal(session.steps[1].label, 'renamed');

  session = moveStep(session, target, 'up').session;
  assert.equal(session.steps[0].label, 'renamed');
  assert.equal(moveStep(session, target, 'up').moved, false);

  const before = session.steps.length;
  session = removeStep(session, target).session;
  assert.equal(session.steps.length, before - 1);
});

test('reconcileStepToFrame corrects a vertical mismatch without moving the x axis', () => {
  // Real-world case: at DPR 2 the frame is 2400x1568 for a 1200x800 viewport, so
  // only 784 CSS px of the page were captured. The click must be re-derived from
  // that, not from the 800 px innerHeight.
  const step = createStep({
    x: 470,
    y: 290,
    viewport: { width: 1200, height: 800 },
    devicePixelRatio: 2,
    regions: [{ x: 0.25, y: 0.345, w: 0.2, h: 0.05, mode: 'blur', source: 'auto' }],
  });

  const fixed = reconcileStepToFrame(step, { width: 2400, height: 1568 });
  assert.equal(fixed.viewport.width, 1200);
  assert.equal(fixed.viewport.height, 784);
  assert.equal(fixed.nx, round5(470 / 1200)); // x never moves
  assert.equal(fixed.ny, round5(290 / 784));
  assert.ok(fixed.ny > step.ny, 'click must move down in normalized space');

  const region = fixed.regions[0];
  assert.ok(region.y > 0.345);
  assert.ok(region.y + region.h <= 1.0000001);

  // A frame that already agrees must be returned untouched (same identity).
  const agreeing = { ...step, viewport: { width: 1200, height: 784 } };
  assert.equal(reconcileStepToFrame(agreeing, { width: 2400, height: 1568 }), agreeing);

  // DPR 1.5: frame 1800x1200 for a 1200x800 viewport is exact — no correction.
  const dpr15 = createStep({ x: 470, y: 290, viewport: { width: 1200, height: 800 }, devicePixelRatio: 1.5 });
  assert.equal(reconcileStepToFrame(dpr15, { width: 1800, height: 1200 }), dpr15);
});

function round5(value) {
  return Math.round(value * 1e5) / 1e5;
}

test('regions are normalized, clamped and convertible to pixel rects', () => {  const session = createSession({ steps: [{ x: 100, y: 100 }] });
  const stepId = session.steps[0].id;
  const { session: next } = addRegion(session, stepId, { x: 0.4, y: 0.2, w: 0.5, h: 0.5, mode: 'blur' });
  const region = next.steps[0].regions[0];

  assert.equal(region.mode, 'blur');
  assert.ok(region.x + region.w <= 1.0000001, 'region must not exceed the frame');
  assert.ok(region.y + region.h <= 1.0000001);

  const rect = regionToRect(region, 1000, 500);
  assert.ok(rect.left >= 0 && rect.top >= 0);
  assert.ok(rect.width > 0 && rect.height > 0);
  assert.ok(rect.left + rect.width <= 1000);
  assert.ok(rect.top + rect.height <= 500);

  const removed = removeRegion(next, stepId, 0).session;
  assert.equal(removed.steps[0].regions.length, 0);
});

/* -------------------------------- motion --------------------------------- */

test('cubicBezierEase is monotonic, clamped and hits the endpoints', () => {
  assert.equal(cubicBezierEase(0), 0);
  assert.equal(cubicBezierEase(1), 1);
  assert.equal(cubicBezierEase(-5), 0);
  assert.equal(cubicBezierEase(9), 1);

  let previous = -1;
  for (let i = 0; i <= 20; i += 1) {
    const value = cubicBezierEase(i / 20, EASINGS.smooth);
    assert.ok(value >= previous - 1e-6, 'easing must be monotonic');
    assert.ok(value >= 0 && value <= 1);
    previous = value;
  }
});

test('computeCamera keeps the focus point centred and inside the frame bounds', () => {
  const camera = computeCamera(0.5, 0.5, 2);
  assert.equal(camera.scale, 2);
  assert.equal(camera.tx, -0.5);
  assert.equal(camera.ty, -0.5);

  // A focus near the top-left corner must not allow the image to slide away.
  const corner = computeCamera(0, 0, 2);
  assert.equal(corner.tx, 0);
  assert.equal(corner.ty, 0);

  const bottomRight = computeCamera(1, 1, 2);
  assert.equal(bottomRight.tx, -1);
  assert.equal(bottomRight.ty, -1);

  // Out-of-range scale is clamped into the allowed window.
  assert.equal(computeCamera(0.3, 0.3, 99).scale, 2.6);
  assert.equal(computeCamera(0.3, 0.3, 0.1).scale, 1);
});

test('computeZoomKeyframe produces percentages in the legacy format', () => {
  const kf = computeZoomKeyframe({ x: 1600, y: -20 }, { width: 1280, height: 720 }, 5.0);
  assert.equal(kf.originXPercent, 100);
  assert.equal(kf.originYPercent, 0);
  assert.equal(kf.scale, 2.6);
  assert.ok(kf.durationMs > 0);
});

test('suggestScale grows for small targets and stays inside bounds', () => {
  const big = suggestScale({ width: 900, height: 600 }, { width: 1280, height: 800 });
  const small = suggestScale({ width: 60, height: 24 }, { width: 1280, height: 800 });
  assert.ok(small > big);
  assert.ok(big >= 1.15 && small <= 2.6);
  assert.equal(suggestScale(null, { width: 1280, height: 800 }), 1.55);
});

test('buildTrail produces a smooth, bounded cursor path', () => {
  const trail = buildTrail({ x: 0.1, y: 0.1 }, { x: 0.8, y: 0.6 }, 20);
  assert.equal(trail.length, 21);
  assert.deepEqual(trail[0], { t: 0, x: 0.1, y: 0.1 });
  assert.equal(trail[trail.length - 1].x, 0.8);
  assert.equal(trail[trail.length - 1].y, 0.6);
  for (const point of trail) {
    assert.ok(point.x >= 0 && point.x <= 1);
    assert.ok(point.y >= 0 && point.y <= 1);
  }

  // Zero-distance travel still yields a usable two-point trail.
  assert.equal(buildTrail({ x: 0.2, y: 0.2 }, { x: 0.2, y: 0.2 }).length, 2);
});

test('buildTimeline lays scenes end to end and lerpCamera stays bounded', () => {
  const session = createSession({
    steps: [
      { x: 100, y: 100, label: 'one', scale: 1.5, durationMs: 500 },
      { x: 900, y: 500, label: 'two', scale: 2, durationMs: 800 },
    ],
  });
  const timeline = buildTimeline(session);
  assert.equal(timeline.scenes.length, 2);
  assert.equal(timeline.scenes[0].startMs, 0);
  assert.equal(timeline.scenes[1].startMs, timeline.scenes[0].endMs);
  assert.ok(timeline.totalMs > 0);
  assert.equal(timeline.scenes[1].trail.length > 1, true);

  assert.equal(sceneAtTime(timeline, 0), 0);
  assert.equal(sceneAtTime(timeline, timeline.totalMs), 1);

  const mid = lerpCamera(timeline.scenes[0].camera, timeline.scenes[1].camera, 0.5);
  assert.ok(mid.scale >= 1.5 && mid.scale <= 2);
  assert.ok(mid.tx >= -2 && mid.tx <= 0);
});

/* --------------------------------- PII ----------------------------------- */

test('pii-redactor detects emails, API keys, tokens, cards and phones', () => {
  const sample = [
    'Owner: alice@acme.dev',
    'Token: sk-liveSecretKey9988',
    'Stripe: sk_live_51H8xQ2eZvKYlo2Cabc123',
    'Gh: ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789',
    'Card: 4242 4242 4242 4242',
    'Phone: 13800138000',
    'SSN: 123-45-6789',
    'Host: 192.168.1.20',
  ].join(' | ');

  const types = new Set(detectPiiMatches(sample).map((m) => m.type));
  for (const expected of ['email', 'api_key', 'card', 'phone', 'ssn', 'private_ip']) {
    assert.ok(types.has(expected), `expected to detect ${expected}`);
  }
  // Both Stripe key spellings must be caught.
  const keys = detectPiiMatches(sample).filter((m) => m.type === 'api_key').map((m) => m.value);
  assert.ok(keys.some((k) => k.startsWith('sk-live')), 'legacy hyphen key');
  assert.ok(keys.some((k) => k.startsWith('sk_live_')), 'modern underscore key');

  const redacted = redactText(sample);
  assert.ok(!redacted.includes('alice@acme.dev'));
  assert.ok(!redacted.includes('sk-liveSecretKey9988'));
  assert.ok(!redacted.includes('sk_live_51H8xQ2eZvKYlo2Cabc123'));
  assert.ok(!redacted.includes('4242 4242 4242 4242'));
  assert.ok(!redacted.includes('13800138000'));
  assert.ok(!redacted.includes('123-45-6789'));
});

test('pii-redactor resolves overlapping matches and honours rule filters', () => {
  const matches = detectPiiMatches('key sk-abcdefghijklmnop plus bob@mail.com');
  assert.equal(matches.length, 2);
  assert.ok(matches[0].index < matches[1].index);

  const onlyEmail = detectPiiMatches('bob@mail.com sk-abcdefghijklmnop', { enabledTypes: ['email'] });
  assert.equal(onlyEmail.length, 1);
  assert.equal(onlyEmail[0].type, 'email');

  const noEmail = redactText('bob@mail.com', { disabledTypes: ['email'] });
  assert.equal(noEmail, 'bob@mail.com');

  assert.equal(maskEmail('alice@acme.io'), 'a***e@acme.io');
  assert.deepEqual(detectPiiTypes('x bob@mail.com'), ['email']);
});

test('deepRedact walks nested objects without touching structure', () => {
  const input = { title: 'mail bob@mail.com', steps: [{ label: 'sk-abcdefghijklmnop', n: 3, nested: { v: '13800138000' } }] };
  const out = deepRedact(input);
  assert.equal(out.steps[0].n, 3);
  assert.ok(!JSON.stringify(out).includes('bob@mail.com'));
  assert.ok(!JSON.stringify(out).includes('sk-abcdefghijklmnop'));
  assert.ok(!JSON.stringify(out).includes('13800138000'));
});

test('mergeRegions merges overlapping boxes and pads each side', () => {
  const merged = mergeRegions(
    [
      { x: 0.1, y: 0.1, w: 0.2, h: 0.1 },
      { x: 0.25, y: 0.12, w: 0.2, h: 0.1 },
      { x: 0.8, y: 0.8, w: 0.1, h: 0.1 },
    ],
    0,
  );
  assert.equal(merged.length, 2);
  assert.ok(merged[0].w > 0.34);
  assert.ok(merged[0].x <= 0.1 + 1e-9);
});

/* -------------------- destructive pixel redaction ------------------------ */

/** Deterministic pseudo-random texture: real screenshots are not linear ramps, so
 *  a blur over a flat gradient would be a no-op and prove nothing. */
function noise(x, y) {
  const n = (x * 374761393 + y * 668265263) ^ 0x5bf03635;
  const v = ((n ^ (n >>> 13)) * 1274126177) & 0xff;
  return v;
}

function makeTestImage(width, height, painter = (x, y) => [noise(x, y), noise(x + 37, y + 11), noise(x + 91, y + 53)]) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4;
      const [r, g, b] = painter(x, y);
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
      data[i + 3] = 255;
    }
  }
  return { data, width, height };
}

test('pixelateRegion overwrites source pixels instead of stacking a layer', () => {
  const before = makeTestImage(64, 64, (x) => [x * 4, 255 - x * 4, (x * 7) % 255]);
  const after = makeTestImage(64, 64, (x) => [x * 4, 255 - x * 4, (x * 7) % 255]);
  const rect = { left: 8, top: 8, width: 32, height: 32 };

  pixelateRegion(after, rect, { blockSize: 8 });
  const report = redactionCoverage(before, after, [{ x: 8 / 64, y: 8 / 64, w: 32 / 64, h: 32 / 64, mode: 'pixelate' }]);

  assert.equal(report.total, 32 * 32);
  assert.ok(report.ratio > 0.95, `expected >95% of pixels rewritten, got ${report.ratio}`);

  // Pixels outside the rect must be untouched.
  const i = (63 * 64 + 63) * 4;
  assert.equal(after.data[i], before.data[i]);
});

test('blurRegion averages neighbours and leaves the outside intact', () => {
  const source = makeTestImage(48, 48);
  const after = makeTestImage(48, 48);
  blurRegion(after, { left: 4, top: 4, width: 24, height: 24 }, { radius: 4 });

  let changed = 0;
  for (let y = 4; y < 28; y += 1) {
    for (let x = 4; x < 28; x += 1) {
      const i = (y * 48 + x) * 4;
      if (after.data[i] !== source.data[i]) changed += 1;
    }
  }
  assert.ok(changed > 400, `blur must rewrite the interior, only ${changed} changed`);

  const outside = (47 * 48 + 47) * 4;
  assert.equal(after.data[outside], source.data[outside]);
});

/**
 * Builds a "document" image: white page with dark text-like stripes, the exact case
 * where a weak blur leaves the content guessable.
 */
function makeTextImage(width = 240, height = 60, { stripe = 7, inkHeight = 999 } = {}) {
  return makeTestImage(width, height, (x, y) => {
    const inInk = y < inkHeight && x % stripe < stripe - 3;
    return inGray(inInk ? 18 : 246);
  });
}

function inGray(v) {
  return [v, v, v];
}

/** Variance of the red channel across a rect — a proxy for "is text still legible". */
function varianceIn(image, rect) {
  const { data, width } = image;
  const values = [];
  for (let y = rect.top; y < rect.top + rect.height; y += 1) {
    for (let x = rect.left; x < rect.left + rect.width; x += 1) {
      values.push(data[(y * width + x) * 4]);
    }
  }
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  return values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length;
}

/** Widest single-row swing inside a rect — text leaves high-contrast edges behind. */
function maxRowContrast(image, rect) {
  const { data, width } = image;
  let worst = 0;
  for (let y = rect.top; y < rect.top + rect.height; y += 1) {
    let min = 255;
    let max = 0;
    for (let x = rect.left; x < rect.left + rect.width; x += 1) {
      const v = data[(y * width + x) * 4];
      if (v < min) min = v;
      if (v > max) max = v;
    }
    worst = Math.max(worst, max - min);
  }
  return worst;
}

/**
 * Threshold for "the text is no longer readable". Solid 18/246 stripes swing 228;
 * after a real blur the interior settles into a narrow grey band, so anything under
 * ~40 means the glyph shapes are gone. Blurred codec noise sits around 20–30.
 */
const LEGIBLE_CONTRAST = 40;

test('blurRegion samples outside the rect so a short region still flattens the text', () => {
  // Regression: the first implementation clamped neighbour sampling to the rect
  // itself, so a 30 px-tall region with a 10 px radius averaged mostly its own
  // pixels and the text stayed readable.
  const W = 240;
  const H = 60;
  const box = { left: 8, top: 10, width: 224, height: 36 };
  const radius = 10;

  const before = makeTextImage(W, H);
  const after = makeTextImage(W, H);

  assert.ok(varianceIn(before, box) > 5000, 'fixture must look like text');
  assert.ok(maxRowContrast(before, box) > 200, 'fixture must have real contrast');

  blurRegion(after, box, { radius });

  // Measure the interior only: within `radius` of an edge the blur legitimately
  // pulls in a little surrounding page content, which is not a leak.
  const interior = { left: box.left, top: box.top + radius, width: box.width, height: box.height - radius * 2 };
  const varianceBefore = varianceIn(before, interior);
  const varianceAfter = varianceIn(after, interior);
  assert.ok(varianceAfter < varianceBefore / 50, `blur too weak: ${varianceBefore} → ${varianceAfter}`);

  // And no single row may still show a text-like edge.
  assert.ok(maxRowContrast(after, interior) < LEGIBLE_CONTRAST, `text edges survive: contrast ${maxRowContrast(after, interior)}`);

  // Every pixel of the region must be rewritten (a partially blurred token leaks).
  let untouched = 0;
  for (let y = box.top; y < box.top + box.height; y += 1) {
    for (let x = box.left; x < box.left + box.width; x += 1) {
      const i = (y * W + x) * 4;
      if (after.data[i] === before.data[i] && after.data[i + 1] === before.data[i + 1]) untouched += 1;
    }
  }
  const total = box.width * box.height;
  assert.ok(untouched < total * 0.02, `${untouched}/${total} pixels left identical`);
});

test('applyRedactions default blur radius destroys text-like content', () => {
  const W = 240;
  const H = 60;
  const image = makeTextImage(W, H);
  const region = { x: 8 / W, y: 10 / H, w: 224 / W, h: 36 / H, mode: 'blur' };
  const interior = { left: 8, top: 20, width: 224, height: 16 };

  const before = varianceIn(image, interior);
  // The default path used by recorder auto-redaction and every export.
  applyRedactions(image, [region]);
  const after = varianceIn(image, interior);

  assert.ok(after < before / 50, `default blur too weak: ${before} → ${after}`);
  assert.ok(maxRowContrast(image, interior) < LEGIBLE_CONTRAST, "default blur must erase text edges");
});

test('applyRedactions handles pixelate, blur and solid modes together', () => {
  const width = 100;
  const height = 80;
  const image = makeTestImage(width, height);
  const before = new Uint8ClampedArray(image.data);
  const regions = [
    { x: 0.05, y: 0.05, w: 0.2, h: 0.2, mode: 'pixelate' },
    { x: 0.4, y: 0.3, w: 0.2, h: 0.2, mode: 'blur' },
    { x: 0.7, y: 0.6, w: 0.2, h: 0.3, mode: 'solid' },
  ];
  applyRedactions(image, regions);

  const covered = regions.reduce((sum, r) => {
    const rect = regionToRect(r, width, height);
    return sum + rect.width * rect.height;
  }, 0);

  let changed = 0;
  let outsideChanged = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4;
      const inside = regions.some((r) => {
        const rect = regionToRect(r, width, height);
        return x >= rect.left && x < rect.left + rect.width && y >= rect.top && y < rect.top + rect.height;
      });
      if (image.data[i] !== before[i]) {
        if (inside) changed += 1;
        else outsideChanged += 1;
      }
    }
  }

  assert.equal(outsideChanged, 0, 'pixels outside every region must stay untouched');
  // Noise input means nearly every covered pixel changes; allow a small margin.
  assert.ok(changed > covered * 0.9, `only ${changed} of ~${Math.round(covered)} covered pixels changed`);
});

/* -------------------------------- storage -------------------------------- */

test('memory backend stores, lists and deletes sessions with their frames', async () => {
  resetMemoryBackend();
  const backend = getBackend();
  assert.equal(backend.kind, 'memory');

  const session = createSession({ title: 'Storage test', steps: [{ x: 10, y: 10 }] });
  await saveSession(session);

  const listed = await listSessions();
  assert.equal(listed.length, 1);
  assert.equal(listed[0].title, 'Storage test');

  const stepId = session.steps[0].id;
  await saveFrame({
    sessionId: session.id,
    stepId,
    dataUrl: 'data:image/webp;base64,AAAA',
    width: 100,
    height: 80,
  });

  const frames = await loadSessionFrames(session.id);
  assert.equal(frames.size, 1);
  assert.ok(frames.get(stepId).dataUrl.startsWith('data:image/webp'));

  await deleteSession(session.id);
  assert.equal((await listSessions()).length, 0);
  assert.equal((await loadSessionFrames(session.id)).size, 0);
});

test('base64 helpers round-trip binary payloads', () => {
  const bytes = Uint8Array.from([0, 1, 2, 250, 251, 252, 253, 254, 255]);
  const b64 = bytesToBase64(bytes);
  const back = dataUrlToBytes(`data:application/octet-stream;base64,${b64}`);
  assert.deepEqual([...back], [...bytes]);
  assert.deepEqual([...dataUrlToBytes(b64)], [...bytes]);
});

test('sanitizeImportedSession repairs malformed imports', () => {
  const session = sanitizeImportedSession({
    title: '  Imported  ',
    steps: Array.from({ length: 90 }, (_, i) => ({ x: i, y: i, label: `s${i}` })),
  });
  assert.equal(session.title, 'Imported');
  assert.equal(session.steps.length, MAX_STEPS);
  assert.ok(session.steps.every((s) => Number.isFinite(s.nx) && s.nx >= 0 && s.nx <= 1));
});

/* ------------------------------- exporter -------------------------------- */

function sampleSession() {
  return createSession({
    title: 'Billing Flow <Demo>',
    viewport: { width: 1280, height: 800 },
    steps: [
      { x: 400, y: 200, label: 'Contact admin@acme.io', viewport: { width: 1280, height: 800 } },
      { x: 900, y: 500, label: 'Paste sk-liveSecretKey9988', viewport: { width: 1280, height: 800 } },
    ],
  });
}

test('html exporter emits a self-contained file with no external requests', () => {
  const html = exportInteractiveHtml(sampleSession(), { autoplay: true });
  const size = estimateExportSize(html);

  assert.ok(html.startsWith('<!DOCTYPE html>'));
  assert.ok(html.includes('id="clickdemo-data"'));
  assert.ok(html.includes('cd-stage'));

  // PII never reaches the artifact, in text or in escaped form.
  assert.ok(!html.includes('admin@acme.io'));
  assert.ok(!html.includes('sk-liveSecretKey9988'));

  // Zero network dependencies.
  assert.ok(!/<(script|link|img)[^>]+https?:\/\//i.test(html), 'no remote script/link/img');
  assert.ok(!html.includes('@import'));
  assert.ok(!html.includes('fonts.googleapis'));
  assert.ok(size.kb > 0 && size.kb < 200, `unexpected size ${size.kb} KB`);
});

test('html exporter escapes the JSON payload so it cannot break out of the script tag', () => {
  const session = createSession({
    title: '</script><script>alert(1)</script>',
    steps: [{ x: 10, y: 10, label: '</script><img src=x onerror=alert(1)>' }],
  });
  const html = exportInteractiveHtml(session);

  const payload = html.split('id="clickdemo-data">')[1].split('</script>')[0];
  assert.ok(!payload.includes('</script>'), 'payload must not contain a closing script tag');
  assert.ok(!html.includes('<script>alert(1)'));
  assert.ok(html.includes('&lt;script&gt;') || html.includes('\\u003c'));
});

test('html exporter inlines frames as data URLs and references them per scene', () => {
  const session = sampleSession();
  const frames = new Map([[session.steps[0].id, { dataUrl: 'data:image/webp;base64,AAAA' }]]);
  const html = exportInteractiveHtml(session, { frames });

  assert.ok(html.includes('data:image/webp;base64,AAAA'));
  const payload = JSON.parse(html.split('id="clickdemo-data">')[1].split('</script>')[0]);
  assert.ok(payload.frames.f0);
  assert.equal(payload.scenes.length, 2);
  assert.ok(payload.scenes[0].camera.scale >= 1);
});

test('embed mode hides the chrome and produces a smaller document', () => {
  const session = sampleSession();
  const full = exportInteractiveHtml(session, { mode: 'full' });
  const embed = exportInteractiveHtml(session, { mode: 'embed' });
  assert.ok(embed.length < full.length);
  assert.ok(embed.includes('cd-embed'));
  assert.ok(!full.includes('body class="cd-embed"'));
});

test('gallery and JSON exports are valid and redacted', () => {
  const session = sampleSession();
  const gallery = exportGalleryHtml([{ title: 'Demo <1>', description: 'mail a@b.co', href: 'demo.html', steps: 3 }]);
  assert.ok(gallery.includes('&lt;1&gt;'));
  assert.ok(!gallery.includes('a@b.co'));

  const json = JSON.parse(exportSessionJson(session));
  assert.equal(json.steps.length, 2);
  assert.ok(!JSON.stringify(json).includes('admin@acme.io'));
});

/* ------------------------------- encoders -------------------------------- */

test('GIF encoder writes a valid header, frame count and trailer', () => {
  const width = 16;
  const height = 12;
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    rgba[i * 4] = (i * 7) % 255;
    rgba[i * 4 + 1] = (i * 3) % 255;
    rgba[i * 4 + 2] = 180;
    rgba[i * 4 + 3] = 255;
  }

  const bytes = encodeGif([rgba, rgba], width, height, { delayMs: 100 });
  const header = String.fromCharCode(...bytes.subarray(0, 6));
  assert.equal(header, 'GIF89a');

  // Logical screen descriptor carries width/height little-endian.
  assert.equal(bytes[6] | (bytes[7] << 8), width);
  assert.equal(bytes[8] | (bytes[9] << 8), height);
  assert.equal(bytes[bytes.length - 1], 0x3b, 'trailer');

  // Two image descriptors + the Netscape loop block.
  let descriptors = 0;
  let graphicsControls = 0;
  for (let i = 0; i < bytes.length - 1; i += 1) {
    if (bytes[i] === 0x2c) descriptors += 1;
    if (bytes[i] === 0x21 && bytes[i + 1] === 0xf9) graphicsControls += 1;
  }
  assert.ok(descriptors >= 2);
  assert.ok(graphicsControls >= 2);

  assert.ok(bytes.length > 200);
  assert.ok(new GifEncoder(4, 4).frames.length === 0);
});

test('chooseAvcLevel picks a level that can carry the frame size', () => {
  // 1280x800 = 1,024,000 px > level 3.1's 921,600 budget — the exact configuration
  // WebCodecs rejects, which is why this helper exists.
  const hd = chooseAvcLevel(1280, 800);
  assert.notEqual(hd.codec, 'avc1.42001f');
  assert.ok(hd.maxCodedArea >= 1280 * 800);

  // 640x360 comfortably fits level 3.1.
  assert.equal(chooseAvcLevel(640, 360).codec, 'avc1.42001f');

  // 1920x1080 needs level 4.x.
  const fhd = chooseAvcLevel(1920, 1080);
  assert.ok(fhd.maxCodedArea >= 1920 * 1080);
  assert.ok(parseInt(fhd.codec.slice(-2), 16) > 0x1f);

  // Every level must produce a well-formed 7-part codec string.
  for (const [w, h] of [[320, 240], [640, 360], [1280, 800], [1920, 1080], [2560, 1440]]) {
    assert.match(chooseAvcLevel(w, h).codec, /^avc1\.[0-9a-f]{6}$/, `${w}x${h}`);
  }
});

test('fitFrameSize keeps dimensions even and inside the area cap', () => {
  const big = fitFrameSize(3840, 2160);
  assert.equal(big.width % 2, 0);
  assert.equal(big.height % 2, 0);
  assert.ok(big.width * big.height <= 1920 * 1080 + 4);

  const odd = fitFrameSize(1281, 801);
  assert.equal(odd.width % 2, 0);
  assert.equal(odd.height % 2, 0);

  const tiny = fitFrameSize(1, 1);
  assert.ok(tiny.width >= 2 && tiny.height >= 2);
});

test('MP4 muxer writes ftyp, mdat and moov boxes in the right order', () => {
  const avcC = Uint8Array.from([1, 0x42, 0, 0x1f, 0xff, 0xe1, 0, 4, 0x67, 0x42, 0, 0x1f, 1, 0, 4, 0x68, 0xce, 0x3c, 0x80]);
  const samples = [
    { data: Uint8Array.from([1, 2, 3, 4]), isKey: true, durationUs: 33333 },
    { data: Uint8Array.from([5, 6, 7, 8, 9]), isKey: false, durationUs: 33333 },
  ];
  const bytes = muxMp4({ width: 640, height: 360, fps: 30, avcC, samples });

  const type = (offset) => String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
  assert.equal(type(0), 'ftyp');

  const ftypSize = new DataView(bytes.buffer).getUint32(0);
  assert.equal(type(ftypSize), 'mdat');

  const mdatSize = new DataView(bytes.buffer).getUint32(ftypSize);
  assert.equal(mdatSize, 8 + 9, 'mdat must contain exactly the sample payloads');
  assert.equal(type(ftypSize + mdatSize), 'moov');

  // The sample bytes must appear verbatim inside mdat.
  const mdatBody = bytes.subarray(ftypSize + 8, ftypSize + mdatSize);
  assert.deepEqual([...mdatBody], [1, 2, 3, 4, 5, 6, 7, 8, 9]);

  // moov must reference the track and the avcC.
  const moovText = String.fromCharCode(...bytes.subarray(ftypSize + mdatSize)).toLowerCase();
  for (const inner of ['trak', 'avc1', 'stsd', 'stco', 'stts', 'mvhd']) {
    assert.ok(moovText.includes(inner), `moov missing ${inner}`);
  }
});

test('drawTimelineFrame renders without throwing on a stub 2D context', () => {
  const calls = [];
  const ctx = new Proxy(
    {},
    {
      get(_, prop) {
        if (prop === 'canvas') return { width: 320, height: 200 };
        return (...args) => {
          calls.push([prop, ...args]);
        };
      },
      set() {
        return true;
      },
    },
  );

  const session = createSession({ steps: [{ x: 100, y: 100 }, { x: 600, y: 400 }] });
  const timeline = buildTimeline(session);
  drawTimelineFrame(ctx, timeline, {}, 0, 320, 200);
  drawTimelineFrame(ctx, timeline, {}, timeline.totalMs / 2, 320, 200);
  drawTimelineFrame(ctx, timeline, {}, timeline.totalMs - 1, 320, 200);

  assert.ok(calls.some(([name]) => name === 'fillRect'));
  assert.ok(calls.some(([name]) => name === 'fillText' || name === 'drawImage'));
});

/* ---------------------------- docs consistency --------------------------- */

test('README and docs mention the real entry points', () => {
  const readme = readFileSync(resolve(ROOT, 'README.md'), 'utf8');
  // The docs must let a reader find the code: the module table names every core file
  // and the install steps name the manifest directory.
  for (const file of ['model.js', 'motion-engine.js', 'pii-redactor.js', 'storage.js', 'html-exporter.js', 'gif-encoder.js', 'mp4-muxer.js', 'service-worker.js', 'recorder.js']) {
    assert.ok(readme.includes(file), `README does not mention ${file}`);
  }
  assert.ok(/manifest/i.test(readme), 'README must mention the manifest');
  assert.ok(readme.includes('packages/studio/'), 'README must point at the Studio source');

  // The docs must name a working command, not a specific spelling of it.
  assert.ok(
    /node (?:scripts\/test\.mjs|--test tests\/)/.test(readme),
    'README must document how to run the tests',
  );
  assert.ok(readme.includes('chrome://extensions'), 'README must document how to load the unpacked extension');

  for (const doc of ['docs/ARCHITECTURE.md', 'docs/PRIVACY.md', 'docs/USAGE.md', 'LICENSE']) {
    assert.ok(existsSync(resolve(ROOT, doc)), `missing ${doc}`);
  }

  const roadmap = readFileSync(resolve(ROOT, 'ROADMAP.md'), 'utf8');
  assert.ok(roadmap.includes('P0') && roadmap.includes('P1') && roadmap.includes('P2'));
});

/* ------------------------------- CLI sample ------------------------------ */

test('html-exporter --sample writes a file that can be opened directly', () => {
  const outDir = resolve(ROOT, 'dist');
  mkdirSync(outDir, { recursive: true });
  const html = exportInteractiveHtml(
    {
      title: 'Sample Product Tour',
      viewport: { width: 1280, height: 800 },
      steps: [
        { label: 'Click Connect Workspace (user@example.com)', x: 320, y: 180, viewport: { width: 1280, height: 800 } },
        { label: 'Paste API token sk-demo123456789', x: 760, y: 410, viewport: { width: 1280, height: 800 } },
      ],
    },
    { autoplay: true },
  );
  const path = resolve(outDir, 'sample-demo.html');
  writeFileSync(path, html, 'utf8');
  assert.ok(existsSync(path));
  assert.ok(readFileSync(path, 'utf8').includes('clickdemo-data'));
  assert.ok(clamp(1.2, 0, 1) === 1);
});

/* ------------------------- production regressions ------------------------- */

test('normalizeRegion preserves solid, blur and pixelate modes and updateRegion switches modes', () => {
  assert.equal(normalizeRegion({ x: 0.1, y: 0.1, w: 0.2, h: 0.2, mode: 'solid' }).mode, 'solid');
  assert.equal(normalizeRegion({ x: 0.1, y: 0.1, w: 0.2, h: 0.2, mode: 'blur' }).mode, 'blur');
  assert.equal(normalizeRegion({ x: 0.1, y: 0.1, w: 0.2, h: 0.2, mode: 'pixelate' }).mode, 'pixelate');
  assert.equal(normalizeRegion({ x: 0.1, y: 0.1, w: 0.2, h: 0.2, mode: 'unknown' }).mode, 'pixelate');

  let session = createSession({ steps: [{ x: 100, y: 100, regions: [{ x: 0.1, y: 0.1, w: 0.2, h: 0.1, mode: 'solid' }] }] });
  const stepId = session.steps[0].id;
  assert.equal(session.steps[0].regions[0].mode, 'solid');
  session = updateRegion(session, stepId, 0, { mode: 'blur' }).session;
  assert.equal(session.steps[0].regions[0].mode, 'blur');
});

test('moveStepTo and duplicateStep preserve step order and respect MAX_STEPS', () => {
  let session = createSession({
    steps: [
      { x: 10, y: 10, label: 'A', kind: 'navigate', holdMs: 2500 },
      { x: 20, y: 20, label: 'B', kind: 'input' },
      { x: 30, y: 30, label: 'C', kind: 'submit' },
    ],
  });
  assert.equal(session.steps[0].kind, 'navigate');
  assert.equal(session.steps[0].holdMs, 2500);

  session = moveStepTo(session, 2, 0).session;
  assert.deepEqual(session.steps.map((s) => s.label), ['C', 'A', 'B']);

  const dup = duplicateStep(session, session.steps[1].id);
  assert.equal(dup.duplicated, true);
  assert.equal(dup.session.steps.length, 4);
  assert.equal(dup.session.steps[2].label, 'A (copy)');
  assert.notEqual(dup.session.steps[1].id, dup.session.steps[2].id);
});

test('reconcileRegionsToFrame adjusts vertical coordinates before capture-time redaction', () => {
  const adjusted = reconcileRegionsToFrame(
    [{ x: 0.2, y: 0.4, w: 0.3, h: 0.05, mode: 'blur', source: 'auto' }],
    { width: 1200, height: 800 },
    { width: 2400, height: 1568 },
  );
  assert.equal(adjusted.length, 1);
  assert.ok(adjusted[0].y > 0.4, 'region y must scale down to captured height');
  assert.ok(adjusted[0].y + adjusted[0].h <= 1.000001);
});

test('mergeRegions merges transitive overlaps and clamps boxes inside 0..1', () => {
  const merged = mergeRegions(
    [
      { x: 0.0, y: 0.0, w: 0.2, h: 0.1, mode: 'blur' },
      { x: 0.3, y: 0.0, w: 0.2, h: 0.1, mode: 'blur' },
      { x: 0.15, y: 0.02, w: 0.2, h: 0.1, mode: 'blur' }, // bridges box 1 and box 2
      { x: 0.95, y: 0.95, w: 0.1, h: 0.1, mode: 'solid' }, // near bottom-right corner
    ],
    0.01,
  );
  assert.equal(merged.length, 2);
  for (const box of merged) {
    assert.ok(box.x >= 0 && box.y >= 0);
    assert.ok(box.x + box.w <= 1.000001, `box x+w exceeded 1: ${box.x + box.w}`);
    assert.ok(box.y + box.h <= 1.000001, `box y+h exceeded 1: ${box.y + box.h}`);
  }
});

test('projectPoint maps image coordinates into zoomed stage coordinates', () => {
  const cam = computeCamera(0.25, 0.25, 2);
  const p = projectPoint({ x: 0.25, y: 0.25 }, cam);
  assert.equal(p.x, 0.5);
  assert.equal(p.y, 0.5);

  const tl = computeCamera(0.1, 0.1, 2);
  const pTl = projectPoint({ x: 0.1, y: 0.1 }, tl);
  assert.equal(pTl.x, 0.2);
  assert.equal(pTl.y, 0.2);

  // buildTimeline honors per-session motion curve and per-step holdMs.
  const session = createSession({
    motion: 'spring',
    steps: [{ x: 100, y: 100, holdMs: 3100 }],
  });
  const tl2 = buildTimeline(session);
  assert.equal(tl2.easing, 'spring');
  assert.equal(tl2.scenes[0].holdMs, 3100);
});

test('deleteFrame removes individual frames and parseImportedBundle restores frames with fresh IDs', async () => {
  resetMemoryBackend();
  const session = createSession({
    title: 'Bundle Test',
    steps: [
      { x: 100, y: 100, label: 'One' },
      { x: 200, y: 200, label: 'Two' },
    ],
  });
  await saveSession(session);
  const f1 = await saveFrame({ sessionId: session.id, stepId: session.steps[0].id, dataUrl: 'data:image/webp;base64,AAAA', width: 10, height: 10 });
  await saveFrame({ sessionId: session.id, stepId: session.steps[1].id, dataUrl: 'data:image/webp;base64,BBBB', width: 10, height: 10 });

  await deleteFrame(f1);
  const remaining = await loadSessionFrames(session.id);
  assert.equal(remaining.size, 1);
  assert.ok(remaining.has(session.steps[1].id));

  const bundleText = exportSessionJson(session, { frames: { [session.steps[0].id]: 'data:image/webp;base64,CCCC' } });
  const parsed = parseImportedBundle(JSON.parse(bundleText));
  assert.notEqual(parsed.session.id, session.id);
  assert.equal(parsed.session.steps.length, 2);
  assert.equal(parsed.frames[parsed.session.steps[0].id], 'data:image/webp;base64,CCCC');
});

test('html exporter renders interactive hotspot, step notes, camera projection and watermark-free option', () => {
  const session = createSession({
    title: 'Hotspot Demo',
    steps: [
      { x: 200, y: 150, label: 'Click billing', note: 'Contact owner@acme.dev for access', viewport: { width: 1280, height: 800 }, scale: 1.8 },
      { x: 900, y: 500, label: 'Save', viewport: { width: 1280, height: 800 }, scale: 1.5 },
    ],
  });
  const html = exportInteractiveHtml(session, { watermark: false });
  assert.ok(html.includes('data-cd="hotspot"'), 'must render clickable hotspot button');
  assert.ok(html.includes('data-cd="fullscreen"'), 'must render fullscreen toggle');
  assert.ok(html.includes('placeProjected'), 'player runtime must project cursor/hotspot through camera');
  assert.ok(!html.includes('<div class="cd-foot">'), 'watermark: false must omit the footer element');
  assert.ok(!html.includes('Made with'), 'watermark: false must omit the footer credit');
  assert.ok(!html.includes('owner@acme.dev'), 'step note PII must be redacted');
  const payload = JSON.parse(html.split('id="clickdemo-data">')[1].split('</script>')[0]);
  assert.ok(payload.scenes[0].note.includes('[EMAIL]'));
});

test('MP4 muxer writes tkhd duration in mvhd millisecond timescale (not microseconds)', () => {
  const avcC = Uint8Array.from([1, 0x42, 0, 0x1f, 0xff, 0xe1, 0, 4, 0x67, 0x42, 0, 0x1f, 1, 0, 4, 0x68, 0xce, 0x3c, 0x80]);
  // 30 frames at 33,333 us = ~1,000,000 us = 1,000 ms
  const samples = Array.from({ length: 30 }, (_, i) => ({
    data: Uint8Array.from([1, 2, 3, 4]),
    isKey: i === 0,
    durationUs: 33333,
  }));
  const bytes = muxMp4({ width: 640, height: 360, fps: 30, avcC, samples });
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // Locate mvhd and tkhd boxes inside bytes and compare their duration fields.
  const findBox = (fourcc) => {
    for (let i = 0; i <= bytes.length - 8; i += 1) {
      if (String.fromCharCode(bytes[i + 4], bytes[i + 5], bytes[i + 6], bytes[i + 7]) === fourcc) return i;
    }
    return -1;
  };
  const mvhdAt = findBox('mvhd');
  const tkhdAt = findBox('tkhd');
  assert.ok(mvhdAt > 0 && tkhdAt > 0);
  // mvhd v0: header(8) + ver/flags(4) + creation(4) + mod(4) + timescale(4) + duration(4)
  const mvhdTimescale = view.getUint32(mvhdAt + 20);
  const mvhdDuration = view.getUint32(mvhdAt + 24);
  // tkhd v0: header(8) + ver/flags(4) + creation(4) + mod(4) + trackId(4) + reserved(4) + duration(4)
  const tkhdDuration = view.getUint32(tkhdAt + 28);
  assert.equal(mvhdTimescale, 1000);
  assert.equal(tkhdDuration, mvhdDuration, 'tkhd duration must match mvhd millisecond timescale');
  assert.ok(tkhdDuration >= 990 && tkhdDuration <= 1010, `expected ~1000ms, got ${tkhdDuration}`);
});

test('GIF/MP4 presets and drawTimelineFrame camera projection & captions work cleanly', () => {
  for (const key of ['compact', 'balanced', 'high']) {
    assert.ok(GIF_PRESETS[key].width >= 320 && GIF_PRESETS[key].fps >= 8);
    assert.ok(MP4_PRESETS[key].maxWidth >= 640 && MP4_PRESETS[key].fps >= 20);
  }

  const calls = [];
  const ctx = new Proxy(
    {},
    {
      get(_, prop) {
        if (prop === 'canvas') return { width: 640, height: 400 };
        if (prop === 'measureText') return (t) => ({ width: String(t).length * 7 });
        return (...args) => calls.push([prop, ...args]);
      },
      set() {
        return true;
      },
    },
  );
  // Step at (0.25, 0.25) zoomed 2x -> camera projects (0.25, 0.25) to exact center (0.5, 0.5) = (320, 200)
  const session = createSession({
    stageStyle: 'bleed',
    steps: [{ x: 320, y: 200, viewport: { width: 1280, height: 800 }, scale: 2, label: 'Click billing' }],
  });
  const timeline = buildTimeline(session);
  drawTimelineFrame(ctx, timeline, {}, timeline.scenes[0].durationMs + 100, 640, 400, { showLabels: true, stageStyle: 'bleed' });

  // Cursor translate should land at projected center (320, 200), NOT raw (160, 100)!
  const translates = calls.filter(([name]) => name === 'translate');
  assert.ok(
    translates.some(([, x, y]) => Math.abs(x - 320) < 1 && Math.abs(y - 200) < 1),
    `expected cursor translate at projected center (320, 200), got ${JSON.stringify(translates)}`,
  );
  // Caption overlay should draw the step label.
  const texts = calls.filter(([name]) => name === 'fillText').map(([, t]) => t);
  assert.ok(texts.includes('Click billing'), 'showLabels should render step caption');
});

test('suggestScaleForStep, 3-phase cursor gestures, and clear zoom-in / pull-out choreography', () => {
  const vp = { width: 1280, height: 800 };
  const smallBtn = suggestScaleForStep({ kind: 'submit', rect: { left: 100, top: 100, width: 90, height: 32 } }, vp);
  const medInput = suggestScaleForStep({ kind: 'input', rect: { left: 200, top: 200, width: 640, height: 44 } }, vp);
  const bigPanel = suggestScaleForStep({ kind: 'click', rect: { left: 0, top: 0, width: 1100, height: 500 } }, vp);
  const resultStep = suggestScaleForStep({ kind: 'result', rect: { left: 100, top: 100, width: 80, height: 30 } }, vp);

  assert.ok(smallBtn >= 1.75 && smallBtn <= 2.15, `expected small button 1.75-2.15x, got ${smallBtn}`);
  assert.ok(medInput >= 1.35 && medInput <= 1.65, `expected wide input 1.35-1.65x, got ${medInput}`);
  assert.equal(bigPanel, 1, 'giant panel should stay at 1.0x overview');
  assert.equal(resultStep, 1, 'result step should stay at 1.0x overview');

  assert.deepEqual(cursorGesturesForStep('input'), { move: 'arrow', hover: 'hover-text', click: 'click-text' });
  assert.deepEqual(cursorGesturesForStep('submit'), { move: 'arrow', hover: 'hover-hand', click: 'click-hand' });
  assert.deepEqual(cursorGesturesForStep('result'), { move: 'none', hover: 'none', click: 'none' });
  assert.equal(cursorKindForStep('input'), 'text');
  assert.equal(cursorKindForStep('submit'), 'pointer');
  assert.equal(cursorKindForStep('result'), 'none');

  const session = createSession({
    steps: [
      { kind: 'input', pageUrl: 'https://a.test/form', x: 300, y: 200, rect: { left: 220, top: 180, width: 320, height: 40 }, viewport: vp, scale: 1.7, durationMs: 1100, holdMs: 1400, label: 'Email' },
      { kind: 'submit', pageUrl: 'https://a.test/confirm', x: 1050, y: 650, rect: { left: 980, top: 630, width: 140, height: 40 }, viewport: vp, scale: 1.85, durationMs: 1100, holdMs: 1400, label: 'Confirm' },
      { kind: 'click', pageUrl: 'https://a.test/confirm', x: 640, y: 400, rect: { left: 40, top: 40, width: 1100, height: 500 }, viewport: vp, zoomEnabled: false, scale: 1.0, durationMs: 900, holdMs: 1200, label: 'Overview click' },
      { kind: 'result', pageUrl: 'https://a.test/done', x: 640, y: 400, viewport: vp, scale: 1.0, durationMs: 600, label: 'Done' },
    ],
  });
  const timeline = buildTimeline(session);
  assert.equal(timeline.scenes[0].transition, 'focus');
  assert.equal(timeline.scenes[1].transition, 'focus');
  assert.equal(timeline.scenes[2].transition, 'overview');
  assert.equal(timeline.scenes[3].transition, 'result');

  // Phase 1 (move, t = 0.2): 1.0x overview + arrow cursor gliding toward target
  const s0Move = sampleTimelineState(timeline, 1100 * 0.2);
  assert.equal(s0Move.camera.scale, 1);
  assert.equal(s0Move.cursorPhase, 'move');
  assert.equal(s0Move.cursorGesture, 'arrow');

  // Phase 2 (hover, t = 0.50): switched visibly to hover-text I-beam while still in overview before zoom kicks in
  const s0Hover = sampleTimelineState(timeline, 1100 * 0.50);
  assert.equal(s0Hover.camera.scale, 1);
  assert.equal(s0Hover.cursorPhase, 'hover');
  assert.equal(s0Hover.cursorGesture, 'hover-text');
  assert.ok(s0Hover.targetHighlightAlpha > 0.3, 'target box should illuminate during hover beat');

  // Phase 3 (push-in zoom, t = 0.72): camera smoothly zooms in toward 1.7x
  const s0Zoom = sampleTimelineState(timeline, 1100 * 0.72);
  assert.ok(s0Zoom.camera.scale > 1.3 && s0Zoom.camera.scale < 1.7, `expected mid-zoom scale, got ${s0Zoom.camera.scale}`);

  // Phase 4 (click press, t = 0.85): zoomed in + click-text gesture + press compression + ripples
  const s1Start = timeline.scenes[1].startMs;
  const s1Dur = timeline.scenes[1].durationMs;
  const s1Press = sampleTimelineState(timeline, s1Start + s1Dur * 0.85);
  assert.equal(s1Press.camera.scale, 1.85);
  assert.equal(s1Press.cursorPhase, 'click');
  assert.equal(s1Press.cursorGesture, 'click-hand');
  assert.ok(s1Press.cursorScale < 0.88, `expected press compression < 0.88, got ${s1Press.cursorScale}`);
  const s1Ripple = sampleTimelineState(timeline, s1Start + s1Dur * 0.94);
  assert.ok(s1Ripple.rippleInner >= 0 && s1Ripple.rippleOuter >= 0, 'both inner and outer ripples should fire');

  // Phase 5 (pull-back at end of hold before next step): smoothly returns to 1.0x overview!
  const s1PullOut = sampleTimelineState(timeline, s1Start + s1Dur + 1400 * 0.98);
  assert.ok(s1PullOut.camera.scale <= 1.05, `expected smooth pull-back to ~1.0x before next step, got ${s1PullOut.camera.scale}`);

  // Result scene hides cursor/hotspot and settles at 1.0x overview.
  const s3End = sampleTimelineState(timeline, timeline.scenes[3].startMs + 600);
  assert.equal(s3End.showCursor, false);
  assert.equal(s3End.hotspotVisible, false);
  assert.equal(s3End.camera.scale, 1);

  // HTML exporter ships 5-pose cursors + unified target hit box (NO circular .cd-hotspot ring!)
  const htmlEn = exportInteractiveHtml(session, { lang: 'en' });
  assert.ok(htmlEn.includes('<html lang="en">'));
  assert.ok(htmlEn.includes('cd-stage-shell is-framed'));
  assert.ok(htmlEn.includes('cd-target-hit'));
  assert.ok(!htmlEn.includes('class="cd-hotspot"'), 'circular hotspot ring must be removed');
  assert.ok(htmlEn.includes('cd-ripple-outer'));
  assert.ok(htmlEn.includes('cd-cur-arrow'));
  assert.ok(htmlEn.includes('cd-cur-hover-hand'));
  assert.ok(htmlEn.includes('cd-cur-click-hand'));
  assert.ok(htmlEn.includes('cd-cur-hover-text'));
  assert.ok(htmlEn.includes('cd-cur-click-text'));
  assert.ok(htmlEn.includes('data-cd="sound"'));

  // Bilingual Chinese export works end-to-end
  const htmlZh = exportInteractiveHtml(session, { lang: 'zh' });
  assert.ok(htmlZh.includes('<html lang="zh-CN">'));
  assert.ok(htmlZh.includes('上一步') && htmlZh.includes('播放') && htmlZh.includes('下一步'));
});

test('i18n dictionary keeps en and zh keys in sync and interpolates placeholders', () => {
  const enKeys = Object.keys(MESSAGES.en).sort();
  const zhKeys = Object.keys(MESSAGES.zh).sort();
  assert.deepEqual(zhKeys, enKeys, 'zh and en dictionaries must have identical keys');
  assert.equal(detectLang('zh'), 'zh');
  assert.equal(detectLang('en'), 'en');
  assert.equal(t('en', 'stepsCount', { n: 1, s: pluralS(1) }), '1 step');
  assert.equal(t('en', 'stepsCount', { n: 3, s: pluralS(3) }), '3 steps');
  assert.equal(t('zh', 'stepsCount', { n: 3, s: pluralS(3) }), '3 步');
});

test('AI Director protocol extracts compact script, applies fenced JSON patch, and renders visual suite', () => {
  assert.ok(BACKDROP_PRESETS.aurora && BACKDROP_PRESETS.sunset && BACKDROP_PRESETS.pearl);
  const session = createSession({
    title: 'Raw Demo',
    siteUrl: 'https://app.acme.dev/billing',
    steps: [
      { id: 'step_a', kind: 'input', x: 320, y: 240, rect: { left: 200, top: 220, width: 320, height: 42 }, label: 'Click input', regions: [{ x: 0.1, y: 0.1, w: 0.2, h: 0.05, mode: 'blur' }] },
      { id: 'step_b', kind: 'submit', x: 400, y: 420, rect: { left: 320, top: 400, width: 160, height: 44 }, label: 'Submit' },
    ],
  });

  const compact = extractCompactScript(session);
  assert.equal(compact.steps.length, 2);
  assert.equal(compact.steps[0].index, 1);
  assert.equal(compact.steps[0].regions, undefined, 'compact script must strip heavy redaction/frame blobs');

  const promptZh = buildAiDirectorPrompt(session, { lang: 'zh', goal: 'Product Hunt 发布宣传' });
  assert.ok(promptZh.includes('Product Hunt 发布宣传') && promptZh.includes('step_a'));

  const aiResponse = [
    'Here is your director script:',
    '```json',
    JSON.stringify({
      title: 'Acme Billing — 30 秒发布演示',
      motion: 'spring',
      director: {
        backdrop: { preset: 'sunset', windowChrome: true, windowTitle: 'app.acme.dev' },
        spotlight: { enabled: true, dimOpacity: 0.45 },
        callout: { style: 'floating' },
        intro: { enabled: true, badge: 'NEW', title: '30 秒搞定团队计费', subtitle: '100% 本地零后端' },
        outro: { enabled: true, title: '立即试用', subtitle: '完全免费开源', ctaLabel: '访问主页', ctaUrl: 'https://acme.dev' },
      },
      steps: [
        { index: 1, id: 'step_a', label: '自动脱敏输入', calloutTitle: '隐私像素级打码', calloutBody: '邮箱与密钥绝不离开浏览器', scale: 1.75, holdMs: 1800 },
        { index: 2, label: '一键发出邀请', calloutTitle: '即刻生效', calloutBody: '团队成员立刻获得计费权限', scale: 1.9 },
      ],
    }),
    '```',
  ].join('\n');

  const applied = applyDirectorPatch(session, aiResponse);
  assert.equal(applied.ok, true);
  assert.equal(applied.summary.stepsUpdated, 2);
  assert.equal(applied.summary.backdrop, 'sunset');
  assert.equal(applied.session.title, 'Acme Billing — 30 秒发布演示');
  assert.equal(applied.session.motion, 'spring');
  assert.equal(applied.session.director.intro.enabled, true);
  assert.equal(applied.session.director.outro.ctaUrl, 'https://acme.dev');
  assert.equal(applied.session.steps[0].calloutTitle, '隐私像素级打码');
  assert.equal(applied.session.steps[0].regions.length, 1, 'patch must preserve existing redaction regions');
  assert.equal(applied.session.steps[1].calloutTitle, '即刻生效');

  // Unsafe javascript: CTA URL is stripped by normalizeDirector.
  const unsafeDir = normalizeDirector({ outro: { enabled: true, title: 'Hi', ctaUrl: 'javascript:alert(1)' } });
  assert.equal(unsafeDir.outro.ctaUrl, '');

  // Invalid JSON returns structured error cleanly.
  const bad = applyDirectorPatch(session, 'not json at all');
  assert.equal(bad.ok, false);

  // Exported HTML includes wallpaper, macOS chrome, spotlight, floating callout, and intro/outro cards.
  const html = exportInteractiveHtml(applied.session, { lang: 'zh' });
  assert.ok(html.includes('cd-chrome') && html.includes('cd-dots'));
  assert.ok(html.includes('cd-callout') && html.includes('隐私像素级打码'));
  assert.ok(html.includes('cd-card-intro') && html.includes('30 秒搞定团队计费'));
  assert.ok(html.includes('cd-card-outro') && html.includes('https://acme.dev'));
  assert.ok(html.includes('--cd-spot-dim:0.45'));
});

test('Agent CLI (scripts/director.mjs) inspects, applies patch, and exports HTML end-to-end', () => {
  const dir = resolve(tmpdir(), `clickdemo-cli-${Date.now()}`);
  mkdirSync(dir, { recursive: true });
  const bundlePath = resolve(dir, 'demo.clickdemo.json');
  const patchPath = resolve(dir, 'patch.json');
  const outBundlePath = resolve(dir, 'edited.clickdemo.json');
  const outHtmlPath = resolve(dir, 'demo.html');

  const session = createSession({
    title: 'CLI Demo',
    steps: [{ id: 's1', kind: 'submit', x: 300, y: 200, rect: { left: 240, top: 180, width: 140, height: 40 }, label: 'Click Go' }],
  });
  writeFileSync(bundlePath, JSON.stringify({ format: 'clickdemo-bundle', version: 1, session, frames: {} }), 'utf8');
  writeFileSync(
    patchPath,
    JSON.stringify({
      title: 'CLI Polished Demo',
      director: { backdrop: { preset: 'ocean', windowChrome: true }, intro: { enabled: true, title: 'Welcome' } },
      steps: [{ id: 's1', calloutTitle: 'Fast launch', calloutBody: 'One click deploy.' }],
    }),
    'utf8',
  );

  const cliPath = resolve(dirname(fileURLToPath(import.meta.url)), '../scripts/director.mjs');
  const inspected = JSON.parse(execFileSync(process.execPath, [cliPath, 'inspect', bundlePath], { encoding: 'utf8' }));
  assert.equal(inspected.steps[0].id, 's1');

  const applied = JSON.parse(
    execFileSync(process.execPath, [cliPath, 'apply', bundlePath, patchPath, '--out', outBundlePath, '--html', outHtmlPath, '--lang', 'en'], {
      encoding: 'utf8',
    }),
  );
  assert.equal(applied.ok, true);
  assert.equal(applied.summary.backdrop, 'ocean');
  assert.ok(existsSync(outBundlePath) && existsSync(outHtmlPath));
  const rendered = readFileSync(outHtmlPath, 'utf8');
  assert.ok(rendered.includes('CLI Polished Demo') && rendered.includes('Fast launch') && rendered.includes('Welcome'));
});

test('custom cursor styles, motion speed templates, and full caption/callout styling render everywhere', () => {
  assert.equal(Object.keys(CURSOR_PRESETS).length, 5);
  assert.equal(Object.keys(MOTION_PRESETS).length, 5);

  const session = createSession({
    title: 'Styled Demo',
    director: {
      cursor: { preset: 'minimal-dot', size: 1.4, clickColor: '#a855f7', ripple: 'pulse' },
      pacing: { preset: 'punchy-social', speed: 1.5 },
      caption: { position: 'top-center', fontSize: 22, fontWeight: 700, textColor: '#ffffff', bgColor: '#1e1b4b', bgOpacity: 0.9, radius: 16 },
      callout: { style: 'both', placement: 'right', theme: 'light-frosted', fontSize: 15, accentColor: '#ec4899' },
    },
    steps: [
      { id: 'st1', kind: 'submit', x: 320, y: 240, rect: { left: 240, top: 220, width: 160, height: 42 }, label: 'Ship faster', calloutTitle: 'Instant deploy', calloutBody: 'Zero config needed.' },
    ],
  });

  const cur = resolveCursorStyle(session.director);
  assert.equal(cur.shape, 'dot');
  assert.equal(cur.size, 1.4);
  assert.equal(cur.clickColor, '#a855f7');
  assert.equal(cur.ripple, 'pulse');

  const pacing = resolveMotionPacing(session.director);
  assert.equal(pacing.presetId, 'punchy-social');
  assert.ok(pacing.durationMs <= 420, `expected fast punchy-social @ 1.5x <= 420ms, got ${pacing.durationMs}`);

  const timeline = buildTimeline(session);
  assert.equal(timeline.scenes[0].durationMs, pacing.durationMs);

  const html = exportInteractiveHtml(session, { lang: 'zh' });
  assert.ok(html.includes('data-shape="dot"'));
  assert.ok(html.includes('--cd-cur-size:1.4'));
  assert.ok(html.includes('--cd-cur-click:#a855f7'));
  assert.ok(html.includes('data-pos="top-center"'));
  assert.ok(html.includes('--cd-cap-fs:22px'));
  assert.ok(html.includes('--cd-callout-accent:#ec4899'));
});

test('MCP server (mcp/server.mjs) handles stdio JSON-RPC 2.0, multimodal vision, style edits, HTML and Remotion export', async () => {
  const dir = resolve(tmpdir(), `clickdemo-mcp-${Date.now()}`);
  mkdirSync(dir, { recursive: true });
  const bundlePath = resolve(dir, 'sample.clickdemo.json');
  const outHtmlPath = resolve(dir, 'out.html');
  const remotionDir = resolve(dir, 'remotion');

  // Minimal valid 1x1 PNG data URL for real multimodal vision & frame unpacking tests.
  const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const session = createSession({
    title: 'MCP Test Demo',
    steps: [
      { id: 'step_1', kind: 'submit', x: 300, y: 200, rect: { left: 240, top: 180, width: 140, height: 42 }, label: 'Click Launch' },
      { id: 'step_2', kind: 'result', x: 640, y: 400, label: 'All done' },
    ],
  });
  writeFileSync(bundlePath, JSON.stringify({ format: 'clickdemo-bundle', version: 1, session, frames: { step_1: tinyPng } }), 'utf8');

  const serverPath = resolve(dirname(fileURLToPath(import.meta.url)), '../mcp/server.mjs');
  const child = spawn(process.execPath, [serverPath, '--dir', dir], { stdio: ['pipe', 'pipe', 'pipe'] });

  let buf = '';
  const pending = new Map();
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buf += chunk;
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      const resolver = pending.get(msg.id);
      if (resolver) {
        pending.delete(msg.id);
        resolver(msg);
      }
    }
  });

  let nextId = 1;
  const rpc = (method, params = {}) =>
    new Promise((resolveMsg, rejectMsg) => {
      const id = nextId++;
      const timer = setTimeout(() => rejectMsg(new Error(`MCP timeout for ${method}`)), 5000);
      pending.set(id, (msg) => {
        clearTimeout(timer);
        resolveMsg(msg);
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });

  try {
    const init = await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } });
    assert.equal(init.result.serverInfo.name, 'clickdemo-mcp');

    const listed = await rpc('tools/list');
    assert.equal(listed.result.tools.length, 62);

    const projects = await rpc('tools/call', { name: 'list_projects', arguments: {} });
    const parsedProjects = JSON.parse(projects.result.content[0].text);
    assert.equal(parsedProjects.projects.length, 1);

    // Multimodal vision tool returns both text metadata AND image block!
    const shot = await rpc('tools/call', { name: 'get_step_screenshot', arguments: { projectPath: 'sample.clickdemo.json', stepIndex: 1 } });
    assert.equal(shot.result.content.length, 2);
    assert.equal(shot.result.content[1].type, 'image');
    assert.equal(shot.result.content[1].mimeType, 'image/png');

    await rpc('tools/call', { name: 'set_cursor_style', arguments: { projectPath: 'sample.clickdemo.json', preset: 'neon-cyan', size: 1.35, clickColor: '#f43f5e' } });
    await rpc('tools/call', { name: 'set_motion_preset', arguments: { projectPath: 'sample.clickdemo.json', preset: 'snappy-saas', speed: 1.3 } });
    await rpc('tools/call', { name: 'set_caption_style', arguments: { projectPath: 'sample.clickdemo.json', position: 'top-center', fontSize: 20, fontWeight: 700 } });
    await rpc('tools/call', { name: 'set_callout_style', arguments: { projectPath: 'sample.clickdemo.json', style: 'both', placement: 'top', theme: 'light-frosted' } });
    await rpc('tools/call', { name: 'update_step', arguments: { projectPath: 'sample.clickdemo.json', stepIndex: 1, calloutTitle: 'AI Styled', calloutBody: 'Edited via MCP.' } });

    const htmlRes = await rpc('tools/call', { name: 'export_html', arguments: { projectPath: 'sample.clickdemo.json', outputPath: outHtmlPath, lang: 'zh' } });
    assert.equal(JSON.parse(htmlRes.result.content[0].text).ok, true);
    const html = readFileSync(outHtmlPath, 'utf8');
    assert.ok(html.includes('--cd-cur-size:1.35') && html.includes('--cd-cur-click:#f43f5e'));
    assert.ok(html.includes('data-pos="top-center"') && html.includes('--cd-cap-fs:20px'));
    assert.ok(html.includes('AI Styled'));

    const remotionRes = await rpc('tools/call', { name: 'export_remotion_assets', arguments: { projectPath: 'sample.clickdemo.json', outputDir: remotionDir } });
    const remotionOut = JSON.parse(remotionRes.result.content[0].text);
    assert.equal(remotionOut.exportedFrames, 1);
    assert.ok(existsSync(resolve(remotionDir, 'frames/step-01.png')));
    assert.ok(existsSync(resolve(remotionDir, 'timeline.json')));
  } finally {
    child.stdin.end();
    child.kill();
  }
});

/* -------------------------- M1: Monorepo & Schema v3 ---------------------- */

test('schema v4 normalizes desktop metadata, keystroke bubbles, annotations, and preserves v2 compatibility', () => {
  assert.equal(SESSION_SCHEMA_VERSION, 4);
  assert.deepEqual(ANNOTATION_TYPES, ['rect', 'arrow', 'badge', 'highlight', 'text']);
  assert.deepEqual(CAPTURE_MODES, ['window', 'region', 'display']);
  assert.deepEqual(OCR_STATUSES, ['pending', 'done', 'failed', 'skipped']);

  // v2 session migrates cleanly without losing existing fields.
  const v2 = sanitizeImportedSession({
    schema: 2,
    title: 'Legacy v2 demo',
    steps: [{ id: 's1', kind: 'click', x: 100, y: 200, viewport: { width: 1000, height: 800 }, label: 'Old step' }],
  });
  assert.equal(v2.schema, 4);
  assert.equal(v2.steps[0].desktop, null);
  assert.equal(v2.steps[0].keystroke, null);
  assert.deepEqual(v2.steps[0].annotations, []);
  assert.equal(v2.steps[0].ocrStatus, 'skipped');

  // Desktop meta + keystroke + annotations normalization & clamping.
  assert.equal(normalizeDesktopMeta({}), null);
  assert.equal(normalizeKeystroke({ keys: [] }), null);

  const arrow = normalizeAnnotation({ type: 'arrow', x1: -0.5, y1: 0.2, x2: 1.5, y2: 0.8, color: 'not-hex', strokeWidth: 99 });
  assert.equal(arrow.type, 'arrow');
  assert.equal(arrow.x1, 0);
  assert.equal(arrow.x2, 1);
  assert.equal(arrow.color, '#ef4444');
  assert.equal(arrow.strokeWidth, 12);

  const badge = normalizeAnnotation({ type: 'badge', x: 0.4, y: 0.6, number: 150, color: '#38BDF8' });
  assert.equal(badge.number, 99);
  assert.equal(badge.color, '#38bdf8');

  const textAnn = normalizeAnnotation({ type: 'text', x: 0.3, y: 0.4, label: '  Click Save  ', color: '#22C55E' });
  assert.equal(textAnn.type, 'text');
  assert.equal(textAnn.label, 'Click Save');
  assert.equal(textAnn.color, '#22c55e');

  let session = createSession({
    title: 'Desktop Tutorial',
    steps: [
      {
        id: 'step_desk',
        kind: 'shortcut',
        x: 640,
        y: 320,
        desktop: {
          appName: 'Code.exe',
          windowTitle: 'settings.json - alice@acme.dev',
          controlName: 'Run Task',
          controlType: 'Button',
          captureMode: 'window',
        },
        keystroke: { keys: ['Ctrl', 'Shift', 'P'] },
        ocrStatus: 'done',
      },
    ],
  });
  assert.equal(session.steps[0].desktop.appName, 'Code.exe');
  assert.equal(session.steps[0].desktop.captureMode, 'window');
  assert.equal(session.steps[0].keystroke.display, 'Ctrl + Shift + P');
  assert.equal(session.steps[0].ocrStatus, 'done');

  // Annotation CRUD + duplicateStep deep copy.
  const added = addAnnotation(session, 'step_desk', { type: 'rect', x: 0.1, y: 0.2, w: 0.3, h: 0.4, color: '#22c55e' });
  assert.equal(added.added, true);
  session = added.session;
  const annId = added.annotation.id;
  assert.equal(session.steps[0].annotations.length, 1);

  const updated = updateAnnotation(session, 'step_desk', annId, { label: 'Target button', strokeWidth: 5 });
  assert.equal(updated.updated, true);
  session = updated.session;
  assert.equal(session.steps[0].annotations[0].label, 'Target button');
  assert.equal(session.steps[0].annotations[0].strokeWidth, 5);

  const dup = duplicateStep(session, 'step_desk');
  assert.equal(dup.duplicated, true);
  assert.equal(dup.session.steps[1].annotations.length, 1);
  assert.notEqual(dup.session.steps[1].annotations[0].id, annId);
  assert.equal(dup.session.steps[1].desktop.appName, 'Code.exe');
  assert.deepEqual(dup.session.steps[1].keystroke.keys, ['Ctrl', 'Shift', 'P']);

  const removed = removeAnnotation(session, 'step_desk', annId);
  assert.equal(removed.removed, true);
  assert.equal(removed.session.steps[0].annotations.length, 0);

  // extractCompactScript includes desktop (with PII scrubbed) and keystroke when present.
  const compact = extractCompactScript(session);
  assert.equal(compact.steps[0].desktop.appName, 'Code.exe');
  assert.ok(!compact.steps[0].desktop.windowTitle.includes('alice@acme.dev'));
  assert.equal(compact.steps[0].keystroke.display, 'Ctrl + Shift + P');
});

test('storage.js supports pluggable custom backend and clean reset', async () => {
  setCustomBackend(null);
  resetMemoryBackend();

  assert.throws(() => setCustomBackend({}), /missing required method/i);

  const custom = createMemoryBackend();
  custom.kind = 'custom-test';
  setCustomBackend(custom);
  assert.equal(getCustomBackend(), custom);
  assert.equal(getBackend(), custom);

  const session = await saveSession({ id: 'sess_custom', title: 'Custom FS Session', steps: [{ id: 's1', x: 10, y: 10 }] });
  assert.equal(session.id, 'sess_custom');
  const listed = await listSessions();
  assert.equal(listed.length, 1);
  assert.equal(listed[0].title, 'Custom FS Session');

  setCustomBackend(null);
  assert.equal(getCustomBackend(), null);
  assert.notEqual(getBackend(), custom);
});

test('Studio PlatformAdapter standalone web backend handles full Studio message contract', async () => {
  setCustomBackend(null);
  setPlatformAdapter(null);
  resetMemoryBackend();

  const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const adapter = createStandaloneWebAdapter();
  setPlatformAdapter(adapter);
  assert.equal(getPlatformAdapter(), adapter);
  assert.equal(adapter.kind, 'web');

  const ping = await adapter.send('PING');
  assert.equal(ping.ok, true);

  const settings = await adapter.send('SET_SETTINGS', { patch: { lang: 'zh' } });
  assert.equal(settings.ok, true);
  assert.equal(settings.settings.lang, 'zh');

  const imported = await adapter.send('IMPORT_BUNDLE', {
    bundle: {
      session: {
        title: 'Standalone Demo',
        steps: [{ id: 'orig_1', x: 200, y: 150, label: 'Step 1' }],
      },
      frames: { orig_1: tinyPng },
    },
  });
  assert.equal(imported.ok, true);
  assert.equal(imported.frameCount, 1);
  const sessionId = imported.session.id;

  const listed = await adapter.send('LIST_SESSIONS');
  assert.equal(listed.ok, true);
  assert.equal(listed.sessions.length, 1);
  assert.equal(listed.sessions[0].stepCount, 1);

  const loaded = await adapter.send('GET_SESSION', { id: sessionId });
  assert.equal(loaded.ok, true);
  const framesRes = await adapter.send('GET_SESSION_FRAMES', { id: sessionId });
  assert.equal(framesRes.ok, true);
  assert.ok(framesRes.frames[loaded.session.steps[0].id].startsWith('data:image/png;base64,'));

  const savedFrame = await adapter.send('SAVE_FRAME', {
    sessionId,
    stepId: loaded.session.steps[0].id,
    dataUrl: tinyPng,
    mime: 'image/png',
    previousFrameId: loaded.session.steps[0].frameId,
  });
  assert.equal(savedFrame.ok, true);
  assert.ok(savedFrame.frameId);

  const rec = await adapter.startNewRecording();
  assert.equal(rec.ok, false);
  assert.equal(rec.status, 'unsupported');

  const del = await adapter.send('DELETE_SESSION', { id: sessionId });
  assert.equal(del.ok, true);
  const afterList = await adapter.send('LIST_SESSIONS');
  assert.equal(afterList.sessions.length, 0);

  setPlatformAdapter(null);
});

test('MCP server reads and writes folder workspace projects (session.json + frames/)', async () => {
  const workspaceDir = resolve(tmpdir(), `clickdemo-ws-${Date.now()}`);
  const projectDir = resolve(workspaceDir, 'vs-code-debug-guide');
  const framesDir = resolve(projectDir, 'frames');
  mkdirSync(framesDir, { recursive: true });

  const tinyPngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const session = createSession({
    title: 'VS Code Debug Guide',
    steps: [
      { id: 'step_a', kind: 'click', x: 320, y: 240, label: 'Click Run' },
      { id: 'step_b', kind: 'result', x: 640, y: 400, label: 'Debugger attached' },
    ],
  });
  writeFileSync(resolve(projectDir, 'session.json'), exportSessionJson(session), 'utf8');
  writeFileSync(resolve(framesDir, 'step_a.png'), Buffer.from(tinyPngBase64, 'base64'));

  const serverPath = resolve(ROOT, 'mcp/server.mjs');
  const child = spawn(process.execPath, [serverPath, '--dir', workspaceDir], { stdio: ['pipe', 'pipe', 'pipe'] });

  let buf = '';
  const pending = new Map();
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buf += chunk;
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      const resolver = pending.get(msg.id);
      if (resolver) {
        pending.delete(msg.id);
        resolver(msg);
      }
    }
  });

  let nextId = 1;
  const rpc = (method, params = {}) =>
    new Promise((resolveMsg, rejectMsg) => {
      const id = nextId++;
      const timer = setTimeout(() => rejectMsg(new Error(`MCP timeout for ${method}`)), 5000);
      pending.set(id, (msg) => {
        clearTimeout(timer);
        resolveMsg(msg);
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });

  try {
    await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } });

    const listed = await rpc('tools/call', { name: 'list_projects', arguments: {} });
    const listData = JSON.parse(listed.result.content[0].text);
    assert.equal(listData.projects.length, 1);
    assert.equal(listData.projects[0].format, 'folder');
    assert.equal(listData.projects[0].hasFrames, true);
    assert.equal(listData.projects[0].frameCount, 1);

    const shot = await rpc('tools/call', { name: 'get_step_screenshot', arguments: { projectPath: 'vs-code-debug-guide', stepIndex: 1 } });
    assert.equal(shot.result.content.length, 2);
    assert.equal(shot.result.content[1].type, 'image');
    assert.equal(shot.result.content[1].mimeType, 'image/png');

    await rpc('tools/call', {
      name: 'update_step',
      arguments: { projectPath: 'vs-code-debug-guide', stepIndex: 1, label: 'Start debugger' },
    });

    const savedText = readFileSync(resolve(projectDir, 'session.json'), 'utf8');
    const savedJson = JSON.parse(savedText);
    assert.equal(savedJson.steps[0].label, 'Start debugger');
    assert.ok(!savedText.includes('data:image'), 'folder workspace session.json must stay free of base64 frames');
    assert.ok(existsSync(resolve(framesDir, 'step_a.png')));
  } finally {
    child.stdin.end();
    child.kill();
  }
});

test('scripts/build-ext.mjs assembles a complete loadable MV3 extension directory', () => {
  const outDir = resolve(tmpdir(), `clickdemo-ext-build-${Date.now()}`);
  const built = buildExtension({ outDir });
  for (const rel of [
    'manifest.json',
    'src/core/model.js',
    'src/studio/studio.html',
    'src/studio/adapter.js',
    'src/background/service-worker.js',
    'src/content/recorder.js',
    'src/popup/popup.html',
    'assets/icons/icon-128.png',
  ]) {
    assert.ok(existsSync(resolve(built, rel)), `missing built extension file: ${rel}`);
  }
});

/* ----------------------- M2: Desktop Tauri Bridge ------------------------- */

test('Tauri adapter and storage backend handle full desktop IPC & workspace round-trip', async () => {
  const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const calls = [];
  const sessions = new Map();
  const frames = new Map();
  const listeners = new Map();
  let config = {
    workspaceDir: 'C:\\Users\\demo\\Documents\\ClickDemo',
    closeToTray: true,
    autostart: false,
    recordShortcut: 'Alt+Shift+R',
    captureResultShortcut: 'Alt+Shift+S',
  };
  let studioSettings = { autoRedact: true, captureFrames: true, lang: 'en' };

  const mockInvoke = async (cmd, args = {}) => {
    calls.push({ cmd, args });
    switch (cmd) {
      case 'desktop_ping':
        return { ok: true, desktop: true, config };
      case 'desktop_get_config':
        return { ok: true, config };
      case 'desktop_set_config':
        config = { ...config, ...(args.patch || {}) };
        return { ok: true, config };
      case 'workspace_get_settings':
        return { ok: true, settings: studioSettings };
      case 'workspace_set_settings':
        studioSettings = { ...studioSettings, ...(args.patch || {}) };
        return { ok: true, settings: studioSettings };
      case 'workspace_save_session':
        sessions.set(args.session.id, JSON.parse(JSON.stringify(args.session)));
        return { ok: true, session: sessions.get(args.session.id) };
      case 'workspace_get_session':
        return sessions.has(args.id) ? { ok: true, session: sessions.get(args.id) } : { ok: false, reason: 'not_found' };
      case 'workspace_list_sessions':
        return {
          ok: true,
          sessions: [...sessions.values()].map((s) => ({
            id: s.id,
            title: s.title,
            stepCount: (s.steps || []).length,
            regionCount: 0,
          })),
        };
      case 'workspace_delete_session':
        sessions.delete(args.id);
        frames.delete(args.id);
        return { ok: true };
      case 'workspace_save_frame': {
        if (!frames.has(args.sessionId)) frames.set(args.sessionId, new Map());
        frames.get(args.sessionId).set(args.stepId, args.dataUrl);
        return { ok: true, frameId: args.stepId };
      }
      case 'workspace_get_session_frames': {
        const map = frames.get(args.id) || new Map();
        return { ok: true, frames: Object.fromEntries(map) };
      }
      case 'workspace_get_frame': {
        for (const [sid, map] of frames.entries()) {
          if (map.has(args.id)) {
            return { ok: true, frame: { id: args.id, sessionId: sid, stepId: args.id, mime: 'image/png', dataUrl: map.get(args.id) } };
          }
        }
        return { ok: false, reason: 'not_found' };
      }
      case 'workspace_delete_frame':
        if (args.sessionId && frames.has(args.sessionId)) frames.get(args.sessionId).delete(args.stepId || args.id);
        return { ok: true };
      case 'workspace_delete_session_frames':
        frames.delete(args.id);
        return { ok: true };
      case 'workspace_storage_usage':
        return { ok: true, usage: { sessions: sessions.size, frames: frames.size, bytes: 128 } };
      case 'workspace_clear':
        sessions.clear();
        frames.clear();
        return { ok: true };
      case 'desktop_save_file':
        return { ok: true, path: `C:\\Exports\\${args.filename}`, bytesLength: args.base64.length };
      case 'desktop_open_selector':
        return { ok: true, status: 'selecting', mode: args.mode };
      case 'desktop_start_recording':
        return { ok: true, status: 'selecting', mode: args.options.mode };
      default:
        return { ok: false, reason: 'unknown_cmd', cmd };
    }
  };

  const mockListen = async (eventName, cb) => {
    listeners.set(eventName, cb);
    return () => listeners.delete(eventName);
  };

  const adapter = createTauriAdapter({ invoke: mockInvoke, listen: mockListen });
  assert.equal(adapter.kind, 'desktop');
  assert.equal(adapter.capabilities.hasLocalWorkspace, true);
  assert.equal(adapter.capabilities.hasNativeFileDialog, true);

  assert.equal((await adapter.send('PING')).desktop, true);
  const imported = await adapter.send('IMPORT_BUNDLE', {
    bundle: {
      session: { title: 'Tauri Import', steps: [{ id: 's1', x: 100, y: 120, label: 'Click' }] },
      frames: { s1: tinyPng },
    },
  });
  assert.equal(imported.ok, true);
  assert.equal(imported.frameCount, 1);

  const listed = await adapter.send('LIST_SESSIONS');
  assert.equal(listed.sessions.length, 1);

  const cfgRes = await adapter.send('SET_DESKTOP_CONFIG', { patch: { closeToTray: false, recordShortcut: 'Ctrl+Shift+9' } });
  assert.equal(cfgRes.ok, true);
  assert.equal(cfgRes.config.closeToTray, false);
  assert.equal(cfgRes.config.recordShortcut, 'Ctrl+Shift+9');

  const savedFile = await adapter.saveFile('guide.html', '<h1>Hello</h1>', 'text/html');
  assert.equal(savedFile.ok, true);
  assert.ok(savedFile.path.endsWith('guide.html'));

  const recStart = await adapter.startNewRecording({ mode: 'region' });
  assert.equal(recStart.ok, true);
  assert.equal(recStart.mode, 'region');

  let hiddenFired = 0;
  let completedSession = null;
  let ocrUpdatedPayload = null;
  const unsubRec = adapter.subscribeRecordingComplete((sid) => {
    completedSession = sid;
  });
  const unsubDesk = adapter.subscribeDesktopEvents({
    onWindowHidden: () => {
      hiddenFired += 1;
    },
    onStepOcrUpdated: (payload) => {
      ocrUpdatedPayload = payload;
    },
  });
  await new Promise((r) => setTimeout(r, 0));
  listeners.get('clickdemo://window-hidden')?.({ payload: null });
  listeners.get('clickdemo://recording-complete')?.({ payload: { sessionId: 'sess_rec_1' } });
  listeners.get('clickdemo://step-ocr-updated')?.({ payload: { sessionId: 'sess_rec_1', stepId: 's1', regionCount: 2 } });
  assert.equal(hiddenFired, 1);
  assert.equal(completedSession, 'sess_rec_1');
  assert.equal(ocrUpdatedPayload?.regionCount, 2);
  unsubRec();
  unsubDesk();

  // Verify TauriStorageBackend integrates with core storage.js setCustomBackend.
  const backend = createTauriStorageBackend({ invoke: mockInvoke });
  setCustomBackend(backend);
  try {
    const got = await backend.getSession(imported.session.id);
    assert.equal(got.title, 'Tauri Import');
    const sessionFrames = await backend.framesForSession(imported.session.id);
    assert.equal(sessionFrames.length, 1);
    assert.ok(sessionFrames[0].bytes instanceof Uint8Array);
    const single = await backend.getFrame(imported.session.steps[0].id);
    assert.equal(single.mime, 'image/png');
    await backend.clear();
    assert.equal((await backend.listSessions()).length, 0);
  } finally {
    setCustomBackend(null);
  }
});

test('scripts/build-desktop-web.mjs builds self-contained dist-web payload and valid Windows ICO icons', () => {
  execFileSync(process.execPath, [resolve(ROOT, 'scripts/make-icons.mjs')], { stdio: 'pipe' });
  const icoBytes = readFileSync(resolve(ROOT, 'assets/icons/icon.ico'));
  // ICO header: reserved=0 (00 00), type=1 (01 00), count=4 (04 00)
  assert.equal(icoBytes.readUInt16LE(0), 0);
  assert.equal(icoBytes.readUInt16LE(2), 1);
  assert.equal(icoBytes.readUInt16LE(4), 4);
  assert.ok(existsSync(resolve(ROOT, 'apps/desktop/src-tauri/icons/icon.ico')));

  const outDir = resolve(tmpdir(), `clickdemo-desktop-web-${Date.now()}`);
  const built = buildDesktopWeb({ outDir });
  for (const rel of [
    'index.html',
    'core/model.js',
    'core/storage.js',
    'core/blog-exporter.js',
    'studio/studio.html',
    'studio/studio.js',
    'studio/annotations.js',
    'studio/blog-view.js',
    'studio/desktop-modal.js',
    'studio/director-modal.js',
    'studio/adapter.js',
    'bridge/boot.js',
    'bridge/tauri-adapter.js',
    'overlay/selector.html',
    'overlay/selector.js',
    'overlay/selector.css',
    'overlay/hud.html',
    'overlay/hud.js',
    'overlay/hud.css',
    'assets/icons/icon.ico',
  ]) {
    assert.ok(existsSync(resolve(built, rel)), `missing built desktop-web file: ${rel}`);
  }
  const patchedHtml = readFileSync(resolve(built, 'studio/studio.html'), 'utf8');
  assert.ok(patchedHtml.includes('../bridge/boot.js'));
  assert.ok(!patchedHtml.includes('src="studio.js"'));
  const rewrittenBridge = readFileSync(resolve(built, 'bridge/tauri-adapter.js'), 'utf8');
  assert.ok(rewrittenBridge.includes("'../core/storage.js'"));
});

/* ----------------------- M5: Blog Trio & Annotations ---------------------- */

test('blog-exporter generates PII-redacted Markdown bundle and rich HTML for blog platforms', () => {
  const tinyWebp = 'data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=';
  const session = createSession({
    title: 'VS Code 调试指南 (alice@acme.dev)',
    description: '使用密钥 sk_live_51H8xQ2eZvKYlo2C 配置本地环境。',
    steps: [
      {
        id: 'step_1',
        kind: 'click',
        label: '点击 "Run and Debug" 登录 alice@acme.dev',
        note: '确认右侧面板已经打开。',
        frameId: 'step_1',
        desktop: { appName: 'Code.exe', controlName: 'Run and Debug', captureMode: 'window' },
      },
      {
        id: 'step_2',
        kind: 'shortcut',
        label: '按下 Ctrl + Shift + P 打开命令面板',
        note: '输入 Debug 并回车。',
        frameId: 'step_2',
        keystroke: { keys: ['Ctrl', 'Shift', 'P'], display: 'Ctrl + Shift + P' },
      },
    ],
  });

  const frames = { step_1: tinyWebp, step_2: tinyWebp };
  const pkgZh = buildMarkdownBlogPackage(session, { frames, lang: 'zh', assetPrefix: './img/' });
  assert.ok(!pkgZh.markdown.includes('alice@acme.dev'));
  assert.ok(!pkgZh.markdown.includes('sk_live_51H8xQ2eZvKYlo2C'));
  assert.equal(pkgZh.assets.length, 2);
  assert.equal(pkgZh.assets[0].filename, 'step-01.webp');
  assert.equal(pkgZh.assets[1].filename, 'step-02.webp');
  assert.ok(pkgZh.markdown.includes('<kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>P</kbd>'));
  assert.ok(pkgZh.markdown.includes('](./img/step-01.webp)'));
  assert.ok(slugifyTitle(session.title).length > 0);

  const richHtml = buildRichBlogHtml(session, frames, { lang: 'zh', hideFooter: true });
  assert.ok(richHtml.includes('<article'));
  assert.ok(richHtml.includes(tinyWebp));
  assert.ok(richHtml.includes('<kbd'));
  assert.ok(!richHtml.includes('alice@acme.dev'));
  assert.ok(!richHtml.includes('sk_live_51H8xQ2eZvKYlo2C'));
  assert.ok(!richHtml.includes('使用 ClickVideo 本地生成'));
});

test('interactive HTML and Canvas renderers preserve vector annotations and keystroke badges', () => {
  const session = createSession({
    title: 'Annotated Desktop Guide',
    steps: [
      {
        id: 's1',
        kind: 'shortcut',
        x: 320,
        y: 220,
        label: 'Open Command Palette',
        keystroke: { keys: ['Ctrl', 'Shift', 'P'], display: 'Ctrl + Shift + P' },
        annotations: [
          { type: 'rect', x: 0.1, y: 0.2, w: 0.3, h: 0.2, color: '#ef4444' },
          { type: 'arrow', x1: 0.2, y1: 0.2, x2: 0.5, y2: 0.4, color: '#38bdf8' },
          { type: 'badge', x: 0.6, y: 0.3, number: 2, color: '#22c55e' },
          { type: 'highlight', x: 0.1, y: 0.7, w: 0.4, h: 0.08, color: '#facc15' },
          { type: 'text', x: 0.5, y: 0.5, label: 'Verify Settings', color: '#38bdf8' },
        ],
      },
    ],
  });

  const html = exportInteractiveHtml(session, { lang: 'en' });
  assert.ok(html.includes('cd-annotations'));
  assert.ok(html.includes('cd-keystroke'));
  assert.ok(html.includes('Ctrl + Shift + P'));

  // Exercise 2D canvas drawing helpers in Node with a lightweight recording mock context.
  const calls = [];
  const mockCtx = {
    save: () => calls.push('save'),
    restore: () => calls.push('restore'),
    beginPath: () => {},
    closePath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    quadraticCurveTo: () => {},
    arc: () => calls.push('arc'),
    fill: () => calls.push('fill'),
    stroke: () => calls.push('stroke'),
    fillText: (txt) => calls.push(`text:${txt}`),
    measureText: (txt) => ({ width: String(txt).length * 8 }),
  };
  drawStepAnnotations(mockCtx, session.steps[0].annotations, 1280, 800);
  drawKeystrokeBadge(mockCtx, session.steps[0].keystroke, 1280, 800);
  assert.ok(calls.includes('text:2'));
  assert.ok(calls.includes('text:Verify Settings'));
  assert.ok(calls.includes('text:Ctrl'));
  assert.ok(calls.includes('text:Shift'));
  assert.ok(calls.includes('text:P'));

  // Smart crop focuses tightly around small buttons and stays clamped inside 0..1.
  const crop = computeSmartCropRect({ kind: 'click', nx: 0.92, ny: 0.12, nRect: { x: 0.88, y: 0.09, w: 0.08, h: 0.05 } }, 1920, 1080);
  assert.ok(crop.sw < 0.75 && crop.sh < 0.75);
  assert.ok(crop.sx >= 0 && crop.sx + crop.sw <= 1.0001);
  assert.ok(crop.sy >= 0 && crop.sy + crop.sh <= 1.0001);
  // Result overview steps stay full-frame.
  const full = computeSmartCropRect({ kind: 'result', nx: 0.5, ny: 0.5 }, 1920, 1080);
  assert.deepEqual(full, { sx: 0, sy: 0, sw: 1, sh: 1 });
});

test('highlight styles normalize, patch, render across Canvas/HTML, and survive presets', () => {
  assert.deepEqual(HIGHLIGHT_STYLES, ['halo', 'brackets', 'lift', 'outline', 'none']);

  const normalized = normalizeDirector({
    highlight: { style: 'brackets', color: '#10b981', strokeWidth: 9, radius: -2, padding: 20, pulse: false },
    spotlight: { enabled: true, dimOpacity: 0.25 },
  });
  const hl = resolveHighlightStyle(normalized);
  assert.equal(hl.style, 'brackets');
  assert.equal(hl.color, '#10b981');
  assert.equal(hl.strokeWidth, 5);
  assert.equal(hl.radius, 0);
  assert.equal(hl.padding, 16);
  assert.equal(hl.pulse, false);

  const session = createSession({
    title: 'Highlight Verification',
    director: normalized,
    steps: [
      {
        id: 'h1',
        kind: 'submit',
        x: 320,
        y: 220,
        rect: { left: 260, top: 200, width: 120, height: 42 },
        label: 'Confirm action',
        calloutTitle: 'Focus target',
        calloutBody: 'Clear dual-contrast highlight.',
      },
    ],
  });

  const patched = applyDirectorPatch(session, JSON.stringify({
    director: { highlight: { style: 'lift', color: '#8b5cf6', padding: 6 } },
    steps: [{ id: 'h1', highlightEnabled: false }],
  }));
  assert.equal(patched.ok, true);
  assert.equal(patched.session.director.highlight.style, 'lift');
  assert.equal(patched.session.director.highlight.color, '#8b5cf6');
  assert.equal(patched.session.steps[0].highlightEnabled, false);

  for (const style of HIGHLIGHT_STYLES) {
    const s = createSession({
      ...session,
      director: { ...normalized, highlight: { ...normalized.highlight, style } },
    });
    const tl = buildTimeline(s);
    const noop = () => {};
    const stubCtx = {
      save: noop,
      restore: noop,
      beginPath: noop,
      closePath: noop,
      moveTo: noop,
      lineTo: noop,
      quadraticCurveTo: noop,
      arc: noop,
      rect: noop,
      fillRect: noop,
      fill: noop,
      stroke: noop,
      clip: noop,
      translate: noop,
      scale: noop,
      rotate: noop,
      fillText: noop,
      measureText: (txt) => ({ width: String(txt).length * 7 }),
    };
    const tImpact = Math.round(tl.scenes[0].durationMs * 0.85);
    drawTimelineFrame(stubCtx, tl, {}, tImpact, 1280, 800, { showLabels: true });

    const html = exportInteractiveHtml(s, { lang: 'en' });
    assert.ok(html.includes('cd-spotlight'));
    assert.ok(html.includes(`data-hl-style="${style}"`));
    assert.ok(html.includes('cd-callout-arrow'));
    assert.ok(html.includes('--cd-hl-color:#10b981'));
  }
});

test('createTauriAdapter routes EXPORT_MARKDOWN_BUNDLE to desktop_export_markdown_bundle', async () => {
  let received = null;
  const adapter = createTauriAdapter({
    invoke: async (cmd, args) => {
      if (cmd === 'desktop_export_markdown_bundle') {
        received = args;
        return { ok: true, dir: 'C:\\Exports\\my-guide', markdownPath: 'C:\\Exports\\my-guide\\my-guide.md', assetCount: args.assets.length };
      }
      return { ok: true };
    },
  });
  const res = await adapter.send('EXPORT_MARKDOWN_BUNDLE', {
    slug: 'my-guide',
    markdown: '# Guide\n',
    assets: [{ filename: 'step-01.webp', base64: 'AAAA' }],
  });
  assert.equal(res.ok, true);
  assert.equal(res.assetCount, 1);
  assert.equal(received.slug, 'my-guide');
  assert.equal(received.assets[0].filename, 'step-01.webp');
});

test('interactive guided tour mode renders guided chrome, input overlay, and persists in presets', () => {
  const session = createSession({
    title: 'Guided Onboarding Tour',
    steps: [
      { id: 'g1', kind: 'input', x: 360, y: 260, rect: { left: 260, top: 240, width: 220, height: 40 }, label: 'Type workspace slug' },
      { id: 'g2', kind: 'click', x: 640, y: 420, rect: { left: 580, top: 400, width: 120, height: 40 }, label: 'Create workspace' },
      { id: 'g3', kind: 'result', x: 640, y: 400, label: 'All set' },
    ],
  });

  const html = exportInteractiveHtml(session, { guided: true, autoplay: true, lang: 'zh' });
  assert.ok(html.includes('cd-root is-guided'));
  assert.ok(html.includes('data-cd="guided"'));
  assert.ok(html.includes('cd-guide-toast'));
  assert.ok(html.includes('cd-guide-input-wrap'));
  assert.ok(html.includes('"guided":true'));
  assert.ok(html.includes('"autoplay":false'));

  const preset = makeExportPreset('Onboarding Guided', { guided: true, autoplay: false });
  assert.equal(preset.guided, true);
});

test('insertKeyframeStep supports overview and cursorless camera pan beats across timeline and HTML', () => {
  const base = createSession({
    title: 'Keyframe Test',
    steps: [
      { id: 'k1', kind: 'click', x: 300, y: 200, rect: { left: 260, top: 180, width: 80, height: 36 }, label: 'Open menu' },
    ],
  });

  const { session: withOverview, inserted, step: overviewStep } = insertKeyframeStep(base, 'k1', {
    kind: 'result',
    label: 'Pause overview',
    holdMs: 2200,
  });
  assert.equal(inserted, true);
  assert.equal(withOverview.steps.length, 2);
  assert.equal(overviewStep.kind, 'result');
  assert.equal(overviewStep.zoomEnabled, false);
  assert.equal(overviewStep.holdMs, 2200);

  const { session: withPan, step: panStep } = insertKeyframeStep(withOverview, overviewStep.id, {
    kind: 'pan',
    scale: 1.6,
    nx: 0.72,
    ny: 0.35,
    label: 'Focus metrics panel',
  });
  assert.equal(withPan.steps.length, 3);
  assert.equal(panStep.kind, 'pan');

  const tl = buildTimeline(withPan);
  assert.equal(tl.scenes[2].transition, 'pan');
  const panState = sampleTimelineState(tl, tl.scenes[2].startMs + 600);
  assert.equal(panState.showCursor, false);
  assert.equal(panState.targetHighlightAlpha, 0);
  assert.ok(panState.camera.scale > 1.04);

  const html = exportInteractiveHtml(withPan, { guided: true, lang: 'en' });
  assert.ok(html.includes('"transition":"pan"'));
});

test('command palette filterCommands matches across title, group, keyword, and shortcut tokens', () => {
  const sampleCmds = [
    { group: 'Highlight Style', title: 'Corner Frame (brackets)', shortcut: '2', keywords: 'viewfinder 四角取景框' },
    { group: 'Tools & Preview', title: 'Redact', shortcut: 'B', keywords: 'blur pixelate 打码' },
    { group: 'Playback & Steps', title: 'Next step', shortcut: 'J', keywords: 'forward' },
  ];
  assert.equal(filterCommands(sampleCmds, '').length, 3);
  assert.equal(filterCommands(sampleCmds, 'brackets').length, 1);
  assert.equal(filterCommands(sampleCmds, 'highlight 2')[0].title, 'Corner Frame (brackets)');
  assert.equal(filterCommands(sampleCmds, '打码 blur')[0].shortcut, 'B');
  assert.equal(filterCommands(sampleCmds, 'nonexistent-xyz').length, 0);
});

test('audio voiceover extends hold, synthesizes PCM SFX, and muxes valid dual-track MP4', () => {
  const asc = buildAacAudioSpecificConfig(48000, 1);
  assert.deepEqual(Array.from(asc), [0x11, 0x88]);

  const session = createSession({
    title: 'Narrated Demo',
    steps: [
      {
        id: 'v1',
        kind: 'click',
        x: 320,
        y: 220,
        durationMs: 900,
        holdMs: 1200,
        label: 'Inspect billing',
        audio: { dataUrl: 'data:audio/wav;base64,UklGRg==', durationMs: 3600, mimeType: 'audio/wav' },
      },
    ],
  });
  assert.equal(session.steps[0].audio.durationMs, 3600);

  const tl = buildTimeline(session);
  assert.ok(tl.scenes[0].holdMs >= 2950, 'timeline extends holdMs when voiceover is longer than step');

  const voice = new Float32Array(2400).fill(0.25);
  const { pcm, sampleRate, hasSignal } = synthesizeTimelineAudioPcm(tl, {
    sampleRate: 48000,
    voiceoverBuffers: new Map([['v1', { samples: voice, sampleRate: 24000 }]]),
  });
  assert.equal(sampleRate, 48000);
  assert.equal(hasSignal, true);
  assert.ok(pcm.length > 48000);
  assert.ok(pcm.every((v) => Math.abs(v) <= 1.0001));

  const mp4 = muxMp4({
    width: 640,
    height: 400,
    fps: 30,
    avcC: Uint8Array.from([0x01, 0x42, 0x00, 0x1f, 0xff]),
    samples: [{ data: Uint8Array.from([0, 0, 0, 2, 0x65, 0x88]), durationUs: 33333, isKey: true }],
    audio: {
      sampleRate: 48000,
      channels: 1,
      audioConfig: asc,
      samples: [
        { data: Uint8Array.from([0x21, 0x10, 0x05]), durationSamples: 1024 },
        { data: Uint8Array.from([0x21, 0x10, 0x06]), durationSamples: 1024 },
      ],
    },
  });
  const text = Buffer.from(mp4).toString('latin1');
  assert.ok(text.includes('vide'));
  assert.ok(text.includes('soun'));
  assert.ok(text.includes('mp4a'));
  assert.ok(text.includes('esds'));
  assert.ok(text.includes('smhd'));

  const html = exportInteractiveHtml(session, { lang: 'zh' });
  assert.ok(html.includes('"audio":{"a0":"data:audio/wav;base64,UklGRg=="}'));
  assert.ok(html.includes('"audioId":"a0"'));
});

test('multi-aspect ratio presets adapt viewport, boost portrait zoom, and preserve in presets & HTML', () => {
  assert.deepEqual(ASPECT_RATIOS, ['auto', '16:9', '9:16', '1:1', '4:3', '3:4', '1.91:1']);
  const vVertical = resolveAspectViewport('9:16', { width: 1280, height: 800 }, 1600);
  assert.equal(vVertical.width, 900);
  assert.equal(vVertical.height, 1600);
  const vSquare = resolveAspectViewport('1:1', { width: 1280, height: 800 }, 1080);
  assert.equal(vSquare.width, 1080);
  assert.equal(vSquare.height, 1080);

  const session = createSession({
    title: 'Portrait Demo',
    viewport: { width: 1280, height: 800 },
    steps: [
      { id: 'p1', kind: 'click', x: 640, y: 400, scale: 1.25, rect: { left: 560, top: 380, width: 160, height: 42 }, label: 'Click CTA' },
    ],
  });
  const patched = applyDirectorPatch(session, JSON.stringify({ director: { aspectRatio: '9:16' } }));
  assert.equal(patched.ok, true);
  assert.equal(patched.session.director.aspectRatio, '9:16');

  const tl = buildTimeline(patched.session, { fitViewport: vVertical });
  assert.ok(tl.scenes[0].frameFit.h < 0.45);
  assert.ok(tl.scenes[0].camera.scale > 1.5, 'vertical portrait boosts focus scale');

  const preset = makeExportPreset('Reels Vertical', { director: patched.session.director });
  assert.equal(preset.director.aspectRatio, '9:16');

  const html = exportInteractiveHtml(patched.session, { lang: 'en' });
  assert.ok(html.includes('--cd-aspect:0.5625'));
});

test('springEase, velocity cursorTrail ghosts, and hideIdle cursorOpacity work across renderers', () => {
  assert.equal(springEase(0), 0);
  assert.equal(springEase(1), 1);
  assert.ok(springEase(0.6) > 0.9, 'underdamped spring reaches target crisply with overshoot feel');

  const session = createSession({
    title: 'Spring Physics Demo',
    director: {
      cursor: { preset: 'macos-dark', springPhysics: true, motionBlur: true, hideIdle: true },
    },
    steps: [
      { id: 'c1', kind: 'click', x: 180, y: 180, durationMs: 900, holdMs: 1400, label: 'Start' },
      { id: 'c2', kind: 'click', x: 1020, y: 620, durationMs: 900, holdMs: 1400, label: 'Finish' },
    ],
  });
  assert.equal(session.director.cursor.hideIdle, true);

  const tl = buildTimeline(session);
  const stMidMove = sampleTimelineState(tl, tl.scenes[1].startMs + 160);
  assert.equal(stMidMove.cursorPhase, 'move');
  assert.ok(Array.isArray(stMidMove.cursorTrail) && stMidMove.cursorTrail.length === 3);

  const stResting = sampleTimelineState(tl, tl.scenes[0].startMs + tl.scenes[0].durationMs + Math.round(tl.scenes[0].holdMs * 0.55));
  assert.equal(stResting.cursorOpacity, 0);
  const stPullOut = sampleTimelineState(tl, tl.scenes[0].startMs + tl.scenes[0].durationMs + Math.round(tl.scenes[0].holdMs * 0.86));
  assert.ok(stPullOut.cursorOpacity > 0.5, 'resting cursor fades back in before moving to next step');

  const noop = () => {};
  const ctx = {
    save: noop, restore: noop, beginPath: noop, closePath: noop, moveTo: noop, lineTo: noop,
    quadraticCurveTo: noop, arc: noop, rect: noop, fillRect: noop, fill: noop, stroke: noop,
    clip: noop, translate: noop, scale: noop, rotate: noop, fillText: noop,
    measureText: (txt) => ({ width: String(txt).length * 7 }),
  };
  drawTimelineFrame(ctx, tl, {}, tl.scenes[1].startMs + 160, 1280, 800, { showLabels: true });

  const html = exportInteractiveHtml(session, { lang: 'en' });
  assert.ok(html.includes('"hideIdle":true'));
});

test('syncRegionsAcrossSteps propagates regions across steps with IoU deduplication and page-scope filtering', () => {
  const session = createSession({
    title: 'Multi-step PII sync',
    steps: [
      {
        id: 's1',
        kind: 'click',
        x: 200,
        y: 200,
        viewport: { width: 1280, height: 800 },
        pageUrl: 'https://app.example.com/settings',
        desktop: { appName: 'App.exe' },
        regions: [
          { x: 0.72, y: 0.04, w: 0.18, h: 0.06, mode: 'blur', source: 'auto', baked: true, piiTypes: ['email'] },
          { x: 0.1, y: 0.8, w: 0.25, h: 0.08, mode: 'pixelate', source: 'manual', baked: false },
        ],
      },
      {
        id: 's2',
        kind: 'click',
        x: 320,
        y: 260,
        viewport: { width: 1280, height: 800 },
        pageUrl: 'https://app.example.com/billing',
        desktop: { appName: 'App.exe' },
        // Overlapping cover of region 0 should prevent duplicate insertion.
        regions: [{ x: 0.71, y: 0.035, w: 0.2, h: 0.07, mode: 'blur', source: 'auto', baked: false }],
      },
      {
        id: 's3',
        kind: 'click',
        x: 400,
        y: 300,
        viewport: { width: 1280, height: 800 },
        pageUrl: 'https://other-site.org/login',
        desktop: { appName: 'Browser.exe' },
        regions: [],
      },
    ],
  });

  // Page-scoped sync of all regions copies region 1 to s2 (region 0 already overlapped) and skips s3 (different site).
  const pageScoped = syncRegionsAcrossSteps(session, 's1', { scope: 'matching-page' });
  assert.equal(pageScoped.stepsUpdated, 1);
  assert.equal(pageScoped.regionsAdded, 1);
  assert.deepEqual(pageScoped.updatedStepIds, ['s2']);
  assert.equal(pageScoped.session.steps[1].regions.length, 2);
  assert.equal(pageScoped.session.steps[2].regions.length, 0);

  // Syncing again across matching page adds 0 duplicates.
  const secondPass = syncRegionsAcrossSteps(pageScoped.session, 's1', { scope: 'matching-page' });
  assert.equal(secondPass.regionsAdded, 0);
  assert.equal(secondPass.stepsUpdated, 0);

  // Syncing single baked region (index 0) across all steps marks copy as manual/non-baked so later steps can un-blur if needed.
  const allSingle = syncRegionsAcrossSteps(pageScoped.session, 's1', { regionIndex: 0, scope: 'all' });
  assert.equal(allSingle.stepsUpdated, 1);
  assert.equal(allSingle.regionsAdded, 1);
  assert.deepEqual(allSingle.updatedStepIds, ['s3']);
  assert.equal(allSingle.session.steps[2].regions[0].baked, false);
  assert.equal(allSingle.session.steps[2].regions[0].source, 'manual');

  // Desktop appName fallback matching when pageUrl is empty.
  const desktopSess = createSession({
    title: 'Desktop PII sync',
    steps: [
      {
        id: 'd1',
        viewport: { width: 1280, height: 720 },
        desktop: { appName: 'Slack.exe' },
        regions: [{ x: 0.05, y: 0.08, w: 0.14, h: 0.05, mode: 'solid', source: 'manual' }],
      },
      { id: 'd2', viewport: { width: 1280, height: 720 }, desktop: { appName: 'slack.exe' }, regions: [] },
      { id: 'd3', viewport: { width: 1280, height: 720 }, desktop: { appName: 'Code.exe' }, regions: [] },
    ],
  });
  const desktopSync = syncRegionsAcrossSteps(desktopSess, 'd1', { scope: 'matching-page' });
  assert.equal(desktopSync.stepsUpdated, 1);
  assert.deepEqual(desktopSync.updatedStepIds, ['d2']);
  assert.equal(desktopSync.session.steps[2].regions.length, 0);
});

test('diagnoseDemoSession and upgraded MCP tools (highlight, aspect ratio, cursor physics, guided HTML, diagnose_demo)', async () => {
  const sample = createSession({
    title: 'Setup for alice@acme.dev',
    viewport: { width: 1280, height: 800 },
    steps: [
      { id: 's1', kind: 'input', x: 300, y: 200, scale: 2.45, holdMs: 320, label: 'Enter alice@acme.dev', ocrStatus: 'pending' },
      { id: 's2', kind: 'input', x: 300, y: 280, scale: 1.5, holdMs: 1200, label: 'Enter workspace name', ocrStatus: 'skipped' },
      { id: 's3', kind: 'click', x: 640, y: 400, scale: 1.4, holdMs: 6200, label: 'Submit form', nRect: { x: 0.45, y: 0.48, w: 0.1, h: 0.05 }, ocrStatus: 'done' },
    ],
  });

  const diag = diagnoseDemoSession(sample);
  assert.ok(diag.score < 70, `expected degraded diagnostic score, got ${diag.score}`);
  const codes = new Set(diag.issues.map((i) => i.code));
  for (const expected of ['ocr_review', 'pii_in_text', 'form_input_streak', 'pacing_outlier', 'oversized_zoom', 'missing_target_rect']) {
    assert.ok(codes.has(expected), `missing diagnostic code "${expected}"`);
  }

  const fixed = applyDirectorPatch(sample, diag.suggestedPatch);
  assert.equal(fixed.ok, true);
  assert.ok(!fixed.session.title.includes('alice@acme.dev'));
  assert.ok(!fixed.session.steps[0].label.includes('alice@acme.dev'));
  assert.equal(fixed.session.director.highlight.style, 'brackets');
  assert.equal(fixed.session.director.pacing.preset, 'tutorial-calm');
  assert.equal(fixed.session.steps[0].scale, 1.85);
  assert.equal(fixed.session.steps[0].holdMs, 1100);
  assert.equal(fixed.session.steps[2].holdMs, 2400);

  // Clear OCR pending status after redaction review and re-diagnose to confirm higher score.
  fixed.session.steps[0].ocrStatus = 'done';
  const rediag = diagnoseDemoSession(fixed.session);
  assert.ok(rediag.score > diag.score, `expected score improvement (${diag.score} -> ${rediag.score})`);

  // Verify upgraded MCP server tools over stdio JSON-RPC 2.0.
  const dir = resolve(tmpdir(), `clickdemo-mcp-p2-9-${Date.now()}`);
  mkdirSync(dir, { recursive: true });
  const bundlePath = resolve(dir, 'upgrade.clickdemo.json');
  const outHtml = resolve(dir, 'guided-out.html');
  const tinyPngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const mcpSession = createSession({
    title: 'MCP Upgrade Demo',
    steps: [
      { id: 'm1', kind: 'input', x: 240, y: 180, label: 'Type api@acme.dev', holdMs: 350, ocrStatus: 'done' },
      { id: 'm2', kind: 'input', x: 240, y: 260, label: 'Confirm token', holdMs: 1400, ocrStatus: 'done' },
    ],
  });
  writeFileSync(bundlePath, exportSessionJson(mcpSession, { frames: { m1: `data:image/png;base64,${tinyPngBase64}`, m2: `data:image/png;base64,${tinyPngBase64}` } }), 'utf8');

  const serverPath = resolve(dirname(fileURLToPath(import.meta.url)), '../mcp/server.mjs');
  const child = spawn(process.execPath, [serverPath, '--dir', dir], { stdio: ['pipe', 'pipe', 'pipe'] });
  let buf = '';
  const pending = new Map();
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buf += chunk;
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      const r = pending.get(msg.id);
      if (r) {
        pending.delete(msg.id);
        r(msg);
      }
    }
  });
  let rpcId = 1;
  const rpc = (method, params = {}) => new Promise((resMsg, rejMsg) => {
    const id = rpcId++;
    const timer = setTimeout(() => rejMsg(new Error(`Timeout on ${method}`)), 5000);
    pending.set(id, (msg) => {
      clearTimeout(timer);
      resMsg(msg);
    });
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });

  try {
    await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } });

    const diagRes = await rpc('tools/call', { name: 'diagnose_demo', arguments: { projectPath: 'upgrade.clickdemo.json' } });
    const diagData = JSON.parse(diagRes.result.content[0].text);
    assert.equal(diagData.ok, true);
    assert.ok(diagData.issues.some((i) => i.code === 'form_input_streak'));
    assert.ok(diagData.issues.some((i) => i.code === 'pacing_outlier'));

    await rpc('tools/call', { name: 'set_highlight_style', arguments: { projectPath: 'upgrade.clickdemo.json', style: 'brackets', color: '#10b981', strokeWidth: 3 } });
    await rpc('tools/call', { name: 'set_aspect_ratio', arguments: { projectPath: 'upgrade.clickdemo.json', aspectRatio: '9:16' } });
    await rpc('tools/call', { name: 'set_cursor_style', arguments: { projectPath: 'upgrade.clickdemo.json', springPhysics: true, motionBlur: true, hideIdle: true } });

    const htmlRes = await rpc('tools/call', { name: 'export_html', arguments: { projectPath: 'upgrade.clickdemo.json', outputPath: outHtml, guided: true, lang: 'en' } });
    assert.equal(JSON.parse(htmlRes.result.content[0].text).ok, true);
    const html = readFileSync(outHtml, 'utf8');
    assert.ok(html.includes('--cd-aspect:0.5625'), 'aspect ratio 9:16 exported');
    assert.ok(html.includes('data-cd="guided"'), 'guided tour controls exported');
    assert.ok(html.includes('"style":"brackets"'), 'highlight style exported');
    assert.ok(html.includes('"hideIdle":true'), 'cursor physics hideIdle flag exported');
  } finally {
    child.stdin.end();
    child.kill();
  }
});
