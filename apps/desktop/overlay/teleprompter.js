const invoke = window.__TAURI__?.core?.invoke;
const listen = window.__TAURI__?.event?.listen;

const el = {
  dragHandle: document.getElementById('drag-handle'),
  meta: document.getElementById('meta'),
  counter: document.getElementById('counter'),
  prevBtn: document.getElementById('prev-btn'),
  nextBtn: document.getElementById('next-btn'),
  scrollBtn: document.getElementById('scroll-btn'),
  slowerBtn: document.getElementById('slower-btn'),
  fasterBtn: document.getElementById('faster-btn'),
  mirrorBtn: document.getElementById('mirror-btn'),
  closeBtn: document.getElementById('close-btn'),
  viewport: document.getElementById('viewport'),
  cueNote: document.getElementById('cue-note'),
  scriptText: document.getElementById('script-text'),
  nextLine: document.getElementById('next-line'),
};

let payload = {
  title: 'ClickVideo',
  blocks: [],
  activeBlockId: null,
  fontSizePx: 26,
  scrollWpm: 180,
  mirrorText: false,
};
let activeIndex = 0;
let scrolling = false;
let rafId = 0;
let lastFrame = 0;

function render() {
  const blocks = payload.blocks || [];
  if (activeIndex >= blocks.length) activeIndex = Math.max(0, blocks.length - 1);
  const current = blocks[activeIndex];
  const next = blocks[activeIndex + 1];

  el.meta.textContent = `${payload.title || '隐身提词器'} · 录屏不可见`;
  el.counter.textContent = blocks.length ? `${activeIndex + 1} / ${blocks.length}` : '0 / 0';
  el.scriptText.style.fontSize = `${Math.max(16, Math.min(54, payload.fontSizePx || 26))}px`;
  el.scriptText.classList.toggle('is-mirrored', Boolean(payload.mirrorText));
  el.mirrorBtn.classList.toggle('is-active', Boolean(payload.mirrorText));
  el.scrollBtn.classList.toggle('is-active', scrolling);
  el.scrollBtn.textContent = scrolling ? '暂停' : '滚动';

  if (current) {
    el.scriptText.textContent = current.text;
    el.cueNote.hidden = !current.cueNote;
    el.cueNote.textContent = current.cueNote ? `提示：${current.cueNote}` : '';
  } else {
    el.scriptText.textContent = '暂无提词稿，请先在脚本栏或通过 MCP 写入分镜文案。';
    el.cueNote.hidden = true;
  }

  if (next) {
    el.nextLine.hidden = false;
    el.nextLine.textContent = `下一句：${next.text}`;
  } else {
    el.nextLine.hidden = true;
  }
}

function tickScroll(now) {
  if (!scrolling) return;
  if (lastFrame) {
    const dt = (now - lastFrame) / 1000;
    const pxPerSec = Math.max(14, ((payload.scrollWpm || 180) / 180) * 34);
    el.viewport.scrollTop += pxPerSec * dt;
  }
  lastFrame = now;
  rafId = requestAnimationFrame(tickScroll);
}

function setScrolling(next) {
  scrolling = Boolean(next);
  if (rafId) cancelAnimationFrame(rafId);
  rafId = 0;
  lastFrame = 0;
  if (scrolling) rafId = requestAnimationFrame(tickScroll);
  render();
}

function applyPayload(next) {
  if (!next) return;
  payload = { ...payload, ...next };
  const blocks = payload.blocks || [];
  if (payload.activeBlockId) {
    const idx = blocks.findIndex((b) => b.id === payload.activeBlockId);
    if (idx >= 0) activeIndex = idx;
  }
  el.viewport.scrollTop = 0;
  render();
}

el.dragHandle.addEventListener('mousedown', (event) => {
  if (event.button !== 0) return;
  invoke?.('desktop_start_teleprompter_drag').catch(() => {});
});
el.prevBtn.addEventListener('click', () => {
  activeIndex = Math.max(0, activeIndex - 1);
  el.viewport.scrollTop = 0;
  render();
});
el.nextBtn.addEventListener('click', () => {
  activeIndex = Math.min(Math.max(0, (payload.blocks?.length || 1) - 1), activeIndex + 1);
  el.viewport.scrollTop = 0;
  render();
});
el.scrollBtn.addEventListener('click', () => setScrolling(!scrolling));
el.slowerBtn.addEventListener('click', () => {
  payload.fontSizePx = Math.max(16, (payload.fontSizePx || 26) - 2);
  render();
});
el.fasterBtn.addEventListener('click', () => {
  payload.fontSizePx = Math.min(54, (payload.fontSizePx || 26) + 2);
  render();
});
el.mirrorBtn.addEventListener('click', () => {
  payload.mirrorText = !payload.mirrorText;
  render();
});
el.closeBtn.addEventListener('click', () => {
  setScrolling(false);
  invoke?.('desktop_teleprompter_hide').catch(() => {});
});

window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    setScrolling(false);
    invoke?.('desktop_teleprompter_hide').catch(() => {});
  } else if (event.code === 'Space') {
    event.preventDefault();
    setScrolling(!scrolling);
  } else if (event.key === 'ArrowRight') {
    el.nextBtn.click();
  } else if (event.key === 'ArrowLeft') {
    el.prevBtn.click();
  }
});

async function boot() {
  const initial = await invoke?.('desktop_teleprompter_state').catch(() => null);
  if (initial?.ok && initial.payload) applyPayload(initial.payload);
  listen?.('clickvideo://teleprompter-update', (event) => {
    applyPayload(event?.payload);
  });
}

boot();
