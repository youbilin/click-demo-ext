import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { studio, useStore } from '../state';
import { editorTimeline, sceneLabel, outputTimeForSource, sourceTimeForOutput } from '../core';
import { editVisualTrack } from '../../../core/editor-operations.js';
import { Icon } from '../components/Icon';
import { SceneEditor } from './SceneEditor';
import type { VisualScene, VisualSkill } from '../types';
function ScriptRow({ scene, index, duration }: { scene: VisualScene; index: number; duration: number }) {
  const project = useStore((state) => state.project)!, selected = useStore((state) => state.selection?.id === scene.id), block = project.script.blocks.find((block) => block.sceneId === scene.id);
  const [text, setText] = useState(block?.text || ''), audio = useRef<HTMLAudioElement | null>(null), audioUrl = useRef('');
  useEffect(() => { setText(block?.text || ''); }, [block?.text]);
  useEffect(() => () => { audio.current?.pause(); if (audioUrl.current) URL.revokeObjectURL(audioUrl.current); }, []);
  const save = () => { if (text === (block?.text || '')) return; studio.action('set_script_blocks', { merge: true, blocks: [{ ...block, id: block?.id || `blk_${scene.id}`, sceneId: scene.id, text }] }); };
  const preview = async () => { const voice = project.tracks.audio.voiceovers.find((voice) => voice.id === block?.voiceoverId); if (!voice) return; audio.current?.pause(); if (audioUrl.current) URL.revokeObjectURL(audioUrl.current); audioUrl.current = URL.createObjectURL(await api.blob(api.assetPath(project.projectId, voice.src))); audio.current = new Audio(audioUrl.current); audio.current.play().catch(studio.error); };
  return <div className={`script-row${selected ? ' selected' : ''}`}><button className="script-row-heading" onClick={() => { studio.set({ selection: { track: 'visual', id: scene.id } }); const timeline = editorTimeline(project); const timing = timeline.scenes.find((item: any) => item.id === scene.id); studio.seek(outputTimeForSource(timing.startMs, timeline.cuts)); }}><span className={`scene-number ${scene.type}`}>{index + 1}</span><strong>{sceneLabel(scene)}</strong><small>{(duration / 1000).toFixed(1)}s</small></button><textarea aria-label={`场景${index + 1}解说词`} value={text} placeholder="写下这一镜的解说词…" rows={3} onChange={(event) => setText(event.target.value)} onBlur={save}/><div className="script-row-actions"><button onClick={() => preview().catch(studio.error)} disabled={!block?.voiceoverId}><Icon name="play" size={12}/>试听</button><button disabled={!text.trim()} onClick={() => { save(); studio.job('tts', { blockIds: [block?.id || `blk_${scene.id}`] }).catch(studio.error); }}><Icon name="refresh" size={12}/>重配这一句</button>{block?.voiceoverId ? <span className="script-ready">已配音</span> : null}</div></div>;
}
export function ScriptPanel() {
  const project = useStore((state) => state.project)!, tab = useStore((state) => state.tab), skills = useStore((state) => state.skills), bgmTracks = useStore((state) => state.bgmTracks);
  const [editing, setEditing] = useState<{ skill?: VisualSkill; index?: number } | null>(null), file = useRef<HTMLInputElement>(null), [kind, setKind] = useState('voice');
  const [skillFilter, setSkillFilter] = useState<'all' | 'builtin' | 'user'>('all');
  const [bgmPlayingId, setBgmPlayingId] = useState<string | null>(null);
  const bgmAudio = useRef<HTMLAudioElement | null>(null), bgmAudioUrl = useRef('');
  const timeline = editorTimeline(project);
  useEffect(() => () => { bgmAudio.current?.pause(); if (bgmAudioUrl.current) URL.revokeObjectURL(bgmAudioUrl.current); }, []);
  useEffect(() => { const add = (event: Event) => { const detail = (event as CustomEvent).detail; setEditing({ skill: skills.find((skill) => skill.id === detail.skillId), index: detail.index }); }; window.addEventListener('clickvideo:add-skill', add); return () => window.removeEventListener('clickvideo:add-skill', add); }, [skills]);
  const visibleSkills = skills.filter((skill) => skillFilter === 'all' || (skill.source || 'builtin') === skillFilter);
  const previewBgm = async (trackId: string) => {
    if (bgmPlayingId === trackId) { bgmAudio.current?.pause(); setBgmPlayingId(null); return; }
    bgmAudio.current?.pause();
    if (bgmAudioUrl.current) URL.revokeObjectURL(bgmAudioUrl.current);
    bgmAudioUrl.current = URL.createObjectURL(await api.blob(api.bgmAudioPath(trackId)));
    bgmAudio.current = new Audio(bgmAudioUrl.current);
    bgmAudio.current.onended = () => setBgmPlayingId(null);
    await bgmAudio.current.play();
    setBgmPlayingId(trackId);
  };
  const importBgmLibrary = async (value?: File) => {
    if (!value) return;
    const { tracks } = await api.importBgmToLibrary(value);
    studio.set({ bgmTracks: tracks, notice: `已导入「${value.name}」到本地 BGM 库` });
  };
  const importMedia = async (value?: File) => { if (!value) return; const result = await api.importFile(project.projectId, value, kind), id = `${kind}_${crypto.randomUUID().replaceAll('-', '')}`;
    await studio.edit((current) => {
      const startMs = Math.max(0, sourceTimeForOutput(studio.transport.timeMs, timeline.cuts) - (project.director?.intro?.enabled ? project.director.intro.durationMs : 0));
      if (kind === 'voice') current.tracks.audio.voiceovers.push({ id, src: result.src, startMs, durationMs: result.durationMs, origin: 'recorded', volume: 1 });
      if (kind === 'bgm') current.tracks.audio.bgm.push({ id, src: result.src, startMs: 0, durationMs: result.durationMs, loop: true, baseVolume: .2, duckingDb: -14 });
      if (kind === 'camera') current.tracks.webcam.push({ id, src: result.src, startMs, endMs: startMs + result.durationMs, durationMs: result.durationMs, mask: 'circle', layout: { defaultCorner: 'bottom-right', autoDodgeTarget: true, sizeFraction: .22 } });
      if (kind === 'clip') return editVisualTrack(current as any, (scenes: any[]) => scenes.push({ id, type: 'video-clip', src: result.src, durationMs: result.durationMs })) as any; return current;
    }); studio.set({ notice: '素材已加入时间轴' });
  };
  return <aside className="script-panel"><div className="panel-tabs" role="tablist" aria-label="内容面板">{[{ id: 'script', label: '脚本' }, { id: 'scenes', label: '场景' }, { id: 'media', label: '素材' }].map((item) => <button key={item.id} role="tab" aria-selected={tab === item.id} className={tab === item.id ? 'active' : ''} onClick={() => studio.set({ tab: item.id as any })}>{item.label}</button>)}</div><div className="panel-scroll">
    {tab === 'script' ? <><div className="panel-intro"><strong>每一镜，讲一句</strong><p>修改解说词后，只重新生成这一句配音。支持 **强调词** 字幕高亮。</p></div>{project.tracks.visual.map((scene, index) => { const timing = timeline.scenes.find((item: any) => item.id === scene.id); return <ScriptRow key={scene.id} scene={scene} index={index} duration={timing.durationMs + timing.holdMs}/>; })}{!project.tracks.visual.length ? <div className="panel-empty">先添加一个视觉场景，再为它写解说。</div> : null}</> : null}
    {tab === 'scenes' ? <><div className="panel-intro"><strong>Visual Skills ({visibleSkills.length})</strong><p>拖到主轨，或点击添加。本地目录 ~/.clickvideo/skills/ 热发现。</p></div><div className="parallel-actions" role="group" aria-label="场景来源筛选">{([{ id: 'all', label: '全部' }, { id: 'builtin', label: '内置' }, { id: 'user', label: '本地扩展' }] as const).map((f) => <button key={f.id} className={skillFilter === f.id ? 'primary' : 'secondary'} onClick={() => setSkillFilter(f.id)}>{f.label}</button>)}</div><div className="scene-library">{visibleSkills.map((skill) => <button draggable key={skill.id} className="scene-library-card" onDragStart={(event) => event.dataTransfer.setData('application/clickvideo-skill', skill.id)} onClick={() => setEditing({ skill })}><div className={`skill-thumb ${skill.id}`}><Icon name={skill.id.includes('code') || skill.id.includes('terminal') ? 'code' : skill.id.includes('metric') ? 'zoom' : 'film'} size={25}/><span>{skill.name}</span></div><div><strong>{skill.name}{skill.source === 'user' ? ' · 扩展' : ''}</strong><small>{skill.description}</small></div><Icon name="plus" size={14}/></button>)}</div><button className="secondary full" onClick={() => setEditing({})}><Icon name="code" size={16}/>自定义场景</button></> : null}
    {tab === 'media' ? <><div className="panel-intro"><strong>独立素材轨</strong><p>录音、摄像头与画面可分别调整。</p></div>{[{ id: 'voice', label: '导入真人录音', icon: 'mic', detail: 'WAV / MP3 / M4A' }, { id: 'bgm', label: '添加背景音乐', icon: 'volume', detail: '自动闪避人声' }, { id: 'camera', label: '导入出镜视频', icon: 'camera', detail: 'WebM / MP4' }, { id: 'clip', label: '导入录像片段', icon: 'film', detail: '连续画面加入主轨' }].map((item) => <button className="media-import" key={item.id} onClick={() => { setKind(item.id); if (file.current) { file.current.accept = item.id === 'camera' || item.id === 'clip' ? 'video/mp4,video/webm' : 'audio/*'; file.current.click(); } }}><Icon name={item.icon}/><span><strong>{item.label}</strong><small>{item.detail}</small></span><Icon name="plus" size={14}/></button>)}
      <div className="panel-intro" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); const dropped = e.dataTransfer.files?.[0]; if (dropped) importBgmLibrary(dropped).catch(studio.error); }}><strong>本地音乐 BGM 库 ({bgmTracks.length})</strong><p>内置免版权 + ~/.clickvideo/bgm/，可拖入 MP3/WAV 导入。</p></div>
      <div className="scene-library">{bgmTracks.map((track) => <div key={track.id} className="scene-library-card"><div><strong>{track.name}</strong><small>{track.source === 'builtin' ? '内置' : '本地'} · {Math.round(track.durationMs / 1000)}s{track.bpm ? ` · ${track.bpm} BPM` : ''}</small></div><div className="parallel-actions"><button className="secondary" onClick={() => previewBgm(track.id).catch(studio.error)}>{bgmPlayingId === track.id ? '停止' : '试听'}</button><button className="primary" onClick={() => studio.action('set_bgm_and_sfx', { bgmTrackId: track.id }).catch(studio.error)}>使用</button></div></div>)}</div></> : null}
    </div>{tab === 'script' ? <div className="panel-footer"><button className="primary full" disabled={!project.tracks.visual.length} onClick={() => studio.job('tts').catch(studio.error)}><Icon name="mic" size={16}/>生成全片配音</button><button className="text-button" onClick={() => studio.set({ view: 'dubbing' })}>进入真人配音棚</button>{window.__TAURI__ ? <button className="text-button" onClick={() => window.__TAURI__!.core.invoke('desktop_teleprompter_show', { projectId: project.projectId }).catch(studio.error)}>打开隐身提词器</button> : null}</div> : null}
    <input type="file" ref={file} hidden accept={kind === 'camera' || kind === 'clip' ? 'video/mp4,video/webm' : 'audio/*'} onChange={(event) => { importMedia(event.target.files?.[0]).catch(studio.error); event.target.value = ''; }}/>{editing ? <SceneEditor {...editing} onClose={() => setEditing(null)}/> : null}
  </aside>;
}
