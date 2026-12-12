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

export const CUE_TAG_RE = /\[cue:\s*([a-zA-Z0-9_-]{1,64})\]/gi;
const PAUSE_TAG_RE = /\[pause(?::\s*\d+(?:\.\d+)?(?:ms|s)?)?\]/gi;

/** Removes [cue:id] semantic markers without corrupting spacing. */
export function stripCueMarkup(text) {
  return String(text ?? '')
    .replace(CUE_TAG_RE, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/**
 * Parses **emphasis**, [pause:...], and [cue:id] markup in a single pass.
 * Records every cue's wordIndex relative to the clean spoken word sequence so
 * TTS or human ADR word timings map each [cue:id] to exact milliseconds.
 */
export function parseNarrationMarkup(text) {
  const raw = String(text ?? '');
  const cues = [];
  const emphasizedWords = [];
  let plainForWords = '';
  let lastIndex = 0;

  // Walk [cue:id] tags in order
  CUE_TAG_RE.lastIndex = 0;
  let match;
  while ((match = CUE_TAG_RE.exec(raw)) !== null) {
    const chunk = raw.slice(lastIndex, match.index);
    plainForWords += chunk;
    const cleanBefore = plainForWords
      .replace(PAUSE_TAG_RE, ' ')
      .replace(/\*\*([^*\n]+?)\*\*/g, '$1');
    const precedingWords = scriptWords(cleanBefore);
    cues.push({
      id: match[1].trim(),
      wordIndex: precedingWords.length,
      charOffset: cleanBefore.trim().length,
      cleanCharOffset: cleanBefore.replace(/[\s\p{P}]/gu, '').length,
    });
    lastIndex = match.index + match[0].length;
  }
  plainForWords += raw.slice(lastIndex);

  const withoutCues = plainForWords.replace(/\s{2,}/g, ' ').trim();
  const plainText = withoutCues
    .replace(PAUSE_TAG_RE, ' ')
    .replace(/\*\*([^*\n]+?)\*\*/g, (_, inner) => {
      const clean = inner.trim();
      if (clean) {
        for (const token of scriptWords(clean)) {
          const key = token.replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();
          if (key) emphasizedWords.push(key);
        }
      }
      return inner;
    })
    .replace(/\s{2,}/g, ' ')
    .trim();

  return {
    plainText,
    withoutCues,
    emphasizedWords,
    cues,
  };
}

/** Maps parsed [cue:id] character offsets (fallback wordIndex) onto aligned word timings (ms). */
export function resolveCuesFromWords(cues, words, durationMs = 0) {
  if (!Array.isArray(cues) || !cues.length) return [];
  const list = Array.isArray(words) ? words : [];
  const stripLen = (s) => String(s || '').replace(/[\s\p{P}]/gu, '').length;
  // Precompute cumulative non-space/non-punct char counts per spoken word token
  const cumChars = [];
  let running = 0;
  for (const w of list) {
    cumChars.push(running);
    running += Math.max(1, stripLen(w.word));
  }
  return cues.map((cue) => {
    const idx = Math.max(0, Math.trunc(Number(cue.wordIndex) || 0));
    if (!list.length) {
      return { id: cue.id, atMs: 0, wordIndex: idx, word: '' };
    }
    // Prefer tokenization-invariant charCount matching when cue.cleanCharOffset is available
    let targetIdx = idx;
    if (Number.isFinite(Number(cue.cleanCharOffset)) && running > 0) {
      const targetChar = Math.max(0, Number(cue.cleanCharOffset));
      targetIdx = list.length;
      for (let i = 0; i < list.length; i += 1) {
        if (cumChars[i] >= targetChar) { targetIdx = i; break; }
      }
    }
    if (targetIdx < list.length) {
      return {
        id: cue.id,
        atMs: Math.max(0, Math.round(Number(list[targetIdx].startMs) || 0)),
        wordIndex: targetIdx,
        word: String(list[targetIdx].word || ''),
      };
    }
    const tail = list[list.length - 1];
    return {
      id: cue.id,
      atMs: Math.max(0, Math.round(Number(tail?.endMs ?? durationMs) || 0)),
      wordIndex: list.length,
      word: String(tail?.word || ''),
    };
  });
}

/** Parses Markdown-style **emphasized** spans into plain text and emphasized word sets (stripping [cue:id]). */
export function parseEmphasisMarkup(text) {
  const { plainText, emphasizedWords } = parseNarrationMarkup(text);
  return { plainText, emphasizedWords };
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

/**
 * Rejoins split ASCII/Latin/digit subword tokens (e.g. "sc"+"ulta" -> "sculta", "R"+"ust" -> "Rust",
 * "M"+"C"+"P" -> "MCP", "rust"+"-"+"anything" -> "rust-anything") against the clean source narration
 * so English identifiers and acronyms NEVER render with ugly internal spaces.
 */
export function rejoinSubwordsWithScript(words, sourceText = '') {
  if (!Array.isArray(words) || !words.length) return words || [];
  const clean = parseNarrationMarkup(sourceText).plainText;
  const cleanLower = clean.toLowerCase();
  const isLatinOrDigit = (s) => /^[a-z0-9._-]+$/i.test(String(s || ''));
  const hasHan = (s) => /\p{Script=Han}/u.test(String(s || ''));

  // Build exact dictionary of contiguous non-Han tokens from clean script (preserving original casing)
  const scriptTokens = (clean.match(/[A-Za-z0-9]+(?:[._-][A-Za-z0-9]+)*/g) || []);
  const byLower = new Map();
  for (const tok of scriptTokens) {
    if (!byLower.has(tok.toLowerCase())) byLower.set(tok.toLowerCase(), tok);
  }

  const out = [];
  let i = 0;
  while (i < words.length) {
    const cur = { ...words[i] };
    // Try greedy multi-token merge (up to 6 pieces) if contiguous in clean script
    if (!hasHan(cur.word)) {
      let bestEnd = i;
      let bestWord = cur.word;
      let acc = String(cur.word || '').trim();
      for (let j = i + 1; j < Math.min(words.length, i + 7); j += 1) {
        const nextRaw = String(words[j]?.word || '').trim();
        if (!nextRaw || hasHan(nextRaw)) break;
        const nextPunct = /^([a-z0-9._-]+)([，。！？、；：,.!?;:]*)$/i.exec(nextRaw);
        const body = nextPunct ? nextPunct[1] : nextRaw;
        const tailPunct = nextPunct ? nextPunct[2] : '';
        const candidate = acc + body;
        const candLower = candidate.toLowerCase();
        // Check exact token match or substring without whitespace in cleanLower
        if (byLower.has(candLower)) {
          bestEnd = j;
          bestWord = byLower.get(candLower) + tailPunct;
          acc = candidate;
          if (tailPunct) break;
          continue;
        }
        if (isLatinOrDigit(body) && cleanLower.includes(candLower)) {
          bestEnd = j;
          bestWord = candidate + tailPunct;
          acc = candidate;
          if (tailPunct) break;
          continue;
        }
        break;
      }
      if (bestEnd > i) {
        const mergedEnd = Math.max(cur.endMs, Number(words[bestEnd]?.endMs) || cur.endMs);
        const anyEmphasis = words.slice(i, bestEnd + 1).some((w) => w.emphasis);
        out.push({ ...cur, word: bestWord, endMs: mergedEnd, emphasis: anyEmphasis });
        i = bestEnd + 1;
        continue;
      }
      // Restore exact casing for single Latin token if present in clean script
      const m = /^([a-z0-9._-]+)([，。！？、；：,.!?;:]*)$/i.exec(cur.word.trim());
      if (m && byLower.has(m[1].toLowerCase())) {
        cur.word = byLower.get(m[1].toLowerCase()) + m[2];
      }
    }
    out.push(cur);
    i += 1;
  }
  return out;
}

const flushWidth = (group) => group.reduce((sum, item) => sum + (/\p{Script=Han}/u.test(item.word) ? Array.from(item.word).length : Math.max(1.4, item.word.length * 0.52)), 0);

function joinCaptionText(group) {
  let out = '';
  for (let i = 0; i < group.length; i += 1) {
    const w = String(group[i]?.word || '');
    if (!i) { out += w; continue; }
    const prev = String(group[i - 1]?.word || '');
    const needSpace = !/\p{Script=Han}/u.test(w + prev)
      && !/[-/(\[「『【]$/.test(prev)
      && !/^[-/)\]」』】，。！？、；：,.!?;:]/.test(w);
    out += (needSpace ? ' ' : '') + w;
  }
  return out;
}

/**
 * Splits a single long natural clause into balanced sub-segments without leaving tiny 1-3 char orphan tails.
 */
function splitLongClause(clause, maxUnits, maxWords, maxDurationMs) {
  const totalU = flushWidth(clause);
  const totalDur = clause.length ? (clause.at(-1).endMs - clause[0].startMs) : 0;
  if (clause.length <= 3 || (totalU <= maxUnits && clause.length <= maxWords && totalDur <= maxDurationMs)) {
    return [clause];
  }
  // Determine optimal balanced chunk count (2, 3, ...) so every piece has harmonious length
  const parts = Math.max(2, Math.ceil(Math.max(totalU / maxUnits, clause.length / maxWords, totalDur / maxDurationMs)));
  const targetU = totalU / parts;
  const chunks = [];
  let start = 0;
  for (let p = 0; p < parts - 1; p += 1) {
    let acc = 0;
    let bestIdx = Math.min(clause.length - 2, start + 1);
    let bestDiff = Infinity;
    const minEnd = start + 2;
    const maxEnd = clause.length - Math.max(2, (parts - 1 - p) * 2);
    for (let i = start; i < maxEnd; i += 1) {
      acc += flushWidth([clause[i]]);
      if (i + 1 < minEnd) continue;
      const punctBonus = /[，、；：,;:.!?。！？]$/.test(String(clause[i].word || '')) ? -4 : 0;
      const diff = Math.abs(acc - targetU) + punctBonus;
      if (diff < bestDiff) { bestDiff = diff; bestIdx = i + 1; }
    }
    chunks.push(clause.slice(start, bestIdx));
    start = bestIdx;
  }
  if (start < clause.length) chunks.push(clause.slice(start));
  return chunks.filter((c) => c.length > 0);
}

export function captionsForVoiceover(voiceover, words, { maxWords = 26, maxUnits = 24, maxDurationMs = 5200, alignment = 'provider' } = {}) {
  if (!Array.isArray(words) || !words.length) return [];
  // Step 1: Segment strictly along natural sentence & clause punctuation first (never chop mid-phrase!)
  const clauses = [];
  let cur = [];
  for (const word of words) {
    cur.push(word);
    const w = String(word.word || '');
    const curW = flushWidth(cur);
    if (/[.!?。！？]$/u.test(w)) {
      clauses.push(cur);
      cur = [];
    } else if (/[，；：,;:]$/u.test(w) && curW >= 7) {
      clauses.push(cur);
      cur = [];
    }
  }
  if (cur.length) clauses.push(cur);

  // Merge any tiny orphan clause (<= 3 units) with its neighbor so we never flash a 1-2 word stub
  const mergedClauses = [];
  for (const clause of clauses) {
    if (mergedClauses.length && flushWidth(clause) <= 3.5 && flushWidth(mergedClauses.at(-1)) + flushWidth(clause) <= maxUnits + 4) {
      mergedClauses[mergedClauses.length - 1] = [...mergedClauses.at(-1), ...clause];
    } else {
      mergedClauses.push(clause);
    }
  }

  // Step 2: Balance any over-long clause evenly and build absolute-timed cues
  const captions = [];
  for (const clause of mergedClauses) {
    for (const group of splitLongClause(clause, maxUnits, maxWords, maxDurationMs)) {
      const absolute = group.map((word) => ({
        ...word,
        startMs: word.startMs + voiceover.startMs,
        endMs: word.endMs + voiceover.startMs,
      }));
      const text = joinCaptionText(group);
      captions.push({
        id: `cap_${voiceover.id}_${captions.length}`,
        voiceoverId: voiceover.id,
        sceneId: voiceover.sceneId,
        startMs: absolute[0].startMs,
        endMs: absolute.at(-1).endMs,
        text,
        words: absolute,
        alignment,
      });
    }
  }
  return captions;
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
