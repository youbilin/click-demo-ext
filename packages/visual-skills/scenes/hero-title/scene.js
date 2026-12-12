import { beatPulse, clamp01, easeOutExpo, iconSvg, lerp, microFloat, smoothstep, splitTextUnits, springPreset } from 'cv/kit';
import { escape, mountSceneShell, rectAnchor } from '../../scene-shared.js';

export function createScene() {
  let view, content, ctxV2, props, shell, h1El;
  return {
    async init(input = {}, context = {}) {
      props = input;
      ctxV2 = context;
      const root = document.getElementById('root');
      shell = mountSceneShell(root, 'hero', context, props);
      view = shell.view;
      content = shell.content;

      const units = splitTextUnits(String(props.title || '把产品故事讲清楚'));
      const kwSet = new Set(String(props.keyword || '').toLowerCase().split(/\s+/).filter(Boolean));
      const badgeHtml = props.badge
        ? `<div class="badge"><span class="cv-ico">${iconSvg(props.icon || 'sparkles', { size: 18, color: 'var(--cv-accent)' })}</span>${escape(props.badge)}</div>`
        : '';
      const headingHtml = `<h1>${units.map((u) => {
        const clean = u.replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();
        const isKw = kwSet.has(clean) || (kwSet.size === 0 && units.length > 2 && u === units[units.length - 1]);
        return `<span class="cv-mask-line"><span class="cv-mask-inner hero-word${isKw ? ' kw' : ''}">${escape(u)}</span></span>`;
      }).join('')}</h1>`;
      const accentBar = '<div class="hero-accent-bar"></div>';
      const subHtml = props.subtitle ? `<p class="hero-sub">${escape(props.subtitle)}</p>` : '';

      if (props.variant === 'split-kinetic') {
        content.innerHTML = `
          <div style="display:flex;flex-direction:column;gap:2.8vh;">${badgeHtml}${headingHtml}${accentBar}${subHtml}</div>
          <aside class="hero-kinetic-rail">
            <div class="meta mono">${escape(context.style?.brandName || context.theme || 'CLICKVIDEO')}</div>
            <div style="font:700 clamp(22px,2.4vw,44px)/1.1 var(--cv-font-mono);color:var(--cv-accent);" class="hero-rail-stat">00%</div>
            <div style="height:6px;background:var(--cv-line);overflow:hidden;"><i class="hero-rail-fill" style="display:block;height:100%;width:12%;background:var(--cv-accent);"></i></div>
            <div class="meta">${escape(props.kicker || '60FPS DETERMINISTIC ENGINE')}</div>
          </aside>
        `;
      } else {
        content.innerHTML = `${badgeHtml}${headingHtml}${accentBar}${subHtml}`;
      }
      h1El = content.querySelector('h1');
      await document.fonts.ready;
    },
    seek(timeMs, state = {}) {
      shell.renderFrameChrome(timeMs, state);
      const preset = ctxV2.style?.motionPersonality?.springPreset || 'apple-smooth';
      const prog = clamp01(state.progress ?? (timeMs / Math.max(1, ctxV2.durationMs || 4000)));
      const pulse = beatPulse(state, { decay: 6 });
      const floatY = microFloat(timeMs, { ampPx: 4, periodMs: 3600 });

      // Never blank on t=0: bias opening progress slightly so t=0 shows crisp opening state
      const tEff = timeMs + 140;
      const words = [...content.querySelectorAll('.hero-word')];
      words.forEach((el, i) => {
        const s = springPreset(tEff, preset, i * 52);
        const op = Math.max(0.28, clamp01(s * 1.4));
        const ty = Math.round((1 - clamp01(s)) * 78 + floatY * 0.25);
        el.style.opacity = op.toFixed(4);
        el.style.transform = `translateY(${ty}%)`;
      });

      const badge = content.querySelector('.badge');
      if (badge) {
        const bp = Math.max(0.45, clamp01(springPreset(tEff, preset, 0)));
        badge.style.opacity = bp.toFixed(4);
        badge.style.transform = `translate(0, ${((1 - bp) * 18).toFixed(2)}px)`;
      }

      const subTrigger = shell.ch.atCue('sub', { fallbackRatio: 0.14, durationMs: 480, preset });
      const sp = Math.max(0.22, clamp01(subTrigger(tEff)));
      const bar = content.querySelector('.hero-accent-bar');
      if (bar) bar.style.width = `${Math.round(lerp(14, 38, easeOutExpo(clamp01(prog * 1.35))))}%`;

      const sub = content.querySelector('.hero-sub');
      if (sub) {
        sub.style.opacity = sp.toFixed(4);
        sub.style.transform = `translate(0, ${((1 - sp) * 20 + floatY * 0.35).toFixed(2)}px)`;
      }

      const railStat = content.querySelector('.hero-rail-stat');
      const railFill = content.querySelector('.hero-rail-fill');
      if (railStat && railFill) {
        const pct = Math.round(lerp(12, 100, smoothstep(prog)));
        railStat.textContent = `${String(pct).padStart(2, '0')}%`;
        railFill.style.width = `${pct}%`;
      }
    },
    getFocusAnchor() {
      return rectAnchor(h1El, ctxV2, 'headline');
    },
    destroy() { document.getElementById('root')?.replaceChildren(); },
  };
}
