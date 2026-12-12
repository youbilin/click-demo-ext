/* Apple Ceramic — Clean softbox diffused gradient studio surface */
export function drawBackdrop(canvas, timeMs = 0, ctx = {}) {
  const g = canvas.getContext('2d');
  const W = canvas.width;
  const H = canvas.height;
  const ground = ctx?.style?.activeGround || { bg: '#F5F5F7', accent: '#0066CC' };
  const t = (Number(timeMs) || 0) / 1000;
  const dark = ctx?.groundVariant === 'contrast';

  g.fillStyle = ground.bg;
  g.fillRect(0, 0, W, H);

  // Soft studio overhead diffuser
  const cx = W * (0.5 + Math.cos(t * 0.28) * 0.06);
  const cy = H * (0.18 + Math.sin(t * 0.22) * 0.04);
  const rad = Math.max(W, H) * 0.85;
  const grad = g.createRadialGradient(cx, cy, rad * 0.04, cx, cy, rad);
  if (dark) {
    grad.addColorStop(0, 'rgba(56, 189, 248, 0.14)');
    grad.addColorStop(0.5, 'rgba(148, 163, 184, 0.04)');
    grad.addColorStop(1, 'rgba(0,0,0,0)');
  } else {
    grad.addColorStop(0, 'rgba(255, 255, 255, 0.92)');
    grad.addColorStop(0.55, 'rgba(0, 102, 204, 0.045)');
    grad.addColorStop(1, 'rgba(220, 224, 234, 0.25)');
  }
  g.fillStyle = grad;
  g.fillRect(0, 0, W, H);
}
