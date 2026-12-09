/**
 * AI Director & Visual Stage modal controller for ClickVideo Studio.
 *
 * Coordinates backdrop swatches, cursor presets/colors/ripples, motion templates,
 * caption & callout styling, zero-API-key AI Director prompts, and MCP setup snippet.
 */

import {
  applyDirectorPatch,
  buildAiDirectorPrompt,
  CURSOR_PRESETS,
  MOTION_PRESETS,
  normalizeDirector,
  resolveCursorStyle,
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
  function sync() {
    const dir = activeDirector();
    const curStyle = resolveCursorStyle(dir);
    el.wallpaperSwatches?.querySelectorAll('[data-backdrop]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.backdrop === dir.backdrop.preset);
    });
    el.cursorPresets?.querySelectorAll('[data-cursor-preset]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.cursorPreset === dir.cursor.preset);
    });
    if (el.dirWindowChrome) el.dirWindowChrome.checked = Boolean(dir.backdrop.windowChrome);
    if (el.dirSpotlight) el.dirSpotlight.checked = Boolean(dir.spotlight.enabled);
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

  document.querySelectorAll('[data-dir-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tab = btn.dataset.dirTab;
      document.querySelectorAll('[data-dir-tab]').forEach((b) => b.classList.toggle('is-active', b.dataset.dirTab === tab));
      document.querySelectorAll('[data-dir-pane]').forEach((p) => { p.hidden = p.dataset.dirPane !== tab; });
    });
  });

  function open() {
    if (!getSession() || !el.aiModal) return;
    sync();
    el.aiModal.hidden = false;
  }

  function close() {
    if (el.aiModal) el.aiModal.hidden = true;
  }

  async function patchDirector(updater) {
    const session = getSession();
    if (!session) return;
    pushUndo();
    const nextDir = activeDirector();
    updater(nextDir);
    session.director = normalizeDirector(nextDir, { stageStyle: session.stageStyle });
    session.stageStyle = session.director.backdrop.preset === 'none' ? 'bleed' : 'framed';
    if (el.exportStageStyle) el.exportStageStyle.value = session.stageStyle;
    setSession(session);
    sync();
    syncStageShell();
    await renderStage();
    await persistSession();
  }

  el.aiDirectorBtn?.addEventListener('click', open);
  el.aiCloseX?.addEventListener('click', close);
  el.aiCloseBtn?.addEventListener('click', close);
  el.aiModal?.addEventListener('click', (event) => {
    if (event.target === el.aiModal) close();
  });

  el.wallpaperSwatches?.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-backdrop]');
    if (!btn) return;
    patchDirector((dir) => { dir.backdrop.preset = btn.dataset.backdrop || 'aurora'; });
  });

  el.dirWindowChrome?.addEventListener('change', () => {
    patchDirector((dir) => { dir.backdrop.windowChrome = Boolean(el.dirWindowChrome.checked); });
  });
  el.dirSpotlight?.addEventListener('change', () => {
    patchDirector((dir) => { dir.spotlight.enabled = Boolean(el.dirSpotlight.checked); });
  });
  el.dirCalloutStyle?.addEventListener('change', () => {
    patchDirector((dir) => { dir.callout.style = el.dirCalloutStyle.value || 'floating'; });
  });
  el.dirCalloutPlacement?.addEventListener('change', () => {
    patchDirector((dir) => { dir.callout.placement = el.dirCalloutPlacement.value || 'auto'; });
  });
  el.dirCalloutTheme?.addEventListener('change', () => {
    patchDirector((dir) => { dir.callout.theme = el.dirCalloutTheme.value || 'dark-glass'; });
  });

  el.cursorPresets?.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-cursor-preset]');
    if (!btn) return;
    const id = btn.dataset.cursorPreset;
    if (!CURSOR_PRESETS[id]) return;
    patchDirector((dir) => {
      dir.cursor.preset = id;
      dir.cursor.fillColor = '';
      dir.cursor.strokeColor = '';
      dir.cursor.clickColor = '';
    });
  });
  el.dirCurSize?.addEventListener('input', () => {
    const v = Number(el.dirCurSize.value);
    if (el.dirCurSizeVal) el.dirCurSizeVal.textContent = `${v.toFixed(2)}×`;
    patchDirector((dir) => { dir.cursor.size = v; });
  });
  el.dirCurFill?.addEventListener('input', () => patchDirector((dir) => { dir.cursor.fillColor = el.dirCurFill.value; }));
  el.dirCurStroke?.addEventListener('input', () => patchDirector((dir) => { dir.cursor.strokeColor = el.dirCurStroke.value; }));
  el.dirCurClick?.addEventListener('input', () => patchDirector((dir) => { dir.cursor.clickColor = el.dirCurClick.value; }));
  el.dirCurRipple?.addEventListener('change', () => patchDirector((dir) => { dir.cursor.ripple = el.dirCurRipple.value; }));

  el.dirMotionPreset?.addEventListener('change', () => {
    const id = el.dirMotionPreset.value;
    const preset = MOTION_PRESETS[id];
    if (!preset) return;
    patchDirector((dir) => { dir.pacing.preset = id; });
    const session = getSession();
    if (session) {
      session.motion = preset.easing;
      if (el.exportMotion) el.exportMotion.value = preset.easing;
      updateTransport();
    }
  });
  el.dirSpeed?.addEventListener('input', () => {
    const v = Number(el.dirSpeed.value);
    if (el.dirSpeedVal) el.dirSpeedVal.textContent = `${v.toFixed(1)}×`;
    patchDirector((dir) => { dir.pacing.speed = v; });
    updateTransport();
  });

  el.dirCapPos?.addEventListener('change', () => patchDirector((dir) => { dir.caption.position = el.dirCapPos.value; }));
  el.dirCapX?.addEventListener('change', () => patchDirector((dir) => { dir.caption.customX = Number(el.dirCapX.value); }));
  el.dirCapY?.addEventListener('change', () => patchDirector((dir) => { dir.caption.customY = Number(el.dirCapY.value); }));
  el.dirCapFs?.addEventListener('input', () => {
    const v = Number(el.dirCapFs.value);
    if (el.dirCapFsVal) el.dirCapFsVal.textContent = `${v}px`;
    patchDirector((dir) => { dir.caption.fontSize = v; });
  });
  el.dirCapFw?.addEventListener('change', () => patchDirector((dir) => { dir.caption.fontWeight = Number(el.dirCapFw.value); }));
  el.dirCapFg?.addEventListener('input', () => patchDirector((dir) => { dir.caption.textColor = el.dirCapFg.value; }));
  el.dirCapBg?.addEventListener('input', () => patchDirector((dir) => { dir.caption.bgColor = el.dirCapBg.value; }));
  el.dirCapOpacity?.addEventListener('input', () => patchDirector((dir) => { dir.caption.bgOpacity = Number(el.dirCapOpacity.value); }));

  el.mcpCopyBtn?.addEventListener('click', async () => {
    const text = el.mcpSnippet?.textContent || '';
    try {
      await navigator.clipboard.writeText(text);
      toast(tr('toastMcpCopied'));
    } catch {
      toast(tr('toastMcpCopied'));
    }
  });

  el.dirIntroTitle?.addEventListener('change', () => {
    const title = el.dirIntroTitle.value.trim();
    patchDirector((dir) => {
      dir.intro.title = title;
      dir.intro.enabled = Boolean(title);
    });
  });

  el.dirOutroTitle?.addEventListener('change', () => {
    const title = el.dirOutroTitle.value.trim();
    patchDirector((dir) => {
      dir.outro.title = title;
      dir.outro.enabled = Boolean(title);
    });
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

  return { open, close, sync };
}
