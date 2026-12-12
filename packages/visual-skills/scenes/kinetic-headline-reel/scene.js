import { beatPulse, clamp01, scrollingTape, springPreset } from 'cv/kit';
import { escape, mountSceneShell, rectAnchor } from '../../scene-shared.js';

export function createScene() {
  let content, ctxV2, props, shell, wordEl, subEl, tapeCanvas, dots = [], beats = [];
  return {
    async init(input = {}, context = {}) {
      props = input;
      ctxV2 = context;
      shell = mountSceneShell(document.getElementById('root'), 'kinetic-reel', context, props);
      content = shell.content;
      beats = Array.isArray(props.beats) && props.beats.length
        ? props.beats.slice(0, 6)
        : [{ headline: 'FAST', sub: '60FPS Pipeline' }, { headline: 'PRECISE', sub: 'Word-Level Cues' }, { headline: 'STUDIO', sub: 'Zero Compromise' }];

      tapeCanvas = document.createElement('canvas');
      tapeCanvas.className = 'kr-canvas';
      tapeCanvas.width = context.width || 1920;
      tapeCanvas.height = context.height || 1080;
      shell.view.insertBefore(tapeCanvas, content);

      content.innerHTML = `
        <div class="kr-stage">
          ${props.kicker ? `<div class="badge mono">${escape(props.kicker)}</div>` : ''}
          <div class="kr-slots" style="position:relative;width:100%;min-height:28vh;display:grid;place-items:center;">${beats.map((b, idx) => `<div class="kr-slot" data-idx="${idx}" style="grid-area:1/1;display:flex;flex-direction:column;align-items:center;gap:2.2vh;visibility:${idx === 0 ? 'visible' : 'hidden'};"><div class="kr-word" style="color:${b.accent ? 'var(--cv-accent)' : 'var(--cv-ink)'}">${escape(b.headline || '')}</div><div class="kr-sub">${escape(b.sub || '')}</div></div>`).join('')}</div>
          <div class="kr-dots">${beats.map(() => '<i></i>').join('')}</div>
        </div>
      `;
      wordEl = content.querySelector('.kr-slots');
      subEl = null;
      dots = [...content.querySelectorAll('.kr-dots i')];
      await document.fonts.ready;
    },
    seek(timeMs, state = {}) {
      shell.renderFrameChrome(timeMs, state);
      const pulse = beatPulse(state, { decay: 5 });
      const focus = shell.ch.activeIndex({ count: beats.length, cuePrefix: 'beat-', enterRatio: 0.02, exitRatio: 0.96 }, timeMs);
      const beatStart = focus.starts[focus.index] || 0;
      const localMs = Math.max(0, timeMs - beatStart) + 90;
      const slam = springPreset(localMs, 'punch-slam', 0);

      const slots = [...content.querySelectorAll('.kr-slot')];
      slots.forEach((slot, idx) => {
        const active = idx === focus.index;
        slot.style.visibility = active ? 'visible' : 'hidden';
        const w = slot.querySelector('.kr-word');
        const s = slot.querySelector('.kr-sub');
        w.style.opacity = active ? Math.max(0.55, clamp01(slam * 1.4)).toFixed(4) : '0';
        w.style.transform = active ? `translateY(${Math.round((1 - clamp01(slam)) * -28)}px)` : 'translateY(0px)';
        s.style.opacity = active ? Math.max(0.4, clamp01(slam)).toFixed(4) : '0';
      });

      dots.forEach((dot, i) => dot.classList.toggle('on', i === focus.index));

      // Kinetic diagonal ticker tape in ticker-burst variant (or alternating beats)
      const g = tapeCanvas.getContext('2d');
      g.clearRect(0, 0, tapeCanvas.width, tapeCanvas.height);
      if (props.variant === 'ticker-burst' || focus.index % 2 === 1) {
        const cs = getComputedStyle(shell.view);
        const accent = cs.getPropertyValue('--cv-accent').trim() || '#ddf53d';
        const bg = cs.getPropertyValue('--cv-bg').trim() || '#0e0f0e';
        const inkOnAccent = cs.getPropertyValue('--cv-ink-on-accent').trim() || '#0e0f0e';
        const fg = accent.toLowerCase() === inkOnAccent.toLowerCase() ? bg : inkOnAccent;
        scrollingTape(g, timeMs, {
          y: 0.78,
          angleDeg: -2.0,
          bg: accent,
          fg,
          words: beats.map((b) => String(b.headline || '')).filter(Boolean),
          speed: 220,
          heightPx: Math.max(36, Math.round(tapeCanvas.height * 0.048)),
          alpha: 0.94,
        });
      }
    },
    getFocusAnchor() {
      return rectAnchor(wordEl, ctxV2, 'headline');
    },
    destroy() { document.getElementById('root')?.replaceChildren(); },
  };
}
