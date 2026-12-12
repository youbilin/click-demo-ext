import { beatPulse, clamp01, iconSvg, lerp, smoothstep, springPreset } from 'cv/kit';
import { assetUrl, escape, mountSceneShell, rectAnchor, waitImg, windowBar } from '../../scene-shared.js';

export function createScene() {
  let content, ctxV2, props, shell, reticleEl;
  return {
    async init(input = {}, context = {}) {
      props = input;
      ctxV2 = context;
      shell = mountSceneShell(document.getElementById('root'), 'spotlight-card', context, props);
      content = shell.content;
      const fx = props.focusX ?? 0.5;
      const fy = props.focusY ?? 0.48;
      const fw = props.focusW ?? 0.34;
      const fh = props.focusH ?? 0.28;

      content.innerHTML = `
        <div class="sp-head">
          ${props.badge ? `<span class="badge"><span class="cv-ico">${iconSvg('crosshair', { size: 15, color: 'var(--cv-accent)' })}</span>${escape(props.badge)}</span>` : ''}
          <h2>${escape(props.title || '核心功能聚焦')}</h2>
          ${props.subtitle ? `<p>${escape(props.subtitle)}</p>` : ''}
        </div>
        <div class="sp-window">
          ${windowBar(props.windowTitle || 'Live Preview')}
          <div class="sp-canvas">
            ${props.screenshot ? `<img class="sp-img" src="${escape(assetUrl(props.screenshot, context))}">` : '<div class="sp-placeholder"><div class="sp-mock-grid"><span></span><span></span><span></span><span></span></div></div>'}
            <div class="sp-scanline"></div>
            <div class="sp-reticle" style="left:${((fx - fw / 2) * 100).toFixed(2)}%;top:${((fy - fh / 2) * 100).toFixed(2)}%;width:${(fw * 100).toFixed(2)}%;height:${(fh * 100).toFixed(2)}%">
              ${props.callout ? `<span class="sp-callout">${escape(props.callout)}</span>` : ''}
            </div>
          </div>
        </div>
      `;
      reticleEl = content.querySelector('.sp-reticle');
      await Promise.all([...content.querySelectorAll('img')].map(waitImg));
      await document.fonts.ready;
    },
    seek(timeMs, state = {}) {
      shell.renderFrameChrome(timeMs, state);
      const preset = ctxV2.style?.motionPersonality?.springPreset || 'apple-smooth';
      const prog = clamp01(state.progress ?? 0);
      const pulse = beatPulse(state, { decay: 6 });

      const head = content.querySelector('.sp-head');
      const hp = Math.max(0.55, clamp01(springPreset(timeMs + 140, preset, 0)));
      head.style.opacity = hp.toFixed(4);
      head.style.transform = `translate(0, ${((1 - hp) * 16).toFixed(2)}px)`;

      const win = content.querySelector('.sp-window');
      const wp = Math.max(0.5, clamp01(springPreset(timeMs + 110, preset, 70)));
      win.style.opacity = wp.toFixed(4);
      win.style.transform = `translateY(${((1 - wp) * 24).toFixed(2)}px)`;

      const scan = content.querySelector('.sp-scanline');
      const scanY = (prog * 140 - 20) % 120;
      scan.style.top = `${scanY.toFixed(2)}%`;
      scan.style.opacity = (0.32 + Math.sin(prog * Math.PI) * 0.55).toFixed(3);

      const spotFn = shell.ch.atCue('spot', { fallbackRatio: 0.16, durationMs: 520, preset });
      const rp = Math.max(0.25, clamp01(spotFn(timeMs + 80)));
      reticleEl.style.opacity = rp.toFixed(3);
      reticleEl.style.transform = `scale(${(lerp(1.14, 1, rp) + pulse * 0.022).toFixed(4)})`;
    },
    getFocusAnchor() {
      return rectAnchor(reticleEl, ctxV2, 'reticle');
    },
    destroy() { document.getElementById('root')?.replaceChildren(); },
  };
}
