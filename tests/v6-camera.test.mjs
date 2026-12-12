import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createCamera2D } from '../packages/scene-runtime/kit/camera2d.js';
import { createLabels } from '../packages/scene-runtime/kit/labels.js';

const base = { viewport:[400,200], world:[800,600] };
test('camera replays cue, interrupt, zoom, pan, and follow from absolute time', () => {
  const cam = createCamera2D({ ...base, cues:{ start:200 }, resolve:(id,t) => [200+t/10,300], keyframes:[
    {op:'hold',zoom:1},{op:'flyTo',cue:'start',center:[600,300],durationMs:1000},
    {op:'pushIn',factor:2,at:700,durationMs:300},{op:'pan',to:[0,0],at:1100},
    {op:'follow',target:'route.head',at:1500,lagMs:100,lookahead:20},
  ] });
  const late = cam.at(1900);
  assert.deepEqual(cam.at(700), {center:[500,300],zoom:1});
  assert.deepEqual(cam.at(1100), {center:[100,50],zoom:2});
  assert.deepEqual(cam.at(1900),late);
  assert.ok(late.center[0] > 382 && late.center[0] < 392);
  assert.throws(() => createCamera2D({...base,keyframes:[{op:'hold',cue:'missing'}]}),/cue/);
});
test('frame targets fit and invalid timeline parameters fail explicitly', () => {
  const cam = createCamera2D({ ...base, keyframes:[{op:'frame',targets:[[300,250],[500,350]],padding:20}] });
  assert.deepEqual(cam.at(0),{ center:[400,300],zoom:1.6 });
  for (const bad of [{op:'pan'},{op:'hold',zoom:0},{op:'tilt'},{op:'hold',at:-2}]) {
    assert.throws(() => createCamera2D({...base,keyframes:[bad]}));
  }
});
test('label priority, collision reporting, HUD and subtitle exclusion survive reverse seek', () => {
  const { createCanvas } = createRequire(new URL('../packages/engine/package.json',import.meta.url))('@napi-rs/canvas');
  const ctx = createCanvas(400,200).getContext('2d'), labels = createLabels(ctx);
  labels.obstacle({x:0,y:0,w:400,h:40});
  for (let i=0;i<20;i++) labels.add({id:'p'+i,text:'River',anchor:[200,100]});
  labels.add({id:'first',kind:'event',text:'Event',anchor:[200,100]});
  const view = {center:[200,100],zoom:1}, rows = labels.layout(view);
  assert.equal(rows[0].id,'first');
  assert.ok(rows[0].visible && labels.report().length);
  const boxes = rows.filter(r => r.visible).map(r => r.box);
  for (const [i,a] of boxes.entries()) {
    assert.ok(a.y >= 40 && a.y+a.h <= 164);
    for (const b of boxes.slice(0,i)) assert.ok(a.x+a.w<=b.x || b.x+b.w<=a.x || a.y+a.h<=b.y || b.y+b.h<=a.y);
  }
  labels.layout({center:[900,900],zoom:2});
  assert.deepEqual(labels.layout(view),rows);
  labels.draw();
});
