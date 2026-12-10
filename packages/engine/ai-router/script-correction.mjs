import { scriptWords } from '../../core/captions.js';

const letters = (text) => Array.from(String(text).normalize('NFKC').toLowerCase()).filter((c) => /[\p{L}\p{N}]/u.test(c));
/** Character edit alignment handles split English brands and Chinese word boundaries. */
export function correctScriptWords(text, recognized) {
  const tokens = scriptWords(text), expected = [], observed = [];
  tokens.forEach((token, wordIndex) => letters(token).forEach((value) => expected.push({ value, wordIndex })));
  recognized.forEach((word, wordIndex) => letters(word.word).forEach((value, index, chars) => observed.push({
    value, wordIndex, startMs: word.startMs + index / chars.length * (word.endMs - word.startMs),
    endMs: word.startMs + (index + 1) / chars.length * (word.endMs - word.startMs),
  })));
  if (!expected.length || !observed.length) return { words: recognized, confidence: 0, corrections: [], missingScriptTokens: tokens };
  if (expected.length * observed.length > 12000000) throw new Error('Split long narration into scene blocks before script correction.');
  const columns = observed.length + 1, table = new Uint16Array((expected.length + 1) * columns);
  for (let j = 0; j < columns; j++) table[j] = j;
  for (let i = 1; i <= expected.length; i++) {
    table[i * columns] = i;
    for (let j = 1; j < columns; j++) table[i * columns + j] = Math.min(
      table[(i - 1) * columns + j - 1] + (expected[i - 1].value === observed[j - 1].value ? 0 : 1),
      table[(i - 1) * columns + j] + 1, table[i * columns + j - 1] + 1);
  }
  const confidence = Math.max(0, 1 - table.at(-1) / Math.max(expected.length, observed.length));
  const matches = new Map(); let i = expected.length, j = observed.length;
  while (i || j) {
    const current = table[i * columns + j];
    if (i && j && current === table[(i - 1) * columns + j - 1] + (expected[i - 1].value === observed[j - 1].value ? 0 : 1)) {
      const index = expected[i - 1].wordIndex, match = matches.get(index) || []; match.push(observed[j - 1]); matches.set(index, match); i--; j--;
    } else if (j && current === table[i * columns + j - 1] + 1) j--;
    else i--;
  }
  // Large departures remain visible for review, instead of inserting unspoken text.
  if (confidence < .65) return { words: recognized, confidence, corrections: [], missingScriptTokens: tokens, reviewRequired: true };
  const covered = new Set(), corrected = [], corrections = [], missingScriptTokens = [];
  tokens.forEach((word, index) => {
    const span = matches.get(index); if (!span?.length) { missingScriptTokens.push(word); return; }
    span.forEach((char) => covered.add(char.wordIndex));
    const startMs = Math.min(...span.map((char) => char.startMs)), endMs = Math.max(...span.map((char) => char.endMs));
    const from = [...new Set(span.map((char) => char.wordIndex))].sort((a, b) => a - b).map((i) => recognized[i].word).join(' ');
    if (from !== word) corrections.push({ from, to: word, startMs, endMs });
    corrected.push({ word, startMs: Math.round(startMs), endMs: Math.round(endMs), corrected: from !== word });
  });
  for (const [index, word] of recognized.entries()) if (!covered.has(index)) corrected.push({ ...word, extraSpeech: true });
  return { words: corrected.sort((a, b) => a.startMs - b.startMs), confidence, corrections, missingScriptTokens, reviewRequired: missingScriptTokens.length > 0 };
}

/** Conservative adjacent phrase repeats are suggestions until explicitly applied. */
export function detectRetakes(words) {
  const keys = words.map((word) => letters(word.word).join('')), candidates = [];
  for (let start = 0; start < words.length; start++) {
    for (let length = Math.min(24, Math.floor((words.length - start) / 2)); length >= 2; length--) {
      const first = keys.slice(start, start + length).join(''), second = keys.slice(start + length, start + length * 2).join('');
      if (first.length < 8 || first !== second || words[start + length].startMs - words[start + length - 1].endMs > 2500) continue;
      const item = { startMs: words[start].startMs, endMs: words[start + length].startMs, reason: 'retake',
        text: words.slice(start, start + length).map((word) => word.word).join(' '), confidence: .9 };
      if (item.endMs > item.startMs) candidates.push(item);
      start += length * 2 - 1; break;
    }
  }
  return candidates;
}
