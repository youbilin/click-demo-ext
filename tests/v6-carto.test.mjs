import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProjection, createRoute, loadGeoPack } from '../packages/scene-runtime/kit/carto.js';
import { clipLine } from '../scripts/geo/build-geo-pack.mjs';
import { createProject } from '../packages/core/model.js';
import { writeProject } from '../packages/engine/workspace.mjs';
import { addCodeSceneChecked } from '../packages/engine/scenes.mjs';
import { chromiumPath } from '../packages/engine/browser.mjs';

const root = new URL('../packages/visual-skills/geo/southwest-china/', import.meta.url);
const pack = JSON.parse(readFileSync(new URL('pack.json',root)));
test('pack integrity, crossing segments and projection round trip for every shipped vertex', async () => {
  const data = readFileSync(new URL('rivers.geojson',root));
  assert.equal(createHash('sha256').update(data).digest('hex'), pack.layers.rivers.sha256);
  assert.deepEqual(clipLine([[-1,1],[4,1],[4,2],[-1,2]], [0,0,3,3]), [[[0,1],[3,1]],[[3,2],[0,2]]]);
  const proj = createProjection(pack), { features } = JSON.parse(data);
  assert.equal(features.length,13);
  for (const name of ['Wu','Jinsha','Chang Jiang']) assert.ok(features.some(f => f.properties.name === name));
  for (const f of features) for (const line of f.geometry.coordinates) for (const p of line) {
    const screen = proj.toWorld(p), q = proj.toLonLat(screen);
    assert.ok(screen.every((v,i) => v >= -1e-6 && v <= pack.worldSize[i]+1e-6));
    assert.ok(Math.hypot(p[0]-q[0],p[1]-q[1]) < 1e-9);
  }
  await assert.rejects(loadGeoPack('other'), /Unknown/);
});

test('route length, duplicate points, clamping and arbitrary seek order', () => {
  const resolve = id => ({ a:[0,0], b:[1,0], c:[10,0] })[id];
  const route = createRoute({ waypoints: ['a','b','b','c'], resolve });
  assert.deepEqual(route.pointAt(2),[10,0]);
  assert.deepEqual(route.pointAt(-1),[0,0]);
  assert.deepEqual(route.pointAt(0.5),[5,0]);
  assert.throws(() => createRoute({ waypoints:['a','a'], resolve }), /distinct/);
});

let browser = false;
try { browser = Boolean(chromiumPath()); } catch {}
test('sandbox imports offline map and reverse-seeks a moving route', { skip: !browser }, async t => {
  const dir = mkdtempSync(join(tmpdir(),'cv-carto-'));
  t.after(() => rmSync(dir,{ recursive:true, force:true }));
  writeProject(dir,createProject({ title:'Carto' }));
  const source = `<canvas width=960 height=540></canvas><script type=module>
    import { loadGeoPack, createCartoStage } from 'cv/carto';
    import { createCamera2D } from 'cv/camera2d';
    import { createLabels } from 'cv/labels';
    let stage, camera, labels;
    window.__CLICKVIDEO_SCENE__ = {
      async init(){
        const pack = await loadGeoPack('southwest-china');
        stage = createCartoStage(document.querySelector('canvas'), {pack});
        stage.addRoute({id:'demo',durationMs:2000,width:24,waypoints:[{via:[103,26]},{via:[108,29]}]});
        camera = createCamera2D({viewport:[960,540],world:stage.worldSize,resolve:stage.resolveTarget,
          keyframes:[{op:'follow',target:'demo.head',zoom:0.48,lagMs:140}]});
        labels = createLabels(document.querySelector('canvas').getContext('2d'));
        labels.add({id:'start',text:'Start',anchor:stage.resolveTarget('demo.head',0)});
      },
      seek(t){ const view = camera.at(t); stage.render(view,t); labels.layout(view); labels.draw(); },destroy(){}
    };</script>`;
  const result = await addCodeSceneChecked(dir,{ source, durationMs:2000 });
  assert.ok(!result.images[0].bytes.equals(result.images[2].bytes));
});
