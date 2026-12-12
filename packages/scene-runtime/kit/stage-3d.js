/**
 * ClickVideo v4.5 Cinema 3D Director Stage (`cv/stage-3d`).
 *
 * Full PBR Three.js studio pipeline with RoomEnvironment IBL reflections, ACES Filmic tone mapping,
 * soft contact shadows, calibrated UnrealBloomPass post-processing, multi-act CameraDirector,
 * and 3D-to-2D projected editorial callout labels.
 */

import * as THREE from 'three';
import {
  EffectComposer,
  OutputPass,
  RenderPass,
  RoomEnvironment,
  UnrealBloomPass,
} from 'three/addons';
import { clamp, clamp01, easeInOutQuart, easeOutCubic, lerp, smoothstep } from './choreo.js';

export const STAGE_3D_THEMES = Object.freeze({
  'studio-dark': {
    bg: '#0C111C',
    fog: '#0C111C',
    fogDensity: 0.018,
    floorColor: '#111827',
    gridColorA: '#263654',
    gridColorB: '#182338',
    keyColor: '#FFF5E6',
    keyIntensity: 2.6,
    rimColor: '#60D4FA',
    rimIntensity: 1.5,
    fillColor: '#A5B4FC',
    fillIntensity: 0.75,
    exposure: 1.05,
    bloomStrength: 0.34,
    bloomThreshold: 1.08,
    bloomRadius: 0.45,
    labelBg: 'rgba(13, 19, 32, 0.86)',
    labelBorder: 'rgba(96, 212, 250, 0.45)',
    labelInk: '#F8FAFC',
    labelSub: '#94A3B8',
    labelAccent: '#60D4FA',
  },
  'studio-light': {
    bg: '#ECEAE4',
    fog: '#ECEAE4',
    fogDensity: 0.013,
    floorColor: '#E5E2DA',
    gridColorA: '#C7C2B6',
    gridColorB: '#D8D4CA',
    keyColor: '#FFFDF8',
    keyIntensity: 2.4,
    rimColor: '#93C5FD',
    rimIntensity: 1.1,
    fillColor: '#FDE68A',
    fillIntensity: 0.65,
    exposure: 1.05,
    bloomStrength: 0.22,
    bloomThreshold: 0.90,
    bloomRadius: 0.42,
    labelBg: 'rgba(252, 250, 245, 0.92)',
    labelBorder: 'rgba(30, 86, 73, 0.35)',
    labelInk: '#18201C',
    labelSub: '#5A635D',
    labelAccent: '#1E5649',
  },
  'cyber-deep': {
    bg: '#060A14',
    fog: '#060A14',
    fogDensity: 0.020,
    floorColor: '#0A1020',
    gridColorA: '#1E3A5F',
    gridColorB: '#11223B',
    keyColor: '#E0F2FE',
    keyIntensity: 2.4,
    rimColor: '#38BDF8',
    rimIntensity: 2.1,
    fillColor: '#A855F7',
    fillIntensity: 0.85,
    exposure: 1.16,
    bloomStrength: 0.48,
    bloomThreshold: 0.78,
    bloomRadius: 0.58,
    labelBg: 'rgba(8, 14, 28, 0.88)',
    labelBorder: 'rgba(56, 189, 248, 0.55)',
    labelInk: '#F0F9FF',
    labelSub: '#93C5FD',
    labelAccent: '#38BDF8',
  },
  'clay-warm': {
    bg: '#F4EFE6',
    fog: '#F4EFE6',
    fogDensity: 0.012,
    floorColor: '#EDE5D7',
    gridColorA: '#D1C4AD',
    gridColorB: '#E2D8C7',
    keyColor: '#FFF8EB',
    keyIntensity: 2.5,
    rimColor: '#F59E0B',
    rimIntensity: 1.0,
    fillColor: '#60A5FA',
    fillIntensity: 0.6,
    exposure: 1.06,
    bloomStrength: 0.20,
    bloomThreshold: 0.92,
    bloomRadius: 0.40,
    labelBg: 'rgba(255, 252, 245, 0.94)',
    labelBorder: 'rgba(200, 75, 49, 0.38)',
    labelInk: '#1F1B16',
    labelSub: '#6B6054',
    labelAccent: '#C84B31',
  },
});

/**
 * Mounts a full-bleed PBR Three.js Cinema Stage with studio IBL, soft shadows,
 * calibrated Bloom post-processing, and architectural ground plane.
 */
export function createCinemaStage3D(container, context = {}, options = {}) {
  const width = Math.max(320, Math.round(options.width || context.width || 1920));
  const height = Math.max(180, Math.round(options.height || context.height || 1080));
  const theme = { ...(STAGE_3D_THEMES[options.theme] || STAGE_3D_THEMES['studio-dark']), ...(options.palette || {}) };
  const gpu = context.gpuAccelerated !== false;
  const renderScale = options.renderScale ?? (gpu ? 1.0 : 0.72);
  const rw = Math.max(128, Math.round(width * renderScale));
  const rh = Math.max(128, Math.round(height * renderScale));

  const wrapper = document.createElement('div');
  wrapper.className = 'cv-stage3d-wrap';
  wrapper.style.cssText = 'position:relative;width:100%;height:100%;overflow:hidden;';

  const canvas = document.createElement('canvas');
  canvas.width = rw;
  canvas.height = rh;
  canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block;';
  wrapper.append(canvas);
  container.replaceChildren(wrapper);

  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    alpha: false,
    preserveDrawingBuffer: true,
    powerPreference: 'high-performance',
  });
  renderer.setPixelRatio(1);
  renderer.setSize(rw, rh, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = theme.exposure;
  renderer.shadowMap.enabled = options.shadows !== false;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(theme.bg);
  if (options.fog !== false) {
    scene.fog = new THREE.FogExp2(theme.fog, options.fogDensity ?? theme.fogDensity);
  }

  // Studio IBL environment for realistic brushed metal, glass & ceramic specular reflections
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environment = envTex;
  if ('environmentIntensity' in scene) scene.environmentIntensity = options.envIntensity ?? 0.85;
  pmrem.dispose();

  const camera = new THREE.PerspectiveCamera(options.fov || 38, width / height, 0.1, 220);
  camera.position.set(0, 6, 16);
  camera.lookAt(0, 0, 0);

  // 3-Point Cinema Lighting Rig
  const keyLight = new THREE.DirectionalLight(theme.keyColor, theme.keyIntensity);
  keyLight.position.set(10, 18, 12);
  if (options.shadows !== false) {
    keyLight.castShadow = true;
    const shadowRes = gpu ? 2048 : 1024;
    keyLight.shadow.mapSize.set(shadowRes, shadowRes);
    keyLight.shadow.camera.near = 1;
    keyLight.shadow.camera.far = 65;
    const d = options.shadowBounds || 22;
    keyLight.shadow.camera.left = -d;
    keyLight.shadow.camera.right = d;
    keyLight.shadow.camera.top = d;
    keyLight.shadow.camera.bottom = -d;
    keyLight.shadow.bias = -0.0005;
    keyLight.shadow.normalBias = 0.02;
  }
  const rimLight = new THREE.DirectionalLight(theme.rimColor, theme.rimIntensity);
  rimLight.position.set(-14, 9, -12);
  const fillLight = new THREE.HemisphereLight(theme.fillColor, theme.floorColor, theme.fillIntensity);
  scene.add(keyLight, rimLight, fillLight);

  // Seamless Architectural Studio Floor + Subtle Calibration Grid
  let floor = null;
  let grid = null;
  if (options.floor !== false) {
    const floorGeom = new THREE.PlaneGeometry(180, 180);
    const floorMat = new THREE.MeshStandardMaterial({
      color: theme.floorColor,
      roughness: 0.78,
      metalness: 0.08,
    });
    floor = new THREE.Mesh(floorGeom, floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = options.floorY ?? 0;
    floor.receiveShadow = true;
    scene.add(floor);

    if (options.grid !== false) {
      grid = new THREE.GridHelper(90, 45, theme.gridColorA, theme.gridColorB);
      grid.position.y = (options.floorY ?? 0) + 0.005;
      grid.material.transparent = true;
      grid.material.opacity = options.gridOpacity ?? 0.36;
      scene.add(grid);
    }
  }

  // Selective Bloom Post-Processing Pipeline
  let composer = null;
  let bloomPass = null;
  if (options.bloom !== false) {
    composer = new EffectComposer(renderer);
    composer.setSize(rw, rh);
    composer.addPass(new RenderPass(scene, camera));
    bloomPass = new UnrealBloomPass(
      new THREE.Vector2(rw, rh),
      options.bloomStrength ?? theme.bloomStrength,
      options.bloomRadius ?? theme.bloomRadius,
      options.bloomThreshold ?? theme.bloomThreshold,
    );
    composer.addPass(bloomPass);
    composer.addPass(new OutputPass());
  }

  // 2D Projected Editorial Label Overlay Layer
  const labels = createLabelLayer(wrapper, camera, width, height, theme);

  function render() {
    camera.updateMatrixWorld(true);
    if (composer) composer.render();
    else renderer.render(scene, camera);
  }

  function dispose() {
    labels.clear();
    scene.traverse((obj) => {
      if (obj.geometry) obj.geometry.dispose();
      if (obj.material) {
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of mats) {
          if (m.map) m.map.dispose();
          if (m.emissiveMap) m.emissiveMap.dispose();
          m.dispose();
        }
      }
    });
    envTex.dispose();
    composer?.dispose();
    renderer.dispose();
    wrapper.remove();
  }

  return {
    wrapper,
    canvas,
    renderer,
    scene,
    camera,
    keyLight,
    rimLight,
    fillLight,
    floor,
    grid,
    composer,
    bloomPass,
    theme,
    labels,
    width,
    height,
    render,
    dispose,
  };
}

/**
 * Multi-Act Continuous Cinema Camera Director.
 *
 * Each act defines:
 * {
 *   atMs: number,                      // Act start time (resolved from [cue:id] or timeline)
 *   pos: [x,y,z] | (u, tMs) => [x,y,z],
 *   lookAt: [x,y,z] | (u, tMs) => [x,y,z],
 *   fov?: number,
 *   transitionMs?: number,             // Smooth dolly transition duration into this act (default 950ms)
 *   breathe?: number,                  // Subtle cinematic camera micro-drift amplitude (default 0.08)
 * }
 */
export function createCameraDirector(camera, acts = []) {
  const sorted = [...acts].sort((a, b) => (a.atMs || 0) - (b.atMs || 0));
  const vPos = new THREE.Vector3();
  const vLook = new THREE.Vector3();
  const tmpA = new THREE.Vector3();
  const tmpB = new THREE.Vector3();

  function evalVec(spec, localU, timeMs, target) {
    const arr = typeof spec === 'function' ? spec(localU, timeMs) : spec;
    if (arr instanceof THREE.Vector3) return target.copy(arr);
    return target.set(Number(arr?.[0]) || 0, Number(arr?.[1]) || 0, Number(arr?.[2]) || 0);
  }

  return {
    seek(timeMs = 0) {
      if (!sorted.length) return;
      const t = Math.max(0, Number(timeMs) || 0);
      let idx = 0;
      for (let i = 0; i < sorted.length; i += 1) {
        if (t >= (sorted[i].atMs || 0)) idx = i;
      }
      const curr = sorted[idx];
      const prev = idx > 0 ? sorted[idx - 1] : null;
      const next = idx + 1 < sorted.length ? sorted[idx + 1] : null;
      const actStart = curr.atMs || 0;
      const actEnd = next ? next.atMs : actStart + 5000;
      const localU = clamp01((t - actStart) / Math.max(1, actEnd - actStart));

      evalVec(curr.pos, localU, t, vPos);
      evalVec(curr.lookAt, localU, t, vLook);
      let fov = curr.fov ?? 38;

      const trMs = curr.transitionMs ?? 950;
      if (prev && trMs > 0 && t - actStart < trMs) {
        const blend = easeInOutQuart(clamp01((t - actStart) / trMs));
        evalVec(prev.pos, 1, t, tmpA);
        evalVec(prev.lookAt, 1, t, tmpB);
        vPos.lerpVectors(tmpA, vPos, blend);
        vLook.lerpVectors(tmpB, vLook, blend);
        fov = lerp(prev.fov ?? 38, fov, blend);
      }

      // Gentle deterministic cinema breathing (organic dolly presence, zero twitching)
      const amp = curr.breathe ?? 0.06;
      if (amp > 0) {
        vPos.x += Math.sin(t / 2800) * amp;
        vPos.y += Math.cos(t / 3400) * amp * 0.65;
      }

      camera.position.copy(vPos);
      if (Math.abs(camera.fov - fov) > 0.01) {
        camera.fov = fov;
        camera.updateProjectionMatrix();
      }
      camera.lookAt(vLook);
    },
  };
}

/**
 * 3D-to-2D Projected Editorial Callout Overlay (pins crisp Songti/Kaiti cards onto 3D world points).
 */
export function createLabelLayer(parentEl, camera, width, height, theme) {
  const layer = document.createElement('div');
  layer.className = 'cv-3d-labels';
  layer.style.cssText = 'position:absolute;inset:0;pointer-events:none;z-index:8;overflow:hidden;';

  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('width', String(width));
  svg.setAttribute('height', String(height));
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  svg.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;';
  layer.append(svg);

  const cardsWrap = document.createElement('div');
  cardsWrap.style.cssText = 'position:absolute;inset:0;';
  layer.append(cardsWrap);
  parentEl.append(layer);

  const projVec = new THREE.Vector3();

  function projectPoint(worldPos) {
    if (Array.isArray(worldPos)) projVec.set(worldPos[0], worldPos[1], worldPos[2]);
    else projVec.copy(worldPos);
    projVec.project(camera);
    const visible = projVec.z >= -1 && projVec.z <= 1;
    return {
      x: ((projVec.x + 1) / 2) * width,
      y: ((-projVec.y + 1) / 2) * height,
      visible,
    };
  }

  return {
    projectPoint,
    /**
     * Renders a set of 3D-pinned callouts:
     * [{ worldPos: [x,y,z], title, sub?, offset?: [dx, dy], alpha?: 0..1, accent?: string }]
     */
    render(items = []) {
      svg.replaceChildren();
      cardsWrap.replaceChildren();
      const maxY = height * 0.78; // Respect bottom subtitle safe zone
      for (const item of items) {
        const alpha = clamp01(item.alpha ?? 1);
        if (alpha < 0.03) continue;
        const pt = projectPoint(item.worldPos);
        if (!pt.visible || pt.x < -80 || pt.x > width + 80 || pt.y < -80 || pt.y > height + 80) continue;

        const [ox, oy] = item.offset || [0, -72];
        const cx = clamp(pt.x + ox, 180, width - 180);
        const cy = clamp(pt.y + oy, 118, maxY);
        const accent = item.accent || theme.labelAccent || '#38BDF8';

        // Leader line & target anchor dot
        const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
        line.setAttribute('x1', pt.x.toFixed(1));
        line.setAttribute('y1', pt.y.toFixed(1));
        line.setAttribute('x2', cx.toFixed(1));
        line.setAttribute('y2', cy.toFixed(1));
        line.setAttribute('stroke', accent);
        line.setAttribute('stroke-width', '2');
        line.setAttribute('stroke-opacity', (alpha * 0.85).toFixed(3));
        svg.append(line);

        const dot = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
        dot.setAttribute('cx', pt.x.toFixed(1));
        dot.setAttribute('cy', pt.y.toFixed(1));
        dot.setAttribute('r', '5');
        dot.setAttribute('fill', accent);
        dot.setAttribute('fill-opacity', alpha.toFixed(3));
        svg.append(dot);

        // Editorial glass label card
        const card = document.createElement('div');
        card.style.cssText = [
          'position:absolute',
          `left:${(cx / width * 100).toFixed(3)}%`,
          `top:${(cy / height * 100).toFixed(3)}%`,
          'transform:translate(-50%,-100%)',
          `opacity:${alpha.toFixed(3)}`,
          `background:${theme.labelBg}`,
          `border:1.5px solid ${accent}`,
          `color:${theme.labelInk}`,
          'padding:10px 16px',
          'border-radius:10px',
          'box-shadow:0 12px 32px rgba(0,0,0,0.28)',
          'backdrop-filter:blur(10px)',
          'white-space:nowrap',
          'font-family:"Noto Serif SC","STSong","Inter",serif',
        ].join(';');
        const titleEl = document.createElement('div');
        titleEl.style.cssText = `font-size:${Math.round(width * 0.0135)}px;font-weight:700;letter-spacing:.02em;`;
        titleEl.textContent = item.title || '';
        card.append(titleEl);
        if (item.sub) {
          const subEl = document.createElement('div');
          subEl.style.cssText = `font-size:${Math.round(width * 0.0102)}px;color:${theme.labelSub};margin-top:3px;font-family:"IBM Plex Mono","Noto Sans SC",sans-serif;`;
          subEl.textContent = item.sub;
          card.append(subEl);
        }
        cardsWrap.append(card);
      }
    },
    clear() {
      svg.replaceChildren();
      cardsWrap.replaceChildren();
    },
  };
}
