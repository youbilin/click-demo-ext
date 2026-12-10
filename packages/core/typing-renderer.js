/** Deterministic typing choreography. All functions also work inside a single-file player. */
export function buildTypingSchedule(step, moveEndMs = step.durationMs || 900) {
  const input = step.input;
  if (!input) return null;
  const segmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
  const chars = segmenter ? [...segmenter.segment(input.typedText || '')].map((part) => part.segment) : Array.from(input.typedText || '');
  let seed = 2166136261;
  for (const char of String(step.id)) seed = Math.imul(seed ^ char.charCodeAt(0), 16777619) >>> 0;
  const times = [];
  let clock = moveEndMs + 100;
  for (const char of chars) {
    seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
    const jitter = ((seed >>> 0) / 4294967296 * 2 - 1) * (input.jitterRatio ?? 0.25);
    clock += (input.charDelayMs || 62) * (1 + jitter);
    times.push(Math.round(clock));
    if (/[.,!?;:，。！？；：\n]/u.test(char)) clock += (input.charDelayMs || 62) * 2.4;
  }
  if (input.renderMode === 'micro-clip') clock = Math.max(clock, moveEndMs + (input.capturedDurationMs || input.microClip?.durationMs || 0));
  return { chars, times, startMs: moveEndMs + 100, endMs: Math.round(clock), settleMs: 160, sfxTimes: times };
}

export function sampleTypingState(step, localMs, schedule = buildTypingSchedule(step)) {
  if (!schedule) return null;
  let lo = 0, hi = schedule.times.length;
  while (lo < hi) { const mid = (lo + hi) >>> 1; if (schedule.times[mid] <= localMs) lo = mid + 1; else hi = mid; }
  return {
    active: localMs >= schedule.startMs,
    text: localMs < schedule.startMs ? (step.input.initialText || '') : schedule.chars.slice(0, lo).join(''),
    count: lo,
    caretAlpha: 0.35 + 0.65 * (0.5 + 0.5 * Math.cos(2 * Math.PI * Math.max(0, localMs - schedule.startMs) / 530)),
    afterAlpha: Math.min(1, Math.max(0, (localMs - schedule.endMs) / schedule.settleMs)),
    done: localMs >= schedule.endMs + schedule.settleMs,
  };
}

/** Draw in source-frame coordinates inside the caller's camera transform. */
export function renderTypingStep(ctx, step, localMs, options = {}) {
  const input = step.input;
  const rect = step.nRect || step.target?.nRect;
  if (!input || !rect) return null;
  const schedule = options.schedule || step.typingSchedule || buildTypingSchedule(step);
  const state = sampleTypingState(step, localMs, schedule);
  const width = options.width || step.viewport?.width || 1280;
  const height = options.height || step.viewport?.height || 800;
  const fit = options.frameFit || step.frameFit || { x: 0, y: 0, w: 1, h: 1 };
  const drawFrame = (image) => ctx.drawImage(image, fit.x * width, fit.y * height, fit.w * width, fit.h * height);
  if (state.afterAlpha > 0 && options.afterImage) {
    ctx.save(); ctx.globalAlpha *= state.afterAlpha; drawFrame(options.afterImage); ctx.restore();
  }
  if (input.renderMode === 'micro-clip' && !input.edited && !input.masked && options.microImages?.length) {
    const captureMs = Math.max(0, localMs - schedule.startMs);
    let selected = null;
    for (const frame of options.microImages) { if (frame.timeMs > captureMs) break; selected = frame.image; }
    if (selected) {
      const area = input.microRect || rect;
      ctx.save(); ctx.beginPath(); ctx.rect(area.x * width, area.y * height, area.w * width, area.h * height); ctx.clip(); drawFrame(selected); ctx.restore();
      return state;
    }
  }
  if ((!state.active && !options.drawInitial) || (state.done && options.afterImage && !input.edited)) return state;
  const style = input.computedStyle || {};
  const scale = width * fit.w / (step.viewport?.width || 1280);
  const x = rect.x * width, y = rect.y * height, w = rect.w * width, h = rect.h * height;
  const pad = (style.paddingPx || [8, 8, 8, 8]).map((value) => value * scale);
  const fontSize = (style.fontSizePx || 15) * scale;
  const lineHeight = (style.lineHeightPx || 22) * scale;
  ctx.save();
  ctx.beginPath(); ctx.rect(x + scale, y + scale, Math.max(0, w - scale * 2), Math.max(0, h - scale * 2)); ctx.clip();
  ctx.fillStyle = style.backgroundColor && style.backgroundColor !== 'transparent' ? style.backgroundColor : '#ffffff';
  ctx.fillRect(x + scale, y + scale, w - scale * 2, h - scale * 2);
  ctx.fillStyle = style.color || '#0f172a';
  ctx.font = `${style.fontWeight || 400} ${fontSize}px ${style.fontFamily || 'system-ui, sans-serif'}`;
  ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
  const usable = Math.max(1, w - pad[1] - pad[3]);
  const lines = [''];
  for (const char of Array.from(state.text)) {
    const last = lines.length - 1;
    if (input.multiline && (char === '\n' || ctx.measureText(lines[last] + char).width > usable)) lines.push(char === '\n' ? '' : char);
    else lines[last] += char;
  }
  let caretX = x + pad[3], caretY = y + h / 2;
  const maxLines = Math.max(1, Math.floor((h - pad[0] - pad[2]) / lineHeight));
  const visible = input.multiline ? lines.slice(-maxLines) : lines;
  visible.forEach((line, index) => {
    const textW = ctx.measureText(line).width;
    const offset = style.textAlign === 'right' ? usable - textW : style.textAlign === 'center' ? (usable - textW) / 2 : 0;
    const tx = x + pad[3] + (input.multiline ? offset : Math.min(offset, usable - textW));
    const ty = input.multiline ? y + pad[0] + lineHeight * (index + 0.5) : y + h / 2;
    ctx.fillText(line, tx, ty);
    caretX = tx + textW; caretY = ty;
  });
  if (!state.done && state.active) {
    ctx.globalAlpha *= state.caretAlpha;
    ctx.fillStyle = input.caretColor || style.color || '#0f172a';
    ctx.fillRect(caretX + scale, caretY - fontSize * 0.55, Math.max(1, scale), fontSize * 1.1);
  }
  ctx.restore();
  return state;
}
