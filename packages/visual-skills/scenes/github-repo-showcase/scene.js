import { beatPulse, clamp01, iconSvg, lerp, odometerValue, safeRadius, smoothstep, springPreset } from 'cv/kit';
import { escape, mountSceneShell, rectAnchor } from '../../scene-shared.js';

export function createScene() {
  let content, ctxV2, props, shell, visualCard;
  return {
    async init(input = {}, context = {}) {
      props = input;
      ctxV2 = context;
      shell = mountSceneShell(document.getElementById('root'), 'repo', context, props);
      content = shell.content;

      const langs = props.languages || [];
      content.innerHTML = `
        <div class="repo-copy">
          <div class="badge"><span class="cv-ico">${iconSvg('git-branch', { size: 16, color: 'var(--cv-accent)' })}</span>${escape(props.owner || 'GitHub')}</div>
          <h1>${escape(props.name || '开源项目')}</h1>
          ${props.description ? `<p>${escape(props.description)}</p>` : ''}
          <div class="tags">${(props.highlights || []).map((tag) => `<span class="tag"><span class="cv-ico">${iconSvg('sparkles', { size: 14, color: 'var(--cv-accent)' })}</span>${escape(tag)}</span>`).join('')}</div>
        </div>
        <div class="repo-visual">
          <div class="meta" style="display:flex;align-items:center;gap:8px;"><span class="cv-ico">${iconSvg('star', { size: 18, color: 'var(--cv-accent)' })}</span>GitHub Stars</div>
          <div class="star-number">0</div>
          <canvas class="chart" width="600" height="260"></canvas>
          <div class="language-bar">${langs.map((lang) => `<span class="lang-seg" data-flex="${Math.max(0, Number(lang.percent) || 0)}" style="flex:0;background:${/^#[0-9a-f]{6}$/i.test(lang.color) ? lang.color : 'var(--cv-accent)'}"></span>`).join('')}</div>
          <div class="tags">${langs.map((lang) => `<span class="meta mono">${escape(lang.name)} ${escape(lang.percent)}%</span>`).join('')}</div>
        </div>
      `;
      visualCard = content.querySelector('.repo-visual');
      await document.fonts.ready;
    },
    seek(timeMs, state = {}) {
      shell.renderFrameChrome(timeMs, state);
      const preset = ctxV2.style?.motionPersonality?.springPreset || 'apple-smooth';
      const prog = clamp01(state.progress ?? 0);
      const pulse = beatPulse(state, { decay: 6 });

      const copy = content.querySelector('.repo-copy');
      const cp = Math.max(0.55, clamp01(springPreset(timeMs + 140, preset, 0)));
      copy.style.opacity = cp.toFixed(4);
      copy.style.transform = `translate(0, ${((1 - cp) * 20).toFixed(2)}px)`;

      const vp = Math.max(0.5, clamp01(springPreset(timeMs + 100, preset, 80)));
      visualCard.style.opacity = vp.toFixed(4);
      visualCard.style.transform = `translateY(${((1 - vp) * 26).toFixed(2)}px)`;

      const growthFn = shell.ch.atCue('growth', { fallbackRatio: 0.05, durationMs: Math.max(1200, (ctxV2.durationMs || 4000) * 0.55), preset: 'expo' });
      const gp = Math.max(0.15, clamp01(growthFn(timeMs + 200)));
      const starEl = content.querySelector('.star-number');
      starEl.textContent = new Intl.NumberFormat('en-US').format(Math.round(Number(props.stars || 0) * gp));

      // Animated language proportion bars
      [...content.querySelectorAll('.lang-seg')].forEach((seg) => {
        seg.style.flex = String((Number(seg.dataset.flex) || 0) * Math.max(0.12, gp));
      });

      // Highlight tags staggered on cue:highlights
      const hiTrigger = shell.ch.atCue('highlights', { fallbackRatio: 0.35, durationMs: 420, preset });
      [...content.querySelectorAll('.repo-copy .tag')].forEach((tag, idx) => {
        const tp = Math.max(0.35, clamp01(hiTrigger(timeMs - idx * 70 + 250)));
        tag.style.opacity = tp.toFixed(4);
        tag.style.transform = `translate(0, ${((1 - tp) * 14).toFixed(2)}px)`;
      });

      // Bezier Star Growth Curve with area gradient & pulsing lead beacon
      const chart = content.querySelector('canvas.chart');
      const c = chart.getContext('2d');
      const data = Array.isArray(props.history) && props.history.length >= 2 ? props.history : [0, Math.round((props.stars || 100) * 0.35), props.stars || 100];
      const W = chart.width, H = chart.height;
      const accent = getComputedStyle(shell.view).getPropertyValue('--cv-accent').trim() || '#38bdf8';
      c.clearRect(0, 0, W, H);

      const max = Math.max(1, ...data);
      const end = Math.max(0.12, gp) * (data.length - 1);
      const pts = [];
      for (let i = 0; i <= Math.ceil(end); i += 1) {
        const idx = Math.min(i, end);
        const lo = Math.floor(idx);
        const val = lerp(data[lo], data[Math.min(lo + 1, data.length - 1)], idx - lo);
        pts.push({ x: (idx / Math.max(1, data.length - 1)) * (W - 28) + 14, y: H - 24 - (val / max) * (H - 46) });
      }
      if (pts.length >= 2) {
        const grad = c.createLinearGradient(0, 16, 0, H - 16);
        grad.addColorStop(0, `${accent}55`);
        grad.addColorStop(1, `${accent}00`);
        c.beginPath();
        c.moveTo(pts[0].x, H - 20);
        pts.forEach((pt) => c.lineTo(pt.x, pt.y));
        c.lineTo(pts.at(-1).x, H - 20);
        c.closePath();
        c.fillStyle = grad;
        c.fill();

        c.strokeStyle = accent;
        c.lineWidth = 4;
        c.lineCap = 'round';
        c.lineJoin = 'round';
        c.beginPath();
        pts.forEach((pt, idx) => (idx ? c.lineTo(pt.x, pt.y) : c.moveTo(pt.x, pt.y)));
        c.stroke();

        const tip = pts.at(-1);
        const r = safeRadius(6 + pulse * 4 + Math.sin(prog * Math.PI * 6) * 1.4);
        c.fillStyle = `${accent}44`;
        c.beginPath();
        c.arc(tip.x, tip.y, r * 2.1, 0, Math.PI * 2);
        c.fill();
        c.fillStyle = accent;
        c.beginPath();
        c.arc(tip.x, tip.y, r * 0.85, 0, Math.PI * 2);
        c.fill();
      }
    },
    getFocusAnchor() {
      return rectAnchor(visualCard, ctxV2, 'card');
    },
    destroy() { document.getElementById('root')?.replaceChildren(); },
  };
}
