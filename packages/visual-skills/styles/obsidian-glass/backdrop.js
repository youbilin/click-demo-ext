/* Obsidian Glass — Precision top spotlight, micro-coordinate grid, subtle floating beam */
export function drawBackdrop(canvas, timeMs = 0, ctx = {}, state = {}) {
  const g = canvas.getContext('2d');
  const W = canvas.width;
  const H = canvas.height;
  const ground = ctx?.style?.activeGround || { bg: '#090D16', accent: '#69D8EF', line: '#243248' };
  const t = (Number(timeMs) || 0) / 1000;
  const isLight = ctx?.groundVariant === 'contrast';

  g.fillStyle = ground.bg;
  g.fillRect(0, 0, W, H);

  // Overhead precision architectural spotlight
  const spotX = W * (0.5 + Math.sin(t * 0.35) * 0.08);
  const grad = g.createRadialGradient(spotX, -H * 0.1, H * 0.05, spotX, H * 0.28, Math.max(W, H) * 0.78);
  grad.addColorStop(0, isLight ? 'rgba(2, 132, 199, 0.14)' : 'rgba(105, 216, 239, 0.18)');
  grad.addColorStop(0.45, isLight ? 'rgba(129, 140, 248, 0.05)' : 'rgba(99, 102, 241, 0.07)');
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, W, H);

  // Subtle coordinate dot matrix with slow breathing parallax
  const step = Math.max(36, Math.round(W / 36));
  const driftY = (t * 8) % step;
  g.fillStyle = isLight ? 'rgba(15, 23, 42, 0.08)' : 'rgba(148, 163, 184, 0.14)';
  for (let x = step / 2; x < W; x += step) {
    for (let y = (step / 2) + driftY - step; y < H; y += step) {
      g.fillRect(x, y, 1.5, 1.5);
    }
  }

  // Horizon hairline
  g.strokeStyle = isLight ? 'rgba(15, 23, 42, 0.06)' : 'rgba(105, 216, 239, 0.10)';
  g.lineWidth = 1;
  g.beginPath();
  g.moveTo(W * 0.06, H * 0.14);
  g.lineTo(W * 0.94, H * 0.14);
  g.stroke();
}
