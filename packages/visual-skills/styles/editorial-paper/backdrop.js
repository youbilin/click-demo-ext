/* Editorial Paper — Warm cotton paper texture, crisp magazine column rules & subtle halftone */
export function drawBackdrop(canvas, timeMs = 0, ctx = {}) {
  const g = canvas.getContext('2d');
  const W = canvas.width;
  const H = canvas.height;
  const ground = ctx?.style?.activeGround || { bg: '#F4F0E6', line: '#CFCAB8', accent: '#1E5649' };
  const dark = ctx?.groundVariant === 'contrast' || ctx?.groundVariant === 'accent';

  g.fillStyle = ground.bg;
  g.fillRect(0, 0, W, H);

  // Warm diagonal paper light wash
  const grad = g.createLinearGradient(0, 0, W, H);
  grad.addColorStop(0, dark ? 'rgba(255,255,255,0.04)' : 'rgba(255,255,255,0.45)');
  grad.addColorStop(1, dark ? 'rgba(0,0,0,0.14)' : 'rgba(180,165,130,0.12)');
  g.fillStyle = grad;
  g.fillRect(0, 0, W, H);

  // Editorial double top rule & column guide hairlines
  const pad = Math.round(W * 0.045);
  g.strokeStyle = dark ? 'rgba(244,240,230,0.16)' : 'rgba(28,33,29,0.15)';
  g.lineWidth = 2;
  g.beginPath();
  g.moveTo(pad, pad * 0.9);
  g.lineTo(W - pad, pad * 0.9);
  g.stroke();

  g.lineWidth = 1;
  g.beginPath();
  g.moveTo(pad, pad * 0.9 + 5);
  g.lineTo(W - pad, pad * 0.9 + 5);
  g.stroke();

  // Subtle vertical editorial column hairlines
  g.strokeStyle = dark ? 'rgba(244,240,230,0.06)' : 'rgba(28,33,29,0.06)';
  for (const frac of [0.333, 0.666]) {
    g.beginPath();
    g.moveTo(W * frac, pad * 1.2);
    g.lineTo(W * frac, H - pad);
    g.stroke();
  }
}
