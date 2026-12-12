import { clamp01, lerp, smoothstep, springPreset } from 'cv/kit';
import { assetUrl, escape, mountSceneShell, rectAnchor, waitImg } from '../../scene-shared.js';

export function createScene() {
  let content, ctxV2, props, shell, frameEl;
  return {
    async init(input = {}, context = {}) {
      props = input;
      ctxV2 = context;
      shell = mountSceneShell(document.getElementById('root'), 'compare', context, props);
      content = shell.content;

      const bImg = props.beforeImage ? `<img src="${escape(assetUrl(props.beforeImage, context))}">` : `<span>${escape(props.beforeLabel || 'Before')}</span>`;
      const aImg = props.afterImage ? `<img src="${escape(assetUrl(props.afterImage, context))}">` : `<span style="color:var(--cv-accent);">${escape(props.afterLabel || 'After')}</span>`;
      content.innerHTML = `
        <h2>${escape(props.title || '前后变化，一眼看清')}</h2>
        <div class="compare-frame">
          <div class="compare-pane before">${bImg}<div class="compare-label">${escape(props.beforeLabel || 'Before')}</div></div>
          <div class="compare-pane after" style="background:color-mix(in srgb, var(--cv-surface) 92%, var(--cv-accent) 8%);">${aImg}<div class="compare-label">${escape(props.afterLabel || 'After')}</div></div>
          <div class="compare-handle"><span class="compare-knob">↔</span></div>
        </div>
      `;
      frameEl = content.querySelector('.compare-frame');
      await Promise.all([...content.querySelectorAll('img')].map(waitImg));
      await document.fonts.ready;
    },
    seek(timeMs, state = {}) {
      shell.renderFrameChrome(timeMs, state);
      const preset = ctxV2.style?.motionPersonality?.springPreset || 'apple-smooth';
      const prog = clamp01(state.progress ?? 0);
      const ep = Math.max(0.55, clamp01(springPreset(timeMs + 140, preset, 0)));
      frameEl.style.opacity = ep.toFixed(4);
      frameEl.style.transform = `translate(0, ${((1 - ep) * 20).toFixed(2)}px)`;

      const revealAt = shell.ch.cueTime('reveal', 0.25) / Math.max(1, ctxV2.durationMs || 4000);
      const sweep = prog < revealAt
        ? lerp(0.55, 0.82, smoothstep(prog / Math.max(0.05, revealAt)))
        : prog < 0.65
          ? lerp(0.82, 0.16, smoothstep((prog - revealAt) / Math.max(0.1, 0.65 - revealAt)))
          : lerp(0.16, 0.24, smoothstep((prog - 0.65) / 0.35));

      content.querySelector('.after').style.clipPath = `inset(0 0 0 ${(sweep * 100).toFixed(2)}%)`;
      content.querySelector('.compare-handle').style.left = `${(sweep * 100).toFixed(2)}%`;
    },
    getFocusAnchor() {
      return rectAnchor(frameEl, ctxV2, 'compare');
    },
    destroy() { document.getElementById('root')?.replaceChildren(); },
  };
}
