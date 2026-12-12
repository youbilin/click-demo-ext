/* Cyber Terminal — Subtle CRT scanlines, phosphor edge glow & scrolling scan beam */
export function drawBackdrop(canvas, timeMs = 0, ctx = {}) {
  const g = canvas.getContext('2d');
  const W = canvas.width;
  const H = canvas.height;
  const ground = ctx?.style?.activeGround || { bg: '#030906', accent: '#4ADE80', line: '#1D442F' };
  const t = (Number(timeMs) || 0) / 1000;

  g.fillStyle = ground.bg;
  g.fillRect(0, 0, W, H);

  // Phosphor radial vignette
  const grad = g.createRadialGradient(W * 0.5, H * 0.45, H * 0.08, W * 0.5, H * 0.5, Math.max(W, H) * 0.72);
  grad.addColorStop(0, ctx?.groundVariant === 'contrast' ? 'rgba(245, 158, 11, 0.12)' : 'rgba(74, 222, 128, 0.11)');
  grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, W, H);

  // Micro dot matrix
  const step = Math.max(28, Math.round(W / 44));
  g.fillStyle = 'rgba(74, 222, 128, 0.08)';
  for (let x = step / 2; x < W; x += step) {
    for (let y = step / 2; y < H; y += step) {
      g.fillRect(x, y, 1.2, 1.2);
    }
  }

  // CRT fine scanlines
  g.fillStyle = 'rgba(0, 0, 0, 0.22)';
  for (let y = 0; y < H; y += 4) g.fillRect(0, y, W, 1);

  // Slow vertical radar sweep line
  const scanY = ((t * 95) % (H + 140)) - 70;
  const sweep = g.createLinearGradient(0, scanY - 50, 0, scanY + 12);
  sweep.addColorStop(0, 'rgba(74, 222, 128, 0)');
  sweep.addColorStop(0.85, 'rgba(74, 222, 128, 0.08)');
  sweep.addColorStop(1, 'rgba(74, 222, 128, 0)');
  g.fillStyle = sweep;
  g.fillRect(0, scanY - 50, W, 62);
}
