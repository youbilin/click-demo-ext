import { createProject as normalize, updateStep as patchStep } from '../../core/model.js';
import { buildTimeline as build, planCameraTrack as plan } from '../../core/motion-engine.js';
import { normalizeDirector as normalizeStyle, resolveAspectViewport as ratioViewport } from '../../core/director.js';
import { renderProjectWithCards } from '../../core/render-project.js';
import { outputTimeForSource, sourceTimeForOutput } from '../../core/time-edits.js';
import type { Project } from './types';
export const normalizeProject = normalize as unknown as (input: any) => Project;
export const updateStep = patchStep as unknown as (project: Project, id: string, patch: any) => { session: Project };
export const normalizeDirector = normalizeStyle as (input: any) => any;
export const resolveAspectViewport = ratioViewport as (ratio: string, viewport?: any, maxSide?: number) => { width: number; height: number };
export const buildTimeline = build as (project: any) => any;
export const planCameraTrack = plan as (scenes: any[], policy?: any, manual?: any[]) => any[];
export function editorTimeline(project: Project) { return buildTimeline(renderProjectWithCards(project as any)); }
export { outputTimeForSource, sourceTimeForOutput };
export const sceneLabel = (scene: any) => scene.label || scene.props?.title || scene.props?.name || scene.skillId || (scene.type === 'video-clip' ? '录像片段' : scene.type === 'code-scene' ? '代码场景' : '录制步骤');
export function formatTime(ms: number, precise = false) { const seconds = Math.max(0, ms) / 1000; return `${Math.floor(seconds / 60).toString().padStart(2, '0')}:${Math.floor(seconds % 60).toString().padStart(2, '0')}${precise ? `.${Math.floor(ms % 1000 / 10).toString().padStart(2, '0')}` : ''}`; }
