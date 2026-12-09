import test from 'node:test';
import assert from 'node:assert/strict';
import { PreviewCache, previewDimensions, drainEncoderQueue } from '../packages/core/preview-cache.js';

test('decoded preview cache evicts by recency, count and pixel budget', () => {
  const cache = new PreviewCache({ maxEntries: 3, maxBytes: 100, measure: (frame) => frame.bytes });
  for (const key of ['a', 'b', 'c']) cache.set(key, { bytes: 25 });
  cache.get('a');
  cache.set('d', { bytes: 25 });
  assert.equal(cache.has('b'), false);
  assert.equal(cache.has('a'), true);
  cache.set('e', { bytes: 90 });
  assert.equal(cache.size, 1);
  assert.equal(cache.bytes, 90);
  cache.set('e', { bytes: 150 });
  assert.equal(cache.size, 1);
  assert.equal(cache.bytes, 150);
  cache.clear();
  assert.equal(cache.bytes, 0);
  // A full forty-step 4K project retains three decoded source frames at most.
  const project = new PreviewCache({ measure: () => 3840 * 2160 * 4 });
  for (let i = 0; i < 40; i++) project.set(i, {});
  assert.equal(project.size, 3);
  assert.ok(project.bytes <= 96 * 1024 * 1024);
  assert.deepEqual(previewDimensions(3840, 2160), { width: 1920, height: 1080 });
});

test('encoder backpressure stops enqueueing until the queue has drained', async () => {
  let pending = 0;
  let peak = 0;
  let flushes = 0;
  const encoder = {
    get encodeQueueSize() { return pending; },
    async flush() { flushes++; await new Promise((resolve) => setTimeout(resolve, 1)); pending = 0; },
  };
  for (let frame = 0; frame < 80; frame++) {
    pending++;
    peak = Math.max(peak, pending);
    await drainEncoderQueue(encoder);
  }
  assert.equal(peak, 6);
  assert.equal(flushes, 13);
});
