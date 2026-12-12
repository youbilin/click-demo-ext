import { clamp01, lerp, smoothstep, springPreset } from 'cv/kit';
import { getHighlighter } from 'shiki';
import { escape, mountSceneShell, rectAnchor, windowBar } from '../../scene-shared.js';

export function createScene() {
  let content, ctxV2, props, shell, glyphs = [], bodyEl, lineCount = 1, winEl;
  return {
    async init(input = {}, context = {}) {
      props = input;
      ctxV2 = context;
      shell = mountSceneShell(document.getElementById('root'), 'code-scene', context, props);
      content = shell.content;

      const highlighter = await getHighlighter();
      const lang = props.language || 'javascript';
      const isLight = ['apple-ceramic', 'editorial-paper', 'warm-studio', 'painted-ink'].includes(context.theme) && context.groundVariant !== 'contrast';
      const shikiTheme = isLight ? 'github-light' : 'github-dark';
      const before = String(props.before || '').slice(0, 2400);
      const after = String(props.after ?? props.before ?? '').slice(0, 2400);
      lineCount = Math.max(1, after.split('\n').length);

      const tokenize = (text) => {
        const tokens = highlighter.codeToTokens(text, { lang, theme: shikiTheme }).tokens;
        return tokens.flatMap((line, row) => {
          let col = 0;
          return line.flatMap((token) => Array.from(token.content, (character) => ({ character, row, col: col++, color: token.color })));
        });
      };
      const beforeChars = tokenize(before);
      const afterChars = tokenize(after);
      const available = new Map();
      afterChars.forEach((item) => {
        if (!available.has(item.character)) available.set(item.character, []);
        available.get(item.character).push(item);
      });

      content.innerHTML = `
        <h2>${escape(props.title || '让代码更清晰')}</h2>
        <div class="code-window">
          ${windowBar(props.fileName || `example.${lang === 'typescript' ? 'ts' : 'js'}`)}
          <div class="code-body"><div class="line-focus"></div></div>
        </div>
      `;
      winEl = content.querySelector('.code-window');
      bodyEl = content.querySelector('.code-body');
      glyphs = [];
      for (const from of beforeChars) {
        const to = available.get(from.character)?.shift();
        const el = document.createElement('span');
        el.className = 'code-char';
        el.textContent = from.character;
        el.style.color = from.color;
        bodyEl.append(el);
        glyphs.push({ el, from, to });
      }
      for (const list of available.values()) {
        for (const to of list) {
          const el = document.createElement('span');
          el.className = 'code-char';
          el.textContent = to.character;
          el.style.color = to.color;
          bodyEl.append(el);
          glyphs.push({ el, to });
        }
      }
      await document.fonts.ready;
    },
    seek(timeMs, state = {}) {
      shell.renderFrameChrome(timeMs, state);
      const preset = ctxV2.style?.motionPersonality?.springPreset || 'apple-smooth';
      const prog = clamp01(state.progress ?? 0);
      const morphFn = shell.ch.atCue('morph', { fallbackRatio: 0.28, durationMs: Math.max(650, (ctxV2.durationMs || 4000) * 0.34), preset: 'quart' });
      const morph = clamp01(morphFn(timeMs));

      const fallbackFont = ctxV2.width < ctxV2.height ? ctxV2.width * 0.027 : Math.min(30, Math.max(13, ctxV2.width * 0.015));
      const computedFont = parseFloat(getComputedStyle(bodyEl).fontSize);
      const font = computedFont >= 6 ? computedFont : fallbackFont;
      const cw = font * 0.6;
      const lh = font * 1.65;

      for (const { el, from, to } of glyphs) {
        const first = from || to;
        const last = to || from;
        el.style.transform = `translate3d(${(lerp(first.col, last.col, morph) * cw).toFixed(2)}px, ${(lerp(first.row, last.row, morph) * lh).toFixed(2)}px, 0)`;
        el.style.opacity = (from && to ? 1 : from ? 1 - morph : morph).toFixed(4);
        if (to && morph > 0.5) el.style.color = to.color;
        else if (from) el.style.color = from.color;
      }

      const focus = content.querySelector('.line-focus');
      const baseLine = Math.max(0, (props.focusLine || 1) - 1);
      const cueLine = shell.ch.activeIndex({ count: lineCount, cuePrefix: 'line-', enterRatio: 0.12, exitRatio: 0.94 }, timeMs).index;
      const sweepLine = props.focusLine !== undefined ? baseLine : cueLine;
      focus.style.top = `${(sweepLine * lh).toFixed(1)}px`;
      focus.style.height = `${lh.toFixed(1)}px`;

      const ep = Math.max(0.55, clamp01(springPreset(timeMs + 140, preset, 0)));
      winEl.style.opacity = ep.toFixed(4);
      winEl.style.transform = `translateY(${Math.round((1 - ep) * 20)}px)`;
    },
    getFocusAnchor() {
      return rectAnchor(winEl, ctxV2, 'code');
    },
    destroy() { document.getElementById('root')?.replaceChildren(); },
  };
}
