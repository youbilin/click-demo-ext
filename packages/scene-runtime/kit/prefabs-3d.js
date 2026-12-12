/**
 * ClickVideo v4.5 High-Craft PBR 3D Prop Prefab Library (`cv/prefabs-3d`).
 *
 * Reusable architectural & tech 3D models built with beveled RoundedBoxGeometry, physical glass/metal
 * PBR materials, emissive LEDs, live CanvasTexture screens, and smooth deterministic animation handles.
 */

import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons';
import { clamp01, lerp } from './choreo.js';

function enableShadows(group) {
  group.traverse((obj) => {
    if (obj.isMesh) {
      obj.castShadow = true;
      obj.receiveShadow = true;
    }
  });
  return group;
}

/* --------------------- 1. High-Craft 3D Smartphone with Live Canvas Screen --------------------- */

export function createSmartphone3D({
  chassisColor = '#2A2F3A',
  frameColor = '#94A3B8',
  scale = 1,
} = {}) {
  const group = new THREE.Group();
  const W = 1.66, H = 3.42, D = 0.16;

  // Brushed titanium rounded unibody chassis
  const bodyMat = new THREE.MeshStandardMaterial({ color: chassisColor, metalness: 0.78, roughness: 0.28 });
  const body = new THREE.Mesh(new RoundedBoxGeometry(W, H, D, 5, 0.22), bodyMat);
  group.add(body);

  // Outer metallic chamfer band
  const rimMat = new THREE.MeshStandardMaterial({ color: frameColor, metalness: 0.92, roughness: 0.18 });
  const rim = new THREE.Mesh(new RoundedBoxGeometry(W + 0.03, H + 0.03, D * 0.65, 5, 0.23), rimMat);
  group.add(rim);

  // Side power & volume buttons
  const btn = new THREE.Mesh(new RoundedBoxGeometry(0.035, 0.42, 0.045, 2, 0.015), rimMat);
  btn.position.set(W / 2 + 0.02, 0.35, 0);
  group.add(btn);

  // Rear triple-lens camera island
  const camIsland = new THREE.Mesh(new RoundedBoxGeometry(0.68, 0.72, 0.05, 3, 0.12), bodyMat);
  camIsland.position.set(-0.34, 1.12, -D / 2 - 0.02);
  group.add(camIsland);
  const lensRingMat = new THREE.MeshStandardMaterial({ color: '#CBD5E1', metalness: 0.95, roughness: 0.12 });
  const lensGlassMat = new THREE.MeshPhysicalMaterial({ color: '#0A1324', metalness: 0.1, roughness: 0.05, clearcoat: 1.0 });
  for (const [lx, ly] of [[-0.48, 1.28], [-0.48, 0.96], [-0.20, 1.12]]) {
    const ring = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.13, 0.04, 24), lensRingMat);
    ring.rotation.x = Math.PI / 2;
    ring.position.set(lx, ly, -D / 2 - 0.05);
    const glass = new THREE.Mesh(new THREE.CylinderGeometry(0.095, 0.095, 0.045, 24), lensGlassMat);
    glass.rotation.x = Math.PI / 2;
    glass.position.set(lx, ly, -D / 2 - 0.052);
    group.add(ring, glass);
  }

  // Live High-DPI CanvasTexture OLED Display (512 x 1024)
  const screenCanvas = document.createElement('canvas');
  screenCanvas.width = 512;
  screenCanvas.height = 1024;
  const screenCtx = screenCanvas.getContext('2d');
  const screenTex = new THREE.CanvasTexture(screenCanvas);
  screenTex.colorSpace = THREE.SRGBColorSpace;
  screenTex.anisotropy = 8;

  const scrMat = new THREE.MeshBasicMaterial({
    map: screenTex,
    color: new THREE.Color('#E2E6EC'),
    toneMapped: false,
  });
  const screenMesh = new THREE.Mesh(new THREE.PlaneGeometry(W - 0.14, H - 0.18), scrMat);
  screenMesh.position.z = D / 2 + 0.008;
  group.add(screenMesh);

  // Subtle Dynamic Island pill
  const island = new THREE.Mesh(
    new RoundedBoxGeometry(0.42, 0.11, 0.01, 3, 0.05),
    new THREE.MeshBasicMaterial({ color: '#05070B' }),
  );
  island.position.set(0, H / 2 - 0.20, D / 2 + 0.012);
  group.add(island);

  group.scale.setScalar(scale);
  enableShadows(group);

  return {
    group,
    screenCanvas,
    screenCtx,
    screenTex,
    updateScreen(drawFn) {
      drawFn(screenCtx, screenCanvas.width, screenCanvas.height);
      screenTex.needsUpdate = true;
    },
  };
}

/**
 * Helper to draw an authentic WeChat-style chat or lockscreen UI onto a Smartphone3D CanvasTexture.
 */
export function drawChatPhoneScreen(ctx, W, H, {
  mode = 'chat',
  contact = '小红 · 北京',
  messages = [],
  draftText = '',
  sendPressed = false,
  sendingSpinner = false,
  ackDelivered = false,
  lockTime = '19:02',
  notification = null,
} = {}) {
  if (mode === 'lockscreen') {
    const grad = ctx.createLinearGradient(0, 0, 0, H);
    grad.addColorStop(0, '#101B33');
    grad.addColorStop(0.55, '#1D3354');
    grad.addColorStop(1, '#0D172B');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#F8FAFC';
    ctx.textAlign = 'center';
    ctx.font = '700 108px "IBM Plex Mono", monospace';
    ctx.fillText(lockTime, W / 2, 230);
    ctx.fillStyle = 'rgba(248, 250, 252, 0.7)';
    ctx.font = '500 28px "Noto Sans SC", sans-serif';
    ctx.fillText('12月12日 星期六', W / 2, 285);

    if (notification) {
      const ny = lerp(290, 355, clamp01(notification.progress ?? 1));
      ctx.save();
      ctx.globalAlpha = clamp01(notification.progress ?? 1);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.94)';
      ctx.beginPath(); ctx.roundRect(28, ny, W - 56, 156, 28); ctx.fill();
      ctx.fillStyle = '#07C160';
      ctx.beginPath(); ctx.roundRect(50, ny + 26, 48, 48, 12); ctx.fill();
      ctx.fillStyle = '#0F172A'; ctx.textAlign = 'left';
      ctx.font = '700 26px "Noto Sans SC", sans-serif';
      ctx.fillText(notification.app || '微信 · 刚刚', 114, ny + 58);
      ctx.fillStyle = '#1E293B';
      ctx.font = '600 30px "Noto Sans SC", sans-serif';
      ctx.fillText(notification.text || '', 50, ny + 122);
      ctx.restore();
    } else {
      ctx.fillStyle = 'rgba(148, 163, 184, 0.7)';
      ctx.font = '500 26px "Noto Sans SC", sans-serif';
      ctx.fillText('后台已休眠 · 等待推送唤醒', W / 2, 540);
    }
    return;
  }

  // Authentic light WeChat chat UI
  ctx.fillStyle = '#EDEDED';
  ctx.fillRect(0, 0, W, H);

  // Top nav bar
  ctx.fillStyle = '#F7F7F7';
  ctx.fillRect(0, 0, W, 132);
  ctx.fillStyle = '#E0E0E0';
  ctx.fillRect(0, 131, W, 2);
  ctx.fillStyle = '#111827';
  ctx.textAlign = 'center';
  ctx.font = '700 32px "Noto Sans SC", sans-serif';
  ctx.fillText(contact, W / 2, 98);

  // Message bubbles
  let y = 178;
  for (const msg of messages) {
    const isMe = msg.from === 'me';
    ctx.font = '500 30px "Noto Sans SC", sans-serif';
    const textW = Math.min(W - 180, Math.max(120, ctx.measureText(msg.text).width + 44));
    const bh = 78;
    const bx = isMe ? W - 98 - textW : 98;
    // Avatar square
    ctx.fillStyle = isMe ? '#2563EB' : '#E11D48';
    ctx.beginPath(); ctx.roundRect(isMe ? W - 80 : 22, y + 6, 58, 58, 12); ctx.fill();
    ctx.fillStyle = '#FFFFFF'; ctx.textAlign = 'center';
    ctx.font = '700 24px "Noto Sans SC", sans-serif';
    ctx.fillText(isMe ? '明' : '红', isMe ? W - 51 : 51, y + 44);

    // Bubble
    ctx.fillStyle = isMe ? '#95EC69' : '#FFFFFF';
    ctx.beginPath(); ctx.roundRect(bx, y, textW, bh, 16); ctx.fill();
    ctx.fillStyle = '#111827'; ctx.textAlign = 'left';
    ctx.font = '500 30px "Noto Sans SC", sans-serif';
    ctx.fillText(msg.text, bx + 22, y + 50);

    if (isMe && msg.status === 'sending' && sendingSpinner) {
      ctx.strokeStyle = '#64748B'; ctx.lineWidth = 4;
      ctx.beginPath(); ctx.arc(bx - 24, y + 39, 10, 0, Math.PI * 1.4); ctx.stroke();
    } else if (isMe && ackDelivered && msg.status === 'sent') {
      ctx.fillStyle = '#059669'; ctx.textAlign = 'right';
      ctx.font = '700 20px "IBM Plex Mono", monospace';
      ctx.fillText('✓ ACK', bx - 12, y + 46);
    }
    y += bh + 34;
  }

  // Bottom input bar
  ctx.fillStyle = '#F7F7F7';
  ctx.fillRect(0, H - 124, W, 124);
  ctx.fillStyle = '#FFFFFF';
  ctx.beginPath(); ctx.roundRect(24, H - 98, W - 166, 68, 14); ctx.fill();
  ctx.fillStyle = draftText ? '#111827' : '#94A3B8';
  ctx.textAlign = 'left';
  ctx.font = '500 28px "Noto Sans SC", sans-serif';
  ctx.fillText(draftText || '输入消息…', 44, H - 54);

  // Green Send button
  ctx.fillStyle = sendPressed ? '#05964B' : '#07C160';
  ctx.beginPath(); ctx.roundRect(W - 126, H - 98, 104, 68, 14); ctx.fill();
  ctx.fillStyle = '#FFFFFF'; ctx.textAlign = 'center';
  ctx.font = '700 28px "Noto Sans SC", sans-serif';
  ctx.fillText('发送', W - 74, H - 54);
}

/* --------------------- 2. 3D Industrial Server Rack with Glass Door & Blinking Blades --------------------- */

export function createServerRack3D({
  blades = 8,
  accentColor = '#38BDF8',
  scale = 1,
} = {}) {
  const group = new THREE.Group();
  const W = 2.2, H = 4.6, D = 1.9;

  // Matte dark anodized structural cabinet
  const frameMat = new THREE.MeshStandardMaterial({ color: '#1B2230', metalness: 0.72, roughness: 0.36 });
  const backPanel = new THREE.Mesh(new RoundedBoxGeometry(W, H, 0.14, 3, 0.04), frameMat);
  backPanel.position.set(0, H / 2, -D / 2 + 0.07);
  const topCap = new THREE.Mesh(new RoundedBoxGeometry(W, 0.16, D, 3, 0.05), frameMat);
  topCap.position.set(0, H - 0.08, 0);
  const botBase = new THREE.Mesh(new RoundedBoxGeometry(W + 0.08, 0.18, D + 0.08, 3, 0.05), frameMat);
  botBase.position.set(0, 0.09, 0);
  const sideL = new THREE.Mesh(new RoundedBoxGeometry(0.12, H, D, 3, 0.04), frameMat);
  sideL.position.set(-W / 2 + 0.06, H / 2, 0);
  const sideR = sideL.clone();
  sideR.position.x = W / 2 - 0.06;
  group.add(backPanel, topCap, botBase, sideL, sideR);

  // Stacked 1U blade servers with brushed metal fronts & emissive LED arrays
  const bladeMat = new THREE.MeshStandardMaterial({ color: '#273142', metalness: 0.82, roughness: 0.28 });
  const handleMat = new THREE.MeshStandardMaterial({ color: '#CBD5E1', metalness: 0.92, roughness: 0.2 });
  const leds = [];
  const slotSpan = (H - 0.65) / blades;

  for (let i = 0; i < blades; i += 1) {
    const y = 0.42 + i * slotSpan + slotSpan * 0.42;
    const blade = new THREE.Mesh(new RoundedBoxGeometry(W - 0.34, slotSpan * 0.72, D - 0.34, 2, 0.03), bladeMat);
    blade.position.set(0, y, 0.02);
    group.add(blade);

    // Metallic pull handle bar
    const handle = new THREE.Mesh(new RoundedBoxGeometry(0.32, 0.04, 0.05, 2, 0.01), handleMat);
    handle.position.set(-W * 0.28, y, D / 2 - 0.12);
    group.add(handle);

    // 3 Emissive LED status lights per blade
    for (let k = 0; k < 3; k += 1) {
      const ledColor = k === 0 ? '#22C55E' : k === 1 ? accentColor : '#F59E0B';
      const ledMat = new THREE.MeshStandardMaterial({
        color: ledColor,
        emissive: ledColor,
        emissiveIntensity: 1.6,
        roughness: 0.2,
      });
      const led = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.05, 0.04), ledMat);
      led.position.set(W * 0.12 + k * 0.16, y, D / 2 - 0.13);
      group.add(led);
      leds.push({ mat: ledMat, bladeIndex: i, ledIndex: k });
    }
  }

  // Translucent physical glass front door
  const glassMat = new THREE.MeshPhysicalMaterial({
    color: '#93C5FD',
    metalness: 0.05,
    roughness: 0.08,
    transmission: 0.68,
    transparent: true,
    opacity: 0.34,
    clearcoat: 1.0,
  });
  const door = new THREE.Mesh(new RoundedBoxGeometry(W - 0.16, H - 0.24, 0.04, 2, 0.02), glassMat);
  door.position.set(0, H / 2, D / 2 - 0.03);
  group.add(door);

  group.scale.setScalar(scale);
  enableShadows(group);

  return {
    group,
    update(timeMs = 0, activity = 1.0) {
      const t = (Number(timeMs) || 0) / 1000;
      for (const item of leds) {
        const wave = 0.5 + 0.5 * Math.sin(t * (3.2 + item.ledIndex * 1.9) + item.bladeIndex * 1.15);
        item.mat.emissiveIntensity = (0.35 + wave * 2.1) * clamp01(activity);
      }
    },
  };
}

/* --------------------- 3. 3D Glowing Multi-Platter Database Cylinder --------------------- */

export function createDatabase3D({
  accentColor = '#10B981',
  platters = 4,
  scale = 1,
} = {}) {
  const group = new THREE.Group();
  const metalMat = new THREE.MeshStandardMaterial({ color: '#334155', metalness: 0.85, roughness: 0.22 });
  const glowMat = new THREE.MeshStandardMaterial({
    color: accentColor,
    emissive: accentColor,
    emissiveIntensity: 0.95,
    roughness: 0.18,
    transparent: true,
    opacity: 0.92,
  });

  const rings = [];
  for (let i = 0; i < platters; i += 1) {
    const y = 0.35 + i * 0.62;
    const disc = new THREE.Mesh(new THREE.CylinderGeometry(1.12, 1.15, 0.36, 40), metalMat);
    disc.position.y = y;
    group.add(disc);

    const ring = new THREE.Mesh(new THREE.CylinderGeometry(1.06, 1.06, 0.14, 40), glowMat.clone());
    ring.position.y = y + 0.26;
    group.add(ring);
    rings.push(ring.material);
  }

  // Outer write-pulse ring
  const pulseMat = new THREE.MeshStandardMaterial({
    color: accentColor,
    emissive: accentColor,
    emissiveIntensity: 2.2,
    transparent: true,
    opacity: 0,
  });
  const pulseRing = new THREE.Mesh(new THREE.TorusGeometry(1.42, 0.045, 16, 48), pulseMat);
  pulseRing.rotation.x = Math.PI / 2;
  pulseRing.position.y = 1.2;
  group.add(pulseRing);

  group.scale.setScalar(scale);
  enableShadows(group);

  return {
    group,
    update(timeMs = 0, writePulse = 0) {
      const t = (Number(timeMs) || 0) / 1000;
      rings.forEach((mat, idx) => {
        mat.emissiveIntensity = 0.65 + 0.35 * Math.sin(t * 2.5 + idx * 0.9) + writePulse * 0.65;
      });
      pulseRing.position.y = 0.3 + ((t * 1.2) % 2.4);
      pulseMat.opacity = clamp01(writePulse) * 0.85;
      group.rotation.y = t * 0.22;
    },
  };
}

/* --------------------- 4. 3D Sculpted Mechanical Padlock (TLS Encryption) --------------------- */

export function createPadlock3D({
  bodyColor = '#EAB308',
  scale = 1,
} = {}) {
  const group = new THREE.Group();
  const goldMat = new THREE.MeshStandardMaterial({ color: bodyColor, metalness: 0.88, roughness: 0.22 });
  const steelMat = new THREE.MeshStandardMaterial({ color: '#E2E8F0', metalness: 0.94, roughness: 0.14 });

  const body = new THREE.Mesh(new RoundedBoxGeometry(1.5, 1.25, 0.56, 5, 0.16), goldMat);
  body.position.y = 0.625;
  group.add(body);

  // Dark keyhole recess
  const holeMat = new THREE.MeshStandardMaterial({ color: '#111827', roughness: 0.8 });
  const holeTop = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.13, 0.08, 20), holeMat);
  holeTop.rotation.x = Math.PI / 2;
  holeTop.position.set(0, 0.72, 0.27);
  const holeSlot = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.28, 0.08), holeMat);
  holeSlot.position.set(0, 0.54, 0.27);
  group.add(holeTop, holeSlot);

  // Movable steel shackle
  const shackle = new THREE.Group();
  const arch = new THREE.Mesh(new THREE.TorusGeometry(0.46, 0.11, 18, 36, Math.PI), steelMat);
  arch.position.y = 0.46;
  const legL = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, 0.52, 18), steelMat);
  legL.position.set(-0.46, 0.22, 0);
  const legR = legL.clone();
  legR.position.x = 0.46;
  shackle.add(arch, legL, legR);
  shackle.position.y = 1.18;
  group.add(shackle);

  // Emissive security halo ring around lock
  const shieldMat = new THREE.MeshStandardMaterial({
    color: '#38BDF8',
    emissive: '#38BDF8',
    emissiveIntensity: 1.8,
    transparent: true,
    opacity: 0,
  });
  const shieldRing = new THREE.Mesh(new THREE.TorusGeometry(1.38, 0.04, 16, 64), shieldMat);
  shieldRing.position.y = 0.95;
  group.add(shieldRing);

  group.scale.setScalar(scale);
  enableShadows(group);

  return {
    group,
    setLocked(progress = 1) {
      const p = clamp01(progress);
      shackle.position.y = lerp(1.56, 1.18, p);
      shackle.rotation.y = lerp(0.55, 0, p);
      shieldMat.opacity = clamp01((p - 0.55) / 0.45) * 0.88;
      shieldRing.scale.setScalar(lerp(1.22, 1.0, p));
    },
  };
}

/* --------------------- 5. 3D Communication / OS Push Tower --------------------- */

export function createCellTower3D({
  accentColor = '#38BDF8',
  scale = 1,
} = {}) {
  const group = new THREE.Group();
  const metalMat = new THREE.MeshStandardMaterial({ color: '#94A3B8', metalness: 0.82, roughness: 0.28 });
  const baseMat = new THREE.MeshStandardMaterial({ color: '#1E293B', metalness: 0.7, roughness: 0.35 });

  const plinth = new THREE.Mesh(new THREE.CylinderGeometry(0.95, 1.15, 0.28, 32), baseMat);
  plinth.position.y = 0.14;
  const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.32, 3.8, 16), metalMat);
  mast.position.y = 2.05;
  group.add(plinth, mast);

  // Sector antenna panels
  for (let i = 0; i < 3; i += 1) {
    const ang = (i / 3) * Math.PI * 2;
    const panel = new THREE.Mesh(new RoundedBoxGeometry(0.28, 0.85, 0.12, 2, 0.03), baseMat);
    panel.position.set(Math.cos(ang) * 0.38, 3.35, Math.sin(ang) * 0.38);
    panel.rotation.y = -ang + Math.PI / 2;
    group.add(panel);
  }

  // Glowing beacon orb at spire tip
  const beaconMat = new THREE.MeshStandardMaterial({
    color: accentColor,
    emissive: accentColor,
    emissiveIntensity: 2.4,
    roughness: 0.1,
  });
  const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.22, 24, 24), beaconMat);
  beacon.position.y = 4.15;
  group.add(beacon);

  // 3 expanding 3D translucent radio wave rings
  const waves = [];
  for (let i = 0; i < 3; i += 1) {
    const wMat = new THREE.MeshStandardMaterial({
      color: accentColor,
      emissive: accentColor,
      emissiveIntensity: 1.8,
      transparent: true,
      opacity: 0.6,
    });
    const ring = new THREE.Mesh(new THREE.TorusGeometry(1, 0.03, 12, 48), wMat);
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 4.15;
    group.add(ring);
    waves.push({ mesh: ring, mat: wMat, offset: i / 3 });
  }

  group.scale.setScalar(scale);
  enableShadows(group);

  return {
    group,
    update(timeMs = 0, active = 1) {
      const t = (Number(timeMs) || 0) / 1000;
      const a = clamp01(active);
      beaconMat.emissiveIntensity = 0.8 + a * 2.0;
      for (const w of waves) {
        const phase = (t * 0.75 + w.offset) % 1;
        const rad = 0.35 + phase * 2.4;
        w.mesh.scale.setScalar(rad);
        w.mat.opacity = (1 - phase) * 0.72 * a;
      }
    },
  };
}

/* --------------------- 6. 3D Glowing Fiber Optic Tunnel & Spline Conduit --------------------- */

export function createFiberTunnel3D(points = [], {
  radius = 0.32,
  color = '#38BDF8',
  ringCount = 12,
} = {}) {
  const vecs = points.map((p) => (p instanceof THREE.Vector3 ? p : new THREE.Vector3(p[0], p[1], p[2])));
  const curve = new THREE.CatmullRomCurve3(vecs);
  const group = new THREE.Group();

  // Translucent physical glass conduit shell
  const outerMat = new THREE.MeshPhysicalMaterial({
    color,
    metalness: 0.08,
    roughness: 0.12,
    transmission: 0.65,
    transparent: true,
    opacity: 0.24,
    side: THREE.DoubleSide,
  });
  const outerTube = new THREE.Mesh(new THREE.TubeGeometry(curve, 96, radius, 20, false), outerMat);
  group.add(outerTube);

  // Inner bright emissive fiber optic core
  const coreMat = new THREE.MeshStandardMaterial({
    color,
    emissive: color,
    emissiveIntensity: 1.55,
    transparent: true,
    opacity: 0.75,
  });
  const coreTube = new THREE.Mesh(new THREE.TubeGeometry(curve, 96, radius * 0.16, 12, false), coreMat);
  group.add(coreTube);

  // Structural metallic collar rings along the tunnel
  const collarMat = new THREE.MeshStandardMaterial({ color: '#64748B', metalness: 0.88, roughness: 0.22 });
  const up = new THREE.Vector3(0, 0, 1);
  for (let i = 1; i < ringCount; i += 1) {
    const u = i / ringCount;
    const pt = curve.getPointAt(u);
    const tan = curve.getTangentAt(u).normalize();
    const ring = new THREE.Mesh(new THREE.TorusGeometry(radius * 1.08, radius * 0.09, 10, 24), collarMat);
    ring.position.copy(pt);
    ring.quaternion.setFromUnitVectors(up, tan);
    group.add(ring);
  }

  return { group, curve, coreMat };
}

/* --------------------- 7. 3D Glowing Data Capsule with Encryption Shell & Comet Trail --------------------- */

export function createDataPacket3D({
  coreColor = '#38BDF8',
  shieldColor = '#F5B841',
  scale = 1,
  trailCount = 18,
} = {}) {
  const root = new THREE.Group();
  const capsule = new THREE.Group();
  root.add(capsule);

  const coreMat = new THREE.MeshStandardMaterial({
    color: coreColor,
    emissive: coreColor,
    emissiveIntensity: 2.2,
    roughness: 0.15,
  });
  const capMat = new THREE.MeshStandardMaterial({ color: '#E2E8F0', metalness: 0.92, roughness: 0.18 });
  const body = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.18, 0.44, 24), coreMat);
  body.rotation.x = Math.PI / 2;
  const endA = new THREE.Mesh(new THREE.SphereGeometry(0.18, 20, 16), capMat);
  endA.position.z = 0.22;
  const endB = endA.clone();
  endB.position.z = -0.22;
  capsule.add(body, endA, endB);

  // Outer armored encryption shield shell (visible once locked!)
  const shieldMat = new THREE.MeshStandardMaterial({
    color: shieldColor,
    emissive: shieldColor,
    emissiveIntensity: 1.5,
    wireframe: true,
    transparent: true,
    opacity: 0,
  });
  const shield = new THREE.Mesh(new THREE.IcosahedronGeometry(0.36, 1), shieldMat);
  capsule.add(shield);

  capsule.scale.setScalar(scale);

  // Luminous comet particle trail in world space
  const trailMeshes = [];
  const trailGeom = new THREE.SphereGeometry(0.065 * scale, 10, 10);
  for (let i = 0; i < trailCount; i += 1) {
    const tMat = new THREE.MeshStandardMaterial({
      color: coreColor,
      emissive: coreColor,
      emissiveIntensity: 1.8,
      transparent: true,
      opacity: 0,
    });
    const dot = new THREE.Mesh(trailGeom, tMat);
    root.add(dot);
    trailMeshes.push({ mesh: dot, mat: tMat });
  }

  return {
    group: root,
    capsule,
    setColor(hex) {
      coreMat.color.set(hex);
      coreMat.emissive.set(hex);
      for (const t of trailMeshes) { t.mat.color.set(hex); t.mat.emissive.set(hex); }
    },
    setEncrypted(progress = 0) {
      const p = clamp01(progress);
      shieldMat.opacity = p * 0.9;
      shield.scale.setScalar(lerp(1.35, 1.0, p));
    },
    placeOnCurve(curve, u, timeMs = 0, { visible = true, trailSpan = 0.10 } = {}) {
      root.visible = visible;
      if (!visible || !curve) return;
      const clampedU = clamp01(u);
      const pt = curve.getPointAt(clampedU);
      const tan = curve.getTangentAt(clampedU);
      capsule.position.copy(pt);
      capsule.lookAt(pt.clone().add(tan));
      shield.rotation.y = (Number(timeMs) || 0) / 450;

      for (let i = 0; i < trailMeshes.length; i += 1) {
        const f = (i + 1) / trailMeshes.length;
        const tu = clampedU - f * trailSpan;
        const item = trailMeshes[i];
        if (tu < 0 || tu > 1) {
          item.mesh.visible = false;
        } else {
          item.mesh.visible = true;
          item.mesh.position.copy(curve.getPointAt(tu));
          item.mesh.scale.setScalar(1 - f * 0.78);
          item.mat.opacity = (1 - f) * 0.75;
        }
      }
    },
  };
}

/* --------------------- 8. Architectural Miniature City Plinth (Grounds Phones in Real Space) --------------------- */

export function createCityPlinth3D({
  width = 4.6,
  depth = 4.6,
  baseColor = '#1E293B',
  towerColor = '#334155',
  accentColor = '#38BDF8',
  seed = 1,
} = {}) {
  const group = new THREE.Group();
  const baseMat = new THREE.MeshStandardMaterial({ color: baseColor, metalness: 0.35, roughness: 0.65 });
  const plinth = new THREE.Mesh(new RoundedBoxGeometry(width, 0.36, depth, 4, 0.08), baseMat);
  plinth.position.y = 0.18;
  group.add(plinth);

  // Subtle architectural accent perimeter band around plinth waist (zero coplanar Z-fighting with top surface!)
  const trimMat = new THREE.MeshStandardMaterial({ color: accentColor, emissive: accentColor, emissiveIntensity: 0.45, roughness: 0.3 });
  const trim = new THREE.Mesh(new THREE.BoxGeometry(width + 0.05, 0.05, depth + 0.05), trimMat);
  trim.position.y = 0.18;
  group.add(trim);

  // Stylized miniature architectural buildings framing the back edge
  const bMat = new THREE.MeshStandardMaterial({ color: towerColor, metalness: 0.45, roughness: 0.48 });
  const layout = [
    [-1.65, -1.55, 0.55, 1.35, 0.55],
    [-1.05, -1.65, 0.48, 2.05, 0.48],
    [-0.45, -1.72, 0.42, 0.95, 0.42],
    [1.15, -1.62, 0.52, 1.75, 0.52],
    [1.68, -1.45, 0.46, 1.15, 0.46],
  ];
  layout.forEach(([x, z, bw, bh, bd], idx) => {
    const h = bh * (0.85 + ((seed * 17 + idx * 13) % 10) * 0.03);
    const b = new THREE.Mesh(new RoundedBoxGeometry(bw, h, bd, 2, 0.04), bMat);
    b.position.set(x, 0.36 + h / 2, z);
    group.add(b);
  });

  enableShadows(group);
  return { group };
}

/* --------------------- 9. Minimalist Architectural Matte 3D Server Diorama (case-file-explainer style) --------------------- */

/**
 * Restrained monochrome matte architectural 3D datacenter diorama:
 * - Multiple depth rows of clean dark-matte / slate monolith racks (true visual depth & atmospheric fog!)
 * - ONE single hero rack + database slot igniting in the chosen signature accent color (e.g. WeChat green #07C160)
 * - ZERO ugly plumbing pipes or carnival multi-color LEDs!
 */
export function createMinimalistServerDiorama3D({
  accentColor = '#07C160',
  matteColor = '#1E232B',
  backRowColor = '#14181F',
} = {}) {
  const group = new THREE.Group();
  const frontMat = new THREE.MeshStandardMaterial({ color: matteColor, metalness: 0.25, roughness: 0.68 });
  const backMat = new THREE.MeshStandardMaterial({ color: backRowColor, metalness: 0.2, roughness: 0.78 });
  const slotMat = new THREE.MeshStandardMaterial({ color: '#0E1117', roughness: 0.85 });

  // Clean dark architectural stage plinth
  const base = new THREE.Mesh(
    new RoundedBoxGeometry(15.5, 0.34, 10.5, 4, 0.08),
    new THREE.MeshStandardMaterial({ color: '#11151C', metalness: 0.2, roughness: 0.75 }),
  );
  base.position.set(0, 0.17, -1.6);
  base.receiveShadow = true;
  group.add(base);

  // Back depth rows (z = -3.6, -5.8) so camera has authentic cinematic depth
  for (const [z, rowScale] of [[-3.6, 0.96], [-5.8, 0.90]]) {
    for (let c = -2; c <= 2; c += 1) {
      const m = new THREE.Mesh(new RoundedBoxGeometry(1.75 * rowScale, 4.1 * rowScale, 1.35 * rowScale, 3, 0.05), backMat);
      m.position.set(c * 2.55, 0.34 + 2.05 * rowScale, z);
      m.castShadow = true;
      m.receiveShadow = true;
      group.add(m);
    }
  }

  // Hero front row: 3 architectural matte monolith racks (only center rack's active blade ignites!)
  const activeBladeMat = new THREE.MeshStandardMaterial({
    color: accentColor,
    emissive: accentColor,
    emissiveIntensity: 1.45,
    roughness: 0.22,
  });
  const activeLedBars = [];
  for (let i = -1; i <= 1; i += 1) {
    const rack = new THREE.Group();
    const body = new THREE.Mesh(new RoundedBoxGeometry(2.05, 4.45, 1.65, 4, 0.06), frontMat);
    body.position.y = 2.225;
    body.castShadow = true; body.receiveShadow = true;
    rack.add(body);

    // 7 minimalist recessed horizontal blade bays
    for (let b = 0; b < 7; b += 1) {
      const by = 0.58 + b * 0.54;
      const isHeroBlade = i === 0 && (b === 3 || b === 4);
      const bay = new THREE.Mesh(
        new RoundedBoxGeometry(1.74, 0.34, 0.08, 2, 0.02),
        isHeroBlade ? activeBladeMat : slotMat,
      );
      bay.position.set(0, by, 0.82);
      rack.add(bay);

      // Subtle monochrome status hairline (only hero rack illuminates in emerald)
      const ledMat = new THREE.MeshStandardMaterial({
        color: i === 0 ? accentColor : '#64748B',
        emissive: i === 0 ? accentColor : '#334155',
        emissiveIntensity: i === 0 ? 1.5 : 0.25,
      });
      const led = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.045, 0.03), ledMat);
      led.position.set(0.55, by, 0.87);
      rack.add(led);
      if (i === 0) activeLedBars.push({ mat: ledMat, idx: b });
    }

    rack.position.set(i * 2.75, 0.34, -0.8);
    rack.rotation.y = -i * 0.14;
    group.add(rack);
  }

  // Minimalist glowing storage slab right in front of center rack (no carnival rings!)
  const dbSlabMat = new THREE.MeshStandardMaterial({ color: '#1F2530', metalness: 0.4, roughness: 0.52 });
  const dbGlowMat = new THREE.MeshStandardMaterial({
    color: accentColor,
    emissive: accentColor,
    emissiveIntensity: 1.35,
    roughness: 0.2,
  });
  const dbGroup = new THREE.Group();
  for (let k = 0; k < 3; k += 1) {
    const slab = new THREE.Mesh(new THREE.CylinderGeometry(0.92, 0.94, 0.28, 48), dbSlabMat);
    slab.position.y = 0.18 + k * 0.42;
    slab.castShadow = true; slab.receiveShadow = true;
    dbGroup.add(slab);
    const seam = new THREE.Mesh(new THREE.CylinderGeometry(0.89, 0.89, 0.055, 48), dbGlowMat);
    seam.position.y = 0.35 + k * 0.42;
    dbGroup.add(seam);
  }
  dbGroup.position.set(0, 0.34, 1.55);
  group.add(dbGroup);

  // Subtle single accent point light illuminating the matte surroundings (case-file-explainer signature!)
  const accentLight = new THREE.PointLight(accentColor, 4.2, 12, 1.8);
  accentLight.position.set(0, 2.5, 1.6);
  group.add(accentLight);

  return {
    group,
    update(timeMs = 0, pulse = 0.6) {
      const t = (Number(timeMs) || 0) / 1000;
      activeBladeMat.emissiveIntensity = 0.95 + 0.55 * Math.sin(t * 2.8) + pulse * 0.65;
      dbGlowMat.emissiveIntensity = 0.85 + 0.45 * Math.sin(t * 2.2) + pulse * 0.7;
      accentLight.intensity = 3.2 + pulse * 2.2;
      for (const l of activeLedBars) {
        l.mat.emissiveIntensity = 0.5 + (0.5 + 0.5 * Math.sin(t * 3.4 + l.idx * 0.9)) * 1.4;
      }
    },
  };
}
