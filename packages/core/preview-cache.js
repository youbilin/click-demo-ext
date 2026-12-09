/** A small cache bounded by entry count and estimated decoded pixel bytes. */
export class PreviewCache {
  constructor({ maxEntries = 4, maxBytes = 96 * 1024 * 1024, measure = () => 1 } = {}) {
    this.maxEntries = Math.max(1, maxEntries);
    this.maxBytes = Math.max(1, maxBytes);
    this.measure = measure;
    this.entries = new Map();
    this.bytes = 0;
  }
  get size() { return this.entries.size; }
  has(key) { return this.entries.has(key); }
  get(key) {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value;
  }
  set(key, value) {
    this.delete(key);
    const bytes = Math.max(0, Number(this.measure(value)) || 0);
    this.entries.set(key, { value, bytes });
    this.bytes += bytes;
    // One unusually large current image is retained; other images are evicted.
    while (this.entries.size > 1 && (this.entries.size > this.maxEntries || this.bytes > this.maxBytes)) {
      this.delete(this.entries.keys().next().value);
    }
    return this;
  }
  delete(key) {
    const entry = this.entries.get(key);
    if (!entry) return false;
    this.bytes -= entry.bytes;
    return this.entries.delete(key);
  }
  clear() { this.entries.clear(); this.bytes = 0; }
}

export function previewDimensions(width, height, maxEdge = 1920) {
  const ratio = Math.min(1, maxEdge / Math.max(1, width, height));
  return { width: Math.max(1, Math.round(width * ratio)), height: Math.max(1, Math.round(height * ratio)) };
}

/** Existing WebCodecs flush API gives an explicit bound to pending raw frames. */
export async function drainEncoderQueue(encoder, limit = 6) {
  if (encoder.encodeQueueSize >= limit) await encoder.flush();
}
