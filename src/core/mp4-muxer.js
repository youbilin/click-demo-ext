/**
 * Minimal ISO-BMFF (MP4) muxer for WebCodecs H.264 output.
 *
 * Scope: exactly what ClickDemo needs — a single video track, non-fragmented,
 * `ftyp` + `mdat` + `moov` in that order so no size prediction is required.
 * The `avcC` box is taken verbatim from WebCodecs' decoder configuration
 * description, which is already an AVCDecoderConfigurationRecord.
 *
 * Everything here is pure array manipulation: it runs in the page, in a worker,
 * and in Node.js (which is how the test-suite verifies the box layout).
 */

const TIMESCALE = 1_000_000; // microseconds, matches WebCodecs timestamps

function box(type, payload) {
  const size = 8 + payload.length;
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  view.setUint32(0, size);
  for (let i = 0; i < 4; i += 1) out[4 + i] = type.charCodeAt(i);
  out.set(payload, 8);
  return out;
}

function fullBox(type, version, flags, payload) {
  const head = new Uint8Array(4);
  head[0] = version;
  head[1] = (flags >> 16) & 0xff;
  head[2] = (flags >> 8) & 0xff;
  head[3] = flags & 0xff;
  return box(type, concat([head, payload]));
}

function concat(chunks) {
  const total = chunks.reduce((sum, c) => sum + c.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

function u8(...values) {
  return Uint8Array.from(values);
}

function u16(...values) {
  const out = new Uint8Array(values.length * 2);
  const view = new DataView(out.buffer);
  values.forEach((v, i) => view.setUint16(i * 2, v));
  return out;
}

function u32(...values) {
  const out = new Uint8Array(values.length * 4);
  const view = new DataView(out.buffer);
  values.forEach((v, i) => view.setUint32(i * 4, v >>> 0));
  return out;
}

function matrix() {
  // Unity transformation matrix, 9.16 fixed-point for 1.0 / 0.0.
  return u32(0x00010000, 0, 0, 0, 0x00010000, 0, 0, 0, 0x40000000);
}

/**
 * Picks the lowest H.264 profile/level that can actually carry this frame size.
 *
 * WebCodecs rejects a configuration whose coded area exceeds the level's MACROBLOCK
 * budget — AVC level 3.1 caps out at 921,600 pixels (1280x720), which a 1280x800
 * capture already exceeds. Levels are cumulative, so we walk up until the budget
 * and the macroblock-per-frame count both fit.
 *
 * @returns {{ codec: string, maxMacroblocksPerFrame: number, maxCodedArea: number }}
 */
export function chooseAvcLevel(width, height) {
  const MB = 16;
  const mbW = Math.ceil(width / MB);
  const mbH = Math.ceil(height / MB);
  const mbPerFrame = mbW * mbH;
  const codedArea = width * height;

  // [level, maxMacroblocksPerFrame, maxCodedArea] from the H.264 spec (Table A-1).
  const LEVELS = [
    [0x1f, 3600, 921_600], // 3.1
    [0x20, 8192, 2_097_152], // 3.2
    [0x28, 8192, 2_097_152], // 4.0
    [0x2a, 8704, 2_228_224], // 4.1
    [0x32, 22080, 5_652_480], // 4.2
    [0x33, 36864, 9_437_184], // 5.0
    [0x34, 36864, 9_437_184], // 5.1
  ];

  const fit = LEVELS.find(([, maxMb, maxArea]) => mbPerFrame <= maxMb && codedArea <= maxArea);
  const level = fit ? fit[0] : 0x1f;
  // Codec strings are `avc1.PPCCLL`: profile idc, constraint flags, level idc, each
  // as two hex digits. Baseline profile (0x42) with no constraint flags, so the
  // sequence is always `avc1.4200` + the level byte.
  return {
    codec: `avc1.4200${level.toString(16).padStart(2, '0')}`,
    maxMacroblocksPerFrame: fit ? fit[1] : 3600,
    maxCodedArea: fit ? fit[2] : 921_600,
  };
}

/**
 * Shrinks a requested size until it fits the encoder's hard limits and is even in
 * both dimensions (4:2:0 chroma requires it).
 */
export function fitFrameSize(width, height, limit = 1920) {
  let w = Math.max(2, Math.round(width));
  let h = Math.max(2, Math.round(height));
  const scale = Math.min(1, limit / Math.max(w, h));
  w = Math.max(2, Math.round(w * scale));
  h = Math.max(2, Math.round(h * scale));

  // Stay under 1920x1080-equivalent coded area even after rounding.
  const AREA_CAP = 1920 * 1080;
  if (w * h > AREA_CAP) {
    const shrink = Math.sqrt(AREA_CAP / (w * h));
    w = Math.round(w * shrink);
    h = Math.round(h * shrink);
  }
  return { width: w - (w % 2), height: h - (h % 2) };
}

/**
 * @param {object} options
 * @param {number} options.width
 * @param {number} options.height
 * @param {number} options.fps
 * @param {Uint8Array} options.avcC           AVCDecoderConfigurationRecord
 * @param {Array<{data: Uint8Array, durationUs: number, isKey: boolean}>} options.samples
 * @returns {Uint8Array}
 */
export function muxMp4({ width, height, fps = 30, avcC, samples, timescale = TIMESCALE }) {
  if (!samples?.length) throw new Error('muxMp4: no samples');

  const ftyp = box('ftyp', concat([ascii('isom'), u32(0x200), ascii('isomiso2avc1mp41')]));

  // --- mdat: 8-byte header + concatenated sample payloads -------------------
  const dataLength = samples.reduce((sum, s) => sum + s.data.length, 0);
  const mdatHeader = new Uint8Array(8);
  new DataView(mdatHeader.buffer).setUint32(0, dataLength + 8);
  mdatHeader.set(ascii('mdat'), 4);

  const mdatStart = ftyp.length;
  const firstSampleOffset = mdatStart + 8;

  let running = firstSampleOffset;
  const offsets = samples.map((sample) => {
    const offset = running;
    running += sample.data.length;
    return offset;
  });

  // --- stbl -----------------------------------------------------------------
  const sampleDurations = samples.map((s) => Math.max(1, Math.round(s.durationUs || Math.round(timescale / fps))));
  const sttsEntries = [];
  for (const duration of sampleDurations) {
    const last = sttsEntries[sttsEntries.length - 1];
    if (last && last.delta === duration) last.count += 1;
    else sttsEntries.push({ count: 1, delta: duration });
  }

  const stts = fullBox('stts', 0, 0, concat([
    u32(sttsEntries.length),
    ...sttsEntries.map((e) => concat([u32(e.count), u32(e.delta)])),
  ]));

  const keyframes = samples.map((s, i) => ({ i, key: s.isKey })).filter((s) => s.key);
  const stss = keyframes.length === samples.length
    ? new Uint8Array(0)
    : fullBox('stss', 0, 0, concat([u32(keyframes.length), ...keyframes.map((k) => u32(k.i + 1))]));

  // One sample per chunk keeps stsc trivial and stco exact.
  const stsc = fullBox('stsc', 0, 0, concat([u32(1), u32(1), u32(1), u32(1)]));
  const stsz = fullBox('stsz', 0, 0, concat([u32(0), u32(samples.length), ...samples.map((s) => u32(s.data.length))]));
  const stco = fullBox('stco', 0, 0, concat([u32(offsets.length), ...offsets.map((o) => u32(o))]));

  const avc1Header = concat([
    new Uint8Array(6), // reserved
    u16(1), // data_reference_index
    new Uint8Array(16), // pre_defined + reserved
    u16(width, height),
    u32(0x00480000, 0x00480000), // 72 dpi
    u32(0),
    u16(1), // frame_count
    new Uint8Array(32), // compressorname
    u16(0x0018), // depth
    u16(0xffff), // pre_defined = -1
  ]);

  // avc1 is a plain (non-full) box: fixed 78-byte header followed by avcC.
  const avc1Box = box('avc1', concat([avc1Header, box('avcC', avcC)]));

  const stsd = fullBox('stsd', 0, 0, concat([u32(1), avc1Box]));

  const stbl = box('stbl', concat([stsd, stts, ...(stss.length ? [stss] : []), stsc, stsz, stco]));

  const vmhd = fullBox('vmhd', 0, 1, concat([u16(0), u16(0, 0, 0)]));
  const dref = fullBox('dref', 0, 0, concat([u32(1), fullBox('url ', 0, 1, new Uint8Array(0))]));
  const dinf = box('dinf', dref);
  const minf = box('minf', concat([vmhd, dinf, stbl]));

  const duration = sampleDurations.reduce((sum, d) => sum + d, 0);
  const mdhd = fullBox('mdhd', 0, 0, concat([u32(0, 0, timescale, duration), u16(0x55c4, 0)]));
  const hdlr = fullBox('hdlr', 0, 0, concat([
    u32(0),
    ascii('vide'),
    new Uint8Array(12),
    ascii('ClickDemo Video'),
    u8(0),
  ]));
  const mdia = box('mdia', concat([mdhd, hdlr, minf]));

  const tkhd = fullBox('tkhd', 0, 3, concat([
    u32(0, 0, 1, 0, duration),
    new Uint8Array(8),
    u16(0, 0, 0, 0), // layer, alternate_group, volume, reserved
    matrix(),
    u32(width * 65536, height * 65536),
  ]));
  const trak = box('trak', concat([tkhd, mdia]));

  const mvhd = fullBox('mvhd', 0, 0, concat([
    u32(0, 0, 1000, Math.round(duration / 1000)),
    u32(0x00010000),
    u16(0x0100, 0),
    new Uint8Array(8),
    matrix(),
    new Uint8Array(24),
    u32(2), // next_track_ID
  ]));

  const moov = box('moov', concat([mvhd, trak]));

  return concat([ftyp, mdatHeader, ...samples.map((s) => s.data), moov]);
}

function ascii(text) {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i += 1) out[i] = text.charCodeAt(i) & 0xff;
  return out;
}

/**
 * Renders the timeline in a page context and encodes it with WebCodecs into an
 * MP4. Requires `VideoEncoder` + a canvas; both exist in Chrome 94+.
 *
 * @param {object} timeline   output of buildTimeline()
 * @param {object} options
 * @param {Record<string, HTMLImageElement>} options.frames  scene index -> image
 * @param {number} options.width
 * @param {number} options.height
 * @param {number} options.fps
 * @param {(progress: number) => void} [options.onProgress]
 * @returns {Promise<Uint8Array>} MP4 bytes
 */
export async function renderMp4(timeline, options = {}) {
  if (typeof VideoEncoder === 'undefined') throw new Error('WebCodecs VideoEncoder is unavailable');

  const requested = fitFrameSize(options.width || 1280, options.height || 800);
  const { codec } = chooseAvcLevel(requested.width, requested.height);
  const width = requested.width;
  const height = requested.height;
  const fps = options.fps || 30;
  const frames = options.frames || {};
  const canvas = options.canvas || (typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(width, height) : document.createElement('canvas'));
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');

  const samples = [];
  let avcC = null;
  let encoderError = null;

  const encoder = new VideoEncoder({
    output(chunk, meta) {
      if (meta?.decoderConfig?.description && !avcC) {
        avcC = new Uint8Array(meta.decoderConfig.description);
      }
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      samples.push({
        data,
        durationUs: chunk.duration || Math.round(1_000_000 / fps),
        isKey: chunk.type === 'key',
      });
    },
    error(error) {
      encoderError = error;
    },
  });

  // Ask the platform what it actually supports before committing to a config.
  const config = {
    codec,
    width,
    height,
    bitrate: options.bitrate || Math.min(12_000_000, Math.round(width * height * fps * 0.12)),
    framerate: fps,
    latencyMode: 'quality',
    avc: { format: 'avc' },
  };

  if (typeof VideoEncoder.isConfigSupported === 'function') {
    const support = await VideoEncoder.isConfigSupported(config);
    if (!support.supported) {
      // Fall back to a smaller, universally supported canvas rather than failing.
      const smaller = fitFrameSize(width, Math.round((height * 960) / width));
      config.width = smaller.width;
      config.height = smaller.height;
      canvas.width = smaller.width;
      canvas.height = smaller.height;
    }
  }

  encoder.configure(config);
  const outW = config.width;
  const outH = config.height;

  const totalFrames = Math.max(1, Math.round((timeline.totalMs / 1000) * fps));
  const frameMicros = Math.round(1_000_000 / fps);

  for (let f = 0; f < totalFrames; f += 1) {
    if (encoderError) throw encoderError;
    if (options.shouldCancel?.()) throw new Error('cancelled');
    const tMs = (f * 1000) / fps;
    drawTimelineFrame(ctx, timeline, frames, tMs, outW, outH);

    const frame = new VideoFrame(canvas, { timestamp: f * frameMicros, duration: frameMicros });
    encoder.encode(frame, { keyFrame: f % (fps * 2) === 0 });
    frame.close();

    if (encoder.encodeQueueSize > 6) await new Promise((resolve) => setTimeout(resolve, 0));
    if (options.onProgress) options.onProgress((f + 1) / totalFrames * 0.9);

    // Yield so the UI stays responsive during long renders.
    if (f % 8 === 0) await new Promise((resolve) => setTimeout(resolve, 0));
  }

  await encoder.flush();
  encoder.close();
  if (encoderError) throw encoderError;
  if (!samples.length) throw new Error('No encoded samples');

  if (options.onProgress) options.onProgress(0.96);
  const mp4 = muxMp4({ width: outW, height: outH, fps, avcC: avcC || defaultAvcC(), samples });
  if (options.onProgress) options.onProgress(1);
  return mp4;
}

/**
 * AVC configuration record from the encoder. The hard-coded fallback below is only
 * used by Node-side tests where no encoder exists; a real export always supplies
 * the `avcC` that WebCodecs reported.
 */
function defaultAvcC() {
  return Uint8Array.from([
    0x01, 0x42, 0x00, 0x28, 0xff, 0xe1, 0x00, 0x0c, 0x67, 0x42, 0x00, 0x28, 0xd9, 0x00, 0x50, 0x1e,
    0xd0, 0x40, 0x01, 0x00, 0x04, 0x68, 0xce, 0x3c, 0x80,
  ]);
}

/**
 * Draws one playback frame (camera transform + cursor + ripple) onto a 2D
 * context. Shared by the MP4 renderer and the GIF renderer so both look the same.
 */
export function drawTimelineFrame(ctx, timeline, frames, timeMs, width, height) {
  const scenes = timeline.scenes;
  if (!scenes.length) return;

  let index = 0;
  for (let i = 0; i < scenes.length; i += 1) {
    if (timeMs < scenes[i].endMs) { index = i; break; }
    index = i;
  }
  const scene = scenes[index];
  const local = Math.max(0, Math.min(scene.durationMs, timeMs - scene.startMs));
  const progress = scene.durationMs > 0 ? Math.min(1, local / scene.durationMs) : 1;
  const eased = easeOutCubic(progress);

  const prev = index > 0 ? scenes[index - 1].camera : scene.camera;
  const cam = {
    scale: prev.scale + (scene.camera.scale - prev.scale) * eased,
    tx: prev.tx + (scene.camera.tx - prev.tx) * eased,
    ty: prev.ty + (scene.camera.ty - prev.ty) * eased,
  };

  ctx.save();
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, 0, width, height);

  const image = frames[index] || frames[String(index)];
  if (image) {
    ctx.translate(cam.tx * width, cam.ty * height);
    ctx.scale(cam.scale, cam.scale);
    ctx.drawImage(image, 0, 0, width, height);
    ctx.restore();
  } else {
    ctx.fillStyle = 'rgba(148,163,184,0.28)';
    ctx.font = `600 ${Math.round(width / 42)}px ui-sans-serif, system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillText(`Step ${index + 1}`, width / 2, height / 2);
    ctx.restore();
  }

  // Cursor glides in during the transition, then sits on the hotspot.
  const trail = scene.trail;
  let cx = scene.point.x;
  let cy = scene.point.y;
  if (trail.length > 1 && progress < 1) {
    const pos = trail[Math.min(trail.length - 1, Math.floor(eased * (trail.length - 1)))];
    cx = pos.x;
    cy = pos.y;
  }

  ctx.save();
  if (progress >= 1) {
    const pulse = (timeMs - (scene.startMs + scene.durationMs)) % 1400;
    if (pulse < 700) {
      const p = pulse / 700;
      ctx.beginPath();
      ctx.arc(scene.point.x * width, scene.point.y * height, 12 + p * 40, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(56,189,248,${(1 - p) * 0.9})`;
      ctx.lineWidth = 3;
      ctx.stroke();
    }
  }

  const px = cx * width;
  const py = cy * height;
  // Cursor size is a fraction of the frame, not a fixed pixel count, so the arrow
  // looks identical in a 640 px GIF and a 1600 px MP4.
  const s = Math.max(14, Math.round(width * 0.018));
  ctx.translate(px, py);
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(s * 0.72, s * 0.52);
  ctx.lineTo(s * 0.4, s * 0.55);
  ctx.lineTo(s * 0.56, s * 0.9);
  ctx.lineTo(s * 0.4, s * 0.95);
  ctx.lineTo(s * 0.26, s * 0.62);
  ctx.lineTo(0, s * 0.78);
  ctx.closePath();
  ctx.fillStyle = '#ffffff';
  ctx.strokeStyle = 'rgba(15,23,42,0.85)';
  ctx.lineWidth = Math.max(1.5, s / 10);
  ctx.stroke();
  ctx.fill();
  ctx.restore();
}

function easeOutCubic(t) {
  return 1 - (1 - t) ** 3;
}

/** Convenience: MP4 bytes -> Blob for download. */
export function mp4Blob(bytes) {
  return new Blob([bytes], { type: 'video/mp4' });
}
