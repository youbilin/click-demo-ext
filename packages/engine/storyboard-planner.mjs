import { parseNarrationMarkup } from '../core/captions.js';
import { checkFacts, checkScript, checkStoryboard, sizes } from './production-checks.mjs';
import { planSources } from './production-planner.mjs';
import { captureKinds, checkVisualPlan } from './visual-plan.mjs';

function draft(inputs, bindings, materials, issues) {
  const { project, status, brief } = inputs;
  const blocks = project.script.blocks;
  const captures = new Map(status.captures.map(c => [c.sceneId, c]));
  const assignments = new Map(), used = new Set();
  const illustrations = materials.filter(m => m.sceneType === 'code-scene').map(m => m.kind);
  for (const b of bindings) {
    const capture = captures.get(b.captureId);
    if (!blocks.some(block => block.id === b.blockId) || assignments.has(b.blockId)) issues.push(`Unknown or repeated block: ${b.blockId}`);
    if (b.kind && !captureKinds.includes(b.kind)) {
      if (!illustrations.includes(b.kind) || b.captureId || b.captureGoal) issues.push(`${b.blockId}: incompatible source.`);
    } else {
      if (b.kind && b.kind !== capture?.kind) issues.push(`${b.blockId}: capture source mismatch.`);
      if (capture?.status !== 'ready' || used.has(b.captureId)) issues.push(`${b.blockId}: bind a unique ready captureId.`);
      if (!brief.captureGoals?.includes(b.captureGoal)) issues.push(`${b.blockId}: unknown captureGoal.`);
      used.add(b.captureId);
    }
    assignments.set(b.blockId, { ...b, capture });
  }
  for (const goal of brief.captureGoals || []) {
    if (!bindings.some(b => b.captureGoal === goal)) issues.push(`Missing capture for: ${goal}`);
  }
  const rows = blocks.map(block => {
    const binding = assignments.get(block.id);
    const { plainText, cues } = parseNarrationMarkup(block.text);
    if (!binding && illustrations.length !== 1) issues.push(`${block.id}: select a material with bindings.`);
    return { block, binding, plainText, cues, weight: Math.max(1, plainText.replace(/\s/g, '').length) };
  });
  if (issues.length || !rows.length) return null;
  const flexible = rows.filter(r => !r.binding?.capture);
  const budget = Math.round(brief.durationTargetSec * 1000) - rows.reduce((sum, r) => sum + (r.binding?.capture?.durationMs ?? 0), 0);
  if (budget < flexible.length) { issues.push('Captures exceed duration budget. Revise timing or scope.'); return null; }
  const weight = flexible.reduce((sum, r) => sum + r.weight, 0);
  let cumulative = 0, allocated = 0;
  const shots = rows.map(({ block, binding, plainText, cues, weight: length }, index) => {
    const capture = binding?.capture;
    let durationMs = capture?.durationMs;
    if (!capture) {
      cumulative += length;
      const end = Math.round((budget - flexible.length) * cumulative / weight);
      durationMs = 1 + end - allocated;
      allocated = end;
    }
    const shotSize = sizes[index % sizes.length];
    const op = capture?.kind === 'continuous' ? 'hold' : capture ? 'follow' : shotSize === 'close' ? 'pushIn' : 'pan';
    const camera = cues.map(c => ({ cue: c.id, at: Math.round(durationMs * c.charOffset / Math.max(1, plainText.length)), op }));
    const purpose = binding?.purpose || binding?.captureGoal || plainText.slice(0, 120);
    return { id: `s${index}`, blockId: block.id, purpose, shotSize, durationMs, camera,
      kind: capture?.kind ?? binding?.kind ?? illustrations[0],
      ...(capture ? { captureId: capture.sceneId, captureGoal: binding.captureGoal } : {}) };
  });
  return { schema: 'clickvideo.storyboard/1', fps: project.canvas.fps, shots };
}

function review(inputs, board, materials, issues) {
  const { project, status, brief, ledger, genre } = inputs;
  const shots = board?.shots ?? [];
  const warnings = [], manual = ['核对画面与旁白语义、证据来源及授权，检查可读性和脱敏。',
    `结果是否清晰可见：${brief.outcome || brief.keyQuestion || brief.topic}？`];
  if (board) {
    issues.push(...checkStoryboard(board, project, genre, ledger), ...checkVisualPlan(board, brief, project));
    const order = shots.filter(s => s.captureId).map(s => s.captureId);
    if (JSON.stringify(order) !== JSON.stringify(status.captures.map(c => c.sceneId))) issues.push('Capture order or count differs from timeline.');
    const total = shots.reduce((n, s) => n + (Number.isInteger(s.durationMs) ? s.durationMs : 0), 0);
    if (Math.abs(total - brief.durationTargetSec * 1000) > 200) issues.push(`Duration: ${total}ms vs target ${brief.durationTargetSec * 1000}ms.`);
    const seen = new Set();
    for (const s of shots) {
      const signature = JSON.stringify([s.blockId, s.captureId, s.purpose, s.camera, s.actions]);
      if (seen.has(signature)) warnings.push(`${s.id}: repeated shot.`);
      seen.add(signature);
      if (s.durationMs < 500) warnings.push(`${s.id}: check reading time.`);
      if (!s.captureId && s.kind && !materials.some(m => m.kind === s.kind && m.sceneType === 'code-scene')) issues.push(`${s.id}: unplanned source.`);
    }
  }
  const coverage = brief.mustInclude.map(topic => {
    const ids = ledger?.facts.filter(f => f.claim.includes(topic) || f.covers?.includes(topic)).map(f => f.id) || [];
    const blocks = project.script.blocks.filter(b => b.factRefs?.some(id => ids.includes(id))).map(b => b.id);
    const shotIds = shots.filter(s => blocks.includes(s.blockId)).map(s => s.id);
    if (!shotIds.length) issues.push(`Missing fact → script → shot for: ${topic}`);
    return { topic, factIds: ids, blockIds: blocks, shotIds };
  });
  for (const phrase of brief.mustAvoid) {
    if (project.script.blocks.some(b => b.text.includes(phrase))) warnings.push(`Check excluded phrase: ${phrase}`);
    manual.push(`确认未涉及：${phrase}`);
  }
  for (const m of materials) {
    const matches = shots.filter(s => captureKinds.includes(m.kind)
      ? status.captures.some(c => c.sceneId === s.captureId && c.kind === m.kind) && (!m.goal || s.captureGoal === m.goal)
      : !s.captureId && s.kind === m.kind);
    m.shotIds = matches.map(s => s.id);
    if (!matches.length && board && brief.purposes?.includes(m.kind)) issues.push(`Missing planned source: ${m.kind}`);
    if (matches.length) m.status = 'planned-not-verified';
    if (m.goal) manual.push(`检查真实帧 ${m.shotIds.join(', ')} 是否展示：${m.goal}`);
  }
  return { issues: [...new Set(issues)], warnings, coverage, manual };
}

export function planStoryboard(inputs, { bindings, storyboard }) {
  const { status, project, brief, ledger, gazetteer } = inputs;
  const result = { schema: 'clickvideo.plan/1', revision: status.revision, next: status.next, captures: status.captures };
  if (!brief) return { ...result, questions: ['Review and approve G0 first.'] };
  const materials = planSources(brief, brief.purposes ?? status.captures.map(c => c.kind)), issues = [];
  if (!ledger) issues.push('Complete G1 first.');
  else issues.push(...checkFacts(ledger, gazetteer, brief), ...checkScript(project, ledger, gazetteer, brief));
  if (status.gates.G2.status !== 'approved') issues.push('Review and approve G2 before drafting.');
  if (storyboard && bindings) throw new Error('Choose either storyboard review or bindings.');
  const board = issues.length ? null : storyboard ?? (bindings ? null : inputs.savedBoard) ?? draft(inputs, bindings || [], materials, issues);
  const reviewResult = review(inputs, board, materials, issues);
  return { ...result, brief, materials, storyboard: board, review: reviewResult,
    blocks: project.script.blocks.map(b => ({ blockId: b.id, cues: parseNarrationMarkup(b.text).cues.map(c => c.id) })) };
}
