import { clamp01, highlightSweep, iconSvg, springPreset } from 'cv/kit';
import { escape, mountSceneShell, rectAnchor } from '../../scene-shared.js';

export function createScene() {
  let content, ctxV2, props, shell, quoteEl;
  return {
    async init(input = {}, context = {}) {
      props = input;
      ctxV2 = context;
      shell = mountSceneShell(document.getElementById('root'), 'editorial', context, props);
      content = shell.content;

      content.innerHTML = `
        <div class="editorial-copy">
          ${props.source ? `<div class="badge"><span class="cv-ico">${iconSvg('newspaper', { size: 16, color: 'var(--cv-accent)' })}</span>${escape(props.source)}</div>` : ''}
          <h1>${escape(props.title || '值得关注的新进展')}</h1>
          ${props.summary ? `<p>${escape(props.summary)}</p>` : ''}
        </div>
        <div class="editorial-data">
          <div class="quote"><span class="quote-text">${escape(props.quote || '')}</span></div>
          <div class="tags">${(props.facts || []).map((fact) => `<span class="tag">${escape(fact)}</span>`).join('')}</div>
        </div>
      `;
      quoteEl = content.querySelector('.quote-text');
      await document.fonts.ready;
    },
    seek(timeMs, state = {}) {
      shell.renderFrameChrome(timeMs, state);
      const preset = ctxV2.style?.motionPersonality?.springPreset || 'editorial-calm';
      const copy = content.querySelector('.editorial-copy');
      const data = content.querySelector('.editorial-data');
      const cp = Math.max(0.55, clamp01(springPreset(timeMs + 140, preset, 0)));
      const dp = Math.max(0.45, clamp01(springPreset(timeMs + 100, preset, 110)));
      copy.style.opacity = cp.toFixed(4);
      copy.style.transform = `translate(0, ${((1 - cp) * 20).toFixed(2)}px)`;
      data.style.opacity = dp.toFixed(4);
      data.style.transform = `translate(0, ${((1 - dp) * 22).toFixed(2)}px)`;

      const qFn = shell.ch.atCue('quote', { fallbackRatio: 0.16, durationMs: 950, preset: 'smooth' });
      highlightSweep(quoteEl, clamp01(qFn(timeMs)), { mode: 'marker', color: 'color-mix(in srgb, var(--cv-mark, #e6df68) 38%, transparent)' });

      const tags = [...content.querySelectorAll('.tag')];
      const activeIdx = shell.ch.activeIndex({ count: Math.max(1, tags.length), cuePrefix: 'fact-', enterRatio: 0.25, exitRatio: 0.94 }, timeMs).index;
      tags.forEach((tag, i) => {
        const active = i === activeIdx;
        tag.style.borderColor = active ? 'var(--cv-accent)' : 'var(--cv-line)';
        tag.style.transform = active ? 'translate(0, -3px) scale(1.04)' : 'none';
      });
    },
    getFocusAnchor() {
      return rectAnchor(content.querySelector('.editorial-data'), ctxV2, 'quote');
    },
    destroy() { document.getElementById('root')?.replaceChildren(); },
  };
}
