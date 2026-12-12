/**
 * ClickVideo v5 Multi-Plane 2.5D Parallax Cinema Stage (`cv/stage-25d`).
 *
 * Brings AI-illustrated transparent PNG sprites & wide art backdrops to life with:
 * - Continuous ultra-wide panoramic world (1920..7680px) — smooth camera panning instead of PPT cuts!
 * - 4 depth layers: Far Backdrop (0.25x parallax) -> Mid Environment (0.6x) -> Hero Sprites & Vector Paths (1.0x) -> Foreground Bokeh Depth Dust (1.45x)
 * - Sprite spline flight with velocity-aligned tilt, squash & stretch, luminous trail, and soft contact shadow.
 */

import { clamp01, lerp, seededRandom, smoothstep } from './choreo.js';

function evalSpline(points, u) {
  if (!points || !points.length) return { x: 0, y: 0, angle: 0 };
  if (points.length === 1) return { x: points[0].x, y: points[0].y, angle: 0 };
  const clamped = clamp01(u);
  const segs = points.length - 1;
  const exact = clamped * segs;
  const i = Math.min(segs - 1, Math.floor(exact));
  const f = exact - i;
  const p0 = points[Math.max(0, i - 1)];
  const p1 = points[i];
  const p2 = points[i + 1];
  const p3 = points[Math.min(segs, i + 2)];

  const catmull = (a, b, c, d, t) => 0.5 * (
    (2 * b)
    + (-a + c) * t
    + (2 * a - 5 * b + 4 * c - d) * t * t
    + (-a + 3 * b - 3 * c + d) * t * t * t
  );
  const x = catmull(p0.x, p1.x, p2.x, p3.x, f);
  const y = catmull(p0.y, p1.y, p2.y, p3.y, f);
  const f2 = Math.min(1, f + 0.01);
  const x2 = catmull(p0.x, p1.x, p2.x, p3.x, f2);
  const y2 = catmull(p0.y, p1.y, p2.y, p3.y, f2);
  return { x, y, angle: Math.atan2(y2 - y, x2 - x) };
}

function loadAssetImage(src, assetsBaseUrl) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Failed to load 2.5D stage image: ${src}`));
    if (/^(data:|blob:|https?:)/.test(src)) {
      img.src = src;
    } else if (/^(?:assets|scenes|covers|clips)\//.test(src) && assetsBaseUrl) {
      const capAssetRoot = String(assetsBaseUrl).replace(/\/asset\/.*$/, '/asset/');
      img.src = `${capAssetRoot}${src}`;
    } else {
      img.src = assetsBaseUrl ? new URL(src, assetsBaseUrl).href : src;
    }
  });
}

export function createStage25D(container, context = {}, options = {}) {
  const W = Math.max(320, Math.round(options.width || context.width || 1920));
  const H = Math.max(180, Math.round(options.height || context.height || 1080));
  const worldWidth = Math.max(W, Math.round(options.worldWidth || W * 2));
  const worldHeight = Math.max(H, Math.round(options.worldHeight || H));
  const bgColor = options.bgColor || '#F4EFE6';

  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block;';
  container.replaceChildren(canvas);
  const ctx = canvas.getContext('2d');

  const layers = new Map();
  const sprites = new Map();
  let framePaths = [];
  let framePins = [];
  let cam = { x: W / 2, y: H / 2, zoom: 1, tiltDeg: 0 };

  // Seeded foreground depth dust specks (Layer 3)
  const dust = Array.from({ length: 28 }, (_, i) => ({
    x: seededRandom(901, i * 4) * worldWidth,
    y: seededRandom(901, i * 4 + 1) * worldHeight,
    r: 2 + seededRandom(901, i * 4 + 2) * 5,
    a: 0.08 + seededRandom(901, i * 4 + 3) * 0.16,
  }));

  async function addLayer(id, { src, img = null, parallax = 0.35, opacity = 1, x = 0, y = 0, width = worldWidth, height = worldHeight } = {}) {
    const image = img || (src ? await loadAssetImage(src, context.assetsBaseUrl) : null);
    layers.set(id, { id, image, parallax, opacity, x, y, width, height });
    return layers.get(id);
  }

  async function addSprite(id, {
    src,
    img = null,
    x = W / 2,
    y = H / 2,
    width = 240,
    height = null,
    z = 0,
    parallax = 1.0,
    shadow = true,
  } = {}) {
    const image = img || (src ? await loadAssetImage(src, context.assetsBaseUrl) : null);
    const natW = image ? (image.naturalWidth || image.width || 0) : 0;
    const natH = image ? (image.naturalHeight || image.height || 0) : 0;
    const aspect = natW > 0 && natH > 0 ? natH / natW : 1;
    const h = height || Math.round(width * aspect);
    const entry = {
      id, image, x, y, width, height: h, z, parallax, shadow,
      scaleX: 1, scaleY: 1, rotationDeg: 0, opacity: 1, glowColor: '', glowRadius: 0, visible: true,
      trail: null,
    };
    sprites.set(id, entry);
    return entry;
  }

  function setCamera(next = {}) {
    cam = {
      x: Number.isFinite(next.x) ? next.x : cam.x,
      y: Number.isFinite(next.y) ? next.y : cam.y,
      zoom: Math.max(0.4, Math.min(3.0, Number(next.zoom) || 1)),
      tiltDeg: Number(next.tiltDeg) || 0,
    };
  }

  function animateSprite(id, patch = {}) {
    const sp = sprites.get(id);
    if (!sp) return;
    if (patch.x !== undefined) sp.x = patch.x;
    if (patch.y !== undefined) sp.y = patch.y;
    if (patch.scale !== undefined) { sp.scaleX = patch.scale; sp.scaleY = patch.scale; }
    if (patch.scaleX !== undefined) sp.scaleX = patch.scaleX;
    if (patch.scaleY !== undefined) sp.scaleY = patch.scaleY;
    if (patch.rotationDeg !== undefined) sp.rotationDeg = patch.rotationDeg;
    if (patch.opacity !== undefined) sp.opacity = clamp01(patch.opacity);
    if (patch.glowColor !== undefined) sp.glowColor = patch.glowColor;
    if (patch.glowRadius !== undefined) sp.glowRadius = patch.glowRadius;
    if (patch.visible !== undefined) sp.visible = Boolean(patch.visible);
  }

  function moveSpriteOnPath(id, points, u, { alignRotation = true, squashStretch = true, trailColor = '', trailWidth = 4, visible = true } = {}) {
    const sp = sprites.get(id);
    if (!sp) return null;
    sp.visible = visible;
    if (!visible) { sp.trail = null; return null; }
    const pt = evalSpline(points, u);
    sp.x = pt.x;
    sp.y = pt.y;
    if (alignRotation) sp.rotationDeg = (pt.angle * 180) / Math.PI;
    if (squashStretch) {
      const stretch = 1 + Math.sin(Math.PI * clamp01(u)) * 0.08;
      sp.scaleX = stretch;
      sp.scaleY = 1 / stretch;
    }
    sp.trail = trailColor ? { points, u: clamp01(u), color: trailColor, width: trailWidth } : null;
    return pt;
  }

  function drawVectorPath(points, { progress = 1, color = '#07C160', width = 5, dash = null, glow = true, arrow = false } = {}) {
    framePaths.push({ points, progress: clamp01(progress), color, width, dash, glow, arrow });
  }

  function addPinLabel({ x, y, text, sub = '', accent = '#07C160', alpha = 1, offsetY = -70, dark = false } = {}) {
    framePins.push({ x, y, text, sub, accent, alpha: clamp01(alpha), offsetY, dark });
  }

  function applyWorldTransform(parallax = 1.0) {
    ctx.translate(W / 2, H / 2);
    ctx.rotate((cam.tiltDeg * Math.PI) / 180);
    const effZoom = lerp(1, cam.zoom, parallax);
    ctx.scale(effZoom, effZoom);
    const ox = (cam.x - W / 2) * parallax + W / 2;
    const oy = (cam.y - H / 2) * parallax + H / 2;
    ctx.translate(-ox, -oy);
  }

  function render(timeMs = 0) {
    ctx.save();
    ctx.fillStyle = bgColor;
    ctx.fillRect(0, 0, W, H);

    // Layer 0 & 1: Parallax Background / Environment Layers
    for (const layer of layers.values()) {
      if (!layer.image || layer.opacity <= 0.005) continue;
      ctx.save();
      applyWorldTransform(layer.parallax);
      ctx.globalAlpha = clamp01(layer.opacity);
      ctx.drawImage(layer.image, layer.x, layer.y, layer.width, layer.height);
      ctx.restore();
    }

    // Layer 2A: World-space glowing vector paths & sprite trails
    ctx.save();
    applyWorldTransform(1.0);
    for (const vp of framePaths) {
      if (vp.progress <= 0.005 || vp.points.length < 2) continue;
      const steps = 64;
      const limit = Math.max(2, Math.round(steps * vp.progress));
      ctx.save();
      ctx.strokeStyle = vp.color;
      ctx.lineWidth = vp.width;
      ctx.lineCap = 'round';
      if (vp.dash) ctx.setLineDash(vp.dash);
      if (vp.glow) { ctx.shadowColor = vp.color; ctx.shadowBlur = vp.width * 3.5; }
      ctx.beginPath();
      let last = evalSpline(vp.points, 0);
      ctx.moveTo(last.x, last.y);
      for (let i = 1; i <= limit; i += 1) {
        last = evalSpline(vp.points, i / steps);
        ctx.lineTo(last.x, last.y);
      }
      ctx.stroke();
      ctx.restore();
    }

    // Layer 2B: Sorted Transparent Illustrated Sprites (with soft contact shadow & glow)
    const sortedSprites = [...sprites.values()].sort((a, b) => (a.z || 0) - (b.z || 0));
    for (const sp of sortedSprites) {
      if (!sp.visible || sp.opacity <= 0.005) continue;
      if (sp.trail && sp.trail.u > 0.01) {
        ctx.save();
        ctx.strokeStyle = sp.trail.color;
        ctx.lineWidth = sp.trail.width;
        ctx.lineCap = 'round';
        ctx.globalAlpha = 0.65;
        ctx.shadowColor = sp.trail.color;
        ctx.shadowBlur = 14;
        ctx.beginPath();
        const u0 = Math.max(0, sp.trail.u - 0.18);
        for (let k = 0; k <= 20; k += 1) {
          const pt = evalSpline(sp.trail.points, lerp(u0, sp.trail.u, k / 20));
          if (k === 0) ctx.moveTo(pt.x, pt.y); else ctx.lineTo(pt.x, pt.y);
        }
        ctx.stroke();
        ctx.restore();
      }
      ctx.save();
      ctx.globalAlpha = sp.opacity;
      ctx.translate(sp.x, sp.y);
      ctx.rotate((sp.rotationDeg * Math.PI) / 180);
      ctx.scale(sp.scaleX, sp.scaleY);
      if (sp.shadow) {
        ctx.shadowColor = sp.glowColor || 'rgba(15, 23, 42, 0.24)';
        ctx.shadowBlur = sp.glowRadius || 26;
        ctx.shadowOffsetY = sp.glowColor ? 0 : 14;
      }
      if (sp.image) {
        ctx.drawImage(sp.image, -sp.width / 2, -sp.height / 2, sp.width, sp.height);
      }
      ctx.restore();
    }

    // Minimalist 2-6 char pin anchor tags
    for (const pin of framePins) {
      if (pin.alpha <= 0.03) continue;
      ctx.save();
      ctx.globalAlpha = pin.alpha;
      const py = pin.y + pin.offsetY;
      ctx.strokeStyle = pin.accent;
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(pin.x, pin.y - 10); ctx.lineTo(pin.x, py + 20); ctx.stroke();
      ctx.font = '700 22px "Noto Serif SC", "STSong", serif';
      const tw = Math.max(104, ctx.measureText(pin.text).width + 36);
      const th = pin.sub ? 58 : 42;
      ctx.fillStyle = pin.dark ? 'rgba(15, 20, 28, 0.88)' : 'rgba(255, 253, 246, 0.94)';
      ctx.strokeStyle = pin.accent;
      ctx.lineWidth = 1.8;
      ctx.beginPath(); ctx.roundRect(pin.x - tw / 2, py - th / 2, tw, th, 10); ctx.fill(); ctx.stroke();
      ctx.fillStyle = pin.dark ? '#F8FAFC' : '#1E242B';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(pin.text, pin.x, pin.sub ? py - 9 : py + 1);
      if (pin.sub) {
        ctx.fillStyle = pin.dark ? '#94A3B8' : '#5E646B';
        ctx.font = '600 13px "IBM Plex Mono", monospace';
        ctx.fillText(pin.sub, pin.x, py + 15);
      }
      ctx.restore();
    }
    ctx.restore();

    // Layer 3: Subtle Foreground Bokeh Depth Dust (1.42x parallax)
    if (options.dust !== false) {
      ctx.save();
      applyWorldTransform(1.42);
      const drift = (Number(timeMs) || 0) / 1000;
      for (const d of dust) {
        ctx.fillStyle = options.dustColor || 'rgba(255, 255, 255, 0.45)';
        ctx.globalAlpha = d.a;
        ctx.beginPath();
        ctx.arc(d.x + Math.sin(drift + d.y) * 14, d.y + Math.cos(drift * 0.8 + d.x) * 10, d.r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    ctx.restore();
    framePaths = [];
    framePins = [];
  }

  return {
    canvas,
    ctx,
    width: W,
    height: H,
    worldWidth,
    worldHeight,
    addLayer,
    addSprite,
    setCamera,
    animateSprite,
    moveSpriteOnPath,
    drawVectorPath,
    addPinLabel,
    render,
    dispose() {
      layers.clear();
      sprites.clear();
      canvas.remove();
    },
  };
}
