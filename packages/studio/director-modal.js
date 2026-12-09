/**
 * Live Style Inspector + AI Director & MCP modal controller for ClickVideo Studio.
 *
 * Syncs live highlight, spotlight, backdrop, cursor, motion, callout, and caption
 * controls in the Style inspector tab directly to the active stage, and handles
 * the AI Director prompt / JSON patch / MCP modal.
 */

import {
  applyDirectorPatch,
  ASPECT_RATIOS,
  buildAiDirectorPrompt,
  CURSOR_PRESETS,
  HIGHLIGHT_STYLES,
  MOTION_PRESETS,
  normalizeDirector,
  resolveCursorStyle,
  resolveHighlightStyle,
} from '../core/director.js';

export function createDirectorModalController({
  el,
  getSession,
  setSession,
  getLang,
  activeDirector,
  pushUndo,
  persistSession,
  syncStageShell,
  renderEditor,
  renderTimeline,
  renderInspector,
  renderStage,
  updateTransport,
  tr,
  toast,
}) {
  let continuousUndoArmed = false;

  function sync() {
    const dir = activeDirector();
    const curStyle = resolveCursorStyle(dir);
    const hlStyle = resolveHighlightStyle(dir);

    el.highlightPresets?.querySelectorAll('[data-highlight-style]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.highlightStyle === hlStyle.style);
    });
    if (el.dirHlColor) el.dirHlColor.value = hlStyle.color;
    document.querySelectorAll('[data-hl-swatch]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.hlSwatch?.toLowerCase() === hlStyle.color.toLowerCase());
    });
    if (el.dirHlWidth) el.dirHlWidth.value = String(hlStyle.strokeWidth);
    if (el.dirHlWidthVal) el.dirHlWidthVal.textContent = `${hlStyle.strokeWidth.toFixed(1)}px`;
    if (el.dirHlPad) el.dirHlPad.value = String(hlStyle.padding);
    if (el.dirHlPadVal) el.dirHlPadVal.textContent = `${hlStyle.padding}px`;
    if (el.dirHlRadius) el.dirHlRadius.value = String(hlStyle.radius);
    if (el.dirHlRadiusVal) el.dirHlRadiusVal.textContent = `${hlStyle.radius}px`;
    if (el.dirHlPulse) el.dirHlPulse.checked = Boolean(hlStyle.pulse);

    if (el.dirSpotlight) el.dirSpotlight.checked = Boolean(dir.spotlight.enabled);
    if (el.dirSpotDim) el.dirSpotDim.value = String(dir.spotlight.dimOpacity);
    if (el.dirSpotDimVal) el.dirSpotDimVal.textContent = `${Math.round(dir.spotlight.dimOpacity * 100)}%`;

    el.aspectPresets?.querySelectorAll('[data-aspect-ratio]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.aspectRatio === (dir.aspectRatio || 'auto'));
    });
    el.wallpaperSwatches?.querySelectorAll('[data-backdrop]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.backdrop === dir.backdrop.preset);
    });
    el.cursorPresets?.querySelectorAll('[data-cursor-preset]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.cursorPreset === dir.cursor.preset);
    });
    if (el.dirWindowChrome) el.dirWindowChrome.checked = Boolean(dir.backdrop.windowChrome);
    if (el.dirCalloutStyle) el.dirCalloutStyle.value = dir.callout.style || 'floating';
    if (el.dirCalloutPlacement) el.dirCalloutPlacement.value = dir.callout.placement || 'auto';
    if (el.dirCalloutTheme) el.dirCalloutTheme.value = dir.callout.theme || 'dark-glass';
    if (el.dirIntroTitle) el.dirIntroTitle.value = dir.intro.enabled ? dir.intro.title : '';
    if (el.dirOutroTitle) el.dirOutroTitle.value = dir.outro.enabled ? dir.outro.title : '';
    if (el.dirCurSize) el.dirCurSize.value = String(dir.cursor.size);
    if (el.dirCurSizeVal) el.dirCurSizeVal.textContent = `${dir.cursor.size.toFixed(2)}×`;
    if (el.dirCurFill) el.dirCurFill.value = curStyle.fillColor;
    if (el.dirCurStroke) el.dirCurStroke.value = curStyle.strokeColor;
    if (el.dirCurClick) el.dirCurClick.value = curStyle.clickColor;
    if (el.dirCurRipple) el.dirCurRipple.value = dir.cursor.ripple || 'double';
    if (el.dirCurSpring) el.dirCurSpring.checked = Boolean(curStyle.springPhysics);
    if (el.dirCurBlur) el.dirCurBlur.checked = Boolean(curStyle.motionBlur);
    if (el.dirCurHideIdle) el.dirCurHideIdle.checked = Boolean(curStyle.hideIdle);
    if (el.dirMotionPreset) el.dirMotionPreset.value = dir.pacing.preset || 'apple-keynote';
    if (el.dirSpeed) el.dirSpeed.value = String(dir.pacing.speed);
    if (el.dirSpeedVal) el.dirSpeedVal.textContent = `${dir.pacing.speed.toFixed(1)}×`;
    if (el.dirCapPos) el.dirCapPos.value = dir.caption.position || 'bottom-center';
    if (el.dirCapCustomRow) el.dirCapCustomRow.hidden = dir.caption.position !== 'custom';
    if (el.dirCapX) el.dirCapX.value = String(dir.caption.customX);
    if (el.dirCapY) el.dirCapY.value = String(dir.caption.customY);
    if (el.dirCapFs) el.dirCapFs.value = String(dir.caption.fontSize);
    if (el.dirCapFsVal) el.dirCapFsVal.textContent = `${dir.caption.fontSize}px`;
    if (el.dirCapFw) el.dirCapFw.value = String(dir.caption.fontWeight);
    if (el.dirCapFg) el.dirCapFg.value = dir.caption.textColor;
    if (el.dirCapBg) el.dirCapBg.value = dir.caption.bgColor;
    if (el.dirCapOpacity) el.dirCapOpacity.value = String(dir.caption.bgOpacity);
  }

  function open() {
    if (!getSession() || !el.aiModal) return;
    sync();
    el.aiModal.hidden = false;
  }

  function close() {
    if (el.aiModal) el.aiModal.hidden = true;
  }

  async function patchDirector(updater, { recordUndo = true, persist = true } = {}) {
    const session = getSession();
    if (!session) return;
    if (recordUndo) pushUndo();
    const nextDir = activeDirector();
    updater(nextDir);
    session.director = normalizeDirector(nextDir, { stageStyle: session.stageStyle });
    session.stageStyle = session.director.backdrop.preset === 'none' ? 'bleed' : 'framed';
    if (el.exportStageStyle) el.exportStageStyle.value = session.stageStyle;
    setSession(session);
    sync();
    syncStageShell();
    await renderStage();
    if (persist) await persistSession();
  }

  function bindContinuous(inputEl, updater) {
    if (!inputEl) return;
    inputEl.addEventListener('pointerdown', () => {
      if (!continuousUndoArmed) {
        pushUndo();
        continuousUndoArmed = true;
      }
    });
    inputEl.addEventListener('input', () => {
      if (!continuousUndoArmed) {
        pushUndo();
        continuousUndoArmed = true;
      }
      void patchDirector(updater, { recordUndo: false, persist: false });
    });
    inputEl.addEventListener('change', async () => {
      continuousUndoArmed = false;
      await patchDirector(updater, { recordUndo: false, persist: true });
    });
  }

  el.aiDirectorBtn?.addEventListener('click', open);
  el.aiCloseX?.addEventListener('click', close);
  el.aiCloseBtn?.addEventListener('click', close);
  el.aiModal?.addEventListener('click', (event) => {
    if (event.target === el.aiModal) close();
  });

  // Highlight & spotlight controls
  el.highlightPresets?.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-highlight-style]');
    if (!btn) return;
    const style = btn.dataset.highlightStyle;
    if (!HIGHLIGHT_STYLES.includes(style)) return;
    void patchDirector((dir) => { dir.highlight.style = style; });
  });

  document.querySelectorAll('[data-hl-swatch]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const hex = btn.dataset.hlSwatch;
      if (!hex) return;
      void patchDirector((dir) => { dir.highlight.color = hex; });
    });
  });

  bindContinuous(el.dirHlColor, (dir) => { dir.highlight.color = el.dirHlColor.value; });
  bindContinuous(el.dirHlWidth, (dir) => { dir.highlight.strokeWidth = Number(el.dirHlWidth.value); });
  bindContinuous(el.dirHlPad, (dir) => { dir.highlight.padding = Number(el.dirHlPad.value); });
  bindContinuous(el.dirHlRadius, (dir) => { dir.highlight.radius = Number(el.dirHlRadius.value); });
  el.dirHlPulse?.addEventListener('change', () => {
    void patchDirector((dir) => { dir.highlight.pulse = Boolean(el.dirHlPulse.checked); });
  });
  el.dirSpotlight?.addEventListener('change', () => {
    void patchDirector((dir) => { dir.spotlight.enabled = Boolean(el.dirSpotlight.checked); });
  });
  bindContinuous(el.dirSpotDim, (dir) => { dir.spotlight.dimOpacity = Number(el.dirSpotDim.value); });

  // Backdrop, aspect ratio & chrome
  el.aspectPresets?.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-aspect-ratio]');
    if (!btn) return;
    const ratio = btn.dataset.aspectRatio;
    if (!ASPECT_RATIOS.includes(ratio)) return;
    void patchDirector((dir) => { dir.aspectRatio = ratio; });
  });
  el.wallpaperSwatches?.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-backdrop]');
    if (!btn) return;
    void patchDirector((dir) => { dir.backdrop.preset = btn.dataset.backdrop || 'aurora'; });
  });
  el.dirWindowChrome?.addEventListener('change', () => {
    void patchDirector((dir) => { dir.backdrop.windowChrome = Boolean(el.dirWindowChrome.checked); });
  });
  el.dirIntroTitle?.addEventListener('change', () => {
    const title = el.dirIntroTitle.value.trim();
    void patchDirector((dir) => {
      dir.intro.title = title;
      dir.intro.enabled = Boolean(title);
    });
  });
  el.dirOutroTitle?.addEventListener('change', () => {
    const title = el.dirOutroTitle.value.trim();
    void patchDirector((dir) => {
      dir.outro.title = title;
      dir.outro.enabled = Boolean(title);
    });
  });

  // Cursor & motion
  el.cursorPresets?.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-cursor-preset]');
    if (!btn) return;
    const id = btn.dataset.cursorPreset;
    if (!CURSOR_PRESETS[id]) return;
    void patchDirector((dir) => {
      dir.cursor.preset = id;
      dir.cursor.fillColor = '';
      dir.cursor.strokeColor = '';
      dir.cursor.clickColor = '';
    });
  });
  bindContinuous(el.dirCurSize, (dir) => { dir.cursor.size = Number(el.dirCurSize.value); });
  bindContinuous(el.dirCurFill, (dir) => { dir.cursor.fillColor = el.dirCurFill.value; });
  bindContinuous(el.dirCurStroke, (dir) => { dir.cursor.strokeColor = el.dirCurStroke.value; });
  bindContinuous(el.dirCurClick, (dir) => { dir.cursor.clickColor = el.dirCurClick.value; });
  el.dirCurRipple?.addEventListener('change', () => {
    void patchDirector((dir) => { dir.cursor.ripple = el.dirCurRipple.value; });
  });
  el.dirCurSpring?.addEventListener('change', () => {
    void patchDirector((dir) => { dir.cursor.springPhysics = Boolean(el.dirCurSpring.checked); });
  });
  el.dirCurBlur?.addEventListener('change', () => {
    void patchDirector((dir) => { dir.cursor.motionBlur = Boolean(el.dirCurBlur.checked); });
  });
  el.dirCurHideIdle?.addEventListener('change', () => {
    void patchDirector((dir) => { dir.cursor.hideIdle = Boolean(el.dirCurHideIdle.checked); });
  });

  el.dirMotionPreset?.addEventListener('change', () => {
    const id = el.dirMotionPreset.value;
    const preset = MOTION_PRESETS[id];
    if (!preset) return;
    const session = getSession();
    if (session) {
      session.motion = preset.easing;
      if (el.exportMotion) el.exportMotion.value = preset.easing;
    }
    void patchDirector((dir) => { dir.pacing.preset = id; });
    updateTransport();
  });
  bindContinuous(el.dirSpeed, (dir) => {
    dir.pacing.speed = Number(el.dirSpeed.value);
    updateTransport();
  });

  // Callout & caption
  el.dirCalloutStyle?.addEventListener('change', () => {
    void patchDirector((dir) => { dir.callout.style = el.dirCalloutStyle.value || 'floating'; });
  });
  el.dirCalloutPlacement?.addEventListener('change', () => {
    void patchDirector((dir) => { dir.callout.placement = el.dirCalloutPlacement.value || 'auto'; });
  });
  el.dirCalloutTheme?.addEventListener('change', () => {
    void patchDirector((dir) => { dir.callout.theme = el.dirCalloutTheme.value || 'dark-glass'; });
  });
  el.dirCapPos?.addEventListener('change', () => {
    void patchDirector((dir) => { dir.caption.position = el.dirCapPos.value; });
  });
  el.dirCapX?.addEventListener('change', () => {
    void patchDirector((dir) => { dir.caption.customX = Number(el.dirCapX.value); });
  });
  el.dirCapY?.addEventListener('change', () => {
    void patchDirector((dir) => { dir.caption.customY = Number(el.dirCapY.value); });
  });
  bindContinuous(el.dirCapFs, (dir) => { dir.caption.fontSize = Number(el.dirCapFs.value); });
  el.dirCapFw?.addEventListener('change', () => {
    void patchDirector((dir) => { dir.caption.fontWeight = Number(el.dirCapFw.value); });
  });
  bindContinuous(el.dirCapFg, (dir) => { dir.caption.textColor = el.dirCapFg.value; });
  bindContinuous(el.dirCapBg, (dir) => { dir.caption.bgColor = el.dirCapBg.value; });
  bindContinuous(el.dirCapOpacity, (dir) => { dir.caption.bgOpacity = Number(el.dirCapOpacity.value); });

  // AI & MCP
  el.mcpCopyBtn?.addEventListener('click', async () => {
    const text = el.mcpSnippet?.textContent || '';
    try {
      await navigator.clipboard.writeText(text);
      toast(tr('toastMcpCopied'));
    } catch {
      toast(tr('toastMcpCopied'));
    }
  });

  el.aiCopyBtn?.addEventListener('click', async () => {
    const session = getSession();
    if (!session) return;
    const prompt = buildAiDirectorPrompt(session, {
      lang: getLang(),
      goal: el.aiGoal?.value || '',
    });
    try {
      await navigator.clipboard.writeText(prompt);
      toast(tr('toastAiCopied'));
    } catch {
      if (el.aiJsonInput) el.aiJsonInput.value = prompt;
      toast(tr('toastAiCopied'));
    }
  });

  el.aiApplyBtn?.addEventListener('click', async () => {
    const session = getSession();
    if (!session) return;
    const raw = el.aiJsonInput?.value || '';
    const result = applyDirectorPatch(session, raw);
    if (!result.ok) {
      toast(tr('toastAiInvalid', { err: result.error || 'invalid_json' }), 'error', 5000);
      return;
    }
    pushUndo();
    setSession(result.session);
    if (el.exportMotion) el.exportMotion.value = result.session.motion || 'smooth';
    if (el.exportStageStyle) el.exportStageStyle.value = result.session.stageStyle || 'framed';
    await persistSession();
    sync();
    syncStageShell();
    renderEditor();
    renderTimeline();
    renderInspector();
    await renderStage();
    if (el.aiJsonInput) el.aiJsonInput.value = '';
    close();
    toast(tr('toastAiApplied', { steps: result.summary.stepsUpdated, backdrop: result.summary.backdrop }), 'ok', 4800);
  });

  function updateAspect(ratio) {
    if (!ASPECT_RATIOS.includes(ratio)) return Promise.resolve();
    return patchDirector((dir) => { dir.aspectRatio = ratio; });
  }

  return { open, close, sync, updateAspect };
}
