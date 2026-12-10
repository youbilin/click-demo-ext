/**
 * Single-file HTML exporter.
 *
 * Produces one self-contained `.html` file with zero network requests: the
 * screenshot frames are inlined as `data:` URLs, the timeline is inlined as JSON,
 * and the player runtime + CSS are inlined as text. Drop it on GitHub Pages, send
 * it in a Slack message, open it from `file://` — it behaves the same.
 *
 * The player runtime is a real function (`playerRuntime`) that gets stringified
 * into the output. Writing it as an actual function rather than a string means
 * Node.js syntax-checks it on every `import` and the tests can assert on it.
 */

import { buildTimeline, DEFAULT_MOTION } from './motion-engine.js';
import { hexToRgba, normalizeDirector, resolveAspectViewport, resolveBackdrop, resolveCursorStyle, resolveHighlightStyle, resolveMotionPacing } from './director.js';
import { redactText } from './pii-redactor.js';
import { createSession, MAX_STEPS } from './model.js';
import { t, pluralS } from './i18n.js';
import { redactMetadata } from './privacy-metadata.js';
import { stepFrameAssets } from './frame-assets.js';
import { buildTypingSchedule, renderTypingStep, sampleTypingState } from './typing-renderer.js';

const ICON_SOUND_OFF = '<svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 8v4h3.5L11 15.5V4.5L6.5 8H3z"/><path d="m14.5 7.5 3 5m0-5-3 5"/></svg>';
const ICON_SOUND_ON = '<svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 8v4h3.5L11 15.5V4.5L6.5 8H3z"/><path d="M14 7.2a4.2 4.2 0 0 1 0 5.6m2.3-7.9a7.4 7.4 0 0 1 0 10.2"/></svg>';
const ICON_FULLSCREEN = '<svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 7.5V4h3.5M13 4h3.5v3.5M16.5 12.5V16H13M7 16H3.5v-3.5"/></svg>';
const ICON_GUIDE = '<svg viewBox="0 0 20 20" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="10" cy="10" r="6.5"/><circle cx="10" cy="10" r="2.2" fill="currentColor" stroke="none"/></svg>';
const ICON_PREV = '<svg viewBox="0 0 20 20" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12.5 4.5 7 10l5.5 5.5"/></svg>';
const ICON_NEXT = '<svg viewBox="0 0 20 20" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7.5 4.5 13 10l-5.5 5.5"/></svg>';

/* --------------------------------- CSS --------------------------------- */

const BASE_CSS = `
:root { color-scheme: light dark; }
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; }
html { min-height: 100%; }
body {
  min-height: 100vh;
  font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  background: var(--cd-bg, #0c0d10);
  color: var(--cd-fg, #f1f3f7);
  -webkit-font-smoothing: antialiased;
}
.cd-root { display: flex; flex-direction: column; gap: 12px; padding: 18px 22px; max-width: 1120px; margin: 0 auto; }
.cd-head { display: flex; align-items: baseline; justify-content: space-between; gap: 16px; flex-wrap: wrap; }
.cd-title { font-size: 18px; font-weight: 660; margin: 0; letter-spacing: -0.02em; }
.cd-sub { font-size: 12px; color: var(--cd-muted, #8b92a2); margin: 0; }
.cd-stage-shell { position: relative; width: 100%; margin: 0 auto; border-radius: calc(var(--cd-radius, 14px) + 6px); }
body:not(.is-embed) .cd-stage-shell {
  width: min(100%, calc((100dvh - 245px) * var(--cd-aspect, 1.6) + var(--cd-pad, 24px) * 2));
}
@media (max-width: 720px) {
  body:not(.is-embed) .cd-stage-shell { width: 100%; }
}
.cd-stage-shell.is-framed {
  padding: clamp(12px, 3vw, var(--cd-pad, 24px));
  background: var(--cd-backdrop, radial-gradient(125% 110% at 14% 6%, #4f46e5 0%, #2563eb 38%, #0284c7 70%, #0f172a 100%));
  border: 1px solid rgba(255,255,255,0.12);
  box-shadow: 0 28px 72px -34px rgba(0,0,0,0.85);
}
.cd-window {
  border-radius: var(--cd-radius, 14px); overflow: hidden; background: #111318;
  border: 1px solid rgba(255,255,255,0.14);
  box-shadow: 0 24px 58px -20px rgba(0,0,0,0.75), 0 6px 18px -6px rgba(0,0,0,0.4);
}
.cd-chrome {
  display: flex; align-items: center; gap: 8px; height: 32px; padding: 0 13px;
  background: #16181f; border-bottom: 1px solid rgba(255,255,255,0.08);
  user-select: none; color: #c7ccd6;
}
.cd-chrome.is-light { background: #f4f5f7; border-bottom-color: rgba(17,19,24,0.08); color: #3a404d; }
.cd-dots { display: flex; gap: 6px; }
.cd-dots i { display: block; width: 10px; height: 10px; border-radius: 999px; }
.cd-dots i:nth-child(1) { background: #ff5f57; }
.cd-dots i:nth-child(2) { background: #febc2e; }
.cd-dots i:nth-child(3) { background: #28c840; }
.cd-win-title { flex: 1; text-align: center; font-size: 11px; opacity: 0.65; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; padding-right: 42px; }
.cd-stage {
  position: relative; width: 100%; aspect-ratio: var(--cd-aspect, 16 / 10); overflow: hidden;
  background: #111318; cursor: pointer; isolation: isolate;
}
.cd-stage-shell:not(.is-framed) .cd-window { border-radius: 12px; border-color: var(--cd-line-strong, rgba(255,255,255,0.16)); }
.cd-layer {
  position: absolute; inset: 0; width: 100%; height: 100%; background: #111318;
  transform-origin: 0 0; will-change: transform, opacity; opacity: 0;
  image-rendering: auto; pointer-events: none; user-select: none; -webkit-user-drag: none;
}
.cd-layer img { position: absolute; object-fit: fill; }
.cd-layer.is-active { opacity: 1; }
.cd-typing { position: absolute; inset: 0; width: 100%; height: 100%; transform-origin: 0 0; pointer-events: none; z-index: 3; }
.cd-annotations {
  position: absolute; inset: 0; width: 100%; height: 100%;
  transform-origin: 0 0; will-change: transform; pointer-events: none; z-index: 4;
}
.cd-keystroke {
  position: absolute; right: 14px; bottom: 14px; z-index: 7;
  display: inline-flex; align-items: center; gap: 5px;
  padding: 5px 9px; border-radius: 9px;
  background: rgba(18,20,26,0.9); backdrop-filter: blur(10px);
  border: 1px solid rgba(255,255,255,0.14); color: #f8fafc;
  box-shadow: 0 12px 26px -10px rgba(0,0,0,0.68);
  font-family: ui-monospace, "Cascadia Code", Consolas, monospace; font-size: 11.5px; font-weight: 620;
  opacity: 0; pointer-events: none; transition: opacity 200ms ease;
}
.cd-keystroke.is-visible { opacity: 1; }
.cd-keystroke kbd {
  display: inline-block; padding: 2px 6px; border-radius: 5px;
  background: rgba(255,255,255,0.09); border: 1px solid rgba(255,255,255,0.18); color: #f8fafc;
}
.cd-placeholder {
  position: absolute; inset: 0; display: grid; place-items: center; color: rgba(241,243,247,0.52);
  font-size: 13px; background: linear-gradient(160deg, #171920 0%, #101217 100%);
}
.cd-spotlight {
  position: absolute; z-index: 5; pointer-events: none; opacity: 0;
  border-radius: var(--cd-hl-radius, 10px);
  box-shadow: 0 0 0 9999px rgba(8,10,14,var(--cd-spot-dim, 0.30));
  transition: opacity 180ms ease;
}
.cd-target-hit {
  position: absolute; z-index: 6; border-radius: var(--cd-hl-radius, 10px); padding: 0; cursor: pointer;
  border: 0; background: transparent;
  opacity: 0; pointer-events: none; transition: opacity 180ms ease, transform 180ms ease, box-shadow 180ms ease;
}
.cd-target-hit[data-hl-style="halo"] {
  border: var(--cd-hl-width, 2px) solid var(--cd-hl-color, #3b82f6);
  box-shadow: inset 0 0 0 1.5px rgba(255,255,255,0.92), 0 0 0 1px rgba(255,255,255,0.35), 0 0 18px color-mix(in srgb, var(--cd-hl-color, #3b82f6) 52%, transparent);
}
.cd-target-hit[data-hl-style="lift"] {
  border: 1.5px solid rgba(255,255,255,0.65);
  box-shadow: 0 0 0 1px color-mix(in srgb, var(--cd-hl-color, #3b82f6) 65%, transparent), 0 14px 32px rgba(0,0,0,0.42);
}
.cd-target-hit[data-hl-style="outline"] {
  border: var(--cd-hl-width, 2px) solid var(--cd-hl-color, #3b82f6);
  background: color-mix(in srgb, var(--cd-hl-color, #3b82f6) 7%, transparent);
}
.cd-target-hit[data-hl-style="brackets"] {
  border: 0; background: transparent; box-shadow: none; border-radius: 0;
}
.cd-target-hit .cd-hl-c { display: none; position: absolute; width: 14px; height: 14px; pointer-events: none; }
.cd-target-hit[data-hl-style="brackets"] .cd-hl-c { display: block; }
.cd-target-hit[data-hl-style="brackets"] .cd-hl-c::before,
.cd-target-hit[data-hl-style="brackets"] .cd-hl-c::after {
  content: ""; position: absolute; border-color: var(--cd-hl-color, #3b82f6); border-style: solid;
  filter: drop-shadow(0 0 1px rgba(255,255,255,0.95));
}
.cd-hl-c[data-c="tl"] { left: -1px; top: -1px; }
.cd-hl-c[data-c="tl"]::before { inset: 0; border-width: calc(var(--cd-hl-width, 2px) + 0.5px) 0 0 calc(var(--cd-hl-width, 2px) + 0.5px); border-top-left-radius: 5px; }
.cd-hl-c[data-c="tr"] { right: -1px; top: -1px; }
.cd-hl-c[data-c="tr"]::before { inset: 0; border-width: calc(var(--cd-hl-width, 2px) + 0.5px) calc(var(--cd-hl-width, 2px) + 0.5px) 0 0; border-top-right-radius: 5px; }
.cd-hl-c[data-c="br"] { right: -1px; bottom: -1px; }
.cd-hl-c[data-c="br"]::before { inset: 0; border-width: 0 calc(var(--cd-hl-width, 2px) + 0.5px) calc(var(--cd-hl-width, 2px) + 0.5px) 0; border-bottom-right-radius: 5px; }
.cd-hl-c[data-c="bl"] { left: -1px; bottom: -1px; }
.cd-hl-c[data-c="bl"]::before { inset: 0; border-width: 0 0 calc(var(--cd-hl-width, 2px) + 0.5px) calc(var(--cd-hl-width, 2px) + 0.5px); border-bottom-left-radius: 5px; }
.cd-target-hit[data-hl-style="none"] { border: 0; background: transparent; box-shadow: none; }
.cd-target-hit.is-pulse { animation: cd-hl-pulse 420ms cubic-bezier(0.22,1,0.36,1); }
@keyframes cd-hl-pulse {
  0% { transform: scale(1); }
  45% { transform: scale(1.03); }
  100% { transform: scale(1); }
}
.cd-target-hit.is-visible { pointer-events: auto; }
.cd-target-hit.is-fallback { border-color: transparent !important; background: transparent !important; box-shadow: none !important; }
.cd-target-hit.is-fallback .cd-hl-c { display: none !important; }
.cd-target-hit:hover:not([data-hl-style="none"]):not([data-hl-style="brackets"]) { filter: brightness(1.08); }
.cd-target-hit.is-fallback:hover { background: color-mix(in srgb, var(--cd-hl-color, #3b82f6) 14%, transparent) !important; border: 1.5px solid var(--cd-hl-color, #3b82f6) !important; }
.cd-target-hit:focus-visible { outline: 2px solid var(--cd-hl-color, #3b82f6); outline-offset: 3px; }
.cd-root.is-guided .cd-target-hit.is-visible:not([data-hl-style="none"]) { animation: cd-guide-beacon 1.9s ease-in-out infinite; }
.cd-target-hit.is-nudge { animation: cd-guide-shake 380ms cubic-bezier(0.36,0.07,0.19,0.97) !important; box-shadow: 0 0 0 4px color-mix(in srgb, var(--cd-hl-color, #3b82f6) 55%, transparent) !important; }
@keyframes cd-guide-beacon {
  0%, 100% { filter: brightness(1); }
  50% { filter: brightness(1.16); transform: scale(1.015); }
}
@keyframes cd-guide-shake {
  0%, 100% { transform: translateX(0); }
  20%, 60% { transform: translateX(-4px); }
  40%, 80% { transform: translateX(4px); }
}
.cd-guide-toast {
  position: absolute; left: 50%; top: 14px; transform: translate(-50%, -8px); z-index: 9;
  padding: 6px 13px; border-radius: 999px; background: rgba(18,20,26,0.92); backdrop-filter: blur(10px);
  border: 1px solid rgba(255,255,255,0.16); color: #f8fafc; font-size: 12px; font-weight: 560;
  box-shadow: 0 10px 26px rgba(0,0,0,0.55); opacity: 0; pointer-events: none;
  transition: opacity 180ms ease, transform 180ms ease; white-space: nowrap; max-width: calc(100% - 28px);
  overflow: hidden; text-overflow: ellipsis;
}
.cd-guide-toast.is-visible { opacity: 1; transform: translate(-50%, 0); }
.cd-guide-toast.is-warn { border-color: rgba(245,158,11,0.58); color: #fde68a; }
.cd-guide-input-wrap {
  position: absolute; z-index: 9; display: flex; align-items: center; gap: 4px;
  padding: 3px 5px; border-radius: 9px; background: rgba(18,20,26,0.95); backdrop-filter: blur(10px);
  border: 1.5px solid var(--cd-hl-color, #3b82f6); box-shadow: 0 12px 30px rgba(0,0,0,0.58);
}
.cd-guide-input-wrap[hidden] { display: none; }
.cd-guide-input {
  background: transparent; border: 0; outline: none; color: #f8fafc; font-size: 12.5px;
  padding: 4px 6px; min-width: 140px; flex: 1; font-family: inherit;
}
.cd-guide-input::placeholder { color: rgba(203,213,225,0.68); }
.cd-guide-input-go {
  border: 0; border-radius: 6px; background: var(--cd-hl-color, #3b82f6); color: #ffffff;
  width: 26px; height: 26px; display: grid; place-items: center; font-size: 12px; font-weight: 700;
  cursor: pointer; flex: none;
}
.cd-guide-input-go:hover { filter: brightness(1.1); }
.cd-callout {
  position: absolute; z-index: 8; width: max-content; max-width: min(var(--cd-callout-maxw, 320px), 84%); padding: 10px 13px; border-radius: 12px;
  background: var(--cd-callout-bg, rgba(20,22,28,0.94)); backdrop-filter: blur(12px);
  border: 1px solid var(--cd-callout-border, rgba(255,255,255,0.14)); color: var(--cd-callout-fg, #f8fafc);
  box-shadow: 0 18px 42px -14px rgba(0,0,0,0.7);
  opacity: 0; transform: translate(-50%, 6px) scale(0.97); pointer-events: none;
  transition: opacity 220ms ease, transform 220ms cubic-bezier(0.22,1,0.36,1);
}
.cd-callout.is-visible { opacity: 1; transform: translate(-50%, 0) scale(1); }
.cd-callout.is-side { transform: translate(0, -50%) scale(0.97); }
.cd-callout.is-side.is-visible { transform: translate(0, -50%) scale(1); }
.cd-callout-arrow {
  position: absolute; width: 10px; height: 10px; transform: rotate(45deg);
  background: var(--cd-callout-bg, rgba(20,22,28,0.94));
  border: 1px solid var(--cd-callout-border, rgba(255,255,255,0.14));
  pointer-events: none;
}
.cd-callout[data-caret="top"] .cd-callout-arrow {
  top: -6px; left: var(--cd-caret-pos, 50%); margin-left: -5px;
  border-right: 0; border-bottom: 0;
}
.cd-callout[data-caret="bottom"] .cd-callout-arrow {
  bottom: -6px; left: var(--cd-caret-pos, 50%); margin-left: -5px;
  border-left: 0; border-top: 0;
}
.cd-callout[data-caret="left"] .cd-callout-arrow {
  left: -6px; top: var(--cd-caret-pos, 50%); margin-top: -5px;
  border-right: 0; border-top: 0;
}
.cd-callout[data-caret="right"] .cd-callout-arrow {
  right: -6px; top: var(--cd-caret-pos, 50%); margin-top: -5px;
  border-left: 0; border-bottom: 0;
}
.cd-callout-head { display: flex; align-items: center; gap: 8px; }
.cd-callout-badge {
  flex: none; font-size: 10.5px; font-weight: 700; min-width: 20px; height: 20px; padding: 0 6px;
  display: inline-grid; place-items: center; border-radius: 999px; background: var(--cd-callout-accent, #3b82f6); color: #ffffff;
}
.cd-callout-title { font-size: var(--cd-callout-fs, 13px); font-weight: 650; line-height: 1.3; }
.cd-callout-body { margin-top: 4px; font-size: calc(var(--cd-callout-fs, 13px) - 1px); line-height: 1.45; opacity: 0.85; }
.cd-card-overlay {
  position: absolute; inset: 0; z-index: 10; display: grid; place-items: center; padding: 24px;
  background: radial-gradient(120% 110% at 20% 10%, rgba(20,22,28,0.88), rgba(10,11,14,0.96));
  backdrop-filter: blur(16px); color: #f8fafc; text-align: center;
  opacity: 0; pointer-events: none; transition: opacity 280ms ease;
}
.cd-card-overlay.is-visible { opacity: 1; pointer-events: auto; }
.cd-card-box { max-width: 520px; display: flex; flex-direction: column; align-items: center; gap: 12px; }
.cd-card-badge {
  font-size: 10.5px; font-weight: 700; letter-spacing: 0.12em; text-transform: uppercase;
  padding: 4px 11px; border-radius: 999px; background: rgba(59,130,246,0.16); color: #93c5fd;
  border: 1px solid rgba(59,130,246,0.38);
}
.cd-card-box h2 { margin: 0; font-size: clamp(20px, 3vw, 30px); font-weight: 720; letter-spacing: -0.02em; line-height: 1.2; }
.cd-card-box p { margin: 0; font-size: clamp(13px, 1.6vw, 15px); color: rgba(203,213,225,0.86); line-height: 1.5; }
.cd-card-actions { display: flex; gap: 10px; margin-top: 6px; flex-wrap: wrap; justify-content: center; }
.cd-card-cta {
  display: inline-flex; align-items: center; gap: 6px; padding: 10px 20px; border-radius: 10px;
  font-size: 13.5px; font-weight: 650; border: 0; cursor: pointer; text-decoration: none;
  background: #3b82f6; color: #ffffff; box-shadow: 0 12px 28px -12px rgba(59,130,246,0.75);
}
.cd-card-cta.is-ghost { background: rgba(255,255,255,0.08); color: #e5e7eb; border: 1px solid rgba(255,255,255,0.18); box-shadow: none; }
.cd-cursor {
  position: absolute; left: 0; top: 0; width: calc(30px * var(--cd-cur-size, 1)); height: calc(30px * var(--cd-cur-size, 1));
  margin: calc(-2px * var(--cd-cur-size, 1)) 0 0 calc(-2px * var(--cd-cur-size, 1));
  pointer-events: none; z-index: 7; opacity: 0; transition: opacity 150ms ease;
  transform-origin: calc(2px * var(--cd-cur-size, 1)) calc(2px * var(--cd-cur-size, 1));
  filter: drop-shadow(0 6px 12px rgba(0,0,0,0.46)) drop-shadow(0 1px 2px rgba(0,0,0,0.65));
}
.cd-cursor.is-glow { filter: drop-shadow(0 0 10px var(--cd-cur-click, #3b82f6)) drop-shadow(0 3px 8px rgba(0,0,0,0.5)); }
.cd-cursor[data-shape="dot"] {
  margin: calc(-15px * var(--cd-cur-size, 1)) 0 0 calc(-15px * var(--cd-cur-size, 1));
  transform-origin: 50% 50%;
}
.cd-cursor[data-gesture="hover-hand"]:not([data-shape="dot"]),
.cd-cursor[data-gesture="click-hand"]:not([data-shape="dot"]) {
  margin: calc(-2px * var(--cd-cur-size, 1)) 0 0 calc(-9px * var(--cd-cur-size, 1));
  transform-origin: calc(9px * var(--cd-cur-size, 1)) calc(2px * var(--cd-cur-size, 1));
}
.cd-cursor[data-gesture="hover-text"]:not([data-shape="dot"]),
.cd-cursor[data-gesture="click-text"]:not([data-shape="dot"]) {
  margin: calc(-15px * var(--cd-cur-size, 1)) 0 0 calc(-15px * var(--cd-cur-size, 1));
  transform-origin: 50% 50%;
}
.cd-cursor .cd-cur-shape { display: none; }
.cd-cursor[data-shape="dot"] .cd-cur-dot { display: block; }
.cd-cursor[data-shape="ring"] .cd-cur-ring { display: block; }
.cd-cursor:not([data-shape="dot"])[data-gesture="arrow"] .cd-cur-arrow,
.cd-cursor:not([data-shape="dot"])[data-gesture="hover-hand"] .cd-cur-hover-hand,
.cd-cursor:not([data-shape="dot"])[data-gesture="click-hand"] .cd-cur-click-hand,
.cd-cursor:not([data-shape="dot"])[data-gesture="hover-text"] .cd-cur-hover-text,
.cd-cursor:not([data-shape="dot"])[data-gesture="click-text"] .cd-cur-click-text { display: block; }
.cd-cursor[data-shape="dot"][data-gesture="click-hand"] .cd-cur-dot-fill,
.cd-cursor[data-shape="dot"][data-gesture="click-text"] .cd-cur-dot-fill { fill: var(--cd-cur-click, #3b82f6); }
.cd-cursor.is-visible { opacity: 1; }
.cd-stage:has(.cd-target-hit:hover) .cd-cursor { opacity: 0.2; }
.cd-ripple {
  position: absolute; width: 16px; height: 16px; margin: -8px 0 0 -8px; border-radius: 999px;
  border: 2.2px solid var(--cd-cur-click, #3b82f6); background: color-mix(in srgb, var(--cd-cur-click, #3b82f6) 20%, transparent);
  pointer-events: none; z-index: 5; opacity: 0;
}
.cd-ripple-outer {
  position: absolute; width: 18px; height: 18px; margin: -9px 0 0 -9px; border-radius: 999px;
  border: 1.6px solid color-mix(in srgb, var(--cd-cur-click, #3b82f6) 72%, #ffffff); background: transparent;
  pointer-events: none; z-index: 5; opacity: 0;
}
.cd-ripple.is-firing { animation: cd-ripple-inner 460ms cubic-bezier(0.22,1,0.36,1) forwards; }
.cd-ripple-outer.is-firing { animation: cd-ripple-outer 760ms 60ms cubic-bezier(0.16,1,0.3,1) forwards; }
@keyframes cd-ripple-inner {
  0% { opacity: 0.95; transform: scale(0.45); }
  100% { opacity: 0; transform: scale(3.1); }
}
@keyframes cd-ripple-outer {
  0% { opacity: 0.72; transform: scale(0.6); }
  100% { opacity: 0; transform: scale(5.4); }
}
.cd-caption {
  position: absolute; z-index: 7; display: flex; gap: 10px; max-width: min(var(--cd-cap-maxw, 680px), calc(100% - 28px));
  align-items: center; padding: 8px 14px; border-radius: var(--cd-cap-radius, 11px);
  font-size: var(--cd-cap-fs, 13px); font-weight: var(--cd-cap-fw, 600); line-height: 1.4;
  background: var(--cd-cap-bg, rgba(18,20,26,0.86)); backdrop-filter: blur(12px);
  border: 1px solid rgba(255,255,255,0.12); box-shadow: 0 14px 30px -14px rgba(0,0,0,0.7);
  color: var(--cd-cap-fg, #f1f3f7);
  opacity: 0; pointer-events: none; transition: opacity 240ms ease, transform 240ms ease;
}
.cd-caption[data-pos="bottom-center"] { left: 50%; bottom: 14px; transform: translate(-50%, 6px); }
.cd-caption[data-pos="bottom-center"].is-visible { transform: translate(-50%, 0); }
.cd-caption[data-pos="top-center"] { left: 50%; top: 14px; transform: translate(-50%, -6px); }
.cd-caption[data-pos="top-center"].is-visible { transform: translate(-50%, 0); }
.cd-caption[data-pos="bottom-left"] { left: 14px; bottom: 14px; transform: translateY(6px); }
.cd-caption[data-pos="bottom-left"].is-visible { transform: translateY(0); }
.cd-caption[data-pos="bottom-right"] { right: 14px; bottom: 14px; transform: translateY(6px); }
.cd-caption[data-pos="bottom-right"].is-visible { transform: translateY(0); }
.cd-caption[data-pos="top-left"] { left: 14px; top: 14px; transform: translateY(-6px); }
.cd-caption[data-pos="top-left"].is-visible { transform: translateY(0); }
.cd-caption[data-pos="top-right"] { right: 14px; top: 14px; transform: translateY(-6px); }
.cd-caption[data-pos="top-right"].is-visible { transform: translateY(0); }
.cd-caption[data-pos="custom"] { left: var(--cd-cap-x, 50%); top: var(--cd-cap-y, 88%); transform: translate(-50%, -50%) scale(0.96); }
.cd-caption[data-pos="custom"].is-visible { transform: translate(-50%, -50%) scale(1); }
.cd-caption[data-anim="pop"] { transform: translate(-50%, 0) scale(0.9); }
.cd-caption[data-anim="pop"].is-visible { transform: translate(-50%, 0) scale(1); }
.cd-caption[data-anim="none"] { transition: none; }
.cd-caption.is-visible { opacity: 1; }
.cd-caption-body { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.cd-caption-text { font-weight: 560; }
.cd-caption-note { font-size: 11.5px; opacity: 0.78; }
.cd-caption-badge {
  flex: none; font-size: 11px; font-weight: 700; letter-spacing: 0.03em;
  color: #ffffff; background: var(--cd-hl-color, #3b82f6); border-radius: 999px; padding: 2px 8px;
}
.cd-bar {
  display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
  padding: 8px 10px; border-radius: 12px;
  background: var(--cd-surface, #14161c); border: 1px solid var(--cd-line, rgba(255,255,255,0.09));
}
.cd-progress { position: relative; flex: 1 1 200px; height: 6px; border-radius: 999px; background: var(--cd-line-strong, rgba(255,255,255,0.16)); overflow: hidden; cursor: pointer; }
.cd-progress-fill { position: absolute; inset: 0 auto 0 0; width: 0%; background: var(--cd-accent, #3b82f6); border-radius: 999px; transition: width 140ms linear; pointer-events: none; }
.cd-btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 5px;
  border: 1px solid var(--cd-line, rgba(255,255,255,0.1)); background: var(--cd-surface-2, #1c1f27); color: inherit;
  border-radius: 8px; padding: 6px 11px; font-size: 12.5px; font-weight: 600; cursor: pointer;
  transition: background 150ms ease, border-color 150ms ease;
}
.cd-btn.is-icon { padding: 6px 8px; min-width: 32px; }
.cd-btn:hover { background: var(--cd-line-strong, rgba(255,255,255,0.14)); border-color: var(--cd-line-strong, rgba(255,255,255,0.2)); }
.cd-btn:focus-visible { outline: 2px solid var(--cd-accent, #3b82f6); outline-offset: 2px; }
.cd-btn[aria-pressed="true"] { background: var(--cd-accent, #3b82f6); color: #ffffff; border-color: var(--cd-accent, #3b82f6); }
.cd-counter { font-variant-numeric: tabular-nums; font-size: 12px; color: var(--cd-muted, #8b92a2); min-width: 48px; text-align: center; }
.cd-steps { display: flex; gap: 6px; flex-wrap: wrap; }
.cd-chip {
  border: 1px solid var(--cd-line, rgba(255,255,255,0.09)); background: var(--cd-surface, #14161c); color: inherit; cursor: pointer;
  border-radius: 999px; padding: 5px 11px; font-size: 12px; opacity: 0.78; transition: all 150ms ease;
  max-width: 220px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.cd-chip:hover { opacity: 1; border-color: var(--cd-line-strong, rgba(255,255,255,0.22)); }
.cd-chip[aria-current="true"] { opacity: 1; background: color-mix(in srgb, var(--cd-accent, #3b82f6) 15%, transparent); border-color: var(--cd-accent, #3b82f6); color: var(--cd-chip-active, #93c5fd); font-weight: 600; }
.cd-foot { font-size: 11px; color: var(--cd-muted, #8b92a2); opacity: 0.72; text-align: center; }
.cd-foot a { color: inherit; }
@media (prefers-reduced-motion: reduce) {
  .cd-layer, .cd-ripple, .cd-cursor, .cd-caption, .cd-target-hit { transition: none !important; animation: none !important; }
}
@media (max-width: 640px) {
  .cd-root { padding: 12px; gap: 10px; }
  .cd-title { font-size: 15px; }
  .cd-caption { font-size: 12px; }
}
`;

const EMBED_CSS = `
.cd-embed { padding: 0; margin: 0; background: transparent; }
.cd-embed .cd-root { padding: 0; gap: 0; max-width: none; }
.cd-embed .cd-stage { border-radius: 12px; }
.cd-embed .cd-head, .cd-embed .cd-steps, .cd-embed .cd-foot { display: none; }
.cd-embed .cd-bar { position: absolute; left: 10px; right: 10px; bottom: 10px; z-index: 8; padding: 6px 9px; border-radius: 10px; background: rgba(18,20,26,0.8); backdrop-filter: blur(10px); border-color: rgba(255,255,255,0.12); color: #f1f3f7; gap: 6px; }
.cd-embed .cd-btn { padding: 4px 8px; font-size: 11.5px; background: rgba(255,255,255,0.08); border-color: rgba(255,255,255,0.12); }
.cd-embed .cd-caption { bottom: 58px; }
.cd-embed .cd-counter { font-size: 11px; }
`;

/* ------------------------------ player runtime ------------------------------ */

/**
 * Browser runtime that powers the exported file. Everything it needs arrives
 * through the `#clickdemo-data` JSON script tag; it never fetches anything.
 */
export function playerRuntime() {
  var dataEl = document.getElementById('clickdemo-data');
  if (!dataEl) return;
  var data = JSON.parse(dataEl.textContent || '{}');
  var scenes = data.scenes || [];
  var frames = data.frames || {};
  var audioMap = data.audio || {};
  var hasVoiceClips = Object.keys(audioMap).length > 0;
  var opts = data.options || {};
  var root = document.querySelector('.cd-root');
  if (!root || !scenes.length) return;

  var stage = root.querySelector('.cd-stage');
  var progress = root.querySelector('.cd-progress');
  var progressFill = root.querySelector('.cd-progress-fill');
  var counter = root.querySelector('.cd-counter');
  var caption = root.querySelector('.cd-caption');
  var captionBadge = caption ? caption.querySelector('.cd-caption-badge') : null;
  var captionText = caption ? caption.querySelector('.cd-caption-text') : null;
  var captionNote = caption ? caption.querySelector('.cd-caption-note') : null;
  var callout = root.querySelector('.cd-callout');
  var calloutBadge = callout ? callout.querySelector('.cd-callout-badge') : null;
  var calloutTitle = callout ? callout.querySelector('.cd-callout-title') : null;
  var calloutBody = callout ? callout.querySelector('.cd-callout-body') : null;
  var introOverlay = root.querySelector('.cd-card-intro');
  var outroOverlay = root.querySelector('.cd-card-outro');
  var hotspot = root.querySelector('[data-cd="hotspot"]');
  var spotlightEl = root.querySelector('.cd-spotlight');
  var director = data.director || {};
  var spotlightCfg = director.spotlight || { enabled: true, dimOpacity: 0.30 };
  var highlightCfg = director.highlight || { style: 'halo', padding: 4, pulse: true };
  var calloutCfg = director.callout || { style: 'floating', placement: 'auto' };
  var calloutStyle = calloutCfg.style || 'floating';
  var rippleMode = (director.cursor && director.cursor.ripple) || 'double';
  var pacingPullOutMs = (data.pacing && data.pacing.pullOutMs) || 280;
  var curSpring = !director.cursor || director.cursor.springPhysics !== false;
  var curBlur = !director.cursor || director.cursor.motionBlur !== false;
  var curHideIdle = Boolean(director.cursor && director.cursor.hideIdle);
  var idleFadeTimer = 0;
  var cursor = root.querySelector('.cd-cursor');
  var ripple = root.querySelector('.cd-ripple');
  var rippleOuter = root.querySelector('.cd-ripple-outer');
  var annLayer = root.querySelector('.cd-annotations');
  var keystrokeEl = root.querySelector('.cd-keystroke');
  var prevBtn = root.querySelector('[data-cd="prev"]');
  var nextBtn = root.querySelector('[data-cd="next"]');
  var playBtn = root.querySelector('[data-cd="play"]');
  var guidedBtn = root.querySelector('[data-cd="guided"]');
  var guideToast = root.querySelector('.cd-guide-toast');
  var guideInputWrap = root.querySelector('.cd-guide-input-wrap');
  var guideInput = root.querySelector('.cd-guide-input');
  var guideInputGo = root.querySelector('.cd-guide-input-go');
  var muteBtn = root.querySelector('[data-cd="labels"]');
  var soundBtn = root.querySelector('[data-cd="sound"]');
  var fsBtn = root.querySelector('[data-cd="fullscreen"]');
  var chips = Array.prototype.slice.call(root.querySelectorAll('.cd-chip'));
  var ui = data.i18n || { play: 'Play', pause: 'Pause', replay: 'Replay demo', clickNext: 'Click to continue' };

  var current = -1;
  var guided = Boolean(opts.guided);
  var playing = guided ? false : Boolean(opts.autoplay);
  var showLabels = opts.showLabels !== false;
  var soundOn = hasVoiceClips;
  var audioCtx = null;
  var voiceAudioEl = null;
  var reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var rafId = 0;
  var holdTimer = 0;
  var guideToastTimer = 0;
  var layerA = root.querySelector('.cd-layer[data-cd="layer-a"]');
  var layerB = root.querySelector('.cd-layer[data-cd="layer-b"]');
  var front = layerA;
  var back = layerB;
  var activeFrame = null;
  var typingCanvas = root.querySelector('.cd-typing');
  var typingImages = {};
  var typingRaf = 0;

  function startTyping(index, instant, delayMs) {
    cancelAnimationFrame(typingRaf);
    if (!typingCanvas) return;
    var scene = scenes[index];
    typingCanvas.width = data.viewport && data.viewport.width || 1280;
    typingCanvas.height = data.viewport && data.viewport.height || 800;
    var ctx = typingCanvas.getContext('2d');
    ctx.clearRect(0, 0, typingCanvas.width, typingCanvas.height);
    if (!scene.input) return;
    var started = performance.now();
    var repaint = function () {};
    var keys = ['f' + index + ':after'].concat((scene.input.microFrames || []).map(function (_, i) { return 'f' + index + ':micro:' + i; }));
    keys.forEach(function (key) {
      if (!frames[key] || typingImages[key]) return;
      var img = new Image(); typingImages[key] = img;
      img.onload = function () { if (current === index) repaint(); };
      img.src = frames[key];
    });
    function paint(now) {
      if (current !== index) return;
      var localMs = instant ? scene.durationMs + scene.holdMs : Math.max(0, now - started - (delayMs || 0));
      var cam = cameraAt(scene.startMs + Math.min(localMs, scene.durationMs)) || scene.camera;
      typingCanvas.style.transform = cameraCss(cam);
      ctx.clearRect(0, 0, typingCanvas.width, typingCanvas.height);
      var after = typingImages['f' + index + ':after'];
      renderTypingStep(ctx, scene, localMs, { width: typingCanvas.width, height: typingCanvas.height,
        afterImage: after && after.complete && after.naturalWidth ? after : null,
        microImages: (scene.input.microFrames || []).map(function (frame, i) {
          return { timeMs: frame.timeMs, image: typingImages['f' + index + ':micro:' + i] };
        }).filter(function (frame) { return frame.image && frame.image.complete && frame.image.naturalWidth; }),
      });
      if (!instant && localMs < scene.durationMs + scene.holdMs) typingRaf = requestAnimationFrame(paint);
    }
    repaint = function () { cancelAnimationFrame(typingRaf); paint(performance.now()); };
    repaint();
  }

  function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }

  function springStep(t) {
    var x = clamp(t, 0, 1);
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    var omega = Math.sqrt(95);
    var zeta = 16 / (2 * omega);
    var wd = omega * Math.sqrt(Math.max(0.01, 1 - zeta * zeta));
    function ev(u) { return 1 - Math.exp(-zeta * omega * u) * (Math.cos(wd * u) + (zeta * omega / wd) * Math.sin(wd * u)); }
    return ev(x) / (ev(1) || 1);
  }

  function scheduleIdleCursorHide() {
    clearTimeout(idleFadeTimer);
    if (!curHideIdle || !cursor) return;
    idleFadeTimer = setTimeout(function () {
      if (cursor) cursor.style.opacity = '0';
    }, 450);
  }

  function ease(t, curve) {
    var c = curve || [0.22, 1, 0.36, 1];
    var p1x = c[0], p1y = c[1], p2x = c[2], p2y = c[3];
    function bez(u, a, b) { return 3 * a * u * (1 - u) * (1 - u) + 3 * b * u * u * (1 - u) + u * u * u; }
    var x = clamp(t, 0, 1);
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    var u = x;
    var solved = false;
    for (var i = 0; i < 8; i += 1) {
      var err = bez(u, p1x, p2x) - x;
      if (Math.abs(err) < 0.0001) { solved = true; break; }
      var d = 3 * p1x * (1 - u) * (1 - u) + 6 * (p2x - p1x) * u * (1 - u) + 3 * (1 - p2x) * u * u;
      if (Math.abs(d) < 0.0001) break;
      u -= err / d;
    }
    if (!solved) {
      var lo = 0, hi = 1;
      u = x;
      for (var k = 0; k < 20; k += 1) {
        var val = bez(u, p1x, p2x);
        if (Math.abs(val - x) < 0.0001) break;
        if (val < x) lo = u; else hi = u;
        u = (lo + hi) / 2;
      }
    }
    return bez(u, p1y, p2y);
  }

  function project(pt, cam) {
    return {
      x: cam.tx + cam.scale * pt.x,
      y: cam.ty + cam.scale * pt.y
    };
  }

  function computeCam(fx, fy, s) {
    var sc = clamp(s, 1, 2.6);
    var x = clamp(fx, 0, 1);
    var y = clamp(fy, 0, 1);
    return {
      scale: sc,
      tx: clamp(0.5 - sc * x, 1 - sc, 0),
      ty: clamp(0.5 - sc * y, 1 - sc, 0),
      fx: x,
      fy: y
    };
  }

  function cameraCss(cam) {
    return 'translate3d(' + (cam.tx * 100).toFixed(4) + '%, ' + (cam.ty * 100).toFixed(4) + '%, 0) scale(' + cam.scale.toFixed(4) + ')';
  }

  function prepareFrame(index, initialCam) {
    var key = 'f' + index;
    var url = frames[key] || frames[scenes[index].frameId] || null;
    if (!url) {
      if (stage.querySelector('.cd-placeholder') === null) {
        var ph = document.createElement('div');
        ph.className = 'cd-placeholder';
        ph.textContent = opts.placeholder || 'No frame captured for this step';
        stage.appendChild(ph);
      }
      return false;
    }
    var ph2 = stage.querySelector('.cd-placeholder');
    if (ph2) ph2.remove();
    if (index === activeFrame) return false;
    var hadPrev = activeFrame !== null;
    activeFrame = index;
    var fit = scenes[index].frameFit;
    var image = back.firstElementChild;
    image.style.left = (fit.x * 100) + '%';
    image.style.top = (fit.y * 100) + '%';
    image.style.width = (fit.w * 100) + '%';
    image.style.height = (fit.h * 100) + '%';
    image.setAttribute('src', url);
    if (initialCam) back.style.transform = cameraCss(initialCam);
    back.style.opacity = hadPrev ? '0' : '1';
    back.style.zIndex = '2';
    front.style.zIndex = '1';
    var tmp = front;
    front = back;
    back = tmp;
    return hadPrev;
  }

  function setLayerCam(cam, fadeAlpha, hasPrev) {
    var css = cameraCss(cam);
    if (front) {
      front.style.transform = css;
      front.style.opacity = String(hasPrev ? fadeAlpha : 1);
    }
    if (back && hasPrev) {
      back.style.transform = css;
      back.style.opacity = String(fadeAlpha < 1 ? 1 : 0);
    }
    if (annLayer) {
      annLayer.style.transform = css;
    }
  }

  function renderAnnotations(scene) {
    if (!annLayer) return;
    while (annLayer.firstChild) annLayer.removeChild(annLayer.firstChild);
    var list = (scene && scene.annotations) || [];
    if (!list.length) return;
    var NS = 'http://www.w3.org/2000/svg';
    var badgeNum = 0;
    for (var i = 0; i < list.length; i += 1) {
      var a = list[i];
      if (!a) continue;
      var col = a.color || (a.type === 'highlight' ? '#facc15' : '#ef4444');
      var sw = Number(a.strokeWidth) || 3;
      if (a.type === 'highlight') {
        var hl = document.createElementNS(NS, 'rect');
        hl.setAttribute('x', String((a.x || 0) * 1000));
        hl.setAttribute('y', String((a.y || 0) * 1000));
        hl.setAttribute('width', String(Math.max(4, (a.w || 0) * 1000)));
        hl.setAttribute('height', String(Math.max(4, (a.h || 0) * 1000)));
        hl.setAttribute('rx', '6');
        hl.setAttribute('fill', col);
        hl.setAttribute('fill-opacity', '0.34');
        annLayer.appendChild(hl);
      } else if (a.type === 'rect') {
        var rc = document.createElementNS(NS, 'rect');
        rc.setAttribute('x', String((a.x || 0) * 1000));
        rc.setAttribute('y', String((a.y || 0) * 1000));
        rc.setAttribute('width', String(Math.max(4, (a.w || 0) * 1000)));
        rc.setAttribute('height', String(Math.max(4, (a.h || 0) * 1000)));
        rc.setAttribute('rx', '7');
        rc.setAttribute('fill', col);
        rc.setAttribute('fill-opacity', '0.1');
        rc.setAttribute('stroke', col);
        rc.setAttribute('stroke-width', String(sw * 1.1));
        annLayer.appendChild(rc);
      } else if (a.type === 'arrow') {
        var x1 = (a.x1 != null ? a.x1 : (a.x || 0)) * 1000;
        var y1 = (a.y1 != null ? a.y1 : (a.y || 0)) * 1000;
        var x2 = (a.x2 || 0) * 1000;
        var y2 = (a.y2 || 0) * 1000;
        var ang = Math.atan2(y2 - y1, x2 - x1);
        var hlLen = 22;
        var spread = Math.PI / 6.5;
        var ln = document.createElementNS(NS, 'line');
        ln.setAttribute('x1', String(x1));
        ln.setAttribute('y1', String(y1));
        ln.setAttribute('x2', String(x2 - Math.cos(ang) * (hlLen * 0.65)));
        ln.setAttribute('y2', String(y2 - Math.sin(ang) * (hlLen * 0.65)));
        ln.setAttribute('stroke', col);
        ln.setAttribute('stroke-width', String(sw * 1.2));
        ln.setAttribute('stroke-linecap', 'round');
        annLayer.appendChild(ln);
        var tri = document.createElementNS(NS, 'polygon');
        var p2x = x2 - hlLen * Math.cos(ang - spread);
        var p2y = y2 - hlLen * Math.sin(ang - spread);
        var p3x = x2 - hlLen * Math.cos(ang + spread);
        var p3y = y2 - hlLen * Math.sin(ang + spread);
        tri.setAttribute('points', x2 + ',' + y2 + ' ' + p2x + ',' + p2y + ' ' + p3x + ',' + p3y);
        tri.setAttribute('fill', col);
        annLayer.appendChild(tri);
      } else if (a.type === 'badge') {
        badgeNum += 1;
        var cx = (a.x || 0) * 1000;
        var cy = (a.y || 0) * 1000;
        var cir = document.createElementNS(NS, 'circle');
        cir.setAttribute('cx', String(cx));
        cir.setAttribute('cy', String(cy));
        cir.setAttribute('r', '18');
        cir.setAttribute('fill', col);
        cir.setAttribute('stroke', '#ffffff');
        cir.setAttribute('stroke-width', '3');
        annLayer.appendChild(cir);
        var tx = document.createElementNS(NS, 'text');
        tx.setAttribute('x', String(cx));
        tx.setAttribute('y', String(cy + 6));
        tx.setAttribute('text-anchor', 'middle');
        tx.setAttribute('fill', '#ffffff');
        tx.setAttribute('font-size', '18');
        tx.setAttribute('font-weight', '700');
        tx.textContent = String(a.number != null ? a.number : (a.text || badgeNum)).slice(0, 4);
        annLayer.appendChild(tx);
      } else if (a.type === 'text') {
        var tcx = (a.x || 0.5) * 1000;
        var tcy = (a.y || 0.5) * 1000;
        var labelTxt = String(a.label || 'Note').slice(0, 80);
        var pillW = Math.min(480, Math.max(72, labelTxt.length * 14 + 28));
        var pillH = 34;
        var pill = document.createElementNS(NS, 'rect');
        pill.setAttribute('x', String(clamp(tcx - pillW / 2, 6, 994 - pillW)));
        pill.setAttribute('y', String(clamp(tcy - pillH / 2, 6, 994 - pillH)));
        pill.setAttribute('width', String(pillW));
        pill.setAttribute('height', String(pillH));
        pill.setAttribute('rx', '9');
        pill.setAttribute('fill', col);
        pill.setAttribute('stroke', '#ffffff');
        pill.setAttribute('stroke-width', '2');
        annLayer.appendChild(pill);
        var tNode = document.createElementNS(NS, 'text');
        tNode.setAttribute('x', String(clamp(tcx - pillW / 2, 6, 994 - pillW) + pillW / 2));
        tNode.setAttribute('y', String(clamp(tcy - pillH / 2, 6, 994 - pillH) + 22));
        tNode.setAttribute('text-anchor', 'middle');
        tNode.setAttribute('fill', '#ffffff');
        tNode.setAttribute('font-size', '15');
        tNode.setAttribute('font-weight', '650');
        tNode.textContent = labelTxt;
        annLayer.appendChild(tNode);
      }
    }
  }

  function renderKeystroke(scene) {
    if (!keystrokeEl) return;
    var ks = scene && scene.keystroke;
    var keys = ks && Array.isArray(ks.keys) && ks.keys.length
      ? ks.keys
      : (ks && ks.display ? String(ks.display).split('+').map(function (s) { return s.trim(); }).filter(Boolean) : []);
    if (!keys.length) {
      keystrokeEl.classList.remove('is-visible');
      keystrokeEl.textContent = '';
      return;
    }
    while (keystrokeEl.firstChild) keystrokeEl.removeChild(keystrokeEl.firstChild);
    for (var i = 0; i < keys.length; i += 1) {
      if (i > 0) {
        var plus = document.createElement('span');
        plus.textContent = '+';
        plus.style.opacity = '0.7';
        keystrokeEl.appendChild(plus);
      }
      var kbd = document.createElement('kbd');
      kbd.textContent = keys[i];
      keystrokeEl.appendChild(kbd);
    }
    keystrokeEl.classList.add('is-visible');
  }

  function placeProjected(el, pt, cam) {
    if (!el) return;
    var p = project(pt, cam);
    el.style.left = (p.x * 100).toFixed(3) + '%';
    el.style.top = (p.y * 100).toFixed(3) + '%';
  }

  function stopVoice() {
    if (voiceAudioEl) {
      try { voiceAudioEl.pause(); } catch (e) {}
      voiceAudioEl = null;
    }
  }

  function playSceneVoice(scene) {
    stopVoice();
    if (!soundOn || !scene || !scene.audioId || !audioMap[scene.audioId]) return;
    try {
      voiceAudioEl = new Audio(audioMap[scene.audioId]);
      var p = voiceAudioEl.play();
      if (p && p.catch) p.catch(function () {});
    } catch (e) {}
  }

  function playClickSound() {
    if (!soundOn) return;
    try {
      var Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      if (!audioCtx) audioCtx = new Ctx();
      if (audioCtx.state === 'suspended') audioCtx.resume();
      var now = audioCtx.currentTime;
      // Soft synthesized tactile click: short low-mid thump + crisp filtered snap.
      var osc = audioCtx.createOscillator();
      var gain = audioCtx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(620, now);
      osc.frequency.exponentialRampToValueAtTime(140, now + 0.028);
      gain.gain.setValueAtTime(0.14, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.032);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start(now);
      osc.stop(now + 0.035);
    } catch (e) {}
  }

  function fireRipple() {
    if (reduceMotion) return;
    if (rippleMode !== 'none') {
      var list = rippleMode === 'pulse' ? [ripple] : [ripple, rippleOuter];
      list.forEach(function (el) {
        if (!el) return;
        el.classList.remove('is-firing');
        void el.offsetWidth;
        el.classList.add('is-firing');
      });
    }
    playClickSound();
  }

  function placeCallout(scene, cam, visible) {
    if (!callout) return;
    var wantFloating = showLabels && (calloutStyle === 'floating' || calloutStyle === 'both');
    var cTitle = scene && (scene.calloutTitle || scene.label);
    var cBody = scene && (scene.calloutBody || scene.note);
    if (!wantFloating || !visible || !scene || scene.kind === 'result' || !scene.nRect || (!cTitle && !cBody)) {
      callout.classList.remove('is-visible');
      return;
    }
    if (calloutBadge) calloutBadge.textContent = String(scene.index + 1);
    if (calloutTitle) calloutTitle.textContent = cTitle || '';
    if (calloutBody) {
      calloutBody.textContent = cBody || '';
      calloutBody.style.display = cBody ? '' : 'none';
    }
    var r = scene.nRect;
    var rx = cam.tx + cam.scale * r.x;
    var ry = cam.ty + cam.scale * r.y;
    var rw = r.w * cam.scale;
    var rh = r.h * cam.scale;
    var targetCx = rx + rw / 2;
    var targetCy = ry + rh / 2;
    var narrowStage = (stage ? stage.clientWidth < stage.clientHeight : false);
    var cx = narrowStage ? clamp(targetCx, 0.44, 0.56) : clamp(targetCx, 0.24, 0.76);
    var cy = clamp(targetCy, 0.16, 0.84);
    var gap = 0.032;
    var belowY = ry + rh + gap;
    var aboveY = ry - gap;
    var placement = calloutCfg.placement || 'auto';
    var chosen = placement;
    if (placement === 'auto') {
      var spaceBelow = 0.82 - belowY;
      var spaceAbove = aboveY - 0.06;
      var spaceRight = 0.94 - (rx + rw + gap);
      var spaceLeft = (rx - gap) - 0.06;
      if (spaceBelow >= 0.16) chosen = 'bottom';
      else if (spaceAbove >= 0.16) chosen = 'top';
      else if (spaceRight >= 0.26) chosen = 'right';
      else if (spaceLeft >= 0.26) chosen = 'left';
      else chosen = spaceAbove > spaceBelow ? 'top' : 'bottom';
    }

    callout.classList.remove('is-side');
    callout.style.right = 'auto';
    if (chosen === 'left') {
      callout.classList.add('is-side');
      callout.style.left = 'auto';
      callout.style.right = (clamp(1 - rx + 0.025, 0.06, 0.76) * 100).toFixed(2) + '%';
      callout.style.top = (cy * 100).toFixed(2) + '%';
      callout.style.bottom = 'auto';
      callout.setAttribute('data-caret', 'right');
      callout.style.setProperty('--cd-caret-pos', '50%');
    } else if (chosen === 'right') {
      callout.classList.add('is-side');
      callout.style.left = (clamp(rx + rw + 0.025, 0.06, 0.72) * 100).toFixed(2) + '%';
      callout.style.top = (cy * 100).toFixed(2) + '%';
      callout.style.bottom = 'auto';
      callout.setAttribute('data-caret', 'left');
      callout.style.setProperty('--cd-caret-pos', '50%');
    } else if (chosen === 'top') {
      callout.style.left = (cx * 100).toFixed(2) + '%';
      callout.style.top = 'auto';
      callout.style.bottom = (clamp(1 - aboveY, 0.08, 0.8) * 100).toFixed(2) + '%';
      callout.setAttribute('data-caret', 'bottom');
      callout.style.setProperty('--cd-caret-pos', clamp(50 + (targetCx - cx) * 160, 18, 82).toFixed(1) + '%');
    } else {
      callout.style.left = (cx * 100).toFixed(2) + '%';
      callout.style.top = (clamp(belowY, 0.08, 0.78) * 100).toFixed(2) + '%';
      callout.style.bottom = 'auto';
      callout.setAttribute('data-caret', 'top');
      callout.style.setProperty('--cd-caret-pos', clamp(50 + (targetCx - cx) * 160, 18, 82).toFixed(1) + '%');
    }
    callout.classList.add('is-visible');
  }

  function placeTargetHit(scene, cam, alpha, clickable) {
    if (!hotspot) return;
    var noCursor = scene.kind === 'result' || scene.kind === 'pan';
    if (!scene || noCursor || (!clickable && alpha <= 0.01)) {
      hotspot.style.opacity = '0';
      hotspot.classList.remove('is-visible');
      if (spotlightEl) spotlightEl.style.opacity = '0';
      placeCallout(scene, cam, false);
      return;
    }
    var isLast = scene.index >= scenes.length - 1;
    hotspot.setAttribute('aria-label', isLast ? ui.replay : (scene.label || ui.clickNext));
    hotspot.setAttribute('title', isLast ? ui.replay : (scene.label || ui.clickNext));

    if (scene.nRect) {
      var r = scene.nRect;
      var pad = Number(highlightCfg.padding != null ? highlightCfg.padding : 4);
      var leftCss = 'calc(' + ((cam.tx + cam.scale * r.x) * 100).toFixed(3) + '% - ' + pad + 'px)';
      var topCss = 'calc(' + ((cam.ty + cam.scale * r.y) * 100).toFixed(3) + '% - ' + pad + 'px)';
      var widthCss = 'calc(' + (r.w * cam.scale * 100).toFixed(3) + '% + ' + (pad * 2) + 'px)';
      var heightCss = 'calc(' + (r.h * cam.scale * 100).toFixed(3) + '% + ' + (pad * 2) + 'px)';
      var showHl = scene.highlightEnabled !== false && highlightCfg.style !== 'none';
      var useSpot = Boolean(spotlightCfg.enabled) && scene.spotlight !== false && alpha > 0.08;

      if (spotlightEl) {
        spotlightEl.style.left = leftCss;
        spotlightEl.style.top = topCss;
        spotlightEl.style.width = widthCss;
        spotlightEl.style.height = heightCss;
        spotlightEl.style.opacity = useSpot ? String(alpha.toFixed(3)) : '0';
      }

      hotspot.classList.remove('is-fallback');
      hotspot.setAttribute('data-hl-style', showHl ? (highlightCfg.style || 'halo') : 'none');
      hotspot.style.left = leftCss;
      hotspot.style.top = topCss;
      hotspot.style.width = widthCss;
      hotspot.style.height = heightCss;
      hotspot.style.opacity = showHl ? String(alpha.toFixed(3)) : (clickable ? '0.01' : '0');
      placeCallout(scene, cam, clickable && alpha > 0.25);
    } else {
      var p = project(scene.point, cam);
      if (spotlightEl) spotlightEl.style.opacity = '0';
      hotspot.classList.add('is-fallback');
      hotspot.style.left = 'calc(' + (p.x * 100).toFixed(3) + '% - 26px)';
      hotspot.style.top = 'calc(' + (p.y * 100).toFixed(3) + '% - 20px)';
      hotspot.style.width = '52px';
      hotspot.style.height = '40px';
      hotspot.style.opacity = clickable ? '1' : '0';
      placeCallout(scene, cam, false);
    }
    if (clickable) hotspot.classList.add('is-visible');
    else hotspot.classList.remove('is-visible');
  }

  function showGuideToast(msg, warn, ms) {
    if (!guideToast || !msg) return;
    clearTimeout(guideToastTimer);
    guideToast.textContent = msg;
    guideToast.classList.toggle('is-warn', Boolean(warn));
    guideToast.classList.add('is-visible');
    guideToastTimer = setTimeout(function () {
      guideToast.classList.remove('is-visible');
    }, ms || 2200);
  }

  function hideGuideInput() {
    if (!guideInputWrap) return;
    guideInputWrap.hidden = true;
    if (guideInput) guideInput.value = '';
  }

  function syncGuideInput(scene, cam) {
    if (!guideInputWrap) return;
    var isInputStep = Boolean(guided && scene && (scene.kind === 'input' || scene.kind === 'type') && scene.nRect);
    if (!isInputStep) {
      hideGuideInput();
      return;
    }
    var r = scene.nRect;
    var leftPct = clamp((cam.tx + cam.scale * r.x) * 100, 4, 62);
    var topPct = clamp((cam.ty + cam.scale * (r.y + r.h)) * 100 + 2, 10, 82);
    if (topPct > 74) topPct = clamp((cam.ty + cam.scale * r.y) * 100 - 11, 6, 74);
    guideInputWrap.style.left = leftPct.toFixed(2) + '%';
    guideInputWrap.style.top = topPct.toFixed(2) + '%';
    guideInputWrap.style.minWidth = clamp(r.w * cam.scale * 100, 22, 54).toFixed(1) + '%';
    if (guideInput) {
      guideInput.value = '';
      guideInput.placeholder = ui.guidedInputPlaceholder || 'Type here & press Enter…';
    }
    guideInputWrap.hidden = false;
  }

  function syncGuidedUi() {
    root.classList.toggle('is-guided', guided);
    if (guidedBtn) guidedBtn.setAttribute('aria-pressed', guided ? 'true' : 'false');
    if (!guided) hideGuideInput();
  }

  function showCaption(scene) {
    if (!caption) return;
    var hasFloating = (calloutStyle === 'floating' || calloutStyle === 'both') && scene && scene.kind !== 'result' && Boolean(scene.nRect);
    var wantBar = showLabels && (calloutStyle === 'bar' || calloutStyle === 'both' || (!hasFloating && calloutStyle !== 'none'));
    if (!wantBar || (!scene.label && !scene.note)) {
      caption.classList.remove('is-visible');
      return;
    }
    if (captionBadge) captionBadge.textContent = String(scene.index + 1);
    if (captionText) captionText.textContent = scene.label || '';
    if (captionNote) {
      captionNote.textContent = scene.note || '';
      captionNote.style.display = scene.note ? '' : 'none';
    }
    caption.classList.add('is-visible');
  }

  function pointAlongTrail(trail, progress, fallback) {
    if (!trail || trail.length < 2) return fallback;
    if (progress > 1) {
      var la = trail[trail.length - 2];
      var lb = trail[trail.length - 1];
      var ex = (progress - 1) * 0.55;
      return {
        x: clamp(lb.x + (lb.x - la.x) * ex, 0, 1),
        y: clamp(lb.y + (lb.y - la.y) * ex, 0, 1)
      };
    }
    var target = clamp(progress, 0, 1);
    var total = 0;
    var lengths = [];
    for (var i = 1; i < trail.length; i += 1) {
      var dx = trail[i].x - trail[i - 1].x;
      var dy = trail[i].y - trail[i - 1].y;
      var len = Math.sqrt(dx * dx + dy * dy);
      lengths.push(len);
      total += len;
    }
    if (total === 0) return fallback;
    var want = total * target;
    var acc = 0;
    for (var j = 0; j < lengths.length; j += 1) {
      if (acc + lengths[j] >= want) {
        var local = lengths[j] === 0 ? 0 : (want - acc) / lengths[j];
        return {
          x: trail[j].x + (trail[j + 1].x - trail[j].x) * local,
          y: trail[j].y + (trail[j + 1].y - trail[j].y) * local
        };
      }
      acc += lengths[j];
    }
    return trail[trail.length - 1];
  }

  function cameraAt(timeMs) {
    var track = data.cameraTrack || [];
    var covers = function (item) { return timeMs >= item.startMs && timeMs < item.endMs; };
    var block = track.find(function (item) { return item.source === 'manual' && covers(item); }) || track.find(covers);
    if (!block || !block.keyframes.length) return null;
    var keys = block.keyframes;
    var from = keys[0];
    for (var i = 1; i < keys.length; i++) {
      var to = keys[i];
      if (timeMs < to.timeMs) {
        var p = ease(clamp((timeMs - from.timeMs) / Math.max(1, to.timeMs - from.timeMs), 0, 1),
          to.easing === 'glide' ? [0.4, 0, 0.2, 1] : data.easingCurve);
        var a = computeCam(from.fx, from.fy, from.scale);
        var b = computeCam(to.fx, to.fy, to.scale);
        return { scale: a.scale + (b.scale - a.scale) * p, tx: a.tx + (b.tx - a.tx) * p,
          ty: a.ty + (b.ty - a.ty) * p, fx: a.fx + (b.fx - a.fx) * p, fy: a.fy + (b.fy - a.fy) * p };
      }
      from = to;
    }
    return computeCam(from.fx, from.fy, from.scale);
  }

  function animateTo(index, instant, prevIndex) {
    cancelAnimationFrame(rafId);
    var scene = scenes[index];
    if (!scene) return;
    var isResult = scene.kind === 'result';
    var isPan = scene.kind === 'pan';
    var noCursor = isResult || isPan;
    var prevScene = prevIndex >= 0 && scenes[prevIndex] ? scenes[prevIndex] : null;
    var overview = { scale: 1, tx: 0, ty: 0, fx: 0.5, fy: 0.5 };
    var from = prevScene ? cameraAt(prevScene.startMs + prevScene.durationMs) || prevScene.camera : overview;
    var to = cameraAt(scene.startMs + scene.durationMs) || scene.camera;
    var opening = cameraAt(scene.startMs) || overview;
    var willZoom = !isResult && to.scale > 1.04;
    var gestures = scene.gestures || { move: 'arrow', hover: 'hover-hand', click: 'click-hand' };

    showCaption(scene);
    renderAnnotations(scene);
    renderKeystroke(scene);
    hideGuideInput();
    playSceneVoice(scene);
    clearTimeout(idleFadeTimer);
    if (cursor) {
      cursor.style.opacity = '';
      cursor.style.filter = '';
    }
    if (progressFill) progressFill.style.width = ((index + 1) / scenes.length) * 100 + '%';
    if (progress) progress.setAttribute('aria-valuenow', String(index + 1));
    if (counter) counter.textContent = (index + 1) + ' / ' + scenes.length;
    chips.forEach(function (chip, i) {
      chip.setAttribute('aria-current', i === index ? 'true' : 'false');
    });

    var duration = instant || reduceMotion ? 0 : (scene.durationMs || 1100);
    var pullOutMs = (!instant && !reduceMotion && prevScene && from.scale > 1.04 && opening.scale <= 1.04) ? pacingPullOutMs : 0;
    startTyping(index, !duration, pullOutMs);

    if (noCursor) {
      if (cursor) cursor.classList.remove('is-visible');
      placeTargetHit(scene, to, 0, false);
    }

    if (!duration) {
      var hasPrevNow = prepareFrame(index, to);
      setLayerCam(to, 1, hasPrevNow);
      if (!noCursor) {
        if (cursor) {
          cursor.classList.add('is-visible');
          cursor.setAttribute('data-gesture', gestures.hover);
          cursor.style.transform = 'scale(1)';
        }
        placeProjected(cursor, scene.point, to);
        placeProjected(ripple, scene.point, to);
        placeProjected(rippleOuter, scene.point, to);
        placeTargetHit(scene, to, guided ? 0.94 : 0.72, true);
        syncGuideInput(scene, to);
        if (guided && index === 0) showGuideToast(ui.guidedPrompt || ui.clickNext, false, 2400);
        fireRipple();
        scheduleIdleCursorHide();
      }
      return;
    }

    var trail = scene.trail && scene.trail.length > 1
      ? scene.trail
      : [
          { x: clamp(scene.point.x + 0.16, 0.08, 0.92), y: clamp(scene.point.y + 0.14, 0.08, 0.92) },
          scene.point
        ];
    var rippleFired = false;
    var frameSwapped = false;
    var hasPrev = false;
    var glideCurve = [0.4, 0, 0.2, 1];
    placeTargetHit(scene, opening, 0, false);

    if (!pullOutMs) {
      hasPrev = prepareFrame(index, opening);
      frameSwapped = true;
    }
    if (!noCursor && cursor) {
      cursor.classList.add('is-visible');
      cursor.setAttribute('data-gesture', gestures.move);
    }

    var start = performance.now();
    function tick(now) {
      var elapsed = now - start;
      // Optional Phase 0: smoothly pull previous zoomed frame back to 1.0x overview
      if (elapsed < pullOutMs) {
        var outP = ease(clamp(elapsed / pullOutMs, 0, 1), glideCurve);
        var outCam = computeCam(
          from.fx + (0.5 - from.fx) * outP,
          from.fy + (0.5 - from.fy) * outP,
          from.scale + (1 - from.scale) * outP
        );
        if (front) front.style.transform = cameraCss(outCam);
        if (!noCursor && prevScene) {
          placeProjected(cursor, prevScene.point, outCam);
          if (cursor) {
            cursor.setAttribute('data-gesture', gestures.move);
            cursor.style.transform = 'scale(1)';
          }
        }
        rafId = requestAnimationFrame(tick);
        return;
      }

      if (!frameSwapped) {
        hasPrev = prepareFrame(index, overview);
        frameSwapped = true;
      }

      var actionElapsed = elapsed - pullOutMs;
      var t = clamp(actionElapsed / duration, 0, 1);

      // Clean 1.0x overview cross-fade over opening 22%
      var rawFade = hasPrev ? clamp(t / 0.22, 0, 1) : 1;
      var fadeAlpha = rawFade * rawFade * (3 - 2 * rawFade);

      var zf = 0;
      if (willZoom) {
        if (isPan) {
          zf = t >= 0.85 ? 1 : ease(t / 0.85, data.easingCurve);
        } else {
          if (t >= 0.82) zf = 1;
          else if (t > 0.5) zf = ease((t - 0.5) / 0.32, data.easingCurve);
        }
      }
      var cam = cameraAt(scene.startMs + actionElapsed) || (zf > 0.0005
        ? computeCam(0.5 + (to.fx - 0.5) * zf, 0.5 + (to.fy - 0.5) * zf, 1 + (to.scale - 1) * zf)
        : overview);
      setLayerCam(cam, fadeAlpha, hasPrev);

      if (!noCursor) {
        var pt = scene.point;
        var tilt = 0;
        var cScale = 1;
        var gesture = gestures.hover;
        var glowA = 0;

        if (t < 0.44) {
          // Phase 1: Transition — crisp Arrow glides in 1.0x overview
          var mt = clamp((t - 0.04) / 0.4, 0, 1);
          var me = curSpring ? springStep(mt) : ease(mt, data.easingCurve);
          pt = pointAlongTrail(trail, me, scene.point);
          var pA = pointAlongTrail(trail, clamp(me - 0.025, 0, 1), pt);
          var pB = pointAlongTrail(trail, clamp(me + 0.025, 0, 1.05), pt);
          var vx = (pB.x - pA.x) / 0.05;
          var vy = (pB.y - pA.y) / 0.05;
          var spd = Math.sqrt(vx * vx + vy * vy);
          tilt = clamp(vx * 18 * Math.sin(Math.PI * mt), -13, 13);
          gesture = gestures.move;
          if (curBlur && cursor && spd > 0.35) {
            var bx = clamp(-vx * 2.2, -6, 6).toFixed(1);
            var by = clamp(-vy * 2.2, -6, 6).toFixed(1);
            cursor.style.filter = 'drop-shadow(' + bx + 'px ' + by + 'px 3px rgba(59,130,246,0.34)) drop-shadow(0 6px 12px rgba(0,0,0,0.46))';
          }
        } else if (t < 0.8) {
          if (cursor && cursor.style.filter) cursor.style.filter = '';
          // Phase 2: Dedicated Hover Beat — Hover Hand / I-beam visibly rests on target
          gesture = gestures.hover;
          glowA = clamp((t - 0.44) / 0.14, 0, 1) * 0.78;
        } else if (t < 0.98) {
          // Phase 3: Click Gesture — Pressed/Tapping Hand or Glowing Caret + spring rebound
          gesture = gestures.click;
          if (t < 0.9) {
            cScale = 1 - 0.18 * Math.sin(((t - 0.8) / 0.1) * Math.PI / 2);
          } else {
            var rp = (t - 0.9) / 0.08;
            cScale = 0.82 + 0.18 * rp + Math.sin(rp * Math.PI) * 0.05;
          }
          glowA = clamp(0.78 + Math.sin(((t - 0.8) / 0.18) * Math.PI) * 0.28, 0, 1);
        } else {
          gesture = gestures.hover;
          glowA = 0.72;
        }

        placeProjected(cursor, pt, cam);
        if (cursor) {
          cursor.setAttribute('data-gesture', gesture);
          cursor.style.transform = 'rotate(' + tilt.toFixed(2) + 'deg) scale(' + cScale.toFixed(3) + ')';
        }
        placeTargetHit(scene, cam, glowA, t >= 0.44);

        if (t >= 0.82 && !rippleFired) {
          rippleFired = true;
          placeProjected(ripple, scene.point, cam);
          placeProjected(rippleOuter, scene.point, cam);
          fireRipple();
          if (hotspot && highlightCfg.pulse !== false) {
            hotspot.classList.remove('is-pulse');
            void hotspot.offsetWidth;
            hotspot.classList.add('is-pulse');
          }
        }
      }

      if (t < 1) {
        rafId = requestAnimationFrame(tick);
      } else {
        setLayerCam(to, 1, hasPrev);
        if (!noCursor) {
          if (cursor) {
            cursor.setAttribute('data-gesture', gestures.hover);
            cursor.style.transform = 'scale(1)';
            cursor.style.filter = '';
          }
          placeProjected(cursor, scene.point, to);
          placeProjected(ripple, scene.point, to);
          placeProjected(rippleOuter, scene.point, to);
          placeTargetHit(scene, to, guided ? 0.94 : 0.72, true);
          syncGuideInput(scene, to);
          if (guided && index === 0) showGuideToast(ui.guidedPrompt || ui.clickNext, false, 2400);
          scheduleIdleCursorHide();
        }
      }
    }
    rafId = requestAnimationFrame(tick);
  }

  function hideCards() {
    if (introOverlay) introOverlay.classList.remove('is-visible');
    if (outroOverlay) outroOverlay.classList.remove('is-visible');
  }

  function goTo(index, instant) {
    hideCards();
    var next = clamp(index, 0, scenes.length - 1);
    if (next === current && !instant) return;
    var previous = current;
    current = next;
    if (previous >= 0 && !instant) animateTo(next, false, previous);
    else if (previous < 0 && !instant) animateTo(next, false, -1);
    else animateTo(next, true, previous);
    schedule();
  }

  function advance() {
    if (current + 1 < scenes.length) goTo(current + 1);
    else if (outroOverlay && !outroOverlay.classList.contains('is-visible')) {
      outroOverlay.classList.add('is-visible');
    } else {
      goTo(0);
    }
  }

  function schedule() {
    clearTimeout(holdTimer);
    if (!playing || guided) return;
    var scene = scenes[current];
    if (!scene) return;
    holdTimer = setTimeout(function () {
      if (current + 1 < scenes.length) goTo(current + 1);
      else {
        playing = false;
        syncPlayButton();
        if (outroOverlay) outroOverlay.classList.add('is-visible');
      }
    }, scene.durationMs + scene.holdMs);
  }

  function syncPlayButton() {
    if (!playBtn) return;
    playBtn.textContent = playing ? ui.pause : ui.play;
    playBtn.setAttribute('aria-pressed', playing ? 'true' : 'false');
  }

  function togglePlay() {
    playing = !playing;
    if (playing && guided) {
      guided = false;
      syncGuidedUi();
    }
    syncPlayButton();
    if (playing) {
      if (current >= scenes.length - 1) goTo(0, true);
      schedule();
    } else {
      clearTimeout(holdTimer);
    }
  }

  function toggleFullscreen() {
    if (!document.fullscreenEnabled && !document.webkitFullscreenEnabled) return;
    if (document.fullscreenElement) {
      if (document.exitFullscreen) document.exitFullscreen();
    } else if (root.requestFullscreen) {
      root.requestFullscreen();
    }
  }

  if (prevBtn) prevBtn.addEventListener('click', function (e) { e.stopPropagation(); goTo(current - 1); });
  if (nextBtn) nextBtn.addEventListener('click', function (e) { e.stopPropagation(); goTo(current + 1); });
  if (playBtn) playBtn.addEventListener('click', function (e) { e.stopPropagation(); togglePlay(); });
  if (guidedBtn) {
    guidedBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      guided = !guided;
      if (guided && playing) {
        playing = false;
        syncPlayButton();
        clearTimeout(holdTimer);
      }
      syncGuidedUi();
      var sc = scenes[current];
      if (sc && sc.kind !== 'result') {
        placeTargetHit(sc, sc.camera, guided ? 0.94 : 0.72, true);
        if (guided) {
          syncGuideInput(sc, sc.camera);
          showGuideToast(ui.guidedPrompt || ui.clickNext, false, 2400);
        }
      }
    });
  }
  function completeGuidedStep() {
    hideGuideInput();
    var sc = scenes[current];
    if (sc && current >= scenes.length - 1 && guided && !outroOverlay) {
      showGuideToast(ui.guidedDone || ui.replay, false, 2200);
    }
    if (sc) {
      placeProjected(ripple, sc.point, sc.camera);
      placeProjected(rippleOuter, sc.point, sc.camera);
      fireRipple();
    }
    advance();
  }
  if (hotspot) {
    hotspot.addEventListener('click', function (e) {
      e.stopPropagation();
      if (playing) { playing = false; syncPlayButton(); clearTimeout(holdTimer); }
      if (guided) completeGuidedStep();
      else advance();
    });
  }
  if (guideInputWrap) {
    guideInputWrap.addEventListener('click', function (e) { e.stopPropagation(); });
  }
  if (guideInput) {
    guideInput.addEventListener('keydown', function (e) {
      e.stopPropagation();
      if (e.key === 'Enter') {
        e.preventDefault();
        completeGuidedStep();
      }
    });
  }
  if (guideInputGo) {
    guideInputGo.addEventListener('click', function (e) {
      e.stopPropagation();
      completeGuidedStep();
    });
  }
  if (progress) {
    progress.addEventListener('click', function (e) {
      e.stopPropagation();
      var rect = progress.getBoundingClientRect();
      var frac = clamp((e.clientX - rect.left) / Math.max(1, rect.width), 0, 0.9999);
      goTo(Math.floor(frac * scenes.length));
    });
  }
  if (muteBtn) {
    muteBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      showLabels = !showLabels;
      muteBtn.setAttribute('aria-pressed', showLabels ? 'true' : 'false');
      if (current >= 0) {
        showCaption(scenes[current]);
        placeCallout(scenes[current], scenes[current].camera, true);
      }
    });
  }
  if (introOverlay) {
    var startBtn = introOverlay.querySelector('[data-cd="start-intro"]');
    if (startBtn) startBtn.addEventListener('click', function (e) { e.stopPropagation(); hideCards(); goTo(0, false); });
    introOverlay.addEventListener('click', function (e) { e.stopPropagation(); hideCards(); goTo(0, false); });
  }
  if (outroOverlay) {
    var replayBtn = outroOverlay.querySelector('[data-cd="replay-outro"]');
    if (replayBtn) replayBtn.addEventListener('click', function (e) { e.stopPropagation(); hideCards(); goTo(0, false); });
  }
  function syncSoundUi() {
    if (!soundBtn) return;
    soundBtn.setAttribute('aria-pressed', soundOn ? 'true' : 'false');
    var onEl = soundBtn.querySelector('[data-sound="on"]');
    var offEl = soundBtn.querySelector('[data-sound="off"]');
    if (onEl && offEl) {
      onEl.style.display = soundOn ? '' : 'none';
      offEl.style.display = soundOn ? 'none' : '';
    } else {
      soundBtn.textContent = soundOn ? 'On' : 'Muted';
    }
  }
  syncSoundUi();
  if (soundBtn) {
    soundBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      soundOn = !soundOn;
      syncSoundUi();
      if (soundOn) {
        playClickSound();
        if (current >= 0) playSceneVoice(scenes[current]);
      } else {
        stopVoice();
      }
    });
  }
  if (fsBtn) {
    fsBtn.addEventListener('click', function (e) { e.stopPropagation(); toggleFullscreen(); });
  }
  chips.forEach(function (chip) {
    chip.addEventListener('click', function () { goTo(Number(chip.getAttribute('data-index')) || 0); });
  });

  stage.addEventListener('click', function (e) {
    if (e.target.closest && e.target.closest('button, input')) return;
    if (guided) {
      var sc = scenes[current];
      if (!sc || sc.kind === 'result' || sc.kind === 'pan') {
        advance();
        return;
      }
      if (hotspot) {
        hotspot.classList.remove('is-nudge');
        void hotspot.offsetWidth;
        hotspot.classList.add('is-nudge');
      }
      showGuideToast(ui.guidedWrong || ui.guidedPrompt || ui.clickNext, true, 1800);
      return;
    }
    if (!playing) advance();
  });
  stage.addEventListener('keydown', function (e) {
    if (e.key === 'ArrowRight' || e.key === ' ') { e.preventDefault(); goTo(current + 1); }
    if (e.key === 'ArrowLeft') { e.preventDefault(); goTo(current - 1); }
  });

  document.addEventListener('keydown', function (e) {
    if (e.target && e.target.closest && e.target.closest('input, textarea, [contenteditable]')) return;
    if (e.key === 'ArrowRight') { e.preventDefault(); goTo(current + 1); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); goTo(current - 1); }
    else if (e.key === ' ') { e.preventDefault(); togglePlay(); }
    else if (e.key === 'Home') { e.preventDefault(); goTo(0, true); }
    else if (e.key === 'End') { e.preventDefault(); goTo(scenes.length - 1, true); }
    else if (e.key === 'f' || e.key === 'F') { e.preventDefault(); toggleFullscreen(); }
  });

  if (typeof IntersectionObserver === 'function' && opts.autoplayOnVisible) {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (entry.isIntersecting && !playing) { playing = true; syncPlayButton(); schedule(); }
        else if (!entry.isIntersecting && playing) { playing = false; syncPlayButton(); clearTimeout(holdTimer); }
      });
    }, { threshold: 0.35 });
    io.observe(stage);
  }

  syncGuidedUi();
  syncPlayButton();
  if (introOverlay) {
    prepareFrame(0, { scale: 1, tx: 0, ty: 0, fx: 0.5, fy: 0.5 });
    setLayerCam({ scale: 1, tx: 0, ty: 0, fx: 0.5, fy: 0.5 }, 1, false);
    introOverlay.classList.add('is-visible');
    if (playing) {
      setTimeout(function () {
        if (introOverlay.classList.contains('is-visible')) goTo(0, false);
      }, (director.intro && director.intro.durationMs) || 1800);
    }
  } else {
    goTo(0, false);
  }
}

/* ------------------------------- exporter ------------------------------- */

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** JSON that is safe to embed inside a `<script>` block. */
function embedJson(value) {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function resolveFrames(session, frames) {
  const out = {};
  const map = frames instanceof Map ? frames : new Map(Object.entries(frames || {}));
  (session.steps || []).forEach((step, index) => {
    const entry = map.get(step.id) || map.get(index) || map.get(String(index));
    const url = typeof entry === 'string' ? entry : entry?.dataUrl;
    if (url) out[`f${index}`] = url;
    for (const asset of stepFrameAssets(step).slice(1)) {
      const image = map.get(asset.key) || map.get(asset.frameId) || asset.src;
      const dataUrl = typeof image === 'string' ? image : image?.dataUrl;
      if (dataUrl) out[asset.key.replace(step.id, `f${index}`)] = dataUrl;
    }
  });
  return out;
}

function chipLabel(step, index) {
  const text = redactText(step.label || step.note || `Step ${index + 1}`);
  return text.length > 40 ? `${text.slice(0, 39)}…` : text;
}

/**
 * Builds the export document.
 *
 * @param {object} session  session model (see core/model.js)
 * @param {object} options
 * @param {Map|object} options.frames   stepId -> data URL (or {dataUrl})
 * @param {'full'|'embed'} options.mode
 * @param {boolean} options.autoplay
 * @param {boolean} options.showLabels
 * @param {string} options.theme        'dark' | 'light' | 'auto'
 * @param {string} options.watermark    optional short string shown in the footer
 */
export function exportInteractiveHtml(session, options = {}) {
  const safeSession = redactMetadata(createSession({ ...session, steps: (session.steps || []).slice(0, MAX_STEPS) }));
  const steps = safeSession.steps;
  const lang = options.lang === 'zh' ? 'zh' : 'en';
  const mode = options.mode === 'embed' ? 'embed' : 'full';
  const theme = options.theme || 'auto';
  const effectiveStageStyle = options.stageStyle ?? session.stageStyle ?? 'framed';
  const director = normalizeDirector(redactMetadata(options.director || safeSession.director), { stageStyle: effectiveStageStyle });
  const bd = resolveBackdrop(director, mode === 'embed' ? 'bleed' : effectiveStageStyle);
  const curStyle = resolveCursorStyle(director);
  const hlStyle = resolveHighlightStyle(director);
  const pacing = resolveMotionPacing(director);

  const viewport = safeSession.viewport?.width && safeSession.viewport?.height
    ? safeSession.viewport : { width: 1280, height: 800 };
  const targetViewport = resolveAspectViewport(director.aspectRatio, viewport, 1600);
  const timeline = buildTimeline(safeSession, {
    fitViewport: targetViewport,
    stageStyle: effectiveStageStyle,
    director,
    motion: { ...DEFAULT_MOTION, ...(options.motion || {}) },
    finalHoldMs: options.finalHoldMs,
  });

  const title = escapeHtml(redactText(session.title || (lang === 'zh' ? '交互式产品演示' : 'Interactive Product Demo')));
  const frames = resolveFrames(safeSession, options.frames);
  const audio = {};
  const aspect = targetViewport.width / targetViewport.height;

  const scenes = timeline.scenes.map((scene) => {
    let audioId = null;
    if (scene.audio?.dataUrl) {
      audioId = `a${scene.index}`;
      audio[audioId] = scene.audio.dataUrl;
    }
    return {
      index: scene.index,
      id: scene.id,
      startMs: scene.startMs,
      kind: scene.kind || 'click',
      cursorKind: scene.cursorKind || 'pointer',
      gestures: scene.gestures || { move: 'arrow', hover: 'hover-hand', click: 'click-hand' },
      transition: scene.transition || 'focus',
      label: redactText(scene.label),
      note: redactText(scene.note || ''),
      calloutTitle: redactText(scene.calloutTitle || ''),
      calloutBody: redactText(scene.calloutBody || ''),
      spotlight: scene.spotlight !== false,
      highlightEnabled: scene.highlightEnabled !== false,
      point: scene.point,
      frameFit: scene.frameFit,
      nRect: scene.nRect || null,
      camera: scene.camera,
      durationMs: scene.durationMs,
      holdMs: scene.holdMs,
      trail: scene.trail,
      annotations: scene.annotations.map((annotation) => ({ ...annotation, label: redactText(annotation.label || '') })),
      keystroke: scene.keystroke || null,
      audioId,
      frameId: scene.frameId,
      viewport: scene.viewport,
      input: scene.input,
      typingSchedule: scene.typingSchedule,
    };
  });

  const payload = {
    title: redactText(session.title || ''),
    viewport: targetViewport,
    easingCurve: timeline.easingCurve,
    director,
    pacing,
    cameraTrack: timeline.cameraTrack,
    scenes,
    frames,
    audio,
    i18n: {
      play: t(lang, 'playerPlay'),
      pause: t(lang, 'playerPause'),
      replay: t(lang, 'playerReplay'),
      clickNext: t(lang, 'playerNext'),
      guided: t(lang, 'playerGuided'),
      guidedPrompt: t(lang, 'playerGuidedPrompt'),
      guidedWrong: t(lang, 'playerGuidedWrong'),
      guidedInputPlaceholder: t(lang, 'playerGuidedInputPlaceholder'),
      guidedDone: t(lang, 'playerGuidedDone'),
    },
    options: {
      autoplay: Boolean(options.autoplay) && !options.guided,
      autoplayOnVisible: Boolean(options.autoplayOnVisible ?? options.autoplay) && !options.guided,
      guided: Boolean(options.guided),
      showLabels: options.showLabels !== false,
      placeholder: t(lang, 'playerPlaceholder'),
    },
  };

  const chips = steps
    .map(
      (step, index) =>
        `<button class="cd-chip" type="button" data-index="${index}" aria-current="false" title="${escapeHtml(chipLabel(step, index))}">${index + 1}. ${escapeHtml(chipLabel(step, index))}</button>`,
    )
    .join('\n        ');

  const themeVars =
    theme === 'light'
      ? '--cd-bg:#f4f5f7;--cd-surface:#ffffff;--cd-surface-2:#eceef2;--cd-fg:#111318;--cd-muted:#646b78;--cd-line:rgba(17,19,24,0.09);--cd-line-strong:rgba(17,19,24,0.16);--cd-accent:#2563eb;--cd-chip-active:#1d4ed8;'
      : theme === 'dark'
        ? '--cd-bg:#0c0d10;--cd-surface:#14161c;--cd-surface-2:#1c1f27;--cd-fg:#f1f3f7;--cd-muted:#8b92a2;--cd-line:rgba(255,255,255,0.09);--cd-line-strong:rgba(255,255,255,0.16);--cd-accent:#3b82f6;--cd-chip-active:#93c5fd;'
        : '';

  const themeBlock =
    theme === 'auto'
      ? '@media (prefers-color-scheme: light){:root{--cd-bg:#f4f5f7;--cd-surface:#ffffff;--cd-surface-2:#eceef2;--cd-fg:#111318;--cd-muted:#646b78;--cd-line:rgba(17,19,24,0.09);--cd-line-strong:rgba(17,19,24,0.16);--cd-accent:#2563eb;--cd-chip-active:#1d4ed8;}}'
      : '';

  const watermark = options.watermark === false || options.hideFooter
    ? ''
    : options.watermark
      ? `<div class="cd-foot">Made with ClickVideo · ${escapeHtml(options.watermark)}</div>`
      : `<div class="cd-foot">${t(lang, 'playerFooter')}</div>`;

  const bodyClass = mode === 'embed' ? 'cd-embed' : '';

  // Embed mode drops the header, the step chips and the footer markup entirely —
  // the iframe host supplies its own chrome.
  const head = mode === 'embed'
    ? ''
    : `  <div class="cd-head">
    <h1 class="cd-title">${title}</h1>
    <p class="cd-sub">${escapeHtml(t(lang, 'playerSummary', { n: scenes.length, s: pluralS(scenes.length), sec: Math.round(timeline.totalMs / 1000) }))}</p>
  </div>
`;

  const chipsBlock = mode === 'embed' ? '' : `  <div class="cd-steps">
        ${chips}
  </div>
`;

  const stageFramed = bd.framed && mode !== 'embed';
  const shellClass = stageFramed ? 'cd-stage-shell is-framed' : 'cd-stage-shell';
  let winTitle = bd.windowTitle;
  if (!winTitle && session.siteUrl) {
    try { winTitle = new URL(session.siteUrl).hostname; } catch { /* ignore */ }
  }
  const chromeHtml = stageFramed && bd.windowChrome
    ? `    <div class="cd-chrome${bd.preset.light ? ' is-light' : ''}"><span class="cd-dots"><i></i><i></i><i></i></span><span class="cd-win-title">${escapeHtml(redactText(winTitle || ''))}</span></div>\n`
    : '';
  const introHtml = director.intro.enabled
    ? `    <div class="cd-card-overlay cd-card-intro"><div class="cd-card-box">${director.intro.badge ? `<span class="cd-card-badge">${escapeHtml(redactText(director.intro.badge))}</span>` : ''}<h2>${escapeHtml(redactText(director.intro.title))}</h2>${director.intro.subtitle ? `<p>${escapeHtml(redactText(director.intro.subtitle))}</p>` : ''}<div class="cd-card-actions"><button class="cd-card-cta" type="button" data-cd="start-intro">${lang === 'zh' ? '开始体验' : 'Start tour'}</button></div></div></div>\n`
    : '';
  const outroHtml = director.outro.enabled
    ? `    <div class="cd-card-overlay cd-card-outro"><div class="cd-card-box"><h2>${escapeHtml(redactText(director.outro.title))}</h2>${director.outro.subtitle ? `<p>${escapeHtml(redactText(director.outro.subtitle))}</p>` : ''}<div class="cd-card-actions">${director.outro.ctaUrl ? `<a class="cd-card-cta" href="${escapeHtml(director.outro.ctaUrl)}" target="_blank" rel="noreferrer noopener">${escapeHtml(redactText(director.outro.ctaLabel || (lang === 'zh' ? '立即访问' : 'Learn more')))}</a>` : ''}<button class="cd-card-cta${director.outro.ctaUrl ? ' is-ghost' : ''}" type="button" data-cd="replay-outro">${escapeHtml(redactText((!director.outro.ctaUrl && director.outro.ctaLabel) || (lang === 'zh' ? '重新播放' : 'Replay demo')))}</button></div></div></div>\n`
    : '';
  const cap = director.caption;
  const co = director.callout;
  const coBg = co.theme === 'light-frosted' ? 'rgba(255,255,255,0.96)' : co.theme === 'accent' ? hexToRgba(co.accentColor, 0.94) : 'rgba(20,22,28,0.94)';
  const coFg = co.theme === 'light-frosted' ? '#111318' : '#f8fafc';
  const coBorder = co.theme === 'light-frosted' ? 'rgba(17,19,24,0.12)' : co.theme === 'accent' ? 'rgba(255,255,255,0.22)' : 'rgba(255,255,255,0.14)';
  const directorVars =
    `--cd-backdrop:${bd.preset.css};--cd-pad:${bd.padding}px;--cd-radius:${bd.radius}px;--cd-spot-dim:${director.spotlight.dimOpacity};` +
    `--cd-hl-color:${hlStyle.color};--cd-hl-width:${hlStyle.strokeWidth}px;--cd-hl-radius:${hlStyle.radius}px;--cd-hl-pad:${hlStyle.padding}px;` +
    `--cd-cur-fill:${curStyle.fillColor};--cd-cur-stroke:${curStyle.strokeColor};--cd-cur-click:${curStyle.clickColor};--cd-cur-size:${curStyle.size};` +
    `--cd-cap-fs:${cap.fontSize}px;--cd-cap-fw:${cap.fontWeight};--cd-cap-fg:${cap.textColor};--cd-cap-bg:${hexToRgba(cap.bgColor, cap.bgOpacity)};--cd-cap-radius:${cap.radius}px;--cd-cap-maxw:${cap.maxWidth}px;--cd-cap-x:${cap.customX}%;--cd-cap-y:${cap.customY}%;` +
    `--cd-callout-bg:${coBg};--cd-callout-fg:${coFg};--cd-callout-border:${coBorder};--cd-callout-accent:${co.accentColor};--cd-callout-fs:${co.fontSize}px;--cd-callout-maxw:${co.maxWidth}px;`;
  const cursorClass = curStyle.glow ? 'cd-cursor is-glow' : 'cd-cursor';

  return `<!DOCTYPE html>
<html lang="${lang === 'zh' ? 'zh-CN' : 'en'}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="generator" content="ClickVideo" />
<title>${title}</title>
<style>
:root{${themeVars}${directorVars}--cd-aspect:${aspect.toFixed(4)};}
${BASE_CSS}
${themeBlock}
${mode === 'embed' ? EMBED_CSS : ''}
</style>
</head>
<body class="${bodyClass}">
<div class="cd-root${options.guided ? ' is-guided' : ''}">
${head}  <div class="${shellClass}">
  <div class="cd-window">
${chromeHtml}  <div class="cd-stage" tabindex="0" role="group" aria-label="${title}">
    <div class="cd-layer" data-cd="layer-a"><img alt="" /></div>
    <div class="cd-layer" data-cd="layer-b"><img alt="" /></div>
    <canvas class="cd-typing" aria-hidden="true"></canvas>
    <svg class="cd-annotations" viewBox="0 0 1000 1000" preserveAspectRatio="none" aria-hidden="true"></svg>
    <div class="cd-keystroke" aria-hidden="true"></div>
    <div class="cd-ripple"></div>
    <div class="cd-ripple-outer"></div>
    <div class="cd-spotlight" aria-hidden="true"></div>
    <button class="cd-target-hit" type="button" data-cd="hotspot" data-hl-style="${hlStyle.style}" aria-label="${escapeHtml(t(lang, 'playerNext'))}"><i class="cd-hl-c" data-c="tl" aria-hidden="true"></i><i class="cd-hl-c" data-c="tr" aria-hidden="true"></i><i class="cd-hl-c" data-c="br" aria-hidden="true"></i><i class="cd-hl-c" data-c="bl" aria-hidden="true"></i></button>
    <div class="cd-callout" data-caret="top"><span class="cd-callout-arrow" aria-hidden="true"></span><div class="cd-callout-head"><span class="cd-callout-badge">1</span><span class="cd-callout-title"></span></div><div class="cd-callout-body"></div></div>
    <div class="cd-guide-toast" aria-live="polite"></div>
    <div class="cd-guide-input-wrap" hidden><input class="cd-guide-input" type="text" autocomplete="off" /><button class="cd-guide-input-go" type="button" aria-label="${escapeHtml(t(lang, 'playerNext'))}">↵</button></div>
    <svg class="${cursorClass}" data-shape="${curStyle.shape}" data-gesture="arrow" viewBox="0 0 30 30" aria-hidden="true">
      <circle class="cd-cur-shape cd-cur-ring" cx="4" cy="4" r="10" fill="none" stroke="var(--cd-cur-click, #38bdf8)" stroke-width="2" opacity="0.85"/>
      <g class="cd-cur-shape cd-cur-dot">
        <circle class="cd-cur-dot-fill" cx="15" cy="15" r="8.5" fill="var(--cd-cur-fill, #0f172a)" stroke="var(--cd-cur-stroke, #ffffff)" stroke-width="2.4"/>
      </g>
      <path class="cd-cur-shape cd-cur-arrow" d="M2 2 L2 23.5 L7.6 18.6 L11.8 27.2 L15.4 25.5 L11.2 16.9 L18.8 16.2 Z" fill="var(--cd-cur-fill, #0f172a)" stroke="var(--cd-cur-stroke, #ffffff)" stroke-width="2.1" stroke-linejoin="round" stroke-linecap="round"/>
      <path class="cd-cur-shape cd-cur-hover-hand" d="M9 2 L12.6 3 L13.4 11.4 L17 10.4 L20.6 11.8 L23.6 13.8 L24 21.2 L20.2 27.4 L12 27.4 L7 20.8 L4.4 16 L7 13.8 L9.2 16 L8.8 3.6 Z" fill="var(--cd-cur-fill, #0f172a)" stroke="var(--cd-cur-stroke, #ffffff)" stroke-width="2.1" stroke-linejoin="round" stroke-linecap="round"/>
      <g class="cd-cur-shape cd-cur-click-hand">
        <circle cx="9.5" cy="3.5" r="4.5" fill="var(--cd-cur-click, #0284c7)" opacity="0.4"/>
        <path d="M9 3.5 L12.8 4.2 L13.8 9.8 L17.6 9.2 L21.4 11 L23.2 14 L22.2 21.4 L18.6 25.6 L10.8 25.6 L6.2 19.6 L4.6 14.8 L7.4 12.8 L9 14.4 L8.4 5 Z" fill="var(--cd-cur-click, #0284c7)" stroke="var(--cd-cur-stroke, #ffffff)" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round"/>
      </g>
      <g class="cd-cur-shape cd-cur-hover-text" stroke-linecap="round">
        <path d="M9.5 4.5 H20.5 M15 4.5 V25.5 M9.5 25.5 H20.5" fill="none" stroke="var(--cd-cur-stroke, #ffffff)" stroke-width="4.6"/>
        <path d="M9.5 4.5 H20.5 M15 4.5 V25.5 M9.5 25.5 H20.5" fill="none" stroke="var(--cd-cur-fill, #0f172a)" stroke-width="2.1"/>
      </g>
      <g class="cd-cur-shape cd-cur-click-text" stroke-linecap="round">
        <circle cx="15" cy="15" r="6" fill="var(--cd-cur-click, #0284c7)" opacity="0.32"/>
        <path d="M9.5 4.5 H20.5 M15 4.5 V25.5 M9.5 25.5 H20.5" fill="none" stroke="var(--cd-cur-stroke, #ffffff)" stroke-width="4.8"/>
        <path d="M9.5 4.5 H20.5 M15 4.5 V25.5 M9.5 25.5 H20.5" fill="none" stroke="var(--cd-cur-click, #0284c7)" stroke-width="2.3"/>
      </g>
    </svg>
    <div class="cd-caption" data-pos="${cap.position}" data-anim="${cap.animation}"><span class="cd-caption-badge">1</span><div class="cd-caption-body"><span class="cd-caption-text"></span><span class="cd-caption-note" style="display:none"></span></div></div>
${introHtml}${outroHtml}  </div>
  </div>
  </div>
  <div class="cd-bar">
    <button class="cd-btn" type="button" data-cd="prev" aria-label="${escapeHtml(t(lang, 'playerPrev'))}">${ICON_PREV}<span>${escapeHtml(t(lang, 'playerPrev'))}</span></button>
    <button class="cd-btn" type="button" data-cd="play" aria-pressed="${options.autoplay ? 'true' : 'false'}">${escapeHtml(options.autoplay ? t(lang, 'playerPause') : t(lang, 'playerPlay'))}</button>
    <button class="cd-btn" type="button" data-cd="next" aria-label="${escapeHtml(t(lang, 'playerNext'))}"><span>${escapeHtml(t(lang, 'playerNext'))}</span>${ICON_NEXT}</button>
    <span class="cd-counter">1 / ${scenes.length}</span>
    <div class="cd-progress" role="progressbar" aria-valuemin="1" aria-valuemax="${scenes.length}" aria-valuenow="1" title="${escapeHtml(t(lang, 'playerScrubTitle'))}"><div class="cd-progress-fill"></div></div>
    <button class="cd-btn" type="button" data-cd="guided" aria-pressed="${options.guided ? 'true' : 'false'}" aria-label="${escapeHtml(t(lang, 'playerGuidedTitle'))}" title="${escapeHtml(t(lang, 'playerGuidedTitle'))}">${ICON_GUIDE}<span>${escapeHtml(t(lang, 'playerGuided'))}</span></button>
    <button class="cd-btn" type="button" data-cd="labels" aria-pressed="${options.showLabels !== false ? 'true' : 'false'}" aria-label="${escapeHtml(t(lang, 'playerLabels'))}">${escapeHtml(t(lang, 'playerLabels'))}</button>
    <button class="cd-btn is-icon" type="button" data-cd="sound" aria-pressed="false" aria-label="${escapeHtml(t(lang, 'playerSoundTitle'))}" title="${escapeHtml(t(lang, 'playerSoundTitle'))}"><span data-sound="off">${ICON_SOUND_OFF}</span><span data-sound="on" style="display:none">${ICON_SOUND_ON}</span></button>
    <button class="cd-btn is-icon" type="button" data-cd="fullscreen" aria-label="${escapeHtml(t(lang, 'playerFullscreenTitle'))}" title="${escapeHtml(t(lang, 'playerFullscreenTitle'))}">${ICON_FULLSCREEN}</button>
  </div>
${chipsBlock}  ${mode === 'embed' ? '' : watermark}
</div>
<script type="application/json" id="clickdemo-data">${embedJson(payload)}</script>
<script>${buildTypingSchedule.toString()}\n${sampleTypingState.toString()}\n${renderTypingStep.toString()}\n(${playerRuntime.toString()})();</script>
</body>
</html>
`;
}

/**
 * Builds a small landing page that lists every exported demo, for GitHub Pages.
 * `entries` items: { title, description, href, steps, updated }
 */
export function exportGalleryHtml(entries, options = {}) {
  const items = (entries || [])
    .map(
      (entry) => `      <a class="card" href="${escapeHtml(entry.href)}">
        <h3>${escapeHtml(redactText(entry.title || 'Untitled'))}</h3>
        <p>${escapeHtml(redactText(entry.description || 'Interactive product demo'))}</p>
        <span>${entry.steps || 0} steps${entry.updated ? ` · ${escapeHtml(entry.updated)}` : ''}</span>
      </a>`,
    )
    .join('\n');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(options.title || 'ClickVideo Gallery')}</title>
<style>
body{margin:0;font-family:ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;background:#0b1020;color:#e6edf7;}
.wrap{max-width:960px;margin:0 auto;padding:48px 22px 80px;}
h1{font-size:28px;letter-spacing:-0.02em;margin:0 0 8px;}
p.lead{opacity:.65;margin:0 0 32px;font-size:14px;}
.grid{display:grid;gap:16px;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));}
.card{display:flex;flex-direction:column;gap:8px;padding:18px;border-radius:14px;text-decoration:none;color:inherit;background:#111827;border:1px solid rgba(148,163,184,.18);transition:transform .15s ease,border-color .15s ease;}
.card:hover{transform:translateY(-2px);border-color:rgba(56,189,248,.55);}
.card h3{margin:0;font-size:15px;}
.card p{margin:0;font-size:13px;opacity:.7;line-height:1.45;}
.card span{font-size:11px;opacity:.45;}
</style>
</head>
<body>
  <div class="wrap">
    <h1>${escapeHtml(options.title || 'ClickVideo Gallery')}</h1>
    <p class="lead">${escapeHtml(options.lead || 'Interactive product demos recorded and exported entirely in the browser.')}</p>
    <div class="grid">
${items}
    </div>
  </div>
</body>
</html>
`;
}

/**
 * Human-readable session document for version control / bug reports.
 * When `options.frames` is provided, emits a portable project bundle that
 * re-imports with its redacted screenshots intact.
 */
export function redactProjectText(session) {
  const { frames: embeddedFrames, ...metadata } = session;
  session = redactMetadata(metadata);
  const dir = session.director ? normalizeDirector(session.director, { stageStyle: session.stageStyle }) : null;
  if (dir) {
    dir.backdrop.windowTitle = redactText(dir.backdrop.windowTitle || '');
    dir.intro.badge = redactText(dir.intro.badge || '');
    dir.intro.title = redactText(dir.intro.title || '');
    dir.intro.subtitle = redactText(dir.intro.subtitle || '');
    dir.outro.title = redactText(dir.outro.title || '');
    dir.outro.subtitle = redactText(dir.outro.subtitle || '');
    dir.outro.ctaLabel = redactText(dir.outro.ctaLabel || '');
    if (redactText(dir.outro.ctaUrl) !== dir.outro.ctaUrl) dir.outro.ctaUrl = '';
  }
  return {
    ...session,
    title: redactText(session.title || ''),
    description: redactText(session.description || ''),
    ...(dir ? { director: dir } : {}),
    steps: (session.steps || []).map((step) => ({
      ...step,
      label: redactText(step.label),
      note: redactText(step.note),
      calloutTitle: redactText(step.calloutTitle || ''),
      calloutBody: redactText(step.calloutBody || ''),
      ...(step.annotations ? { annotations: step.annotations.map((item) => ({ ...item, label: redactText(item.label) })) } : {}),
    })),
  };
}

export function exportSessionJson(session, options = {}) {
  const cleanSession = redactProjectText(createSession(session));
  if (options.frames) {
    const history = options.projectHistory && session.revisionId ? { projectHistory: 1 } : {};
    return JSON.stringify({ format: 'clickdemo-bundle', version: 1, ...history, session: cleanSession, frames: options.frames }, null, 2);
  }
  return JSON.stringify(cleanSession, null, 2);
}

/** Rough size report used by the Studio before downloading. */
export function estimateExportSize(html) {
  const bytes = byteLength(html);
  return {
    bytes,
    kb: Math.round(bytes / 1024),
    mb: Number((bytes / (1024 * 1024)).toFixed(2)),
    warning: bytes > 12 * 1024 * 1024 ? 'Large export — reduce step count or lower the WebP quality.' : null,
  };
}

/**
 * UTF-8 byte length that works in both Node.js and the browser (the Studio calls
 * this before every download, and `Buffer` does not exist in a page context).
 */
function byteLength(text) {
  const value = String(text ?? '');
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(value).length;
  if (typeof Buffer !== 'undefined') return Buffer.byteLength(value, 'utf8');
  return unescape(encodeURIComponent(value)).length;
}

const isMain = typeof process !== 'undefined' && process.argv?.[1]?.includes('html-exporter');

if (isMain && process.argv.includes('--sample')) {
  const html = exportInteractiveHtml(
    {
      title: 'Sample Product Tour',
      viewport: { width: 1280, height: 800 },
      steps: [
        { label: 'Click Connect Workspace (user@example.com)', x: 320, y: 180, viewport: { width: 1280, height: 800 } },
        { label: 'Paste API token sk-demo123456789', x: 760, y: 410, viewport: { width: 1280, height: 800 } },
        { label: 'Confirm billing', x: 980, y: 620, viewport: { width: 1280, height: 800 } },
      ],
    },
    { autoplay: true },
  );
  const report = estimateExportSize(html);
  console.log(`Generated self-contained interactive HTML: ${report.kb} KB, 3 steps, 0 external requests.`);
}
