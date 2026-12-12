import { clamp01, drawThread, iconSvg, lerp, safeRadius, smoothstep, springPreset } from 'cv/kit';
import { assetUrl, escape, mountSceneShell, rectAnchor, waitImg } from '../../scene-shared.js';

export function createScene() {
  let content, ctxV2, props, shell, camEl, overlayCanvas, cardEl, stops = [];
  return {
    async init(input = {}, context = {}) {
      props = input;
      ctxV2 = context;
      shell = mountSceneShell(document.getElementById('root'), 'ui-tour', context, props);
      content = shell.content;
      stops = Array.isArray(props.stops) && props.stops.length
        ? props.stops.slice(0, 4)
        : [
          { x: 0.22, y: 0.34, title: '导航侧栏', detail: '一键切换全局模块与资产库', icon: 'sidebar' },
          { x: 0.68, y: 0.56, title: '主工作画布', detail: '实时预览并精准控制每一帧细节', icon: 'monitor' },
        ];

      content.innerHTML = `
        <div class="ut-head" style="display:flex;justify-content:space-between;align-items:flex-end;gap:2vw;">
          <div>
            ${props.badge ? `<div class="badge" style="margin-bottom:.8vh;"><span class="cv-ico">${iconSvg('compass', { size: 15, color: 'var(--cv-accent)' })}</span>${escape(props.badge)}</div>` : ''}
            <h2>${escape(props.title || '界面重点导览')}</h2>
          </div>
          ${props.subtitle ? `<p style="text-align:right;">${escape(props.subtitle)}</p>` : ''}
        </div>
        <div class="ut-viewport">
          <div class="ut-camera">
            ${props.screenshot ? `<img src="${escape(assetUrl(props.screenshot, context))}">` : '<div class="ut-mock"><div class="ut-mock-side"></div><div class="ut-mock-main"><div></div><div></div></div></div>'}
          </div>
          <canvas class="ut-overlay" width="1280" height="720"></canvas>
          <div class="ut-card">
            <div class="ut-card-title"></div>
            <p class="ut-card-body"></p>
          </div>
        </div>
      `;
      camEl = content.querySelector('.ut-camera');
      overlayCanvas = content.querySelector('.ut-overlay');
      cardEl = content.querySelector('.ut-card');
      await Promise.all([...content.querySelectorAll('img')].map(waitImg));
      await document.fonts.ready;
    },
    seek(timeMs, state = {}) {
      shell.renderFrameChrome(timeMs, state);
      const preset = ctxV2.style?.motionPersonality?.springPreset || 'apple-smooth';
      const prog = clamp01(state.progress ?? 0);

      const focus = shell.ch.activeIndex({ count: stops.length, cuePrefix: 'stop-', enterRatio: 0.06, exitRatio: 0.88 }, timeMs);
      const curr = stops[focus.index] || stops[0];
      const prev = stops[Math.max(0, focus.index - 1)] || curr;
      const transP = smoothstep(clamp01(focus.localProgress * 2.8));
      const fx = lerp(prev.x ?? 0.5, curr.x ?? 0.5, transP);
      const fy = lerp(prev.y ?? 0.5, curr.y ?? 0.5, transP);

      // Zoom camera smoothly into active stop, then pull back to overview near tail
      const pullBack = smoothstep(clamp01((prog - 0.88) / 0.12));
      const scale = props.variant === 'overview-pins'
        ? 1.0
        : lerp(1.55, 1.0, pullBack);
      const tx = Math.max(1 - scale, Math.min(0, 0.5 - scale * fx));
      const ty = Math.max(1 - scale, Math.min(0, 0.5 - scale * fy));
      camEl.style.transform = `translate(${(tx * 100).toFixed(2)}%, ${(ty * 100).toFixed(2)}%) scale(${scale.toFixed(4)})`;

      // Projected screen position of current stop inside viewport
      const sx = clamp01(tx + scale * fx);
      const sy = clamp01(ty + scale * fy);
      const cardRight = sx < 0.52;
      const cardLeftPct = cardRight ? Math.min(62, Math.round(sx * 100 + 10)) : Math.max(4, Math.round(sx * 100 - 40));
      const cardTopPct = sy > 0.55 ? Math.max(8, Math.round(sy * 100 - 30)) : Math.min(62, Math.round(sy * 100 + 8));

      cardEl.style.left = `${cardLeftPct}%`;
      cardEl.style.top = `${cardTopPct}%`;
      const cp = Math.max(0.35, clamp01(springPreset(focus.localProgress * 1200 + 120, preset, 0))) * (1 - pullBack * 0.7);
      cardEl.style.opacity = cp.toFixed(4);
      cardEl.querySelector('.ut-card-title').innerHTML = `<span class="cv-ico">${iconSvg(curr.icon || 'target', { size: 18, color: 'var(--cv-accent)' })}</span>${escape(curr.title || '')}`;
      cardEl.querySelector('.ut-card-body').textContent = String(curr.detail || '');

      // Draw animated Bezier leader thread & focus ring on overlay canvas
      const c = overlayCanvas.getContext('2d');
      const W = overlayCanvas.width, H = overlayCanvas.height;
      c.clearRect(0, 0, W, H);
      const accent = getComputedStyle(shell.view).getPropertyValue('--cv-accent').trim() || '#38bdf8';
      const px = sx * W, py = sy * H;
      const cx = ((cardLeftPct + (cardRight ? 2 : 30)) / 100) * W;
      const cy = ((cardTopPct + 10) / 100) * H;

      drawThread(c, { x: px, y: py }, { x: cx, y: cy }, clamp01(focus.localProgress * 2.5) * (1 - pullBack), {
        color: accent, width: 3, arrow: true, dotStart: true, glow: true,
      });

      const r = safeRadius(14 + Math.sin(timeMs / 240) * 3);
      c.strokeStyle = accent;
      c.lineWidth = 3;
      c.beginPath(); c.arc(px, py, r, 0, Math.PI * 2); c.stroke();
    },
    getFocusAnchor() {
      return rectAnchor(cardEl, ctxV2, 'callout');
    },
    destroy() { document.getElementById('root')?.replaceChildren(); },
  };
}
