import { beatPulse, clamp01, iconSvg, lerp, smoothstep, springPreset } from 'cv/kit';
import { escape, mountSceneShell, rectAnchor } from '../../scene-shared.js';

export function createScene() {
  let content, ctxV2, props, shell, nodes = [], activeNode = null;
  return {
    async init(input = {}, context = {}) {
      props = input;
      ctxV2 = context;
      shell = mountSceneShell(document.getElementById('root'), 'timeline-roadmap', context, props);
      content = shell.content;
      const items = (props.milestones || []).slice(0, 6);

      content.innerHTML = `
        <div class="tr-head">
          ${props.badge ? `<div class="badge" style="margin-bottom:1vh;"><span class="cv-ico">${iconSvg('history', { size: 15, color: 'var(--cv-accent)' })}</span>${escape(props.badge)}</div>` : ''}
          <h2>${escape(props.title || '演进路线图')}</h2>
          ${props.subtitle ? `<p>${escape(props.subtitle)}</p>` : ''}
        </div>
        <div class="tr-track-wrap">
          <div class="tr-rail-bg"></div>
          <div class="tr-rail-fill" style="width:10%;"></div>
          <div class="tr-nodes">
            ${items.map((m, i) => `
              <article class="tr-node">
                <div class="tr-date mono">${escape(m.date || `0${i + 1}`)}</div>
                <h3>${escape(m.title)}</h3>
                ${m.detail ? `<p>${escape(m.detail)}</p>` : ''}
              </article>
            `).join('')}
          </div>
        </div>
      `;
      nodes = [...content.querySelectorAll('.tr-node')];
      await document.fonts.ready;
    },
    seek(timeMs, state = {}) {
      shell.renderFrameChrome(timeMs, state);
      const preset = ctxV2.style?.motionPersonality?.springPreset || 'apple-smooth';
      const pulse = beatPulse(state, { decay: 6 });

      const focus = shell.ch.activeIndex({ count: Math.max(1, nodes.length), cuePrefix: 'node-', enterRatio: 0.08, exitRatio: 0.94 }, timeMs);
      const railP = clamp01((focus.index + focus.localProgress) / Math.max(1, nodes.length));
      const fill = content.querySelector('.tr-rail-fill');
      if (fill) fill.style.width = `${(Math.max(8, smoothstep(railP) * 96)).toFixed(1)}%`;

      activeNode = nodes[focus.index] || nodes[0] || null;
      nodes.forEach((node, i) => {
        const sp = Math.max(i === 0 ? 0.55 : 0.28, clamp01(springPreset(timeMs + 120, preset, i * 75)));
        const active = i === focus.index;
        node.classList.toggle('active', active);
        node.style.opacity = sp.toFixed(4);
        node.style.transform = `translateY(${((1 - sp) * 24 + (active ? -10 : 0)).toFixed(2)}px)`;
      });
    },
    getFocusAnchor() {
      return rectAnchor(activeNode, ctxV2, 'milestone');
    },
    destroy() { document.getElementById('root')?.replaceChildren(); },
  };
}
