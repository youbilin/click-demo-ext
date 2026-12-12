import { AUDIENCE_PROFILES, projectKey } from '../core/model.js';
import { parseNarrationMarkup } from '../core/captions.js';
import { auditBriefJargon } from './jargon.mjs';
import { captureKind } from './visual-plan.mjs';

const list = value => Array.isArray(value) ? value : [];
const text = value => typeof value === 'string' && value.trim().length > 0;
export const sizes = ['establishing', 'medium', 'close'];
export function checkBrief(brief, genre, project) {
  const issues = [];
  if (brief.schema !== 'clickvideo.brief/2' || !text(brief.topic)) issues.push('Provide a brief/2 topic.');
  if (brief.genreId !== genre.id || !genre.subStyles.includes(brief.subStyle)) issues.push('Choose a registered genre and subStyle: ' + genre.subStyles.join(', '));
  if (!AUDIENCE_PROFILES.includes(brief.audience)) issues.push('Unknown audience.');
  if (!Number.isFinite(brief.durationTargetSec) || brief.durationTargetSec <= 0 || brief.durationTargetSec > 1800) issues.push('durationTargetSec must be in (0, 1800].');
  if (brief.aspectRatio !== project.canvas.aspectRatio) issues.push('Brief aspectRatio must match the project.');
  if (genre.compliance && brief.sensitivity !== genre.compliance.sensitivity) issues.push('Required sensitivity: ' + genre.compliance.sensitivity);
  for (const key of ['mustInclude', 'mustAvoid']) if (!Array.isArray(brief[key]) || !brief[key].every(text)) issues.push('Expected a list of strings: ' + key);
  return issues;
}

export function checkFacts(ledger, gazetteer, brief) {
  const issues = [], ids = new Set(), places = new Set();
  const facts = list(ledger.facts);
  if (ledger.schema !== 'clickvideo.facts/1' || !facts.length) issues.push('Provide a non-empty facts/1 ledger.');
  if (gazetteer.schema !== 'clickvideo.gazetteer/1' || !Array.isArray(gazetteer.places)) issues.push('Invalid gazetteer/1.');
  for (const p of list(gazetteer.places)) {
    const [x, y] = list(p?.lonlat);
    if (!text(p?.id) || places.has(p.id) || p.verified === false || !Number.isFinite(x) || Math.abs(x) > 180 || !Number.isFinite(y) || Math.abs(y) > 90) {
      issues.push('Invalid, unverified or duplicate place: ' + p?.id);
    } else places.add(p.id);
  }
  for (const f of facts) {
    if (!text(f?.id) || ids.has(f.id) || !text(f.claim)) { issues.push('Each fact needs a unique id and claim.'); continue; }
    ids.add(f.id);
    const sources = list(f.sources).filter(s => text(s?.title) && text(s?.publisher) && /^https?:\/\/[^\s/]+/i.test(s.url));
    const unique = key => new Set(sources.map(s => s[key].trim().toLowerCase())).size;
    if (!sources.length || sources.length !== list(f.sources).length) issues.push(f.id + ': sources need title, publisher and URL.');
    if (f.confidence === 'high' && Math.min(unique('publisher'), unique('url')) < 2) issues.push(f.id + ': high confidence needs two independent sources.');
    if (!['high', 'medium', 'low'].includes(f.confidence)) issues.push(f.id + ': missing or invalid confidence.');
    if (f.places != null && !Array.isArray(f.places)) issues.push(f.id + ': places must be an array.');
    for (const place of list(f.places)) if (!places.has(place)) issues.push(f.id + ': missing place ' + place);
  }
  for (const topic of brief.mustInclude) {
    if (!facts.some(f => (text(f?.claim) && f.claim.includes(topic)) || list(f?.covers).includes(topic))) issues.push('Missing fact for ' + topic);
  }
  return issues;
}

export function checkScript(project, ledger, gazetteer, brief) {
  const issues = [], seen = new Set(), facts = new Map(ledger.facts.map(f => [f.id, f]));
  let count = 0, chars = 0, chinese = 0;
  for (const block of project.script.blocks) {
    const { cues, plainText } = parseNarrationMarkup(block.text);
    const refs = list(block.factRefs).map(id => facts.get(id));
    if (!plainText || !cues.length || seen.has(block.id) || new Set(cues.map(c => c.id)).size !== cues.length) issues.push(block.id + ': require narration, unique block id and unique [cue:id] markers.');
    seen.add(block.id);
    if (refs.includes(undefined)) issues.push(block.id + ': unknown factRefs.');
    const evidence = JSON.stringify(refs.filter(Boolean).map(f => [f.claim, f.date, f.value]));
    for (const token of plainText.match(/\d+(?:\.\d+)?/g) || []) {
      if (!evidence.match(/\d+(?:\.\d+)?/g)?.includes(token)) issues.push(block.id + ': missing numeric fact for ' + token);
    }
    for (const p of gazetteer.places) {
      const names = [p.names?.display, p.names?.historic, p.names?.modern, ...list(p.names?.aliases)];
      if (names.some(n => text(n) && plainText.includes(n)) && !refs.some(f => f?.places?.includes(p.id))) issues.push(block.id + ': missing fact for ' + p.id);
    }
    count += cues.length;
    chars += plainText.replace(/[\s\p{P}]/gu, '').length;
    chinese += (plainText.match(/\p{Script=Han}/gu) || []).length;
  }
  if (count * 4 < brief.durationTargetSec) issues.push('Need at least one cue per four seconds.');
  const rate = chars / brief.durationTargetSec;
  if (chinese > chars / 2 && (rate < 3.6 || rate > 4.6)) issues.push('Chinese narration must average 3.6–4.6 characters/s.');
  const audit = auditBriefJargon({ brief: project.brief, script: project.script });
  for (const hit of audit.jargonWarnings) issues.push(hit.message);
  return issues;
}

export function checkStoryboard(board, project, genre, ledger) {
  const issues = [], ids = new Set(), shots = list(board.shots);
  const blocks = new Map(project.script.blocks.map(b => [b.id, parseNarrationMarkup(b.text)]));
  const covered = new Set(), allowed = new Set(ledger.facts.filter(f => f.onScreenAllowed !== false).map(f => f.id));
  if (board.schema !== 'clickvideo.storyboard/1' || board.fps !== project.canvas.fps) issues.push('Expected storyboard/1 with project fps.');
  const sources = new Map(project.tracks.visual.map(s => [s.id, captureKind(s)]));
  const continuous = shot => sources.get(shot?.captureId) === 'continuous';
  const native = shots.length && shots.every(s => ['desktop','continuous'].includes(sources.get(s?.captureId)));
  if (!native && sizes.some(size => !shots.some(s => s?.shotSize === size))) issues.push('Include establishing, medium and close shots.');
  for (const [i, shot] of shots.entries()) {
    const id = shot?.id, block = blocks.get(shot?.blockId);
    if (!projectKey(id) || ids.has(id) || !block || !Number.isInteger(shot.durationMs) || shot.durationMs <= 0) {
      issues.push('Invalid shot id, blockId or durationMs at index ' + i); continue;
    }
    ids.add(id);
    if (!text(shot.shotSize) || (i >= 2 && shots[i-1]?.shotSize === shot.shotSize && shots[i-2]?.shotSize === shot.shotSize)) issues.push(id + ': vary the shot size.');
    const camera = list(shot.camera), actions = list(shot.actions), labels = list(shot.onScreenText);
    if (camera.some(k => !genre.shotGrammar.cameraOps.includes(k?.op))) issues.push(id + ': unsupported camera op.');
    if (!continuous(shot) && !camera.some(k => k?.op && k.op !== 'hold') && !actions.some(a => /^(route\.play|move|follow|travel|pan)$/.test(a?.do))) issues.push(id + ': missing camera or subject movement.');
    if (i < shots.length - 1 && !genre.shotGrammar.transitions.includes(shot.transitionOut?.type || 'cut')) issues.push(id + ': disallowed transition.');
    const times = [0, shot.durationMs];
    for (const event of [...camera, ...actions, ...labels]) {
      const cue = block.cues.find(c => c.id === event?.cue);
      if (event?.cue && !cue) issues.push(id + ': unknown cue ' + event.cue);
      if (cue && !labels.includes(event)) covered.add(shot.blockId + ':' + cue.id);
      const at = event?.at ?? event?.atMs ?? (cue && shot.durationMs * cue.charOffset / Math.max(1, block.plainText.length));
      if (at == null && labels.includes(event)) continue;
      if (!Number.isFinite(at) || at < 0 || at > shot.durationMs) issues.push(id + ': invalid beat time.');
      else times.push(at);
    }
    times.sort((a,b) => a-b);
    if (!continuous(shot) && times.some((t,j) => t - times[j-1] > 3000)) issues.push(id + ': beat gap exceeds 3000ms.');
    for (const label of labels) {
      if (!text(label?.text) || [...label.text].length > genre.text.maxCharsPerLabel) issues.push(id + ': invalid label length.');
      if ((label?.factRef || /\d/.test(label?.text)) && !allowed.has(label?.factRef)) issues.push(id + ': missing or prohibited label factRef.');
    }
  }
  for (const [id, block] of blocks) for (const cue of block.cues) if (!covered.has(id + ':' + cue.id)) issues.push('Uncovered cue: ' + id + ':' + cue.id);
  return issues;
}

export function checkSceneSource(source, genre) {
  const issues = [];
  for (const api of genre.bans.api) if (new RegExp('\\b' + api + '\\b').test(source)) issues.push('GENRE-001: ' + api);
  if (genre.id !== 'history-documentary') return issues;
  if (/\bshadowBlur\b[\s'"\]]*=(?!=)\s*(?!0(?:\.0+)?\s*[;,}])\S|backdrop-filter\s*:\s*blur/i.test(source)) issues.push('GENRE-001: blur');
  const coordinates = source.split('\n').filter(line => !line.includes('// @screen-space')).join('\n');
  if ((coordinates.match(/\[\s*-?\d+(?:\.\d+)?\s*,\s*-?\d+(?:\.\d+)?\s*\]/g) || []).length >= 3) issues.push('CARTO-001: hardcoded coordinates');
  return issues;
}

// Until the pixel probes land, only accept complete, build-bound external QA reports.
export const requiredMetrics = [
  'M-TXT-01','M-TXT-02','M-TXT-03','M-TXT-04','M-TXT-06','M-TXT-07','M-PAL-01','M-PAL-02',
  'M-MOT-01','M-MOT-02','M-MOT-03','M-MOT-05','M-MOT-07','M-AUD-01','M-AUD-02','M-AUD-03',
];
export function checkReport(report, buildHash, project) {
  const metrics = list(report.metrics), issues = [];
  if (report.schema !== 'clickvideo.qa.report/1' || report.projectId !== project.projectId || report.genreId !== project.production.genreId || report.buildHash !== buildHash) issues.push('QA report does not match this project and G6 build.');
  if (report.passed !== true || report.summary?.blockers !== 0) issues.push('QA report is not passing.');
  for (const id of requiredMetrics) if (!metrics.some(m => m?.id === id && m.level === 'blocker' && m.passed === true)) issues.push('Missing passing blocker: ' + id);
  for (const m of metrics) {
    const explained = m?.level === 'warn' && !requiredMetrics.includes(m.id) && text(m.reason);
    if (!text(m?.id) || (m.passed !== true && !explained)) issues.push('Unresolved metric: ' + m?.id);
  }
  return issues;
}

export function checkColdRead(report, qaHash) {
  const weights = [10, 15, 15, 15, 10, 10, 10, 5, 5, 5];
  const scores = list(report.scores);
  if (report.qaHash !== qaHash || !text(report.reviewer) || scores.length !== weights.length || scores.some(s => !Number.isFinite(s) || s < 6 || s > 10)) return ['Provide current qaHash, independent reviewer and ten scores in [6,10].'];
  const score = scores.reduce((total, s, i) => total + weights[i] * s, 0) / 10;
  return score >= 80 ? [] : ['Cold read score ' + score + ' is below 80.'];
}
