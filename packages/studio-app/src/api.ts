import type { Runtime, Project, ProjectRow, VisualSkill, StyleSkill, BgmTrack, BridgeEvent, RenderJob } from './types';
export class BridgeApi {
  runtime: Runtime | null = null;
  get baseUrl() { if (!this.runtime) throw new Error('请先连接本机工作台。'); return `http://127.0.0.1:${this.runtime.port}`; }
  async request<T = any>(path: string, options: RequestInit = {}): Promise<T> {
    if (!path.startsWith('/v1/')) throw new Error('无效的工作台请求。');
    const response = await fetch(this.baseUrl + path, { ...options, headers: { ...options.headers, Authorization: `Bearer ${this.runtime?.token}`, ...(options.body ? { 'Content-Type': 'application/json' } : {}) } });
    const result = await response.json(); if (!response.ok) throw new Error(result.error || `请求失败 (${response.status})`); return result;
  }
  async blob(path: string, signal?: AbortSignal) {
    const response = await fetch(this.baseUrl + path, { headers: { Authorization: `Bearer ${this.runtime?.token}` }, signal });
    if (!response.ok) { let message; try { message = (await response.json()).error; } catch {} throw new Error(message || '素材读取失败。'); }
    return response.blob();
  }
  async pair(encoded: string) {
    let proof: any; try { proof = JSON.parse(atob(encoded.trim().replaceAll('-', '+').replaceAll('_', '/'))); } catch { throw new Error('配对码格式错误，请从桌面设置重新复制。'); }
    if (!Number.isInteger(proof.port) || proof.port < 1 || proof.port > 65535 || !proof.code) throw new Error('配对码无效。');
    const response = await fetch(`http://127.0.0.1:${proof.port}/v1/bridge/pair`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: proof.code }) });
    const result = await response.json(); if (!response.ok) throw new Error(result.error || '配对失败，请重新复制配对码。');
    this.runtime = result; sessionStorage.setItem('clickvideo.connection.v2', JSON.stringify(result)); return result;
  }
  async connect() {
    if (window.__TAURI__) this.runtime = await window.__TAURI__.core.invoke<Runtime>('desktop_engine_runtime');
    else { const saved = sessionStorage.getItem('clickvideo.connection.v2'); if (saved) this.runtime = JSON.parse(saved); }
    if (!this.runtime?.token) return false;
    const health = await this.request('/v1/health'); this.runtime.workspaceDir = health.workspaceDir; return true;
  }
  projects() { return this.request<{ projects: ProjectRow[] }>('/v1/projects'); }
  project(id: string) { return this.request<{ project: Project }>(`/v1/projects/${id}`); }
  frames(id: string, signal?: AbortSignal) { return this.request<{ frames: Record<string, string> }>(`/v1/projects/${id}/frames`, { signal }); }
  create(title: string) { return this.request<{ project: Project }>('/v1/projects', { method: 'POST', body: JSON.stringify({ title }) }); }
  patch(project: Project, expectedRevision: number) { return this.request<{ project: Project }>(`/v1/projects/${project.projectId}`, { method: 'PATCH', body: JSON.stringify({ expectedRevision, project, updatedBy: 'studio' }) }); }
  action(id: string, revision: number, tool: string, args: any) { return this.request(`/v1/projects/${id}/actions`, { method: 'POST', body: JSON.stringify({ expectedRevision: revision, tool, args }) }); }
  skills() { return this.request<{ skills: VisualSkill[] }>('/v1/skills'); }
  styles() { return this.request<{ styles: StyleSkill[] }>('/v1/assets/styles'); }
  auditScene(projectId: string, sceneId: string) { return this.request<{ ok: boolean; issues: any[]; metrics: any; contactSheetDataUrl: string | null }>(`/v1/projects/${projectId}/audit-scene?sceneId=${encodeURIComponent(sceneId)}`); }
  auditAudio(projectId: string) { return this.request<{ ok: boolean; integratedLufs: number; truePeakDbtp: number; voiceToBgmSnrDb: number | null; warnings: any[]; errors: any[]; spectrogramDataUrl: string | null }>(`/v1/projects/${projectId}/audit-audio`); }
  bgmTracks() { return this.request<{ tracks: BgmTrack[] }>('/v1/bgm'); }
  bgmAudioPath(id: string) { return `/v1/bgm/${encodeURIComponent(id)}/audio`; }
  async importBgmToLibrary(file: File) {
    if (file.size > 64 * 1024 * 1024) throw new Error('请选择小于 64MB 的音频文件。');
    const dataUrl = await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = reject; reader.readAsDataURL(file); });
    return this.request<{ track: BgmTrack; tracks: BgmTrack[] }>('/v1/bgm/import', { method: 'POST', body: JSON.stringify({ dataUrl, name: file.name }) });
  }
  presets() { return this.request('/v1/settings/presets'); }
  jobs() { return this.request<{ jobs: RenderJob[] }>('/v1/render/jobs'); }
  submitJob(projectId: string, kind: string, options: any = {}) { return this.request<{ id: string }>('/v1/render/jobs', { method: 'POST', body: JSON.stringify({ projectId, kind, options }) }); }
  async subscribe(handler: (event: BridgeEvent) => void, status: (online: boolean) => void) {
    let stopped = false, socket: WebSocket | null = null, retry: ReturnType<typeof setTimeout>;
    const open = async () => {
      try {
        const { ticket } = await this.request('/v1/events/ws-ticket', { method: 'POST', body: '{}' });
        if (stopped) return;
        socket = new WebSocket(this.baseUrl.replace('http:', 'ws:') + `/v1/events?ticket=${ticket}`);
        socket.onopen = () => status(true); socket.onmessage = (event) => { try { handler(JSON.parse(event.data)); } catch {} };
        socket.onerror = () => status(false); socket.onclose = () => { status(false); if (!stopped) retry = setTimeout(open, 1500); };
      } catch { status(false); if (!stopped) retry = setTimeout(open, 2000); }
    };
    await open(); return () => { stopped = true; clearTimeout(retry); socket?.close(); };
  }
  assetPath(projectId: string, src: string) { return `/v1/projects/${projectId}/assets/${src.split('/').map(encodeURIComponent).join('/')}`; }
  async importFile(projectId: string, file: File, kind: string) {
    if (file.size > 48 * 1024 * 1024) throw new Error('请选择小于 48MB 的素材。');
    const dataUrl = await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = reject; reader.readAsDataURL(file); });
    return this.request<{ src: string; durationMs: number }>(`/v1/projects/${projectId}/import-asset`, { method: 'POST', body: JSON.stringify({ dataUrl, name: file.name, kind }) });
  }
}
export const api = new BridgeApi();
