/* Warm Studio — Soft terracotta & cream studio bloom with calm organic drift */
export function drawBackdrop(canvas, timeMs = 0, ctx = {}) {
  const g = canvas.getContext('2d');
  const W = canvas.width;
  const H = canvas.height;
  const ground = ctx?.style?.activeGround || { bg: '#FAF5EE', accent: '#C95D3A' };
  const t = (Number(timeMs) || 0) / 1000;
  const dark = ctx?.groundVariant === 'contrast';

  g.fillStyle = ground.bg;
  g.fillRect(0, 0, W, H);

  const g1 = g.createRadialGradient(
    W * (0.22 + Math.sin(t * 0.25) * 0.05),
    H * (0.2 + Math.cos(t * 0.2) * 0.04),
    10,
    W * 0.22,
    H * 0.2,
    Math.max(W, H) * 0.65,
  );
  g1.addColorStop(0, dark ? 'rgba(243, 163, 107, 0.16)' : 'rgba(201, 93, 58, 0.11)');
  g1.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = g1;
  g.fillRect(0, 0, W, H);

  const g2 = g.createRadialGradient(
    W * (0.82 - Math.cos(t * 0.22) * 0.04),
    H * 0.82,
    10,
    W * 0.82,
    H * 0.82,
    Math.max(W, H) * 0.58,
  );
  g2.addColorStop(0, dark ? 'rgba(253, 230, 138, 0.09)' : 'rgba(245, 194, 128, 0.16)');
  g2.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = g2;
  g.fillRect(0, 0, W, H);
}
