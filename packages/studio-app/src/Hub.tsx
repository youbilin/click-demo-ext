import { useEffect, useRef, useState } from 'react';
import { api } from './api';
import { studio, useStore } from './state';
import { formatTime } from './core';
import { Icon } from './components/Icon';
import { AssetImage } from './components/Asset';
import { Modal, Field } from './components/ui';
import type { ProjectRow } from './types';
function HoverPreview({ projectId, revision }: { projectId: string; revision: number }) {
  const frame = useRef<HTMLIFrameElement>(null), [session, setSession] = useState<any>(null), [ready, setReady] = useState(false);
  useEffect(() => {
    let alive = true, current: any; setSession(null); setReady(false);
    api.request(`/v1/projects/${projectId}/stage-session`, { method: 'POST', body: JSON.stringify({ width: 640 }) }).then((result) => { current = result; if (alive) setSession(result); else api.request(`/v1/stage-sessions/${result.id}`, { method: 'DELETE' }).catch(() => {}); }).catch(() => {});
    return () => { alive = false; if (current) api.request(`/v1/stage-sessions/${current.id}`, { method: 'DELETE' }).catch(() => {}); };
  }, [projectId, revision]);
  useEffect(() => {
    if (!session) return; const message = (event: MessageEvent) => { if (event.source === frame.current?.contentWindow && event.origin === session.origin && event.data?.type === 'clickvideo.stage.ready') setReady(true); };
    window.addEventListener('message', message); return () => window.removeEventListener('message', message);
  }, [session]);
  useEffect(() => {
    if (!ready || !session) return; let animation = 0, last = 0; const start = performance.now();
    const tick = (now: number) => { if (now - last > 66) { last = now; frame.current?.contentWindow?.postMessage({ type: 'clickvideo.stage.seek', timeMs: (now - start) % Math.max(1, session.durationMs) }, session.origin); } animation = requestAnimationFrame(tick); };
    animation = requestAnimationFrame(tick); return () => cancelAnimationFrame(animation);
  }, [ready, session]);
  return session ? <iframe ref={frame} className={`hub-preview${ready ? ' ready' : ''}`} title="项目静音预览" src={session.stageUrl} tabIndex={-1}/> : null;
}
function ProjectCard({ row }: { row: ProjectRow }) {
  const [src, setSrc] = useState<string>(), [hovering, setHovering] = useState(false), timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => { const controller = new AbortController(); let objectUrl = ''; setSrc(undefined); if (row.sceneCount) api.blob(`/v1/projects/${row.projectId}/thumbnail`, controller.signal).then((blob) => { if (!controller.signal.aborted) { objectUrl = URL.createObjectURL(blob); setSrc(objectUrl); } }).catch(() => {}); return () => { controller.abort(); if (objectUrl) URL.revokeObjectURL(objectUrl); }; }, [row.projectId, row.revision, row.sceneCount]);
  useEffect(() => () => clearTimeout(timer.current), []);
  const enter = () => { if (!row.sceneCount || matchMedia('(prefers-reduced-motion: reduce)').matches) return; clearTimeout(timer.current); timer.current = setTimeout(() => setHovering(true), 350); };
  const leave = () => { clearTimeout(timer.current); setHovering(false); };
  return <button className="project-card" aria-label={`${row.title} 的预览`} onPointerEnter={enter} onPointerLeave={leave} onFocus={enter} onBlur={leave} onClick={() => studio.open(row.projectId).catch(studio.error)}><div className="project-thumbnail"><AssetImage projectId={row.projectId} src={src} alt={`${row.title} 的预览`}/>{hovering ? <HoverPreview projectId={row.projectId} revision={row.revision}/> : null}<span>{formatTime(row.durationMs)}</span></div><div className="project-info"><strong>{row.title}</strong><small>{row.sceneCount} 个场景 <span>{new Date(row.updatedAt).toLocaleDateString('zh-CN', { month: 'short', day: 'numeric' })}</span></small></div></button>;
}
export function Hub() {
  const projects = useStore((state) => state.projects), skills = useStore((state) => state.skills), online = useStore((state) => state.online);
  const [query, setQuery] = useState(''), [creating, setCreating] = useState(false), [title, setTitle] = useState(''), [section, setSection] = useState('projects');
  const search = useRef<HTMLInputElement>(null), importer = useRef<HTMLInputElement>(null);
  useEffect(() => { const key = (event: KeyboardEvent) => { if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); search.current?.focus(); } }; document.addEventListener('keydown', key); return () => document.removeEventListener('keydown', key); }, []);
  const record = () => window.__TAURI__ ? window.__TAURI__.core.invoke('desktop_start_recording', { options: { mode: 'window' } }).catch(studio.error) : studio.set({ notice: '在浏览器扩展中开始录制，完成后推送到这里。' });
  const importProject = async (file?: File) => { if (!file) return; try { const bundle = JSON.parse(await file.text()); const result = await api.request('/v1/bridge/import-session', { method: 'POST', body: JSON.stringify({ bundle, asCopy: true }) }); await studio.refreshProjects(); await studio.open(result.projectId); } catch (error) { studio.error(error); } };
  return <div className="hub"><aside className="hub-sidebar"><div className="brand"><span className="brand-mark"><Icon name="film" size={21}/></span><strong>ClickVideo<span>Studio 2.0</span></strong></div>
    <nav aria-label="项目导航">{[{ id: 'projects', icon: 'home', label: '全部项目' }, { id: 'skills', icon: 'spark', label: 'Visual Skills' }].map((item) => <button key={item.id} className={section === item.id ? 'active' : ''} onClick={() => setSection(item.id)}><Icon name={item.icon}/>{item.label}{item.id === 'projects' ? <small>{projects.length}</small> : null}</button>)}
      <button onClick={() => studio.set({ settings: true })}><Icon name="user"/>个人形象库</button><div className="nav-divider"/><button onClick={() => studio.set({ settings: true })}><Icon name="link"/>MCP 与 Agent</button><button onClick={() => studio.set({ settings: true })}><Icon name="settings"/>全局设置</button></nav>
    <div className="workspace-note"><Icon name="folder" size={15}/><span>素材保存在本机<small>{api.runtime?.workspaceDir}</small></span></div></aside>
    <main className="hub-main"><header className="hub-header"><div className="search"><Icon name="search"/><input ref={search} aria-label="搜索项目" placeholder="搜索项目" value={query} onChange={(event) => setQuery(event.target.value)}/><kbd>Ctrl K</kbd></div><span className={`connection ${online ? 'online' : ''}`}><i/>{online ? 'Engine 已连接' : '正在重连'}</span><button className="icon-button" aria-label="全局设置" onClick={() => studio.set({ settings: true })}><Icon name="settings"/></button></header>
      <div className="hub-content"><div className="hub-heading"><div><h1>{section === 'projects' ? '让你的演示成为作品' : '用场景讲清楚故事'}</h1><p>{section === 'projects' ? '从录制、脚本或已有工程开始。' : '离线场景可直接加入时间轴，再按内容调整。'}</p></div></div>
      {section === 'projects' ? <><div className="creation-actions"><button onClick={record}><span className="action-icon capture"><Icon name="monitor" size={24}/></span><div><strong>录制屏幕 / 应用</strong><small>点击、打字与出镜讲解</small></div><Icon name="plus"/></button><button onClick={() => setCreating(true)}><span className="action-icon code-scene"><Icon name="spark" size={24}/></span><div><strong>从脚本创建视频</strong><small>场景、配音与自动字幕</small></div><Icon name="plus"/></button><button onClick={() => importer.current?.click()}><span className="action-icon video-clip"><Icon name="upload" size={24}/></span><div><strong>导入已有工程</strong><small>扩展录制或 .clickdemo.json</small></div><Icon name="plus"/></button></div>
        <div className="section-line"><h2>最近项目</h2><span>{projects.length} 个工程</span></div><div className="project-grid">{projects.filter((row) => row.title.toLowerCase().includes(query.toLowerCase())).map((row) => <ProjectCard key={row.projectId} row={row}/>)}</div>
        {!projects.length ? <div className="hub-empty"><Icon name="film" size={36}/><h3>你的第一部作品，从这里开始</h3><p>录制一个操作流程，或添加一段脚本与视觉场景。</p><button className="primary" onClick={() => setCreating(true)}>创建视频</button></div> : null}</> : <div className="skill-gallery">{skills.map((skill) => <button key={skill.id} onClick={() => { studio.create(skill.name).then(() => studio.set({ tab: 'scenes' })).catch(studio.error); }}><div className={`skill-art ${skill.id}`}><Icon name={skill.id.includes('code') || skill.id.includes('terminal') ? 'code' : skill.id.includes('metric') ? 'zoom' : 'film'} size={42}/><span>{skill.name || skill.id}</span></div><strong>{skill.name || skill.id}</strong><small>{skill.description}</small></button>)}</div>}
      </div></main><input hidden ref={importer} type="file" accept=".json,.clickdemo" onChange={(event) => { importProject(event.target.files?.[0]); event.target.value = ''; }}/>
    <Modal title="创建视频" open={creating} onClose={() => setCreating(false)}><form onSubmit={(event) => { event.preventDefault(); studio.create(title || '未命名视频').then(() => setCreating(false)).catch(studio.error); }}><Field label="项目名称"><input autoFocus value={title} onChange={(event) => setTitle(event.target.value)} placeholder="例如：产品发布演示" maxLength={120}/></Field><p className="muted">创建后可录制操作，也可从场景库编排视频。</p><footer><button type="button" className="secondary" onClick={() => setCreating(false)}>取消</button><button className="primary" type="submit">创建项目</button></footer></form></Modal>
  </div>;
}
