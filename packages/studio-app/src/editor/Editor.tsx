import { useEffect, useState } from 'react';
import { studio, useStore } from '../state';
import { deleteVisualScene } from '../../../core/editor-operations.js';
import { Icon } from '../components/Icon';
import { IconButton, Modal } from '../components/ui';
import { Preview } from './Preview';
import { ScriptPanel } from './ScriptPanel';
import { PropsPanel } from './PropsPanel';
import { Timeline } from './timeline/Timeline';
import { CoverWorkshop } from '../cover/CoverWorkshop';
import { Article } from './Article';
import { ExportPanel } from './ExportPanel';
import { Dubbing } from '../dubbing/Dubbing';
export function Editor() {
  const project = useStore((state) => state.project)!, view = useStore((state) => state.view), busy = useStore((state) => state.busy), online = useStore((state) => state.online);
  const undoCount = useStore((state) => state.undoCount), redoCount = useStore((state) => state.redoCount), [exporting, setExporting] = useState(false), [propertiesOpen, setPropertiesOpen] = useState(false), [title, setTitle] = useState(project.title);
  useEffect(() => setTitle(project.title), [project.title]);
  useEffect(() => { const keyboard = (event: KeyboardEvent) => {
    const target = event.target as HTMLElement, writing = target.matches('input,textarea,select') || target.isContentEditable;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z' && !writing) { event.preventDefault(); studio.undo(event.shiftKey).catch(studio.error); }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'y' && !writing) { event.preventDefault(); studio.undo(true).catch(studio.error); }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') { event.preventDefault(); studio.set({ notice: '工程已自动保存到本机' }); }
    if (writing || document.querySelector('[role="dialog"]') || studio.state.view === 'dubbing') return;
    if (event.code === 'Space') { event.preventDefault(); studio.play(); }
    if (event.key === 'ArrowLeft') studio.seek(studio.transport.timeMs - (event.shiftKey ? 1000 : 1000 / studio.state.project!.canvas.fps));
    if (event.key === 'ArrowRight') studio.seek(studio.transport.timeMs + (event.shiftKey ? 1000 : 1000 / studio.state.project!.canvas.fps));
    if ((event.key === 'Delete' || event.key === 'Backspace') && studio.state.selection) { const selection = studio.state.selection; event.preventDefault();
      studio.edit((current) => { if (selection.track === 'visual') return deleteVisualScene(current as any, selection.id) as any; const tracks: any = selection.track === 'voiceovers' || selection.track === 'bgm' ? current.tracks.audio : current.tracks; tracks[selection.track] = tracks[selection.track].filter((item: any) => item.id !== selection.id); return current; }); studio.set({ selection: null });
    }
  }; window.addEventListener('keydown', keyboard); return () => window.removeEventListener('keydown', keyboard); }, []);
  return <div className="editor"><header className="editor-header"><IconButton icon="arrow" label="返回项目大厅" onClick={() => { studio.play(false); studio.set({ view: 'hub' }); }}/><input className="project-title" aria-label="项目名称" value={title} maxLength={120} onChange={(event) => setTitle(event.target.value)} onBlur={() => { if (title.trim() && title !== project.title) studio.edit((current) => ({ ...current, title: title.trim() })); }}/><span className="save-state">{busy ? '保存中' : '已保存'}</span><nav className="editor-views" aria-label="编辑视图">{[{ id: 'editor', icon: 'film', label: '视频剪辑' }, { id: 'article', icon: 'text', label: '图文互动' }, { id: 'cover', icon: 'image', label: '封面工坊' }].map((tab) => <button key={tab.id} className={view === tab.id ? 'active' : ''} onClick={() => { studio.play(false); studio.set({ view: tab.id as any }); }}><Icon name={tab.icon} size={15}/>{tab.label}</button>)}</nav><div className="header-right"><IconButton icon="undo" label="撤销 (Ctrl+Z)" disabled={!undoCount || !!busy} onClick={() => studio.undo().catch(studio.error)}/><IconButton icon="redo" label="重做 (Ctrl+Shift+Z)" disabled={!redoCount || !!busy} onClick={() => studio.undo(true).catch(studio.error)}/><span className={`connection compact ${online ? 'online' : ''}`} title={online ? 'Engine 热联动在线' : '正在重连'}><i/></span><IconButton icon="settings" label="全局设置" onClick={() => studio.set({ settings: true })}/><button className="primary export-button" onClick={() => setExporting(true)}><Icon name="upload" size={14}/>导出</button></div></header>
    {view === 'editor' ? <><main className="editor-workspace"><ScriptPanel/><Preview/>{!propertiesOpen ? <PropsPanel/> : null}<button className="props-toggle secondary" onClick={() => setPropertiesOpen(true)}><Icon name="settings" size={15}/>属性与美学</button></main><Timeline/></> : view === 'cover' ? <CoverWorkshop/> : view === 'dubbing' ? <Dubbing/> : <Article/>}
    <Modal title="属性与美学" open={propertiesOpen} onClose={() => setPropertiesOpen(false)}><div className="props-drawer"><PropsPanel/></div></Modal>
    <ExportPanel open={exporting} onClose={() => setExporting(false)}/>
  </div>;
}
