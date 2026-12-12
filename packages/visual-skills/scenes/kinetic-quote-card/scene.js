import { beatPulse, clamp01, iconSvg, springPreset } from 'cv/kit';
import { escape, mountSceneShell, rectAnchor } from '../../scene-shared.js';

export function createScene() {
  let content, ctxV2, props, shell, innerEl, waveCanvas;
  return {
    async init(input = {}, context = {}) {
      props = input;
      ctxV2 = context;
      shell = mountSceneShell(document.getElementById('root'), 'kinetic-quote', context, props);
      content = shell.content;

      const quote = String(props.quote || '把复杂留给工具，把表达还给内容。');
      const hi = String(props.highlight || '').trim();
      const renderedQuote = hi && quote.includes(hi)
        ? quote.split(hi).map(escape).join(`<span class="kq-highlight">${escape(hi)}<i class="kq-underline"></i></span>`)
        : escape(quote);
      const italic = props.variant === 'editorial-italic' ? 'font-style:italic;font-family:var(--cv-font-display);' : '';

      content.innerHTML = `
        <div class="kq-inner">
          ${props.kicker ? `<div class="badge"><span class="cv-ico">${iconSvg('quote', { size: 15, color: 'var(--cv-accent)' })}</span>${escape(props.kicker)}</div>` : ''}
          <blockquote class="kq-text" style="${italic}">${renderedQuote}</blockquote>
          <canvas class="kq-wave-canvas" width="160" height="28" style="width:160px;height:28px;"></canvas>
          ${props.author ? `<div class="kq-author meta">— ${escape(props.author)}</div>` : ''}
        </div>
      `;
      innerEl = content.querySelector('.kq-inner');
      waveCanvas = content.querySelector('.kq-wave-canvas');
      await document.fonts.ready;
    },
    seek(timeMs, state = {}) {
      shell.renderFrameChrome(timeMs, state);
      const preset = ctxV2.style?.motionPersonality?.springPreset || 'apple-smooth';
      const pulse = beatPulse(state, { decay: 6 });

      const p = Math.max(0.55, clamp01(springPreset(timeMs + 140, preset, 0)));
      innerEl.style.opacity = p.toFixed(4);
      innerEl.style.transform = `translateY(${Math.round((1 - p) * 24)}px)`;

      const hiFn = shell.ch.atCue('highlight', { fallbackRatio: 0.22, durationMs: 650, preset: 'smooth' });
      const under = content.querySelector('.kq-underline');
      if (under) {
        under.style.transform = 'none';
        under.style.width = `${Math.round(clamp01(hiFn(timeMs)) * 100)}%`;
      }

      // Pure Canvas 2D geometric wave (100% bit-exact deterministic)
      const g = waveCanvas.getContext('2d');
      g.clearRect(0, 0, 160, 28);
      const accent = getComputedStyle(shell.view).getPropertyValue('--cv-accent').trim() || '#38bdf8';
      g.fillStyle = accent;
      g.globalAlpha = 0.78;
      for (let i = 0; i < 11; i += 1) {
        const wave = 0.28 + 0.72 * Math.abs(Math.sin(timeMs / 260 + i * 0.65));
        const h = Math.max(4, Math.round(wave * (18 + pulse * 8)));
        const x = 14 + i * 13;
        const y = Math.round((28 - h) / 2);
        g.fillRect(x, y, 5, h);
      }
    },
    getFocusAnchor() {
      return rectAnchor(innerEl, ctxV2, 'quote');
    },
    destroy() { document.getElementById('root')?.replaceChildren(); },
  };
}
