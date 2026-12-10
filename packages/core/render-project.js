import { createProject } from './model.js';

/** The editor, Stage and exporter share the same virtual title-card projection. */
export function renderProjectWithCards(input) {
  const project = createProject(input), director = project.director || {}, introMs = director.intro?.enabled ? director.intro.durationMs || 1800 : 0;
  if (introMs) project.tracks.visual.unshift({ id: 'cv_virtual_intro', type: 'code-scene', virtualSkill: 'hero-title', durationMs: introMs,
    props: { title: director.intro.title || project.title, subtitle: director.intro.subtitle || '', badge: director.intro.badge || '' } });
  if (director.outro?.enabled) project.tracks.visual.push({ id: 'cv_virtual_outro', type: 'code-scene', virtualSkill: 'outro-cta', durationMs: director.outro.durationMs || 2200,
    props: { title: director.outro.title || project.title, subtitle: director.outro.subtitle || '', url: director.outro.ctaUrl || '' } });
  for (const voice of project.tracks.audio.voiceovers) voice.startMs = (voice.startMs || 0) + introMs;
  for (const cue of project.tracks.captions) { cue.startMs += introMs; cue.endMs += introMs; for (const word of cue.words || []) { word.startMs += introMs; word.endMs += introMs; } }
  for (const camera of project.tracks.camera) { camera.startMs += introMs; camera.endMs += introMs; for (const frame of camera.keyframes) frame.timeMs += introMs; }
  for (const track of project.tracks.webcam) { track.startMs += introMs; track.endMs += introMs; }
  if (introMs && director.timelineCuts) project.director.timelineCuts = director.timelineCuts.map((cut) => ({ ...cut, startMs: cut.startMs + introMs, endMs: cut.endMs + introMs }));
  return createProject(project);
}
