/**
 * ClickVideo v5 Standardized `.glb` 3D Model Loader (`cv/models-3d`).
 *
 * Loads binary glTF 2.0 (.glb) assets offline through Three.js GLTFLoader, automatically:
 * - Normalizes arbitrary model scale to `targetHeight`
 * - Centers X/Z and rests the bottom bounding box flush on `y = 0`
 * - Enables soft shadows & calibrated RoomEnvironment IBL reflections
 * - Optionally binds a dynamic CanvasTexture onto `screenMaterialName` (toneMapped: false to prevent Bloom blowout!)
 */

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons';

const loader = new GLTFLoader();

function resolveModelUrl(src, context = {}) {
  if (!src) throw new Error('Model source is required.');
  if (/^(?:data:|blob:|https?:)/.test(src)) return src;
  if (src.startsWith('models-3d/')) {
    const base = String(context.assetsBaseUrl || '').replace(/asset\/.*$/, '');
    if (base) return `${base}${src}`;
  }
  return context.assetsBaseUrl ? new URL(src, context.assetsBaseUrl).href : src;
}

export async function loadModel3D(src, {
  context = {},
  targetHeight = 3.2,
  centerXZ = true,
  restOnFloor = true,
  envMapIntensity = 0.95,
  screenMaterialName = null,
  screenCanvas = null,
} = {}) {
  const url = resolveModelUrl(src, context);
  const gltf = await new Promise((resolve, reject) => {
    loader.load(url, resolve, undefined, reject);
  });

  const root = new THREE.Group();
  const model = gltf.scene || gltf.scenes?.[0];
  if (!model) throw new Error('GLB file contains no scene.');
  root.add(model);

  // Measure raw bounds and normalize to targetHeight resting cleanly on y = 0
  const rawBox = new THREE.Box3().setFromObject(model);
  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  rawBox.getSize(size);
  rawBox.getCenter(center);

  const maxH = Math.max(1e-4, size.y || Math.max(size.x, size.z));
  const scale = Number(targetHeight) > 0 ? Number(targetHeight) / maxH : 1;
  model.scale.multiplyScalar(scale);

  const scaledBox = new THREE.Box3().setFromObject(model);
  const scaledCenter = new THREE.Vector3();
  scaledBox.getCenter(scaledCenter);
  if (centerXZ) {
    model.position.x -= scaledCenter.x;
    model.position.z -= scaledCenter.z;
  }
  if (restOnFloor) {
    model.position.y -= scaledBox.min.y;
  }

  let screenTex = null;
  if (screenCanvas) {
    screenTex = new THREE.CanvasTexture(screenCanvas);
    screenTex.colorSpace = THREE.SRGBColorSpace;
    screenTex.flipY = false;
  }

  model.traverse((obj) => {
    if (!obj.isMesh) return;
    obj.castShadow = true;
    obj.receiveShadow = true;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (let i = 0; i < mats.length; i += 1) {
      const m = mats[i];
      if (!m) continue;
      if ('envMapIntensity' in m) m.envMapIntensity = envMapIntensity;
      if (screenMaterialName && screenTex && m.name === screenMaterialName) {
        const scrMat = new THREE.MeshBasicMaterial({ map: screenTex, color: '#E2E6EC', toneMapped: false });
        if (Array.isArray(obj.material)) obj.material[i] = scrMat;
        else obj.material = scrMat;
      }
    }
  });

  return {
    group: root,
    gltf,
    animations: gltf.animations || [],
    screenTex,
    updateScreen() {
      if (screenTex) screenTex.needsUpdate = true;
    },
  };
}
