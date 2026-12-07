/**
 * ClickDemo content recorder.
 *
 * Injected on demand through `chrome.scripting.executeScript` (activeTab only —
 * no `<all_urls>` host permission). It observes real user interaction and posts
 * compact, already-normalized step payloads to the MV3 service worker.
 *
 * This file is a classic script on purpose: `executeScript` cannot inject ES
 * modules, so it stays self-contained and dependency-free.
 */
(() => {
  if (window.__clickDemoRecorder) {
    window.__clickDemoRecorder.ping();
    return;
  }

  const MAX_SNIPPET = 180;
  const HOVER_SAMPLES = 14;
  const MASKED_INPUT_TYPES = new Set(['password', 'email', 'tel', 'number', 'credit-card']);

  let active = true;
  let lastEventAt = 0;
  let hoverTrail = [];
  let lastPoint = null;
  let overlay = null;

  /* ---------------------------- selector builder ---------------------------- */

  function isStableToken(value) {
    if (!value) return false;
    if (value.length > 48) return false;
    // Reject CSS-in-JS / hashed class names that change on every build.
    if (/^(css|sc|jsx|emotion|styled)-?[a-z0-9]{4,}$/i.test(value)) return false;
    if (/\d{4,}/.test(value)) return false;
    if (/[A-Za-z0-9+/=]{16,}/.test(value) && !/-/.test(value)) return false;
    return /^[A-Za-z][\w-]*$/.test(value);
  }

  function buildSelector(el) {
    if (!el || el.nodeType !== 1) return 'body';
    const parts = [];
    let node = el;
    let depth = 0;

    while (node && node.nodeType === 1 && depth < 5) {
      let part = node.tagName.toLowerCase();

      if (node.id && isStableToken(node.id)) {
        parts.unshift(`#${CSS.escape(node.id)}`);
        break;
      }

      const testId =
        node.getAttribute('data-testid') ||
        node.getAttribute('data-test-id') ||
        node.getAttribute('data-qa') ||
        node.getAttribute('data-cy');
      if (testId) {
        parts.unshift(`[data-testid="${testId.replace(/"/g, '\\"')}"]`);
        break;
      }

      const aria = node.getAttribute('aria-label');
      if (aria && aria.length < 40) {
        parts.unshift(`${part}[aria-label="${aria.replace(/"/g, '\\"')}"]`);
        break;
      }

      const role = node.getAttribute('role');
      const name = node.getAttribute('name');
      if (name && isStableToken(name)) {
        parts.unshift(`${part}[name="${name}"]`);
        break;
      }
      if (role) part += `[role="${role}"]`;

      const parent = node.parentElement;
      if (parent) {
        const siblings = Array.from(parent.children).filter((child) => child.tagName === node.tagName);
        if (siblings.length > 1) part += `:nth-of-type(${siblings.indexOf(node) + 1})`;
      }

      parts.unshift(part);
      node = parent;
      depth += 1;
    }

    return parts.join(' > ') || 'body';
  }

  /* ------------------------------- text helpers ------------------------------ */

  function visibleText(el) {
    if (!el) return '';
    const raw = (el.getAttribute('aria-label') || el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
    return raw.slice(0, MAX_SNIPPET);
  }

  function describeTarget(el) {
    if (!el) return 'Click target';

    // Form controls: the visible text lives in an associated <label>, not in the
    // element itself, so "input" is never a useful caption.
    const control = el.closest('input, textarea, select');
    if (control) {
      const name = fieldName(control);
      const kind = (control.getAttribute('type') || control.tagName).toLowerCase();
      const verb = kind === 'select' ? 'Choose' : 'Fill in';
      return name ? `${verb} ${name}`.slice(0, 80) : `${verb} a field`.slice(0, 80);
    }

    const text = visibleText(el);
    if (text) return text.slice(0, 80);
    const placeholder = el.getAttribute?.('placeholder');
    if (placeholder) return `Fill in ${placeholder}`.slice(0, 80);
    const href = el.getAttribute?.('href');
    if (href) return `${el.tagName.toLowerCase()} → ${href}`.slice(0, 80);
    const aria = el.getAttribute?.('aria-label');
    if (aria) return aria.slice(0, 80);
    return el.tagName?.toLowerCase() || 'Click target';
  }

  /** Best-effort human name for a form control. */
  function fieldName(control) {
    if (!control) return '';
    const clean = (value) => String(value || '').replace(/\s+/g, ' ').replace(/\*$/, '').trim();

    const aria = clean(control.getAttribute('aria-label'));
    if (aria) return aria;

    // <label for="id">
    if (control.id) {
      const explicit = document.querySelector(`label[for="${CSS.escape(control.id)}"]`);
      const text = clean(explicit?.textContent);
      if (text) return text;
    }

    // Wrapping <label>
    const wrapping = control.closest('label');
    if (wrapping) {
      const text = clean(wrapping.textContent);
      if (text && text.length < 60) return text;
    }

    // A sibling/parent <label> without `for` (very common in React apps)
    const sibling = control.previousElementSibling;
    if (sibling && sibling.tagName === 'LABEL') {
      const text = clean(sibling.textContent);
      if (text) return text;
    }
    const parentLabel = control.parentElement?.querySelector?.('label');
    if (parentLabel) {
      const text = clean(parentLabel.textContent);
      if (text && text.length < 60) return text;
    }

    const placeholder = clean(control.getAttribute('placeholder'));
    if (placeholder) return placeholder;
    const name = clean(control.getAttribute('name'));
    if (name) return name.replace(/[_-]+/g, ' ');
    return '';
  }

  /** Confidence that we can turn the click into a readable narration line. */
  function inferIntent(el) {
    if (!el) return 'click';
    const tag = el.tagName.toLowerCase();
    const type = (el.getAttribute('type') || '').toLowerCase();
    const role = (el.getAttribute('role') || '').toLowerCase();
    if (tag === 'a') return 'navigate';
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return 'input';
    if (type === 'submit' || role === 'button' || tag === 'button') return 'submit';
    if (role === 'tab' || role === 'menuitem' || role === 'option') return 'select';
    if (role === 'checkbox' || role === 'switch') return 'toggle';
    return 'click';
  }

  function isSensitiveInput(el) {
    if (!el || !el.tagName) return false;
    const tag = el.tagName.toLowerCase();
    if (tag !== 'input' && tag !== 'textarea') return false;
    const type = (el.getAttribute('type') || 'text').toLowerCase();
    const autocomplete = (el.getAttribute('autocomplete') || '').toLowerCase();
    if (type === 'password') return true;
    if (MASKED_INPUT_TYPES.has(type)) return true;
    if (/cc-|current-password|new-password|one-time-code/.test(autocomplete)) return true;
    const name = `${el.getAttribute('name') || ''} ${el.getAttribute('id') || ''} ${el.getAttribute('placeholder') || ''}`;
    return /(password|passwd|secret|token|api[_-]?key|card|cvv|cvc|ssn|otp)/i.test(name);
  }

  /* ------------------------------- geometry -------------------------------- */

  function rectOf(el) {
    if (!el || typeof el.getBoundingClientRect !== 'function') return null;
    const rect = el.getBoundingClientRect();
    if (!rect || rect.width === 0 || rect.height === 0) return null;
    return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
  }

  function viewport() {
    return { width: window.innerWidth, height: window.innerHeight };
  }

  /* ------------------------------ PII scanning ------------------------------ */

  // Keep in sync with src/core/pii-redactor.js — the recorder runs as a classic
  // script (no ESM imports) so it carries a compact copy of the patterns. It only
  // needs to locate *where* on screen the text lives; masking happens in core.
  const SCAN_RULES = [
    /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/,
    /\b(?:(?:sk|rk)_(?:live|test|proj)_[A-Za-z0-9]{10,}|sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,})\b/,
    /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/,
    /\b(?:4\d{3}|5[1-5]\d{2}|3[47]\d{2})[ -]?\d{4}[ -]?\d{4}[ -]?\d{1,4}\b/,
    /\b(?:\+?86[-\s]?)?1[3-9]\d{9}\b/,
    /\b\d{3}-\d{2}-\d{4}\b/,
    /\b(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\b/,
  ];

  const SCAN_NODE_LIMIT = 900;
  const SCAN_RECT_LIMIT = 24;
  const TEXT_INPUT_TYPES = new Set(['text', 'search', 'url', 'tel', 'email']);

  /**
   * Form values live in the `value` property, not in a text node, so a TreeWalker
   * over text nodes cannot see `sk_live_…` sitting in an input. These are walked
   * separately.
   */
  function scanInputValues(scope) {
    const vp = viewport();
    const regions = [];
    let inputs;
    try {
      inputs = scope.querySelectorAll('input, textarea');
    } catch {
      return { regions, hit: false };
    }

    let hit = false;
    for (const input of Array.from(inputs).slice(0, 60)) {
      if (regions.length >= SCAN_RECT_LIMIT) break;
      if (input.closest('[data-clickdemo-overlay]')) continue;
      const type = (input.getAttribute('type') || 'text').toLowerCase();
      const value = String(input.value ?? '');
      const sensitive = isSensitiveInput(input);
      const looksSensitive = SCAN_RULES.some((rule) => rule.test(value));
      if (!value.trim() || (!sensitive && !TEXT_INPUT_TYPES.has(type) && !looksSensitive)) continue;
      if (!sensitive && !looksSensitive) continue;

      const rect = rectOf(input);
      if (!rect || rect.width < 2 || rect.height < 2) continue;
      if (rect.bottom < 0 || rect.top > vp.height) continue;

      const x = Math.max(0, rect.left) / vp.width;
      const y = Math.max(0, rect.top) / vp.height;
      const w = Math.min(vp.width, rect.left + rect.width) / vp.width - x;
      const h = Math.min(vp.height, rect.top + rect.height) / vp.height - y;
      if (w <= 0 || h <= 0) continue;

      regions.push({ x, y, w, h, mode: 'blur', source: 'auto' });
      hit = true;
    }
    return { regions, hit };
  }

  /**
   * Walks the visible text nodes and returns normalized rects for anything that
   * looks like PII, plus the rects of password/credit-card inputs. This is what
   * makes "auto-blur PII" a real pixel operation instead of a text-only redaction.
   */
  function scanPiiRegions(root) {
    const vp = viewport();
    if (!vp.width || !vp.height) return { regions: [], types: [] };
    const scope = root && root.isConnected ? root : document.body;
    if (!scope) return { regions: [], types: [] };

    const regions = [];
    const types = new Set();
    const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
        const parent = node.parentElement;
        if (!parent) return NodeFilter.FILTER_REJECT;
        if (parent.closest('[data-clickdemo-overlay]')) return NodeFilter.FILTER_REJECT;
        const tag = parent.tagName;
        if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT' || tag === 'TEMPLATE') return NodeFilter.FILTER_REJECT;
        const style = window.getComputedStyle(parent);
        if (style.visibility === 'hidden' || style.display === 'none' || style.opacity === '0') return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });

    let visited = 0;
    let node = walker.nextNode();
    while (node && visited < SCAN_NODE_LIMIT && regions.length < SCAN_RECT_LIMIT) {
      visited += 1;
      const text = node.nodeValue;
      if (SCAN_RULES.some((rule) => rule.test(text))) {
        const range = document.createRange();
        range.selectNodeContents(node);
        const rects = Array.from(range.getClientRects()).slice(0, 3);
        for (const rect of rects) {
          if (rect.width < 2 || rect.height < 2) continue;
          if (rect.bottom < 0 || rect.top > vp.height) continue;
          regions.push({
            x: Math.max(0, rect.left) / vp.width,
            y: Math.max(0, rect.top) / vp.height,
            w: Math.min(vp.width, rect.right) / vp.width - Math.max(0, rect.left) / vp.width,
            h: Math.min(vp.height, rect.bottom) / vp.height - Math.max(0, rect.top) / vp.height,
            mode: 'blur',
            source: 'auto',
          });
          if (regions.length >= SCAN_RECT_LIMIT) break;
        }
        types.add('text');
      }
      node = walker.nextNode();
    }

    // Sensitive / secret-bearing inputs: blur the whole control including its
    // padding, so the value cannot peek out at the left or right edge.
    const inputScan = scanInputValues(scope);
    regions.push(...inputScan.regions);
    if (inputScan.hit) types.add('input');

    return { regions, types: [...types] };
  }

  function pushHoverSample(x, y) {
    hoverTrail.push({ x, y });
    if (hoverTrail.length > HOVER_SAMPLES) hoverTrail.shift();
  }

  /* -------------------------------- overlay -------------------------------- */

  function ensureOverlay() {
    if (overlay && document.documentElement.contains(overlay)) return overlay;
    overlay = document.createElement('div');
    overlay.setAttribute('data-clickdemo-overlay', '');
    Object.assign(overlay.style, {
      position: 'fixed',
      right: '16px',
      bottom: '16px',
      zIndex: '2147483647',
      display: 'flex',
      alignItems: 'center',
      gap: '8px',
      padding: '8px 12px',
      borderRadius: '999px',
      font: '600 12px/1 ui-sans-serif, system-ui, sans-serif',
      color: '#e0f2fe',
      background: 'rgba(8,15,30,0.86)',
      boxShadow: '0 8px 28px -12px rgba(2,6,23,0.9)',
      border: '1px solid rgba(56,189,248,0.45)',
      pointerEvents: 'none',
      transition: 'opacity 180ms ease',
    });

    const dot = document.createElement('span');
    Object.assign(dot.style, {
      width: '8px',
      height: '8px',
      borderRadius: '50%',
      background: '#f43f5e',
      boxShadow: '0 0 0 3px rgba(244,63,94,0.25)',
    });
    const label = document.createElement('span');
    label.textContent = 'ClickDemo · 0 steps';
    label.setAttribute('data-clickdemo-overlay-label', '');
    overlay.appendChild(dot);
    overlay.appendChild(label);
    document.documentElement.appendChild(overlay);
    return overlay;
  }

  function setOverlayCount(count) {
    const el = ensureOverlay();
    const label = el.querySelector('[data-clickdemo-overlay-label]');
    if (label) label.textContent = `ClickDemo · ${count} step${count === 1 ? '' : 's'}`;
  }

  function removeOverlay() {
    if (overlay && overlay.parentElement) overlay.remove();
    overlay = null;
  }

  /* ------------------------------- messaging ------------------------------- */

  function send(type, payload) {
    try {
      chrome.runtime.sendMessage({ type, payload }, (response) => {
        if (chrome.runtime.lastError) return;
        if (response && typeof response.stepCount === 'number') setOverlayCount(response.stepCount);
        if (response && response.ok === false && response.reason === 'not_recording') {
          teardown();
        }
      });
    } catch {
      teardown();
    }
  }

  /* -------------------------------- capture -------------------------------- */

  function captureClick(event) {
    if (!active) return false;
    const target = event.target instanceof Element ? event.target : null;
    if (target && target.closest('[data-clickdemo-overlay]')) return false;
    // Clicking the extension's own UI must never be recorded.
    if (target && target.closest('[data-clickdemo-owned]')) return false;

    const now = Date.now();
    if (now - lastEventAt < 120) return false;
    lastEventAt = now;

    const vp = viewport();
    const rect = rectOf(target);
    const snippet = visibleText(target);
    const input = target && target.closest('input, textarea, select');
    const sensitive = isSensitiveInput(input);
    const scan = scanPiiRegions(document.body);

    const payload = {
      kind: inferIntent(target),
      x: event.clientX,
      y: event.clientY,
      nx: vp.width ? event.clientX / vp.width : 0.5,
      ny: vp.height ? event.clientY / vp.height : 0.5,
      viewport: vp,
      devicePixelRatio: window.devicePixelRatio || 1,
      selector: buildSelector(target),
      label: sensitive ? 'Fill in a protected field' : describeTarget(target),
      textSnippet: sensitive ? '' : snippet,
      inputType: input ? (input.getAttribute('type') || 'text') : null,
      sensitive,
      rect,
      scroll: { x: window.scrollX || 0, y: window.scrollY || 0 },
      hoverTrail: hoverTrail.slice(),
      regions: scan.regions,
      piiTypes: scan.types,
      pageUrl: location.href,
      pageTitle: document.title,
      timestamp: now,
    };

    // Prefer a click point inside the element box so a click on the element's
    // padding still zooms onto a sensible centre.
    if (rect) {
      const insideX = event.clientX >= rect.left && event.clientX <= rect.left + rect.width;
      const insideY = event.clientY >= rect.top && event.clientY <= rect.top + rect.height;
      if (!insideX || !insideY) {
        payload.x = rect.left + rect.width / 2;
        payload.y = rect.top + rect.height / 2;
        payload.nx = vp.width ? payload.x / vp.width : 0.5;
        payload.ny = vp.height ? payload.y / vp.height : 0.5;
      }
    }

    send('RECORD_STEP', payload);
    return true;
  }

  let pendingTimer = 0;
  let lastUrl = location.href;

  function onClick(event) {
    if (!active) return;
    // Delay just enough for the SPA to finish the click's own re-render, so the
    // screenshot taken afterwards shows the result rather than the trigger.
    clearTimeout(pendingTimer);
    pendingTimer = window.setTimeout(() => {
      captureClick(event);
      lastUrl = location.href;
    }, 220);
  }

  function onPointerMove(event) {
    if (!active) return;
    const now = performance.now();
    if (now - (onPointerMove.last || 0) < 90) return;
    onPointerMove.last = now;
    pushHoverSample(event.clientX, event.clientY);
  }

  function onKeyDown(event) {
    if (!active) return;
    if (event.key === 'Enter' && !event.shiftKey) {
      const el = document.activeElement;
      if (el && /^(input|textarea|select)$/i.test(el.tagName)) {
        const rect = rectOf(el);
        const vp = viewport();
        const sensitive = isSensitiveInput(el);
        send('RECORD_STEP', {
          kind: 'submit',
          x: rect ? rect.left + rect.width / 2 : vp.width / 2,
          y: rect ? rect.top + rect.height / 2 : vp.height / 2,
          nx: rect ? (rect.left + rect.width / 2) / vp.width : 0.5,
          ny: rect ? (rect.top + rect.height / 2) / vp.height : 0.5,
          viewport: vp,
          devicePixelRatio: window.devicePixelRatio || 1,
          selector: buildSelector(el),
          label: sensitive ? 'Submit protected form' : `Press Enter in ${el.getAttribute('placeholder') || el.tagName.toLowerCase()}`,
          textSnippet: sensitive ? '' : visibleText(el),
          sensitive,
          rect,
          scroll: { x: window.scrollX || 0, y: window.scrollY || 0 },
          hoverTrail: [],
          pageUrl: location.href,
          pageTitle: document.title,
          timestamp: Date.now(),
        });
      }
    }
  }

  function teardown() {
    if (!active) return;
    active = false;
    clearTimeout(pendingTimer);
    window.removeEventListener('click', onClick, true);
    window.removeEventListener('pointermove', onPointerMove, true);
    window.removeEventListener('keydown', onKeyDown, true);
    window.removeEventListener('pagehide', teardown, true);
    removeOverlay();
  }

  window.__clickDemoRecorder = {
    ping() {
      ensureOverlay();
    },
    stop: teardown,
    get active() {
      return active;
    },
    version: '1.0.0',
  };

  window.addEventListener('click', onClick, true);
  window.addEventListener('pointermove', onPointerMove, { capture: true, passive: true });
  window.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('pagehide', teardown, true);

  ensureOverlay();
})();
