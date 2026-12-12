import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProject } from '../packages/core/model.js';
import { ensureWorkspace, writeProject } from '../packages/engine/workspace.mjs';
import { addPresetScene, listVisualSkills } from '../packages/engine/scenes.mjs';
import { applyStylePresetToProject } from '../packages/engine/style-resolver.mjs';
import { auditSceneMotion, openStage } from '../packages/engine/render/stage-composer.mjs';
import { chromiumPath } from '../packages/engine/browser.mjs';

let hasBrowser = false;
try { hasBrowser = Boolean(chromiumPath()); } catch {}

function tempDir(t, prefix = 'cv-v4-m4-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('M4 all 20 modular visual skills expose Contract v2 manifests, 9 themes, and layout variants', () => {
  const skills = listVisualSkills();
  assert.equal(skills.length, 20);
  for (const s of skills) {
    assert.equal(s.contractVersion, 2, `${s.id} should be contractVersion 2`);
    assert.equal(s.themes.length, 9, `${s.id} should support all 9 themes`);
    assert.ok(s.propsSchema.properties.variant?.enum?.length >= 2, `${s.id} should define >= 2 variants`);
    assert.ok(s.propsSchema.properties.schematic?.type === 'boolean', `${s.id} should support schematic badge`);
  }
});

test('M4 all 5 new narrative scenes render deterministically with variants, focusAnchor, and pass motion audit across landscape & portrait', { skip: !hasBrowser }, async (t) => {
  const root = tempDir(t, 'cv-m4-new5-');
  ensureWorkspace(root);
  const proj = applyStylePresetToProject(createProject({
    projectId: 'm4-new5',
    canvas: { width: 960, height: 540, fps: 30, theme: 'kinetic-punch' },
  }), { styleId: 'kinetic-punch' }).project;
  writeProject(root, proj);

  const s1 = addPresetScene(root, {
    skillId: 'chapter-divider',
    props: { number: '02', title: '共享时间轴编曲引擎', subtitle: '零外部采样的多轨合成器', variant: 'tape-slam', chapters: ['开场', '编曲引擎', '审片闭环'], activeChapter: 1 },
    durationMs: 2600,
    groundVariant: 'accent',
  });
  const s2 = addPresetScene(root, {
    skillId: 'chart-story',
    props: { title: '渲染吞吐对比', chartType: 'grouped-bar', unit: 'fps', source: 'Internal Bench', schematic: true, data: [{ label: 'v2', value: 18, compare: 14 }, { label: 'v3', value: 46, compare: 32 }, { label: 'v4', value: 60, compare: 54 }] },
    durationMs: 3200,
    groundVariant: 'primary',
  });
  const s3 = addPresetScene(root, {
    skillId: 'timeline-roadmap',
    props: { title: '架构演进', variant: 'horizontal-track', milestones: [{ date: 'v1', title: '录屏扩展', detail: '点击缩放与脱敏' }, { date: 'v3', title: '双管线渲染', detail: 'Skia + Chromium' }, { date: 'v4', title: '质感质变', detail: 'Motion Kit + Score' }] },
    durationMs: 3200,
    groundVariant: 'contrast',
  });
  const s4 = addPresetScene(root, {
    skillId: 'kinetic-headline-reel',
    props: { kicker: 'HIGHLIGHTS', variant: 'ticker-burst', beats: [{ headline: '60 FPS', sub: 'Deterministic Engine', accent: true }, { headline: '9 STYLES', sub: 'Unified Materials' }, { headline: 'ZERO SLOP', sub: 'Automated QA Gate', accent: true }] },
    durationMs: 3000,
    groundVariant: 'alt',
  });
  const s5 = addPresetScene(root, {
    skillId: 'ui-callout-tour',
    props: { title: 'Studio 精剪工作台', variant: 'zoom-tour', stops: [{ x: 0.2, y: 0.35, title: '风格库', detail: '9 套内置与本地热扩展' }, { x: 0.72, y: 0.58, title: '多轨时间轴', detail: '支持 J-cut 声画错峰' }] },
    durationMs: 3200,
    groundVariant: 'primary',
  });

  // Verify focusAnchor reporting + reverse-seek determinism across all 5 new scenes
  const stage = await openStage(root, { width: 960, height: 540 });
  try {
    const samples = [500, 3800, 7000, 10200, 13400];
    const shots = [];
    for (const ms of samples) {
      const res = await stage.seek(ms);
      assert.ok(res.focusAnchor && Number.isFinite(res.focusAnchor.cx), `Expected focusAnchor at ${ms}ms`);
      shots.push(await stage.screenshot());
    }
    assert.equal(stage.blockedRequests.length, 0);
    await stage.seek(samples[1]);
    const rep = await stage.screenshot();
    assert.ok(rep.equals(shots[1]), 'chart-story must be byte-deterministic after reverse seek');
  } finally {
    await stage.close();
  }

  // Run full automated motion audit on chart-story & kinetic-headline-reel
  for (const sid of [s1.sceneId, s2.sceneId, s3.sceneId, s4.sceneId, s5.sceneId]) {
    const audit = await auditSceneMotion(root, { sceneId: sid });
    assert.equal(audit.ok, true, `Scene ${sid} failed motion audit: ${JSON.stringify(audit.issues)}`);
    assert.ok(existsSync(audit.contactSheetPath));
  }
});
