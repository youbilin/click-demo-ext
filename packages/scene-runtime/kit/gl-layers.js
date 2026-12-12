/**
 * ClickVideo Motion Kit — Deterministic Three.js Generative Layers & 3D Studio Device Rig.
 * Includes SwiftShader-friendly offscreen resolution scaling via `resolveRenderQuality(context)`
 * and graceful 2D fallback when WebGL is unavailable.
 */

import * as THREE from 'three';
import { clamp, clamp01, lerp, seededRandom, smoothstep } from './choreo.js';

/**
 * Computes safe offscreen WebGL render scale so 1080p60 SwiftShader renders stay fast (<18ms/frame)
 * while 2D typography stays crisp at 1.0x native resolution.
 */
export function resolveRenderQuality(context = {}) {
  const width = Number(context.width) || 1920;
  const height = Number(context.height) || 1080;
  const gpu = Boolean(context.gpuAccelerated);
  const tier = context.renderTier || 'master';
  if (gpu) {
    return { scale: tier === 'preview' ? 0.75 : 1.0, antialias: true, particleBudget: 6000 };
  }
  const pixels = width * height;
  if (tier === 'preview' || tier === 'draft') {
    return { scale: 0.55, antialias: false, particleBudget: 2400 };
  }
  if (pixels >= 1920 * 1080) {
    return { scale: 0.65, antialias: false, particleBudget: 3600 };
  }
  return { scale: 0.78, antialias: false, particleBudget: 4200 };
}

function createRendererSurface(width, height, quality) {
  const rw = Math.max(64, Math.round(width * quality.scale));
  const rh = Math.max(64, Math.round(height * quality.scale));
  const canvas = document.createElement('canvas');
  canvas.width = rw;
  canvas.height = rh;
  try {
    const renderer = new THREE.WebGLRenderer({
      canvas,
      alpha: true,
      antialias: quality.antialias,
      preserveDrawingBuffer: true,
      powerPreference: 'high-performance',
    });
    renderer.setPixelRatio(1);
    renderer.setSize(rw, rh, false);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    return { canvas, renderer, rw, rh, webgl: true };
  } catch {
    return { canvas, renderer: null, rw, rh, webgl: false };
  }
}

/* ------------------------- 1. Particle Terrain Layer ------------------------- */

export function createTerrainLayer({
  width = 1920,
  height = 1080,
  context = {},
  colorA = '#38bdf8',
  colorB = '#818cf8',
  bg = 'transparent',
  rows = 44,
  cols = 64,
} = {}) {
  const quality = resolveRenderQuality({ width, height, ...context });
  const surf = createRendererSurface(width, height, quality);
  if (!surf.webgl) {
    return {
      canvas: surf.canvas,
      render(timeMs) {
        const ctx = surf.canvas.getContext('2d');
        ctx.clearRect(0, 0, surf.rw, surf.rh);
        const g = ctx.createLinearGradient(0, 0, surf.rw, surf.rh);
        g.addColorStop(0, colorA);
        g.addColorStop(1, colorB);
        ctx.fillStyle = g;
        ctx.globalAlpha = 0.14 + 0.04 * Math.sin((timeMs || 0) / 900);
        ctx.fillRect(0, 0, surf.rw, surf.rh);
      },
      dispose() {},
    };
  }

  const scene = new THREE.Scene();
  if (bg !== 'transparent') scene.background = new THREE.Color(bg);
  const camera = new THREE.PerspectiveCamera(48, surf.rw / surf.rh, 0.1, 100);
  camera.position.set(0, 4.2, 8.6);
  camera.lookAt(0, -0.4, 0);

  const count = rows * cols;
  const positions = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);
  const baseXZ = new Float32Array(count * 2);
  const cA = new THREE.Color(colorA);
  const cB = new THREE.Color(colorB);
  const tmp = new THREE.Color();

  let idx = 0;
  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      const u = c / (cols - 1) - 0.5;
      const v = r / (rows - 1) - 0.5;
      baseXZ[idx * 2] = u * 18;
      baseXZ[idx * 2 + 1] = v * 14;
      positions[idx * 3] = baseXZ[idx * 2];
      positions[idx * 3 + 1] = 0;
      positions[idx * 3 + 2] = baseXZ[idx * 2 + 1];
      tmp.copy(cA).lerp(cB, clamp01((u + 0.5) * 0.65 + (v + 0.5) * 0.35));
      colors[idx * 3] = tmp.r;
      colors[idx * 3 + 1] = tmp.g;
      colors[idx * 3 + 2] = tmp.b;
      idx += 1;
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  const mat = new THREE.PointsMaterial({
    size: 0.085,
    vertexColors: true,
    transparent: true,
    opacity: 0.78,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const points = new THREE.Points(geom, mat);
  scene.add(points);

  return {
    canvas: surf.canvas,
    render(timeMs = 0, state = {}) {
      const t = (Number(timeMs) || 0) / 1000;
      const boost = 1 + clamp01(state.audioEnergy || 0) * 0.35;
      const posAttr = geom.attributes.position;
      for (let i = 0; i < count; i += 1) {
        const x = baseXZ[i * 2];
        const z = baseXZ[i * 2 + 1];
        const y = (Math.sin(x * 0.52 + t * 0.95) * Math.cos(z * 0.48 - t * 0.7) * 0.85
          + Math.sin((x + z) * 0.34 + t * 1.2) * 0.35) * boost;
        posAttr.array[i * 3 + 1] = y;
      }
      posAttr.needsUpdate = true;
      camera.position.x = Math.sin(t * 0.22) * 0.9;
      camera.position.y = 4.1 + Math.cos(t * 0.18) * 0.25;
      camera.lookAt(0, -0.35, -1.2);
      surf.renderer.render(scene, camera);
    },
    dispose() {
      geom.dispose();
      mat.dispose();
      surf.renderer.dispose();
    },
  };
}

/* --------------------- 2. Domain-Warped Liquid Shader Layer --------------------- */

export function createLiquidLayer({
  width = 1920,
  height = 1080,
  context = {},
  colorA = '#0f172a',
  colorB = '#38bdf8',
  colorC = '#a855f7',
} = {}) {
  const quality = resolveRenderQuality({ width, height, ...context });
  const surf = createRendererSurface(width, height, quality);
  if (!surf.webgl) {
    return {
      canvas: surf.canvas,
      render(timeMs) {
        const ctx = surf.canvas.getContext('2d');
        const g = ctx.createLinearGradient(0, 0, surf.rw, surf.rh);
        g.addColorStop(0, colorA);
        g.addColorStop(0.5 + 0.12 * Math.sin((timeMs || 0) / 1200), colorB);
        g.addColorStop(1, colorC);
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, surf.rw, surf.rh);
      },
      dispose() {},
    };
  }

  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const uniforms = {
    uTime: { value: 0 },
    uEnergy: { value: 0 },
    uRes: { value: new THREE.Vector2(surf.rw, surf.rh) },
    uColorA: { value: new THREE.Color(colorA) },
    uColorB: { value: new THREE.Color(colorB) },
    uColorC: { value: new THREE.Color(colorC) },
  };
  const mat = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: `varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
    fragmentShader: `
      precision mediump float;
      varying vec2 vUv;
      uniform float uTime;
      uniform float uEnergy;
      uniform vec3 uColorA;
      uniform vec3 uColorB;
      uniform vec3 uColorC;
      float wave(vec2 p, float t) {
        return sin(p.x * 2.4 + t * 0.9) * cos(p.y * 2.1 - t * 0.7)
             + 0.5 * sin((p.x + p.y) * 3.8 - t * 1.2)
             + 0.25 * cos((p.x - p.y) * 5.2 + t * 0.8);
      }
      void main() {
        vec2 uv = vUv * 2.0 - 1.0;
        float t = uTime * 0.75;
        vec2 q = vec2(wave(uv + vec2(0.0, 0.0), t), wave(uv + vec2(1.7, 2.3), t * 0.85));
        float f = wave(uv + q * (0.55 + uEnergy * 0.18), t * 0.6);
        float m1 = smoothstep(-1.1, 1.1, f);
        float m2 = smoothstep(-0.6, 1.2, q.x * 0.6 + q.y * 0.4);
        vec3 col = mix(uColorA, uColorB, m1);
        col = mix(col, uColorC, m2 * 0.62);
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  const geom = new THREE.PlaneGeometry(2, 2);
  scene.add(new THREE.Mesh(geom, mat));

  return {
    canvas: surf.canvas,
    render(timeMs = 0, state = {}) {
      uniforms.uTime.value = (Number(timeMs) || 0) / 1000;
      uniforms.uEnergy.value = clamp01(state.audioEnergy || 0);
      surf.renderer.render(scene, camera);
    },
    dispose() {
      geom.dispose();
      mat.dispose();
      surf.renderer.dispose();
    },
  };
}

/* ----------------------- 3. Chrome / Glass Torus Knot Layer ----------------------- */

export function createChromeKnotLayer({
  width = 1920,
  height = 1080,
  context = {},
  color = '#7dd3fc',
  accent = '#a78bfa',
} = {}) {
  const quality = resolveRenderQuality({ width, height, ...context });
  const surf = createRendererSurface(width, height, quality);
  if (!surf.webgl) {
    return { canvas: surf.canvas, render() {}, dispose() {} };
  }

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(40, surf.rw / surf.rh, 0.1, 100);
  camera.position.set(0, 0.4, 5.2);

  const keyLight = new THREE.DirectionalLight('#ffffff', 2.4);
  keyLight.position.set(4, 5, 4);
  const rimLight = new THREE.DirectionalLight(accent, 1.8);
  rimLight.position.set(-4, -2, -3);
  const fillLight = new THREE.AmbientLight('#c7d2fe', 0.9);
  scene.add(keyLight, rimLight, fillLight);

  const geom = new THREE.TorusKnotGeometry(1.15, 0.34, 96, 20);
  const mat = new THREE.MeshStandardMaterial({
    color,
    metalness: 0.78,
    roughness: 0.18,
    emissive: accent,
    emissiveIntensity: 0.14,
  });
  const mesh = new THREE.Mesh(geom, mat);
  scene.add(mesh);

  return {
    canvas: surf.canvas,
    render(timeMs = 0, state = {}) {
      const t = (Number(timeMs) || 0) / 1000;
      const pulse = 1 + clamp01(state.audioPeak || state.audioEnergy || 0) * 0.04;
      mesh.rotation.x = t * 0.42;
      mesh.rotation.y = t * 0.65;
      mesh.scale.setScalar(pulse);
      surf.renderer.render(scene, camera);
    },
    dispose() {
      geom.dispose();
      mat.dispose();
      surf.renderer.dispose();
    },
  };
}

/* --------------------- 4. Particle Cloud Layer with 2D Projection --------------------- */

export function createParticleCloudLayer({
  width = 1920,
  height = 1080,
  context = {},
  count,
  seed = 2026,
  colorA = '#38bdf8',
  colorB = '#f472b6',
  targetFn = null,
} = {}) {
  const quality = resolveRenderQuality({ width, height, ...context });
  const total = Math.min(8000, Math.max(200, Math.round(count || quality.particleBudget)));
  const surf = createRendererSurface(width, height, quality);

  const startPos = new Float32Array(total * 3);
  const endPos = new Float32Array(total * 3);
  for (let i = 0; i < total; i += 1) {
    const theta = seededRandom(seed, i * 3) * Math.PI * 2;
    const phi = Math.acos(2 * seededRandom(seed, i * 3 + 1) - 1);
    const rad = 2.6 + seededRandom(seed, i * 3 + 2) * 2.2;
    startPos[i * 3] = rad * Math.sin(phi) * Math.cos(theta);
    startPos[i * 3 + 1] = rad * Math.sin(phi) * Math.sin(theta);
    startPos[i * 3 + 2] = rad * Math.cos(phi);

    if (typeof targetFn === 'function') {
      const pt = targetFn(i, total, seededRandom);
      endPos[i * 3] = pt.x;
      endPos[i * 3 + 1] = pt.y;
      endPos[i * 3 + 2] = pt.z;
    } else {
      // Default: 3 organized semantic clusters
      const cluster = i % 3;
      const cx = (cluster - 1) * 1.9;
      const cy = cluster === 1 ? 0.55 : -0.35;
      const cz = (cluster === 1 ? 0.4 : -0.3);
      const r2 = 0.25 + seededRandom(seed + 9, i * 3) * 0.72;
      const a2 = seededRandom(seed + 9, i * 3 + 1) * Math.PI * 2;
      const b2 = Math.acos(2 * seededRandom(seed + 9, i * 3 + 2) - 1);
      endPos[i * 3] = cx + r2 * Math.sin(b2) * Math.cos(a2);
      endPos[i * 3 + 1] = cy + r2 * Math.sin(b2) * Math.sin(a2);
      endPos[i * 3 + 2] = cz + r2 * Math.cos(b2);
    }
  }

  const camera = new THREE.PerspectiveCamera(45, width / height, 0.1, 100);
  camera.position.set(0, 0.3, 6.2);
  camera.lookAt(0, 0, 0);

  let scene = null;
  let geom = null;
  let mat = null;
  let points = null;

  if (surf.webgl) {
    scene = new THREE.Scene();
    const positions = new Float32Array(total * 3);
    const colors = new Float32Array(total * 3);
    const cA = new THREE.Color(colorA);
    const cB = new THREE.Color(colorB);
    const tmp = new THREE.Color();
    for (let i = 0; i < total; i += 1) {
      positions[i * 3] = startPos[i * 3];
      positions[i * 3 + 1] = startPos[i * 3 + 1];
      positions[i * 3 + 2] = startPos[i * 3 + 2];
      tmp.copy(cA).lerp(cB, i / total);
      colors[i * 3] = tmp.r;
      colors[i * 3 + 1] = tmp.g;
      colors[i * 3 + 2] = tmp.b;
    }
    geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    mat = new THREE.PointsMaterial({
      size: 0.055,
      vertexColors: true,
      transparent: true,
      opacity: 0.88,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    points = new THREE.Points(geom, mat);
    scene.add(points);
  }

  function particleCoord(i, morph, tSec) {
    const idx = Math.max(0, Math.min(total - 1, i | 0));
    const m = smoothstep(clamp01(morph));
    const drift = Math.sin(tSec * 1.1 + idx * 0.17) * 0.06;
    const x = lerp(startPos[idx * 3], endPos[idx * 3], m);
    const y = lerp(startPos[idx * 3 + 1], endPos[idx * 3 + 1], m) + drift;
    const z = lerp(startPos[idx * 3 + 2], endPos[idx * 3 + 2], m);
    const rotY = tSec * 0.25;
    const cos = Math.cos(rotY);
    const sin = Math.sin(rotY);
    return { x: x * cos + z * sin, y, z: -x * sin + z * cos };
  }

  return {
    canvas: surf.canvas,
    count: total,
    render(timeMs = 0, { morph = 0.5 } = {}) {
      const tSec = (Number(timeMs) || 0) / 1000;
      if (surf.webgl && geom) {
        const arr = geom.attributes.position.array;
        const m = smoothstep(clamp01(morph));
        for (let i = 0; i < total; i += 1) {
          const drift = Math.sin(tSec * 1.1 + i * 0.17) * 0.06;
          arr[i * 3] = lerp(startPos[i * 3], endPos[i * 3], m);
          arr[i * 3 + 1] = lerp(startPos[i * 3 + 1], endPos[i * 3 + 1], m) + drift;
          arr[i * 3 + 2] = lerp(startPos[i * 3 + 2], endPos[i * 3 + 2], m);
        }
        geom.attributes.position.needsUpdate = true;
        points.rotation.y = tSec * 0.25;
        surf.renderer.render(scene, camera);
      }
    },
    /** Projects particle `i` at `(timeMs, morph)` to 2D stage pixel coordinates `{ x, y, visible }`. */
    project(i, timeMs = 0, morph = 0.5) {
      const p = particleCoord(i, morph, (Number(timeMs) || 0) / 1000);
      const v = new THREE.Vector3(p.x, p.y, p.z).project(camera);
      return {
        x: ((v.x + 1) / 2) * width,
        y: ((-v.y + 1) / 2) * height,
        z: v.z,
        visible: v.z >= -1 && v.z <= 1,
      };
    },
    dispose() {
      geom?.dispose();
      mat?.dispose();
      surf.renderer?.dispose();
    },
  };
}

/* --------------------- 5. Studio-Grade 3D Device Rig --------------------- */

function roundedRectShape(w, h, r) {
  const s = new THREE.Shape();
  const x = -w / 2;
  const y = -h / 2;
  const rr = Math.min(r, w / 2, h / 2);
  s.moveTo(x + rr, y);
  s.lineTo(x + w - rr, y);
  s.quadraticCurveTo(x + w, y, x + w, y + rr);
  s.lineTo(x + w, y + h - rr);
  s.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  s.lineTo(x + rr, y + h);
  s.quadraticCurveTo(x, y + h, x, y + h - rr);
  s.lineTo(x, y + rr);
  s.quadraticCurveTo(x, y, x + rr, y);
  return s;
}

function buildSoftboxEnvMap(renderer) {
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envScene = new THREE.Scene();
  envScene.background = new THREE.Color('#0c1220');
  const panels = [
    { pos: [0, 6, 2], rot: [Math.PI / 2, 0, 0], size: [10, 4], color: '#ffffff' },
    { pos: [-6, 2, 4], rot: [0, Math.PI / 3, 0], size: [5, 5], color: '#7dd3fc' },
    { pos: [6, 1, -2], rot: [0, -Math.PI / 2.2, 0], size: [5, 4], color: '#c4b5fd' },
  ];
  for (const p of panels) {
    const m = new THREE.Mesh(
      new THREE.PlaneGeometry(p.size[0], p.size[1]),
      new THREE.MeshBasicMaterial({ color: p.color, side: THREE.DoubleSide }),
    );
    m.position.set(...p.pos);
    m.rotation.set(...p.rot);
    envScene.add(m);
  }
  const rt = pmrem.fromScene(envScene, 0.04);
  pmrem.dispose();
  return rt;
}

/**
 * Studio-grade 3D device stage: rounded extruded aluminum/titanium body, procedural PMREM softbox reflections,
 * screen sheen sweep, soft ground shadow, and deterministic orbit camera rig.
 */
export function createDevice3DRig({
  width = 1920,
  height = 1080,
  context = {},
  device = 'laptop',
  chassisColor = '#1f2937',
  accentColor = '#38bdf8',
  screenCanvas = null,
} = {}) {
  const quality = resolveRenderQuality({ width, height, ...context });
  const surf = createRendererSurface(width, height, quality);
  if (!surf.webgl) {
    return {
      canvas: surf.canvas,
      setScreenSource() {},
      render() {},
      getScreenBounds() { return { x: 0.18, y: 0.16, w: 0.64, h: 0.62, cx: 0.5, cy: 0.47 }; },
      dispose() {},
    };
  }

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(34, surf.rw / surf.rh, 0.1, 100);
  camera.position.set(0, 0.4, 6.2);

  const envRT = buildSoftboxEnvMap(surf.renderer);
  scene.environment = envRT.texture;

  const keyLight = new THREE.DirectionalLight('#ffffff', 2.2);
  keyLight.position.set(3.5, 5.2, 4.5);
  const rimLight = new THREE.DirectionalLight(accentColor, 1.4);
  rimLight.position.set(-4.0, 2.0, -3.5);
  scene.add(keyLight, rimLight, new THREE.AmbientLight('#e2e8f0', 0.65));

  const isPhone = device === 'phone';
  const bodyW = isPhone ? 1.72 : 3.65;
  const bodyH = isPhone ? 3.38 : 2.32;
  const bodyR = isPhone ? 0.24 : 0.14;
  const bodyDepth = isPhone ? 0.13 : 0.09;

  const rig = new THREE.Group();
  scene.add(rig);

  // Rounded extruded aluminum/titanium chassis
  const bodyGeom = new THREE.ExtrudeGeometry(roundedRectShape(bodyW, bodyH, bodyR), {
    depth: bodyDepth,
    bevelEnabled: true,
    bevelThickness: 0.025,
    bevelSize: 0.022,
    bevelSegments: 3,
  });
  bodyGeom.translate(0, 0, -bodyDepth / 2);
  const bodyMat = new THREE.MeshStandardMaterial({
    color: chassisColor,
    metalness: 0.85,
    roughness: 0.24,
  });
  const chassis = new THREE.Mesh(bodyGeom, bodyMat);
  rig.add(chassis);

  // Screen surface
  const scrW = bodyW - (isPhone ? 0.14 : 0.18);
  const scrH = bodyH - (isPhone ? 0.16 : 0.20);
  let screenTex = null;
  if (screenCanvas) {
    screenTex = new THREE.CanvasTexture(screenCanvas);
    screenTex.colorSpace = THREE.SRGBColorSpace;
  }
  const screenMat = new THREE.MeshStandardMaterial({
    color: screenTex ? '#ffffff' : '#0b1222',
    map: screenTex,
    roughness: 0.15,
    metalness: 0.08,
    emissive: screenTex ? '#090d16' : accentColor,
    emissiveIntensity: screenTex ? 0.12 : 0.18,
  });
  const screenMesh = new THREE.Mesh(new THREE.PlaneGeometry(scrW, scrH), screenMat);
  screenMesh.position.z = bodyDepth / 2 + 0.028;
  rig.add(screenMesh);

  // Subtle screen glass sheen overlay
  const sheenMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: { uSweep: { value: -0.5 } },
    vertexShader: `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: `
      precision mediump float;
      varying vec2 vUv;
      uniform float uSweep;
      void main() {
        float band = exp(-pow((vUv.x * 0.85 + vUv.y * 0.35 - uSweep) * 4.8, 2.0));
        gl_FragColor = vec4(1.0, 1.0, 1.0, band * 0.14);
      }
    `,
  });
  const sheenMesh = new THREE.Mesh(new THREE.PlaneGeometry(scrW, scrH), sheenMat);
  sheenMesh.position.z = bodyDepth / 2 + 0.032;
  rig.add(sheenMesh);

  // Laptop base deck
  let baseDeck = null;
  if (!isPhone) {
    const deckGeom = new THREE.ExtrudeGeometry(roundedRectShape(bodyW * 1.12, 0.08, 0.03), {
      depth: 1.55,
      bevelEnabled: true,
      bevelThickness: 0.015,
      bevelSize: 0.015,
      bevelSegments: 2,
    });
    deckGeom.translate(0, -bodyH / 2 - 0.06, -0.1);
    baseDeck = new THREE.Mesh(deckGeom, bodyMat);
    rig.add(baseDeck);
  }

  // Soft ground shadow plane
  const shadowCanvas = document.createElement('canvas');
  shadowCanvas.width = 128;
  shadowCanvas.height = 128;
  const sctx = shadowCanvas.getContext('2d');
  const sgrad = sctx.createRadialGradient(64, 64, 8, 64, 64, 60);
  sgrad.addColorStop(0, 'rgba(0,0,0,0.42)');
  sgrad.addColorStop(1, 'rgba(0,0,0,0)');
  sctx.fillStyle = sgrad;
  sctx.fillRect(0, 0, 128, 128);
  const shadowTex = new THREE.CanvasTexture(shadowCanvas);
  const shadowPlane = new THREE.Mesh(
    new THREE.PlaneGeometry(bodyW * 1.65, bodyW * 0.85),
    new THREE.MeshBasicMaterial({ map: shadowTex, transparent: true, depthWrite: false }),
  );
  shadowPlane.rotation.x = -Math.PI / 2;
  shadowPlane.position.y = -bodyH / 2 - 0.32;
  scene.add(shadowPlane);

  return {
    canvas: surf.canvas,
    setScreenSource(imageOrCanvas) {
      if (!imageOrCanvas) return;
      if (screenTex) screenTex.dispose();
      screenTex = new THREE.Texture(imageOrCanvas);
      screenTex.colorSpace = THREE.SRGBColorSpace;
      screenTex.needsUpdate = true;
      screenMat.map = screenTex;
      screenMat.color.set('#ffffff');
      screenMat.needsUpdate = true;
    },
    render(timeMs = 0, {
      orbitYaw = 0,
      orbitPitch = 0.08,
      zoom = 1,
      floatAmp = 0.05,
    } = {}) {
      const t = (Number(timeMs) || 0) / 1000;
      rig.rotation.y = orbitYaw;
      rig.rotation.x = orbitPitch;
      rig.position.y = Math.sin(t * 1.6) * floatAmp;
      camera.position.z = clamp(6.0 / Math.max(0.4, zoom), 2.8, 10.5);
      camera.lookAt(0, 0, 0);
      sheenMat.uniforms.uSweep.value = ((t * 0.28) % 1.8) - 0.35;
      surf.renderer.render(scene, camera);
    },
    getScreenBounds() {
      const corners = [
        new THREE.Vector3(-scrW / 2, -scrH / 2, bodyDepth / 2 + 0.03),
        new THREE.Vector3(scrW / 2, -scrH / 2, bodyDepth / 2 + 0.03),
        new THREE.Vector3(scrW / 2, scrH / 2, bodyDepth / 2 + 0.03),
        new THREE.Vector3(-scrW / 2, scrH / 2, bodyDepth / 2 + 0.03),
      ];
      rig.updateMatrixWorld(true);
      let minX = 1;
      let minY = 1;
      let maxX = 0;
      let maxY = 0;
      for (const c of corners) {
        c.applyMatrix4(rig.matrixWorld).project(camera);
        const nx = clamp01((c.x + 1) / 2);
        const ny = clamp01((-c.y + 1) / 2);
        minX = Math.min(minX, nx);
        minY = Math.min(minY, ny);
        maxX = Math.max(maxX, nx);
        maxY = Math.max(maxY, ny);
      }
      return {
        x: minX,
        y: minY,
        w: Math.max(0.05, maxX - minX),
        h: Math.max(0.05, maxY - minY),
        cx: (minX + maxX) / 2,
        cy: (minY + maxY) / 2,
        kind: 'screen',
      };
    },
    dispose() {
      bodyGeom.dispose();
      bodyMat.dispose();
      screenMesh.geometry.dispose();
      screenMat.dispose();
      sheenMesh.geometry.dispose();
      sheenMat.dispose();
      baseDeck?.geometry?.dispose();
      shadowPlane.geometry.dispose();
      shadowPlane.material.dispose();
      shadowTex.dispose();
      screenTex?.dispose();
      envRT.dispose();
      surf.renderer.dispose();
    },
  };
}
