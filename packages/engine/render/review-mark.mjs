// This function also runs inside the Chromium stage; keep it closure-free.
export function drawReviewMark({ label, width, height }, target) {
  if (!label) return;
  if (!target) {
    const overlay = document.createElement('canvas');
    overlay.width = width;
    overlay.height = height;
    overlay.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647';
    document.body.append(overlay);
    target = overlay.getContext('2d');
  }
  target.save();
  const size = Math.max(1, Math.min(width / 13, Math.max(11, Math.min(width, height) * 0.032)));
  const w = size * (label === 'DRAFT' ? 5 : 9);
  target.fillStyle = '#952d1f';
  target.fillRect(width - w - size / 2, size / 2, w, 1.7 * size);
  target.fillStyle = '#ffffff';
  target.font = 'bold ' + size + 'px sans-serif';
  target.textAlign = 'center';
  target.textBaseline = 'middle';
  target.fillText(label, width - (w + size) / 2, 1.35 * size, w - size);
  target.restore();
}
