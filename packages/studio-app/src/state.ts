import { useSyncExternalStore } from 'react';
import { api } from './api';
import { normalizeProject, editorTimeline } from './core';
import type { Project, ProjectRow, Selection, VisualSkill, StyleSkill, BgmTrack, BridgeEvent, RenderJob } from './types';
type View = 'hub' | 'editor' | 'article' | 'cover' | 'dubbing';
interface EditorState { project: Project | null; projects: ProjectRow[]; skills: VisualSkill[]; styles: StyleSkill[]; bgmTracks: BgmTrack[]; presets: any; selection: Selection; view: View; tab: 'script' | 'scenes' | 'media';
  connected: boolean; online: boolean; busy: number; error: string; notice: string; undoCount: number; redoCount: number; jobs: RenderJob[]; activity: BridgeEvent[]; settings: boolean; theme: string; dubbingMode: string }
let snapshot: EditorState = { project: null, projects: [], skills: [], styles: [], bgmTracks: [], presets: null, selection: null, view: 'hub', tab: 'script', connected: false, online: false, busy: 0, error: '', notice: '',
  undoCount: 0, redoCount: 0, jobs: [], activity: [], settings: false, theme: localStorage.getItem('clickvideo.theme.v2') || 'dark', dubbingMode: 'scene-by-scene' };
const listeners = new Set<() => void>(), transportListeners = new Set<() => void>();
let transport = { timeMs: 0, playing: false }, undoStack: Project[] = [], redoStack: Project[] = [], mutation = Promise.resolve(), stopEvents: (() => void) | null = null, stopNative: (() => void) | null = null, openSequence = 0;
let durationProject: Project | null = null, durationMs = 0;
function projectDuration() { if (durationProject !== snapshot.project) { durationProject = snapshot.project; durationMs = durationProject ? editorTimeline(durationProject).totalMs : 0; } return durationMs; }
const emit = () => listeners.forEach((listener) => listener());
function set(patch: Partial<EditorState>) { snapshot = { ...snapshot, ...patch }; emit(); }
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export function useStore<T>(selector: (state: EditorState) => T): T { return useSyncExternalStore(subscribe, () => selector(snapshot)); }
export function useTransport() { return useSyncExternalStore((listener) => { transportListeners.add(listener); return () => { transportListeners.delete(listener); }; }, () => transport); }
function saveHistory(project: Project) { undoStack.push(structuredClone(project)); if (undoStack.length > 100) undoStack.shift(); redoStack = []; }
async function refreshProject(id: string, recordUndo = true) {
  const { project } = await api.project(id); if (snapshot.project?.projectId !== id) return;
  if (project.revision <= snapshot.project.revision) return;
  if (recordUndo) saveHistory(snapshot.project);
  set({ project, undoCount: undoStack.length, redoCount: redoStack.length, notice: project.updatedBy === 'mcp' ? 'Agent 已更新工程，可撤销这次修改' : snapshot.notice });
}
async function eventReceived(event: BridgeEvent) {
  if (event.type === 'render.failed' && event.error) set({ error: event.error });
  if (event.type === 'mcp.activity') set({ activity: [event, ...snapshot.activity].slice(0, 20) });
  if (event.type === 'project.open') { await studio.open(event.projectId!); await studio.refreshProjects(); }
  if (event.type === 'project.updated') {
    if (!snapshot.busy && snapshot.project?.projectId === event.projectId) await refreshProject(event.projectId!);
    await studio.refreshProjects();
  }
  if (event.type === 'teleprompter.launch') {
    if (snapshot.project?.projectId !== event.projectId) await studio.open(event.projectId!);
    set({ view: 'dubbing', dubbingMode: event.mode || 'scene-by-scene', selection: event.blockId ? { track: 'visual', id: snapshot.project?.script.blocks.find((block) => block.id === event.blockId)?.sceneId || '' } : snapshot.selection });
  }
  if (event.type === 'assets.updated') {
    const [skills, styles, bgm] = await Promise.all([
      api.skills().catch(() => ({ skills: snapshot.skills })),
      api.styles().catch(() => ({ styles: snapshot.styles })),
      api.bgmTracks().catch(() => ({ tracks: snapshot.bgmTracks })),
    ]);
    set({ skills: skills.skills, styles: styles.styles, bgmTracks: bgm.tracks, notice: '本地资产库已热更新' });
  }
  if (event.type.startsWith('render.') || event.type === 'tts.ready') { set({ jobs: (await api.jobs()).jobs }); if (event.type === 'render.completed' || event.type === 'tts.ready') { if (snapshot.project?.projectId === event.projectId) await refreshProject(event.projectId!); } }
}
async function runMutation(change: (project: Project) => Project | Promise<Project>, action?: { tool: string; args: any }, remote?: (project: Project) => Promise<Project>) {
  const current = snapshot.project; if (!current) return;
  set({ busy: snapshot.busy + 1, error: '' });
  try {
    let project: Project;
    if (remote) project = await remote(structuredClone(current));
    else if (action) { await api.action(current.projectId, current.revision, action.tool, action.args); project = (await api.project(current.projectId)).project; }
    else project = (await api.patch(normalizeProject(await change(structuredClone(current))), current.revision)).project;
    if (snapshot.project?.projectId === current.projectId) { saveHistory(current); set({ project, undoCount: undoStack.length, redoCount: 0, notice: '修改已保存' }); }
  } catch (error) { set({ error: (error as Error).message }); await refreshProject(current.projectId).catch(() => {}); }
  finally { set({ busy: Math.max(0, snapshot.busy - 1) }); await refreshProject(current.projectId).catch(() => {}); }
}
export const studio = {
  get state() { return snapshot; }, get transport() { return transport; },
  set, error(error: unknown) { set({ error: error instanceof Error ? error.message : String(error) }); },
  seek(timeMs: number) { const duration = projectDuration(); transport = { ...transport, timeMs: Math.max(0, Math.min(Math.max(0, duration - .001), timeMs)) }; transportListeners.forEach((listener) => listener()); },
  play(playing = !transport.playing) { transport = { ...transport, playing }; transportListeners.forEach((listener) => listener()); },
  async initialize() {
    const hash = new URLSearchParams(location.hash.slice(1)); const proof = hash.get('pair'); if (proof) { history.replaceState(null, '', location.pathname + location.search); await api.pair(proof); }
    if (!await api.connect()) return;
    const [projects, skills, styles, bgm, presets, jobs] = await Promise.all([
      api.projects(),
      api.skills(),
      api.styles().catch(() => ({ styles: [] })),
      api.bgmTracks().catch(() => ({ tracks: [] })),
      api.presets(),
      api.jobs(),
    ]);
    set({ connected: true, projects: projects.projects, skills: skills.skills, styles: styles.styles, bgmTracks: bgm.tracks, presets, jobs: jobs.jobs }); stopEvents?.(); stopEvents = await api.subscribe((event) => { eventReceived(event).catch(studio.error); }, (online) => set({ online }));
    stopNative?.(); if (window.__TAURI__) stopNative = await window.__TAURI__.event.listen('clickvideo://engine-event', (event) => { eventReceived(event.payload).catch(studio.error); });
  },
  async refreshProjects() { set({ projects: (await api.projects()).projects }); },
  async open(id: string) { const sequence = ++openSequence; await mutation; const { project } = await api.project(id); if (sequence !== openSequence) return; undoStack = []; redoStack = []; studio.play(false); set({ project, selection: null, view: 'editor', undoCount: 0, redoCount: 0, notice: '', error: '' }); studio.seek(0); },
  async create(title = '未命名视频') { const { project } = await api.create(title); await studio.refreshProjects(); await studio.open(project.projectId); },
  edit(change: (project: Project) => Project | Promise<Project>) { mutation = mutation.then(() => runMutation(change)); return mutation; },
  action(tool: string, args: any) { mutation = mutation.then(() => runMutation((project) => project, { tool, args })); return mutation; },
  remote(effect: (project: Project) => Promise<Project>) { mutation = mutation.then(() => runMutation((project) => project, undefined, effect)); return mutation; },
  undo(redo = false) {
    mutation = mutation.then(async () => {
      const stack = redo ? redoStack : undoStack, current = snapshot.project, previous = stack.at(-1); if (!current || !previous) return;
      set({ busy: snapshot.busy + 1 });
      try { const { project } = await api.patch({ ...previous, revision: current.revision }, current.revision); stack.pop(); (redo ? undoStack : redoStack).push(current); set({ project, undoCount: undoStack.length, redoCount: redoStack.length, notice: redo ? '已重做' : '已撤销' }); }
      catch (error) { studio.error(error); await refreshProject(current.projectId).catch(() => {}); }
      finally { set({ busy: Math.max(0, snapshot.busy - 1) }); await refreshProject(current.projectId).catch(() => {}); }
    });
    return mutation;
  },
  async job(kind: string, options: any = {}) { await mutation; if (!snapshot.project) return; await api.submitJob(snapshot.project.projectId, kind, options); set({ jobs: (await api.jobs()).jobs }); },
  theme(theme: string) { localStorage.setItem('clickvideo.theme.v2', theme); set({ theme }); },
};
