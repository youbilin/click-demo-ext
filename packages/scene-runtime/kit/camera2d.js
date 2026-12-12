const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const pair = p => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite);
const positive = x => Number.isFinite(x) && x > 0;
const operations = new Set(['hold', 'follow', 'frame', 'flyTo', 'pan', 'pushIn', 'pullOut']);

// Sample independent keyframe segments, including an interrupted transition.
// Neither follow smoothing nor keyframe starts read the last rendered frame.
export function createCamera2D({ viewport, world, resolve, keyframes = [], cues = {}, bounds = 'world' }) {
  if (![viewport, world].every(size => pair(size) && size.every(positive))) throw new Error('Invalid viewport or world');
  const cover = Math.max(...viewport.map((v,i) => v / world[i]));
  function constrain(center, zoom) {
    if (!positive(zoom) || !pair(center)) throw new Error('Invalid camera center or zoom');
    if (bounds === 'world') {
      zoom = Math.max(cover, zoom);
      center = center.map((x,i) => {
        const half = viewport[i] / (2*zoom);
        return clamp(x, half, world[i]-half);
      });
    }
    return { center: [...center], zoom };
  }
  function target(ref, time) {
    const point = typeof ref === 'string' ? resolve?.(ref, time) : ref;
    if (!pair(point)) throw new Error('Invalid camera target: ' + ref);
    return point;
  }
  function follow(k, time) {
    const lag = k.lagMs ?? 0, lead = k.lookahead ?? 0;
    if (![lag,lead].every(n => Number.isFinite(n) && n >= 0)) throw new Error('Invalid follow timing');
    if (!lag) return target(k.target, time + lead);
    let x = 0, y = 0, total = 0;
    for (let i = 0; i <= 8; i++) {
      const weight = Math.exp(-0.5 * (i/3) ** 2);
      const p = target(k.target, Math.max(0, time + lead - i*lag/8));
      x += weight*p[0]; y += weight*p[1]; total += weight;
    }
    return [x/total, y/total];
  }
  function frame(k, time) {
    const pad = k.padding ?? 0;
    if (!Array.isArray(k.targets) || !k.targets.length || !Number.isFinite(pad) || pad < 0 || 2*pad >= Math.min(...viewport)) throw new Error('Invalid frame targets or padding');
    const points = k.targets.map(id => target(id,time));
    const center = [], zooms = [];
    for (const axis of [0,1]) {
      const values = points.map(p => p[axis]), lo = Math.min(...values), hi = Math.max(...values);
      center.push((hi+lo)/2);
      if (hi > lo) zooms.push((viewport[axis]-2*pad)/(hi-lo));
    }
    return constrain(center, zooms.length ? Math.min(...zooms) : k.zoom ?? cover);
  }
  const initial = constrain(world.map(n => n/2), cover);
  const segments = [];
  function at(time) {
    if (!Number.isFinite(time)) throw new Error('Invalid camera time');
    const segment = segments.findLast(s => time >= s.start);
    if (!segment) return constrain(initial.center, initial.zoom);
    const { k, from, to, start, duration } = segment;
    const center = k.op === 'follow' ? follow(k,time) : to.center;
    const t = duration ? Math.min(1,(time-start)/duration) : 1;
    const u = k.ease === 'linear' ? t : t*t*(3-2*t);
    const zoom = from.zoom * (to.zoom/from.zoom) ** u;
    return constrain(from.center.map((v,i) => v + (center[i]-v)*u), zoom);
  }
  for (const k of structuredClone(keyframes)) {
    if (!operations.has(k.op)) throw new Error('Unsupported camera operation: ' + k.op);
    const start = k.at ?? k.atMs ?? (k.cue ? cues[k.cue] : 0), duration = k.durationMs ?? 0;
    if (!Number.isFinite(start) || start < (segments.at(-1)?.start ?? 0) || !Number.isFinite(duration) || duration < 0) throw new Error('Invalid camera timing or unresolved cue');
    const from = at(start);
    let center = from.center, zoom = k.zoom ?? from.zoom;
    if (k.op === 'pan') center = target(k.to ?? k.center, start);
    else if (k.op === 'follow') center = follow(k,start);
    else if (k.center != null) center = target(k.center,start);
    if (k.op === 'pushIn' || k.op === 'pullOut') {
      const factor = k.factor ?? 1.2;
      if (!positive(factor) || factor < 1) throw new Error('Invalid camera factor');
      zoom = from.zoom * (k.op === 'pushIn' ? factor : 1/factor);
    }
    const to = k.op === 'frame' ? frame(k,start) : constrain(center,zoom);
    segments.push({ k, start, duration, from, to });
  }
  return { at };
}
