import { memo, useEffect, useRef, useState } from 'react';
import { api } from '../../api';
export const Waveform = memo(function Waveform({ projectId, src, trimStartMs = 0, durationMs }: { projectId: string; src: string; trimStartMs?: number; durationMs?: number }) {
  const canvas = useRef<HTMLCanvasElement>(null), [data, setData] = useState<any>(null);
  useEffect(() => { const controller = new AbortController(); api.request(`/v1/projects/${projectId}/waveform?src=${encodeURIComponent(src)}`, { signal: controller.signal }).then(setData).catch(() => {}); return () => controller.abort(); }, [projectId, src]);
  useEffect(() => { if (!canvas.current || !data) return; const element = canvas.current;
    const draw = () => { const width = element.clientWidth, height = element.clientHeight, ratio = devicePixelRatio || 1; element.width = width * ratio; element.height = height * ratio;
      const ctx = element.getContext('2d')!; ctx.scale(ratio, ratio); ctx.clearRect(0, 0, width, height); ctx.fillStyle = '#ffd4e7';
      const start = trimStartMs / data.durationMs * data.peaks.length, span = Math.min(durationMs || data.durationMs, data.durationMs - trimStartMs) / data.durationMs * data.peaks.length;
      for (let x = 0; x < width; x += 3) { const value = data.peaks[Math.min(data.peaks.length - 1, Math.floor(start + x / Math.max(1, width) * span))] || 0; const h = Math.max(1, value * height * .88); ctx.fillRect(x, (height - h) / 2, 1.5, h); }
    }; const observer = new ResizeObserver(draw); observer.observe(element); draw(); return () => observer.disconnect();
  }, [data, trimStartMs, durationMs]);
  return <canvas ref={canvas} className="waveform" aria-label={data ? '由音频素材生成的真实波形' : '正在加载音频波形'}/>;
});
