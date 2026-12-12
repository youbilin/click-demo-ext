import { beatPulse, clamp01, easeOutExpo, iconSvg, lerp, safeRadius, smoothstep, springPreset } from 'cv/kit';
import { arc as d3Arc, curveMonotoneX, line as d3Line, pie as d3Pie } from 'd3-shape';
import { escape, format, mountSceneShell, rectAnchor } from '../../scene-shared.js';

export function createScene() {
  let content, ctxV2, props, shell, stageEl, canvasEl;
  return {
    async init(input = {}, context = {}) {
      props = input;
      ctxV2 = context;
      shell = mountSceneShell(document.getElementById('root'), 'chart-story', context, props);
      content = shell.content;

      content.innerHTML = `
        <div class="cs-head">
          <div>
            ${props.badge ? `<div class="badge" style="margin-bottom:1vh;"><span class="cv-ico">${iconSvg('bar-chart-3', { size: 15, color: 'var(--cv-accent)' })}</span>${escape(props.badge)}</div>` : ''}
            <h2>${escape(props.title || '数据趋势解读')}</h2>
          </div>
          ${props.subtitle ? `<p style="text-align:right;">${escape(props.subtitle)}</p>` : ''}
        </div>
        <div class="cs-stage">
          <canvas class="cs-canvas" width="1280" height="580"></canvas>
          ${props.source ? `<div class="cs-source mono">SOURCE · ${escape(props.source)}${props.unit ? ` · UNIT: ${escape(props.unit)}` : ''}</div>` : ''}
        </div>
      `;
      stageEl = content.querySelector('.cs-stage');
      canvasEl = content.querySelector('.cs-canvas');
      // Match canvas backing resolution to actual rendered CSS box so labels are never squashed
      const rect = canvasEl.getBoundingClientRect();
      const cw = Math.max(480, Math.round((rect.width || (context.width * 0.82)) * 1.5));
      const ch = Math.max(240, Math.round((rect.height || (context.height * 0.48)) * 1.5));
      canvasEl.width = cw;
      canvasEl.height = ch;
      await document.fonts.ready;
    },
    seek(timeMs, state = {}) {
      shell.renderFrameChrome(timeMs, state);
      const preset = ctxV2.style?.motionPersonality?.springPreset || 'snappy-pop';
      const prog = clamp01(state.progress ?? 0);
      const pulse = beatPulse(state, { decay: 6 });

      const ep = Math.max(0.55, clamp01(springPreset(timeMs + 140, preset, 0)));
      stageEl.style.opacity = ep.toFixed(4);
      stageEl.style.transform = `translate(0, ${((1 - ep) * 18).toFixed(2)}px)`;

      const c = canvasEl.getContext('2d');
      const W = canvasEl.width, H = canvasEl.height;
      c.clearRect(0, 0, W, H);

      const cs = getComputedStyle(shell.view);
      const accent = cs.getPropertyValue('--cv-accent').trim() || '#38bdf8';
      const ink = cs.getPropertyValue('--cv-ink').trim() || '#f8fafc';
      const muted = cs.getPropertyValue('--cv-muted').trim() || '#94a3b8';
      const lineCol = cs.getPropertyValue('--cv-line').trim() || '#243248';
      const mark = cs.getPropertyValue('--cv-mark').trim() || '#f5b841';

      const data = Array.isArray(props.data) && props.data.length
        ? props.data
        : [{ label: 'Q1', value: 42 }, { label: 'Q2', value: 68 }, { label: 'Q3', value: 91 }, { label: 'Q4', value: 124 }];
      const chartType = props.chartType || props.variant || 'bar';
      const focus = shell.ch.activeIndex({ count: data.length, cuePrefix: 'item-', enterRatio: 0.16, exitRatio: 0.94 }, timeMs);
      const highlightIdx = props.highlightIndex !== undefined ? props.highlightIndex : focus.index;
      const unit = props.unit || '';

      if (chartType === 'donut') {
        const cx = W * 0.36, cy = H * 0.50;
        const outerR = Math.min(W * 0.28, H * 0.42);
        const innerR = outerR * 0.58;
        const palette = [accent, mark, '#818cf8', '#34d399', '#fb7185', '#f97316'];
        const arcs = d3Pie().sort(null).value((d) => Math.max(0.01, Number(d.value) || 0))(data);
        const sweep = Math.max(0.18, easeOutExpo(clamp01((prog + 0.08) * 1.45)));

        c.save();
        c.translate(cx, cy);
        arcs.forEach((a, i) => {
          const active = i === highlightIdx;
          const gen = d3Arc().innerRadius(innerR).outerRadius(outerR + (active ? 10 + pulse * 6 : 0)).cornerRadius(6);
          const pStr = gen({ ...a, startAngle: a.startAngle * sweep, endAngle: a.endAngle * sweep });
          c.fillStyle = palette[i % palette.length];
          c.globalAlpha = active ? 1 : 0.62;
          c.fill(new Path2D(pStr));
        });
        c.globalAlpha = 1;
        c.fillStyle = ink;
        c.font = '800 44px "JetBrains Mono", monospace';
        c.textAlign = 'center';
        c.textBaseline = 'middle';
        const sel = data[highlightIdx] || data[0];
        c.fillText(`${format(sel.value)}${unit}`, 0, -8);
        c.fillStyle = muted;
        c.font = '600 22px Inter, sans-serif';
        c.fillText(String(sel.label || ''), 0, 32);
        c.restore();

        // Right-side legend
        data.forEach((d, i) => {
          const ly = H * 0.22 + i * 64;
          const active = i === highlightIdx;
          c.fillStyle = palette[i % palette.length];
          c.fillRect(W * 0.66, ly - 10, 18, 18);
          c.fillStyle = active ? ink : muted;
          c.font = `${active ? 700 : 500} 24px Inter, sans-serif`;
          c.textAlign = 'left';
          c.fillText(`${d.label}  —  ${format(d.value)}${unit}`, W * 0.66 + 32, ly + 6);
        });
        return;
      }

      // Cartesian grid for bar / grouped-bar / line / area
      const padL = 112, padR = 40, padT = 56, padB = 68;
      const plotW = W - padL - padR;
      const plotH = H - padT - padB;
      const maxVal = Math.max(1, ...data.map((d) => Math.max(Number(d.value) || 0, Number(d.compare) || 0))) * 1.12;

      c.strokeStyle = lineCol;
      c.lineWidth = 1;
      c.font = '500 18px "JetBrains Mono", monospace';
      c.fillStyle = muted;
      c.textAlign = 'right';
      for (let gIdx = 0; gIdx <= 4; gIdx += 1) {
        const y = padT + plotH * (1 - gIdx / 4);
        c.beginPath(); c.moveTo(padL, y); c.lineTo(W - padR, y); c.stroke();
        c.fillText(format(Math.round((maxVal * gIdx) / 4)), padL - 14, y + 6);
      }

      if (chartType === 'line' || chartType === 'area') {
        const xFor = (i) => padL + (i / Math.max(1, data.length - 1)) * plotW;
        const yFor = (v) => padT + plotH * (1 - (Number(v) || 0) / maxVal);
        const reveal = Math.max(0.18, easeOutExpo(clamp01((prog + 0.06) * 1.5)));
        const pathStr = d3Line((_, i) => xFor(i), (d) => yFor(d.value)).curve(curveMonotoneX)(data);

        c.save();
        c.beginPath(); c.rect(padL, 0, plotW * reveal + 16, H); c.clip();
        if (chartType === 'area') {
          const grad = c.createLinearGradient(0, padT, 0, padT + plotH);
          grad.addColorStop(0, `${accent}55`);
          grad.addColorStop(1, `${accent}00`);
          c.beginPath();
          c.moveTo(xFor(0), padT + plotH);
          data.forEach((d, i) => c.lineTo(xFor(i), yFor(d.value)));
          c.lineTo(xFor(data.length - 1), padT + plotH);
          c.closePath();
          c.fillStyle = grad;
          c.fill();
        }
        c.strokeStyle = accent;
        c.lineWidth = 5;
        c.stroke(new Path2D(pathStr));
        c.restore();

        data.forEach((d, i) => {
          const x = xFor(i), y = yFor(d.value);
          const active = i === highlightIdx;
          c.fillStyle = muted;
          c.textAlign = 'center';
          c.font = '600 20px Inter, sans-serif';
          c.fillText(String(d.label || ''), x, H - 24);
          if (i / Math.max(1, data.length - 1) <= reveal + 0.02) {
            const rad = safeRadius(active ? 10 + pulse * 4 : 6);
            c.fillStyle = active ? mark : accent;
            c.beginPath(); c.arc(x, y, rad, 0, Math.PI * 2); c.fill();
            if (active) {
              c.fillStyle = ink;
              c.font = '700 22px "JetBrains Mono", monospace';
              c.fillText(`${format(d.value)}${unit}`, x, y - 20);
            }
          }
        });
      } else {
        // Bar or grouped-bar chart
        const slotW = plotW / Math.max(1, data.length);
        const grouped = chartType === 'grouped-bar' || data.some((d) => Number.isFinite(Number(d.compare)));
        const barW = Math.min(grouped ? 44 : 84, slotW * (grouped ? 0.34 : 0.56));

        data.forEach((d, i) => {
          const grow = Math.max(0.18, easeOutExpo(clamp01((prog + 0.08 - i * 0.05) / 0.45)));
          const active = i === highlightIdx;
          const cx = padL + slotW * (i + 0.5);
          const bh = Math.max(6, ((Number(d.value) || 0) / maxVal) * plotH * grow);
          const bx = grouped ? cx - barW - 4 : cx - barW / 2;
          const by = padT + plotH - bh;

          c.fillStyle = active ? accent : `${accent}66`;
          c.beginPath();
          c.roundRect(bx, by, barW, bh, [8, 8, 2, 2]);
          c.fill();

          if (grouped && Number.isFinite(Number(d.compare))) {
            const ch = Math.max(6, (Number(d.compare) / maxVal) * plotH * grow);
            c.fillStyle = active ? mark : `${mark}66`;
            c.beginPath();
            c.roundRect(cx + 4, padT + plotH - ch, barW, ch, [8, 8, 2, 2]);
            c.fill();
          }

          c.fillStyle = active ? ink : muted;
          c.textAlign = 'center';
          c.font = `${active ? 700 : 500} 20px Inter, sans-serif`;
          c.fillText(String(d.label || ''), cx, H - 24);

          c.fillStyle = active ? accent : muted;
          c.font = '700 20px "JetBrains Mono", monospace';
          const dispVal = Number.isInteger(Number(d.value)) ? Math.round(Number(d.value || 0) * grow) : Number(d.value || 0) * grow;
          c.fillText(`${format(dispVal)}${unit}`, bx + barW / 2, by - 12);
        });
      }
    },
    getFocusAnchor() {
      return rectAnchor(stageEl, ctxV2, 'chart');
    },
    destroy() { document.getElementById('root')?.replaceChildren(); },
  };
}
