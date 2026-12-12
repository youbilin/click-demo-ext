import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { installClickVideoSkills, SKILL_NAMES } from '../scripts/install-skills.mjs';
import { handleMessage } from '../mcp/server.mjs';
import { startBridge } from '../packages/engine/bridge/index.mjs';
import { createProject } from '../packages/core/model.js';
import { ensureWorkspace, writeProject } from '../packages/engine/workspace.mjs';
import { chromiumPath } from '../packages/engine/browser.mjs';

const hasFfmpeg = spawnSync('ffmpeg', ['-version'], { windowsHide: true }).status === 0;
let hasBrowser = false;
try { hasBrowser = Boolean(chromiumPath()); } catch {}

function tempDir(t, prefix = 'cv-v4-m5-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('M5 four-skill suite and scripts/install-skills.mjs install idempotently without touching existing user skills', (t) => {
  const fakeHome = tempDir(t, 'cv-home-');
  // Create a pre-existing unrelated user skill in ~/.claude/skills/my-other-skill
  const untouched = join(fakeHome, '.claude', 'skills', 'my-other-skill');
  mkdirSync(untouched, { recursive: true });
  writeFileSync(join(untouched, 'SKILL.md'), 'keep me safe\n', 'utf8');

  // Dry run touches nothing
  const dry = installClickVideoSkills({ home: fakeHome, targets: ['claude', 'codex', 'gemini', 'agents'], dryRun: true });
  assert.equal(dry.installed.length, SKILL_NAMES.length * 4);
  assert.equal(existsSync(join(fakeHome, '.claude', 'skills', 'clickvideo-workflow')), false);

  // Real install across all 4 targets
  const run1 = installClickVideoSkills({ home: fakeHome, targets: ['claude', 'codex', 'gemini', 'agents'] });
  assert.equal(run1.installed.length, SKILL_NAMES.length * 4);
  for (const name of SKILL_NAMES) {
    assert.ok(existsSync(join(fakeHome, '.claude', 'skills', name, 'SKILL.md')));
    assert.ok(existsSync(join(fakeHome, '.claude', 'skills', name, '.clickvideo-skill.json')));
    assert.ok(existsSync(join(fakeHome, '.codex', 'skills', name, 'SKILL.md')));
    assert.ok(existsSync(join(fakeHome, '.gemini', 'config', 'skills', name, 'SKILL.md')));
    assert.ok(existsSync(join(fakeHome, '.agents', 'skills', name, 'SKILL.md')));
  }

  // Idempotent second run preserves untouched user skill
  installClickVideoSkills({ home: fakeHome, targets: ['claude'] });
  assert.equal(readFileSync(join(untouched, 'SKILL.md'), 'utf8'), 'keep me safe\n');
});

test('M5 all 7 new MCP v4 tools execute end-to-end with multimodal Contact Sheet, Transition Strip, and Spectrogram', { skip: !hasBrowser || !hasFfmpeg }, async (t) => {
  const work = tempDir(t, 'cv-mcp-v4-');
  const configDir = tempDir(t, 'cv-mcp-cfg-');
  const projDir = join(work, 'v4demo');
  const call = async (name, args) => {
    const res = await handleMessage({ id: Math.random(), method: 'tools/call', params: { name, arguments: { configDir, ...args } } });
    assert.ok(!res.error, `MCP ${name} errored: ${JSON.stringify(res.error)}`);
    assert.ok(!res.result.isError, `MCP ${name} returned tool error: ${JSON.stringify(res.result)}`);
    return res.result;
  };

  // 1. list_style_skills & get_style_guide
  const stylesRes = await call('list_style_skills', {});
  const stylesData = JSON.parse(stylesRes.content[0].text);
  assert.equal(stylesData.styles.length, 9);

  const guideRes = await call('get_style_guide', { styleId: 'painted-ink' });
  const guideData = JSON.parse(guideRes.content[0].text);
  assert.equal(guideData.id, 'painted-ink');
  assert.ok(guideData.guideMarkdown.includes('Painted Ink'));
  assert.ok(guideData.kitImports.includes('cv/kit'));

  // 2. Create project + apply_style_preset (with brandOverride)
  const created = JSON.parse((await call('create_project', { projectPath: projDir, title: 'v4 MCP Demo', aspectRatio: '16:9' })).content[0].text);
  const applied = JSON.parse((await call('apply_style_preset', {
    projectPath: projDir,
    expectedRevision: created.revision,
    styleId: 'kinetic-punch',
    brandOverride: { enabled: true, accent: '#7C3AED', brandName: 'ClickVideo' },
  })).content[0].text);
  assert.equal(applied.theme, 'kinetic-punch');
  assert.equal(applied.captureSkin.styleId, 'kinetic-punch');

  // 3. Add 2 preset scenes with v4 transition + groundVariant + energyLevel
  const sc1 = JSON.parse((await call('add_preset_scene', {
    projectPath: projDir,
    skillId: 'chapter-divider',
    props: { number: '01', title: '开场重击', variant: 'monolith-num' },
    durationMs: 2400,
    groundVariant: 'primary',
    energyLevel: 'intro',
  })).content[0].text);

  const sc2 = JSON.parse((await call('add_preset_scene', {
    projectPath: projDir,
    skillId: 'chart-story',
    props: { title: '性能提升', chartType: 'bar', data: [{ label: 'v3', value: 30 }, { label: 'v4', value: 60 }] },
    durationMs: 2600,
    groundVariant: 'contrast',
    energyLevel: 'lead',
    transition: { type: 'iris', durationMs: 420, sfx: 'auto' },
  })).content[0].text);

  // 4. configure_score
  const scored = JSON.parse((await call('configure_score', {
    projectPath: projDir,
    enabled: true,
    preset: 'kinetic-punch',
    intensity: 0.75,
    chapterArc: true,
    transitionSfxMode: 'musical-restrained',
    sceneEnergyLevels: { [sc1.sceneId]: 'intro', [sc2.sceneId]: 'lead' },
  })).content[0].text);
  assert.equal(scored.mode, 'score-engine');
  assert.equal(scored.score.enabled, true);

  // 5. audit_scene_motion -> returns JSON + multimodal PNG Contact Sheet
  const auditRes = await call('audit_scene_motion', { projectPath: projDir, sceneId: sc2.sceneId });
  const auditData = JSON.parse(auditRes.content[0].text);
  assert.equal(auditData.ok, true);
  assert.ok(auditRes.content.some((c) => c.type === 'image' && c.mimeType === 'image/png' && c.data.length > 1000));

  // 6. render_transition_strip -> returns JSON + multimodal PNG 6-frame strip
  const stripRes = await call('render_transition_strip', { projectPath: projDir, sceneId: sc2.sceneId, frames: 6 });
  const stripData = JSON.parse(stripRes.content[0].text);
  assert.equal(stripData.transitionType, 'iris');
  assert.ok(stripRes.content.some((c) => c.type === 'image' && c.mimeType === 'image/png' && c.data.length > 1000));

  // 7. audit_project_audio -> returns LUFS/SNR/RMS JSON + multimodal spectrogram PNG
  const audioRes = await call('audit_project_audio', { projectPath: projDir });
  const audioData = JSON.parse(audioRes.content[0].text);
  assert.equal(audioData.ok, true);
  assert.equal(audioData.nanSamples, 0);
  assert.equal(audioData.transitionSfx.noiseWhooshCount, 0);
  assert.ok(audioRes.content.some((c) => c.type === 'image' && c.mimeType === 'image/png' && c.data.length > 1000));
});

test('M5 Bridge exposes /v1/assets/styles, /v1/assets/styles/import, apply_style_preset, and configure_score actions', async (t) => {
  const workspaceDir = tempDir(t, 'cv-br-ws-');
  const configDir = tempDir(t, 'cv-br-cfg-');
  const projDir = join(workspaceDir, 'proj1');
  ensureWorkspace(projDir);
  writeProject(projDir, createProject({ projectId: 'proj1', title: 'Bridge Style Test' }));

  const bridge = await startBridge({ configDir, workspaceDir, port: 0 });
  t.after(() => bridge.close());

  const headers = { Authorization: `Bearer ${bridge.runtime.token}`, 'Content-Type': 'application/json' };
  const base = `http://127.0.0.1:${bridge.runtime.port}`;

  const listRes = await (await fetch(`${base}/v1/assets/styles`, { headers })).json();
  assert.equal(listRes.styles.length, 9);

  const importRes = await (await fetch(`${base}/v1/assets/styles/import`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      id: 'studio-custom',
      style: { name: 'Studio Custom', grounds: { primary: { bg: '#0E1117', surface: '#161B22', ink: '#F0F6FC', muted: '#8B949E', accent: '#58A6FF', line: '#30363D' } } },
      backdropJs: 'export function drawBackdrop(c){ const g=c.getContext("2d"); g.fillStyle="#0E1117"; g.fillRect(0,0,c.width,c.height); }',
    }),
  })).json();
  assert.equal(importRes.style.id, 'studio-custom');
  assert.equal(importRes.styles.length, 10);

  const actRes = await (await fetch(`${base}/v1/projects/proj1/actions`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ expectedRevision: 1, tool: 'apply_style_preset', args: { styleId: 'studio-custom' } }),
  })).json();
  assert.equal(actRes.project.canvas.theme, 'studio-custom');
});
