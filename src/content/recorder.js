(() => {
  if (window.__clickDemoRecorderInstalled) {
    return;
  }
  window.__clickDemoRecorderInstalled = true;

  function buildSelector(el) {
    if (!el || !el.tagName) return 'body';
    if (el.id) return `#${el.id}`;
    return el.tagName.toLowerCase();
  }

  document.addEventListener(
    'click',
    (event) => {
      const target = event.target instanceof Element ? event.target : null;
      const rect = target ? target.getBoundingClientRect() : null;
      const label = target?.textContent?.trim().slice(0, 80) || 'Click target';

      // TODO(P1): Capture scroll offsets, input masking, and hover cursor trail samples.
      chrome.runtime.sendMessage({
        type: 'RECORD_STEP',
        payload: {
          x: event.clientX,
          y: event.clientY,
          devicePixelRatio: window.devicePixelRatio || 1,
          viewport: { width: window.innerWidth, height: window.innerHeight },
          selector: buildSelector(target),
          rect: rect ? { left: rect.left, top: rect.top, width: rect.width, height: rect.height } : null,
          label,
          timestamp: Date.now(),
        },
      });
    },
    true,
  );
})();
