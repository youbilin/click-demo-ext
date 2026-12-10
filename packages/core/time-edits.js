/** Non-destructive cuts use source time, shared by picture, captions and audio. */
export function normalizeTimeCuts(input = [], durationMs = Infinity) {
  const ordered = input.filter((cut) => Number.isFinite(cut.startMs) && Number.isFinite(cut.endMs))
    .map((cut) => ({ startMs: Math.max(0, cut.startMs), endMs: Math.min(durationMs, cut.endMs), reason: String(cut.reason || 'edit').slice(0, 48) }))
    .filter((cut) => cut.endMs > cut.startMs).sort((a, b) => a.startMs - b.startMs).slice(0, 2000);
  const result = [];
  for (const cut of ordered) {
    const last = result.at(-1);
    if (last && cut.startMs <= last.endMs) last.endMs = Math.max(last.endMs, cut.endMs);
    else result.push({ ...cut });
  }
  return result;
}
export function outputTimeForSource(sourceMs, cuts = []) {
  let removed = 0;
  for (const cut of cuts) {
    if (sourceMs <= cut.startMs) break;
    removed += Math.min(sourceMs, cut.endMs) - cut.startMs;
  }
  return Math.max(0, sourceMs - removed);
}
export function sourceTimeForOutput(outputMs, cuts = []) {
  let source = Math.max(0, outputMs), removed = 0;
  for (const cut of cuts) {
    if (outputMs < cut.startMs - removed) break;
    source += cut.endMs - cut.startMs; removed += cut.endMs - cut.startMs;
  }
  return source;
}
export function cutContains(timeMs, cuts = []) { return cuts.some((cut) => timeMs >= cut.startMs && timeMs < cut.endMs); }
export function cutPcm(samples, sampleRate = 48000, channels = 1, cuts = []) {
  const duration = samples.length / channels / sampleRate * 1000;
  const ranges = normalizeTimeCuts(cuts, duration).map((cut) => ({
    start: Math.round(cut.startMs * sampleRate / 1000) * channels,
    end: Math.round(cut.endMs * sampleRate / 1000) * channels,
  }));
  const count = samples.length - ranges.reduce((sum, cut) => sum + cut.end - cut.start, 0);
  const output = new Float32Array(Math.max(0, count)); let source = 0, target = 0;
  for (const range of ranges) {
    output.set(samples.subarray(source, range.start), target); target += range.start - source; source = range.end;
  }
  output.set(samples.subarray(source), target); return output;
}
