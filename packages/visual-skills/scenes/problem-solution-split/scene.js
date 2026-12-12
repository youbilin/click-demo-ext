import { clamp01, iconSvg, lerp, smoothstep, springPreset } from 'cv/kit';
import { escape, mountSceneShell, rectAnchor } from '../../scene-shared.js';

export function createScene() {
  let content, ctxV2, props, shell, solCol;
  return {
    async init(input = {}, context = {}) {
      props = input;
      ctxV2 = context;
      shell = mountSceneShell(document.getElementById('root'), 'ps-split', context, props);
      content = shell.content;
      const problems = (props.problems || []).slice(0, 5);
      const solutions = (props.solutions || []).slice(0, 5);

      content.innerHTML = `
        <div class="ps-head"><h2>${escape(props.title || '痛点与方案对比')}</h2></div>
        <div class="ps-columns">
          <div class="ps-col ps-problem">
            <div class="ps-col-title"><span class="ps-dot bad"></span>${escape(props.problemTitle || '传统痛点')}</div>
            <ul>${problems.map((text) => `<li class="ps-item"><span class="ps-mark">${iconSvg('x', { size: 18, color: 'var(--cv-danger, #f87171)' })}</span><span class="ps-text">${escape(text)}<i class="ps-strike"></i></span></li>`).join('')}</ul>
          </div>
          <div class="ps-col ps-solution">
            <div class="ps-col-title"><span class="ps-dot good"></span>${escape(props.solutionTitle || '升级方案')}</div>
            <ul>${solutions.map((text) => `<li class="ps-item"><span class="ps-mark">${iconSvg('check', { size: 18, color: 'var(--cv-accent)' })}</span><span class="ps-text">${escape(text)}</span></li>`).join('')}</ul>
          </div>
        </div>
        ${props.takeaway ? `<div class="ps-takeaway">${escape(props.takeaway)}</div>` : ''}
      `;
      solCol = content.querySelector('.ps-solution');
      await document.fonts.ready;
    },
    seek(timeMs, state = {}) {
      shell.renderFrameChrome(timeMs, state);
      const preset = ctxV2.style?.motionPersonality?.springPreset || 'apple-smooth';
      const head = content.querySelector('.ps-head');
      const prob = content.querySelector('.ps-problem');

      const hp = Math.max(0.55, clamp01(springPreset(timeMs + 140, preset, 0)));
      head.style.opacity = hp.toFixed(4);
      const pp = Math.max(0.50, clamp01(springPreset(timeMs + 120, preset, 50)));
      prob.style.opacity = pp.toFixed(4);
      prob.style.transform = `translate(0, ${((1 - pp) * 18).toFixed(2)}px)`;

      const solveCue = shell.ch.atCue('solve', { fallbackRatio: 0.16, durationMs: 480, preset });
      const sp = Math.max(0.35, clamp01(solveCue(timeMs + 120)));
      solCol.style.opacity = sp.toFixed(4);
      solCol.style.transform = `translate(0, ${((1 - sp) * 20).toFixed(2)}px)`;

      const strikeBase = shell.ch.cueTime('strike', 0.34);
      [...content.querySelectorAll('.ps-problem .ps-item')].forEach((el, i) => {
        const ep = Math.max(0.45, clamp01(springPreset(timeMs + 120, preset, i * 70)));
        const strikeP = smoothstep(clamp01((timeMs - (strikeBase + i * 180)) / 320));
        el.querySelector('.ps-strike').style.width = `${(strikeP * 100).toFixed(1)}%`;
        el.style.opacity = (ep * lerp(1, 0.5, strikeP)).toFixed(3);
      });

      [...content.querySelectorAll('.ps-solution .ps-item')].forEach((el, i) => {
        const ep = Math.max(0.28, clamp01(solveCue(timeMs - i * 80 + 180)));
        el.style.opacity = ep.toFixed(3);
        el.style.transform = `translate(${((1 - ep) * 22).toFixed(2)}px, 0)`;
      });

      const take = content.querySelector('.ps-takeaway');
      if (take) {
        const takeFn = shell.ch.atCue('takeaway', { fallbackRatio: 0.58, durationMs: 460, preset });
        const tp = Math.max(0.18, clamp01(takeFn(timeMs + 80)));
        take.style.opacity = tp.toFixed(4);
        take.style.transform = `translateY(${((1 - tp) * 18).toFixed(2)}px)`;
      }
    },
    getFocusAnchor() {
      return rectAnchor(solCol, ctxV2, 'solution');
    },
    destroy() { document.getElementById('root')?.replaceChildren(); },
  };
}
