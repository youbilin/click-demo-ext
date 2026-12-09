/**
 * Direct-manipulation controller for the stage click target pin & highlight box (`nRect`).
 *
 * Allows authors to drag the highlight box to reposition it + the click target,
 * resize the highlight box from 8 handles, drag the center click pin independently,
 * or click/drag in Target tool mode (`hotspot`) to relocate or draw a new target box.
 */

import { clamp, round, updateStep } from '../core/model.js';

export function createTargetEditorController({
  stage,
  editorEl,
  pinEl,
  drawPreviewEl,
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
  tr,
  toast,
}) {
  let drag = null;

  function syncOverlay(step, camera, visible = true) {
    if (!editorEl || !pinEl) return;
    const isResult = !step || step.kind === 'result';
    if (!visible || isResult) {
      editorEl.hidden = true;
      pinEl.hidden = true;
      return;
    }

    const pt = {
      x: camera.tx + camera.scale * (step.nx ?? 0.5),
      y: camera.ty + camera.scale * (step.ny ?? 0.5),
    };
    pinEl.hidden = false;
    pinEl.style.left = `${(pt.x * 100).toFixed(3)}%`;
    pinEl.style.top = `${(pt.y * 100).toFixed(3)}%`;

    if (step.nRect && step.nRect.w > 0.002 && step.nRect.h > 0.002) {
      const r = step.nRect;
      editorEl.hidden = false;
      editorEl.style.left = `${((camera.tx + camera.scale * r.x) * 100).toFixed(3)}%`;
      editorEl.style.top = `${((camera.ty + camera.scale * r.y) * 100).toFixed(3)}%`;
      editorEl.style.width = `${(r.w * camera.scale * 100).toFixed(3)}%`;
      editorEl.style.height = `${(r.h * camera.scale * 100).toFixed(3)}%`;
    } else {
      editorEl.hidden = true;
    }
  }

  function applyStepPatch(patch) {
    const session = getSession();
    const step = getCurrentStep();
    if (!session || !step) return;
    const next = updateStep(session, step.id, patch);
    setSession(next.session);
    void renderStage();
  }

  editorEl?.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    const step = getCurrentStep();
    if (!step || !step.nRect || step.kind === 'result') return;
    const handle = event.target.closest('[data-resize]')?.dataset.resize || null;
    const moveBox = Boolean(event.target.closest('[data-drag="box"]'));
    if (!handle && !moveBox) return;

    event.stopPropagation();
    event.preventDefault();
    const camera = getActiveCamera();
    const imgPt = stageToImage(stagePointFromEvent(event), camera);
    pushUndo();
    drag = {
      kind: handle ? 'resize' : 'move-box',
      handle,
      startImg: imgPt,
      origRect: { ...step.nRect },
      origNx: step.nx ?? 0.5,
      origNy: step.ny ?? 0.5,
      camera,
      moved: false,
      captureEl: editorEl,
    };
    editorEl.setPointerCapture(event.pointerId);
  });

  pinEl?.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    const step = getCurrentStep();
    if (!step || step.kind === 'result') return;
    event.stopPropagation();
    event.preventDefault();
    const camera = getActiveCamera();
    const imgPt = stageToImage(stagePointFromEvent(event), camera);
    pushUndo();
    drag = {
      kind: 'move-pin',
      startImg: imgPt,
      origNx: step.nx ?? 0.5,
      origNy: step.ny ?? 0.5,
      camera,
      moved: false,
      captureEl: pinEl,
    };
    pinEl.setPointerCapture(event.pointerId);
  });

  stage?.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    if (getTool() !== 'hotspot') return;
    if (event.target.closest?.('.region-box, #target-editor, #target-pin, #ann-inline-editor')) return;
    const step = getCurrentStep();
    if (!step) return;

    const pt = stagePointFromEvent(event);
    const camera = getActiveCamera();
    drag = {
      kind: 'draw-target',
      startStage: pt,
      currStage: pt,
      startClientX: event.clientX,
      startClientY: event.clientY,
      moved: false,
      camera,
      captureEl: stage,
    };
    stage.setPointerCapture(event.pointerId);
  });

  window.addEventListener('pointermove', (event) => {
    if (!drag) return;
    const step = getCurrentStep();
    if (!step) return;

    if (drag.kind === 'draw-target') {
      const pt = stagePointFromEvent(event);
      drag.currStage = pt;
      const distPx = Math.hypot(event.clientX - drag.startClientX, event.clientY - drag.startClientY);
      if (distPx >= 6) drag.moved = true;
      if (drag.moved && drawPreviewEl) {
        drawPreviewEl.hidden = false;
        const left = Math.min(drag.startStage.x, pt.x);
        const top = Math.min(drag.startStage.y, pt.y);
        drawPreviewEl.style.left = `${left * 100}%`;
        drawPreviewEl.style.top = `${top * 100}%`;
        drawPreviewEl.style.width = `${Math.abs(pt.x - drag.startStage.x) * 100}%`;
        drawPreviewEl.style.height = `${Math.abs(pt.y - drag.startStage.y) * 100}%`;
      }
      return;
    }

    const pt = stagePointFromEvent(event);
    const imgPt = stageToImage(pt, drag.camera);
    const dx = imgPt.x - drag.startImg.x;
    const dy = imgPt.y - drag.startImg.y;
    if (Math.hypot(dx, dy) > 0.001) drag.moved = true;
    const vp = step.viewport || getSession()?.viewport || { width: 1280, height: 800 };

    if (drag.kind === 'move-pin') {
      const nx = round(clamp(drag.origNx + dx, 0, 1));
      const ny = round(clamp(drag.origNy + dy, 0, 1));
      applyStepPatch({ nx, ny, x: round(nx * vp.width, 2), y: round(ny * vp.height, 2) });
      return;
    }

    const o = drag.origRect;
    if (drag.kind === 'move-box') {
      const nxBox = round(clamp(o.x + dx, 0, Math.max(0, 1 - o.w)));
      const nyBox = round(clamp(o.y + dy, 0, Math.max(0, 1 - o.h)));
      const actualDx = nxBox - o.x;
      const actualDy = nyBox - o.y;
      const nx = round(clamp(drag.origNx + actualDx, 0, 1));
      const ny = round(clamp(drag.origNy + actualDy, 0, 1));
      applyStepPatch({
        nx,
        ny,
        x: round(nx * vp.width, 2),
        y: round(ny * vp.height, 2),
        nRect: { x: nxBox, y: nyBox, w: o.w, h: o.h },
      });
      return;
    }

    if (drag.kind === 'resize') {
      const minW = 0.015;
      const minH = 0.015;
      let left = o.x;
      let top = o.y;
      let right = o.x + o.w;
      let bottom = o.y + o.h;
      const h = drag.handle || '';
      if (h.includes('w')) left = clamp(o.x + dx, 0, right - minW);
      if (h.includes('e')) right = clamp(o.x + o.w + dx, left + minW, 1);
      if (h.includes('n')) top = clamp(o.y + dy, 0, bottom - minH);
      if (h.includes('s')) bottom = clamp(o.y + o.h + dy, top + minH, 1);

      const nRect = {
        x: round(left),
        y: round(top),
        w: round(right - left),
        h: round(bottom - top),
      };
      const nx = round(clamp(drag.origNx, left, right));
      const ny = round(clamp(drag.origNy, top, bottom));
      applyStepPatch({
        nx,
        ny,
        x: round(nx * vp.width, 2),
        y: round(ny * vp.height, 2),
        nRect,
      });
    }
  });

  window.addEventListener('pointerup', async (event) => {
    if (!drag) return;
    const finished = drag;
    drag = null;
    try {
      finished.captureEl?.releasePointerCapture?.(event.pointerId);
    } catch {
      /* ignore */
    }

    if (finished.kind === 'draw-target') {
      if (drawPreviewEl) drawPreviewEl.hidden = true;
      const step = getCurrentStep();
      const session = getSession();
      if (!step || !session) return;
      const vp = step.viewport || session.viewport || { width: 1280, height: 800 };

      if (finished.moved) {
        const a = stageToImage(finished.startStage, finished.camera);
        const b = stageToImage(finished.currStage, finished.camera);
        const x = round(Math.min(a.x, b.x));
        const y = round(Math.min(a.y, b.y));
        const w = round(Math.max(0.015, Math.abs(b.x - a.x)));
        const h = round(Math.max(0.015, Math.abs(b.y - a.y)));
        const nx = round(clamp(x + w / 2, 0, 1));
        const ny = round(clamp(y + h / 2, 0, 1));
        pushUndo();
        const next = updateStep(session, step.id, {
          nx,
          ny,
          x: round(nx * vp.width, 2),
          y: round(ny * vp.height, 2),
          nRect: { x, y, w: round(Math.min(w, 1 - x)), h: round(Math.min(h, 1 - y)) },
          highlightEnabled: true,
        });
        setSession(next.session);
        await persistSession();
        await renderStage();
        toast(tr('toastTargetMoved'));
      } else {
        const imgPt = stageToImage(stagePointFromEvent(event), finished.camera);
        const patch = {
          nx: round(imgPt.x),
          ny: round(imgPt.y),
          x: round(imgPt.x * vp.width, 2),
          y: round(imgPt.y * vp.height, 2),
        };
        // Keep the highlight box aligned with the new click location if the click moved outside it.
        if (step.nRect) {
          const r = step.nRect;
          const inside = imgPt.x >= r.x && imgPt.x <= r.x + r.w && imgPt.y >= r.y && imgPt.y <= r.y + r.h;
          if (!inside) {
            patch.nRect = {
              x: round(clamp(imgPt.x - r.w / 2, 0, Math.max(0, 1 - r.w))),
              y: round(clamp(imgPt.y - r.h / 2, 0, Math.max(0, 1 - r.h))),
              w: r.w,
              h: r.h,
            };
          }
        }
        pushUndo();
        const next = updateStep(session, step.id, patch);
        setSession(next.session);
        await persistSession();
        await renderStage();
        toast(tr('toastTargetMoved'));
      }
      return;
    }

    if (finished.moved) {
      await persistSession();
      toast(tr('toastTargetMoved'));
    }
  });

  return {
    syncOverlay,
    cancel() {
      drag = null;
      if (drawPreviewEl) drawPreviewEl.hidden = true;
    },
  };
}
