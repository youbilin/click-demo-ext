import { beatPulse, clamp01, iconSvg, lerp, odometerValue, smoothstep, springPreset } from 'cv/kit';
import { escape, format, mountSceneShell, rectAnchor } from '../../scene-shared.js';

export function createScene() {
  let content, ctxV2, props, shell, rows = [], activeRowEl = null;
  return {
    async init(input = {}, context = {}) {
      props = input;
      ctxV2 = context;
      shell = mountSceneShell(document.getElementById('root'), 'rank-layout', context, props);
      content = shell.content;
      const items = (props.items || []).slice(0, 8);
      const maxVal = Math.max(1, ...items.map((it) => Number(it.stars) || parseFloat(String(it.value || '').replace(/[^\d.]/g, '')) || 1));

      content.innerHTML = `
        <div class="rank-heading">
          ${props.edition ? `<div class="badge"><span class="cv-ico">${iconSvg('trophy', { size: 16, color: 'var(--cv-accent)' })}</span>${escape(props.edition)}</div>` : ''}
          <h1>${escape(props.title || '本周开源榜单')}</h1>
          ${props.subtitle ? `<p>${escape(props.subtitle)}</p>` : ''}
        </div>
        <div class="ranking">
          ${items.map((item, i) => {
            const num = Number(item.stars);
            const pct = Math.max(14, Math.min(100, Math.round(((Number.isFinite(num) ? num : parseFloat(String(item.value || '').replace(/[^\d.]/g, '')) || (items.length - i)) / maxVal) * 100)));
            return `<article class="rank-row" data-pct="${pct}" data-stars="${Number.isFinite(num) ? num : ''}" data-raw="${escape(item.value || '')}">
              <div class="rank-bar-bg" style="width:${Math.round(pct * 0.25)}%"></div>
              <span class="rank-number mono">${String(i + 1).padStart(2, '0')}</span>
              <div>
                <div class="rank-name">${escape(item.name)}</div>
                ${item.description ? `<div class="rank-desc">${escape(item.description)}</div>` : ''}
              </div>
              <span class="rank-val meta mono">${escape(Number.isFinite(num) ? format(num) : (item.value || ''))}</span>
            </article>`;
          }).join('')}
        </div>
      `;
      rows = [...content.querySelectorAll('.rank-row')];
      await document.fonts.ready;
    },
    seek(timeMs, state = {}) {
      shell.renderFrameChrome(timeMs, state);
      const preset = ctxV2.style?.motionPersonality?.springPreset || 'apple-smooth';
      const prog = clamp01(state.progress ?? 0);
      const pulse = beatPulse(state, { decay: 6 });
      const head = content.querySelector('.rank-heading');
      const hp = Math.max(0.55, clamp01(springPreset(timeMs + 140, preset, 0)));
      head.style.opacity = hp.toFixed(4);
      head.style.transform = `translate(0, ${((1 - hp) * 18).toFixed(2)}px)`;

      const cueFocus = shell.ch.activeIndex({ count: Math.max(1, rows.length), cuePrefix: 'item-', enterRatio: 0.14, exitRatio: 0.94 }, timeMs);
      const activeIdx = props.activeIndex !== undefined ? Math.max(0, Math.min(rows.length - 1, props.activeIndex)) : cueFocus.index;
      activeRowEl = rows[activeIdx] || rows[0] || null;

      rows.forEach((el, i) => {
        const sp = Math.max(i === 0 ? 0.45 : 0.18, clamp01(springPreset(timeMs + 120, preset, i * 70)));
        const isSel = i === activeIdx;
        el.classList.toggle('selected', isSel);
        const targetPct = Number(el.dataset.pct) || 50;
        const barGrow = smoothstep(clamp01((prog - i * 0.05) / 0.42));
        const bg = el.querySelector('.rank-bar-bg');
        if (bg) bg.style.width = `${(targetPct * lerp(0.22, 1, barGrow)).toFixed(1)}%`;

        const stars = el.dataset.stars;
        if (stars !== '') {
          const valEl = el.querySelector('.rank-val');
          odometerValue(valEl, 0, Number(stars), clamp01(barGrow * 1.1), { comma: true });
        }

        const shiftX = Math.round((1 - sp) * 44 - (isSel ? 6 : 0));
        el.style.opacity = sp.toFixed(4);
        el.style.transform = `translateX(${shiftX}px)`;
      });
    },
    getFocusAnchor() {
      return rectAnchor(activeRowEl, ctxV2, 'rank-row');
    },
    destroy() { document.getElementById('root')?.replaceChildren(); },
  };
}
