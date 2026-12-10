import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../api';
import { studio, useStore, useTransport } from '../../state';
import { buildTimeline, editorTimeline, formatTime, outputTimeForSource, sourceTimeForOutput, sceneLabel } from '../../core';
import { reorderVisualScene, resizeVisualScene, splitVisualScene } from '../../../../core/editor-operations.js';
import { Icon } from '../../components/Icon';
import { IconButton } from '../../components/ui';
import { Waveform } from './Waveform';
import type { Selection } from '../../types';
const LABEL_WIDTH = 94;
const snap = (time: number, points: number[], zoom: number) => { const match = points.find((point) => Math.abs(time - point) * zoom / 1000 < 6); return match ?? time; };
function Playhead({ zoom, height, durationMs, points }: { zoom: number; height: number; durationMs: number; points: number[] }) {
  const { timeMs } = useTransport();
  const drag = (event: React.PointerEvent) => { event.preventDefault(); event.stopPropagation(); const initial = timeMs, x = event.clientX;
    const move = (value: PointerEvent) => studio.seek(snap(Math.max(0, Math.min(durationMs, initial + (value.clientX - x) * 1000 / zoom)), points, zoom));
    const end = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', end); }; window.addEventListener('pointermove', move); window.addEventListener('pointerup', end, { once: true });
  };
  return <div className="playhead" style={{ transform: `translateX(${LABEL_WIDTH + timeMs * zoom / 1000}px)`, height }} onPointerDown={drag} role="slider" tabIndex={0} aria-label="播放头" aria-valuemin={0} aria-valuemax={Math.round(durationMs)} aria-valuenow={Math.round(timeMs)} onKeyDown={(event) => { if (event.key === 'ArrowRight') studio.seek(timeMs + 100); if (event.key === 'ArrowLeft') studio.seek(timeMs - 100); }}><span/></div>;
}
function Transport() { const { timeMs, playing } = useTransport(); return <><IconButton icon={playing ? 'pause' : 'play'} label={playing ? '暂停' : '播放'} onClick={() => studio.play()}/><span className="timecode">{formatTime(timeMs, true)}</span></>; }
export function Timeline() {
  const project = useStore((state) => state.project)!, selection = useStore((state) => state.selection);
  const [zoom, setZoom] = useState(60), [height, setHeight] = useState(288), [guide, setGuide] = useState<number | null>(null), [dragging, setDragging] = useState<string | null>(null);
  const scroll = useRef<HTMLDivElement>(null), timeline = useMemo(() => editorTimeline(project), [project]);
  const toOutput = (time: number) => outputTimeForSource(time, timeline.cuts), introMs = project.director?.intro?.enabled ? project.director.intro.durationMs : 0;
  const points: number[] = [0, timeline.totalMs, ...timeline.scenes.flatMap((scene: any) => [toOutput(scene.startMs), toOutput(scene.endMs)])];
  const cameras = timeline.cameraTrack.filter((block: any) => block.source === 'manual' || !timeline.cameraTrack.some((manual: any) => manual.source === 'manual' && manual.startMs <= block.startMs && manual.endMs >= block.endMs));
  const totalWidth = Math.max(640, LABEL_WIDTH + timeline.totalMs / 1000 * zoom + 80), step = zoom < 35 ? 5 : zoom < 80 ? 2 : 1;
  useEffect(() => { const element = scroll.current; if (!element) return; const wheel = (event: WheelEvent) => { if (event.ctrlKey || event.metaKey) { event.preventDefault(); setZoom((value) => Math.max(20, Math.min(240, value * (event.deltaY < 0 ? 1.12 : .89)))); } }; element.addEventListener('wheel', wheel, { passive: false }); return () => element.removeEventListener('wheel', wheel); }, []);
  const resizeHeight = (event: React.PointerEvent) => { const y = event.clientY, initial = height; const move = (value: PointerEvent) => setHeight(Math.max(160, Math.min(340, initial + y - value.clientY))); const end = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', end); }; window.addEventListener('pointermove', move); window.addEventListener('pointerup', end, { once: true }); };
  const seekRuler = (event: React.PointerEvent) => { const x = event.currentTarget.getBoundingClientRect().left; studio.seek(snap((event.clientX - x - LABEL_WIDTH) * 1000 / zoom, points, zoom)); };
  const selected = (track: string, id: string) => selection?.track === track && selection.id === id;
  const dragClip = (event: React.PointerEvent, track: NonNullable<Selection>['track'], item: any, mode = 'move') => {
    if (event.button !== 0 || item.id.startsWith('cv_virtual')) return; event.stopPropagation(); studio.set({ selection: { track, id: item.id } });
    const startX = event.clientX, start = toOutput(item.startMs || 0), endTime = toOutput(item.endMs ?? (item.startMs || 0) + (item.durationMs || 1000)); let delta = 0;
    const move = (value: PointerEvent) => { delta = (value.clientX - startX) * 1000 / zoom; if (Math.abs(value.clientX - startX) > 3) setDragging(item.id); const next = snap(Math.max(0, (mode === 'right' ? endTime : start) + delta), points, zoom); delta = next - (mode === 'right' ? endTime : start); setGuide(next); };
    const finish = () => {
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', finish); setGuide(null); setDragging(null);
      if (Math.abs(delta) < 20) return;
      const sourceDelta = sourceTimeForOutput(Math.max(0, start + delta), timeline.cuts) - (item.startMs || 0);
      if (track === 'visual') {
        if (mode === 'right') { const sourceEnd = sourceTimeForOutput(endTime + delta, timeline.cuts); studio.edit((current) => resizeVisualScene(current as any, item.id, Math.max(100, sourceEnd - item.startMs)) as any); }
        else { const time = sourceTimeForOutput(Math.max(0, start + delta), timeline.cuts); const destination = timeline.scenes.find((scene: any) => !scene.id.startsWith('cv_virtual') && scene.endMs > time); const index = project.tracks.visual.findIndex((scene) => scene.id === destination?.id); studio.edit((current) => reorderVisualScene(current as any, item.id, index < 0 ? current.tracks.visual.length - 1 : index) as any); }
      } else studio.edit((current) => {
        const list: any[] = track === 'voiceovers' || track === 'bgm' ? current.tracks.audio[track] : current.tracks[track];
        let target = list.find((row) => row.id === item.id);
        if (track === 'camera' && !target) { target = { ...structuredClone(item), source: 'manual', startMs: item.startMs - introMs, endMs: item.endMs - introMs, keyframes: item.keyframes.map((frame: any) => ({ ...frame, timeMs: frame.timeMs - introMs })) }; list.push(target); }
        if (!target) return current;
        if (mode === 'right') { const sourceEnd = sourceTimeForOutput(endTime + delta, timeline.cuts) - (track === 'bgm' ? 0 : introMs); if (track === 'camera' || track === 'webcam' || track === 'captions') { target.endMs = Math.max(target.startMs + 100, sourceEnd); if (track === 'camera') target.keyframes = target.keyframes.map((frame: any) => ({ ...frame, timeMs: Math.min(target.endMs, frame.timeMs) })); } else target.durationMs = Math.max(100, sourceEnd - (target.startMs || 0)); }
        else { target.startMs = Math.max(0, (target.startMs || 0) + sourceDelta); if (target.endMs !== undefined) target.endMs += sourceDelta;
          if (track === 'camera') { target.source = 'manual'; for (const frame of target.keyframes) frame.timeMs += sourceDelta; }
          if (track === 'captions') for (const word of target.words || []) { word.startMs += sourceDelta; word.endMs += sourceDelta; }
          if (track === 'voiceovers' && target.sceneId) { const scene = buildTimeline(current).scenes.find((scene: any) => scene.id === target.sceneId); target.offsetMs = target.startMs - (scene?.startMs || 0); }
        } return current;
      });
    }; window.addEventListener('pointermove', move); window.addEventListener('pointerup', finish, { once: true });
  };
  const block = (track: NonNullable<Selection>['track'], item: any, cls: string, label: string, waveform = false) => {
    const start = toOutput(item.startMs || 0), end = toOutput(item.endMs ?? (item.startMs || 0) + (item.durationMs || timeline.totalMs));
    return <div key={item.id} className={`timeline-clip ${cls}${selected(track, item.id) ? ' selected' : ''}${dragging === item.id ? ' dragging' : ''}`} style={{ left: LABEL_WIDTH + start * zoom / 1000, width: Math.max(8, (end - start) * zoom / 1000) }} onPointerDown={(event) => dragClip(event, track, item)}>
      {waveform && item.src ? <Waveform projectId={project.projectId} src={item.src} trimStartMs={item.trimStartMs} durationMs={item.durationMs}/> : null}<button className="clip-select" aria-label={`选择${label}`} onClick={() => { studio.set({ selection: { track, id: item.id } }); studio.seek(start); }}><span>{label}</span></button>
      <button className="trim-handle right" aria-label={`调整${label}结束时间`} onPointerDown={(event) => dragClip(event, track, item, 'right')}/>
    </div>;
  };
  const merge = () => {
    const current = cameras.find((item: any) => item.id === selection?.id), next = cameras.find((item: any) => current && item.startMs >= current.endMs && item.id !== current.id);
    if (!current || !next) return;
    studio.edit((project) => { const last = current.keyframes.at(-1), startMs = current.startMs - introMs, endMs = next.endMs - introMs;
      project.tracks.camera = project.tracks.camera.filter((item) => item.id !== current.id && item.id !== next.id);
      project.tracks.camera.push({ id: `cam_manual_${Date.now()}`, source: 'manual', startMs, endMs, keyframes: [{ ...last, timeMs: startMs }, { ...last, timeMs: endMs }] }); return project;
    });
  };
  const split = () => { const scene = timeline.scenes.find((scene: any) => scene.id === selection?.id); if (!scene) return; const local = sourceTimeForOutput(studio.transport.timeMs, timeline.cuts) - scene.startMs; studio.edit((current) => splitVisualScene(current as any, scene.id, local, `scn_${crypto.randomUUID().replaceAll('-', '')}`) as any); };
  const addCamera = () => { const source = sourceTimeForOutput(studio.transport.timeMs, timeline.cuts) - introMs, scene = timeline.scenes.find((item: any) => item.startMs <= source + introMs && item.endMs > source + introMs); if (!scene || scene.type !== 'capture-step') return; const id = `cam_manual_${crypto.randomUUID().replaceAll('-', '')}`, startMs = Math.max(0, scene.startMs - introMs), endMs = scene.endMs - introMs; studio.edit((current) => { current.tracks.camera.push({ id, source: 'manual', startMs, endMs, keyframes: [{ timeMs: startMs, fx: scene.point.x, fy: scene.point.y, scale: scene.camera.scale }, { timeMs: endMs, fx: scene.point.x, fy: scene.point.y, scale: scene.camera.scale }] }); return current; }); studio.set({ selection: { track: 'camera', id } }); };
  return <section className="timeline" aria-label="多轨时间轴" style={{ height }}><div className="timeline-resizer" onPointerDown={resizeHeight} role="separator" aria-label="调整时间轴高度" aria-orientation="horizontal" tabIndex={0} onKeyDown={(event) => { if (event.key === 'ArrowUp') setHeight(Math.min(340, height + 20)); if (event.key === 'ArrowDown') setHeight(Math.max(160, height - 20)); }}/>
    <div className="timeline-toolbar"><Transport/><div className="tool-separator"/><button className="tool-button" onClick={split} disabled={selection?.track !== 'visual' || project.tracks.visual.find((scene) => scene.id === selection.id)?.type === 'capture-step'}><Icon name="scissors" size={15}/>拆分</button><button className="tool-button" onClick={merge} disabled={selection?.track !== 'camera'}><Icon name="link" size={15}/>合并镜头</button><button className="tool-button" onClick={addCamera}><Icon name="plus" size={15}/>手动镜头</button><button className="tool-button" onClick={() => studio.action('plan_camera_clusters', { mode: 'calm' })}><Icon name="zoom" size={15}/>沉稳运镜</button><span className="timeline-spacer"/><span className="snap-indicator">6px 磁吸</span><button className="icon-button" aria-label="缩小时间轴" onClick={() => setZoom(Math.max(20, zoom / 1.25))}>−</button><input aria-label="时间轴缩放" type="range" min="20" max="240" value={zoom} onChange={(event) => setZoom(Number(event.target.value))}/><button className="icon-button" aria-label="放大时间轴" onClick={() => setZoom(Math.min(240, zoom * 1.25))}>+</button></div>
    <div className="timeline-scroll" ref={scroll}><div className="track-content" style={{ width: totalWidth }}><div className="time-ruler" onPointerDown={seekRuler}><span className="track-label ruler-label">轨道</span>{Array.from({ length: Math.ceil(timeline.totalMs / 1000 / step) + 1 }, (_, index) => <span key={index} className="ruler-mark" style={{ left: LABEL_WIDTH + index * step * zoom }}>{formatTime(index * step * 1000)}</span>)}</div>
      <div className="track-row main-track" onDragOver={(event) => { if (event.dataTransfer.types.includes('application/clickvideo-skill')) event.preventDefault(); }} onDrop={(event) => { event.preventDefault(); const skillId = event.dataTransfer.getData('application/clickvideo-skill'); if (skillId) { const x = event.clientX - event.currentTarget.getBoundingClientRect().left - LABEL_WIDTH; const destination = timeline.scenes.find((scene: any) => toOutput(scene.endMs) * zoom / 1000 > x); const index = project.tracks.visual.findIndex((scene) => scene.id === destination?.id); studio.set({ notice: '正在检查新场景的三帧画面' }); window.dispatchEvent(new CustomEvent('clickvideo:add-skill', { detail: { skillId, index: index < 0 ? project.tracks.visual.length : index } })); } }}><span className="track-label"><b>V1</b> 主轨</span>{timeline.scenes.map((scene: any) => block('visual', scene, scene.type, sceneLabel(scene)))}</div>
      <div className="track-row camera-track"><span className="track-label"><b>Z1</b> 镜头</span>{cameras.map((item: any) => block('camera', item, 'camera-block', `${item.source === 'manual' ? '手动' : '区域锁定'} ${item.keyframes.at(-1)?.scale.toFixed(2)}×`))}</div>
      <div className="track-row"><span className="track-label"><b>V2</b> 出镜</span>{project.tracks.webcam.map((item) => block('webcam', { ...item, startMs: (item.startMs || 0) + introMs, endMs: (item.endMs || 0) + introMs }, 'webcam-block', '摄像头'))}</div>
      <div className="track-row"><span className="track-label"><b>T1</b> 字幕</span>{project.tracks.captions.map((item) => block('captions', { ...item, startMs: item.startMs + introMs, endMs: item.endMs + introMs }, 'caption-block', item.text))}</div>
      <div className="track-row audio-track"><span className="track-label"><b>A1</b> 配音</span>{project.tracks.audio.voiceovers.map((item) => block('voiceovers', { ...item, startMs: (item.startMs || 0) + introMs }, 'voice-block', item.origin === 'tts' ? '合成配音' : '真人录音', true))}</div>
      <div className="track-row audio-track"><span className="track-label"><b>A2</b> 音乐</span>{project.tracks.audio.bgm.map((item) => block('bgm', { ...item, durationMs: item.loop ? timeline.totalMs : item.durationMs }, 'bgm-block', '背景音乐', true))}</div>
      <Playhead zoom={zoom} height={242} durationMs={timeline.totalMs} points={points}/>{guide !== null ? <div className="snap-guide" style={{ left: LABEL_WIDTH + guide * zoom / 1000 }}/> : null}
    </div></div>
  </section>;
}
