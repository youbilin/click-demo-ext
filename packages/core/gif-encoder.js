/**
 * Minimal, dependency-free GIF89a encoder.
 *
 * Why hand-rolled: the whole point of ClickVideo is "zero backend, zero CDN, zero
 * npm dependency", and a GIF is the one format that renders inline in every
 * GitHub README. The encoder uses a fixed 6-6-6 web-safe cube plus a 40-step
 * greyscale ramp (256 entries), maps pixels through a 32³ lookup table so the
 * per-pixel cost is one array read, and writes a standard LZW bitstream.
 *
 * API:
 *   const enc = new GifEncoder(width, height, { delayMs: 90, loop: 0 });
 *   enc.addFrame(rgbaUint8ClampedArray);   // RGBA, width * height * 4
 *   const bytes = enc.finish();            // Uint8Array -> Blob([bytes], {type:'image/gif'})
 */

const PALETTE = buildPalette();
const LUT = buildLookupTable(PALETTE);

/** 4x4 Bayer ordered dithering matrix (scaled to [-16, 15] for 6-level palette). */
const BAYER4 = [
  -15, 1, -11, 5,
  9, -7, 13, -3,
  -9, 7, -13, 3,
  15, -1, 11, -5,
];

export const GIF_PRESETS = {
  compact: { label: 'Compact (480px · 10fps)', width: 480, fps: 10, maxFrames: 110, dither: true },
  balanced: { label: 'Balanced (640px · 12fps)', width: 640, fps: 12, maxFrames: 150, dither: true },
  high: { label: 'High (800px · 15fps)', width: 800, fps: 15, maxFrames: 200, dither: true },
};

function buildPalette() {
  const palette = new Uint8Array(256 * 3);
  let i = 0;
  for (let r = 0; r < 6; r += 1) {
    for (let g = 0; g < 6; g += 1) {
      for (let b = 0; b < 6; b += 1) {
        palette[i * 3] = Math.round((r * 255) / 5);
        palette[i * 3 + 1] = Math.round((g * 255) / 5);
        palette[i * 3 + 2] = Math.round((b * 255) / 5);
        i += 1;
      }
    }
  }
  // 216 web-safe colours used; fill the rest with a linear grey ramp.
  for (; i < 256; i += 1) {
    const v = Math.round(((i - 216) / 39) * 255);
    palette[i * 3] = v;
    palette[i * 3 + 1] = v;
    palette[i * 3 + 2] = v;
  }
  return palette;
}

/** 32x32x32 -> nearest palette index, computed once and shared by every frame. */
function buildLookupTable(palette) {
  const lut = new Uint8Array(32 * 32 * 32);
  for (let r = 0; r < 32; r += 1) {
    for (let g = 0; g < 32; g += 1) {
      for (let b = 0; b < 32; b += 1) {
        const rr = Math.round((r / 31) * 255);
        const gg = Math.round((g / 31) * 255);
        const bb = Math.round((b / 31) * 255);
        let best = 0;
        let bestDist = Infinity;
        for (let p = 0; p < 256; p += 1) {
          const dr = rr - palette[p * 3];
          const dg = gg - palette[p * 3 + 1];
          const db = bb - palette[p * 3 + 2];
          const dist = dr * dr * 0.299 + dg * dg * 0.587 + db * db * 0.114;
          if (dist < bestDist) {
            bestDist = dist;
            best = p;
          }
        }
        lut[(r << 10) | (g << 5) | b] = best;
      }
    }
  }
  return lut;
}

function writeU16(out, value) {
  out.push(value & 0xff, (value >> 8) & 0xff);
}

function writeString(out, text) {
  for (let i = 0; i < text.length; i += 1) out.push(text.charCodeAt(i) & 0xff);
}

export class GifEncoder {
  constructor(width, height, options = {}) {
    this.width = Math.max(1, Math.round(width));
    this.height = Math.max(1, Math.round(height));
    this.loop = options.loop ?? 0; // 0 = infinite
    this.dither = options.dither !== false;
    this.frames = [];
    this.delayCs = Math.max(2, Math.round((options.delayMs ?? 90) / 10));
  }

  /** @param {Uint8ClampedArray|Uint8Array} rgba */
  addFrame(rgba, delayMs) {
    if (!rgba || rgba.length < this.width * this.height * 4) {
      throw new Error('GifEncoder.addFrame: RGBA buffer too small');
    }
    this.frames.push({
      indices: quantize(rgba, this.width, this.height, this.dither),
      delayCs: delayMs ? Math.max(2, Math.round(delayMs / 10)) : this.delayCs,
    });
    return this;
  }

  finish() {
    const chunks = [];
    const head = [];
    writeString(head, 'GIF89a');
    writeU16(head, this.width);
    writeU16(head, this.height);
    head.push(0xf7, 0, 0); // global colour table, 256 entries, 8-bit
    for (let i = 0; i < 256 * 3; i += 1) head.push(PALETTE[i]);

    // Netscape looping extension.
    head.push(0x21, 0xff, 0x0b);
    writeString(head, 'NETSCAPE2.0');
    head.push(0x03, 0x01);
    writeU16(head, this.loop);
    head.push(0x00);
    chunks.push(Uint8Array.from(head));

    for (const frame of this.frames) {
      const desc = [];
      // Graphic control extension: disposal 1 (do not dispose = flicker-free full frame), no transparency.
      desc.push(0x21, 0xf9, 0x04, 0x04);
      writeU16(desc, frame.delayCs);
      desc.push(0x00, 0x00);

      desc.push(0x2c);
      writeU16(desc, 0);
      writeU16(desc, 0);
      writeU16(desc, this.width);
      writeU16(desc, this.height);
      desc.push(0x00);
      chunks.push(Uint8Array.from(desc));

      chunks.push(encodeLzw(frame.indices, 8));
    }

    chunks.push(Uint8Array.from([0x3b]));
    const total = chunks.reduce((sum, c) => sum + c.length, 0);
    const result = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      result.set(chunk, offset);
      offset += chunk.length;
    }
    return result;
  }
}

function quantize(rgba, width, height, dither = true) {
  const pixelCount = width * height;
  const indices = new Uint8Array(pixelCount);
  if (!dither) {
    for (let p = 0; p < pixelCount; p += 1) {
      const i = p * 4;
      if (rgba[i + 3] < 8) { indices[p] = 255; continue; }
      indices[p] = LUT[((rgba[i] >> 3) << 10) | ((rgba[i + 1] >> 3) << 5) | (rgba[i + 2] >> 3)];
    }
    return indices;
  }

  for (let y = 0; y < height; y += 1) {
    const rowOff = (y & 3) << 2;
    const rowIdx = y * width;
    for (let x = 0; x < width; x += 1) {
      const p = rowIdx + x;
      const i = p * 4;
      if (rgba[i + 3] < 8) { indices[p] = 255; continue; }
      const d = BAYER4[rowOff | (x & 3)];
      const r = Math.max(0, Math.min(255, rgba[i] + d)) >> 3;
      const g = Math.max(0, Math.min(255, rgba[i + 1] + d)) >> 3;
      const b = Math.max(0, Math.min(255, rgba[i + 2] + d)) >> 3;
      indices[p] = LUT[(r << 10) | (g << 5) | b];
    }
  }
  return indices;
}

/** Standard GIF variable-length-code LZW, with 255-byte sub-blocks. */
function encodeLzw(indices, minCodeSize) {
  const blocks = [Uint8Array.from([minCodeSize])];

  const clearCode = 1 << minCodeSize;
  const eoiCode = clearCode + 1;
  const dictionary = new Map();
  let nextCode = eoiCode + 1;
  let codeSize = minCodeSize + 1;

  let cur = 0;
  let curBits = 0;

  const block = new Uint8Array(256);
  let blockLen = 0;
  const flushBlock = () => {
    if (!blockLen) return;
    block[0] = blockLen;
    blocks.push(block.slice(0, blockLen + 1));
    blockLen = 0;
  };
  const pushByte = (byte) => {
    blockLen += 1;
    block[blockLen] = byte;
    if (blockLen === 255) flushBlock();
  };
  const emit = (code) => {
    cur |= code << curBits;
    curBits += codeSize;
    while (curBits >= 8) {
      pushByte(cur & 0xff);
      cur >>= 8;
      curBits -= 8;
    }
  };

  emit(clearCode);
  let prefix = indices[0];
  for (let i = 1; i < indices.length; i += 1) {
    const k = indices[i];
    const key = (prefix << 8) | k;
    const hit = dictionary.get(key);
    if (hit !== undefined) {
      prefix = hit;
      continue;
    }
    emit(prefix);
    dictionary.set(key, nextCode);
    nextCode += 1;
    if (nextCode > (1 << codeSize) && codeSize < 12) {
      codeSize += 1;
    } else if (nextCode > 4095) {
      emit(clearCode);
      dictionary.clear();
      nextCode = eoiCode + 1;
      codeSize = minCodeSize + 1;
    }
    prefix = k;
  }
  emit(prefix);
  emit(eoiCode);

  if (curBits > 0) pushByte(cur & 0xff);
  flushBlock();
  blocks.push(Uint8Array.from([0x00]));

  const total = blocks.reduce((sum, b) => sum + b.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const b of blocks) {
    out.set(b, offset);
    offset += b.length;
  }
  return out;
}

/** Convenience wrapper used by the Studio and the Node.js export script. */
export function encodeGif(frames, width, height, options = {}) {
  const encoder = new GifEncoder(width, height, {
    loop: options.loop ?? 0,
    delayMs: options.delayMs,
    dither: options.dither,
  });
  for (const frame of frames) {
    const delay = Array.isArray(frame) ? undefined : frame.delayMs;
    const pixels = frame?.rgba && !Array.isArray(frame) ? frame.rgba : frame;
    encoder.addFrame(pixels, delay);
  }
  return encoder.finish();
}
