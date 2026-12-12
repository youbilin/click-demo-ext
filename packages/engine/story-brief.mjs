import { AUDIENCE_PROFILES, createProject, normalizeBrief } from '../core/model.js';
import { readProject, writeProject } from './workspace.mjs';
import { auditBriefJargon } from './jargon.mjs';
import { previewBrief, submitGateArtifact } from './production.mjs';
export { auditBriefJargon, JARGON_ANALOGY_DICT } from './jargon.mjs';

/**
 * Persists and validates Checkpoint 0 Story Brief on a project workspace.
 */
export function planStoryBrief(projectPath, briefInput = {}, options = {}) {
  const { project, projectDir } = readProject(projectPath);
  if (options.expectedRevision !== undefined && options.expectedRevision !== project.revision) {
    throw new Error('The project changed. Reload before planning the story brief.');
  }
  if (briefInput.audience && !AUDIENCE_PROFILES.includes(briefInput.audience)) {
    throw new Error(`audience must be one of ${AUDIENCE_PROFILES.join(', ')}.`);
  }
  const merged = normalizeBrief({ ...(project.brief || {}), ...briefInput });
  if (briefInput.previewOnly) {
    if (project.production.mode === 'legacy') throw new Error('Brief preview requires a v6 project.');
    return previewBrief(project, { ...merged, ...briefInput });
  }
  if (project.production.mode !== 'legacy') {
    return submitGateArtifact(projectDir, { ...options, expectedRevision: project.revision, gate: 'G0', artifact: { ...merged, ...briefInput } }).then(result => {
      const saved = readProject(projectDir).project;
      return { ...result, brief: saved.brief, jargonAudit: auditBriefJargon(saved) };
    });
  }
  project.brief = merged;
  const saved = writeProject(projectDir, createProject(project), {
    expectedRevision: project.revision,
    updatedBy: options.updatedBy || 'story-brief',
  });
  const audit = auditBriefJargon(saved);
  return {
    ok: true,
    projectId: saved.projectId,
    revision: saved.revision,
    brief: saved.brief,
    jargonAudit: audit,
  };
}
