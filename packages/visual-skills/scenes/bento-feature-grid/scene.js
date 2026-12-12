import { beatPulse, clamp01, iconSvg, smoothstep, springPreset } from 'cv/kit';
import { escape, mountSceneShell, rectAnchor } from '../../scene-shared.js';

const DEFAULT_ICONS = ['zap', 'layers', 'shield-check', 'cpu', 'sparkles', 'rocket'];

export function createScene() {
  let content, ctxV2, props, shell, cards = [], activeCard = null;
  return {
    async init(input = {}, context = {}) {
      props = input;
      ctxV2 = context;
      shell = mountSceneShell(document.getElementById('root'), 'bento', context, props);
      content = shell.content;
      const items = (props.items || []).slice(0, 6);
      const cols = items.length <= 3 ? Math.max(1, items.length) : items.length === 4 ? 2 : 3;

      content.innerHTML = `
        <div class="bento-head">
          ${props.badge ? `<div class="badge"><span class="cv-ico">${iconSvg('layout-grid', { size: 16, color: 'var(--cv-accent)' })}</span>${escape(props.badge)}</div>` : ''}
          <h2>${escape(props.title || '核心能力一览')}</h2>
          ${props.subtitle ? `<p>${escape(props.subtitle)}</p>` : ''}
        </div>
        <div class="bento-grid cols-${cols}">
          ${items.map((item, i) => `
            <article class="bento-card${item.span === 2 && props.variant !== 'uniform-grid' ? ' span-2' : ''}">
              <div class="bento-top">
                <span class="tag"><span class="cv-ico">${iconSvg(item.icon || DEFAULT_ICONS[i % DEFAULT_ICONS.length], { size: 15, color: 'var(--cv-accent)' })}</span>${escape(item.tag || `0${i + 1}`)}</span>
                ${item.metric ? `<strong class="bento-metric mono">${escape(item.metric)}</strong>` : ''}
              </div>
              <h3>${escape(item.title)}</h3>
              ${item.description ? `<p>${escape(item.description)}</p>` : ''}
              <div class="bento-meter"><i style="width:18%;"></i></div>
            </article>
          `).join('')}
        </div>
      `;
      cards = [...content.querySelectorAll('.bento-card')];
      await document.fonts.ready;
    },
    seek(timeMs, state = {}) {
      shell.renderFrameChrome(timeMs, state);
      const preset = ctxV2.style?.motionPersonality?.springPreset || 'apple-smooth';
      const prog = clamp01(state.progress ?? 0);
      const pulse = beatPulse(state, { decay: 6 });

      const head = content.querySelector('.bento-head');
      const hp = Math.max(0.55, clamp01(springPreset(timeMs + 140, preset, 0)));
      head.style.opacity = hp.toFixed(4);
      head.style.transform = `translate(0, ${((1 - hp) * 18).toFixed(2)}px)`;

      const focus = shell.ch.activeIndex({ count: Math.max(1, cards.length), cuePrefix: 'card-', enterRatio: 0.14, exitRatio: 0.94 }, timeMs);
      activeCard = cards[focus.index] || cards[0] || null;

      cards.forEach((card, i) => {
        const sp = Math.max(i === 0 ? 0.5 : 0.25, clamp01(springPreset(timeMs + 120, preset, i * 65)));
        const lit = i === focus.index;
        card.classList.toggle('spotlight', lit);
        const meterFill = card.querySelector('.bento-meter > i');
        if (meterFill) {
          const pct = lit ? Math.round(35 + focus.localProgress * 65) : i < focus.index ? 100 : 18;
          meterFill.style.width = `${pct}%`;
        }
        card.style.opacity = sp.toFixed(4);
        card.style.transform = `translateY(${((1 - sp) * 24 + (lit ? -7 : 0)).toFixed(2)}px)`;
      });
    },
    getFocusAnchor() {
      return rectAnchor(activeCard, ctxV2, 'card');
    },
    destroy() { document.getElementById('root')?.replaceChildren(); },
  };
}
