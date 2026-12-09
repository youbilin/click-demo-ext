/**
 * PII redactor — two layers of protection.
 *
 * Layer 1 (text): pattern detection for e-mails, API tokens, card numbers,
 * phone numbers, JWTs, IPv4 addresses and SSN-shaped numbers. Used on the step
 * labels, notes, page titles and the recorder's DOM text snippets, so nothing
 * sensitive ever enters the session JSON in the first place.
 *
 * Layer 2 (pixels): destructive redaction on raw RGBA buffers. The functions in
 * this file take a plain `{ data, width, height }` object — the exact shape of
 * an `ImageData` — so the very same code runs inside the browser (OffscreenCanvas
 * `getImageData` -> redact -> `putImageData`) and inside Node.js unit tests.
 * Redacted pixels are *overwritten*, never covered by a CSS layer, which is what
 * ROADMAP §4.4 demands: opening DevTools on the exported HTML cannot recover the
 * original pixels because they are simply not in the file any more.
 */

import { clamp, regionToRect } from './model.js';

export const REDACTION_MODES = ['pixelate', 'blur', 'solid'];

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;
// Both Stripe key families are in the wild: modern `sk_live_…` / `sk_test_…` /
// `sk_proj_…` / `rk_live_…` (underscore) and the legacy `sk-…` / `sk-proj-…`
// (hyphen). Matching only one of them silently lets the other through.
const API_KEY =
  /\b(?:(?:sk|rk)_(?:live|test|proj)_[A-Za-z0-9]{10,}|sk-(?:proj-|live_|test_)?[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abposr]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{30,}|AKIA[0-9A-Z]{16}|eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,})\b/g;
const BEARER = /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/g;
const CARD = /\b(?:4\d{3}|5[1-5]\d{2}|3[47]\d{2}|6(?:011|5\d{2}))[ -]?\d{4}[ -]?\d{4}[ -]?\d{1,4}\b/g;
const PHONE_CN = /\b(?:\+?86[-\s]?)?1[3-9]\d{9}\b/g;
const PHONE_INTL = /\+\d{1,3}[ -]?(?:\(\d{1,4}\)[ -]?)?\d{3,4}[ -]?\d{3,4}(?:[ -]?\d{1,4})?/g;
const SSN = /\b\d{3}-\d{2}-\d{4}\b/g;
const IPV4 = /\b(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\b/g;
const PRIVATE_IP = /\b(?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}\b/g;

/** Ordered rules — the first matching type wins for a given span. */
export const PII_RULES = [
  { type: 'api_key', regex: API_KEY, severity: 'critical', mask: '[API_KEY]' },
  { type: 'jwt', regex: /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, severity: 'critical', mask: '[JWT]' },
  { type: 'bearer', regex: BEARER, severity: 'critical', mask: '[BEARER_TOKEN]' },
  { type: 'card', regex: CARD, severity: 'critical', mask: '[CARD]' },
  { type: 'ssn', regex: SSN, severity: 'high', mask: '[SSN]' },
  { type: 'email', regex: EMAIL, severity: 'high', mask: '[EMAIL]' },
  { type: 'phone', regex: PHONE_CN, severity: 'medium', mask: '[PHONE]' },
  { type: 'phone', regex: PHONE_INTL, severity: 'medium', mask: '[PHONE]' },
  { type: 'private_ip', regex: PRIVATE_IP, severity: 'medium', mask: '[PRIVATE_IP]' },
  { type: 'ip', regex: IPV4, severity: 'low', mask: '[IP]' },
];

/** Turns on/off rule groups from the Studio settings panel. */
export function activeRules(options = {}) {
  const disabled = new Set(options.disabledTypes || []);
  const only = options.enabledTypes ? new Set(options.enabledTypes) : null;
  return PII_RULES.filter((rule) => {
    if (disabled.has(rule.type)) return false;
    if (only && !only.has(rule.type)) return false;
    return true;
  });
}

/**
 * Detects every PII span in a string. Overlapping matches are resolved by
 * severity so `sk-live...` never produces both an api_key and a generic token.
 */
export function detectPiiMatches(text, options = {}) {
  const input = typeof text === 'string' ? text : '';
  if (!input) return [];

  const found = [];
  for (const rule of activeRules(options)) {
    const regex = new RegExp(rule.regex.source, rule.regex.flags.includes('g') ? rule.regex.flags : `${rule.regex.flags}g`);
    let match = regex.exec(input);
    let guard = 0;
    while (match !== null && guard < 500) {
      found.push({
        type: rule.type,
        severity: rule.severity,
        mask: rule.mask,
        value: match[0],
        index: match.index,
        end: match.index + match[0].length,
      });
      if (match[0].length === 0) regex.lastIndex += 1;
      match = regex.exec(input);
      guard += 1;
    }
  }

  const severityRank = { critical: 0, high: 1, medium: 2, low: 3 };
  found.sort((a, b) => a.index - b.index || severityRank[a.severity] - severityRank[b.severity] || b.end - a.end);

  const merged = [];
  for (const item of found) {
    const last = merged[merged.length - 1];
    if (last && item.index < last.end) continue; // keep the higher-severity first match
    merged.push(item);
  }
  return merged;
}

/** Replaces every detected span with its stable mask token. */
export function redactText(text, options = {}) {
  const input = typeof text === 'string' ? text : '';
  if (!input) return '';
  const matches = detectPiiMatches(input, options);
  if (!matches.length) return input;

  let output = '';
  let cursor = 0;
  for (const match of matches) {
    output += input.slice(cursor, match.index);
    output += options.keepTail && match.type === 'email' ? maskEmail(match.value) : match.mask;
    cursor = match.end;
  }
  return output + input.slice(cursor);
}

/** `alice@acme.io` -> `a***e@acme.io`, for labels where domain context matters. */
export function maskEmail(email) {
  const [local, domain] = String(email).split('@');
  if (!domain) return '[EMAIL]';
  const head = local.slice(0, 1);
  const tail = local.length > 1 ? local.slice(-1) : '';
  return `${head}***${tail}@${domain}`;
}

/** Which PII types appear in this text (deduplicated, for badges in the UI). */
export function detectPiiTypes(text, options = {}) {
  const types = new Set(detectPiiMatches(text, options).map((m) => m.type));
  return [...types];
}

/**
 * Recursively redacts every string in an object/array. Used before a session is
 * persisted so the IndexedDB copy is already clean.
 */
export function deepRedact(value, options = {}, depth = 0) {
  if (depth > 8) return value;
  if (typeof value === 'string') return redactText(value, options);
  if (Array.isArray(value)) return value.map((item) => deepRedact(item, options, depth + 1));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [key, item] of Object.entries(value)) out[key] = deepRedact(item, options, depth + 1);
    return out;
  }
  return value;
}

/**
 * Merges candidate rects into non-overlapping regions, expanding each rect by a
 * small padding so a blurred token never shows a legible fringe.
 */
export function mergeRegions(rects, padding = 0.004) {
  const list = (rects || [])
    .filter((r) => r && Number(r.w) > 0 && Number(r.h) > 0)
    .map((r) => {
      const x = clamp(Number(r.x) - padding, 0, 1);
      const y = clamp(Number(r.y) - padding, 0, 1);
      const right = clamp(Number(r.x) + Number(r.w) + padding, x + 0.001, 1);
      const bottom = clamp(Number(r.y) + Number(r.h) + padding, y + 0.001, 1);
      return {
        x,
        y,
        w: Math.max(0.001, right - x),
        h: Math.max(0.001, bottom - y),
        mode: REDACTION_MODES.includes(r.mode) ? r.mode : 'pixelate',
        source: r.source === 'manual' ? 'manual' : 'auto',
        baked: Boolean(r.baked),
        piiTypes: Array.isArray(r.piiTypes) ? [...r.piiTypes] : [],
      };
    });

  const overlaps = (a, b) =>
    a.x < b.x + b.w &&
    a.x + a.w > b.x &&
    a.y < b.y + b.h &&
    a.y + a.h > b.y;

  const merged = [];
  for (const rect of list) {
    let cur = { ...rect };
    let changed = true;
    while (changed) {
      changed = false;
      for (let i = merged.length - 1; i >= 0; i -= 1) {
        const other = merged[i];
        if (!overlaps(cur, other)) continue;
        const left = Math.min(other.x, cur.x);
        const top = Math.min(other.y, cur.y);
        const right = Math.min(1, Math.max(other.x + other.w, cur.x + cur.w));
        const bottom = Math.min(1, Math.max(other.y + other.h, cur.y + cur.h));
        cur = {
          x: left,
          y: top,
          w: Math.max(0.001, right - left),
          h: Math.max(0.001, bottom - top),
          mode: other.mode,
          source: other.source === 'manual' || cur.source === 'manual' ? 'manual' : 'auto',
          baked: Boolean(other.baked || cur.baked),
          piiTypes: [...new Set([...(other.piiTypes || []), ...(cur.piiTypes || [])])],
        };
        merged.splice(i, 1);
        changed = true;
      }
    }
    merged.push(cur);
  }
  return merged;
}

/* ------------------------------------------------------------------ *
 * Pixel-level destructive redaction (browser and Node both can run this)
 * ------------------------------------------------------------------ */

/**
 * Draws solid blocks over a rect. Every pixel of the rect is overwritten with a
 * single colour so no gradient of the original content survives.
 */
export function pixelateRegion(image, rect, { blockSize = 10, color = null } = {}) {
  const { data, width, height } = image;
  const box = clampRect(rect, width, height);
  if (!box) return image;
  const step = Math.max(4, Math.round(blockSize));

  for (let by = box.top; by < box.top + box.height; by += step) {
    const yEnd = Math.min(by + step, box.top + box.height);
    for (let bx = box.left; bx < box.left + box.width; bx += step) {
      const xEnd = Math.min(bx + step, box.left + box.width);
      // Average the source block first (keeps the image readable), then write the
      // average back into every pixel of the block — the original pixels are gone.
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      let count = 0;
      for (let y = by; y < yEnd; y += 1) {
        for (let x = bx; x < xEnd; x += 1) {
          const i = (y * width + x) * 4;
          r += data[i];
          g += data[i + 1];
          b += data[i + 2];
          a += data[i + 3];
          count += 1;
        }
      }
      if (!count) continue;
      const avg = color
        ? { r: color[0], g: color[1], b: color[2], a: color[3] ?? 255 }
        : { r: r / count, g: g / count, b: b / count, a: a / count };
      for (let y = by; y < yEnd; y += 1) {
        for (let x = bx; x < xEnd; x += 1) {
          const i = (y * width + x) * 4;
          data[i] = avg.r;
          data[i + 1] = avg.g;
          data[i + 2] = avg.b;
          data[i + 3] = avg.a;
        }
      }
    }
  }
  return image;
}

/**
 * Box blur over a rect, done on a copy so the pass is order independent.
 *
 * Sampling deliberately reaches *outside* the rect (neighbourhood pixels are pulled
 * from the full image, clamped to the image bounds rather than to the rect). If it
 * were clamped to the rect, a 30 px-tall region blurred with a 10 px radius would
 * average mostly its own pixels and the text would survive — which is exactly what
 * the pre-fix implementation did.
 */
export function blurRegion(image, rect, { radius = 8 } = {}) {
  const { data, width, height } = image;
  const box = clampRect(rect, width, height);
  if (!box) return image;
  const r = clamp(Math.round(radius), 1, 60);

  // Box blur as two separable passes (horizontal, then vertical). A full 2D pass is
  // O(w*h*r^2); separable is O(w*h*r) and produces the same average for a box kernel.
  const tmp = new Uint8ClampedArray(data);

  // Horizontal pass: tmp <- data
  for (let y = box.top; y < box.top + box.height; y += 1) {
    const rowStart = y * width;
    for (let x = box.left; x < box.left + box.width; x += 1) {
      let sr = 0;
      let sg = 0;
      let sb = 0;
      let sa = 0;
      let n = 0;
      const from = Math.max(0, x - r);
      const to = Math.min(width - 1, x + r);
      for (let sx = from; sx <= to; sx += 1) {
        const i = (rowStart + sx) * 4;
        sr += data[i];
        sg += data[i + 1];
        sb += data[i + 2];
        sa += data[i + 3];
        n += 1;
      }
      const i = (rowStart + x) * 4;
      tmp[i] = sr / n;
      tmp[i + 1] = sg / n;
      tmp[i + 2] = sb / n;
      tmp[i + 3] = sa / n;
    }
  }

  // Vertical pass: data <- tmp
  for (let x = box.left; x < box.left + box.width; x += 1) {
    for (let y = box.top; y < box.top + box.height; y += 1) {
      let sr = 0;
      let sg = 0;
      let sb = 0;
      let sa = 0;
      let n = 0;
      const from = Math.max(0, y - r);
      const to = Math.min(height - 1, y + r);
      for (let sy = from; sy <= to; sy += 1) {
        const i = (sy * width + x) * 4;
        sr += tmp[i];
        sg += tmp[i + 1];
        sb += tmp[i + 2];
        sa += tmp[i + 3];
        n += 1;
      }
      const i = (y * width + x) * 4;
      data[i] = sr / n;
      data[i + 1] = sg / n;
      data[i + 2] = sb / n;
      data[i + 3] = sa / n;
    }
  }
  return image;
}

/**
 * Applies the full region list to an image. `regions` are normalized (0..1)
 * so the same list redacts the live screenshot, the exported WebP and the
 * rendered GIF frame.
 */
export function applyRedactions(image, regions, options = {}) {
  const { width, height } = image;
  for (const region of regions || []) {
    const rect = regionToRect(region, width, height);
    if (region.mode === 'blur') {
      // Radius proportional to the region's short edge: a fixed 8 px leaves 20 px
      // display type readable, a third of the height does not.
      const radius = options.blurRadius ?? Math.max(8, Math.round(Math.min(rect.width, rect.height) / 3));
      blurRegion(image, rect, { radius });
    } else if (region.mode === 'solid') {
      pixelateRegion(image, rect, { blockSize: Math.max(rect.width, rect.height), color: options.solidColor ?? [17, 24, 39, 255] });
    } else {
      pixelateRegion(image, rect, { blockSize: options.blockSize ?? Math.max(6, Math.round(Math.min(rect.width, rect.height) / 5)) });
    }
  }
  return image;
}

/**
 * Counts how many neighbours in a rect still share the original pixel value —
 * a redaction self-check used by the tests and by the Studio's "verify" button.
 */
export function redactionCoverage(before, after, regions) {
  const { width, height } = before;
  let total = 0;
  let changed = 0;
  for (const region of regions || []) {
    const rect = regionToRect(region, width, height);
    for (let y = rect.top; y < rect.top + rect.height; y += 1) {
      for (let x = rect.left; x < rect.left + rect.width; x += 1) {
        const i = (y * width + x) * 4;
        total += 1;
        if (before.data[i] !== after.data[i] || before.data[i + 1] !== after.data[i + 1] || before.data[i + 2] !== after.data[i + 2]) {
          changed += 1;
        }
      }
    }
  }
  return { total, changed, ratio: total ? changed / total : 0 };
}

function clampRect(rect, width, height) {
  if (!rect) return null;
  const left = clamp(Math.floor(rect.left ?? rect.x ?? 0), 0, Math.max(0, width - 1));
  const top = clamp(Math.floor(rect.top ?? rect.y ?? 0), 0, Math.max(0, height - 1));
  const w = clamp(Math.ceil(rect.width ?? rect.w ?? 0), 1, width - left);
  const h = clamp(Math.ceil(rect.height ?? rect.h ?? 0), 1, height - top);
  return { left, top, width: w, height: h };
}
