/**
 * ClickVideo v4 Score Engine — Pure Node, Zero-Dependency Deterministic Timeline Composer.
 *
 * Synthesizes multi-track stereo 48kHz music synced to the video's chapters, energy arcs
 * (intro / lead / deep-dive / climax / outro), [cue:id] hits, and musical in-key transition SFX.
 *
 * DSP Safety Guarantees:
 * - Every put() clamps local time tt = Math.max(0, t) and guards Number.isFinite() -> 0 NaN.
 * - State-Variable Filter clamps f in [0.001, 0.85] and q >= 0.45 -> 0 blowup.
 * - All note edges apply >= 3ms smooth ramps -> 0 DC click.
 * - Dual-bus (dry drum bus + sidechained musical bus with Freeverb stereo reverb) + tanh glue.
 */

import { buildTimeline } from '../../core/motion-engine.js';
import { pcmToWav } from './media.mjs';

const SR = 48000;
const TWO_PI = Math.PI * 2;

const NOTE_SEMITONES = {
  C: 0, 'C#': 1, Db: 1, D: 2, 'D#': 3, Eb: 3, E: 4, F: 5,
  'F#': 6, Gb: 6, G: 7, 'G#': 8, Ab: 8, A: 9, 'A#': 10, Bb: 10, B: 11,
};

function midiToHz(midi) {
  return 440 * (2 ** ((midi - 69) / 12));
}

function keyRootMidi(keyStr = 'Dm', octave = 3) {
  const m = /^([A-G][#b]?)(m?)$/i.exec(String(keyStr || 'Dm').trim());
  const root = m ? m[1][0].toUpperCase() + (m[1][1] || '') : 'D';
  const minor = m ? m[2].toLowerCase() === 'm' : true;
  const semi = NOTE_SEMITONES[root] ?? 2;
  return { rootMidi: 12 * (octave + 1) + semi, minor, key: `${root}${minor ? 'm' : ''}` };
}

/** 9 Style-matched musical presets matching STYLE_SKILLS_SYSTEM & SCORE_ENGINE_AND_SOUND. */
export const SCORE_PRESETS = Object.freeze({
  'obsidian-glass': {
    id: 'obsidian-glass',
    key: 'Dm',
    bpm: 104,
    mood: 'cinematic',
    swing: 0.0,
    chords: [
      [50, 53, 57, 60, 64], // Dm9
      [46, 50, 53, 57, 62], // Bbmaj7
      [41, 45, 48, 52, 57], // Fmaj7
      [48, 53, 55, 60, 62], // Csus4
    ],
    kit: { kickGain: 0.52, clapGain: 0.24, hatGain: 0.14, rimGain: 0.18, pluckBright: 0.52, padWarmth: 0.45, bellAmt: 0.26, arpDensity: 2 },
  },
  'apple-ceramic': {
    id: 'apple-ceramic',
    key: 'C',
    bpm: 96,
    mood: 'calm',
    swing: 0.0,
    chords: [
      [48, 52, 55, 59, 62], // Cmaj9
      [45, 48, 52, 55, 60], // Am7
      [41, 45, 48, 52, 57], // Fmaj7
      [43, 47, 50, 52, 59], // G6
    ],
    kit: { kickGain: 0.34, clapGain: 0.14, hatGain: 0.09, rimGain: 0.22, pluckBright: 0.62, padWarmth: 0.56, bellAmt: 0.42, arpDensity: 2 },
  },
  'editorial-paper': {
    id: 'editorial-paper',
    key: 'G',
    bpm: 90,
    mood: 'editorial',
    swing: 0.04,
    chords: [
      [43, 47, 50, 54, 59], // Gmaj7
      [40, 43, 47, 50, 55], // Em7
      [48, 52, 55, 59, 64], // Cmaj7
      [50, 54, 57, 59, 62], // D6
    ],
    kit: { kickGain: 0.30, clapGain: 0.12, hatGain: 0.08, rimGain: 0.28, pluckBright: 0.45, padWarmth: 0.52, bellAmt: 0.22, arpDensity: 1 },
  },
  'cyber-terminal': {
    id: 'cyber-terminal',
    key: 'Em',
    bpm: 114,
    mood: 'tech',
    swing: 0.0,
    chords: [
      [40, 43, 47, 52, 55], // Em
      [48, 52, 55, 60, 64], // C
      [50, 54, 57, 62, 66], // D
      [47, 50, 54, 59, 62], // Bm
    ],
    kit: { kickGain: 0.56, clapGain: 0.26, hatGain: 0.18, rimGain: 0.20, pluckBright: 0.72, padWarmth: 0.35, bellAmt: 0.18, arpDensity: 4 },
  },
  'blueprint-chalk': {
    id: 'blueprint-chalk',
    key: 'F#m',
    bpm: 88,
    mood: 'focus',
    swing: 0.0,
    chords: [
      [42, 45, 49, 52, 57], // F#m7
      [50, 54, 57, 61, 66], // Dmaj7
      [45, 49, 52, 57, 61], // A
      [40, 44, 47, 52, 56], // E
    ],
    kit: { kickGain: 0.28, clapGain: 0.14, hatGain: 0.09, rimGain: 0.22, pluckBright: 0.58, padWarmth: 0.48, bellAmt: 0.34, arpDensity: 2 },
  },
  'kinetic-punch': {
    id: 'kinetic-punch',
    key: 'Am',
    bpm: 120,
    mood: 'upbeat',
    swing: 0.0,
    chords: [
      [45, 48, 52, 57, 60], // Am
      [41, 45, 48, 53, 57], // F
      [48, 52, 55, 60, 64], // C
      [43, 47, 50, 55, 59], // G
    ],
    kit: { kickGain: 0.64, clapGain: 0.32, hatGain: 0.22, rimGain: 0.20, pluckBright: 0.68, padWarmth: 0.40, bellAmt: 0.24, arpDensity: 4 },
  },
  'warm-studio': {
    id: 'warm-studio',
    key: 'F',
    bpm: 92,
    mood: 'lofi',
    swing: 0.08,
    chords: [
      [41, 45, 48, 52, 57], // Fmaj7
      [50, 53, 57, 60, 65], // Dm7
      [46, 50, 53, 57, 62], // Bbmaj7
      [48, 52, 55, 58, 62], // C9
    ],
    kit: { kickGain: 0.38, clapGain: 0.18, hatGain: 0.11, rimGain: 0.24, pluckBright: 0.38, padWarmth: 0.64, bellAmt: 0.26, arpDensity: 2 },
  },
  'broadcast-data': {
    id: 'broadcast-data',
    key: 'Cm',
    bpm: 108,
    mood: 'urgent',
    swing: 0.0,
    chords: [
      [48, 51, 55, 58, 63], // Cm7
      [44, 48, 51, 55, 60], // Abmaj7
      [51, 55, 58, 63, 67], // Eb
      [46, 50, 53, 58, 62], // Bb
    ],
    kit: { kickGain: 0.54, clapGain: 0.24, hatGain: 0.18, rimGain: 0.24, pluckBright: 0.64, padWarmth: 0.38, bellAmt: 0.22, arpDensity: 4 },
  },
  'painted-ink': {
    id: 'painted-ink',
    key: 'D',
    bpm: 94,
    mood: 'story',
    swing: 0.05,
    chords: [
      [50, 54, 57, 61, 66], // Dmaj7
      [47, 50, 54, 57, 62], // Bm7
      [43, 47, 50, 54, 59], // Gmaj7
      [45, 50, 52, 55, 61], // A7sus4
    ],
    kit: { kickGain: 0.18, clapGain: 0.08, hatGain: 0.06, rimGain: 0.22, pluckBright: 0.54, padWarmth: 0.56, bellAmt: 0.48, arpDensity: 2 },
  },
});

export function resolveScorePreset(themeOrPreset = 'obsidian-glass', custom = {}) {
  const keyName = custom.preset && custom.preset !== 'auto' ? custom.preset : themeOrPreset;
  const base = SCORE_PRESETS[keyName] || SCORE_PRESETS['obsidian-glass'];
  const baseKey = keyRootMidi(base.key, 3);
  const targetKey = custom.key ? keyRootMidi(custom.key, 3) : baseKey;
  const transpose = targetKey.rootMidi - baseKey.rootMidi;
  const chords = base.chords.map((chord) => chord.map((m) => m + transpose));
  return {
    ...base,
    key: targetKey.key,
    bpm: Math.max(60, Math.min(180, Number(custom.bpm) || base.bpm)),
    chords,
  };
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function makePrng(seed = 2026) {
  let state = (seed | 0) || 1;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return ((state >>> 0) / 2147483648) - 1;
  };
}

/**
 * Stable State-Variable Filter (clamped f in [0.001, 0.85], q >= 0.45).
 */
function createSvf() {
  let low = 0;
  let band = 0;
  return (x, cutoffHz, q = 0.85) => {
    const f = clamp(2 * Math.sin(Math.PI * clamp(cutoffHz, 20, SR * 0.4) / SR), 0.001, 0.85);
    const damp = 1 / Math.max(0.45, q);
    low += f * band;
    const high = x - low - damp * band;
    band += f * high;
    if (!Number.isFinite(low) || !Number.isFinite(band)) {
      low = 0;
      band = 0;
      return 0;
    }
    return { low, band, high };
  };
}

/**
 * Safe additive writer onto stereo bus (left/right Float32Array) with optional reverb send.
 * Enforces tt >= 0, >= 3ms edge ramp, and finite-value guard so NaN can NEVER poison a bus.
 */
function createMixerBus(totalSamples) {
  const drumL = new Float32Array(totalSamples);
  const drumR = new Float32Array(totalSamples);
  const musL = new Float32Array(totalSamples);
  const musR = new Float32Array(totalSamples);
  const revInL = new Float32Array(totalSamples);
  const revInR = new Float32Array(totalSamples);
  const sidechain = new Float32Array(totalSamples); // 0 = no duck, up to 1 = full duck

  function put(bus, t0Sec, durSec, genFn, { gain = 1, pan = 0, rev = 0, attackMs = 3, releaseMs = 4 } = {}) {
    if (!(durSec > 0) || !(gain > 0)) return;
    const startIdx = Math.max(0, Math.round(t0Sec * SR));
    const count = Math.round(durSec * SR);
    const endIdx = Math.min(totalSamples, startIdx + count);
    if (startIdx >= endIdx) return;

    const p = clamp(pan, -1, 1);
    const gL = gain * Math.cos((p + 1) * Math.PI * 0.25);
    const gR = gain * Math.sin((p + 1) * Math.PI * 0.25);
    const outL = bus === 'drum' ? drumL : musL;
    const outR = bus === 'drum' ? drumR : musR;
    const attS = Math.max(1, Math.round((Math.max(3, attackMs) / 1000) * SR));
    const relS = Math.max(1, Math.round((Math.max(3, releaseMs) / 1000) * SR));
    const actualLen = endIdx - startIdx;

    for (let i = 0; i < actualLen; i += 1) {
      const tt = Math.max(0, i / SR);
      const raw = genFn(tt, i, durSec);
      if (!Number.isFinite(raw)) continue;
      let edge = 1;
      if (i < attS) edge *= i / attS;
      const fromEnd = actualLen - 1 - i;
      if (fromEnd < relS) edge *= fromEnd / relS;
      const s = raw * edge;
      const idx = startIdx + i;
      outL[idx] += s * gL;
      outR[idx] += s * gR;
      if (rev > 0.001 && bus !== 'drum') {
        revInL[idx] += s * gL * rev;
        revInR[idx] += s * gR * rev;
      }
    }
  }

  function addSidechain(t0Sec, amount = 0.52, releaseSec = 0.085) {
    const startIdx = Math.max(0, Math.round(t0Sec * SR));
    const len = Math.round(releaseSec * SR);
    const endIdx = Math.min(totalSamples, startIdx + len);
    for (let i = startIdx; i < endIdx; i += 1) {
      const f = (i - startIdx) / Math.max(1, len);
      const env = amount * Math.exp(-f * 3.6);
      if (env > sidechain[i]) sidechain[i] = env;
    }
  }

  return { drumL, drumR, musL, musR, revInL, revInR, sidechain, put, addSidechain };
}

/** Lightweight stereo Schroeder/Freeverb algorithmic reverb (zero allocation in loop). */
function applyStereoReverb(inL, inR, outL, outR, wet = 0.36) {
  const n = inL.length;
  const combDelaysL = [1557, 1617, 1491, 1422];
  const combDelaysR = [1580, 1640, 1514, 1445];
  const feedback = 0.76;
  const damp = 0.32;

  function runChannel(input, output, delays) {
    const bufs = delays.map((d) => new Float32Array(d));
    const pos = new Int32Array(delays.length);
    const lp = new Float32Array(delays.length);
    const apBuf1 = new Float32Array(225);
    const apBuf2 = new Float32Array(556);
    let ap1 = 0;
    let ap2 = 0;

    for (let i = 0; i < n; i += 1) {
      const x = input[i];
      let acc = 0;
      for (let c = 0; c < delays.length; c += 1) {
        const b = bufs[c];
        const idx = pos[c];
        const y = b[idx];
        lp[c] = y * (1 - damp) + lp[c] * damp;
        b[idx] = x + lp[c] * feedback;
        pos[c] = idx + 1 >= b.length ? 0 : idx + 1;
        acc += y;
      }
      acc *= 0.25;
      // 2 allpass diffusers
      const a1 = apBuf1[ap1];
      const o1 = -acc + a1;
      apBuf1[ap1] = acc + a1 * 0.5;
      ap1 = ap1 + 1 >= apBuf1.length ? 0 : ap1 + 1;

      const a2 = apBuf2[ap2];
      const o2 = -o1 + a2;
      apBuf2[ap2] = o1 + a2 * 0.5;
      ap2 = ap2 + 1 >= apBuf2.length ? 0 : ap2 + 1;

      output[i] += o2 * wet;
    }
  }

  runChannel(inL, outL, combDelaysL);
  runChannel(inR, outR, combDelaysR);
}

/* --------------------- 15 Procedural Instrument Primitives --------------------- */

function makeInstruments(bus, rand) {
  return {
    kick(t0, gain = 0.52, sidechainAmt = 0.48) {
      let ph = 0;
      bus.put('drum', t0, 0.26, (tt) => {
        const freq = 46 + 120 * Math.exp(-tt * 32);
        ph += (TWO_PI * freq) / SR;
        const click = Math.exp(-tt * 280) * 0.32 * rand();
        return (Math.sin(ph) * Math.exp(-tt * 10.5) + click);
      }, { gain, attackMs: 3, releaseMs: 12 });
      if (sidechainAmt > 0) bus.addSidechain(t0, sidechainAmt, 0.088);
    },

    clap(t0, gain = 0.22, pan = 0) {
      const svf = createSvf();
      bus.put('drum', t0, 0.16, (tt) => {
        const burst = (tt < 0.012 || (tt > 0.018 && tt < 0.03)) ? 1.15 : 0.75;
        const env = Math.exp(-tt * 26) * burst;
        return svf(rand() * env, 1350, 1.3).band * 1.4;
      }, { gain, pan, attackMs: 3, releaseMs: 10 });
    },

    hat(t0, gain = 0.14, open = false, pan = 0.14) {
      const svf = createSvf();
      const dur = open ? 0.22 : 0.065;
      const decay = open ? 15 : 58;
      bus.put('drum', t0, dur, (tt) => {
        const env = Math.exp(-tt * decay);
        return svf(rand() * env, 7800, 1.1).high * 0.9;
      }, { gain, pan, attackMs: 3, releaseMs: 5 });
    },

    rim(t0, gain = 0.20, pan = -0.15) {
      bus.put('drum', t0, 0.055, (tt) => {
        const env = Math.exp(-tt * 65);
        return (Math.sin(TWO_PI * 760 * tt) * 0.6 + Math.sin(TWO_PI * 1680 * tt) * 0.35 + rand() * 0.2) * env;
      }, { gain, pan, attackMs: 3, releaseMs: 4 });
    },

    tick(t0, gain = 0.14, pan = 0) {
      bus.put('drum', t0, 0.025, (tt) => Math.sin(TWO_PI * 2400 * tt) * Math.exp(-tt * 140), { gain, pan, attackMs: 3, releaseMs: 4 });
    },

    bass(t0, dur, midi, gain = 0.28, bright = 0.45) {
      const freq = midiToHz(midi);
      const svf = createSvf();
      bus.put('mus', t0, dur, (tt) => {
        const saw = 2 * ((tt * freq) % 1) - 1;
        const sq = Math.sin(TWO_PI * freq * tt) >= 0 ? 0.5 : -0.5;
        const cut = 220 + bright * 900 * Math.exp(-tt * 4.5);
        const filt = svf(saw * 0.72 + sq * 0.28, cut, 0.95).low;
        const env = Math.exp(-tt * 2.2) * (1 - Math.exp(-tt * 140));
        return Math.tanh(filt * 1.6) * env;
      }, { gain, pan: 0, rev: 0.04, attackMs: 4, releaseMs: 14 });
    },

    sub(t0, dur, midi, gain = 0.26) {
      const freq = midiToHz(midi);
      bus.put('mus', t0, dur, (tt) => {
        const env = Math.exp(-tt * 2.6) * (1 - Math.exp(-tt * 80));
        return Math.sin(TWO_PI * freq * tt) * env;
      }, { gain, pan: 0, rev: 0, attackMs: 6, releaseMs: 18 });
    },

    pad(t0, dur, chordMidis, gain = 0.14, warmth = 0.45) {
      const freqs = chordMidis.slice(0, 4).map(midiToHz);
      const count = freqs.length;
      const incA = new Float64Array(count);
      const incB = new Float64Array(count);
      const phA = new Float64Array(count);
      const phB = new Float64Array(count);
      for (let i = 0; i < count; i += 1) {
        incA[i] = (TWO_PI * freqs[i]) / SR;
        incB[i] = (TWO_PI * freqs[i] * (i % 2 === 0 ? 1.003 : 0.997)) / SR;
        phB[i] = i;
      }
      const lpAlpha = clamp(1 - Math.exp((-TWO_PI * (650 + warmth * 1600)) / SR), 0.005, 0.7);
      const attDur = Math.min(0.45, dur * 0.3);
      const relDur = Math.min(0.55, dur * 0.35);
      let lp = 0;
      bus.put('mus', t0, dur, (tt) => {
        const att = tt < attDur ? tt / attDur : 1;
        const rem = dur - tt;
        const rel = rem < relDur ? Math.max(0, rem) / relDur : 1;
        let sum = 0;
        for (let i = 0; i < count; i += 1) {
          phA[i] += incA[i];
          phB[i] += incB[i];
          sum += Math.sin(phA[i]) * 0.62 + Math.sin(phB[i]) * 0.38;
        }
        lp += lpAlpha * (sum / count - lp);
        return lp * att * rel;
      }, { gain, pan: 0, rev: 0.48, attackMs: 20, releaseMs: 30 });
    },

    stab(t0, chordMidis, gain = 0.22, pan = 0) {
      const freqs = chordMidis.slice(0, 4).map((m) => midiToHz(m + 12));
      const svf = createSvf();
      bus.put('mus', t0, 0.34, (tt) => {
        let sum = 0;
        for (const f of freqs) sum += (2 * ((tt * f) % 1) - 1) * 0.5 + Math.sin(TWO_PI * f * tt) * 0.5;
        const env = Math.exp(-tt * 11);
        return svf(sum / freqs.length, 600 + 2600 * env, 1.1).low * env;
      }, { gain, pan, rev: 0.38, attackMs: 3, releaseMs: 12 });
    },

    pluck(t0, midi, gain = 0.16, bright = 0.55, pan = 0) {
      const freq = midiToHz(midi + 12);
      const svf = createSvf();
      bus.put('mus', t0, 0.34, (tt) => {
        const tri = 2 * Math.abs(2 * ((tt * freq) % 1) - 1) - 1;
        const saw = 2 * ((tt * freq) % 1) - 1;
        const env = Math.exp(-tt * 12.5);
        return svf(tri * 0.65 + saw * 0.35, 420 + bright * 2800 * env, 1.0).low * env;
      }, { gain, pan, rev: 0.34, attackMs: 3, releaseMs: 8 });
    },

    bell(t0, midi, gain = 0.14, pan = 0) {
      const freq = midiToHz(midi + 24);
      bus.put('mus', t0, 0.85, (tt) => {
        const mod = Math.sin(TWO_PI * freq * 2.01 * tt) * 1.4 * Math.exp(-tt * 7);
        return Math.sin(TWO_PI * freq * tt + mod) * Math.exp(-tt * 4.4);
      }, { gain, pan, rev: 0.52, attackMs: 3, releaseMs: 18 });
    },

    blip(t0, midi, gain = 0.14, pan = 0) {
      const freq = midiToHz(midi + 24);
      bus.put('mus', t0, 0.09, (tt) => Math.sin(TWO_PI * freq * tt) * Math.exp(-tt * 38), { gain, pan, rev: 0.18, attackMs: 3, releaseMs: 6 });
    },

    odo(t0, count = 6, spanSec = 0.36, gain = 0.10) {
      const steps = Math.max(2, Math.min(12, count));
      for (let i = 0; i < steps; i += 1) {
        const at = t0 + (i / steps) * spanSec;
        bus.put('drum', at, 0.022, (tt) => Math.sin(TWO_PI * (1800 + i * 110) * tt) * Math.exp(-tt * 150), {
          gain: gain * (0.7 + 0.3 * (i / steps)), pan: (i % 2 === 0 ? -0.1 : 0.1), attackMs: 3, releaseMs: 4,
        });
      }
    },

    glitch(t0, gain = 0.16) {
      bus.put('mus', t0, 0.095, (tt) => {
        const step = Math.floor(tt * 95);
        const f = 320 + ((step * 277) % 1400);
        const sq = Math.sin(TWO_PI * f * tt) >= 0 ? 1 : -1;
        return sq * 0.45 * Math.exp(-tt * 22);
      }, { gain, pan: 0, rev: 0.08, attackMs: 3, releaseMs: 6 });
    },

    impact(t0, rootMidi = 45, gain = 0.42) {
      const baseHz = midiToHz(rootMidi - 12);
      const svf = createSvf();
      let ph = 0;
      bus.put('mus', t0, 0.95, (tt) => {
        const freq = baseHz + 75 * Math.exp(-tt * 14);
        ph += (TWO_PI * freq) / SR;
        const sub = Math.sin(ph) * Math.exp(-tt * 3.4);
        const body = svf(rand() * Math.exp(-tt * 7), 320 * Math.exp(-tt * 3) + 80, 0.7).low * 0.5;
        return sub * 0.85 + body;
      }, { gain, pan: 0, rev: 0.35, attackMs: 4, releaseMs: 25 });
      bus.addSidechain(t0, 0.65, 0.16);
    },

    softImpact(t0, rootMidi = 45, gain = 0.24) {
      const baseHz = midiToHz(rootMidi - 12);
      let ph = 0;
      bus.put('mus', t0, 0.55, (tt) => {
        const freq = baseHz + 42 * Math.exp(-tt * 18);
        ph += (TWO_PI * freq) / SR;
        return Math.sin(ph) * Math.exp(-tt * 5.2);
      }, { gain, pan: 0, rev: 0.25, attackMs: 5, releaseMs: 20 });
    },

    riser(t0, dur = 0.75, rootMidi = 57, gain = 0.16) {
      let ph = 0;
      const f0 = midiToHz(rootMidi);
      const f1 = midiToHz(rootMidi + 12);
      bus.put('mus', t0, dur, (tt) => {
        const p = clamp(tt / Math.max(0.05, dur), 0, 1);
        const freq = f0 + (f1 - f0) * (p * p);
        ph += (TWO_PI * freq) / SR;
        return Math.sin(ph) * (p * p);
      }, { gain, pan: 0, rev: 0.42, attackMs: 12, releaseMs: 8 });
    },

    /* ---- In-Key Musical Transition SFX (replaces harsh white-noise whoosh) ---- */

    swell(tEnd, dur = 0.68, chordMidis = [50, 57, 62], gain = 0.19) {
      const t0 = Math.max(0, tEnd - dur);
      const actualDur = Math.max(0.08, tEnd - t0);
      const freqs = chordMidis.slice(0, 3).map((m) => midiToHz(m + 12));
      bus.put('mus', t0, actualDur, (tt) => {
        const p = clamp(tt / actualDur, 0, 1);
        const env = (p ** 2.4) * (1 - Math.max(0, (p - 0.94) / 0.06));
        let s = 0;
        for (const f of freqs) s += Math.sin(TWO_PI * f * tt);
        return (s / freqs.length) * env;
      }, { gain, pan: 0, rev: 0.45, attackMs: 12, releaseMs: 6 });
    },

    bloom(t0, chordMidis = [50, 57, 62], gain = 0.18) {
      const notes = chordMidis.slice(0, 3);
      notes.forEach((m, idx) => {
        this.bell(t0 + idx * 0.032, m, gain * (1 - idx * 0.14), (idx - 1) * 0.25);
      });
    },

    glide(t0, rootMidi = 57, gain = 0.16) {
      let ph = 0;
      const f0 = midiToHz(rootMidi + 12);
      const f1 = midiToHz(rootMidi + 16); // +4 semitones in-key glide
      bus.put('mus', t0, 0.26, (tt) => {
        const p = clamp(tt / 0.26, 0, 1);
        const freq = f0 + (f1 - f0) * (1 - (1 - p) ** 2);
        ph += (TWO_PI * freq) / SR;
        const tri = (2 / Math.PI) * Math.asin(Math.sin(ph));
        const env = Math.sin(Math.PI * p) ** 0.8 * Math.exp(-tt * 4.5);
        return tri * env;
      }, { gain, pan: 0, rev: 0.36, attackMs: 5, releaseMs: 12 });
    },

    harp(t0, chordMidis = [50, 53, 57, 60, 64], reverse = false, gain = 0.15) {
      const notes = reverse ? [...chordMidis].reverse() : [...chordMidis];
      notes.forEach((m, idx) => {
        this.pluck(t0 + idx * 0.036, m + 12, gain * (0.92 - idx * 0.08), 0.7, (idx / Math.max(1, notes.length - 1) - 0.5) * 0.5);
      });
    },

    hatRoll(tEnd, gain = 0.14) {
      const steps = 4;
      const spacing = 0.045;
      for (let i = 0; i < steps; i += 1) {
        const at = Math.max(0, tEnd - (steps - i) * spacing);
        this.hat(at, gain * (0.45 + 0.55 * (i / (steps - 1))), i === steps - 1, (i - 1.5) * 0.12);
      }
    },
  };
}

/* --------------------- Energy Arc & Musical SFX Scheduling --------------------- */

export function resolveSceneEnergyLevels(timeline, chapterArc = true) {
  const scenes = timeline?.scenes || [];
  return scenes.map((scene, index) => {
    if (scene.energyLevel) return scene.energyLevel;
    if (!chapterArc || scenes.length <= 1) return 'lead';
    if (index === 0) return 'intro';
    if (index === scenes.length - 1) return 'outro';
    if (scenes.length >= 4 && index === scenes.length - 2) return 'climax';
    return index % 2 === 0 ? 'deep-dive' : 'lead';
  });
}

/**
 * Schedules restrained musical transition SFX for every scene boundary.
 * Rules:
 * - ~40-50% of ordinary cuts stay silent (musical-restrained).
 * - Never triggers two identical transition SFX back-to-back.
 * - Caps heavy impacts at `maxImpacts` (default 4).
 */
export function scheduleTransitionSfx(timeline, scoreConfig = {}) {
  const mode = scoreConfig.transitionSfxMode || 'musical-restrained';
  const maxImpacts = Number.isFinite(Number(scoreConfig.maxImpacts)) ? Number(scoreConfig.maxImpacts) : 4;
  const scenes = timeline?.scenes || [];
  const totalCuts = Math.max(0, scenes.length - 1);
  if (mode === 'none' || totalCuts === 0) {
    return {
      events: [],
      stats: { totalCuts, cutsWithSfx: 0, silentCuts: totalCuts, noiseWhooshCount: 0, impactCount: 0, consecutiveRepeats: 0 },
    };
  }

  const events = [];
  let impactCount = 0;
  let lastKind = null;
  let harpFlip = false;
  let consecutiveRepeats = 0;

  for (let i = 1; i < scenes.length; i += 1) {
    const prev = scenes[i - 1];
    const scene = scenes[i];
    const tr = scene.sceneTransition || { type: 'cut', sfx: 'none', durationMs: 0 };
    const isChapterChange = Boolean(scene.chapterId && prev.chapterId && scene.chapterId !== prev.chapterId)
      || scene.skillId === 'chapter-divider';

    // Explicit opt-out
    if (tr.sfx === 'none') {
      lastKind = null;
      continue;
    }

    let kind = null;
    if (tr.sfx && tr.sfx !== 'auto') {
      kind = tr.sfx;
    } else if (isChapterChange) {
      if (impactCount < maxImpacts) {
        kind = 'swell+impact';
      } else {
        kind = 'softImpact';
      }
    } else if (tr.type === 'iris') {
      kind = 'bloom';
    } else if (tr.type === 'zoom-through') {
      kind = 'glide';
    } else if (tr.type === 'slats') {
      kind = 'harp';
    } else if (tr.type === 'slide-wipe' || tr.type === 'whip-pan') {
      kind = 'hatRoll';
    } else if (tr.type === 'glitch-cut') {
      kind = 'glitch';
    } else if (tr.type === 'ink-wipe') {
      kind = i % 2 === 0 ? 'bloom' : 'swell';
    } else if (mode === 'musical-full') {
      kind = i % 2 === 0 ? 'bloom' : 'glide';
    } else {
      // musical-restrained: cut / push / crossfade prefer silence (~50% breathing room)
      kind = null;
    }

    // Restrained density rule: keep ~40-50% of non-chapter ordinary transitions silent & never repeat same SFX back-to-back
    if (kind && tr.sfx === 'auto' && mode === 'musical-restrained') {
      if (kind === lastKind) {
        // Alternate or silence to prevent consecutive repeats
        if (kind === 'bloom') kind = 'glide';
        else if (kind === 'glide') kind = null;
        else if (kind === 'hatRoll') kind = null;
        else kind = null;
      }
    }

    if (!kind) {
      lastKind = null;
      continue;
    }

    if (kind === lastKind) consecutiveRepeats += 1;
    lastKind = kind;
    if (kind === 'impact' || kind === 'swell+impact') impactCount += 1;
    const reverse = kind === 'harp' ? (harpFlip = !harpFlip) : false;

    events.push({
      sceneIndex: i,
      sceneId: scene.id,
      timeMs: scene.startMs,
      kind,
      reverse,
      volume: 0.9,
    });
  }

  const noiseWhooshCount = events.filter((e) => e.kind === 'soft-whoosh' || e.kind === 'whoosh').length;
  return {
    events,
    stats: {
      totalCuts,
      cutsWithSfx: events.length,
      silentCuts: Math.max(0, totalCuts - events.length),
      noiseWhooshCount,
      impactCount,
      consecutiveRepeats,
    },
  };
}

/**
 * Simple K-weighted RMS/LUFS approximation & normalization to target integrated LUFS (default -14).
 */
export function measureStereoRmsDb(stereo, startSample = 0, endSample = stereo.length / 2) {
  const s0 = Math.max(0, Math.floor(startSample));
  const s1 = Math.min(Math.floor(stereo.length / 2), Math.floor(endSample));
  if (s1 <= s0) return -96;
  let sum = 0;
  let count = 0;
  for (let i = s0; i < s1; i += 1) {
    const l = stereo[i * 2];
    const r = stereo[i * 2 + 1];
    sum += (l * l + r * r) * 0.5;
    count += 1;
  }
  const rms = Math.sqrt(sum / Math.max(1, count));
  return rms > 1e-6 ? 20 * Math.log10(rms) : -96;
}

export function beatGridForScore(durationMs, bpm = 104, offsetMs = 0, key = 'Dm') {
  const safeBpm = Math.max(60, Math.min(180, Number(bpm) || 104));
  const beatDurationMs = 60000 / safeBpm;
  const beatsMs = [];
  for (let t = Math.max(0, Number(offsetMs) || 0); t < durationMs; t += beatDurationMs) {
    beatsMs.push(Math.round(t));
  }
  return { bpm: safeBpm, beatDurationMs, offsetMs: Math.max(0, Number(offsetMs) || 0), key, beatsMs };
}

/**
 * Synthesizes a complete deterministic stereo 48kHz procedural soundtrack for a project timeline.
 * Returns { samples: Float32Array, wav: Buffer, sampleRate: 48000, channels: 2, durationMs, beatGrid, transitionSfxStats, sections, preset }.
 */
export function synthesizeProjectScore(project, options = {}) {
  const timeline = options.timeline || buildTimeline(project);
  const rawScore = { ...(project?.tracks?.audio?.score || {}), ...(options.score || {}) };
  const theme = project?.canvas?.theme || 'obsidian-glass';
  const preset = resolveScorePreset(theme, rawScore);
  const durationMs = Math.max(1000, Math.round(options.durationMs || timeline.sourceTotalMs || timeline.totalMs || 8000));
  const totalSamples = Math.ceil((durationMs / 1000) * SR);
  const intensity = clamp(Number(rawScore.intensity ?? 0.72), 0.1, 1.0);
  const seed = Math.trunc(Number(rawScore.seed ?? 2026)) || 2026;
  const chapterArc = rawScore.chapterArc !== false;

  const rand = makePrng(seed);
  const bus = createMixerBus(totalSamples);
  const inst = makeInstruments(bus, rand);

  const beatSec = 60 / preset.bpm;
  const barSec = beatSec * 4;
  const energyLevels = resolveSceneEnergyLevels(timeline, chapterArc);

  const energyAtSec = (tSec) => {
    const tMs = tSec * 1000;
    for (let i = 0; i < timeline.scenes.length; i += 1) {
      const s = timeline.scenes[i];
      if (tMs >= s.startMs && tMs < s.endMs) return energyLevels[i] || 'lead';
    }
    return energyLevels.at(-1) || 'outro';
  };

  const chordAtSec = (tSec) => {
    const barIdx = Math.floor(Math.max(0, tSec) / barSec);
    return preset.chords[barIdx % preset.chords.length];
  };

  // Gain scaling per section tuned so deep-dive naturally sits ~4-5.5 dB RMS below lead
  const SECTION_SCALE = {
    intro: 0.72,
    lead: 1.0,
    'deep-dive': 0.84,
    climax: 1.12,
    outro: 0.64,
  };

  const totalBars = Math.ceil((durationMs / 1000) / barSec);
  const kit = preset.kit;

  for (let bar = 0; bar < totalBars; bar += 1) {
    const barStart = bar * barSec;
    if (barStart >= durationMs / 1000) break;
    const chord = preset.chords[bar % preset.chords.length];
    const root = chord[0];
    const level = energyAtSec(barStart + beatSec * 0.5);
    const sGain = (SECTION_SCALE[level] ?? 0.85) * intensity;

    // 1. Harmonic pad across bar
    const padDur = Math.min(barSec * 1.04, durationMs / 1000 - barStart);
    if (padDur > 0.15) {
      const padMul = level === 'climax' ? 1.25 : level === 'deep-dive' ? 0.95 : 1.0;
      inst.pad(barStart, padDur, chord, 0.15 * sGain * padMul, kit.padWarmth);
    }

    // 2. Drums & bass according to chapter energy level
    if (level === 'intro') {
      // Atmospheric establishment: light pulse + airy pluck
      inst.kick(barStart, kit.kickGain * 0.52 * sGain, 0.22);
      inst.rim(barStart + beatSec * 2, kit.rimGain * 0.7 * sGain, -0.15);
      inst.sub(barStart, beatSec * 2.5, root - 12, 0.24 * sGain);
      inst.pluck(barStart + beatSec * 0.5, chord[2], 0.13 * sGain, kit.pluckBright, -0.2);
      inst.pluck(barStart + beatSec * 2.5, chord[3] || chord[1], 0.13 * sGain, kit.pluckBright, 0.2);
    } else if (level === 'deep-dive') {
      // Half-time restrained arrangement: soft beat 1 kick + beat 3 clap/rim + decaying sub sine (-4..-5.5 dB vs lead)
      inst.kick(barStart, kit.kickGain * 0.72 * sGain, 0.25);
      inst.clap(barStart + beatSec * 2, kit.clapGain * 0.62 * sGain, 0.08);
      inst.sub(barStart, beatSec * 2.1, root - 12, 0.34 * sGain);
      inst.sub(barStart + beatSec * 2.0, beatSec * 1.6, chord[2] - 12, 0.26 * sGain);
      inst.pluck(barStart + beatSec * 1.0, chord[1], 0.14 * sGain, kit.pluckBright * 0.8, -0.18);
      inst.pluck(barStart + beatSec * 3.0, chord[2], 0.13 * sGain, kit.pluckBright * 0.8, 0.18);
    } else if (level === 'outro') {
      // Gentle breathing fade-out: strip heavy drums, keep warm bells & soft sub
      inst.sub(barStart, beatSec * 3.2, root - 12, 0.20 * sGain);
      inst.bell(barStart, chord[2], 0.12 * sGain * (kit.bellAmt / 0.25), -0.2);
      inst.pluck(barStart + beatSec * 2, chord[1], 0.11 * sGain, kit.pluckBright * 0.7, 0.2);
    } else {
      // lead or climax: full driving groove
      const isClimax = level === 'climax';
      for (let beat = 0; beat < 4; beat += 1) {
        const bt = barStart + beat * beatSec;
        if (bt >= durationMs / 1000) break;
        // 4-on-the-floor or energetic kick pattern
        if (beat === 0 || beat === 2 || (preset.bpm >= 110 && (beat === 1 || beat === 3)) || (isClimax && beat === 3)) {
          inst.kick(bt, kit.kickGain * sGain * (beat === 0 ? 1.0 : 0.88), 0.48);
        }
        if (beat === 1 || beat === 3) {
          inst.clap(bt, kit.clapGain * sGain, beat === 1 ? -0.06 : 0.06);
        }
        // Hi-hats (8th or 16th based on preset density)
        const subDivs = kit.arpDensity >= 4 ? 4 : 2;
        for (let sub = 0; sub < subDivs; sub += 1) {
          const swingOff = sub % 2 === 1 ? preset.swing * (beatSec / subDivs) : 0;
          const ht = bt + (sub / subDivs) * beatSec + swingOff;
          if (ht >= durationMs / 1000) break;
          const accent = sub === 0 ? 0.65 : sub === 2 ? 1.0 : 0.45;
          inst.hat(ht, kit.hatGain * sGain * accent, sub === 2 && beat === 3, (sub % 2 === 0 ? -0.14 : 0.14));
        }
      }

      // Driving dual-note bassline
      inst.bass(barStart, beatSec * 1.4, root - 12, 0.30 * sGain, kit.pluckBright);
      inst.bass(barStart + beatSec * 1.5, beatSec * 0.9, root - 12, 0.24 * sGain, kit.pluckBright * 0.9);
      inst.bass(barStart + beatSec * 2.5, beatSec * 1.3, chord[2] - 12, 0.27 * sGain, kit.pluckBright);

      // Rhythmic arpeggio plucks
      const arpSteps = kit.arpDensity >= 4 ? 8 : 4;
      for (let s = 0; s < arpSteps; s += 1) {
        const pt = barStart + (s / arpSteps) * barSec;
        if (pt >= durationMs / 1000) break;
        const note = chord[s % chord.length];
        inst.pluck(pt, note, 0.15 * sGain * (s % 2 === 0 ? 1.0 : 0.78), kit.pluckBright, ((s % 4) - 1.5) * 0.22);
      }

      // Climax octave bell sparkle & chord stab
      if (isClimax) {
        inst.stab(barStart, chord, 0.18 * sGain, 0);
        inst.bell(barStart + beatSec * 2, chord[3] || chord[2], 0.15 * sGain, 0.28);
      }
    }
  }

  // 3. Schedule musical in-key transition SFX
  const { events: trEvents, stats: transitionSfxStats } = scheduleTransitionSfx(timeline, rawScore);
  for (const ev of trEvents) {
    const tSec = ev.timeMs / 1000;
    const chord = chordAtSec(tSec);
    const root = chord[0];
    if (ev.kind === 'swell+impact') {
      inst.swell(tSec, 0.65, chord, 0.20 * intensity);
      inst.impact(tSec, root, 0.40 * intensity);
    } else if (ev.kind === 'swell') {
      inst.swell(tSec, 0.60, chord, 0.18 * intensity);
    } else if (ev.kind === 'impact') {
      inst.impact(tSec, root, 0.38 * intensity);
    } else if (ev.kind === 'softImpact') {
      inst.softImpact(tSec, root, 0.24 * intensity);
    } else if (ev.kind === 'bloom') {
      inst.bloom(tSec, chord, 0.18 * intensity);
    } else if (ev.kind === 'glide') {
      inst.glide(tSec, root, 0.17 * intensity);
    } else if (ev.kind === 'harp') {
      inst.harp(tSec, chord, ev.reverse, 0.16 * intensity);
    } else if (ev.kind === 'hatRoll') {
      inst.hatRoll(tSec, 0.16 * intensity);
    } else if (ev.kind === 'glitch') {
      inst.glitch(tSec, 0.18 * intensity);
    }
  }

  // 4. Subtle in-key cue accents for [cue:id] hits
  for (const block of project?.script?.blocks || []) {
    const scene = timeline.scenes.find((s) => s.id === block.sceneId);
    if (!scene || !Array.isArray(block.resolvedCues)) continue;
    for (const cue of block.resolvedCues.slice(0, 6)) {
      const tSec = (scene.startMs + (Number(cue.atMs) || 0)) / 1000;
      if (tSec <= 0.05 || tSec >= durationMs / 1000 - 0.1) continue;
      const chord = chordAtSec(tSec);
      inst.blip(tSec, chord[2], 0.08 * intensity, 0.12);
    }
  }

  // 5. Apply stereo reverb to musical bus & sum dry drum + sidechained music
  applyStereoReverb(bus.revInL, bus.revInR, bus.musL, bus.musR, 0.36);

  const stereo = new Float32Array(totalSamples * 2);
  // 1-pole 30Hz DC-blocking highpass state
  const hpAlpha = Math.exp((-TWO_PI * 30) / SR);
  let hpPrevInL = 0, hpPrevOutL = 0, hpPrevInR = 0, hpPrevOutR = 0;

  // Master edge fade-in (120ms) and fade-out (900ms)
  const fadeInSamples = Math.min(totalSamples, Math.round(0.12 * SR));
  const fadeOutSamples = Math.min(totalSamples, Math.round(0.90 * SR));

  for (let i = 0; i < totalSamples; i += 1) {
    const duck = 1 - clamp(bus.sidechain[i], 0, 0.8);
    let l = bus.drumL[i] + bus.musL[i] * duck;
    let r = bus.drumR[i] + bus.musR[i] * duck;

    // 30Hz highpass to clear sub-bass mud
    const outL = hpAlpha * (hpPrevOutL + l - hpPrevInL);
    const outR = hpAlpha * (hpPrevOutR + r - hpPrevInR);
    hpPrevInL = l; hpPrevOutL = outL;
    hpPrevInR = r; hpPrevOutR = outR;

    // Gentle tanh master glue
    let gluedL = Math.tanh(outL * 1.15);
    let gluedR = Math.tanh(outR * 1.15);

    if (i < fadeInSamples) {
      const f = i / fadeInSamples;
      gluedL *= f;
      gluedR *= f;
    }
    const rem = totalSamples - 1 - i;
    if (rem < fadeOutSamples) {
      const f = rem / fadeOutSamples;
      gluedL *= f;
      gluedR *= f;
    }

    stereo[i * 2] = Number.isFinite(gluedL) ? gluedL : 0;
    stereo[i * 2 + 1] = Number.isFinite(gluedR) ? gluedR : 0;
  }

  // 6. Normalize standalone score to target -14 LUFS (approximated cleanly via stereo RMS with true-peak ceiling -1.0 dBTP)
  const rawRmsDb = measureStereoRmsDb(stereo);
  const targetDb = -14.0;
  if (rawRmsDb > -70) {
    let gain = 10 ** ((targetDb - rawRmsDb) / 20);
    // Peak ceiling at -1.0 dBTP (0.891)
    let peak = 0;
    for (let i = 0; i < stereo.length; i += 1) {
      const a = Math.abs(stereo[i]);
      if (a > peak) peak = a;
    }
    if (peak * gain > 0.891) gain = 0.891 / peak;
    for (let i = 0; i < stereo.length; i += 1) stereo[i] *= gain;
  }

  // Compute per-section RMS stats
  const sections = timeline.scenes.map((scene, idx) => ({
    sceneId: scene.id,
    energyLevel: energyLevels[idx] || 'lead',
    startMs: Math.round(scene.startMs),
    endMs: Math.round(scene.endMs),
    rmsDb: Math.round(measureStereoRmsDb(stereo, (scene.startMs / 1000) * SR, (scene.endMs / 1000) * SR) * 10) / 10,
  }));

  const beatGrid = beatGridForScore(durationMs, preset.bpm, 0, preset.key);

  return {
    samples: stereo,
    wav: options.includeWav ? pcmToWav(stereo, SR, 2) : undefined,
    sampleRate: SR,
    channels: 2,
    durationMs,
    preset: preset.id,
    key: preset.key,
    bpm: preset.bpm,
    beatGrid,
    transitionSfxEvents: trEvents,
    transitionSfxStats,
    sections,
  };
}

/**
 * Synthesizes a standalone short musical SFX clip (used by audio-mixer when Score Engine is off
 * or a single scene explicitly requests a musical SFX like 'bloom', 'glide', 'harp', etc.).
 */
export function synthesizeMusicalSfx(kind, sampleRate = SR, seed = 1, key = 'Dm') {
  const preset = resolveScorePreset('obsidian-glass', { key });
  const chord = preset.chords[0];
  const durSec = kind === 'swell' ? 0.65
    : kind === 'impact' ? 0.90
    : kind === 'softImpact' ? 0.50
    : kind === 'bloom' ? 0.85
    : kind === 'harp' ? 0.55
    : kind === 'glide' ? 0.30
    : kind === 'hatRoll' ? 0.25
    : kind === 'glitch' ? 0.12
    : 0.45;
  const totalSamples = Math.max(1, Math.round(durSec * sampleRate));
  const bus = createMixerBus(totalSamples);
  const inst = makeInstruments(bus, makePrng(seed));

  if (kind === 'swell') inst.swell(durSec, durSec, chord, 0.55);
  else if (kind === 'bloom') inst.bloom(0, chord, 0.48);
  else if (kind === 'glide') inst.glide(0, chord[0], 0.50);
  else if (kind === 'harp') inst.harp(0, chord, seed % 2 === 1, 0.46);
  else if (kind === 'hatRoll') inst.hatRoll(durSec, 0.48);
  else if (kind === 'glitch') inst.glitch(0, 0.48);
  else if (kind === 'impact') inst.impact(0, chord[0], 0.72);
  else if (kind === 'softImpact') inst.softImpact(0, chord[0], 0.58);
  else inst.blip(0, chord[2], 0.45);

  const mono = new Float32Array(totalSamples);
  for (let i = 0; i < totalSamples; i += 1) {
    const v = Math.tanh((bus.drumL[i] + bus.drumR[i] + bus.musL[i] + bus.musR[i]) * 0.55);
    mono[i] = Number.isFinite(v) ? v : 0;
  }
  return mono;
}
