import { clamp01, iconSvg, smoothstep, springPreset } from 'cv/kit';
import { escape, mountSceneShell, rectAnchor, windowBar } from '../../scene-shared.js';

function renderAnsi(text) {
  let color = 'var(--cv-muted)';
  return String(text).split(/(\x1b\[[0-9;]*m)/).map((part) => {
    if (part.startsWith('\x1b[')) {
      const n = Number(part.slice(2, -1));
      color = ({ 31: '#f87171', 32: '#4ade80', 33: '#fbbf24', 34: '#60a5fa', 36: '#38bdf8' })[n] || 'var(--cv-muted)';
      return '';
    }
    return `<span style="color:${color}">${escape(part)}</span>`;
  }).join('');
}

export function createScene() {
  let content, ctxV2, props, shell, winEl, termEl, statusEl, commands = [], delays = [];
  return {
    async init(input = {}, context = {}) {
      props = input;
      ctxV2 = context;
      shell = mountSceneShell(document.getElementById('root'), 'code-scene', context, props);
      content = shell.content;
      commands = props.commands || [];
      const totalDur = Math.max(1500, context.durationMs || 4500);
      const adaptiveGap = commands.length > 1 ? Math.max(700, Math.floor((totalDur * 0.68) / commands.length)) : 0;
      delays = commands.map((item, i) => {
        const cueAt = shell.ch.cuesById[`cmd-${i}`];
        return item.startMs ?? (Number.isFinite(cueAt) ? cueAt : i * adaptiveGap);
      });

      content.innerHTML = `
        <h2>${escape(props.title || '从命令开始')}</h2>
        <div class="code-window">
          <div class="window-bar">
            <i class="window-dot"></i><i class="window-dot"></i><i class="window-dot"></i>
            <span class="meta">${escape(props.windowTitle || 'Terminal')}</span>
            <span class="terminal-status mono">RUNNING</span>
          </div>
          <div class="terminal"></div>
        </div>
      `;
      winEl = content.querySelector('.code-window');
      termEl = content.querySelector('.terminal');
      statusEl = content.querySelector('.terminal-status');
      await document.fonts.ready;
    },
    seek(timeMs, state = {}) {
      shell.renderFrameChrome(timeMs, state);
      const preset = ctxV2.style?.motionPersonality?.springPreset || 'snappy-pop';
      const prog = clamp01(state.progress ?? 0);
      const totalDur = Math.max(1500, ctxV2.durationMs || 4500);
      const tEff = timeMs + 160;
      let completedCount = 0;

      termEl.innerHTML = commands.map((item, i) => {
        const local = tEff - delays[i];
        if (local < 0 && i > 0) return '';
        const chars = Array.from(item.command || '');
        const perChar = props.charDelayMs || Math.max(24, Math.min(54, Math.floor((totalDur * 0.42) / Math.max(1, commands.length * Math.max(8, chars.length)))));
        const k = Math.min(chars.length, Math.max(i === 0 ? 1 : 0, Math.floor(Math.max(0, local) / perChar)));
        const done = local > chars.length * perChar + 130;
        if (done) completedCount += 1;
        const caret = k < chars.length
          ? `<span class="terminal-caret" style="opacity:${(0.4 + 0.6 * (Math.cos((timeMs / 530) * Math.PI * 2) + 1) / 2).toFixed(3)}">&nbsp;</span>`
          : '';
        return `<div class="terminal-command"><span style="color:var(--cv-accent)">$ </span>${escape(chars.slice(0, k).join(''))}${caret}</div>${done && item.output ? `<div class="terminal-output">${renderAnsi(item.output)}</div>` : ''}`;
      }).join('');

      if (statusEl) {
        const allDone = commands.length > 0 && completedCount >= commands.length;
        statusEl.innerHTML = allDone
          ? `${iconSvg('check', { size: 13, color: 'var(--cv-accent)' })} EXIT 0`
          : `STEP ${Math.min(commands.length, completedCount + 1)}/${Math.max(1, commands.length)}`;
      }

      const ep = Math.max(0.55, clamp01(springPreset(tEff, preset, 0)));
      winEl.style.opacity = ep.toFixed(4);
      winEl.style.transform = `translate(0, ${((1 - ep) * 20).toFixed(2)}px) scale(${(1 + smoothstep(prog) * 0.014).toFixed(4)})`;
    },
    getFocusAnchor() {
      return rectAnchor(winEl, ctxV2, 'terminal');
    },
    destroy() { document.getElementById('root')?.replaceChildren(); },
  };
}
