import test from 'node:test';
import { createServer } from 'node:http';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { handleToolCall } from '../mcp/server.mjs';
import { createProject } from '../packages/core/model.js';
import { readProject, writeProject, atomicWrite, createCheckpoint, restoreCheckpoint } from '../packages/engine/workspace.mjs';
import { initProduction, gateStatus, approveGate, submitGateArtifact, checkRender } from '../packages/engine/production.mjs';
import { setScriptBlocks } from '../packages/engine/editing.mjs';
import { addCodeSceneChecked, prepareCodeScene } from '../packages/engine/scenes.mjs';
import { renderVideo, renderSceneKeyframes } from '../packages/engine/render/stage-composer.mjs';
import { detectMediaBinaries, runMediaCommand } from '../packages/engine/render/media.mjs';
import { chromiumPath } from '../packages/engine/browser.mjs';

const brief = { topic: 'Demo', audience: 'general-public', durationTargetSec: 3, mustInclude: ['demo'], keyQuestion: 'What are the three steps?', visualMode: 'illustration' };
const fact = { id: 'f.demo', claim: 'A demo with 3 steps', confidence: 'medium', sources: [{ title: 'Demo manual', publisher: 'Example', url: 'https://example.test/manual' }] };
const shots = ['establishing','medium','close'].map((shotSize, i) => ({
  id: 's' + i, blockId: 'b' + i, shotSize, durationMs: 1000, camera: [{ op: 'pan', at: 0, cue: 'start' }],
}));
const blocks = shots.map(s => ({ id: s.blockId, text: '[cue:start] A demo in 3 steps.', factRefs: [fact.id] }));
const source = '<script>window.__CLICKVIDEO_SCENE__={init(props){document.body.textContent=props.shot.id;document.body.style.background="#fff"},seek(){},destroy(){}}</script>';
const submit = (dir, gate, artifact = {}) => submitGateArtifact(dir, { gate, artifact });
const approve = (dir, gate, extras = {}) => approveGate(dir, { gate, confirmed: true, note: 'test approval', expectedRevision: readProject(dir).project.revision, ...extras });
function workspace(t) {
  const dir = mkdtempSync(join(tmpdir(), 'cv-production-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
async function storyboard(dir, mode = 'strict') {
  initProduction(dir, { mode });
  assert.ok((await submit(dir, 'G0', brief)).ok);
  approve(dir, 'G0');
  assert.ok((await submit(dir, 'G1', { facts: [fact] })).ok);
  setScriptBlocks(dir, { blocks });
  assert.ok((await submit(dir, 'G2')).ok);
  approve(dir, 'G2');
  const r = await submit(dir, 'G3', { shots });
  assert.ok(r.ok, r.issues.join('; '));
  return approve(dir, 'G3');
}

test('v6 MCP: default strict, ordered submissions, confirmation, revision conflicts and fact blocking before render', async t => {
  const dir = workspace(t), projectPath = join(dir,'new');
  const call = async (name, args = {}) => JSON.parse((await handleToolCall(name, { projectPath, configDir: dir, ...args })).content[0].text);
  const created = await call('init_production', { genreId: 'history-documentary', expectedRevision: 0 });
  assert.equal(created.mode, 'strict');
  assert.equal((await call('gate_status')).next.gate, 'G0');
  await assert.rejects(call('submit_gate_artifact', { gate: 'G1', artifact: {} }), /GATE_BLOCKED: G0/);
  const b = await call('plan_story_brief', { ...brief, subStyle: 'staff-map', sensitivity: 'historical-political' });
  assert.equal(b.gates.G0.status, 'machine-passed');
  assert.ok(existsSync(join(projectPath, 'production/brief.json')));
  const approval = { expectedRevision: b.revision, gate: 'G0', confirmed: true, note: 'Reviewed' };
  await assert.rejects(call('approve_gate', { ...approval, confirmed: false }), /confirmation/);
  await call('approve_gate', approval);
  await assert.rejects(call('approve_gate', approval), /changed/);
  for (const name of ['render_scene_keyframes','render_video']) await assert.rejects(call(name), /GATE_BLOCKED: G1/);
  const failed = await call('submit_gate_artifact', { gate: 'G1', artifact: { facts: [{ ...fact, confidence: 'high', places: ['missing'] }] } });
  assert.equal(failed.gates.G1.status, 'machine-failed');
  assert.match(failed.issues.join(';'), /independent sources.*missing place/);
  assert.throws(() => approve(projectPath, 'G1'), /GATE_BLOCKED: G1/);
  for (const banned of ['drawSurfacePanel()', 'drawLucideIcon()', 'ctx.shadowBlur = 10']) {
    assert.throws(() => prepareCodeScene(projectPath, { source: source.replace('seek(){}','seek(){'+banned+'}') }), /GENRE-001/);
  }
  const result = await submit(projectPath, 'G1', { facts: [{ ...fact, confidence: 'low' }] });
  assert.equal(result.next.action, 'approve_gate');
  assert.equal(JSON.parse(readFileSync(join(projectPath,'production/facts.json'))).facts[0].onScreenAllowed, false);
  approve(projectPath, 'G1');
  setScriptBlocks(projectPath, { blocks });
  assert.ok((await submit(projectPath,'G2')).ok);
  approve(projectPath,'G2');
  const bad = structuredClone(shots);
  bad[1].onScreenText = [{ text: '3', factRef: fact.id }];
  bad[2].camera = [{ op: 'hold', at: 0 }];
  bad[2].durationMs = 4000;
  assert.match((await submit(projectPath,'G3',{ shots: bad })).issues.join(';'), /factRef.*movement.*gap.*Uncovered/);
});

test('legacy is nonblocking, checkpoint restore cannot remove policy; out-of-band edits invalidate dependent approvals', async t => {
  const dir = workspace(t);
  writeProject(dir, createProject({ title: 'Old project' }));
  assert.equal(checkRender(readProject(dir),'video').mode,'legacy');
  assert.equal(checkRender(readProject(dir),'video',{ force: true }).watermark, 'UNREVIEWED');
  assert.match(readFileSync(join(dir,'production/audit.log'),'utf8'), /UNREVIEWED/);
  const checkpoint = createCheckpoint(dir);
  const approved = await storyboard(dir);
  for (const [gate, artifact] of [['G0',brief],['G1',{ facts: [fact] }],['G2',{}],['G3',{ shots }]]) {
    const retry = await submit(dir, gate, artifact);
    assert.equal(retry.revision, approved.revision, gate);
    assert.equal(retry.gates.G3.status, 'approved');
  }
  assert.equal(gateStatus(dir).next.gate,'G4');
  assert.equal((await submit(dir,'G4')).issues.length, 3);
  assert.equal(checkRender(readProject(dir),'keyframes').watermark, null);
  const facts = join(dir,'production/facts.json');
  writeFileSync(facts, '{}');
  const stale = gateStatus(dir);
  assert.equal(stale.gates.G0.status,'approved');
  for (const id of ['G1','G2','G3','G4']) assert.equal(stale.gates[id].status,'stale');
  assert.throws(() => checkRender(readProject(dir),'keyframes'), /GATE_BLOCKED: G1/);
  restoreCheckpoint(dir,checkpoint.id);
  assert.equal(gateStatus(dir).mode,'strict');
  assert.equal(gateStatus(dir).next.gate,'G0');
});

test('draft skips only G4/G5; rejected work and changed scripts cannot pass via aggregate flags', async t => {
  const dir = workspace(t);
  assert.equal((await storyboard(dir, 'draft')).next.gate, 'G6');
  assert.equal(checkRender(readProject(dir),'keyframes').watermark, 'DRAFT');
  assert.equal((await submit(dir,'G6',{ passed: true })).ok, false);
  await assert.rejects(renderVideo(dir), /GATE_BLOCKED: G6/);
  const rejected = approve(dir,'G3',{ reject: true });
  assert.equal(rejected.gates.G3.status, 'rejected');
  assert.equal(rejected.gates.G6.status, 'stale');
  setScriptBlocks(dir, { blocks: [{ id: 'b1', text: '[cue:start] Demo 40' }] });
  assert.equal(gateStatus(dir).next.gate,'G2');
  assert.match((await submit(dir,'G2')).issues.join(';'),/missing numeric fact/);
});

const binaries = detectMediaBinaries();
test('native desktop recording: upgrade, plan one take, validate media and invalidate replaced evidence', { skip: !binaries.ffmpeg.available || !binaries.ffprobe.available }, async t => {
  const dir = workspace(t);
  const clip = { id: 'clip_01', type: 'video-clip', src: 'clips/clip_01.mp4', eventsSrc: 'clips/clip_01.events.json', durationMs: 3000, trimStartMs: 0, playbackRate: 1 };
  const events = { fps: 30, width: 320, height: 180, durationMs: 3000, captureBackend: 'fixture', events: [] };
  const metadata = join(dir,clip.eventsSrc);
  atomicWrite(metadata,JSON.stringify(events));
  await runMediaCommand(binaries.ffmpeg.path, ['-v','error','-f','lavfi','-i','testsrc2=s=320x180:r=30:d=3','-c:v','libx264',join(dir,clip.src)]);
  writeProject(dir,createProject({ tracks: { visual: [clip] } }));
  initProduction(dir,{ mode: 'draft' });
  const goal = 'See the file arrive in the other app';
  assert.ok((await submit(dir,'G0',{ ...brief, purposes: ['continuous'], visualMode: 'capture', captureGoals: [goal] })).ok);
  approve(dir,'G0');
  assert.ok((await submit(dir,'G1',{ facts: [fact] })).ok);
  setScriptBlocks(dir,{ blocks: blocks.slice(0,1) });
  assert.ok((await submit(dir,'G2')).ok);
  approve(dir,'G2');
  const args = { projectPath: dir, bindings: [{ blockId: 'b0', captureId: clip.id, captureGoal: goal }] };
  const result = JSON.parse((await handleToolCall('plan_production',args)).content[0].text);
  assert.deepEqual(result.review.issues, []);
  assert.equal(result.storyboard.shots[0].kind,'continuous');
  assert.equal(result.storyboard.shots[0].camera[0].op,'hold');
  const fake = { shots: [{ ...result.storyboard.shots[0], kind: 'browser' }] };
  assert.match((await submit(dir,'G3',fake)).issues.join(), /source mismatch/);
  assert.ok((await submit(dir,'G3',result.storyboard)).ok);
  approve(dir,'G3');
  const reviewArgs = { projectPath: dir, shotId: 's0', configDir: dir };
  await assert.rejects(handleToolCall('review_production_shot',reviewArgs), /privacy/);
  const review = await handleToolCall('review_production_shot',{ ...reviewArgs, privacyReviewed: true });
  const details = JSON.parse(review.content[0].text);
  assert.equal(details.expected,goal);
  assert.equal(details.narration,'A demo in 3 steps.');
  assert.deepEqual(details.images.map(i => i.sourceMs),[150,1500,2850]);
  assert.equal(new Set(details.hashes).size,3);
  assert.equal(review.content.filter(c => c.type === 'image' && c.data.startsWith('iVBOR')).length,3);
  const build = await submit(dir,'G6');
  assert.ok(build.ok, JSON.stringify(build.issues));
  writeFileSync(metadata,JSON.stringify({ ...events, width: 1 }));
  assert.equal(gateStatus(dir).next.gate,'G3');
  assert.ok((await submit(dir,'G3',result.storyboard)).ok);
  approve(dir,'G3');
  assert.match((await submit(dir,'G6')).issues.join(), /metadata do not match/);
  writeFileSync(join(dir,clip.src),'changed');
  assert.equal(gateStatus(dir).next.gate,'G3');
});
test('brief preview is read-only; direct submissions enforce the same visual contract', async t => {
  const dir = workspace(t);
  const project = initProduction(dir);
  const preview = await handleToolCall('plan_story_brief', { projectPath: dir, topic: 'Show the product', previewOnly: true });
  const result = JSON.parse(preview.content[0].text);
  assert.equal(result.suggestedMode, 'capture');
  assert.match(result.questions.join(';'), /keyQuestion.*visualMode/);
  assert.equal(gateStatus(dir).revision, project.revision);
  assert.equal(existsSync(join(dir,'production/brief.json')), false);
  assert.match((await submit(dir,'G0',{ ...brief, visualMode: 'mixed' })).issues.join(';'), /captureGoals/);
});

test('capture goals require distinct recorded shots; frame replacement invalidates approved storyboard', async t => {
  const dir = workspace(t);
  const { createCanvas } = createRequire(new URL('../packages/engine/package.json', import.meta.url))('@napi-rs/canvas');
  const steps = shots.map((s,i) => ({ id: 'rec'+i, frameId: 'rec'+i, captureStatus: 'ready', durationMs: 400, holdMs: 600, frame: { before: 'frames/rec'+i+'.png' } }));
  initProduction(dir, { mode: 'draft', project: { tracks: { visual: steps.map(s => ({ ...s, type: 'capture-step' })) } } });
  for (const step of steps) atomicWrite(join(dir,step.frame.before),createCanvas(80,60).toBuffer('image/png'));
  const goals = ['open', 'click', 'result'];
  assert.ok((await submit(dir,'G0',{ ...brief, visualMode: 'capture', captureGoals: goals })).ok);
  approve(dir,'G0');
  assert.ok((await submit(dir,'G1',{ facts: [fact] })).ok);
  setScriptBlocks(dir,{ blocks });
  assert.ok((await submit(dir,'G2')).ok);
  approve(dir,'G2');
  assert.match((await submit(dir,'G3',{ shots })).issues.join(';'), /Missing capture/);
  const bound = shots.map((s,i) => ({ ...s, captureId: steps[i].id, captureGoal: goals[i] }));
  assert.match((await submit(dir,'G3',{ shots: [bound[0],{ ...bound[1],captureId: 'rec0' },bound[2]] })).issues.join(';'), /unique ready/);
  const board = await submit(dir,'G3',{ shots: bound });
  assert.ok(board.ok,JSON.stringify(board.issues));
  approve(dir,'G3');
  const build = await submit(dir,'G6');
  assert.ok(build.ok,JSON.stringify(build.issues));
  writeFileSync(join(dir,steps[0].frame.before),'changed');
  assert.equal(gateStatus(dir).next.gate,'G3');
  assert.equal(gateStatus(dir).gates.G6.status,'stale');
});
let browser = false;
try { browser = Boolean(chromiumPath()); } catch {}
test('mixed: record a browser action through MCP and compose it with checked explanatory scenes', { skip: !browser }, async t => {
  const dir = workspace(t);
  const server = createServer((req,res) => {
    res.setHeader('Content-Type','text/html');
    res.end(`<button onclick='this.textContent=123'>Show result</button>`);
  });
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  t.after(() => server.close());
  initProduction(dir, { mode: 'draft' });
  const goal = 'Show result';
  assert.ok((await submit(dir,'G0',{ ...brief, visualMode: 'mixed', captureGoals: [goal] })).ok);
  approve(dir,'G0');
  assert.ok((await submit(dir,'G1',{ facts: [fact] })).ok);
  await handleToolCall('auto_record_web_flow', { projectPath: dir, configDir: dir, headless: true,
    url: `http://127.0.0.1:${server.address().port}/`, actions: [{ type: 'click', selector: 'button' }] });
  const [capture] = gateStatus(dir).captures;
  assert.equal(capture.status,'ready');
  assert.ok(readProject(dir).project.tracks.visual[0].frame.after);
  setScriptBlocks(dir,{ blocks });
  assert.ok((await submit(dir,'G2')).ok);
  approve(dir,'G2');
  const plan = async args => JSON.parse((await handleToolCall('plan_production', { projectPath: dir, configDir: dir, ...args })).content[0].text);
  const revision = gateStatus(dir).revision;
  const missing = await plan({});
  assert.equal(missing.storyboard, null);
  assert.match(missing.review.issues.join(), /Missing capture/);
  await assert.rejects(plan({ expectedRevision: revision - 1 }), /changed/);
  const draft = await plan({ expectedRevision: revision, bindings: [{ blockId: 'b0', captureId: capture.sceneId, captureGoal: goal }] });
  assert.deepEqual(draft.review.issues, []);
  assert.deepEqual(draft.review.coverage[0].shotIds, ['s0','s1','s2']);
  assert.equal(draft.storyboard.shots[0].durationMs, capture.durationMs);
  assert.equal(draft.storyboard.shots.reduce((n,s) => n + s.durationMs, 0), 3000);
  const edited = structuredClone(draft.storyboard);
  edited.shots.push({ ...edited.shots[1], id: 'duplicate', durationMs: 4000 });
  const checked = await plan({ storyboard: edited });
  assert.match(checked.review.warnings.join(), /repeated shot/);
  assert.match(checked.review.issues.join(), /Duration/);
  assert.equal(gateStatus(dir).revision, revision);
  assert.equal(existsSync(join(dir,'production/storyboard.json')), false);
  const board = await submit(dir,'G3',draft.storyboard);
  assert.ok(board.ok,JSON.stringify(board.issues));
  approve(dir,'G3');
  for (const shot of shots.slice(1)) await addCodeSceneChecked(dir, { props: { shotId: shot.id }, source });
  const build = await submit(dir,'G6');
  assert.ok(build.ok,JSON.stringify(build.issues));
});
test('real strict render: checked shots, PNGs, animatic, QA binding, cold-read, release and invalidation', { skip: !browser || !binaries.ffmpeg.available || !binaries.ffprobe.available }, async t => {
  const dir = workspace(t);
  const { createCanvas, loadImage } = createRequire(new URL('../packages/engine/package.json', import.meta.url))('@napi-rs/canvas');
  await storyboard(dir);
  const canvas = createCanvas(1920,1080);
  for (const shot of shots) {
    await addCodeSceneChecked(dir, { props: { shotId: shot.id }, source,
      assets: [{ name: 'icons/marker.png', dataUrl: canvas.toDataURL('image/png') }] });
    atomicWrite(join(dir,'production/styleframes',shot.shotSize+'.png'), canvas.toBuffer('image/png'));
  }
  const review = await handleToolCall('review_production_shot', { projectPath: dir, configDir: dir, shotId: 's1' });
  assert.equal(review.content.length,4);
  assert.equal(JSON.parse(review.content[0].text).source,'stage');
  const forced = await renderSceneKeyframes(dir, { force: true, width: 320, height: 180, progress: [0.5] });
  const ctx = canvas.getContext('2d');
  ctx.drawImage(await loadImage(forced.images[0].bytes), 0, 0);
  assert.deepEqual([...ctx.getImageData(300,7,1,1).data], [149,45,31,255]);
  assert.match(readFileSync(join(dir,'production/audit.log'),'utf8'), /UNREVIEWED/);
  assert.ok((await submit(dir,'G4')).ok);
  approve(dir,'G4');
  await runMediaCommand(binaries.ffmpeg.path, ['-v','error','-f','lavfi','-i','color=black:s=960x540:r=30:d=3','-f','lavfi','-i','anullsrc=r=48000:cl=stereo','-t','3','-c:v','libx264','-c:a','aac',join(dir,'production/animatic.mp4')]);
  assert.ok((await submit(dir,'G5')).ok);
  const build = await submit(dir,'G6');
  assert.ok(build.ok, build.issues.join('; '));
  const qa = { schema: 'clickvideo.qa.report/1', projectId: build.projectId, genreId: build.genreId, buildHash: build.gates.G6.artifactHash,
    summary: { blockers: 0 }, passed: true, metrics: build.next.requiredMetrics.map(id => ({ id, level: 'blocker', passed: true })) };
  assert.equal((await submit(dir,'G7',{ ...qa, metrics: [] })).ok,false);
  const report = await submit(dir,'G7',qa);
  assert.ok(report.ok);
  const cold = { reviewer: 'test reviewer', qaHash: report.gates.G7.artifactHash, scores: Array(10).fill(8) };
  assert.equal((await submit(dir,'G8',{ ...cold, scores: [5,...Array(9).fill(10)] })).ok,false);
  assert.equal((await submit(dir,'G8',{ ...cold, scores: Array(10).fill(7) })).ok,false);
  assert.ok((await submit(dir,'G8',cold)).canRender);
  assert.throws(() => approve(dir,'G8'), /Render and review/);
  const render = async force => JSON.parse((await handleToolCall('render_video', { projectPath: dir, configDir: dir, force,
    width: 320, height: 180, fps: 24, encoder: 'libx264', audio: false })).content[0].text);
  const marked = await render(true);
  const { stdout } = await runMediaCommand(binaries.ffmpeg.path, ['-v','error','-i',marked.outputPath,'-frames:v','1','-f','rawvideo','-pix_fmt','rgb24','pipe:1']);
  const pixel = (9 * 320 + 300) * 3;
  assert.ok(stdout[pixel] > 100 && stdout[pixel+1] < 85 && stdout[pixel+2] < 85);
  assert.throws(() => approve(dir,'G8', { renderHash: marked.production.renderHash }), /Render and review/);
  const video = await render(false);
  assert.equal(video.frameCount,72);
  assert.equal(video.production.watermark,null);
  const { renderHash } = video.production;
  assert.match(renderHash, /^sha256:[a-f0-9]{64}$/);
  assert.throws(() => approve(dir,'G8',{ renderHash: 'different' }), /renderHash/);
  assert.equal(approve(dir,'G8',{ renderHash }).gates.G8.status,'released');
  assert.equal(gateStatus(dir).released.sha256, renderHash);
  const original = readFileSync(video.outputPath);
  writeFileSync(video.outputPath, 'changed');
  assert.equal(gateStatus(dir).next.gate,'G8');
  assert.equal(gateStatus(dir).canRender, false);
  rmSync(video.outputPath);
  assert.equal(gateStatus(dir).released, undefined);
  writeFileSync(video.outputPath, original);
  const p = readProject(dir).project;
  const marker = join(dir, p.tracks.visual[0].assetsBase, 'icons/marker.png');
  const bytes = readFileSync(marker);
  writeFileSync(marker, 'different');
  assert.equal(gateStatus(dir).next.gate, 'G6');
  writeFileSync(marker, bytes);
  assert.equal(gateStatus(dir).next, null);
  writeFileSync(join(dir, p.tracks.visual[1].entry),source+' ');
  assert.equal(gateStatus(dir).next.gate,'G6');
  assert.equal((await submit(dir,'G6')).ok,false);
});
