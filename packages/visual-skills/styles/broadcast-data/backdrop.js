/* Broadcast Data — Precision horizontal data guide lines, calibrated scale ticks & warm gold accent */
export function drawBackdrop(canvas, timeMs = 0, ctx = {}) {
  const g = canvas.getContext('2d');
  const W = canvas.width;
  const H = canvas.height;
  const ground = ctx?.style?.activeGround || { bg: '#081224', accent: '#F5B841', line: '#223659' };
  const t = (Number(timeMs) || 0) / 1000;
  const isLight = ctx?.groundVariant === 'contrast';

  g.fillStyle = ground.bg;
  g.fillRect(0, 0, W, H);

  // Horizontal telemetry chart reference rules
  g.strokeStyle = isLight ? 'rgba(10, 21, 38, 0.07)' : 'rgba(147, 167, 198, 0.10)';
  g.lineWidth = 1;
  const rows = 8;
  for (let r = 1; r < rows; r += 1) {
    const y = Math.round((H / rows) * r) + 0.5;
    g.beginPath();
    g.moveTo(W * 0.04, y);
    g.lineTo(W * 0.96, y);
    g.stroke();
  }

  // Left vertical ruler ticks
  g.fillStyle = isLight ? 'rgba(15, 76, 129, 0.22)' : 'rgba(245, 184, 65, 0.28)';
  const tickStep = Math.max(20, Math.round(H / 28));
  for (let y = tickStep; y < H - tickStep; y += tickStep) {
    const major = y % (tickStep * 4) === 0;
    g.fillRect(Math.round(W * 0.025), y, major ? 12 : 6, 1.5);
  }

  // Subtle moving broadcast signal pulse along top edge
  const px = ((t * 220) % (W + 300)) - 150;
  const pulse = g.createLinearGradient(px - 120, 0, px + 120, 0);
  pulse.addColorStop(0, 'rgba(245, 184, 65, 0)');
  pulse.addColorStop(0.5, isLight ? 'rgba(15, 76, 129, 0.35)' : 'rgba(245, 184, 65, 0.45)');
  pulse.addColorStop(1, 'rgba(245, 184, 65, 0)');
  g.fillStyle = pulse;
  g.fillRect(0, 0, W, 3);
}
