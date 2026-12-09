/**
 * Blog Article View for ClickVideo Studio.
 *
 * Lets authors review and polish a captured desktop/web tutorial as a clean,
 * vertical long-form article:
 *  - Inline-editable title, intro description, per-step headings & Markdown notes
 *  - Smart crop / click loupe selector (`full` | `focus` | `loupe`)
 *  - Single-step one-click Copy Image to clipboard
 *  - Drag-and-drop step card reordering + Markdown Source Preview mode
 *  - Blog Trio exports (Markdown + assets folder, Rich HTML clipboard, Long PNG)
 */

import { addStep, moveStep, moveStepTo, removeStep, updateStep } from '../core/model.js';
import { buildMarkdownBlogPackage, renderAnnotatedFrameCanvas } from '../core/blog-exporter.js';
import { redactText } from '../core/pii-redactor.js';
import { iconSvg } from './icons.js';

export function createBlogViewController({
  container,
  getSession,
  setSession,
  getLang,
  getDirector,
  getCropMode,
  setCropMode,
  getRedactedCanvasFor,
  checkStepExport,
  pushUndo,
  persistSession,
  scheduleAutosave,
  renderEditor,
  renderTimeline,
  renderInspector,
  jumpToDemoStep,
  onExportMarkdownBundle,
  onCopyRichArticle,
  onExportLongGuide,
  tr,
  toast,
}) {
  let renderSeq = 0;
  let sourceMode = false;
  let dragFromIndex = -1;

  async function copyStepImage(step, index) {
    try {
      checkStepExport(step);
      const base = await getRedactedCanvasFor(step);
      if (!base) {
        toast(tr('stageEmpty'), 'error');
        return;
      }
      const annotated = renderAnnotatedFrameCanvas(base, step, {
        showHotspot: true,
        cropMode: getCropMode?.() || 'full',
        director: getDirector?.(),
        stepNumber: index + 1,
      });
      const blob = await new Promise((resolve) => annotated.toBlob(resolve, 'image/png'));
      if (!blob) throw new Error('PNG encoding failed');
      if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
        toast(tr('toastCopiedStepImage'));
      } else {
        throw new Error('Clipboard image API unavailable');
      }
    } catch (error) {
      toast(`Copy image failed: ${error?.message || error}`, 'error', 4200);
    }
  }

  async function render() {
    if (!container) return;
    const session = getSession();
    const mySeq = ++renderSeq;
    container.innerHTML = '';
    if (!session) return;

    const cropMode = getCropMode?.() || 'full';
    const shell = document.createElement('div');
    shell.className = 'blog-shell';

    // Sticky blog export & framing toolbar.
    const actionBar = document.createElement('div');
    actionBar.className = 'blog-toolbar';

    const leftControls = document.createElement('div');
    leftControls.className = 'blog-toolbar-left';

    const cropSelect = document.createElement('select');
    cropSelect.className = 'mode-select-compact';
    cropSelect.ariaLabel = 'Blog screenshot framing';
    for (const [val, key] of [
      ['full', 'blogCropFull'],
      ['focus', 'blogCropFocus'],
      ['loupe', 'blogCropLoupe'],
    ]) {
      const opt = document.createElement('option');
      opt.value = val;
      opt.textContent = tr(key);
      if (val === cropMode) opt.selected = true;
      cropSelect.appendChild(opt);
    }
    cropSelect.addEventListener('change', () => {
      setCropMode?.(cropSelect.value);
      render();
    });

    const sourceToggle = document.createElement('button');
    sourceToggle.type = 'button';
    sourceToggle.className = sourceMode ? 'btn small primary icon-label-btn' : 'btn small icon-label-btn';
    sourceToggle.innerHTML = `${iconSvg(sourceMode ? 'eye' : 'code', 14)}<span>${sourceMode ? tr('blogModeVisual') : tr('blogModeMarkdown')}</span>`;
    sourceToggle.addEventListener('click', () => {
      sourceMode = !sourceMode;
      render();
    });

    leftControls.append(cropSelect, sourceToggle);

    const btnRow = document.createElement('div');
    btnRow.className = 'blog-toolbar-actions';

    const btnMd = document.createElement('button');
    btnMd.type = 'button';
    btnMd.className = 'btn primary';
    btnMd.textContent = tr('btnExportBlogMd');
    btnMd.addEventListener('click', () => onExportMarkdownBundle());

    const btnCopy = document.createElement('button');
    btnCopy.type = 'button';
    btnCopy.className = 'btn';
    btnCopy.textContent = tr('btnCopyBlogRich');
    btnCopy.addEventListener('click', () => onCopyRichArticle());

    const btnLong = document.createElement('button');
    btnLong.type = 'button';
    btnLong.className = 'btn';
    btnLong.textContent = tr('btnExportLongGuide');
    btnLong.addEventListener('click', () => onExportLongGuide());

    btnRow.append(btnMd, btnCopy, btnLong);
    actionBar.append(leftControls, btnRow);
    shell.appendChild(actionBar);

    if (sourceMode) {
      const pkg = buildMarkdownBlogPackage(session, { lang: getLang?.() || 'en', includeMissingAssets: false });
      const srcBox = document.createElement('div');
      srcBox.className = 'blog-article';
      const srcHead = document.createElement('div');
      srcHead.className = 'blog-source-head';
      const srcTitle = document.createElement('strong');
      srcTitle.textContent = pkg.filename;
      const copyRaw = document.createElement('button');
      copyRaw.type = 'button';
      copyRaw.className = 'btn small primary';
      copyRaw.textContent = tr('blogCopyRawMd');
      copyRaw.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(pkg.markdown);
          toast(tr('toastCopiedBlogMdFallback'));
        } catch {
          toast('Clipboard unavailable.', 'error');
        }
      });
      srcHead.append(srcTitle, copyRaw);
      const pre = document.createElement('pre');
      pre.className = 'blog-markdown-preview';
      pre.textContent = pkg.markdown;
      srcBox.append(srcHead, pre);
      shell.appendChild(srcBox);
      container.appendChild(shell);
      return;
    }

    // Editorial article card.
    const article = document.createElement('article');
    article.className = 'blog-article';

    const titleInput = document.createElement('input');
    titleInput.type = 'text';
    titleInput.className = 'blog-title-input';
    titleInput.maxLength = 120;
    titleInput.value = session.title || '';
    titleInput.placeholder = tr('blogTitlePlaceholder');
    titleInput.addEventListener('focus', () => pushUndo());
    titleInput.addEventListener('input', () => {
      const s = getSession();
      if (!s) return;
      s.title = titleInput.value.slice(0, 120);
      renderEditor();
      scheduleAutosave?.();
    });
    titleInput.addEventListener('blur', () => persistSession());

    const descInput = document.createElement('textarea');
    descInput.className = 'blog-desc-input';
    descInput.rows = 2;
    descInput.maxLength = 600;
    descInput.value = session.description || '';
    descInput.placeholder = tr('blogDescPlaceholder');
    descInput.addEventListener('focus', () => pushUndo());
    descInput.addEventListener('input', () => {
      const s = getSession();
      if (!s) return;
      s.description = descInput.value.slice(0, 600);
      scheduleAutosave?.();
    });
    descInput.addEventListener('blur', () => persistSession());

    article.append(titleInput, descInput);

    const steps = session.steps || [];
    const previewJobs = [];

    steps.forEach((step, idx) => {
      const card = document.createElement('section');
      card.className = 'blog-step-card';
      card.draggable = true;
      card.dataset.index = String(idx);

      card.addEventListener('dragstart', (event) => {
        if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) {
          event.preventDefault();
          return;
        }
        dragFromIndex = idx;
        card.classList.add('is-dragging');
        if (event.dataTransfer) {
          event.dataTransfer.effectAllowed = 'move';
          event.dataTransfer.setData('text/plain', String(idx));
        }
      });
      card.addEventListener('dragover', (event) => {
        if (dragFromIndex < 0 || dragFromIndex === idx) return;
        event.preventDefault();
        card.classList.add('is-drop-target');
      });
      card.addEventListener('dragleave', () => card.classList.remove('is-drop-target'));
      card.addEventListener('drop', async (event) => {
        event.preventDefault();
        card.classList.remove('is-drop-target');
        const from = dragFromIndex;
        dragFromIndex = -1;
        if (from < 0 || from === idx) return;
        const s = getSession();
        const moving = s?.steps?.[from];
        if (!moving) return;
        pushUndo();
        setSession(moveStepTo(s, moving.id, idx));
        await persistSession();
        renderTimeline();
        renderInspector();
        render();
      });
      card.addEventListener('dragend', () => {
        dragFromIndex = -1;
        card.classList.remove('is-dragging');
        article.querySelectorAll('.is-drop-target').forEach((n) => n.classList.remove('is-drop-target'));
      });

      const head = document.createElement('div');
      head.className = 'blog-step-head';

      const num = document.createElement('span');
      num.className = 'blog-step-num';
      num.textContent = String(idx + 1);
      num.title = tr('blogDragToReorder');

      const labelInput = document.createElement('input');
      labelInput.type = 'text';
      labelInput.className = 'blog-step-heading';
      labelInput.maxLength = 240;
      labelInput.value = step.label || '';
      labelInput.placeholder = tr('blogStepTitlePlaceholder', { n: idx + 1 });
      labelInput.addEventListener('focus', () => pushUndo());
      labelInput.addEventListener('input', () => {
        const s = getSession();
        if (!s) return;
        const next = updateStep(s, step.id, { label: labelInput.value });
        setSession(next.session);
        renderTimeline();
        scheduleAutosave?.();
      });
      labelInput.addEventListener('blur', () => persistSession());

      const controls = document.createElement('div');
      controls.className = 'blog-step-controls';

      if (step.frameId) {
        const copyImgBtn = document.createElement('button');
        copyImgBtn.type = 'button';
        copyImgBtn.className = 'btn tiny icon-label-btn';
        copyImgBtn.innerHTML = `${iconSvg('copy', 12)}<span>${tr('blogCopyStepImg')}</span>`;
        copyImgBtn.addEventListener('click', () => copyStepImage(step, idx));
        controls.appendChild(copyImgBtn);
      }

      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'btn tiny icon-label-btn';
      editBtn.innerHTML = `${iconSvg('edit', 12)}<span>${tr('blogAnnotateStep')}</span>`;
      editBtn.addEventListener('click', () => jumpToDemoStep(idx));

      const upBtn = document.createElement('button');
      upBtn.type = 'button';
      upBtn.className = 'mini-btn';
      upBtn.innerHTML = iconSvg('arrowUp', 12);
      upBtn.disabled = idx === 0;
      upBtn.title = tr('btnPrev');
      upBtn.addEventListener('click', async () => {
        pushUndo();
        setSession(moveStep(getSession(), step.id, -1));
        await persistSession();
        renderTimeline();
        renderInspector();
        render();
      });

      const downBtn = document.createElement('button');
      downBtn.type = 'button';
      downBtn.className = 'mini-btn';
      downBtn.innerHTML = iconSvg('arrowDown', 12);
      downBtn.disabled = idx === steps.length - 1;
      downBtn.title = tr('btnNext');
      downBtn.addEventListener('click', async () => {
        pushUndo();
        setSession(moveStep(getSession(), step.id, 1));
        await persistSession();
        renderTimeline();
        renderInspector();
        render();
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'mini-btn';
      delBtn.innerHTML = iconSvg('close', 12);
      delBtn.title = tr('btnDelete');
      delBtn.addEventListener('click', async () => {
        pushUndo();
        setSession(removeStep(getSession(), step.id));
        await persistSession();
        renderEditor();
        renderTimeline();
        renderInspector();
        render();
        toast(tr('toastStepDeleted'));
      });

      controls.append(editBtn, upBtn, downBtn, delBtn);
      head.append(num, labelInput, controls);
      card.appendChild(head);

      // Context metadata pills (appName, keystroke, annotation/redaction counts).
      const metaBits = [];
      if (step.desktop?.appName) metaBits.push(['window', redactText(step.desktop.appName.replace(/\.exe$/i, ''))]);
      if (step.keystroke?.display) metaBits.push(['keyboard', step.keystroke.display]);
      if (step.annotations?.length) metaBits.push(['edit', String(step.annotations.length)]);
      if (step.regions?.length) metaBits.push(['shield', String(step.regions.length)]);
      if (metaBits.length) {
        const pills = document.createElement('div');
        pills.className = 'blog-step-pills';
        for (const [icon, text] of metaBits) {
          const span = document.createElement('span');
          span.className = 'blog-pill';
          span.innerHTML = iconSvg(icon, 11);
          span.append(document.createTextNode(text));
          pills.appendChild(span);
        }
        card.appendChild(pills);
      }

      // Markdown / tutorial prose note.
      const noteInput = document.createElement('textarea');
      noteInput.className = 'blog-step-note';
      noteInput.rows = 2;
      noteInput.maxLength = 1200;
      noteInput.value = step.note || '';
      noteInput.placeholder = tr('blogNotePlaceholder');
      noteInput.addEventListener('focus', () => pushUndo());
      noteInput.addEventListener('input', () => {
        const s = getSession();
        if (!s) return;
        const next = updateStep(s, step.id, { note: noteInput.value });
        setSession(next.session);
        scheduleAutosave?.();
      });
      noteInput.addEventListener('blur', () => persistSession());
      card.appendChild(noteInput);

      // Annotated screenshot preview slot.
      if (step.frameId) {
        const figure = document.createElement('div');
        figure.className = 'blog-step-figure';
        figure.title = tr('blogClickToAnnotate');
        figure.addEventListener('click', () => jumpToDemoStep(idx));
        const previewCanvas = document.createElement('canvas');
        previewCanvas.className = 'blog-step-canvas';
        figure.appendChild(previewCanvas);
        card.appendChild(figure);
        previewJobs.push({ step, index: idx, canvas: previewCanvas });
      }

      article.appendChild(card);
    });

    // Add pure text note step button at the bottom of the article.
    const addNoteBtn = document.createElement('button');
    addNoteBtn.type = 'button';
    addNoteBtn.className = 'btn blog-add-note-btn';
    addNoteBtn.textContent = tr('blogAddTextStep');
    addNoteBtn.addEventListener('click', async () => {
      const s = getSession();
      if (!s) return;
      pushUndo();
      const next = addStep(s, {
        kind: 'result',
        label: tr('blogTextStepDefaultTitle'),
        note: '',
        zoomEnabled: false,
        scale: 1,
      });
      setSession(next.session);
      await persistSession();
      renderEditor();
      renderTimeline();
      renderInspector();
      render();
    });
    article.appendChild(addNoteBtn);

    shell.appendChild(article);
    container.appendChild(shell);

    // Populate annotated frame canvases lazily so large guides open instantly.
    for (const job of previewJobs) {
      if (mySeq !== renderSeq) return;
      const base = await getRedactedCanvasFor(job.step);
      if (mySeq !== renderSeq || !base) continue;
      const targetW = Math.min(960, base.width || 1280);
      const targetH = Math.max(2, Math.round(targetW * ((base.height || 800) / Math.max(1, base.width || 1280))));
      renderAnnotatedFrameCanvas(base, job.step, {
        canvas: job.canvas,
        width: targetW,
        height: targetH,
        showHotspot: true,
        cropMode,
        director: getDirector?.(),
        stepNumber: job.index + 1,
      });
    }
  }

  return { render };
}
