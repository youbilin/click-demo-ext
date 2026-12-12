/* Kinetic Punch — High-contrast swiss/editorial graphic grid, micro-crosses & beat pulse ticks */
export function drawBackdrop(canvas, timeMs = 0, ctx = {}, state = {}) {
  const g = canvas.getContext('2d');
  const W = canvas.width;
  const H = canvas.height;
  const ground = ctx?.style?.activeGround || { bg: '#0E0F0E', accent: '#DDF53D', line: '#2B2E2A', ink: '#F1EEE6' };
  const t = (Number(timeMs) || 0) / 1000;
  const beat = Math.exp(-((state?.beatPhase ?? ((t * 2) % 1)) * 6));

  g.fillStyle = ground.bg;
  g.fillRect(0, 0, W, H);

  // Subtle Swiss graphic diagonal accent stripe
  g.save();
  g.strokeStyle = ground.line;
  g.globalAlpha = 0.45;
  g.lineWidth = 1;
  const step = Math.max(56, Math.round(W / 24));
  for (let x = step; x < W; x += step) {
    for (let y = step; y < H; y += step) {
      g.beginPath();
      g.moveTo(x - 4, y); g.lineTo(x + 4, y);
      g.moveTo(x, y - 4); g.lineTo(x, y + 4);
      g.stroke();
    }
  }
  g.restore();

  // Subtle beat-locked corner energy ticks
  g.save();
  g.fillStyle = ground.accent;
  g.globalAlpha = 0.25 + beat * 0.45;
  const barW = Math.round(W * (0.04 + beat * 0.025));
  g.fillRect(Math.round(W * 0.032), Math.round(H * 0.032), barW, 4);
  g.fillRect(W - Math.round(W * 0.032) - barW, Math.round(H * 0.032), barW, 4);
  g.restore();
}
