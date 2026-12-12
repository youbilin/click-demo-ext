import { beatPulse, clamp01, iconSvg, safeRadius, smoothstep, springPreset } from 'cv/kit';
import { escape, mountSceneShell, rectAnchor } from '../../scene-shared.js';

const STEP_ICONS = ['inbox', 'cpu', 'workflow', 'shield-check', 'rocket', 'check-circle-2'];

export function createScene() {
  let content, ctxV2, props, shell, nodes = [], activeNode = null;
  return {
    async init(input = {}, context = {}) {
      props = input;
      ctxV2 = context;
      shell = mountSceneShell(document.getElementById('root'), 'flow', context, props);
      content = shell.content;
      const steps = (props.steps || []).slice(0, 6);

      content.innerHTML = `
        <div class="flow-head">
          <h2>${escape(props.title || '系统工作流')}</h2>
          ${props.subtitle ? `<p>${escape(props.subtitle)}</p>` : ''}
        </div>
        <div class="flow-stage">
          <svg class="flow-lines" viewBox="0 0 1000 120" preserveAspectRatio="none">
            <line class="flow-track" x1="60" y1="60" x2="940" y2="60"/>
            <line class="flow-progress" x1="60" y1="60" x2="120" y2="60"/>
            <circle class="flow-pulse" cx="120" cy="60" r="10"/>
          </svg>
          <div class="flow-nodes">
            ${steps.map((step, i) => `
              <article class="flow-node">
                <div class="flow-step-num mono">
                  <span>0${i + 1}</span>
                  <span class="cv-ico">${iconSvg(step.icon || STEP_ICONS[i % STEP_ICONS.length], { size: 20, color: 'var(--cv-accent)' })}</span>
                </div>
                ${step.badge ? `<span class="badge">${escape(step.badge)}</span>` : ''}
                <h3>${escape(step.title)}</h3>
                ${step.detail ? `<p>${escape(step.detail)}</p>` : ''}
              </article>
            `).join('')}
          </div>
        </div>
      `;
      nodes = [...content.querySelectorAll('.flow-node')];
      await document.fonts.ready;
    },
    seek(timeMs, state = {}) {
      shell.renderFrameChrome(timeMs, state);
      const preset = ctxV2.style?.motionPersonality?.springPreset || 'apple-smooth';
      const pulse = beatPulse(state, { decay: 6 });

      const head = content.querySelector('.flow-head');
      const hp = Math.max(0.55, clamp01(springPreset(timeMs + 140, preset, 0)));
      head.style.opacity = hp.toFixed(4);
      head.style.transform = `translate(0, ${((1 - hp) * 18).toFixed(2)}px)`;

      const focus = shell.ch.activeIndex({ count: Math.max(1, nodes.length), cuePrefix: 'step-', enterRatio: 0.08, exitRatio: 0.94 }, timeMs);
      const denom = Math.max(1, nodes.length - 1);
      const flowP = clamp01((focus.index + focus.localProgress) / Math.max(1, nodes.length));
      const x2 = 60 + 880 * Math.max(0.06, smoothstep(flowP));

      const lineEl = content.querySelector('.flow-progress');
      const pulseEl = content.querySelector('.flow-pulse');
      if (lineEl) lineEl.setAttribute('x2', x2.toFixed(1));
      if (pulseEl) {
        pulseEl.setAttribute('cx', x2.toFixed(1));
        pulseEl.setAttribute('r', safeRadius(8 + pulse * 4).toFixed(2));
      }

      activeNode = nodes[focus.index] || nodes[0] || null;
      nodes.forEach((node, i) => {
        const sp = Math.max(i === 0 ? 0.5 : 0.25, clamp01(springPreset(timeMs + 120, preset, i * 70)));
        const lit = i <= focus.index;
        const active = i === focus.index;
        node.classList.toggle('lit', lit);
        node.classList.toggle('active', active);
        node.style.opacity = sp.toFixed(4);
        node.style.transform = `translateY(${((1 - sp) * 22 + (active ? -8 : 0)).toFixed(2)}px)`;
      });
    },
    getFocusAnchor() {
      return rectAnchor(activeNode, ctxV2, 'node');
    },
    destroy() { document.getElementById('root')?.replaceChildren(); },
  };
}
