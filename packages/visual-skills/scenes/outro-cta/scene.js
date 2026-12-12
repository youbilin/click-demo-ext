import { beatPulse, clamp01, iconSvg, microFloat, smoothstep, springPreset } from 'cv/kit';
import { assetUrl, escape, mountSceneShell, rectAnchor, waitImg } from '../../scene-shared.js';

export function createScene() {
  let content, ctxV2, props, shell, addrEl;
  return {
    async init(input = {}, context = {}) {
      props = input;
      ctxV2 = context;
      shell = mountSceneShell(document.getElementById('root'), 'outro', context, props);
      content = shell.content;
      const logoSrc = props.logo || context.style?.logoSrc || '';
      content.innerHTML = `
        ${logoSrc ? `<img class="brand-logo" src="${escape(assetUrl(logoSrc, context))}">` : `<div class="badge"><span class="cv-ico">${iconSvg('rocket', { size: 22, color: 'var(--cv-accent)' })}</span>${escape(context.style?.brandName || 'ClickVideo')}</div>`}
        <h1>${escape(props.title || '现在，开始你的演示')}</h1>
        ${props.subtitle ? `<p>${escape(props.subtitle)}</p>` : ''}
        ${props.url ? `<div class="outro-address mono"><span class="cv-ico">${iconSvg('external-link', { size: 20, color: 'var(--cv-accent)' })}</span>${escape(props.url)}</div>` : ''}
      `;
      addrEl = content.querySelector('.outro-address') || content.querySelector('h1');
      await Promise.all([...content.querySelectorAll('img')].map(waitImg));
      await document.fonts.ready;
    },
    seek(timeMs, state = {}) {
      shell.renderFrameChrome(timeMs, state);
      const preset = ctxV2.style?.motionPersonality?.springPreset || 'apple-smooth';
      const prog = clamp01(state.progress ?? 0);
      const pulse = beatPulse(state, { decay: 6 });
      const floatY = microFloat(timeMs, { ampPx: 5, periodMs: 3200 });

      [...content.children].forEach((el, i) => {
        const p = Math.max(0.45, clamp01(springPreset(timeMs + 140, preset, i * 80)));
        el.style.opacity = p.toFixed(4);
        el.style.transform = `translate(0, ${((1 - p) * 20 + floatY * 0.35).toFixed(2)}px)`;
      });
      const ctaTrigger = shell.ch.atCue('cta', { fallbackRatio: 0.35, durationMs: 600, preset });
      const cp = clamp01(ctaTrigger(timeMs));
      const addr = content.querySelector('.outro-address');
      if (addr) {
        addr.style.borderColor = cp > 0.35 ? 'var(--cv-accent)' : 'var(--cv-line)';
      }
      content.style.opacity = (1 - smoothstep(clamp01((prog - 0.90) / 0.10)) * 0.85).toFixed(4);
    },
    getFocusAnchor() {
      return rectAnchor(addrEl, ctxV2, 'cta');
    },
    destroy() { document.getElementById('root')?.replaceChildren(); },
  };
}
