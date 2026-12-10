#!/usr/bin/env node
/**
 * Generates the ClickVideo icon set (PNG) with zero dependencies.
 *
 * Design: a dark rounded square with an aqua-to-cyan gradient and a white cursor
 * arrow offset by a focus ring — the same mark used in the popup and the Studio
 * top bar, so the extension looks like one product everywhere.
 *
 * Run: node scripts/make-icons.mjs
 */

import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = resolve(ROOT, 'assets/icons');
const DESKTOP_ICON_DIR = resolve(ROOT, 'apps/desktop/src-tauri/icons');
const SIZES = [16, 32, 48, 128];

/* --------------------------------- PNG core -------------------------------- */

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

function chunk(type, payload) {
  const typeBytes = Buffer.from(type, 'ascii');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(payload.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBytes, payload])), 0);
  return Buffer.concat([length, typeBytes, payload, crc]);
}

function encodePng(width, height, rgba) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type: RGBA
  ihdr[10] = 0; // deflate
  ihdr[11] = 0; // adaptive filtering
  ihdr[12] = 0; // no interlace

  // Filter type 0 (None) per scanline.
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, y * stride + stride);
  }

  return Buffer.concat([
    signature,
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * Packs pre-rendered PNG buffers into a multi-resolution Windows `.ico` container.
 */
function encodeIco(pngEntries) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // image type: icon
  header.writeUInt16LE(pngEntries.length, 4);

  const dirEntries = [];
  const payloads = [];
  let offset = 6 + pngEntries.length * 16;

  for (const { size, data } of pngEntries) {
    const dim = size >= 256 ? 0 : size;
    const entry = Buffer.alloc(16);
    entry[0] = dim;
    entry[1] = dim;
    entry[2] = 0; // palette colors
    entry[3] = 0; // reserved
    entry.writeUInt16LE(1, 4); // color planes
    entry.writeUInt16LE(32, 6); // bits per pixel
    entry.writeUInt32LE(data.length, 8);
    entry.writeUInt32LE(offset, 12);
    dirEntries.push(entry);
    payloads.push(data);
    offset += data.length;
  }

  return Buffer.concat([header, ...dirEntries, ...payloads]);
}

/* -------------------------------- rendering -------------------------------- */

const lerp = (a, b, t) => a + (b - a) * t;

function smoothstep(edge0, edge1, x) {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * Renders one icon at `size` px with 4x supersampling for clean edges.
 */
function renderIcon(size) {
  const ss = 4;
  const s = size * ss;
  const rgba = Buffer.alloc(size * size * 4);

  // Rounded-square mask + gradient background.
  const radius = s * 0.235;
  const inset = s * 0.02;

  const inRoundedRect = (x, y) => {
    const left = inset;
    const top = inset;
    const right = s - inset;
    const bottom = s - inset;
    if (x < left || x > right || y < top || y > bottom) return 0;
    const cx = Math.min(Math.max(x, left + radius), right - radius);
    const cy = Math.min(Math.max(y, top + radius), bottom - radius);
    const dx = x - cx;
    const dy = y - cy;
    const d = Math.hypot(dx, dy);
    return 1 - smoothstep(radius - ss * 0.8, radius, d);
  };

  // Cursor polygon in normalized icon space (matches the SVG used in the UI).
  const poly = [
    [0.255, 0.165],
    [0.745, 0.545],
    [0.545, 0.585],
    [0.645, 0.795],
    [0.535, 0.845],
    [0.445, 0.635],
    [0.275, 0.755],
  ];

  const pointInPoly = (px, py) => {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i, i += 1) {
      const [xi, yi] = poly[i];
      const [xj, yj] = poly[j];
      if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  };

  /** Shortest distance from a point to any polygon edge — used for the outline. */
  const distToPoly = (px, py) => {
    let best = Infinity;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i, i += 1) {
      const [x1, y1] = poly[j];
      const [x2, y2] = poly[i];
      const vx = x2 - x1;
      const vy = y2 - y1;
      const len2 = vx * vx + vy * vy || 1;
      let t = ((px - x1) * vx + (py - y1) * vy) / len2;
      t = Math.max(0, Math.min(1, t));
      const d = Math.hypot(px - (x1 + vx * t), py - (y1 + vy * t));
      if (d < best) best = d;
    }
    return best;
  };

  const outlineW = 0.045; // normalized units

  // Focus ring around the arrow's centre of mass — reads as a "click focus" ring.
  const ringCx = 0.43 * s;
  const ringCy = 0.46 * s;
  const ringR = s * 0.31;
  const ringW = s * 0.05;

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;

      for (let sy = 0; sy < ss; sy += 1) {
        for (let sx = 0; sx < ss; sx += 1) {
          const px = x * ss + sx + 0.5;
          const py = y * ss + sy + 0.5;
          const mask = inRoundedRect(px, py);
          if (mask <= 0) continue;

          // Diagonal aqua -> deep blue gradient.
          const t = Math.min(1, Math.max(0, (px / s) * 0.55 + (py / s) * 0.45));
          let cr = lerp(103, 14, t);
          let cg = lerp(232, 165, t);
          let cb = lerp(249, 233, t);

          // Ring highlight.
          const dist = Math.hypot(px - ringCx, py - ringCy);
          const ring = 1 - smoothstep(ringW * 0.55, ringW, Math.abs(dist - ringR));
          if (ring > 0) {
            cr = lerp(cr, 255, ring * 0.55);
            cg = lerp(cg, 255, ring * 0.55);
            cb = lerp(cb, 255, ring * 0.55);
          }

          // White cursor arrow with a thin dark outline so it reads on light marks.
          const nx = px / s;
          const ny = py / s;
          const inside = pointInPoly(nx, ny);
          const edge = distToPoly(nx, ny);
          if (inside) {
            cr = 255;
            cg = 255;
            cb = 255;
          } else if (edge < outlineW) {
            const k = 1 - smoothstep(outlineW * 0.6, outlineW, edge);
            cr = lerp(cr, 12, k);
            cg = lerp(cg, 18, k);
            cb = lerp(cb, 32, k);
          }

          r += cr * mask;
          g += cg * mask;
          b += cb * mask;
          a += 255 * mask;
        }
      }

      const samples = ss * ss;
      const i = (y * size + x) * 4;
      const alpha = a / samples;
      if (alpha > 0) {
        // Un-premultiply so edge pixels keep their colour instead of darkening.
        const k = alpha / 255;
        rgba[i] = Math.round(Math.min(255, r / samples / k));
        rgba[i + 1] = Math.round(Math.min(255, g / samples / k));
        rgba[i + 2] = Math.round(Math.min(255, b / samples / k));
        rgba[i + 3] = Math.round(alpha);
      }
    }
  }

  return encodePng(size, size, rgba);
}

mkdirSync(OUT_DIR, { recursive: true });
mkdirSync(DESKTOP_ICON_DIR, { recursive: true });

const written = [];
const pngBySize = new Map();
for (const size of SIZES) {
  const png = renderIcon(size);
  pngBySize.set(size, png);
  const path = resolve(OUT_DIR, `icon-${size}.png`);
  writeFileSync(path, png);
  written.push(`${path} (${png.length} bytes)`);
}

// The Chrome Web Store wants a 128px icon on its own; keep a copy with a clear name.
const store = pngBySize.get(128) || renderIcon(128);
writeFileSync(resolve(OUT_DIR, 'store-128.png'), store);

// Windows multi-resolution .ico + desktop PNGs for Tauri bundle & tray icon.
const ico = encodeIco(SIZES.map((size) => ({ size, data: pngBySize.get(size) })));
const icoPath = resolve(OUT_DIR, 'icon.ico');
writeFileSync(icoPath, ico);
written.push(`${icoPath} (${ico.length} bytes)`);

writeFileSync(resolve(DESKTOP_ICON_DIR, 'icon.ico'), ico);
writeFileSync(resolve(DESKTOP_ICON_DIR, '32x32.png'), pngBySize.get(32));
writeFileSync(resolve(DESKTOP_ICON_DIR, '128x128.png'), store);
writeFileSync(resolve(DESKTOP_ICON_DIR, 'icon.png'), store);

console.log(`Generated ${written.length} icons:`);
for (const line of written) console.log(`  ${line}`);
