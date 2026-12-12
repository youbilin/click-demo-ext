import { beatPulse, clamp01, lerp, odometerValue, safeRadius, smoothstep, springPreset } from 'cv/kit';
import { curveMonotoneX, line } from 'd3-shape';
import { escape, mountSceneShell, rectAnchor } from '../../scene-shared.js';

export function createScene() {
  let content, ctxV2, props, shell, chartWrap, valEl;
  return {
    async init(input = {}, context = {}) {
      props = input;
      ctxV2 = context;
      shell = mountSceneShell(document.getElementById('root'), 'metric', context, props);
      content = shell.content;

      content.innerHTML = `
        <div class="metric-copy">
          ${props.label ? `<div class="badge mono">${escape(props.label)}</div>` : ''}
          <div class="metric-value">0</div>
          <h2>${escape(props.title || '看见变化')}</h2>
          ${props.subtitle ? `<p>${escape(props.subtitle)}</p>` : ''}
          ${props.source ? `<div class="meta mono" style="margin-top:1.4vh;">SOURCE · ${escape(props.source)}</div>` : ''}
        </div>
        <div class="metric-chart-wrap">
          <canvas class="chart" width="640" height="360" style="height:34vh;margin:0;"></canvas>
        </div>
      `;
      valEl = content.querySelector('.metric-value');
      chartWrap = content.querySelector('.metric-chart-wrap');
      await document.fonts.ready;
    },
    seek(timeMs, state = {}) {
      shell.renderFrameChrome(timeMs, state);
      const preset = ctxV2.style?.motionPersonality?.springPreset || 'snappy-pop';
      const prog = clamp01(state.progress ?? 0);
      const pulse = beatPulse(state, { decay: 6 });

      const peakFn = shell.ch.atCue('peak', { fallbackRatio: 0.04, durationMs: Math.min(2000, Math.max(900, (ctxV2.durationMs || 4000) * 0.5)), preset: 'expo' });
      const p = Math.max(0.12, clamp01(peakFn(timeMs + 180)));
      const dec = Number.isInteger(props.value) && Number.isInteger(props.from || 0) ? 0 : 1;
      odometerValue(valEl, Number(props.from || 0), Number(props.value || 0), p, { suffix: props.unit || '', decimals: dec });

      const wp = Math.max(0.55, clamp01(springPreset(timeMs + 140, preset, 60)));
      chartWrap.style.opacity = wp.toFixed(4);
      chartWrap.style.transform = `translateY(${((1 - wp) * 20).toFixed(2)}px)`;

      const canvas = chartWrap.querySelector('canvas');
      const c = canvas.getContext('2d');
      const W = canvas.width, H = canvas.height;
      const data = Array.isArray(props.series) && props.series.length >= 2
        ? props.series
        : [Number(props.from || 0), lerp(Number(props.from || 0), Number(props.value || 1), 0.45), Number(props.value || 1)];
      const max = Math.max(1, ...data.map((d) => Math.abs(Number(d) || 0)));
      const accent = getComputedStyle(shell.view).getPropertyValue('--cv-accent').trim() || '#38bdf8';
      const lineCol = getComputedStyle(shell.view).getPropertyValue('--cv-line').trim() || '#243248';
      c.clearRect(0, 0, W, H);

      // Subtle reference rules
      c.strokeStyle = lineCol;
      c.globalAlpha = 0.4;
      c.lineWidth = 1;
      for (let r = 1; r <= 3; r += 1) {
        const gy = Math.round((H / 4) * r) + 0.5;
        c.beginPath(); c.moveTo(16, gy); c.lineTo(W - 16, gy); c.stroke();
      }
      c.globalAlpha = 1;

      const xFor = (i) => (i / Math.max(1, data.length - 1)) * (W - 44) + 22;
      const yFor = (d) => H - 34 - ((Number(d) || 0) / max) * (H - 72);
      const pathStr = line((_, i) => xFor(i), (d) => yFor(d)).curve(curveMonotoneX)(data);

      c.save();
      c.beginPath();
      c.rect(0, 0, W * Math.max(0.14, p), H);
      c.clip();

      // Soft area fill underneath curve
      const areaGrad = c.createLinearGradient(0, 20, 0, H - 20);
      areaGrad.addColorStop(0, `${accent}44`);
      areaGrad.addColorStop(1, `${accent}00`);
      c.beginPath();
      c.moveTo(xFor(0), H - 26);
      data.forEach((d, i) => c.lineTo(xFor(i), yFor(d)));
      c.lineTo(xFor(data.length - 1), H - 26);
      c.closePath();
      c.fillStyle = areaGrad;
      c.fill();

      c.strokeStyle = accent;
      c.lineWidth = 5;
      c.lineCap = 'round';
      c.stroke(new Path2D(pathStr));
      c.restore();

      // Traveling spotlight dot along curve throughout scene
      const trackIdx = clamp01(p < 0.99 ? p : 0.25 + prog * 0.75) * (data.length - 1);
      const lo = Math.floor(trackIdx);
      const hi = Math.min(data.length - 1, lo + 1);
      const dx = xFor(trackIdx);
      const dy = yFor(lerp(data[lo], data[hi], trackIdx - lo));
      const r = safeRadius(7 + pulse * 4);
      c.fillStyle = `${accent}40`;
      c.beginPath(); c.arc(dx, dy, r * 2.1, 0, Math.PI * 2); c.fill();
      c.fillStyle = accent;
      c.beginPath(); c.arc(dx, dy, r * 0.85, 0, Math.PI * 2); c.fill();
    },
    getFocusAnchor() {
      return rectAnchor(chartWrap, ctxV2, 'chart');
    },
    destroy() { document.getElementById('root')?.replaceChildren(); },
  };
}
