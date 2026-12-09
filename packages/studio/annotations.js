/**
 * Non-destructive vector annotation controller for ClickVideo Studio.
 *
 * Supports five annotation primitives stored in normalized 0..1 image coordinates
 * (`rect`, `arrow`, `badge`, `highlight`, `text`), color swatch selection,
 * interactive drag-to-move editing in Select mode, inline text editing,
 * live SVG drag preview, and full undo integration.
 */

import { addAnnotation, clamp, removeAnnotation, updateAnnotation } from '../core/model.js';

export const ANNOTATION_TOOLS = new Set(['ann-rect', 'ann-arrow', 'ann-badge', 'ann-highlight', 'ann-text']);

export const ANNOTATION_COLORS = [
  { id: 'red', hex: '#ef4444' },
  { id: 'amber', hex: '#f59e0b' },
  { id: 'green', hex: '#22c55e' },
  { id: 'sky', hex: '#38bdf8' },
  { id: 'violet', hex: '#a855f7' },
];

export function isAnnotationTool(tool) {
  return ANNOTATION_TOOLS.has(tool);
}

function pointToSegmentDist(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-8) return Math.hypot(px - x1, py - y1);
  const t = clamp(((px - x1) * dx + (py - y1) * dy) / lenSq, 0, 1);
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function hitTestAnnotations(annotations, imgPt) {
  if (!Array.isArray(annotations) || !annotations.length) return null;
  for (let i = annotations.length - 1; i >= 0; i -= 1) {
    const ann = annotations[i];
    if (!ann) continue;
    if (ann.type === 'badge') {
      if (Math.hypot(imgPt.x - (ann.x || 0), imgPt.y - (ann.y || 0)) <= 0.032) return ann;
    } else if (ann.type === 'text') {
      if (Math.abs(imgPt.x - (ann.x || 0)) <= 0.12 && Math.abs(imgPt.y - (ann.y || 0)) <= 0.035) return ann;
    } else if (ann.type === 'arrow') {
      const dist = pointToSegmentDist(imgPt.x, imgPt.y, ann.x1 ?? ann.x ?? 0, ann.y1 ?? ann.y ?? 0, ann.x2 ?? 0, ann.y2 ?? 0);
      if (dist <= 0.025) return ann;
    } else {
      const pad = 0.012;
      if (
        imgPt.x >= (ann.x || 0) - pad &&
        imgPt.x <= (ann.x || 0) + (ann.w || 0) + pad &&
        imgPt.y >= (ann.y || 0) - pad &&
        imgPt.y <= (ann.y || 0) + (ann.h || 0) + pad
      ) {
        return ann;
      }
    }
  }
  return null;
}

export function createAnnotationController({
  stage,
  previewSvg,
  colorBar,
  listEl,
  countEl,
  clearBtn,
  getSession,
  setSession,
  getCurrentStep,
  getTool,
  getActiveCamera,
  stagePointFromEvent,
  stageToImage,
  pushUndo,
  persistSession,
  renderStage,
  renderTimeline,
  tr,
  toast,
}) {
  let color = '#ef4444';
  let draft = null;
  let selectedId = null;
  let moveDrag = null;

  function syncColorSwatches() {
    colorBar?.querySelectorAll('[data-ann-color]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.annColor === color);
    });
  }

  colorBar?.addEventListener('click', async (event) => {
    const btn = event.target.closest('[data-ann-color]');
    if (!btn) return;
    color = btn.dataset.annColor || '#ef4444';
    syncColorSwatches();
    // If an existing annotation is selected, recolor it live!
    const session = getSession();
    const step = getCurrentStep();
    if (selectedId && session && step?.annotations?.some((a) => a.id === selectedId)) {
      pushUndo();
      const next = updateAnnotation(session, step.id, selectedId, { color });
      setSession(next.session);
      await persistSession();
      await renderStage();
      renderInspectorList();
    }
  });
  syncColorSwatches();

  function clearDraftPreview() {
    if (!previewSvg) return;
    previewSvg.innerHTML = '';
    previewSvg.hidden = true;
  }

  function renderDraftPreview() {
    if (!previewSvg || !draft) return;
    previewSvg.hidden = false;
    const NS = 'http://www.w3.org/2000/svg';
    previewSvg.innerHTML = '';

    const x1 = draft.startX * 1000;
    const y1 = draft.startY * 1000;
    const x2 = draft.x * 1000;
    const y2 = draft.y * 1000;

    if (draft.kind === 'arrow') {
      const ang = Math.atan2(y2 - y1, x2 - x1);
      const len = Math.hypot(x2 - x1, y2 - y1);
      const headLen = Math.min(24, Math.max(10, len * 0.35));
      const spread = Math.PI / 6.5;
      const line = document.createElementNS(NS, 'line');
      line.setAttribute('x1', String(x1));
      line.setAttribute('y1', String(y1));
      line.setAttribute('x2', String(x2 - Math.cos(ang) * headLen * 0.65));
      line.setAttribute('y2', String(y2 - Math.sin(ang) * headLen * 0.65));
      line.setAttribute('stroke', color);
      line.setAttribute('stroke-width', '4');
      line.setAttribute('stroke-linecap', 'round');
      previewSvg.appendChild(line);

      if (len > 8) {
        const tri = document.createElementNS(NS, 'polygon');
        const p2x = x2 - headLen * Math.cos(ang - spread);
        const p2y = y2 - headLen * Math.sin(ang - spread);
        const p3x = x2 - headLen * Math.cos(ang + spread);
        const p3y = y2 - headLen * Math.sin(ang + spread);
        tri.setAttribute('points', `${x2},${y2} ${p2x},${p2y} ${p3x},${p3y}`);
        tri.setAttribute('fill', color);
        previewSvg.appendChild(tri);
      }
    } else {
      const rx = Math.min(x1, x2);
      const ry = Math.min(y1, y2);
      const rw = Math.max(2, Math.abs(x2 - x1));
      const rh = Math.max(2, Math.abs(y2 - y1));
      const rect = document.createElementNS(NS, 'rect');
      rect.setAttribute('x', String(rx));
      rect.setAttribute('y', String(ry));
      rect.setAttribute('width', String(rw));
      rect.setAttribute('height', String(rh));
      rect.setAttribute('rx', '6');
      if (draft.kind === 'highlight') {
        rect.setAttribute('fill', color);
        rect.setAttribute('fill-opacity', '0.35');
      } else {
        rect.setAttribute('fill', color);
        rect.setAttribute('fill-opacity', '0.12');
        rect.setAttribute('stroke', color);
        rect.setAttribute('stroke-width', '3.5');
        rect.setAttribute('stroke-dasharray', '7 4');
      }
      previewSvg.appendChild(rect);
    }
  }

  async function commitAnnotation(annotation) {
    const session = getSession();
    const step = getCurrentStep();
    if (!session || !step) return;
    pushUndo();
    const next = addAnnotation(session, step.id, annotation);
    selectedId = next.annotation?.id || null;
    setSession(next.session);
    await persistSession();
    await renderStage();
    renderInspectorList();
    renderTimeline();
  }

  async function deleteAnnotationAt(annId) {
    const session = getSession();
    const step = getCurrentStep();
    if (!session || !step) return;
    pushUndo();
    const next = removeAnnotation(session, step.id, annId);
    if (selectedId === annId) selectedId = null;
    setSession(next.session);
    await persistSession();
    await renderStage();
    renderInspectorList();
    renderTimeline();
    toast(tr('toastAnnotationRemoved'));
  }

  function renderInspectorList() {
    if (!listEl) return;
    const step = getCurrentStep();
    const items = Array.isArray(step?.annotations) ? step.annotations : [];
    if (selectedId && !items.some((a) => a.id === selectedId)) {
      selectedId = null;
    }
    if (countEl) countEl.textContent = items.length ? `(${items.length})` : '';
    if (clearBtn) clearBtn.disabled = items.length === 0;
    listEl.innerHTML = '';

    const typeLabels = {
      rect: tr('annTypeRect'),
      arrow: tr('annTypeArrow'),
      badge: tr('annTypeBadge'),
      highlight: tr('annTypeHighlight'),
      text: tr('annTypeText'),
    };

    items.forEach((ann) => {
      const li = document.createElement('li');
      li.className = 'region-row';
      if (ann.id === selectedId) li.classList.add('is-selected');
      li.addEventListener('click', () => {
        selectedId = ann.id;
        if (ann.color) {
          color = ann.color;
          syncColorSwatches();
        }
        renderInspectorList();
      });

      const swatch = document.createElement('span');
      swatch.className = 'ann-dot';
      swatch.style.background = ann.color || '#ef4444';

      if (ann.type === 'text') {
        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'ann-inline-input';
        input.maxLength = 80;
        input.value = ann.label || '';
        input.placeholder = tr('annTextPlaceholder');
        input.addEventListener('click', (e) => e.stopPropagation());
        input.addEventListener('focus', () => pushUndo());
        input.addEventListener('input', () => {
          const s = getSession();
          const st = getCurrentStep();
          if (!s || !st) return;
          const next = updateAnnotation(s, st.id, ann.id, { label: input.value });
          setSession(next.session);
          renderStage().catch(() => {});
        });
        input.addEventListener('blur', () => persistSession());
        li.append(swatch, input);
      } else {
        const name = document.createElement('span');
        name.className = 'ann-name';
        name.textContent =
          ann.type === 'badge'
            ? `${typeLabels.badge} #${ann.number ?? ann.text ?? '1'}`
            : (typeLabels[ann.type] || ann.type);

        const coords = document.createElement('span');
        coords.className = 'coords';
        const cx = ann.type === 'arrow' ? (ann.x1 ?? ann.x ?? 0) : (ann.x ?? 0);
        const cy = ann.type === 'arrow' ? (ann.y1 ?? ann.y ?? 0) : (ann.y ?? 0);
        coords.textContent = `${Math.round(cx * 100)},${Math.round(cy * 100)}`;
        li.append(swatch, name, coords);
      }

      const spacer = document.createElement('span');
      spacer.className = 'spacer';

      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'mini-btn';
      del.textContent = '✕';
      del.title = tr('btnDelete');
      del.addEventListener('click', (e) => {
        e.stopPropagation();
        deleteAnnotationAt(ann.id);
      });

      li.append(spacer, del);
      listEl.appendChild(li);
    });
  }

  clearBtn?.addEventListener('click', async () => {
    const session = getSession();
    const step = getCurrentStep();
    if (!session || !step || !step.annotations?.length) return;
    pushUndo();
    step.annotations = [];
    selectedId = null;
    await persistSession();
    await renderStage();
    renderInspectorList();
    renderTimeline();
    toast(tr('toastAnnotationsCleared'));
  });

  stage?.addEventListener('pointerdown', async (event) => {
    if (event.button !== 0) return;
    if (event.target.closest?.('.region-box')) return;
    const tool = getTool();
    const step = getCurrentStep();
    if (!step) return;

    const pt = stagePointFromEvent(event);
    const camera = getActiveCamera();

    // In Select mode, clicking an existing annotation selects & starts dragging to move it!
    if (tool === 'select') {
      const imgPt = stageToImage(pt, camera);
      const hit = hitTestAnnotations(step.annotations, imgPt);
      if (!hit) {
        if (selectedId) {
          selectedId = null;
          renderInspectorList();
        }
        return;
      }
      selectedId = hit.id;
      if (hit.color) {
        color = hit.color;
        syncColorSwatches();
      }
      renderInspectorList();
      pushUndo();
      moveDrag = {
        annId: hit.id,
        startImg: imgPt,
        orig: { ...hit },
        camera,
        moved: false,
      };
      stage.setPointerCapture(event.pointerId);
      return;
    }

    if (!isAnnotationTool(tool)) return;

    if (tool === 'ann-badge') {
      const imgPt = stageToImage(pt, camera);
      const nextNum = (step.annotations || []).filter((a) => a.type === 'badge').length + 1;
      await commitAnnotation({
        type: 'badge',
        x: imgPt.x,
        y: imgPt.y,
        color,
        number: nextNum,
      });
      toast(tr('toastAnnotationAdded'));
      return;
    }

    if (tool === 'ann-text') {
      const imgPt = stageToImage(pt, camera);
      const text = window.prompt(tr('annTextPrompt'), tr('annTextDefault'));
      if (!text || !text.trim()) return;
      await commitAnnotation({
        type: 'text',
        x: imgPt.x,
        y: imgPt.y,
        color,
        label: text.trim().slice(0, 80),
      });
      toast(tr('toastAnnotationAdded'));
      return;
    }

    const kind = tool.replace('ann-', '');
    draft = {
      kind,
      startX: pt.x,
      startY: pt.y,
      x: pt.x,
      y: pt.y,
      camera,
    };
    renderDraftPreview();
    stage.setPointerCapture(event.pointerId);
  });

  stage?.addEventListener('pointermove', (event) => {
    if (moveDrag) {
      const pt = stagePointFromEvent(event);
      const imgPt = stageToImage(pt, moveDrag.camera);
      const dx = imgPt.x - moveDrag.startImg.x;
      const dy = imgPt.y - moveDrag.startImg.y;
      if (Math.hypot(dx, dy) < 0.002 && !moveDrag.moved) return;
      moveDrag.moved = true;

      const session = getSession();
      const step = getCurrentStep();
      if (!session || !step) return;
      const o = moveDrag.orig;
      let patch;
      if (o.type === 'arrow') {
        const x1 = o.x1 ?? o.x ?? 0;
        const y1 = o.y1 ?? o.y ?? 0;
        const x2 = o.x2 ?? 0;
        const y2 = o.y2 ?? 0;
        patch = {
          x1: clamp(x1 + dx, 0, 1),
          y1: clamp(y1 + dy, 0, 1),
          x2: clamp(x2 + dx, 0, 1),
          y2: clamp(y2 + dy, 0, 1),
        };
      } else if (o.type === 'badge' || o.type === 'text') {
        patch = {
          x: clamp((o.x || 0) + dx, 0, 1),
          y: clamp((o.y || 0) + dy, 0, 1),
        };
      } else {
        const w = o.w || 0.1;
        const h = o.h || 0.1;
        patch = {
          x: clamp((o.x || 0) + dx, 0, Math.max(0, 1 - w)),
          y: clamp((o.y || 0) + dy, 0, Math.max(0, 1 - h)),
        };
      }
      const next = updateAnnotation(session, step.id, moveDrag.annId, patch);
      setSession(next.session);
      renderStage().catch(() => {});
      return;
    }

    if (!draft) return;
    const pt = stagePointFromEvent(event);
    draft.x = pt.x;
    draft.y = pt.y;
    renderDraftPreview();
  });

  stage?.addEventListener('pointerup', async (event) => {
    if (moveDrag) {
      const finished = moveDrag;
      moveDrag = null;
      try {
        stage.releasePointerCapture(event.pointerId);
      } catch {
        /* ignore */
      }
      if (finished.moved) {
        await persistSession();
        renderInspectorList();
        toast(tr('toastAnnotationMoved'));
      }
      return;
    }

    if (!draft) return;
    const current = draft;
    draft = null;
    clearDraftPreview();
    try {
      stage.releasePointerCapture(event.pointerId);
    } catch {
      /* ignore */
    }

    const a = stageToImage({ x: current.startX, y: current.startY }, current.camera);
    const b = stageToImage({ x: current.x, y: current.y }, current.camera);

    if (current.kind === 'arrow') {
      if (Math.hypot(b.x - a.x, b.y - a.y) < 0.012) return;
      await commitAnnotation({
        type: 'arrow',
        x1: a.x,
        y1: a.y,
        x2: b.x,
        y2: b.y,
        color,
        strokeWidth: 3.5,
      });
      toast(tr('toastAnnotationAdded'));
      return;
    }

    const x = Math.min(a.x, b.x);
    const y = Math.min(a.y, b.y);
    const w = Math.abs(b.x - a.x);
    const h = Math.abs(b.y - a.y);
    if (w < 0.006 || h < 0.006) return;

    await commitAnnotation({
      type: current.kind,
      x,
      y,
      w,
      h,
      color: current.kind === 'highlight' && color === '#ef4444' ? '#facc15' : color,
      strokeWidth: 3,
    });
    toast(tr('toastAnnotationAdded'));
  });

  return {
    getColor: () => color,
    setColor(nextColor) {
      color = nextColor || '#ef4444';
      syncColorSwatches();
    },
    cancelDraft() {
      draft = null;
      moveDrag = null;
      clearDraftPreview();
    },
    renderInspectorList,
  };
}
