/** Known-script alignment is explicitly labelled as estimated when the provider has no word timing. */
export function speechRegions(samples, sampleRate = 48000, { thresholdDb = -42, windowMs = 20, minSilenceMs = 160 } = {}) {
  const stride = Math.max(1, Math.round(sampleRate * windowMs / 1000));
  const threshold = 10 ** (thresholdDb / 20);
  const regions = []; let start = null, lastActive = 0;
  for (let offset = 0; offset < samples.length; offset += stride) {
    let power = 0; const end = Math.min(samples.length, offset + stride);
    for (let i = offset; i < end; i++) power += samples[i] ** 2;
    const t = offset / sampleRate * 1000;
    if (Math.sqrt(power / Math.max(1, end - offset)) >= threshold) { if (start === null) start = t; lastActive = end / sampleRate * 1000; }
    else if (start !== null && t - lastActive >= minSilenceMs) { regions.push({ startMs: start, endMs: lastActive }); start = null; }
  }
  if (start !== null) regions.push({ startMs: start, endMs: lastActive });
  return regions;
}

export function scriptWords(text) {
  const tokens = typeof Intl.Segmenter === 'function' ? [...new Intl.Segmenter(undefined, { granularity: 'word' }).segment(String(text))] : Array.from(String(text), (segment) => ({ segment, isWordLike: /[\p{L}\p{N}]/u.test(segment) }));
  const words = [];
  for (const token of tokens) {
    if (token.isWordLike) words.push(token.segment);
    else if (/[^\s]/u.test(token.segment) && words.length) words[words.length - 1] += token.segment;
  }
  return words;
}

/** Parses Markdown-style **emphasized** spans into plain text and emphasized word sets. */
export function parseEmphasisMarkup(text) {
  const raw = String(text ?? '');
  const emphasized = [];
  const plainText = raw.replace(/\*\*([^*\n]+?)\*\*/g, (_, inner) => {
    const clean = inner.trim();
    if (clean) {
      for (const token of scriptWords(clean)) {
        const key = token.replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();
        if (key) emphasized.push(key);
      }
    }
    return inner;
  });
  return { plainText, emphasizedWords: emphasized };
}

export function stripEmphasisMarkup(text) {
  return parseEmphasisMarkup(text).plainText;
}

export function applyEmphasisToWords(words, sourceText) {
  if (!Array.isArray(words) || !words.length) return words || [];
  const { emphasizedWords } = parseEmphasisMarkup(sourceText);
  if (!emphasizedWords.length) return words;
  const remaining = [...emphasizedWords];
  return words.map((item) => {
    const key = String(item.word || '').replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();
    const matchIndex = key ? remaining.indexOf(key) : -1;
    if (matchIndex >= 0) {
      remaining.splice(matchIndex, 1);
      return { ...item, emphasis: true };
    }
    return item;
  });
}

const wordUnits = (word) => (/\p{Script=Han}/u.test(word) ? Array.from(word).length : Math.max(1.8, word.length * 0.55));

/**
 * Splits a caption's words into visually balanced lines (preferring 2 balanced lines
 * over an unbalanced 1-word orphan tail).
 */
export function balanceCaptionLines(words, maxUnits = 16) {
  if (!Array.isArray(words) || !words.length) return [];
  const total = words.reduce((sum, item) => sum + wordUnits(String(item.word || '')), 0);
  if (total <= maxUnits || words.length <= 2) return [words];
  if (total <= maxUnits * 2) {
    const target = total / 2;
    let bestIndex = Math.floor(words.length / 2);
    let bestScore = Infinity;
    let running = 0;
    for (let i = 1; i < words.length; i += 1) {
      running += wordUnits(String(words[i - 1].word || ''));
      const right = total - running;
      const punctBonus = /[，、；：,;。.!?！？]$/u.test(String(words[i - 1].word || '')) ? -2.2 : 0;
      const orphanPenalty = (i === 1 || i === words.length - 1) ? 4 : 0;
      const score = Math.abs(running - target) + Math.max(0, running - maxUnits) * 3 + Math.max(0, right - maxUnits) * 3 + punctBonus + orphanPenalty;
      if (score < bestScore) { bestScore = score; bestIndex = i; }
    }
    return [words.slice(0, bestIndex), words.slice(bestIndex)];
  }
  const lines = [];
  let line = [];
  let units = 0;
  for (const item of words) {
    const u = wordUnits(String(item.word || ''));
    if (line.length && units + u > maxUnits) {
      lines.push(line);
      line = [];
      units = 0;
    }
    line.push(item);
    units += u;
  }
  if (line.length) lines.push(line);
  return lines;
}

export function alignKnownScript(text, samples, sampleRate = 48000, options = {}) {
  const { plainText } = parseEmphasisMarkup(text);
  const durationMs = samples.length / sampleRate * 1000;
  const detected = speechRegions(samples, sampleRate, options);
  const regions = detected.length ? detected : [{ startMs: 0, endMs: durationMs }];
  const tokens = scriptWords(plainText);
  const weights = tokens.map((word) => /\p{Script=Han}/u.test(word) ? Array.from(word).length : Math.max(1, word.replace(/[^\p{L}\p{N}]/gu, '').length / 3));
  const total = weights.reduce((sum, value) => sum + value, 0) || 1;
  const voicedMs = regions.reduce((sum, region) => sum + region.endMs - region.startMs, 0);
  const at = (position) => {
    let left = position;
    for (const region of regions) { const span = region.endMs - region.startMs; if (left <= span) return region.startMs + left; left -= span; }
    return regions.at(-1).endMs;
  };
  let consumed = 0;
  const rawWords = tokens.map((word, index) => {
    const startMs = at(consumed / total * voicedMs); consumed += weights[index];
    return { word, startMs: Math.round(startMs), endMs: Math.round(at(consumed / total * voicedMs)), emphasis: false };
  });
  const words = applyEmphasisToWords(rawWords, text);
  return { words, regions, alignment: detected.length ? 'vad-estimated' : 'duration-estimated', durationMs: Math.round(durationMs) };
}

const flushWidth = (group) => group.reduce((sum, item) => sum + (/\p{Script=Han}/u.test(item.word) ? Array.from(item.word).length : Math.max(1.8, item.word.length * 0.55)), 0);

export function captionsForVoiceover(voiceover, words, { maxWords = 18, maxUnits = 16, maxDurationMs = 4200, alignment = 'provider' } = {}) {
  const captions = []; let group = [];
  const flush = () => {
    if (!group.length) return;
    const absolute = group.map((word) => ({ ...word, startMs: word.startMs + voiceover.startMs, endMs: word.endMs + voiceover.startMs }));
    const text = group.map((item, index) => index && !/\p{Script=Han}/u.test(item.word + group[index - 1].word) ? ` ${item.word}` : item.word).join('');
    captions.push({ id: `cap_${voiceover.id}_${captions.length}`, voiceoverId: voiceover.id, sceneId: voiceover.sceneId,
      startMs: absolute[0].startMs, endMs: absolute.at(-1).endMs, text, words: absolute, alignment });
    group = [];
  };
  for (const word of words) {
    const nextWidth = flushWidth(group) + (/\p{Script=Han}/u.test(word.word) ? Array.from(word.word).length : Math.max(1.8, word.word.length * 0.55));
    if (group.length && (group.length >= maxWords || nextWidth > maxUnits || word.endMs - group[0].startMs > maxDurationMs)) flush();
    group.push(word);
    const width = flushWidth(group);
    if (/[.!?。！？]$/u.test(word.word) || (/[，、；：,;]$/.test(word.word) && width >= 8)) flush();
  }
  flush(); return captions;
}

export function parseSubtitles(text) {
  const source = String(text).replace(/^\uFEFF/, '').replace(/\r/g, '').replace(/^WEBVTT[^\n]*\n/, '');
  const time = (raw) => { const parts = raw.replace(',', '.').split(':').map(Number); return Math.round((parts.length === 3 ? parts[0] * 3600 + parts[1] * 60 + parts[2] : parts[0] * 60 + parts[1]) * 1000); };
  const captions = [];
  for (const block of source.split(/\n\s*\n/)) {
    const lines = block.trim().split('\n'); const index = lines.findIndex((line) => line.includes('-->'));
    if (index < 0) continue;
    const match = /((?:\d{2}:)?\d{2}:\d{2}[.,]\d{3})\s*-->\s*((?:\d{2}:)?\d{2}:\d{2}[.,]\d{3})/.exec(lines[index]);
    if (!match) throw new Error('Invalid subtitle timing.');
    const startMs = time(match[1]), endMs = time(match[2]);
    if (!(endMs > startMs)) throw new Error('Subtitle end must follow its start.');
    const content = lines.slice(index + 1).join(' ').replace(/<[^>]+>/g, '').trim();
    const tokens = scriptWords(content);
    captions.push({ id: `cap_import_${captions.length}`, startMs, endMs, text: content, alignment: 'subtitle-estimated',
      words: tokens.map((word, i) => ({ word, startMs: Math.round(startMs + i / tokens.length * (endMs - startMs)), endMs: Math.round(startMs + (i + 1) / tokens.length * (endMs - startMs)), emphasis: false })) });
  }
  return captions.sort((a, b) => a.startMs - b.startMs);
}

export function silenceCuts(samples, sampleRate = 48000, options = {}) {
  const regions = speechRegions(samples, sampleRate, options);
  const cuts = [];
  for (let i = 1; i < regions.length; i++) {
    const startMs = regions[i - 1].endMs, endMs = regions[i].startMs;
    if (endMs - startMs > 450) cuts.push({ startMs: startMs + 90, endMs: endMs - 90, reason: 'silence' });
  }
  return cuts;
}
