/* Blueprint Chalk — Engineering millimeter grid, major axes & registration crosshairs */
export function drawBackdrop(canvas, timeMs = 0, ctx = {}) {
  const g = canvas.getContext('2d');
  const W = canvas.width;
  const H = canvas.height;
  const ground = ctx?.style?.activeGround || { bg: '#0B2038', line: '#22476E', accent: '#60D4FA' };
  const isLight = ctx?.groundVariant === 'contrast';

  g.fillStyle = ground.bg;
  g.fillRect(0, 0, W, H);

  // Minor & major engineering grid
  const minor = Math.max(24, Math.round(W / 48));
  const major = minor * 4;

  g.strokeStyle = isLight ? 'rgba(24, 36, 51, 0.06)' : 'rgba(96, 212, 250, 0.065)';
  g.lineWidth = 1;
  g.beginPath();
  for (let x = 0; x <= W; x += minor) { g.moveTo(x, 0); g.lineTo(x, H); }
  for (let y = 0; y <= H; y += minor) { g.moveTo(0, y); g.lineTo(W, y); }
  g.stroke();

  g.strokeStyle = isLight ? 'rgba(24, 36, 51, 0.13)' : 'rgba(96, 212, 250, 0.15)';
  g.lineWidth = 1;
  g.beginPath();
  for (let x = 0; x <= W; x += major) { g.moveTo(x, 0); g.lineTo(x, H); }
  for (let y = 0; y <= H; y += major) { g.moveTo(0, y); g.lineTo(W, y); }
  g.stroke();

  // Registration crosshairs at major intersections
  g.strokeStyle = isLight ? 'rgba(29, 78, 216, 0.25)' : 'rgba(252, 211, 77, 0.25)';
  g.lineWidth = 1.2;
  for (let x = major; x < W; x += major * 2) {
    for (let y = major; y < H; y += major * 2) {
      g.beginPath();
      g.moveTo(x - 6, y); g.lineTo(x + 6, y);
      g.moveTo(x, y - 6); g.lineTo(x, y + 6);
      g.stroke();
    }
  }
}
