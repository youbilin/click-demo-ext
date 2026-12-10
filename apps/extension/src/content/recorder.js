/**
 * ClickVideo content recorder.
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
  const RECORDING_UI_TOKENS = /* @clickvideo-ui-tokens */ '';
  const HOVER_SAMPLES = 14;
  const MASKED_INPUT_TYPES = new Set(['password', 'email', 'tel', 'number', 'credit-card']);

  let active = true;
  let paused = false;
  let startedAt = Date.now();
  let clockTimer = 0;
  let lastEventAt = 0;
  let hoverTrail = [];
  let lastPoint = null;
  let overlay = null;
  let saveFailed = false;
  let retrySaveBtn = null;
  let dotEl = null;
  let resultBtn = null;
  let undoBtn = null;
  let pauseBtn = null;
  let recorderLang = /^zh\b/i.test(navigator.language || '') ? 'zh' : 'en';
  let overlayCount = 0;
  let typingSession = null;
  const recorderText = (en, zh) => recorderLang === 'zh' ? zh : en;
  function formatElapsed(ms = 0) {
    const sec = Math.max(0, Math.floor(ms / 1000));
    return `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
  }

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
    if (tag !== 'input' && tag !== 'textarea' && !el.isContentEditable && el.getAttribute('role') !== 'textbox') return false;
    const type = (el.getAttribute('type') || 'text').toLowerCase();
    const autocomplete = (el.getAttribute('autocomplete') || '').toLowerCase();
    if (type === 'password') return true;
    if (MASKED_INPUT_TYPES.has(type)) return true;
    if (/cc-|current-password|new-password|one-time-code/.test(autocomplete)) return true;
    const name = `${el.getAttribute('name') || ''} ${el.getAttribute('id') || ''} ${el.getAttribute('placeholder') || ''}`;
    return /(password|passwd|secret|token|api[_-]?key|card|cvv|cvc|ssn|otp|email|phone|mobile)/i.test(name);
  }

  /* ------------------------------- geometry -------------------------------- */

  function rectOf(el) {
    if (!el || typeof el.getBoundingClientRect !== 'function') return null;
    const rect = el.getBoundingClientRect();
    if (!rect || rect.width === 0 || rect.height === 0) return null;
    return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
  }

  function viewport() {
    const vv = window.visualViewport;
    if (vv && vv.scale > 1.01) {
      return {
        width: vv.width,
        height: vv.height,
        offsetLeft: vv.offsetLeft || 0,
        offsetTop: vv.offsetTop || 0,
        pinchScale: vv.scale,
      };
    }
    return {
      width: window.innerWidth,
      height: window.innerHeight,
      offsetLeft: 0,
      offsetTop: 0,
      pinchScale: 1,
    };
  }

  function toViewportPoint(clientX, clientY, vp) {
    const x = clientX - (vp.offsetLeft || 0);
    const y = clientY - (vp.offsetTop || 0);
    return {
      x,
      y,
      nx: vp.width ? Math.min(1, Math.max(0, x / vp.width)) : 0.5,
      ny: vp.height ? Math.min(1, Math.max(0, y / vp.height)) : 0.5,
    };
  }

  /* ------------------------------ PII scanning ------------------------------ */

  // Keep in sync with src/core/pii-redactor.js — the recorder runs as a classic
  // script (no ESM imports) so it carries a compact copy of the patterns. It only
  // needs to locate *where* on screen the text lives; masking happens in core.
  const SCAN_RULES = [
    { type: 'api_key', regex: /\b(?:(?:sk|rk)_(?:live|test|proj)_[A-Za-z0-9]{10,}|sk-(?:proj-|live_|test_)?[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abposr]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{30,}|AKIA[0-9A-Z]{16})\b/g },
    { type: 'jwt', regex: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g },
    { type: 'bearer', regex: /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/g },
    { type: 'card', regex: /\b(?:4\d{3}|5[1-5]\d{2}|3[47]\d{2}|6(?:011|5\d{2}))[ -]?\d{4}[ -]?\d{4}[ -]?\d{1,4}\b/g },
    { type: 'ssn', regex: /\b\d{3}-\d{2}-\d{4}\b/g },
    { type: 'email', regex: /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g },
    { type: 'phone', regex: /\b(?:\+?86[-\s]?)?1[3-9]\d{9}\b/g },
    { type: 'phone', regex: /\+\d{1,3}[ -]?(?:\(\d{1,4}\)[ -]?)?\d{3,4}[ -]?\d{3,4}(?:[ -]?\d{1,4})?/g },
    { type: 'private_ip', regex: /\b(?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}\b/g },
    { type: 'ip', regex: /\b(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\b/g },
  ];

  const SCAN_NODE_LIMIT = 900;
  const SCAN_RECT_LIMIT = 24;
  const TEXT_INPUT_TYPES = new Set(['text', 'search', 'url', 'tel', 'email']);

  function findRuleMatches(text) {
    const hits = [];
    for (const rule of SCAN_RULES) {
      const re = new RegExp(rule.regex.source, rule.regex.flags);
      let m = re.exec(text);
      let guard = 0;
      while (m !== null && guard < 12) {
        hits.push({ type: rule.type, index: m.index, end: m.index + m[0].length });
        if (m[0].length === 0) re.lastIndex += 1;
        m = re.exec(text);
        guard += 1;
      }
    }
    return hits;
  }

  /**
   * Form values live in the `value` property, not in a text node, so a TreeWalker
   * over text nodes cannot see `sk_live_…` sitting in an input. These are walked
   * separately.
   */
  function scanInputValues(scope) {
    const vp = viewport();
    const regions = [];
    const types = new Set();
    let inputs;
    try {
      inputs = scope.querySelectorAll('input, textarea, [contenteditable="true"], [role="textbox"]');
    } catch {
      return { regions, types };
    }

    for (const input of Array.from(inputs).slice(0, 60)) {
      if (regions.length >= SCAN_RECT_LIMIT) break;
      if (input.closest('[data-clickdemo-overlay]')) continue;
      const type = (input.getAttribute('type') || 'text').toLowerCase();
      const value = inputValue(input);
      const sensitive = isSensitiveInput(input);
      const matches = value.trim() ? findRuleMatches(value) : [];
      const looksSensitive = matches.length > 0;
      if (!value.trim() || (!sensitive && !TEXT_INPUT_TYPES.has(type) && !looksSensitive)) continue;
      if (!sensitive && !looksSensitive) continue;

      const rect = rectOf(input);
      if (!rect || rect.width < 2 || rect.height < 2) continue;
      if (rect.top + rect.height < 0 || rect.top > vp.height) continue;

      const x = Math.max(0, rect.left) / vp.width;
      const y = Math.max(0, rect.top) / vp.height;
      const w = Math.min(vp.width, rect.left + rect.width) / vp.width - x;
      const h = Math.min(vp.height, rect.top + rect.height) / vp.height - y;
      if (w <= 0 || h <= 0) continue;

      const hitTypes = matches.length ? [...new Set(matches.map((m) => m.type))] : ['sensitive_input'];
      for (const t of hitTypes) types.add(t);
      regions.push({ x, y, w, h, mode: 'blur', source: 'auto', piiTypes: hitTypes });
    }
    return { regions, types };
  }

  /**
   * Walks the visible text nodes and returns normalized rects for exact matched
   * PII spans, plus the rects of password/secret/PII inputs. This is what makes
   * "auto-blur PII" a real pixel operation instead of a text-only redaction.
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
      const matches = findRuleMatches(text);
      if (matches.length) {
        for (const match of matches) {
          if (regions.length >= SCAN_RECT_LIMIT) break;
          const range = document.createRange();
          try {
            range.setStart(node, Math.max(0, Math.min(text.length, match.index)));
            range.setEnd(node, Math.max(0, Math.min(text.length, match.end)));
          } catch {
            range.selectNodeContents(node);
          }
          const rects = Array.from(range.getClientRects()).slice(0, 3);
          for (const rect of rects) {
            if (rect.width < 2 || rect.height < 2) continue;
            if (rect.bottom < 0 || rect.top > vp.height) continue;
            const left = Math.max(0, rect.left);
            const top = Math.max(0, rect.top);
            const w = Math.min(vp.width, rect.right) - left;
            const h = Math.min(vp.height, rect.bottom) - top;
            if (w <= 0 || h <= 0) continue;
            regions.push({
              x: left / vp.width,
              y: top / vp.height,
              w: w / vp.width,
              h: h / vp.height,
              mode: 'blur',
              source: 'auto',
              piiTypes: [match.type],
            });
            types.add(match.type);
            if (regions.length >= SCAN_RECT_LIMIT) break;
          }
        }
      }
      node = walker.nextNode();
    }

    // Sensitive / secret-bearing inputs: blur the whole control including its
    // padding, so the value cannot peek out at the left or right edge.
    const inputScan = scanInputValues(scope);
    regions.push(...inputScan.regions);
    for (const t of inputScan.types) types.add(t);

    return { regions, types: [...types] };
  }

  function pushHoverSample(x, y) {
    hoverTrail.push({ x, y });
    if (hoverTrail.length > HOVER_SAMPLES) hoverTrail.shift();
  }

  /* -------------------------------- overlay (Shadow DOM) ------------------- */

  let hoverEnabled = true;
  let hudOffset = null;
  let hoverBoxEl = null;
  let hoverTagEl = null;
  let pulseEl = null;
  let pillEl = null;
  let countLabelEl = null;
  let hoverToggleBtn = null;
  let hoverRaf = 0;
  let lastHoverEvent = null;

  function resolveHoverTarget(raw) {
    if (!(raw instanceof Element)) return null;
    if (raw.closest('[data-clickdemo-overlay], [data-clickdemo-owned]')) return null;
    const semantic = raw.closest(
      'button, a, [role="button"], [role="menuitem"], [role="option"], [role="tab"], [role="checkbox"], [role="switch"], input, textarea, select, label',
    );
    const candidate = semantic || raw;
    const rect = rectOf(candidate);
    if (!rect || rect.width < 6 || rect.height < 6) return null;
    const vp = viewport();
    if (rect.width * rect.height > vp.width * vp.height * 0.65) return null;
    return { el: candidate, rect };
  }

  function updateHoverHighlight(event) {
    if (!active || paused || !hoverEnabled || !hoverBoxEl) return;
    if (overlay && overlay.style.visibility === 'hidden') return;
    const resolved = resolveHoverTarget(event?.target);
    if (!resolved) {
      hoverBoxEl.style.opacity = '0';
      return;
    }
    const { el: targetEl, rect } = resolved;
    const pad = 3;
    hoverBoxEl.style.left = `${Math.round(rect.left - pad)}px`;
    hoverBoxEl.style.top = `${Math.round(rect.top - pad)}px`;
    hoverBoxEl.style.width = `${Math.round(rect.width + pad * 2)}px`;
    hoverBoxEl.style.height = `${Math.round(rect.height + pad * 2)}px`;
    hoverBoxEl.style.opacity = '1';

    if (hoverTagEl) {
      const sensitive = isSensitiveInput(targetEl) || Boolean(targetEl.closest?.('input[type="password"]'));
      const tag = targetEl.tagName.toLowerCase();
      const label = sensitive ? 'Protected field' : describeTarget(targetEl);
      hoverTagEl.textContent = `${tag} · ${label}`.slice(0, 44);
      hoverTagEl.style.top = rect.top < 32 ? `${Math.round(rect.height + pad * 2 + 6)}px` : '-24px';
    }
  }

  function triggerCapturePulse(x, y) {
    if (!pulseEl || !active) return;
    pulseEl.style.left = `${Math.round(x)}px`;
    pulseEl.style.top = `${Math.round(y)}px`;
    pulseEl.classList.remove('is-firing');
    void pulseEl.offsetWidth;
    pulseEl.classList.add('is-firing');
  }

  function ensureOverlay() {
    if (overlay && document.documentElement.contains(overlay)) return overlay;
    overlay = document.createElement('div');
    overlay.setAttribute('data-clickdemo-overlay', '');
    Object.assign(overlay.style, {
      position: 'fixed',
      inset: '0',
      zIndex: '2147483647',
      pointerEvents: 'none',
      margin: '0',
      padding: '0',
      border: '0',
      background: 'transparent',
    });

    const shadow = overlay.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = RECORDING_UI_TOKENS + `
      :host { font: 12px/1.4 var(--font-ui); letter-spacing: normal; text-transform: none; }
      * { box-sizing: border-box; font-family: var(--font-ui); }
      [hidden] { display: none !important; }
      .cd-hover-box {
        position: fixed;
        pointer-events: none;
        border-radius: 8px;
        border: 2px solid #0066cc;
        box-shadow: inset 0 0 0 1.5px rgba(255,255,255,0.92), 0 0 0 1px rgba(255,255,255,0.35), 0 6px 20px rgba(59,130,246,0.32);
        opacity: 0;
        transition: opacity 90ms ease, left 70ms ease, top 70ms ease, width 70ms ease, height 70ms ease;
      }
      .cd-hover-tag {
        position: absolute;
        left: 0;
        top: -24px;
        max-width: 240px;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        padding: 3px 7px;
        border-radius: 6px;
        background: var(--glass);
        border: 1px solid var(--line-strong);
        color: var(--fg);
        font-size: 10.5px;
        font-weight: 600;
        box-shadow: var(--shadow-float);
      }
      .cd-pulse {
        position: fixed;
        width: 20px;
        height: 20px;
        margin: -10px 0 0 -10px;
        border-radius: 999px;
        border: 2.5px solid #3b82f6;
        background: rgba(59,130,246,0.2);
        opacity: 0;
        pointer-events: none;
      }
      .cd-pulse.is-firing {
        animation: cd-rec-pulse 420ms cubic-bezier(0.22,1,0.36,1) forwards;
      }
      @keyframes cd-rec-pulse {
        0% { opacity: 0.95; transform: scale(0.5); }
        100% { opacity: 0; transform: scale(2.8); }
      }
      .cd-pill {
        position: fixed;
        top: 16px;
        left: 50%;
        transform: translateX(-50%);
        pointer-events: auto;
        user-select: none;
        display: inline-flex;
        align-items: center;
        gap: 6px;
        height: 36px;
        padding: 4px 12px 4px 11px;
        border-radius: 999px;
        color: var(--fg);
        background: var(--glass);
        backdrop-filter: blur(22px) saturate(160%);
        border: 1px solid var(--line-strong);
        box-shadow: var(--shadow-float), 0 8px 28px rgba(0, 0, 0, 0.28);
        font-size: 12px;
        font-weight: 600;
        font-variant-numeric: tabular-nums;
        max-width: calc(100vw - 24px);
        transition: padding 220ms cubic-bezier(0.22, 1, 0.36, 1), border-color 180ms ease;
      }
      .cd-pill.is-dragged { transform: none; }
      .cd-controls {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        overflow: hidden;
        max-width: 0;
        opacity: 0;
        margin-left: 0;
        pointer-events: none;
        transition: max-width 240ms cubic-bezier(0.22, 1, 0.36, 1), opacity 180ms ease, margin-left 220ms ease;
      }
      .cd-pill:hover,
      .cd-pill:focus-within,
      .cd-pill.is-expanded,
      .cd-pill.has-alert {
        padding-right: 6px;
      }
      .cd-pill:hover .cd-controls,
      .cd-pill:focus-within .cd-controls,
      .cd-pill.is-expanded .cd-controls,
      .cd-pill.has-alert .cd-controls {
        max-width: 340px;
        opacity: 1;
        margin-left: 4px;
        pointer-events: auto;
      }
      @media (prefers-reduced-motion: reduce) {
        .cd-pill, .cd-controls { transition: none; }
      }
      .cd-grip {
        display: inline-flex;
        align-items: center;
        gap: 7px;
        cursor: grab;
        white-space: nowrap;
        padding: 2px 2px 2px 0;
      }
      .cd-grip:active { cursor: grabbing; }
      .cd-dot {
        width: 8px;
        height: 8px;
        border-radius: 999px;
        background: #ef4444;
        box-shadow: 0 0 8px rgba(239, 68, 68, 0.55);
        animation: cd-dot-pulse 1.4s ease-in-out infinite;
        flex: none;
      }
      .cd-dot.is-paused {
        background: #f59e0b;
        box-shadow: 0 0 8px rgba(245, 158, 11, 0.5);
        animation: none;
      }
      @keyframes cd-dot-pulse {
        0%, 100% { opacity: 1; }
        50% { opacity: 0.45; }
      }
      .cd-icon-btn {
        width: 28px;
        height: 28px;
        border-radius: 999px;
        border: 1px solid transparent;
        background: transparent;
        color: var(--fg);
        display: grid;
        place-items: center;
        cursor: pointer;
        padding: 0;
        flex: none;
      }
      .cd-icon-btn.is-on {
        background: var(--accent-soft);
        color: var(--accent);
      }
      .cd-icon-btn:hover { background: var(--panel-2); }
      .cd-stop {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        border: 0;
        border-radius: 999px;
        padding: 5px 11px;
        min-height: 28px;
        font-size: 11.5px;
        font-weight: 650;
        color: #ffffff;
        background: #dc2626;
        cursor: pointer;
        white-space: nowrap;
        flex: none;
      }
      .cd-stop:hover { filter: brightness(1.08); }
    `;

    hoverBoxEl = document.createElement('div');
    hoverBoxEl.className = 'cd-hover-box';
    hoverTagEl = document.createElement('div');
    hoverTagEl.className = 'cd-hover-tag';
    hoverBoxEl.appendChild(hoverTagEl);

    pulseEl = document.createElement('div');
    pulseEl.className = 'cd-pulse';

    pillEl = document.createElement('div');
    pillEl.className = 'cd-pill';
    pillEl.setAttribute('role', 'toolbar');
    pillEl.setAttribute('aria-label', recorderText('Recording controls', '录制控制'));
    if (hudOffset) {
      pillEl.classList.add('is-dragged');
      pillEl.style.left = `${hudOffset.x}px`;
      pillEl.style.top = `${hudOffset.y}px`;
    }

    const grip = document.createElement('div');
    grip.className = 'cd-grip';
    grip.title = recorderText('Drag recorder island', '拖拽灵动岛位置');
    dotEl = document.createElement('span');
    dotEl.className = paused ? 'cd-dot is-paused' : 'cd-dot';
    countLabelEl = document.createElement('span');
    countLabelEl.setAttribute('role', 'status');
    countLabelEl.textContent = formatIslandStatus();
    grip.append(dotEl, countLabelEl);

    let dragHud = null;
    grip.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const rect = pillEl.getBoundingClientRect();
      dragHud = { dx: e.clientX - rect.left, dy: e.clientY - rect.top };
      pillEl.classList.add('is-dragged');
      pillEl.style.left = `${rect.left}px`;
      pillEl.style.top = `${rect.top}px`;
      grip.setPointerCapture?.(e.pointerId);
    });
    grip.addEventListener('pointermove', (e) => {
      if (!dragHud) return;
      const vp = viewport();
      const x = Math.max(8, Math.min(vp.width - pillEl.offsetWidth - 8, e.clientX - dragHud.dx));
      const y = Math.max(8, Math.min(vp.height - pillEl.offsetHeight - 8, e.clientY - dragHud.dy));
      hudOffset = { x, y };
      pillEl.style.left = `${x}px`;
      pillEl.style.top = `${y}px`;
    });
    grip.addEventListener('pointerup', (e) => {
      if (!dragHud) return;
      dragHud = null;
      grip.releasePointerCapture?.(e.pointerId);
    });

    const controls = document.createElement('div');
    controls.className = 'cd-controls';

    resultBtn = document.createElement('button');
    resultBtn.type = 'button';
    resultBtn.className = 'cd-icon-btn';
    resultBtn.title = recorderText('Capture overview result frame', '补拍全景结果帧');
    resultBtn.setAttribute('aria-label', resultBtn.title);
    resultBtn.innerHTML = '<svg viewBox="0 0 20 20" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 6.5h2.2l1.2-2h6.2l1.2 2h2.2a1.5 1.5 0 0 1 1.5 1.5v7a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 2 15V8a1.5 1.5 0 0 1 1.5-1.5z"/><circle cx="10" cy="11.2" r="2.7"/></svg>';
    resultBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (saveFailed) return;
      const vp = viewport();
      const scan = scanPiiRegions(document.body);
      sendStepWithCleanFrame({
        kind: 'result',
        label: recorderText('Result overview', '全景结果帧'),
        viewport: { width: vp.width, height: vp.height },
        devicePixelRatio: window.devicePixelRatio || 1,
        regions: scan.regions,
        piiTypes: scan.types,
        pageUrl: location.href,
      }, 'CAPTURE_RESULT_STEP');
    });

    undoBtn = document.createElement('button');
    undoBtn.type = 'button';
    undoBtn.className = 'cd-icon-btn';
    undoBtn.title = recorderText('Undo last step', '撤回上一步');
    undoBtn.setAttribute('aria-label', undoBtn.title);
    undoBtn.innerHTML = '<svg viewBox="0 0 20 20" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M5 8.5H13a3.5 3.5 0 1 1 0 7H8.5"/><path d="M8 5.5 5 8.5l3 3"/></svg>';
    undoBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      chrome.runtime.sendMessage({ type: 'UNDO_LAST_STEP' }, (res) => {
        if (chrome.runtime.lastError || !res?.ok) return;
        if (typeof res.stepCount === 'number') setOverlayCount(res.stepCount);
      });
    });

    pauseBtn = document.createElement('button');
    pauseBtn.type = 'button';
    pauseBtn.className = 'cd-icon-btn';
    const syncPauseIcon = () => {
      if (!pauseBtn) return;
      pauseBtn.title = paused ? recorderText('Resume recording', '继续录制') : recorderText('Pause recording', '暂停录制');
      pauseBtn.setAttribute('aria-label', pauseBtn.title);
      pauseBtn.classList.toggle('is-on', paused);
      pauseBtn.innerHTML = paused
        ? '<svg viewBox="0 0 20 20" width="12" height="12" fill="currentColor"><path d="M6 4.5 16 10 6 15.5z"/></svg>'
        : '<svg viewBox="0 0 20 20" width="12" height="12" fill="currentColor"><rect x="5" y="4" width="3.5" height="12" rx="1"/><rect x="11.5" y="4" width="3.5" height="12" rx="1"/></svg>';
    };
    syncPauseIcon();
    pauseBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const next = !paused;
      applyPausedState(next);
      syncPauseIcon();
      chrome.runtime.sendMessage({ type: next ? 'PAUSE_RECORDING' : 'RESUME_RECORDING' }, () => {
        void chrome.runtime.lastError;
      });
    });

    hoverToggleBtn = document.createElement('button');
    hoverToggleBtn.type = 'button';
    hoverToggleBtn.className = 'cd-icon-btn is-on';
    hoverToggleBtn.title = 'Toggle hover highlight preview';
    hoverToggleBtn.setAttribute('aria-label', recorderText('Preview hover highlight', '预览悬停高亮'));
    hoverToggleBtn.setAttribute('aria-pressed', 'true');
    hoverToggleBtn.innerHTML = '<svg viewBox="0 0 20 20" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="10" cy="10" r="5.5"/><circle cx="10" cy="10" r="1.5" fill="currentColor"/></svg>';
    hoverToggleBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      hoverEnabled = !hoverEnabled;
      hoverToggleBtn.classList.toggle('is-on', hoverEnabled);
      hoverToggleBtn.setAttribute('aria-pressed', String(hoverEnabled));
      if (!hoverEnabled && hoverBoxEl) hoverBoxEl.style.opacity = '0';
    });

    const stopBtn = document.createElement('button');
    stopBtn.type = 'button';
    stopBtn.className = 'cd-stop';
    stopBtn.innerHTML = '<svg viewBox="0 0 20 20" width="9" height="9" fill="currentColor"><rect x="4" y="4" width="12" height="12" rx="2"/></svg><span>Stop</span>';
    stopBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      try {
        chrome.runtime.sendMessage({ type: 'STOP_RECORDING' });
      } catch {
        teardown();
      }
    });

    retrySaveBtn = document.createElement('button');
    retrySaveBtn.type = 'button';
    retrySaveBtn.className = 'cd-stop';
    retrySaveBtn.textContent = 'Retry save';
    retrySaveBtn.hidden = true;
    retrySaveBtn.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      retrySaveBtn.disabled = true;
      chrome.runtime.sendMessage({ type: 'RETRY_RECORDING_SAVE' }, (response) => {
        retrySaveBtn.disabled = false;
        if (chrome.runtime.lastError || !response?.ok) return;
        saveFailed = false;
        pillEl?.classList.remove('has-alert');
        retrySaveBtn.hidden = true;
        setOverlayCount(response.stepCount || 0);
      });
    });

    controls.append(resultBtn, undoBtn, pauseBtn, hoverToggleBtn, retrySaveBtn, stopBtn);
    pillEl.append(grip, controls);
    shadow.append(style, hoverBoxEl, pulseEl, pillEl);
    document.documentElement.appendChild(overlay);
    if (!clockTimer) {
      clockTimer = window.setInterval(() => {
        if (!active || saveFailed || !countLabelEl) return;
        countLabelEl.textContent = formatIslandStatus();
      }, 1000);
    }
    const host = overlay;
    chrome.runtime.sendMessage({ type: 'GET_SETTINGS' }, (response) => {
      if (chrome.runtime.lastError || overlay !== host || !response?.ok) return;
      host.dataset.theme = response.settings?.theme || 'system';
      if (response.settings?.lang === 'zh' || response.settings?.lang === 'en') recorderLang = response.settings.lang;
      pillEl.setAttribute('aria-label', recorderText('Recording controls', '录制控制'));
      grip.title = recorderText('Drag recorder island', '拖拽灵动岛位置');
      resultBtn.title = recorderText('Capture overview result frame', '补拍全景结果帧');
      resultBtn.setAttribute('aria-label', resultBtn.title);
      undoBtn.title = recorderText('Undo last step', '撤回上一步');
      undoBtn.setAttribute('aria-label', undoBtn.title);
      syncPauseIcon();
      hoverToggleBtn.title = recorderText('Preview hover highlight', '预览悬停高亮');
      hoverToggleBtn.setAttribute('aria-label', hoverToggleBtn.title);
      stopBtn.querySelector('span').textContent = recorderText('Done', '完成');
      retrySaveBtn.textContent = recorderText('Retry save', '重试保存');
      if (!saveFailed) setOverlayCount(overlayCount);
    });
    return overlay;
  }

  function formatIslandStatus() {
    const clock = paused ? recorderText('PAUSED', '已暂停') : formatElapsed(Date.now() - startedAt);
    const steps = recorderText(`${overlayCount} step${overlayCount === 1 ? '' : 's'}`, `${overlayCount} 步`);
    return `${clock} · ${steps}`;
  }

  function applyPausedState(next) {
    paused = Boolean(next);
    if (paused && hoverBoxEl) hoverBoxEl.style.opacity = '0';
    dotEl?.classList.toggle('is-paused', paused);
    if (pauseBtn) {
      pauseBtn.title = paused ? recorderText('Resume recording', '继续录制') : recorderText('Pause recording', '暂停录制');
      pauseBtn.setAttribute('aria-label', pauseBtn.title);
      pauseBtn.classList.toggle('is-on', paused);
      pauseBtn.innerHTML = paused
        ? '<svg viewBox="0 0 20 20" width="12" height="12" fill="currentColor"><path d="M6 4.5 16 10 6 15.5z"/></svg>'
        : '<svg viewBox="0 0 20 20" width="12" height="12" fill="currentColor"><rect x="5" y="4" width="3.5" height="12" rx="1"/><rect x="11.5" y="4" width="3.5" height="12" rx="1"/></svg>';
    }
    if (!saveFailed && countLabelEl) countLabelEl.textContent = formatIslandStatus();
  }

  function setOverlayCount(count) {
    overlayCount = count;
    ensureOverlay();
    if (countLabelEl) countLabelEl.textContent = formatIslandStatus();
  }

  function removeOverlay() {
    if (clockTimer) {
      clearInterval(clockTimer);
      clockTimer = 0;
    }
    if (hoverRaf) {
      cancelAnimationFrame(hoverRaf);
      hoverRaf = 0;
    }
    if (overlay && overlay.parentElement) overlay.remove();
    overlay = null;
    hoverBoxEl = null;
    hoverTagEl = null;
    pulseEl = null;
    pillEl = null;
    countLabelEl = null;
    hoverToggleBtn = null;
    dotEl = null;
    resultBtn = null;
    undoBtn = null;
    pauseBtn = null;
  }

  function hideOverlayForCapture() {
    if (hoverBoxEl) hoverBoxEl.style.opacity = '0';
    if (overlay) {
      overlay.style.visibility = 'hidden';
      overlay.style.opacity = '0';
    }
  }

  function showOverlayAfterCapture() {
    if (overlay && active) {
      overlay.style.visibility = 'visible';
      overlay.style.opacity = '1';
    }
  }

  /* ------------------------------- messaging ------------------------------- */

  let standbyTimer = 0;
  let pendingPointer = null;
  let standbyInFlight = false;
  let domDirtySinceStandby = false;
  let changedSinceLastStep = false;
  let lastStepUrl = '';
  let pageChangeObserver = null;

  function startPageChangeWatch() {
    if (pageChangeObserver || typeof MutationObserver !== 'function' || !document.body) return;
    pageChangeObserver = new MutationObserver((records) => {
      const meaningful = records.some((r) => {
        const t = r.target instanceof Element ? r.target : r.target?.parentElement;
        return !t || !t.closest('[data-clickdemo-overlay]');
      });
      if (!meaningful) return;
      changedSinceLastStep = true;
    });
    pageChangeObserver.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['style', 'class', 'hidden', 'open', 'aria-hidden'],
    });
  }

  function isNavigationLink(el) {
    const link = el?.closest?.('a[href]');
    if (!link) return false;
    const href = (link.getAttribute('href') || '').trim();
    if (!href || href === '#' || href.startsWith('javascript:')) return false;
    return true;
  }

  function isInteractiveControl(el) {
    if (!el || el.nodeType !== 1) return false;
    return Boolean(
      el.closest('button, a, [role="button"], [role="menuitem"], [role="option"], [role="tab"], [role="checkbox"], [role="switch"], input, select, textarea, label'),
    );
  }

  function scheduleStandbyRefresh(delayMs = 560) {
    clearTimeout(standbyTimer);
    standbyTimer = window.setTimeout(() => {
      if (!active || pendingPointer || typingSession) return;
      refreshStandby();
    }, delayMs);
  }

  function refreshStandby() {
    if (!active || standbyInFlight) return;
    standbyInFlight = true;
    hideOverlayForCapture();
    let restored = false;
    const restore = () => {
      if (restored) return;
      restored = true;
      standbyInFlight = false;
      showOverlayAfterCapture();
    };
    const safety = window.setTimeout(restore, 900);
    const dispatch = () => {
      try {
        chrome.runtime.sendMessage(
          {
            type: 'REFRESH_STANDBY',
            payload: {
              pageUrl: location.href,
              scroll: { x: window.scrollX || 0, y: window.scrollY || 0 },
              viewport: viewport(),
            },
          },
          (res) => {
            clearTimeout(safety);
            restore();
            if (chrome.runtime.lastError) return;
            if (res?.ok && !res.skipped) {
              domDirtySinceStandby = false;
            } else if (res?.ok && res.skipped && active) {
              // Quota wasn't ready yet — retry shortly so standby never stays stale.
              scheduleStandbyRefresh(280);
            }
            if (res && res.ok === false && res.reason === 'not_recording') teardown();
          },
        );
      } catch {
        clearTimeout(safety);
        teardown();
      }
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(dispatch);
    else dispatch();
  }

  function sendStepWithCleanFrame(payload, messageType = 'RECORD_STEP') {
    if (saveFailed) return Promise.resolve({ ok: false, reason: 'storage_failed' });
    let complete;
    const completion = new Promise((resolve) => { complete = resolve; });
    payload.id ||= `step_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
    hideOverlayForCapture();
    let restored = false;
    const restore = () => {
      if (restored) return;
      restored = true;
      showOverlayAfterCapture();
      if (Number.isFinite(payload?.x) && Number.isFinite(payload?.y)) {
        triggerCapturePulse(payload.x, payload.y);
      }
    };
    // Safety fallback in case the worker takes unusually long or the tab navigates.
    const safety = window.setTimeout(restore, 1200);

    const dispatch = () => {
      try {
        chrome.runtime.sendMessage({ type: messageType, payload }, (response) => {
          clearTimeout(safety);
          restore();
          complete(response || { ok: false, reason: 'disconnected' });
          if (chrome.runtime.lastError) {
            if (countLabelEl) countLabelEl.textContent = 'Recorder disconnected — check Studio';
            return;
          }
          if (response?.reason === 'storage_failed') {
            saveFailed = true;
            pillEl?.classList.add('has-alert');
            if (countLabelEl) countLabelEl.textContent = 'Save failed';
            if (retrySaveBtn) retrySaveBtn.hidden = false;
            return;
          }
          if (response && typeof response.stepCount === 'number') setOverlayCount(response.stepCount);
          if (response?.warning && countLabelEl) countLabelEl.textContent += ' · frame needs repair';
          if (response && response.ok === false && response.reason === 'not_recording') {
            teardown();
            return;
          }
          scheduleStandbyRefresh(280);
        });
      } catch {
        clearTimeout(safety);
        complete({ ok: false, reason: 'disconnected' });
        teardown();
      }
    };

    if (messageType !== 'CAPTURE_INPUT_SAMPLE') lastStepUrl = location.href;
    // If DOM already mutated during the click (e.g. SPA switched view), keep
    // changedSinceLastStep = true so Stop captures the final post-click result screen!
    if (messageType !== 'CAPTURE_INPUT_SAMPLE') changedSinceLastStep = Boolean(payload.domMutatedDuringClick);

    if (messageType !== 'RECORD_STEP' || payload.preCaptureId || payload.useStandby) {
      dispatch();
    } else if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => dispatch());
    } else {
      dispatch();
    }
    return completion;
  }

  /* -------------------------------- capture -------------------------------- */

  function editableTarget(target) {
    const el = target instanceof Element ? target.closest('input, textarea, [contenteditable="true"], [contenteditable=""], [role="textbox"]') : null;
    if (!el || el.disabled || el.readOnly || el.closest('[data-clickdemo-overlay], [data-clickdemo-owned]')) return null;
    if (el.tagName === 'INPUT' && /^(button|submit|reset|checkbox|radio|range|color|file|hidden|image)$/i.test(el.type)) return null;
    return el;
  }

  function inputValue(el) { return String('value' in el ? el.value ?? '' : el.innerText || el.textContent || ''); }

  function confirmedInput(session) {
    if (session.composing) return;
    const value = inputValue(session.el).slice(0, 16000);
    if (!session.sensitive && findRuleMatches(value).length) session.sensitive = true;
    const count = Array.from(value).length;
    const time = Date.now() - session.startedAt;
    for (let i = session.count; i < count; i++) session.timestamps.push(time);
    session.count = count;
    session.text = session.sensitive ? '' : value;
    if (session.sensitive) session.initialText = '';
  }

  function typingPayload(session) {
    const scan = scanPiiRegions(document.body);
    return { ...session.payload, ...(session.sensitive ? { label: 'Fill in a protected field', textSnippet: '', sensitive: true } : {}),
      timestamp: session.startedAt, regions: scan.regions, piiTypes: scan.types,
      input: { renderMode: session.microRect && !session.sensitive ? 'micro-clip' : 'style-typewriter',
        typedText: session.sensitive ? '•'.repeat(Math.min(session.count, 16)) : session.text,
        initialText: session.initialText, charCount: session.count, masked: session.sensitive,
        charDelayMs: 62, jitterRatio: 0.25, computedStyle: session.style, caretColor: session.style.color,
        multiline: session.el.tagName === 'TEXTAREA' || session.el.isContentEditable,
        timestamps: session.timestamps.slice(0, 16000), capturedDurationMs: Date.now() - session.startedAt, microRect: session.microRect,
      } };
  }

  function beginTyping(el) {
    if (!active || paused || !el || typingSession?.el === el || saveFailed) return;
    if (typingSession) void finalizeTyping();
    const rect = rectOf(el);
    if (!rect) return;
    const style = getComputedStyle(el);
    const px = (value, fallback = 0) => Number.parseFloat(value) || fallback;
    const pointer = pendingPointer && editableTarget(pendingPointer.targetEl) === el ? pendingPointer : null;
    const payload = pointer ? { ...pointer.payload, preCaptureId: pointer.preCaptureId,
      useStandby: true, domDirtyBeforeClick: pointer.domDirtyBeforeClick } : buildClickPayload({ target: el,
        clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 });
    if (!payload) return;
    if (!pointer) { payload.useStandby = true; payload.domDirtyBeforeClick = domDirtySinceStandby; }
    payload.id ||= `step_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
    payload.kind = 'input';
    const session = { el, payload, startedAt: Date.now(), sensitive: isSensitiveInput(el), composing: false,
      count: 0, text: '', initialText: '', timestamps: [], timer: 0, observer: null, samplePending: false, microRect: null,
      style: { fontFamily: style.fontFamily, fontSizePx: px(style.fontSize, 15), fontWeight: px(style.fontWeight, 400),
        color: style.color, backgroundColor: style.backgroundColor, textAlign: style.textAlign,
        lineHeightPx: px(style.lineHeight, px(style.fontSize, 15) * 1.5),
        paddingPx: [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft].map((value) => px(value)),
      } };
    confirmedInput(session);
    session.initialText = session.sensitive ? '' : session.text;
    session.timestamps = [];
    typingSession = session;
    if (pointer) { pointer.flushed = true; cleanupPendingPointer(pointer); }
    session.begin = sendStepWithCleanFrame(typingPayload(session), 'BEGIN_INPUT');
    const findSuggestions = () => {
      if (typingSession !== session || session.sensitive) return;
      const field = rectOf(el);
      if (!field) return;
      for (const menu of document.querySelectorAll('[role="listbox"], [role="menu"], [data-suggestions]')) {
        const box = rectOf(menu);
        if (!box || box.width * box.height < 1800 || Math.abs(box.top - field.top - field.height) > 160
          || box.left > field.left + field.width + 40 || box.left + box.width < field.left - 40) continue;
        const vp = viewport();
        const left = Math.max(0, Math.min(field.left, box.left) - 8), top = Math.max(0, Math.min(field.top, box.top) - 8);
        session.microRect = { x: left / vp.width, y: top / vp.height,
          w: (Math.min(vp.width, Math.max(field.left + field.width, box.left + box.width) + 8) - left) / vp.width,
          h: (Math.min(vp.height, Math.max(field.top + field.height, box.top + box.height) + 8) - top) / vp.height };
      }
    };
    if (typeof MutationObserver === 'function') {
      session.observer = new MutationObserver(findSuggestions);
      session.observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'aria-hidden'] });
    }
    // captureVisibleTab is quota-limited; preserve actual sample timestamps instead of claiming 15 fps.
    session.timer = setInterval(() => {
      findSuggestions();
      if (!active || typingSession !== session || !session.microRect || session.samplePending || session.sensitive) return;
      session.samplePending = true;
      sendStepWithCleanFrame(typingPayload(session), 'CAPTURE_INPUT_SAMPLE').finally(() => { session.samplePending = false; });
    }, 560);
  }

  function finalizeTyping() {
    const session = typingSession;
    if (!session) return Promise.resolve();
    confirmedInput(session);
    typingSession = null;
    clearInterval(session.timer);
    session.observer?.disconnect();
    const payload = { ...typingPayload(session), domMutatedDuringClick: true };
    session.text = ''; session.initialText = '';
    return sendStepWithCleanFrame(payload, 'FINALIZE_INPUT');
  }

  function onFocusIn(event) { beginTyping(editableTarget(event.target)); }
  function onFocusOut(event) { if (typingSession?.el === editableTarget(event.target)) void finalizeTyping(); }
  function onBeforeInput(event) { if (active && !typingSession) beginTyping(editableTarget(event.target)); }
  function onTypingInput(event) {
    if (!active) return;
    if (!typingSession) beginTyping(editableTarget(event.target));
    if (typingSession?.el === editableTarget(event.target) && !event.isComposing) confirmedInput(typingSession);
    domDirtySinceStandby = true; changedSinceLastStep = true;
  }
  function onCompositionStart(event) { if (typingSession?.el === editableTarget(event.target)) typingSession.composing = true; }
  function onCompositionEnd(event) {
    if (typingSession?.el === editableTarget(event.target)) { typingSession.composing = false; confirmedInput(typingSession); }
  }

  function buildClickPayload(event) {
    const target = event.target instanceof Element ? event.target : null;
    if (target && target.closest('[data-clickdemo-overlay]')) return null;
    // Clicking the extension's own UI must never be recorded.
    if (target && target.closest('[data-clickdemo-owned]')) return null;

    const now = Date.now();
    const vp = viewport();
    const rect = rectOf(target);
    const snippet = visibleText(target);
    const input = target && target.closest('input, textarea, select');
    const sensitive = isSensitiveInput(input);
    const scan = scanPiiRegions(document.body);
    let pt = toViewportPoint(event.clientX, event.clientY, vp);

    // Prefer a click point inside the element box (e.g. keyboard-activated buttons
    // where clientX/clientY are 0, or clicks on outer padding).
    if (rect) {
      const insideX = event.clientX >= rect.left && event.clientX <= rect.left + rect.width;
      const insideY = event.clientY >= rect.top && event.clientY <= rect.top + rect.height;
      if (!insideX || !insideY) {
        pt = toViewportPoint(rect.left + rect.width / 2, rect.top + rect.height / 2, vp);
      }
    }

    return {
      kind: inferIntent(target),
      x: pt.x,
      y: pt.y,
      nx: pt.nx,
      ny: pt.ny,
      viewport: { width: vp.width, height: vp.height },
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
  }

  function cleanupPendingPointer(entry) {
    if (!entry) return;
    clearTimeout(entry.timeout);
    try {
      entry.observer?.disconnect();
    } catch {
      /* ignore */
    }
    if (pendingPointer === entry) pendingPointer = null;
  }

  function flushPendingClick(entry, forceStandby = false) {
    if (!entry || entry.flushed) return;
    entry.flushed = true;
    cleanupPendingPointer(entry);

    const now = Date.now();
    if (now - lastEventAt < 120) {
      showOverlayAfterCapture();
      return;
    }
    lastEventAt = now;

    const payload = {
      ...entry.payload,
      preCaptureId: entry.preCaptureId,
      domMutatedBeforePreCapture: Boolean(forceStandby || entry.domMutatedBeforePre),
      domMutatedDuringClick: Boolean(entry.domMutatedBeforePre || entry.domMutatedAfterPre),
      domDirtyBeforeClick: Boolean(entry.domDirtyBeforeClick),
      useStandby: Boolean(forceStandby),
    };
    sendStepWithCleanFrame(payload);
  }

  function onPointerDown(event) {
    if (!active || paused) return;
    if (event.button !== 0) return;
    if (typingSession) {
      if (editableTarget(event.target) === typingSession.el) return;
      void finalizeTyping();
    }
    const payload = buildClickPayload(event);
    if (!payload) return;

    // Cancel any stale unfinished pointerdown (e.g. user dragged away without clicking).
    if (pendingPointer) cleanupPendingPointer(pendingPointer);

    const preCaptureId = `pc_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const targetEl = event.target instanceof Element ? event.target : null;
    const entry = {
      preCaptureId,
      payload,
      targetEl,
      isInteractive: isInteractiveControl(targetEl),
      isLink: isNavigationLink(targetEl),
      downAt: Date.now(),
      clicked: false,
      flushed: false,
      preDone: false,
      domMutatedBeforePre: false,
      domMutatedAfterPre: false,
      domDirtyBeforeClick: domDirtySinceStandby,
      observer: null,
      timeout: 0,
    };

    // Detect if the click handler mutates the page (SPA route switch, modal open/close)
    // BEFORE PRE_CAPTURE finishes — in that case the service worker uses the pre-click
    // standby frame so the screenshot still shows the button the user clicked.
    if (typeof MutationObserver === 'function' && document.body) {
      entry.observer = new MutationObserver((records) => {
        const meaningful = records.some((r) => {
          const t = r.target instanceof Element ? r.target : r.target?.parentElement;
          return !t || !t.closest('[data-clickdemo-overlay]');
        });
        if (!meaningful) return;
        if (!entry.preDone) entry.domMutatedBeforePre = true;
        else entry.domMutatedAfterPre = true;
      });
      entry.observer.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['style', 'class', 'hidden', 'open', 'aria-hidden'],
      });
    }

    pendingPointer = entry;
    hideOverlayForCapture();

    // Expire if the user pressed down and never completed a click (e.g. drag-select).
    entry.timeout = window.setTimeout(() => {
      if (pendingPointer === entry && !entry.clicked) {
        cleanupPendingPointer(entry);
        showOverlayAfterCapture();
      }
    }, 1800);

    try {
      chrome.runtime.sendMessage(
        {
          type: 'PRE_CAPTURE',
          payload: {
            preCaptureId,
            pageUrl: payload.pageUrl,
            scroll: payload.scroll,
          },
        },
        () => {
          void chrome.runtime.lastError;
          entry.preDone = true;
          if (entry.clicked && !entry.flushed) {
            flushPendingClick(entry, false);
          } else if (!entry.clicked && pendingPointer === entry) {
            // Keep overlay hidden briefly while pointer is still down.
          }
        },
      );
    } catch {
      entry.preDone = true;
    }
  }

  function onPointerUp() {
    if (!active || !pendingPointer || pendingPointer.flushed || pendingPointer.clicked) return;
    const entry = pendingPointer;
    // Some modern UI libraries (Radix, Shadcn, MUI, AntD) execute menu/dropdown
    // actions on `pointerdown` and unmount the item before `click` can fire.
    // If an interactive target detached right after pointerdown, still capture it!
    if (entry.isInteractive && entry.targetEl && !entry.targetEl.isConnected) {
      entry.domMutatedBeforePre = true;
      window.setTimeout(() => {
        if (!entry.flushed && !entry.clicked) {
          flushPendingClick(entry, false);
        }
      }, 24);
    }
  }

  function onClick(event) {
    if (!active || paused) return;
    const target = event.target instanceof Element ? event.target : null;
    if (target && (target.closest('[data-clickdemo-overlay]') || target.closest('[data-clickdemo-owned]'))) return;
    const editable = editableTarget(target);
    if (editable) { beginTyping(editable); return; }

    if (pendingPointer && Date.now() - pendingPointer.downAt < 1800) {
      const entry = pendingPointer;
      entry.clicked = true;
      // Flush immediately for <a href> navigation links so page unload cannot drop the step.
      if (entry.preDone || entry.isLink) {
        flushPendingClick(entry, entry.isLink && !entry.preDone);
      } else {
        // Wait briefly for PRE_CAPTURE to return so we know whether the click's
        // own SPA handler mutated the DOM before PRE_CAPTURE finished.
        clearTimeout(entry.timeout);
        entry.timeout = window.setTimeout(() => flushPendingClick(entry, false), 140);
      }
      return;
    }

    // Fallback for keyboard-triggered clicks (Space/Enter on a button) with no pointerdown.
    const now = Date.now();
    if (now - lastEventAt < 120) return;
    lastEventAt = now;
    const payload = buildClickPayload(event);
    if (!payload) return;
    sendStepWithCleanFrame(payload);
  }

  function onPointerMove(event) {
    if (!active) return;
    lastHoverEvent = event;
    if (!hoverRaf && hoverEnabled) {
      hoverRaf = requestAnimationFrame(() => {
        hoverRaf = 0;
        if (lastHoverEvent) updateHoverHighlight(lastHoverEvent);
      });
    }
    const now = performance.now();
    if (now - (onPointerMove.last || 0) < 90) return;
    onPointerMove.last = now;
    pushHoverSample(event.clientX, event.clientY);
  }

  function onScrollOrInput() {
    if (!active) return;
    domDirtySinceStandby = true;
    scheduleStandbyRefresh(580);
  }

  function onKeyDown(event) {
    if (!active || paused) return;
    if (event.isComposing || typingSession?.composing || event.keyCode === 229) return;
    if (typingSession && (event.key === 'Tab' || (event.key === 'Enter' && !event.shiftKey))) void finalizeTyping();
    if (event.key === 'Enter' && !event.shiftKey) {
      const el = document.activeElement;
      if (el && /^(input|textarea|select)$/i.test(el.tagName)) {
        const now = Date.now();
        if (now - lastEventAt < 120) return;
        lastEventAt = now;
        const rect = rectOf(el);
        const vp = viewport();
        const sensitive = isSensitiveInput(el);
        const scan = scanPiiRegions(document.body);
        const name = fieldName(el);
        const pt = toViewportPoint(
          rect ? rect.left + rect.width / 2 : vp.width / 2,
          rect ? rect.top + rect.height / 2 : vp.height / 2,
          vp,
        );
        sendStepWithCleanFrame({
          kind: 'submit',
          x: pt.x,
          y: pt.y,
          nx: pt.nx,
          ny: pt.ny,
          viewport: { width: vp.width, height: vp.height },
          devicePixelRatio: window.devicePixelRatio || 1,
          selector: buildSelector(el),
          label: sensitive ? 'Submit protected form' : `Press Enter in ${name || el.tagName.toLowerCase()}`,
          textSnippet: sensitive ? '' : visibleText(el),
          sensitive,
          rect,
          scroll: { x: window.scrollX || 0, y: window.scrollY || 0 },
          hoverTrail: [],
          regions: scan.regions,
          piiTypes: scan.types,
          pageUrl: location.href,
          pageTitle: document.title,
          timestamp: now,
        });
      }
    }
  }

  function onPageHide() {
    void finalizeTyping();
    // If a link click triggered an immediate navigation before PRE_CAPTURE returned,
    // flush the step right now using the standby frame so the click is never lost.
    if (pendingPointer && pendingPointer.clicked && !pendingPointer.flushed) {
      flushPendingClick(pendingPointer, true);
    }
    teardown();
  }

  function teardown() {
    if (!active) return;
    active = false;
    clearTimeout(standbyTimer);
    if (pendingPointer) cleanupPendingPointer(pendingPointer);
    try {
      pageChangeObserver?.disconnect();
    } catch {
      /* ignore */
    }
    pageChangeObserver = null;
    if (typingSession) { clearInterval(typingSession.timer); typingSession.observer?.disconnect(); typingSession = null; }
    window.removeEventListener('pointerdown', onPointerDown, true);
    window.removeEventListener('pointerup', onPointerUp, true);
    window.removeEventListener('click', onClick, true);
    window.removeEventListener('pointermove', onPointerMove, true);
    window.removeEventListener('keydown', onKeyDown, true);
    window.removeEventListener('scroll', onScrollOrInput, true);
    window.removeEventListener('input', onTypingInput, true);
    window.removeEventListener('beforeinput', onBeforeInput, true);
    window.removeEventListener('focusin', onFocusIn, true);
    window.removeEventListener('focusout', onFocusOut, true);
    window.removeEventListener('compositionstart', onCompositionStart, true);
    window.removeEventListener('compositionend', onCompositionEnd, true);
    window.removeEventListener('pagehide', onPageHide, true);
    removeOverlay();
    try {
      delete window.__clickDemoRecorder;
    } catch {
      window.__clickDemoRecorder = null;
    }
  }

  window.__clickDemoRecorder = {
    ping(count) {
      ensureOverlay();
      if (typeof count === 'number') setOverlayCount(count);
    },
    prepareFinalCapture() {
      const changed = Boolean(changedSinceLastStep || (lastStepUrl && location.href !== lastStepUrl));
      if (overlay) {
        overlay.style.display = 'none';
        overlay.style.visibility = 'hidden';
      }
      const vp = viewport();
      const scan = changed ? scanPiiRegions(document.body) : { regions: [], types: [] };
      return {
        changed,
        viewport: { width: vp.width, height: vp.height },
        devicePixelRatio: window.devicePixelRatio || 1,
        regions: scan.regions,
        piiTypes: scan.types,
        pageUrl: location.href,
        pageTitle: document.title,
      };
    },
    finalizeInput: finalizeTyping,
    setPaused: applyPausedState,
    stop: teardown,
    get active() {
      return active;
    },
    version: '2.0.0',
  };

  window.addEventListener('pointerdown', onPointerDown, true);
  window.addEventListener('pointerup', onPointerUp, true);
  window.addEventListener('click', onClick, true);
  window.addEventListener('pointermove', onPointerMove, { capture: true, passive: true });
  window.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('scroll', onScrollOrInput, { capture: true, passive: true });
  window.addEventListener('input', onTypingInput, true);
  window.addEventListener('beforeinput', onBeforeInput, true);
  window.addEventListener('focusin', onFocusIn, true);
  window.addEventListener('focusout', onFocusOut, true);
  window.addEventListener('compositionstart', onCompositionStart, true);
  window.addEventListener('compositionend', onCompositionEnd, true);
  window.addEventListener('pagehide', onPageHide, true);

  ensureOverlay();
  startPageChangeWatch();
  // Sync initial step count (the service worker already captured the clean starting
  // standby frame before injecting this script; only refresh if re-injected on navigation).
  try {
    chrome.runtime.sendMessage({ type: 'GET_STATUS' }, (res) => {
      if (chrome.runtime.lastError) return;
      if (res?.ok && res.recording && typeof res.stepCount === 'number') {
        if (res.startedAt) startedAt = res.startedAt;
        applyPausedState(Boolean(res.paused));
        setOverlayCount(res.stepCount);
        if (res.pendingSave) {
          saveFailed = true;
          pillEl?.classList.add('has-alert');
          if (countLabelEl) countLabelEl.textContent = 'Save failed';
          if (retrySaveBtn) retrySaveBtn.hidden = false;
        }
        if (res.stepCount > 0) {
          // Arriving on a new page mid-recording means the last click navigated here!
          changedSinceLastStep = true;
          refreshStandby();
        }
      } else if (res?.ok && !res.recording) {
        teardown();
      }
    });
  } catch {
    /* ignore */
  }
})();
