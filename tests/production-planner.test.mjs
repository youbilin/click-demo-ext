import test from 'node:test';
import assert from 'node:assert/strict';
import { handleToolCall, TOOLS } from '../mcp/server.mjs';
import { previewBrief } from '../packages/engine/production.mjs';

const plan = async args => JSON.parse((await handleToolCall('plan_production', args)).content[0].text);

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

test('source routing distinguishes unsupported footage, external assets and incompatible modes', async () => {
  const result = await plan({ request: '连续录屏，使用我提供的照片、对比图表、3D 和原理图', requirements: { audience: 'engineer' } });
  assert.equal(result.proposal.audience, 'engineer');
  assert.deepEqual(result.materials.map(m => m.kind), ['continuous','supplied','photo','chart','spatial','diagram']);
  assert.equal(result.materials[0].status, 'unsupported');
  const project = { canvas: { aspectRatio: '16:9' }, production: { genreId: 'tech-explainer' }, tracks: { visual: [] } };
  assert.match(previewBrief(project, result.proposal).issues.join(), /continuous: unsupported/);
  const conflict = await plan({ request: '真实界面演示', requirements: { visualMode: 'illustration' } });
  assert.equal(conflict.materials.find(m => m.kind === 'browser').status, 'mode-conflict');
  const capture = await plan({ request: '导出文件', requirements: { captureGoals: ['看到下载完成'] } });
  assert.deepEqual(capture.materials.map(m => m.goal), ['看到下载完成']);
});
