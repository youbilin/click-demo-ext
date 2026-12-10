export const clamp01 = (value) => Math.min(1, Math.max(0, Number(value) || 0));
export const lerp = (from, to, progress) => from + (to - from) * progress;
export const easeOutExpo = (progress) => progress >= 1 ? 1 : 1 - 2 ** (-10 * clamp01(progress));
export const smoothstep = (progress) => { const p = clamp01(progress); return p * p * (3 - 2 * p); };
export function spring(timeMs, { delayMs = 0, frequency = 11, damping = 0.85 } = {}) {
  const t = Math.max(0, (timeMs - delayMs) / 1000);
  if (!t) return 0;
  const w = frequency, z = Math.min(0.999, Math.max(0.05, damping)), wd = w * Math.sqrt(1 - z * z);
  return 1 - Math.exp(-z * w * t) * (Math.cos(wd * t) + z * w / wd * Math.sin(wd * t));
}
export const stagger = (timeMs, index, gapMs = 90) => spring(timeMs, { delayMs: index * gapMs });
