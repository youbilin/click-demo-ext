import { stepFrameAssets } from '../core/frame-assets.js';

export const visualModes = ['capture', 'mixed', 'illustration'];
const text = value => typeof value === 'string' && value.trim().length > 0;
const isDemo = genre => ['product-demo', 'tech-explainer'].includes(genre);

// Goals describe observable outcomes, not guessed URLs, credentials or selectors.
export function planVisuals(brief, genre) {
  const questions = [];
  const { visualMode, captureGoals = [] } = brief;
  if (isDemo(genre) && !text(brief.keyQuestion)) questions.push('keyQuestion: 观众看完要能做什么，或回答哪个问题？');
  if ((isDemo(genre) || visualMode != null) && !visualModes.includes(visualMode)) {
    questions.push('visualMode: 展示实操、实操配讲解，还是只做原理动画？');
  }
  const capture = visualMode === 'capture' || visualMode === 'mixed';
  if (!Array.isArray(captureGoals) || !captureGoals.every(text) || new Set(captureGoals.map(s => s.trim())).size !== captureGoals.length) {
    questions.push('captureGoals: provide distinct, non-empty descriptions.');
  } else if (capture && !captureGoals.length) {
    questions.push('captureGoals: 必须看到哪些真实操作和结果？确认可访问的页面或已有素材。');
  } else if (!capture && captureGoals.length) {
    questions.push('captureGoals: choose capture or mixed to require recorded material.');
  }
  return { questions, suggestedMode: genre === 'product-demo' ? 'capture' : genre === 'tech-explainer' ? 'mixed' : 'illustration',
    captureTools: capture ? ['record_browser_step', 'auto_record_web_flow', 'get_step_screenshot'] : [] };
}

export function captureInventory(project) {
  return project.tracks.visual.filter(s => s.type === 'capture-step').map(s => ({
    sceneId: s.id, durationMs: s.durationMs + (s.holdMs ?? 1400), status: s.captureStatus,
  }));
}

export function checkVisualPlan(board, brief, project) {
  const issues = [], used = new Set(), covered = new Set();
  const goals = brief.captureGoals || [];
  const captures = new Map(captureInventory(project).map(s => [s.sceneId, s]));
  let animated = 0;
  for (const shot of board.shots || []) {
    if (!shot) continue;
    if (shot.captureId == null && shot.captureGoal == null) {
      animated++;
      if (brief.visualMode === 'capture') issues.push(shot.id + ': capture-only requires captureId and captureGoal.');
      continue;
    }
    const scene = captures.get(shot.captureId);
    if (!goals.includes(shot.captureGoal) || !['capture','mixed'].includes(brief.visualMode)) issues.push(shot.id + ': unplanned captureGoal.');
    if (!scene || scene.status !== 'ready' || used.has(scene.sceneId)) issues.push(shot.id + ': bind a unique ready captureId from gate_status.captures.');
    else if (scene.durationMs !== shot.durationMs) issues.push(shot.id + ': expected capture durationMs ' + scene.durationMs + ' including hold.');
    used.add(shot.captureId);
    covered.add(shot.captureGoal);
  }
  for (const goal of goals) if (!covered.has(goal)) issues.push('Missing capture for: ' + goal);
  if (brief.visualMode === 'mixed' && !animated) issues.push('Mixed requires an explanatory code scene.');
  return issues;
}

export function frameInputs(scene) {
  return stepFrameAssets(scene).filter(a => a.role === 'before' || a.src || a.role === 'micro');
}
