/** Center a source viewport inside a playback viewport without changing its aspect ratio. */
export function containFrame(source, viewport) {
  const targetAspect = viewport.width / viewport.height;
  const sourceAspect = source?.width > 0 && source?.height > 0 ? source.width / source.height : targetAspect;
  const w = Math.min(1, sourceAspect / targetAspect);
  const h = Math.min(1, targetAspect / sourceAspect);
  return { x: (1 - w) / 2, y: (1 - h) / 2, w, h };
}

export function fitStepToFrame(step, frame) {
  const x = (value) => frame.x + value * frame.w;
  const y = (value) => frame.y + value * frame.h;
  const area = (rect) => ({ ...rect, x: x(rect.x), y: y(rect.y), w: rect.w * frame.w, h: rect.h * frame.h });

  return {
    ...step,
    nx: x(Number.isFinite(step.nx) ? step.nx : 0.5),
    ny: y(Number.isFinite(step.ny) ? step.ny : 0.5),
    nRect: step.nRect ? area(step.nRect) : null,
    input: step.input ? { ...step.input, microRect: step.input.microRect ? area(step.input.microRect) : null } : null,
    annotations: (step.annotations || []).map((annotation) => {
      if (annotation.type === 'arrow') {
        return { ...annotation, x1: x(annotation.x1), y1: y(annotation.y1), x2: x(annotation.x2), y2: y(annotation.y2) };
      }
      if (annotation.type === 'rect' || annotation.type === 'highlight') return area(annotation);
      return { ...annotation, x: x(annotation.x), y: y(annotation.y) };
    }),
  };
}
