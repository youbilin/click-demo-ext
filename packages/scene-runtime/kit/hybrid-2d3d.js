/**
 * ClickVideo v4.5 2D + 2.5D Hybrid Motion Graphics Primitives (`cv/kit`).
 *
 * Inspired by opus-video-skills & case-file-explainer:
 * - Dark Editorial System Street-Map with glowing vector routes & huge letter-spaced watermarks
 * - Razor-sharp HTML/CSS 2.5D perspective Glass Smartphone UI (crisp typography, zero blurry WebGL text)
 * - High-craft 2D Vector Byte-Stream / TLS Cipher Matrix & SyncKey Sliding Cursor Tape
 */

import { clamp01, easeOutCubic, easeOutExpo, lerp, seededRandom, smoothstep } from './choreo.js';

/* --------------------- 1. Dark Editorial System Street-Map --------------------- */

/**
 * Draws a restrained documentary/editorial dark system map (charcoal ground, thin architectural
 * street grid + curved arterials, huge subtle letter-spaced city watermarks, glowing animated
 * Bezier route with luminous white core & emerald/accent bloom, and crisp pin markers).
 */
export function drawSystemMap(ctx, W, H, timeMs = 0, {
  bg = '#0B0D10',
  accent = '#07C160',
  secondary = '#EAB308',
  routeProgress = 1,
  returnProgress = 0,
  cities = [
    { x: 0.14, y: 0.64, code: 'S H A N G H A I', label: '上海 · 发送端', sub: 'TCP Client' },
    { x: 0.50, y: 0.36, code: 'W E C H A T   C L O U D', label: '云端接入网关 · 机房', sub: 'Gateway + Inbox' },
    { x: 0.86, y: 0.58, code: 'B E I J I N G', label: '北京 · 接收端', sub: 'APNs / Receiver' },
  ],
  seed = 404,
} = {}) {
  const t = (Number(timeMs) || 0) / 1000;
  ctx.save();

  // 1. Charcoal ground with soft radial architectural lift
  const bgGrad = ctx.createRadialGradient(W * 0.5, H * 0.45, H * 0.05, W * 0.5, H * 0.5, Math.max(W, H) * 0.75);
  bgGrad.addColorStop(0, '#14181F');
  bgGrad.addColorStop(1, bg);
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, W, H);

  // 2. Subtle dark street-map grid + diagonal arterials (documentary system map aesthetic)
  ctx.strokeStyle = 'rgba(242, 240, 234, 0.045)';
  ctx.lineWidth = 1;
  const gridX = Math.round(W / 28);
  const gridY = Math.round(H / 16);
  ctx.beginPath();
  for (let x = gridX; x < W; x += gridX) { ctx.moveTo(x, 0); ctx.lineTo(x, H); }
  for (let y = gridY; y < H; y += gridY) { ctx.moveTo(0, y); ctx.lineTo(W, y); }
  ctx.stroke();

  // Secondary subtle road arterials & topographic rings
  ctx.strokeStyle = 'rgba(242, 240, 234, 0.075)';
  ctx.lineWidth = 1.4;
  for (let i = 0; i < 9; i += 1) {
    const y0 = H * (0.12 + seededRandom(seed, i * 4) * 0.76);
    const y1 = H * (0.12 + seededRandom(seed, i * 4 + 1) * 0.76);
    const cy = H * (0.15 + seededRandom(seed, i * 4 + 2) * 0.70);
    ctx.beginPath();
    ctx.moveTo(0, y0);
    ctx.quadraticCurveTo(W * 0.5, cy, W, y1);
    ctx.stroke();
  }

  // Concentric delicate radar rings around each hub city
  for (const c of cities) {
    const cx = c.x * W, cy = c.y * H;
    ctx.strokeStyle = 'rgba(242, 240, 234, 0.06)';
    ctx.lineWidth = 1;
    for (const r of [64, 118, 178]) {
      ctx.beginPath();
      ctx.arc(cx, cy, r * (W / 1920), 0, Math.PI * 2);
      ctx.stroke();
    }
    // Huge subtle letter-spaced serif watermark behind the node (signature case-file-explainer look)
    ctx.fillStyle = 'rgba(242, 240, 234, 0.055)';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `700 ${Math.round(W * 0.022)}px "Noto Serif SC", Georgia, serif`;
    ctx.fillText(c.code || '', cx, cy - H * 0.095);
  }

  // 3. Evaluate smooth 2-leg Bezier route: City 0 -> City 1 -> City 2
  const p0 = { x: cities[0].x * W, y: cities[0].y * H };
  const p1 = { x: cities[1].x * W, y: cities[1].y * H };
  const p2 = { x: cities[2].x * W, y: cities[2].y * H };
  const c01 = { x: lerp(p0.x, p1.x, 0.45), y: Math.min(p0.y, p1.y) - H * 0.12 };
  const c12 = { x: lerp(p1.x, p2.x, 0.55), y: Math.min(p1.y, p2.y) - H * 0.10 };

  const evalRoute = (u) => {
    const clamped = clamp01(u);
    if (clamped <= 0.5) {
      const f = clamped * 2;
      const mt = 1 - f;
      return {
        x: mt * mt * p0.x + 2 * mt * f * c01.x + f * f * p1.x,
        y: mt * mt * p0.y + 2 * mt * f * c01.y + f * f * p1.y,
      };
    }
    const f = (clamped - 0.5) * 2;
    const mt = 1 - f;
    return {
      x: mt * mt * p1.x + 2 * mt * f * c12.x + f * f * p2.x,
      y: mt * mt * p1.y + 2 * mt * f * c12.y + f * f * p2.y,
    };
  };

  // Faint dotted full backbone path preview
  ctx.strokeStyle = 'rgba(242, 240, 234, 0.16)';
  ctx.lineWidth = 2;
  ctx.setLineDash([6, 8]);
  ctx.beginPath();
  ctx.moveTo(p0.x, p0.y);
  ctx.quadraticCurveTo(c01.x, c01.y, p1.x, p1.y);
  ctx.quadraticCurveTo(c12.x, c12.y, p2.x, p2.y);
  ctx.stroke();
  ctx.setLineDash([]);

  // 4. Glowing active vector signal route drawn progressively up to `routeProgress`
  const rp = clamp01(routeProgress);
  if (rp > 0.005) {
    const steps = 90;
    const limit = Math.max(2, Math.round(steps * rp));
    const tracePath = () => {
      ctx.beginPath();
      for (let i = 0; i <= limit; i += 1) {
        const pt = evalRoute((i / steps));
        if (i === 0) ctx.moveTo(pt.x, pt.y);
        else ctx.lineTo(pt.x, pt.y);
      }
    };
    // Outer soft glow pass
    ctx.save();
    ctx.strokeStyle = accent;
    ctx.shadowColor = accent;
    ctx.shadowBlur = 22;
    ctx.lineWidth = 5.5;
    ctx.lineCap = 'round';
    tracePath();
    ctx.stroke();
    // Crisp bright white-tinted optical inner filament
    ctx.shadowBlur = 0;
    ctx.strokeStyle = '#D9FCEB';
    ctx.lineWidth = 2.0;
    tracePath();
    ctx.stroke();
    ctx.restore();

    // Luminous traveling signal head with subtle pulse halo
    const head = evalRoute(rp);
    const haloGrad = ctx.createRadialGradient(head.x, head.y, 0, head.x, head.y, 32);
    haloGrad.addColorStop(0, '#FFFFFF');
    haloGrad.addColorStop(0.28, accent);
    haloGrad.addColorStop(1, 'rgba(7, 193, 96, 0)');
    ctx.fillStyle = haloGrad;
    ctx.beginPath(); ctx.arc(head.x, head.y, 32, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#FFFFFF';
    ctx.beginPath(); ctx.arc(head.x, head.y, 5.5, 0, Math.PI * 2); ctx.fill();
  }

  // Optional subtle ACK return dashed arc from Cloud Hub -> Shanghai
  const ackP = clamp01(returnProgress);
  if (ackP > 0.01) {
    const cAck = { x: lerp(p1.x, p0.x, 0.5), y: Math.max(p0.y, p1.y) + H * 0.14 };
    ctx.save();
    ctx.strokeStyle = secondary;
    ctx.lineWidth = 2.4;
    ctx.setLineDash([7, 6]);
    ctx.beginPath();
    const steps = Math.max(2, Math.round(48 * ackP));
    for (let i = 0; i <= steps; i += 1) {
      const f = i / 48;
      const mt = 1 - f;
      const x = mt * mt * p1.x + 2 * mt * f * cAck.x + f * f * p0.x;
      const y = mt * mt * p1.y + 2 * mt * f * cAck.y + f * f * p0.y;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.restore();
  }

  // 5. Crisp editorial city pins & name tags
  cities.forEach((c, idx) => {
    const cx = c.x * W, cy = c.y * H;
    const reached = rp >= idx * 0.48 - 0.02;
    const pulse = (t * 0.8 + idx * 0.3) % 1;
    if (reached) {
      ctx.strokeStyle = `rgba(7, 193, 96, ${(1 - pulse) * 0.55})`;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(cx, cy, 10 + pulse * 28, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.fillStyle = reached ? accent : '#475569';
    ctx.beginPath(); ctx.arc(cx, cy, 7.5, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#FFFFFF';
    ctx.beginPath(); ctx.arc(cx, cy, 3, 0, Math.PI * 2); ctx.fill();

    // Monochrome name tag card
    const tagY = idx === 1 ? cy - 58 : cy + 44;
    const tagW = Math.round(W * 0.145);
    const tagH = Math.round(H * 0.064);
    ctx.fillStyle = 'rgba(18, 22, 29, 0.92)';
    ctx.strokeStyle = reached ? accent : '#2C3340';
    ctx.lineWidth = reached ? 1.5 : 1;
    ctx.beginPath(); ctx.roundRect(cx - tagW / 2, tagY - tagH / 2, tagW, tagH, 8); ctx.fill(); ctx.stroke();

    ctx.fillStyle = '#F2F0EA';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.font = `700 ${Math.round(W * 0.0115)}px "Noto Serif SC", serif`;
    ctx.fillText(c.label, cx, tagY - tagH * 0.14);
    ctx.fillStyle = reached ? accent : '#8A8E96';
    ctx.font = `600 ${Math.round(W * 0.0085)}px "IBM Plex Mono", monospace`;
    ctx.fillText(c.sub, cx, tagY + tagH * 0.24);
  });

  ctx.restore();
}

/* --------------------- 2. Razor-Sharp 2.5D HTML/CSS Glass Smartphone Mockup --------------------- */

/**
 * Mounts an authentic, ultra-crisp 2.5D perspective HTML/CSS smartphone (brushed titanium bezel,
 * Dynamic Island, specular edge highlight, live native DOM chat or lockscreen UI — ZERO blurry WebGL text).
 */
export function createPhone25DElement({
  widthPx = 360,
  heightPx = 720,
  contact = '小红 · 北京',
} = {}) {
  const shell = document.createElement('div');
  shell.className = 'cv-phone-25d';
  shell.style.cssText = [
    `width:${widthPx}px`,
    `height:${heightPx}px`,
    'border-radius:46px',
    'padding:11px',
    'background:linear-gradient(145deg,#3A4150 0%,#1A1E26 48%,#2A303C 100%)',
    'box-shadow:0 36px 90px rgba(0,0,0,0.65), inset 0 1px 1px rgba(255,255,255,0.28), 0 0 0 1px rgba(255,255,255,0.10)',
    'position:relative',
    'display:flex',
    'flex-direction:column',
    'user-select:none',
  ].join(';');

  const screen = document.createElement('div');
  screen.className = 'cv-phone-screen';
  screen.style.cssText = [
    'position:relative',
    'flex:1',
    'border-radius:36px',
    'overflow:hidden',
    'background:#ECECEC',
    'display:flex',
    'flex-direction:column',
    'font-family:"Inter","Noto Sans SC",sans-serif',
  ].join(';');

  const island = document.createElement('div');
  island.style.cssText = 'position:absolute;top:12px;left:50%;transform:translateX(-50%);width:96px;height:24px;border-radius:99px;background:#090B0E;z-index:10;';
  screen.append(island);

  const body = document.createElement('div');
  body.style.cssText = 'position:relative;flex:1;display:flex;flex-direction:column;';
  screen.append(body);
  shell.append(screen);

  function renderState({
    mode = 'chat',
    messages = [],
    draftText = '',
    sendPressed = false,
    ackDelivered = false,
    sendingSpinner = false,
    lockTime = '19:02',
    notification = null,
  } = {}) {
    if (mode === 'lockscreen') {
      screen.style.background = 'linear-gradient(165deg,#121A2A 0%,#1B283D 55%,#0C111B 100%)';
      const notifHtml = notification
        ? `<div style="margin:28px 18px 0;padding:16px 18px;border-radius:20px;background:rgba(255,255,255,0.94);color:#111827;box-shadow:0 14px 34px rgba(0,0,0,0.35);opacity:${clamp01(notification.progress ?? 1).toFixed(3)};transform:translateY(${Math.round((1 - clamp01(notification.progress ?? 1)) * -18)}px);">
            <div style="display:flex;align-items:center;gap:10px;margin-bottom:8px;">
              <span style="width:24px;height:24px;border-radius:7px;background:#07C160;display:inline-flex;align-items:center;justify-content:center;color:#fff;font-size:13px;font-weight:800;">微</span>
              <span style="font-size:14px;font-weight:700;color:#111827;">${notification.app || '微信'}</span>
              <span style="margin-left:auto;font-size:12px;color:#64748B;">刚刚</span>
            </div>
            <div style="font-size:16px;font-weight:600;color:#0F172A;line-height:1.4;">${notification.text || ''}</div>
          </div>`
        : `<div style="margin-top:88px;text-align:center;color:rgba(148,163,184,0.68);font-size:14px;letter-spacing:.08em;">微信已在后台休眠 · 等待推送唤醒</div>`;

      body.innerHTML = `
        <div style="padding-top:78px;text-align:center;color:#F8FAFC;">
          <div style="font:700 68px/1 'IBM Plex Mono',monospace;letter-spacing:-0.03em;">${lockTime}</div>
          <div style="margin-top:10px;font-size:15px;color:rgba(248,250,252,0.72);">12月12日 星期六</div>
        </div>
        ${notifHtml}
      `;
      return;
    }

    screen.style.background = '#EDEDED';
    const msgHtml = messages.map((m) => {
      const me = m.from === 'me';
      const statusHtml = me && m.status === 'sending' && sendingSpinner
        ? '<span style="font-size:11px;color:#64748B;margin-right:6px;">发送中…</span>'
        : me && ackDelivered && m.status === 'sent'
          ? '<span style="font-size:11px;color:#059669;font-family:\'IBM Plex Mono\',monospace;font-weight:700;margin-right:6px;">✓ ACK</span>'
          : '';
      return `<div style="display:flex;justify-content:${me ? 'flex-end' : 'flex-start'};align-items:center;gap:9px;margin-bottom:16px;">
        ${!me ? '<span style="width:36px;height:36px;border-radius:8px;background:#C84B31;color:#fff;display:grid;place-items:center;font-weight:700;font-size:15px;flex-shrink:0;">红</span>' : statusHtml}
        <div style="max-width:70%;padding:11px 15px;border-radius:12px;background:${me ? '#95EC69' : '#FFFFFF'};color:#111827;font-size:16px;font-weight:500;line-height:1.4;box-shadow:0 2px 6px rgba(0,0,0,0.05);">${m.text}</div>
        ${me ? '<span style="width:36px;height:36px;border-radius:8px;background:#1E5649;color:#fff;display:grid;place-items:center;font-weight:700;font-size:15px;flex-shrink:0;">明</span>' : ''}
      </div>`;
    }).join('');

    body.innerHTML = `
      <div style="padding:48px 18px 14px;background:#F7F7F7;border-bottom:1px solid #DCDCDC;text-align:center;font-size:17px;font-weight:700;color:#111827;">${contact}</div>
      <div style="flex:1;padding:22px 16px;overflow:hidden;">${msgHtml}</div>
      <div style="padding:12px 14px 20px;background:#F7F7F7;border-top:1px solid #DCDCDC;display:flex;gap:10px;align-items:center;">
        <div style="flex:1;height:40px;border-radius:10px;background:#FFFFFF;border:1px solid #E2E2E2;padding:0 12px;display:flex;align-items:center;font-size:15px;color:${draftText ? '#111827' : '#94A3B8'};">${draftText || '输入消息…'}</div>
        <div style="padding:0 16px;height:40px;border-radius:10px;background:${sendPressed ? '#059E4E' : '#07C160'};color:#FFFFFF;display:grid;place-items:center;font-size:15px;font-weight:700;transform:scale(${sendPressed ? '0.94' : '1'});">发送</div>
      </div>
    `;
  }

  return { el: shell, renderState };
}
