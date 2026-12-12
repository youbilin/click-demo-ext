import { stepFrameAssets } from '../core/frame-assets.js';

export const visualModes = ['capture', 'mixed', 'illustration'];
export const captureKinds = ['desktop', 'continuous', 'browser'];
export function captureKind(scene) {
  if (scene?.type === 'video-clip' && text(scene.eventsSrc)) return 'continuous';
  if (scene?.type !== 'capture-step') return null;
  return scene.source === 'desktop' || scene.desktop ? 'desktop' : 'browser';
}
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
  const kinds = capture && Array.isArray(brief.purposes) ? brief.purposes.filter(k => captureKinds.includes(k)) : [];
  const browser = capture && (!kinds.length || kinds.includes('browser'));
  return { questions, suggestedMode: genre === 'product-demo' ? 'capture' : genre === 'tech-explainer' ? 'mixed' : 'illustration',
    desktopModes: capture ? kinds.filter(k => k !== 'browser').map(k => k === 'desktop' ? 'steps' : 'video') : [],
    captureTools: [
      ...(kinds.some(k => k !== 'browser') ? ['desktop_recording'] : []),
      ...(browser ? ['record_browser_step', 'auto_record_web_flow'] : []),
      ...(browser || kinds.includes('desktop') ? ['get_step_screenshot'] : []),
    ] };
}

export function captureInventory(project) {
  return project.tracks.visual.filter(captureKind).map(s => {
    const kind = captureKind(s);
    const clip = kind === 'continuous';
    return { sceneId: s.id, kind, durationMs: clip ? s.durationMs : s.durationMs + (s.holdMs ?? 1400),
      status: clip ? (text(s.src) ? 'ready' : 'missing') : s.captureStatus,
      ...(s.desktop?.captureMode ? { scope: s.desktop.captureMode } : {}) };
  });
}

export function checkVisualPlan(board, brief, project) {
  const issues = [], used = new Set(), covered = new Set();
  const goals = brief.captureGoals || [];
  const captures = new Map(captureInventory(project).map(s => [s.sceneId, s]));
  const required = (brief.purposes || []).filter(k => captureKinds.includes(k));
  const kinds = new Set();
  let animated = 0;
  for (const shot of board.shots || []) {
    if (!shot) continue;
    if (shot.captureId == null && shot.captureGoal == null) {
      if (captureKinds.includes(shot.kind)) issues.push(shot.id + ': missing capture binding.');
      animated++;
      if (brief.visualMode === 'capture') issues.push(shot.id + ': capture-only requires captureId and captureGoal.');
      continue;
    }
    const scene = captures.get(shot.captureId);
    // Several consecutive captures may demonstrate the same result.
    const index = covered.has(shot.captureGoal) ? covered.size - 1 : covered.size;
    const step = brief.workflow?.[index];
    if (brief.workflow && (step?.kind !== scene?.kind || step?.result !== shot.captureGoal)) {
      issues.push(shot.id + ': workflow source or order mismatch.');
    }
    if (scene) {
      kinds.add(scene.kind);
      if ((shot.kind && shot.kind !== scene.kind) || (required.length && !required.includes(scene.kind))) issues.push(shot.id + ': capture source mismatch.');
    }
    if (!goals.includes(shot.captureGoal) || !['capture','mixed'].includes(brief.visualMode)) issues.push(shot.id + ': unplanned captureGoal.');
    if (!scene || scene.status !== 'ready' || used.has(scene.sceneId)) issues.push(shot.id + ': bind a unique ready captureId from gate_status.captures.');
    else if (scene.durationMs !== shot.durationMs) issues.push(shot.id + ': expected capture durationMs ' + scene.durationMs + ' including hold.');
    used.add(shot.captureId);
    covered.add(shot.captureGoal);
  }
  for (const goal of goals) if (!covered.has(goal)) issues.push('Missing capture for: ' + goal);
  for (const kind of required) if (!kinds.has(kind)) issues.push('Missing required capture source: ' + kind);
  if (brief.visualMode === 'mixed' && !animated) issues.push('Mixed requires an explanatory code scene.');
  return issues;
}

export function frameInputs(scene) {
  return stepFrameAssets(scene).filter(a => a.role === 'before' || a.src || a.role === 'micro');
}
