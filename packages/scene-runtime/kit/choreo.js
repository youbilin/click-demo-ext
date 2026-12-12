/**
 * ClickVideo Motion Kit — Deterministic Choreography, Springs, Easings & Cue Windows.
 * 100% pure functions: identical (timeMs, seed, context) always produces identical output.
 */

export const clamp01 = (value) => {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.min(1, Math.max(0, num));
};

export const clamp = (value, min, max) => {
  const num = Number(value);
  if (!Number.isFinite(num)) return min;
  return Math.min(max, Math.max(min, num));
};

export const lerp = (from, to, progress) => from + (to - from) * progress;

export const safeRadius = (value) => {
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? num : 0;
};

/* ------------------------- Deterministic PRNG ------------------------- */

export function hash(seed) {
  let h = 2166136261 >>> 0;
  const str = String(seed ?? 'cv');
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  h ^= h >>> 13;
  h = Math.imul(h, 0x5bd1e995) >>> 0;
  h ^= h >>> 15;
  return h >>> 0;
}

export function seededRandom(seed, index = 0) {
  let x = (typeof seed === 'number' ? (seed >>> 0) : hash(seed)) ^ Math.imul((index | 0) + 1, 0x9e3779b1);
  x = (x ^ (x >>> 16)) >>> 0;
  x = Math.imul(x, 0x85ebca6b) >>> 0;
  x = (x ^ (x >>> 13)) >>> 0;
  x = Math.imul(x, 0xc2b2ae35) >>> 0;
  x = (x ^ (x >>> 16)) >>> 0;
  return (x >>> 0) / 4294967296;
}

/* ----------------------------- Easings -------------------------------- */

export const easeOutExpo = (progress) => {
  const p = clamp01(progress);
  return p >= 1 ? 1 : 1 - 2 ** (-10 * p);
};

export const smoothstep = (progress) => {
  const p = clamp01(progress);
  return p * p * (3 - 2 * p);
};

export const easeOutCubic = (progress) => {
  const p = clamp01(progress);
  return 1 - (1 - p) ** 3;
};

export const easeInOutCubic = (progress) => {
  const p = clamp01(progress);
  return p < 0.5 ? 4 * p * p * p : 1 - ((-2 * p + 2) ** 3) / 2;
};

export const easeInOutQuart = (progress) => {
  const p = clamp01(progress);
  return p < 0.5 ? 8 * p * p * p * p : 1 - ((-2 * p + 2) ** 4) / 2;
};

export const easeOutQuint = (progress) => {
  const p = clamp01(progress);
  return 1 - (1 - p) ** 5;
};

export const easeOutBack = (progress, overshoot = 1.4) => {
  const p = clamp01(progress);
  const c1 = Number.isFinite(Number(overshoot)) ? Number(overshoot) : 1.4;
  const c3 = c1 + 1;
  return 1 + c3 * ((p - 1) ** 3) + c1 * ((p - 1) ** 2);
};

export const easeInOutCirc = (progress) => {
  const p = clamp01(progress);
  return p < 0.5
    ? (1 - Math.sqrt(Math.max(0, 1 - (2 * p) ** 2))) / 2
    : (Math.sqrt(Math.max(0, 1 - (-2 * p + 2) ** 2)) + 1) / 2;
};

/* ----------------------------- Springs -------------------------------- */

export const SPRING_PRESETS = Object.freeze({
  'apple-smooth': Object.freeze({ frequency: 10.5, damping: 0.90 }),
  'snappy-pop': Object.freeze({ frequency: 16.0, damping: 0.72 }),
  'editorial-calm': Object.freeze({ frequency: 8.2, damping: 0.94 }),
  'punch-slam': Object.freeze({ frequency: 21.0, damping: 0.66 }),
  'hand-bounce': Object.freeze({ frequency: 13.5, damping: 0.62 }),
});

export function spring(timeMs, { delayMs = 0, frequency = 11, damping = 0.85 } = {}) {
  const t = Math.max(0, (Number(timeMs) - Number(delayMs || 0)) / 1000);
  if (!t) return 0;
  const w = Math.max(0.5, Number(frequency) || 11);
  const z = Math.min(0.999, Math.max(0.05, Number(damping) || 0.85));
  const wd = w * Math.sqrt(1 - z * z);
  const val = 1 - Math.exp(-z * w * t) * (Math.cos(wd * t) + (z * w / wd) * Math.sin(wd * t));
  return Number.isFinite(val) ? val : 1;
}

export function springPreset(timeMs, presetName = 'apple-smooth', delayMs = 0) {
  const cfg = SPRING_PRESETS[presetName] || SPRING_PRESETS['apple-smooth'];
  return spring(timeMs, { delayMs, ...cfg });
}

export const stagger = (timeMs, index, gapMs = 90, opts = {}) =>
  spring(timeMs, { ...opts, delayMs: (Number(index) || 0) * gapMs + (Number(opts.delayMs) || 0) });

/* ---------------------- Breathing & Beat Motion ----------------------- */

export function microFloat(timeMs, { ampPx = 4, periodMs = 3600, phase = 0 } = {}) {
  const t = Number(timeMs) || 0;
  const period = Math.max(100, Number(periodMs) || 3600);
  return Math.sin((t / period) * Math.PI * 2 + (Number(phase) || 0)) * (Number(ampPx) || 0);
}

export function beatPulse(frameState, { decay = 5, energyWeight = 0.25 } = {}) {
  const phase = clamp01(frameState?.beatPhase ?? 0);
  const energy = clamp01(frameState?.audioEnergy ?? 0);
  const peak = clamp01(frameState?.audioPeak ?? energy);
  // C1-continuous smooth attack-decay envelope: 0 at phase=0 AND 0 at phase=1 (never discontinuous sawtooth!)
  const attackEnd = 0.14;
  let beatCurve = 0;
  if (phase <= attackEnd) {
    const a = phase / attackEnd;
    beatCurve = 0.5 - 0.5 * Math.cos(Math.PI * a);
  } else {
    const d = (phase - attackEnd) / (1 - attackEnd);
    beatCurve = ((1 - d) ** 2) * Math.exp(-d * Math.max(0.5, (Number(decay) || 5) * 0.45));
  }
  return clamp01(beatCurve * (1 - energyWeight) + peak * energyWeight);
}

/* --------------------- Semantic Choreographer ------------------------- */

function evalEasingOrSpring(localMs, durationMs, preset) {
  if (SPRING_PRESETS[preset]) {
    const val = springPreset(localMs, preset, 0);
    // Keep smoothly bounded near endpoints while preserving subtle overshoot
    return localMs <= 0 ? 0 : val;
  }
  const raw = clamp01(localMs / Math.max(1, durationMs));
  if (preset === 'expo') return easeOutExpo(raw);
  if (preset === 'quint') return easeOutQuint(raw);
  if (preset === 'quart') return easeInOutQuart(raw);
  if (preset === 'back') return easeOutBack(raw);
  if (preset === 'circ') return easeInOutCirc(raw);
  if (preset === 'linear') return raw;
  return smoothstep(raw);
}

/**
 * Semantic scene choreographer bound to SceneContextV2 (gracefully degrades on v1).
 */
export function createChoreographer(context = {}) {
  const durationMs = Math.max(1, Number(context?.durationMs) || 4000);
  const narration = context?.narration || {};
  const cues = Array.isArray(narration.cues) ? narration.cues : [];
  const cuesById = { ...(narration.cuesById || {}) };
  for (const cue of cues) {
    if (cue?.id && Number.isFinite(Number(cue.atMs)) && cuesById[cue.id] === undefined) {
      cuesById[cue.id] = Number(cue.atMs);
    }
  }
  const defaultPreset = context?.style?.motionPersonality?.springPreset || 'apple-smooth';

  function cueTime(id, fallbackRatio = 0.25) {
    if (id && Number.isFinite(cuesById[id])) return clamp(cuesById[id], 0, durationMs);
    return clamp(fallbackRatio, 0, 1) * durationMs;
  }

  /**
   * Returns a resolver function `(timeMs) => progress` (or immediate number if `timeMs` is passed in opts).
   */
  function atCue(id, { fallbackRatio = 0.25, durationMs: dur = 520, preset = defaultPreset, leadMs = 0, timeMs } = {}) {
    const startMs = Math.max(0, cueTime(id, fallbackRatio) - (Number(leadMs) || 0));
    const evaluate = (t) => {
      const localMs = Number(t) - startMs;
      if (localMs <= 0) return 0;
      return evalEasingOrSpring(localMs, dur, preset);
    };
    if (Number.isFinite(timeMs)) return evaluate(timeMs);
    return evaluate;
  }

  function window(startMs, endMs, timeMs, { preset = 'smooth' } = {}) {
    const s = Number(startMs) || 0;
    const e = Math.max(s + 1, Number(endMs) || s + 1);
    const t = Number(timeMs) || 0;
    const localMs = Math.max(0, t - s);
    const raw = clamp01((t - s) / (e - s));
    const progress = evalEasingOrSpring(localMs, e - s, preset);
    return {
      startMs: s,
      endMs: e,
      localMs,
      raw,
      progress,
      active: t >= s && t < e,
      done: t >= e,
    };
  }

  /**
   * Automatically resolves which item in a list [0..count-1] is currently focused:
   * 1. Explicit cues matching `${cuePrefix}${i}` (e.g. item-0, item-1...)
   * 2. Sentence/clause pauses from narration.words
   * 3. Even golden-ratio split across [enterRatio, exitRatio]
   */
  function activeIndex({ count = 1, cuePrefix = 'item-', enterRatio = 0.10, exitRatio = 0.94 } = {}, timeMs = 0) {
    const n = Math.max(1, Math.trunc(Number(count) || 1));
    const t = Math.max(0, Number(timeMs) || 0);
    const startBoundary = clamp01(enterRatio) * durationMs;
    const endBoundary = Math.max(startBoundary + 1, clamp01(exitRatio) * durationMs);

    // 1. Check explicit cues
    const cueStarts = [];
    let foundCue = 0;
    for (let i = 0; i < n; i += 1) {
      const cid = `${cuePrefix}${i}`;
      if (Number.isFinite(cuesById[cid])) {
        cueStarts.push(cuesById[cid]);
        foundCue += 1;
      } else {
        cueStarts.push(null);
      }
    }

    let starts;
    if (foundCue >= 1) {
      starts = cueStarts.map((val, idx) => {
        if (val !== null) return val;
        return lerp(startBoundary, endBoundary, idx / n);
      });
      // Enforce non-decreasing order
      for (let i = 1; i < starts.length; i += 1) {
        if (starts[i] < starts[i - 1]) starts[i] = starts[i - 1];
      }
    } else {
      // 2. Try clause boundaries in narration.words if available
      const words = Array.isArray(narration.words) ? narration.words : [];
      const clauseStarts = [startBoundary];
      for (let i = 0; i < words.length - 1; i += 1) {
        const w = String(words[i]?.word || '');
        const gap = (words[i + 1]?.startMs ?? 0) - (words[i]?.endMs ?? 0);
        if (/[.!?。！？;；,，]$/.test(w) || gap >= 220) {
          const nextStart = Number(words[i + 1]?.startMs);
          if (Number.isFinite(nextStart) && nextStart > clauseStarts.at(-1) + 250 && nextStart < endBoundary - 150) {
            clauseStarts.push(nextStart);
          }
        }
      }
      if (clauseStarts.length >= n) {
        starts = Array.from({ length: n }, (_, idx) => {
          const pick = Math.round((idx / n) * clauseStarts.length);
          return clauseStarts[Math.min(clauseStarts.length - 1, pick)];
        });
      } else {
        // 3. Even split across [startBoundary, endBoundary]
        starts = Array.from({ length: n }, (_, idx) => lerp(startBoundary, endBoundary, idx / n));
      }
    }

    let active = 0;
    for (let i = 0; i < n; i += 1) {
      if (t >= starts[i]) active = i;
    }
    const segStart = starts[active];
    const segEnd = active + 1 < n ? starts[active + 1] : endBoundary;
    const localProgress = clamp01((t - segStart) / Math.max(1, segEnd - segStart));
    return {
      index: active,
      localProgress,
      starts,
      started: t >= starts[0],
    };
  }

  function exitFactor(timeMs, { leadMs = 360 } = {}) {
    const lead = Math.max(1, Number(leadMs) || 360);
    const remain = durationMs - (Number(timeMs) || 0);
    if (remain >= lead) return 0;
    return smoothstep(clamp01(1 - remain / lead));
  }

  return {
    durationMs,
    defaultPreset,
    cues,
    cuesById,
    cueTime,
    atCue,
    window,
    activeIndex,
    exitFactor,
  };
}
