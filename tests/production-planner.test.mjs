import test from 'node:test';
import assert from 'node:assert/strict';
import { handleToolCall, TOOLS } from '../mcp/server.mjs';
import { previewBrief } from '../packages/engine/production.mjs';
import { captureInventory, checkVisualPlan } from '../packages/engine/visual-plan.mjs';
import { checkStoryboard } from '../packages/engine/production-checks.mjs';
import { resolveGenre } from '../packages/engine/genre-resolver.mjs';
import { createProject } from '../packages/core/model.js';

const plan = async args => JSON.parse((await handleToolCall('plan_production', args)).content[0].text);

test('interpreted intent supersedes misleading keywords and carries per-step expectations through G3', async () => {
  const workflow = [{ action: '发布', kind: 'desktop', result: '发布完成', access: 'blocked' },
    { action: '打开链接', kind: 'browser', result: '看见页面', access: 'available' }];
  const p = await plan({ request: '不要连续录屏，演示发布和验证', interpretation: { workflow }, requirements: { audience: 'engineer' } });
  assert.deepEqual(p.proposal.purposes, ['desktop','browser']);
  assert.equal(p.explicit.workflow, undefined);
  assert.match(p.nextQuestion, /发布/);
  const project = createProject({ production: { genreId: 'product-demo', mode: 'draft' }, tracks: { visual: workflow.map((s,i) => ({
    id: `s${i}`, type: 'capture-step', source: s.kind, captureStatus: 'ready', durationMs: 1000, holdMs: 0 })) } });
  assert.deepEqual(previewBrief(project,p.proposal).issues, []);
  const captures = captureInventory(project);
  const shots = workflow.map((s,i) => ({ id: `b${i}`, captureId: `s${i}`, captureGoal: s.result, durationMs: captures[i].durationMs }));
  assert.deepEqual(checkVisualPlan({ shots },p.proposal,project), []);
  assert.match(checkVisualPlan({ shots: shots.reverse() },p.proposal,project).join(), /order mismatch/);
  assert.match(previewBrief(project,{ ...p.proposal, workflow: [null] }).issues.join(), /observable result/);
});

test('interleaved sources stay in order, and only the current result may span multiple captures', async () => {
  const workflow = ['desktop','browser','desktop'].map((kind,i) => ({ kind, action: `do ${i}`, result: `result ${i}` }));
  const planResult = await plan({ request: '跨应用导出、上传、验证', interpretation: { workflow } });
  assert.deepEqual(planResult.materials.map(m => m.goal), workflow.map(s => s.result));
  assert.match(planResult.nextQuestion, /do 0/);
  const project = createProject({ tracks: { visual: [...workflow, workflow[0]].map((step,i) => ({ id: `s${i}`,
    type: 'capture-step', source: step.kind, captureStatus: 'ready', durationMs: 1000, holdMs: 0 })) } });
  const captures = captureInventory(project);
  const check = order => checkVisualPlan({ shots: order.map(i => ({ id: `b${i}`, captureId: `s${i}`,
    captureGoal: workflow[i % 3].result, durationMs: captures[i].durationMs })) }, planResult.proposal, project);
  assert.deepEqual(check([0,3,1,2]), []);
  assert.match(check([0,1,3,2]).join(), /order mismatch/);
});

test('single desktop window step can stand alone and a web step cannot fulfill it', () => {
  const step = { type: 'capture-step', id: 'step', frameId: 'step', durationMs: 900, holdMs: 1100, captureStatus: 'ready' };
  const project = createProject({ tracks: { visual: [{ ...step, desktop: { captureMode: 'window', windowTitle: 'private' } }] } });
  project.script.blocks = [{ id: 'b', text: '[cue:save] Save' }];
  const brief = { visualMode: 'capture', captureGoals: ['save'], purposes: ['desktop'] };
  const board = { schema: 'clickvideo.storyboard/1', fps: project.canvas.fps, shots: [{ id: 's', blockId: 'b', shotSize: 'medium',
    captureId: 'step', captureGoal: 'save', durationMs: 2000, camera: [{ cue: 'save', op: 'follow', at: 0 }] }] };
  assert.deepEqual(captureInventory(project), [{ sceneId: 'step', kind: 'desktop', durationMs: 2000, status: 'ready', scope: 'window' }]);
  assert.deepEqual(checkStoryboard(board,project,resolveGenre('product-demo'),{ facts: [] }), []);
  assert.deepEqual(checkVisualPlan(board,brief,project), []);
  const web = createProject({ tracks: { visual: [{ ...step, source: 'browser' }] } });
  assert.match(checkVisualPlan(board,brief,web).join(), /source mismatch/);
});

test('request planning keeps suggestions separate, asks about missing evidence and never assumes approval', async () => {
  const request = '用浏览器介绍网站免费功能';
  const result = await plan({ request });
  assert.deepEqual(result.explicit, { request, requirements: {} });
  assert.equal(result.proposal.visualMode, 'mixed');
  assert.deepEqual(result.materials.map(m => m.kind), ['browser','diagram']);
  assert.match(result.questions.join(), /captureGoals/);
  assert.ok(TOOLS.find(t => t.name === 'plan_production').annotations.readOnlyHint);
  await assert.rejects(plan({ request: ' ' }), /non-empty/);
  await assert.rejects(plan({ request, requirements: { confirmed: true } }), /does not support/);
});

test('source routing distinguishes desktop footage, external assets and incompatible modes', async () => {
  const result = await plan({ request: '连续录屏，使用我提供的照片、对比图表、3D 和原理图', requirements: { audience: 'engineer' } });
  assert.equal(result.proposal.audience, 'engineer');
  assert.deepEqual(result.materials.map(m => m.kind).sort(), ['chart','continuous','diagram','photo','spatial','supplied']);
  assert.equal(result.materials.find(m => m.kind === 'continuous').sceneType, 'video-clip');
  for (const [request, kind] of [['真实界面演示','desktop'],['网页真实界面演示','browser']]) {
    const conflict = await plan({ request, requirements: { visualMode: 'illustration' } });
    assert.equal(conflict.materials.find(m => m.kind === kind).status, 'mode-conflict');
  }
  const capture = await plan({ request: '导出文件', requirements: { captureGoals: ['看到下载完成'] } });
  assert.deepEqual(capture.materials.map(m => m.goal), ['看到下载完成']);
});

test('native app, display and region work never require a browser tool', async () => {
  const project = { canvas: { aspectRatio: '16:9' }, production: { genreId: 'product-demo' }, tracks: { visual: [] } };
  for (const [request, kind, scope] of [['Excel 演示','desktop','window'],['跨应用拖拽到浏览器','continuous','display'],['局部区域录屏','continuous','region']]) {
    const p = await plan({ request, requirements: { captureGoals: ['result'] } });
    assert.deepEqual(p.materials.map(m => [m.kind, m.suggestedScope]), [[kind,scope]]);
    const preview = previewBrief(project, p.proposal);
    assert.deepEqual(preview.issues, []);
    assert.ok(preview.captureTools.includes('desktop_recording'));
    assert.ok(!preview.captureTools.includes('record_browser_step'));
  }
});
