import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  addRegion,
  addStep,
  clamp,
  createSession,
  createStep,
  denormalizePoint,
  MAX_STEPS,
  moveStep,
  normalizePoint,
  reconcileStepToFrame,
  regionToRect,
  removeRegion,
  removeStep,
  updateStep,
} from '../src/core/model.js';
import {
  buildTimeline,
  buildTrail,
  computeCamera,
  computeZoomKeyframe,
  cubicBezierEase,
  EASINGS,
  lerpCamera,
  sceneAtTime,
  suggestScale,
} from '../src/core/motion-engine.js';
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
} from '../src/core/pii-redactor.js';
import {
  bytesToBase64,
  createMemoryBackend,
  dataUrlToBytes,
  getBackend,
  loadSessionFrames,
  resetMemoryBackend,
  saveFrame,
  saveSession,
  listSessions,
  deleteSession,
  sanitizeImportedSession,
} from '../src/core/storage.js';
import { exportGalleryHtml, exportInteractiveHtml, exportSessionJson, estimateExportSize } from '../src/core/html-exporter.js';
import { GifEncoder, encodeGif } from '../src/core/gif-encoder.js';
import { chooseAvcLevel, fitFrameSize, muxMp4, drawTimelineFrame } from '../src/core/mp4-muxer.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/* ------------------------------- manifest -------------------------------- */

test('manifest.json is valid MV3 with minimal permissions', () => {
  const manifest = JSON.parse(readFileSync(resolve(ROOT, 'manifest.json'), 'utf8'));
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.background.type, 'module');

  // No broad host permissions: activeTab only.
  assert.ok(!manifest.host_permissions, 'must not request host_permissions');
  assert.ok(!manifest.permissions.includes('<all_urls>'));
  for (const perm of manifest.permissions) {
    assert.ok(['activeTab', 'storage', 'scripting', 'unlimitedStorage'].includes(perm), `unexpected permission: ${perm}`);
  }

  assert.ok(existsSync(resolve(ROOT, manifest.action.default_popup)));
  assert.ok(existsSync(resolve(ROOT, manifest.background.service_worker)));
  assert.ok(existsSync(resolve(ROOT, 'src/content/recorder.js')));
  assert.ok(existsSync(resolve(ROOT, 'src/studio/studio.html')));
  assert.ok(existsSync(resolve(ROOT, 'src/studio/studio.css')));

  for (const size of ['16', '32', '48', '128']) {
    assert.ok(existsSync(resolve(ROOT, manifest.icons[size])), `missing icon ${size}`);
  }

  assert.ok(manifest.commands['toggle-recording'].suggested_key.default, 'recording shortcut must be declared');
});

test('every HTML entry point references files that exist', () => {
  for (const page of ['src/popup/popup.html', 'src/studio/studio.html']) {
    const html = readFileSync(resolve(ROOT, page), 'utf8');
    const refs = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1]).filter((p) => !p.startsWith('http'));
    for (const ref of refs) {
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
  assert.ok(readme.includes('src/studio/'), 'README must point at the Studio source');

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
