import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { studio, useStore } from '../state';
import { Modal, Field, Segmented } from '../components/ui';
import { Icon } from '../components/Icon';
import { AssetImage } from '../components/Asset';
import { downloadAsset, dragAsset, revealAsset } from '../files';
import type { RenderJob } from '../types';
const formats = [{ id: 'video', label: 'MP4 成片', detail: '60fps · 配音、音乐与字幕', icon: 'film' }, { id: 'html', label: '交互 HTML', detail: '单文件操作导览', icon: 'code' }, { id: 'gif', label: 'GIF 动图', detail: '15fps · 720px', icon: 'image' }, { id: 'cover', label: '多尺寸封面', detail: '16:9 / 3:4 / 9:16', icon: 'image' }, { id: 'article', label: '图文博客包', detail: 'Markdown、HTML 与安全截图', icon: 'text' }, { id: 'delivery', label: '完整交付包', detail: '成片、封面、导览与博客 ZIP', icon: 'folder' }];
function JobCard({ job }: { job: RenderJob }) {
  const projectId = job.projectId, progress = job.progress?.progress || 0, [started] = useState(Date.now());
  const remaining = progress > .01 ? Math.ceil((Date.now() - started) / 1000 / progress * (1 - progress)) : null;
  const assets: string[] = job.result?.src ? [job.result.src] : job.result?.candidates?.map((item: any) => item.src) || [];
  const engineMeta = [job.progress?.pipeline || job.result?.pipeline, job.progress?.encoder || job.result?.encoder, job.progress?.fpsMeasured ? `${job.progress.fpsMeasured} fps` : null].filter(Boolean).join(' · ');
  return <div className="job-card"><div className="job-title"><Icon name={job.kind === 'video' ? 'film' : 'folder'}/><strong>{formats.find((format) => format.id === job.kind)?.label || job.kind}</strong><span>{job.status === 'complete' ? '已完成' : job.status === 'failed' ? '失败' : job.status === 'cancelled' ? '已取消' : job.status === 'queued' ? '排队中' : '正在生成'}</span></div>
    {job.status === 'running' || job.status === 'queued' ? <><progress max={1} value={progress} aria-label="导出进度"/><div className="job-progress"><small>{job.progress?.frame ? `${job.progress.frame} / ${job.progress.frameCount} 帧${engineMeta ? ` · ${engineMeta}` : ''}${remaining ? ` · 约剩 ${remaining} 秒` : ''}` : '正在准备素材与音频'}</small><button className="text-button" onClick={() => api.request(`/v1/render/jobs/${job.id}`, { method: 'DELETE' }).then(() => api.jobs()).then(({ jobs }) => studio.set({ jobs })).catch(studio.error)}>取消</button></div></> : null}
    {job.status === 'complete' && engineMeta ? <small className="job-meta">{engineMeta}{job.result?.elapsedMs ? ` · 耗时 ${(job.result.elapsedMs / 1000).toFixed(1)}s` : ''}</small> : null}
    {job.error ? <p className="error-text">{job.error}</p> : null}{assets.map((src) => <div className="export-file" key={src} draggable onDragStart={(event) => dragAsset(event, projectId, src)}>{/\.png$/.test(src) ? <AssetImage projectId={projectId} src={src} alt="导出的封面"/> : <Icon name={/\.mp4$/.test(src) ? 'film' : 'folder'} size={26}/>}<span><strong>{src.split('/').at(-1)}</strong><small>{window.__TAURI__ ? '拖出到其他应用，或另存为' : '下载到本机'}</small></span>{window.__TAURI__ ? <button className="secondary" onClick={() => revealAsset(projectId, src)}><Icon name="folder" size={15}/>定位</button> : null}<button className="secondary" onClick={() => downloadAsset(projectId, src).catch(studio.error)}><Icon name="download" size={15}/>保存</button></div>)}</div>;
}
export function ExportPanel({ open, onClose }: { open: boolean; onClose: () => void }) {
  const project = useStore((state) => state.project)!, jobs = useStore((state) => state.jobs), busy = useStore((state) => state.busy), [format, setFormat] = useState('video'), [preset, setPreset] = useState<'draft' | 'master'>('master'), [resolution, setResolution] = useState('1920'), [fps, setFps] = useState('60');
  const latest = jobs.filter((job) => job.projectId === project.projectId && !['tts', 'asr', 'keyframes'].includes(job.kind)).slice(-5).reverse();
  const timer = useRef<ReturnType<typeof setInterval> | undefined>(undefined);
  useEffect(() => { if (!open) return; timer.current = setInterval(() => api.jobs().then(({ jobs }) => studio.set({ jobs })).catch(() => {}), 1500); return () => clearInterval(timer.current); }, [open]);
  const applyPreset = (next: string) => {
    const mode = next === 'draft' ? 'draft' : 'master';
    setPreset(mode);
    if (mode === 'draft') { setResolution('1280'); setFps('30'); }
    else { setResolution('1920'); setFps('60'); }
  };
  return <Modal title="导出作品" open={open} onClose={onClose} wide><div className="export-panel"><div className="export-formats">{formats.map((option) => <button key={option.id} className={format === option.id ? 'selected' : ''} onClick={() => setFormat(option.id)}><Icon name={option.icon} size={23}/><span><strong>{option.label}</strong><small>{option.detail}</small></span>{format === option.id ? <Icon name="check" size={16}/> : null}</button>)}</div>{['video', 'delivery'].includes(format) ? <div className="export-options"><Field label="导出档位"><Segmented label="导出档位" value={preset} options={[{ id: 'draft', label: '快速审片' }, { id: 'master', label: '高清成片' }]} onChange={applyPreset}/></Field><Field label="输出长边"><Segmented label="输出分辨率" value={resolution} options={[{ id: '1280', label: '720p' }, { id: '1920', label: '1080p' }, { id: '3840', label: '4K' }]} onChange={setResolution}/></Field><Field label="帧率"><Segmented label="帧率" value={fps} options={[{ id: '30', label: '30fps' }, { id: '60', label: '60fps' }]} onChange={setFps}/></Field></div> : null}
    <button className="primary full" disabled={!!busy || !project.tracks.visual.length || latest.some((job) => job.status === 'running' || job.status === 'queued')} onClick={() => { const ratio = project.canvas.width / project.canvas.height, edge = Number(resolution), width = Math.round((ratio >= 1 ? edge : edge * ratio) / 2) * 2, height = Math.round((ratio >= 1 ? edge / ratio : edge) / 2) * 2; studio.job(format, { preset, encoder: 'auto', width, height, fps: Number(fps), aspectRatios: ['16:9', '3:4', '9:16'], templates: ['keynote-hero-float'] }).catch(studio.error); }}><Icon name="upload" size={16}/>开始导出</button><div className="export-jobs">{latest.map((job) => <JobCard key={job.id} job={job}/>)}</div></div></Modal>;
}
