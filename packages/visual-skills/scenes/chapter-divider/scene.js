import { beatPulse, clamp01, iconSvg, lerp, scrollingTape, smoothstep, springPreset } from 'cv/kit';
import { escape, mountSceneShell, rectAnchor } from '../../scene-shared.js';

export function createScene() {
  let content, ctxV2, props, shell, h1El, tapeCanvas;
  return {
    async init(input = {}, context = {}) {
      props = input;
      ctxV2 = context;
      shell = mountSceneShell(document.getElementById('root'), 'chapter-divider', context, props);
      content = shell.content;
      const num = String(props.number || '01').padStart(2, '0');
      const chapters = Array.isArray(props.chapters) ? props.chapters : [];

      if (props.variant === 'tape-slam') {
        tapeCanvas = document.createElement('canvas');
        tapeCanvas.className = 'cd-tape-canvas';
        tapeCanvas.width = context.width || 1920;
        tapeCanvas.height = context.height || 1080;
        shell.view.insertBefore(tapeCanvas, content);
      }

      content.innerHTML = `
        <div class="cd-num-bg mono">${escape(num)}</div>
        <div class="badge"><span class="cv-ico">${iconSvg(props.icon || 'bookmark', { size: 16, color: 'var(--cv-accent)' })}</span>CHAPTER ${escape(num)}</div>
        <h1>${escape(props.title || '核心章节')}</h1>
        ${props.subtitle ? `<p>${escape(props.subtitle)}</p>` : ''}
        ${chapters.length ? `<div class="cd-index-list">${chapters.map((ch, idx) => `<span class="cd-index-item${idx === (props.activeChapter ?? 0) ? ' active' : ''}">${escape(ch)}</span>`).join('')}</div>` : ''}
      `;
      h1El = content.querySelector('h1');
      await document.fonts.ready;
    },
    seek(timeMs, state = {}) {
      shell.renderFrameChrome(timeMs, state);
      const preset = ctxV2.style?.motionPersonality?.springPreset || 'punch-slam';
      const prog = clamp01(state.progress ?? 0);
      const pulse = beatPulse(state, { decay: 6 });

      const bgNum = content.querySelector('.cd-num-bg');
      if (bgNum) {
        bgNum.style.transform = `translate(${Math.round(lerp(24, -18, smoothstep(prog)))}px, -50%)`;
      }

      const tEff = timeMs + 140;
      const p = Math.max(0.55, clamp01(springPreset(tEff, preset, 0)));
      h1El.style.opacity = p.toFixed(4);
      h1El.style.transform = `translate(0, ${((1 - p) * 28).toFixed(2)}px)`;

      const sub = content.querySelector('p');
      if (sub) {
        const sp = Math.max(0.35, clamp01(springPreset(tEff, preset, 90)));
        sub.style.opacity = sp.toFixed(4);
        sub.style.transform = `translate(0, ${((1 - sp) * 20).toFixed(2)}px)`;
      }

      if (tapeCanvas) {
        const g = tapeCanvas.getContext('2d');
        g.clearRect(0, 0, tapeCanvas.width, tapeCanvas.height);
        const accent = getComputedStyle(shell.view).getPropertyValue('--cv-accent').trim() || '#ddf53d';
        const inkOnAccent = getComputedStyle(shell.view).getPropertyValue('--cv-ink-on-accent').trim() || '#0e0f0e';
        scrollingTape(g, timeMs, {
          y: 0.16,
          angleDeg: -2.2,
          bg: accent,
          fg: inkOnAccent,
          words: [String(props.title || 'CHAPTER').toUpperCase(), `CH ${props.number || '01'}`],
          speed: 190,
          heightPx: Math.max(36, Math.round(tapeCanvas.height * 0.048)),
          alpha: 0.9,
        });
      }
    },
    getFocusAnchor() {
      return rectAnchor(h1El, ctxV2, 'chapter');
    },
    destroy() { document.getElementById('root')?.replaceChildren(); },
  };
}
