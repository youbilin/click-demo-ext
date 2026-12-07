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
import { redactText } from './pii-redactor.js';
import { MAX_STEPS } from './model.js';

/* --------------------------------- CSS --------------------------------- */

const BASE_CSS = `
:root { color-scheme: light dark; }
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; }
html { min-height: 100%; }
body {
  min-height: 100vh;
  font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  background: var(--cd-bg, #0b1020);
  color: var(--cd-fg, #e6edf7);
  -webkit-font-smoothing: antialiased;
}
.cd-root { display: flex; flex-direction: column; gap: 14px; padding: 22px; max-width: 1080px; margin: 0 auto; }
.cd-head { display: flex; align-items: baseline; justify-content: space-between; gap: 16px; flex-wrap: wrap; }
.cd-title { font-size: 18px; font-weight: 650; margin: 0; letter-spacing: -0.01em; }
.cd-sub { font-size: 12px; opacity: 0.6; margin: 0; }
.cd-stage {
  position: relative; width: 100%; aspect-ratio: var(--cd-aspect, 16 / 10); overflow: hidden;
  border-radius: 14px; background: #0f172a; border: 1px solid rgba(148,163,184,0.18);
  box-shadow: 0 20px 60px -30px rgba(2,6,23,0.9); cursor: pointer; isolation: isolate;
}
.cd-layer {
  position: absolute; inset: 0; width: 100%; height: 100%; object-fit: fill;
  transform-origin: 0 0; will-change: transform; opacity: 0; transition: opacity 220ms linear;
  image-rendering: auto; pointer-events: none; user-select: none; -webkit-user-drag: none;
}
.cd-layer.is-active { opacity: 1; }
.cd-placeholder {
  position: absolute; inset: 0; display: grid; place-items: center; color: rgba(226,232,240,0.55);
  font-size: 13px; background:
    radial-gradient(120% 120% at 20% 0%, #1e293b 0%, #0f172a 55%, #0b1020 100%);
}
.cd-cursor {
  position: absolute; left: 0; top: 0; width: 22px; height: 22px; margin: -11px 0 0 -11px;
  pointer-events: none; z-index: 5; opacity: 0; transition: opacity 160ms ease;
  filter: drop-shadow(0 2px 4px rgba(2,6,23,0.55));
}
.cd-cursor.is-visible { opacity: 1; }
.cd-ripple {
  position: absolute; width: 18px; height: 18px; margin: -9px 0 0 -9px; border-radius: 999px;
  border: 2px solid rgba(56,189,248,0.95); background: rgba(56,189,248,0.28);
  pointer-events: none; z-index: 4; opacity: 0;
}
.cd-ripple.is-firing { animation: cd-ripple 900ms cubic-bezier(0.22,1,0.36,1) forwards; }
@keyframes cd-ripple {
  0% { opacity: 0.9; transform: scale(0.4); }
  70% { opacity: 0.35; transform: scale(3.2); }
  100% { opacity: 0; transform: scale(4.2); }
}
.cd-hotspot {
  position: absolute; width: 34px; height: 34px; margin: -17px 0 0 -17px; border-radius: 999px;
  border: 2px solid rgba(56,189,248,0.9); background: rgba(14,165,233,0.12); cursor: pointer;
  z-index: 6; opacity: 0; transform: scale(0.6); transition: opacity 220ms ease, transform 220ms ease, background 160ms ease;
  display: grid; place-items: center; color: #7dd3fc; font-size: 13px; font-weight: 700;
}
.cd-hotspot.is-visible { opacity: 1; transform: scale(1); }
.cd-hotspot:hover { background: rgba(14,165,233,0.32); }
.cd-hotspot:focus-visible { outline: 3px solid #38bdf8; outline-offset: 3px; }
.cd-caption {
  position: absolute; left: 14px; bottom: 14px; right: 14px; z-index: 7; display: flex; gap: 10px;
  align-items: center; padding: 9px 12px; border-radius: 10px; font-size: 13px; line-height: 1.4;
  background: rgba(2,6,23,0.72); backdrop-filter: blur(8px); border: 1px solid rgba(148,163,184,0.16);
  opacity: 0; transform: translateY(6px); transition: opacity 240ms ease, transform 240ms ease;
  pointer-events: none;
}
.cd-caption.is-visible { opacity: 1; transform: translateY(0); }
.cd-caption-badge {
  flex: none; font-size: 11px; font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase;
  color: #0b1020; background: #38bdf8; border-radius: 999px; padding: 3px 8px;
}
.cd-bar { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.cd-progress { position: relative; flex: 1 1 220px; height: 6px; border-radius: 999px; background: rgba(148,163,184,0.2); overflow: hidden; }
.cd-progress-fill { position: absolute; inset: 0 auto 0 0; width: 0%; background: linear-gradient(90deg, #38bdf8, #22d3ee); border-radius: 999px; transition: width 120ms linear; }
.cd-btn {
  border: 1px solid rgba(148,163,184,0.24); background: rgba(30,41,59,0.7); color: inherit;
  border-radius: 9px; padding: 7px 12px; font-size: 13px; font-weight: 600; cursor: pointer;
  transition: background 150ms ease, border-color 150ms ease;
}
.cd-btn:hover { background: rgba(51,65,85,0.85); border-color: rgba(148,163,184,0.45); }
.cd-btn:focus-visible { outline: 2px solid #38bdf8; outline-offset: 2px; }
.cd-btn[aria-pressed="true"] { background: #38bdf8; color: #08111f; border-color: #38bdf8; }
.cd-counter { font-variant-numeric: tabular-nums; font-size: 12px; opacity: 0.75; min-width: 52px; text-align: center; }
.cd-steps { display: flex; gap: 8px; flex-wrap: wrap; }
.cd-chip {
  border: 1px solid rgba(148,163,184,0.2); background: transparent; color: inherit; cursor: pointer;
  border-radius: 999px; padding: 5px 11px; font-size: 12px; opacity: 0.72; transition: all 150ms ease;
  max-width: 220px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.cd-chip:hover { opacity: 1; border-color: rgba(148,163,184,0.5); }
.cd-chip[aria-current="true"] { opacity: 1; background: rgba(56,189,248,0.16); border-color: rgba(56,189,248,0.65); color: #bae6fd; }
.cd-foot { font-size: 11px; opacity: 0.45; text-align: center; }
.cd-foot a { color: inherit; }
@media (prefers-reduced-motion: reduce) {
  .cd-layer, .cd-ripple, .cd-cursor, .cd-caption { transition: none !important; animation: none !important; }
}
@media (max-width: 640px) {
  .cd-root { padding: 12px; gap: 10px; }
  .cd-title { font-size: 15px; }
  .cd-caption { font-size: 12px; }
}
`;

const EMBED_CSS = `
.cd-embed { padding: 0; margin: 0; background: transparent; }
.cd-embed .cd-stage { border-radius: 12px; }
.cd-embed .cd-head, .cd-embed .cd-steps, .cd-embed .cd-foot { display: none; }
.cd-embed .cd-bar { position: absolute; left: 10px; right: 10px; bottom: 10px; z-index: 8; padding: 6px 10px; border-radius: 10px; background: rgba(2,6,23,0.62); backdrop-filter: blur(8px); gap: 8px; }
.cd-embed .cd-btn { padding: 5px 9px; font-size: 12px; }
.cd-embed .cd-caption { bottom: 56px; }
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
  var opts = data.options || {};
  var root = document.querySelector('.cd-root');
  if (!root || !scenes.length) return;

  var stage = root.querySelector('.cd-stage');
  var progressFill = root.querySelector('.cd-progress-fill');
  var counter = root.querySelector('.cd-counter');
  var caption = root.querySelector('.cd-caption');
  var captionBadge = caption ? caption.querySelector('.cd-caption-badge') : null;
  var captionText = caption ? caption.querySelector('.cd-caption-text') : null;
  var cursor = root.querySelector('.cd-cursor');
  var ripple = root.querySelector('.cd-ripple');
  var prevBtn = root.querySelector('[data-cd="prev"]');
  var nextBtn = root.querySelector('[data-cd="next"]');
  var playBtn = root.querySelector('[data-cd="play"]');
  var muteBtn = root.querySelector('[data-cd="labels"]');
  var chips = Array.prototype.slice.call(root.querySelectorAll('.cd-chip'));

  var current = -1;
  var playing = Boolean(opts.autoplay);
  var showLabels = opts.showLabels !== false;
  var reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var rafId = 0;
  var holdTimer = 0;
  var layerA = root.querySelector('.cd-layer[data-cd="layer-a"]');
  var layerB = root.querySelector('.cd-layer[data-cd="layer-b"]');
  var front = layerA;
  var back = layerB;
  var activeFrame = null;

  function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }

  function ease(t, curve) {
    var c = curve || [0.22, 1, 0.36, 1];
    var p1x = c[0], p1y = c[1], p2x = c[2], p2y = c[3];
    function bez(u, a, b) { return 3 * a * u * (1 - u) * (1 - u) + 3 * b * u * u * (1 - u) + u * u * u; }
    var x = clamp(t, 0, 1);
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    var u = x;
    for (var i = 0; i < 6; i += 1) {
      var err = bez(u, p1x, p2x) - x;
      if (Math.abs(err) < 0.0005) break;
      var d = 3 * p1x * (1 - u) * (1 - u) + 6 * (p2x - p1x) * u * (1 - u) + 3 * (1 - p2x) * u * u;
      if (Math.abs(d) < 0.0001) break;
      u -= err / d;
    }
    return bez(u, p1y, p2y);
  }

  function cameraCss(cam) {
    return 'translate(' + (cam.tx * 100).toFixed(4) + '%, ' + (cam.ty * 100).toFixed(4) + '%) scale(' + cam.scale.toFixed(4) + ')';
  }

  function setFrame(index) {
    var key = 'f' + index;
    var url = frames[key] || frames[scenes[index].frameId] || null;
    if (!url) {
      if (stage.querySelector('.cd-placeholder') === null) {
        var ph = document.createElement('div');
        ph.className = 'cd-placeholder';
        ph.textContent = opts.placeholder || 'No frame captured for this step';
        stage.appendChild(ph);
      }
      return;
    }
    if (url === activeFrame) return;
    activeFrame = url;
    var ph2 = stage.querySelector('.cd-placeholder');
    if (ph2) ph2.remove();
    back.setAttribute('src', url);
    back.classList.add('is-active');
    front.classList.remove('is-active');
    var tmp = front;
    front = back;
    back = tmp;
  }

  function placeMarker(el, scene) {
    if (!el) return;
    el.style.left = (scene.point.x * 100).toFixed(3) + '%';
    el.style.top = (scene.point.y * 100).toFixed(3) + '%';
  }

  function fireRipple() {
    if (!ripple || reduceMotion) return;
    ripple.classList.remove('is-firing');
    void ripple.offsetWidth;
    ripple.classList.add('is-firing');
  }

  function showCaption(scene) {
    if (!caption) return;
    if (!showLabels || !scene.label) {
      caption.classList.remove('is-visible');
      return;
    }
    if (captionBadge) captionBadge.textContent = String(scene.index + 1);
    if (captionText) captionText.textContent = scene.label;
    caption.classList.add('is-visible');
  }

  function moveCursorAlong(trail, progress) {
    if (!cursor || !trail || trail.length < 2) return;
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
    if (total === 0) return;
    var want = total * target;
    var acc = 0;
    for (var j = 0; j < lengths.length; j += 1) {
      if (acc + lengths[j] >= want) {
        var local = lengths[j] === 0 ? 0 : (want - acc) / lengths[j];
        var x = trail[j].x + (trail[j + 1].x - trail[j].x) * local;
        var y = trail[j].y + (trail[j + 1].y - trail[j].y) * local;
        cursor.style.left = (x * 100).toFixed(3) + '%';
        cursor.style.top = (y * 100).toFixed(3) + '%';
        return;
      }
      acc += lengths[j];
    }
    var last = trail[trail.length - 1];
    cursor.style.left = (last.x * 100).toFixed(3) + '%';
    cursor.style.top = (last.y * 100).toFixed(3) + '%';
  }

  function renderStatic(index) {
    var scene = scenes[index];
    if (!scene) return;
    setFrame(index);
    if (front) front.style.transform = cameraCss(scene.camera);
    placeMarker(ripple, scene);
    placeMarker(cursor, scene);
    if (cursor) cursor.classList.add('is-visible');
    showCaption(scene);
    if (progressFill) progressFill.style.width = ((index + 1) / scenes.length) * 100 + '%';
    if (counter) counter.textContent = (index + 1) + ' / ' + scenes.length;
    chips.forEach(function (chip, i) {
      chip.setAttribute('aria-current', i === index ? 'true' : 'false');
    });
    fireRipple();
  }

  function animateTo(index, instant) {
    cancelAnimationFrame(rafId);
    var scene = scenes[index];
    if (!scene) return;
    var from = scenes[current] ? scenes[current].camera : scene.camera;
    if (current < 0) from = scene.camera;
    setFrame(index);
    placeMarker(ripple, scene);
    showCaption(scene);
    if (progressFill) progressFill.style.width = ((index + 1) / scenes.length) * 100 + '%';
    if (counter) counter.textContent = (index + 1) + ' / ' + scenes.length;
    chips.forEach(function (chip, i) {
      chip.setAttribute('aria-current', i === index ? 'true' : 'false');
    });

    var duration = instant || reduceMotion ? 0 : scene.durationMs;
    if (cursor) cursor.classList.add('is-visible');

    if (!duration) {
      if (front) front.style.transform = cameraCss(scene.camera);
      placeMarker(cursor, scene);
      fireRipple();
      return;
    }

    var start = performance.now();
    function tick(now) {
      var t = clamp((now - start) / duration, 0, 1);
      var e = ease(t, data.easingCurve);
      var cam = {
        scale: from.scale + (scene.camera.scale - from.scale) * e,
        tx: from.tx + (scene.camera.tx - from.tx) * e,
        ty: from.ty + (scene.camera.ty - from.ty) * e
      };
      if (front) front.style.transform = cameraCss(cam);
      moveCursorAlong(scene.trail, e);
      if (t < 1) {
        rafId = requestAnimationFrame(tick);
      } else {
        placeMarker(cursor, scene);
        fireRipple();
      }
    }
    rafId = requestAnimationFrame(tick);
  }

  function goTo(index, instant) {
    var next = clamp(index, 0, scenes.length - 1);
    if (next === current && !instant) return;
    var previous = current;
    current = next;
    if (previous >= 0 && !instant) animateTo(next, false);
    else {
      animateTo(next, true);
    }
    schedule();
  }

  function schedule() {
    clearTimeout(holdTimer);
    if (!playing) return;
    var scene = scenes[current];
    if (!scene) return;
    holdTimer = setTimeout(function () {
      if (current + 1 < scenes.length) goTo(current + 1);
      else {
        playing = false;
        syncPlayButton();
      }
    }, scene.durationMs + scene.holdMs);
  }

  function syncPlayButton() {
    if (!playBtn) return;
    playBtn.textContent = playing ? 'Pause' : 'Play';
    playBtn.setAttribute('aria-pressed', playing ? 'true' : 'false');
  }

  function togglePlay() {
    playing = !playing;
    syncPlayButton();
    if (playing) {
      if (current >= scenes.length - 1) goTo(0, true);
      schedule();
    } else {
      clearTimeout(holdTimer);
    }
  }

  if (prevBtn) prevBtn.addEventListener('click', function (e) { e.stopPropagation(); goTo(current - 1); });
  if (nextBtn) nextBtn.addEventListener('click', function (e) { e.stopPropagation(); goTo(current + 1); });
  if (playBtn) playBtn.addEventListener('click', function (e) { e.stopPropagation(); togglePlay(); });
  if (muteBtn) {
    muteBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      showLabels = !showLabels;
      muteBtn.setAttribute('aria-pressed', showLabels ? 'true' : 'false');
      if (current >= 0) showCaption(scenes[current]);
    });
  }
  chips.forEach(function (chip) {
    chip.addEventListener('click', function () { goTo(Number(chip.getAttribute('data-index')) || 0); });
  });

  stage.addEventListener('click', function (e) {
    if (e.target.closest && e.target.closest('button')) return;
    if (!playing) {
      if (current + 1 < scenes.length) goTo(current + 1);
      else goTo(0);
    }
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

  syncPlayButton();
  goTo(0, true);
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
  const steps = (session.steps || []).slice(0, MAX_STEPS);
  const safeSession = { ...session, steps };
  const timeline = buildTimeline(safeSession, {
    motion: { ...DEFAULT_MOTION, ...(options.motion || {}) },
    finalHoldMs: options.finalHoldMs,
  });

  const mode = options.mode === 'embed' ? 'embed' : 'full';
  const theme = options.theme || 'auto';
  const title = escapeHtml(redactText(session.title || 'Interactive Product Demo'));
  const frames = resolveFrames(safeSession, options.frames);
  const aspect = safeSession.viewport?.width && safeSession.viewport?.height
    ? safeSession.viewport.width / safeSession.viewport.height
    : 16 / 10;

  const scenes = timeline.scenes.map((scene) => ({
    index: scene.index,
    label: redactText(scene.label),
    point: scene.point,
    camera: scene.camera,
    durationMs: scene.durationMs,
    holdMs: scene.holdMs,
    trail: scene.trail,
    frameId: scene.frameId,
  }));

  const payload = {
    title: redactText(session.title || ''),
    easingCurve: timeline.easingCurve,
    scenes,
    frames,
    options: {
      autoplay: Boolean(options.autoplay),
      autoplayOnVisible: Boolean(options.autoplayOnVisible ?? options.autoplay),
      showLabels: options.showLabels !== false,
      placeholder: 'Frame missing — record again to include screenshots',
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
      ? '--cd-bg:#f6f8fb;--cd-fg:#0f172a;'
      : theme === 'dark'
        ? '--cd-bg:#0b1020;--cd-fg:#e6edf7;'
        : '';

  const themeBlock =
    theme === 'auto'
      ? '@media (prefers-color-scheme: light){:root{--cd-bg:#f6f8fb;--cd-fg:#0f172a;}}'
      : '';

  const watermark = options.watermark
    ? `<div class="cd-foot">Made with ClickDemo${options.watermark ? ` · ${escapeHtml(options.watermark)}` : ''}</div>`
    : '<div class="cd-foot">Made with <a href="https://github.com/youbilin/click-demo-ext" rel="noreferrer noopener" target="_blank">ClickDemo</a> · 100% local, zero backend</div>';

  const bodyClass = mode === 'embed' ? 'cd-embed' : '';

  // Embed mode drops the header, the step chips and the footer markup entirely —
  // the iframe host supplies its own chrome.
  const head = mode === 'embed'
    ? ''
    : `  <div class="cd-head">
    <h1 class="cd-title">${title}</h1>
    <p class="cd-sub">${scenes.length} step${scenes.length === 1 ? '' : 's'} · ${Math.round(timeline.totalMs / 1000)}s · local, zero-backend</p>
  </div>
`;

  const chipsBlock = mode === 'embed' ? '' : `  <div class="cd-steps">
        ${chips}
  </div>
`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="generator" content="ClickDemo" />
<title>${title}</title>
<style>
:root{${themeVars}--cd-aspect:${aspect.toFixed(4)};}
${BASE_CSS}
${themeBlock}
${mode === 'embed' ? EMBED_CSS : ''}
</style>
</head>
<body class="${bodyClass}">
<div class="cd-root">
${head}  <div class="cd-stage" tabindex="0" role="group" aria-label="${title} interactive demo">
    <img class="cd-layer is-active" data-cd="layer-a" alt="" />
    <img class="cd-layer" data-cd="layer-b" alt="" />
    <div class="cd-ripple"></div>
    <svg class="cd-cursor" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 2.5 19.5 12l-6.6 1.5L9.7 21z" fill="#fff" stroke="#0f172a" stroke-width="1.4" stroke-linejoin="round"/></svg>
    <div class="cd-caption"><span class="cd-caption-badge">1</span><span class="cd-caption-text"></span></div>
  </div>
  <div class="cd-bar">
    <button class="cd-btn" type="button" data-cd="prev" aria-label="Previous step">Prev</button>
    <button class="cd-btn" type="button" data-cd="play" aria-pressed="${options.autoplay ? 'true' : 'false'}">${options.autoplay ? 'Pause' : 'Play'}</button>
    <button class="cd-btn" type="button" data-cd="next" aria-label="Next step">Next</button>
    <span class="cd-counter">1 / ${scenes.length}</span>
    <div class="cd-progress" role="progressbar" aria-valuemin="0" aria-valuemax="${scenes.length}" aria-valuenow="1"><div class="cd-progress-fill"></div></div>
    <button class="cd-btn" type="button" data-cd="labels" aria-pressed="${options.showLabels !== false ? 'true' : 'false'}" aria-label="Toggle step captions">Labels</button>
  </div>
${chipsBlock}  ${mode === 'embed' ? '' : watermark}
</div>
<script type="application/json" id="clickdemo-data">${embedJson(payload)}</script>
<script>(${playerRuntime.toString()})();</script>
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
<title>${escapeHtml(options.title || 'ClickDemo Gallery')}</title>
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
    <h1>${escapeHtml(options.title || 'ClickDemo Gallery')}</h1>
    <p class="lead">${escapeHtml(options.lead || 'Interactive product demos recorded and exported entirely in the browser.')}</p>
    <div class="grid">
${items}
    </div>
  </div>
</body>
</html>
`;
}

/** Human-readable session document for version control / bug reports. */
export function exportSessionJson(session) {
  return JSON.stringify(
    {
      ...session,
      steps: (session.steps || []).map((step) => ({ ...step, label: redactText(step.label), note: redactText(step.note) })),
    },
    null,
    2,
  );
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
