/* Injected before scene scripts. Render time comes exclusively from seek(). */
(() => {
  if (window.__CV_CLOCK__) return;
  const NativeDate = Date, nativeRaf = requestAnimationFrame.bind(window);
  let timeMs = 0, seed = 0x12345678, id = 0;
  const callbacks = new Map();
  class VirtualDate extends NativeDate {
    constructor(...args) { super(...(args.length ? args : [timeMs])); }
    static now() { return timeMs; }
  }
  const deterministicHash = (value) => {
    let h = 2166136261 >>> 0;
    const str = String(value ?? 'cv');
    for (let i = 0; i < str.length; i += 1) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    h ^= h >>> 13;
    h = Math.imul(h, 0x5bd1e995) >>> 0;
    h ^= h >>> 15;
    return h >>> 0;
  };
  window.Date = VirtualDate;
  Object.defineProperty(performance, 'now', { configurable: true, value: () => timeMs });
  Object.defineProperty(performance, 'timeOrigin', { configurable: true, value: 0 });
  Math.random = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return (seed >>> 0) / 4294967296; };
  window.requestAnimationFrame = (callback) => { callbacks.set(++id, callback); return id; };
  window.cancelAnimationFrame = (key) => callbacks.delete(key);
  window.setInterval = () => { throw new Error('Scene intervals are unsupported; derive state from seek(timeMs).'); };
  window.setTimeout = () => { throw new Error('Scene timers are unsupported; derive state from seek(timeMs).'); };
  const syncAnimations = () => { for (const animation of document.getAnimations({ subtree: true })) { animation.pause(); animation.playbackRate = 0; animation.currentTime = timeMs; } };
  window.__CV_CLOCK__ = {
    seek(value, frameIndex = 0) {
      timeMs = Math.max(0, Number(value) || 0); seed = (0x12345678 ^ Math.round(timeMs * 1000) ^ frameIndex) >>> 0 || 1;
      const pending = [...callbacks.values()]; callbacks.clear();
      for (const callback of pending) callback(timeMs);
      syncAnimations();
    },
    hash: deterministicHash,
    syncAnimations,
    flush: () => new Promise((resolve) => nativeRaf(() => nativeRaf(resolve))),
    get timeMs() { return timeMs; },
  };
})();
