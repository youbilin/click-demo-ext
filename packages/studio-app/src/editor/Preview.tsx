import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import { studio, useStore, useTransport } from '../state';
import { editorTimeline, formatTime, outputTimeForSource } from '../core';
import { Icon } from '../components/Icon';
import { IconButton } from '../components/ui';
export function Preview({ muted = false }: { muted?: boolean }) {
  const project = useStore((state) => state.project)!, { timeMs, playing } = useTransport();
  const iframe = useRef<HTMLIFrameElement>(null), session = useRef<any>(null), audio = useRef<HTMLAudioElement>(null);
  const [src, setSrc] = useState(''), [audioUrl, setAudioUrl] = useState(''), [ready, setReady] = useState(false), [previewError, setPreviewError] = useState('');
  const durationMs = useMemo(() => editorTimeline(project).totalMs, [project]), id = project.projectId;
  useEffect(() => {
    if (!project.tracks.visual.length) { setSrc(''); setReady(false); setAudioUrl(''); return; }
    let alive = true, current: any, objectUrl = ''; const controller = new AbortController(); session.current = null; setSrc(''); setAudioUrl(''); setReady(false); setPreviewError('');
    api.request(`/v1/projects/${id}/stage-session`, { method: 'POST', body: JSON.stringify({ width: 1280 }) }).then((result) => {
      current = result; if (!alive) { api.request(`/v1/stage-sessions/${result.id}`, { method: 'DELETE' }).catch(() => {}); return; }
      session.current = result; setSrc(result.stageUrl);
    }).catch((error) => { if (alive) setPreviewError(error.message); });
    api.blob(`/v1/projects/${id}/audio-preview`, controller.signal).then((blob) => { if (alive) { objectUrl = URL.createObjectURL(blob); setAudioUrl(objectUrl); } }).catch(() => { if (alive) setAudioUrl(''); });
    return () => { alive = false; controller.abort(); if (objectUrl) URL.revokeObjectURL(objectUrl); if (current) api.request(`/v1/stage-sessions/${current.id}`, { method: 'DELETE' }).catch(() => {}); };
  }, [id, project.revision]);
  useEffect(() => {
    const message = (event: MessageEvent) => { if (event.source !== iframe.current?.contentWindow || event.origin !== session.current?.origin) return;
      if (event.data?.type === 'clickvideo.stage.ready') { setPreviewError(''); setReady(true); iframe.current?.contentWindow?.postMessage({ type: 'clickvideo.stage.seek', timeMs: studio.transport.timeMs }, event.origin); }
      if (event.data?.type === 'clickvideo.stage.error') setPreviewError(event.data.message);
    }; window.addEventListener('message', message); return () => window.removeEventListener('message', message);
  }, []);
  useEffect(() => { if (ready) iframe.current?.contentWindow?.postMessage({ type: 'clickvideo.stage.seek', timeMs }, session.current?.origin); }, [timeMs, ready]);
  useEffect(() => { if (!playing && audio.current && Math.abs(audio.current.currentTime * 1000 - timeMs) > 30) audio.current.currentTime = timeMs / 1000; }, [timeMs, playing]);
  useEffect(() => {
    const sound = audio.current; if (!playing || !ready) { sound?.pause(); return; }
    if (sound && audioUrl) { sound.currentTime = studio.transport.timeMs / 1000; sound.play().catch(() => {}); }
    let frame = 0, start = performance.now(), initial = studio.transport.timeMs;
    const tick = (now: number) => {
      const elapsed = sound && audioUrl && !sound.paused && !muted ? sound.currentTime * 1000 : initial + now - start;
      if (elapsed >= durationMs) { studio.play(false); studio.seek(durationMs); return; }
      studio.seek(elapsed); frame = requestAnimationFrame(tick);
    }; frame = requestAnimationFrame(tick); return () => { cancelAnimationFrame(frame); sound?.pause(); };
  }, [playing, ready, durationMs, audioUrl, muted]);
  const previous = () => { const timeline = editorTimeline(project); const starts = timeline.scenes.map((scene: any) => outputTimeForSource(scene.startMs, timeline.cuts)); studio.seek(starts.filter((start: number) => start < timeMs - 2).at(-1) || 0); };
  return <section className="preview-pane" aria-label="视频预览"><div className="stage-meta"><span><i className="preview-dot"/>实时预览</span><small>{project.canvas.width} × {project.canvas.height} / {project.canvas.fps} fps</small></div>
    <div className="stage-area"><div className="stage-frame" style={{ aspectRatio: `${project.canvas.width}/${project.canvas.height}` }}>
      {src ? <iframe ref={iframe} title="统一视频舞台" src={src} className="stage-iframe" allow="autoplay"/> : <div className="stage-empty"><Icon name="film" size={42}/><h3>先添加一个场景</h3><p>录制操作或拖入视觉场景，开始编排你的作品。</p><button className="secondary" onClick={() => studio.set({ tab: 'scenes' })}>打开场景库</button></div>}
      {src && !ready && !previewError ? <div className="stage-loading"><span className="spinner"/>正在准备预览</div> : null}
      {previewError ? <div className="stage-loading error-text">{previewError}</div> : null}
    </div></div><div className="preview-transport"><span className="aspect-tag">{project.canvas.aspectRatio === 'auto' ? '原始画幅' : project.canvas.aspectRatio}</span><div className="play-controls"><IconButton icon="arrow" label="上一镜" onClick={previous}/><button className="play-button" aria-label={playing ? '暂停预览' : '播放预览'} onClick={() => studio.play()} disabled={!ready}><Icon name={playing ? 'pause' : 'play'} size={19}/></button><IconButton icon="refresh" label="从头播放" onClick={() => studio.seek(0)}/></div><span className="timecode">{formatTime(timeMs, true)} <small>/ {formatTime(durationMs)}</small></span><IconButton icon="volume" label="静音 / 开启预听" disabled={muted} onClick={() => { if (audio.current) audio.current.muted = !audio.current.muted; }}/></div><audio ref={audio} src={audioUrl || undefined} preload="auto" muted={muted}/>
  </section>;
}
