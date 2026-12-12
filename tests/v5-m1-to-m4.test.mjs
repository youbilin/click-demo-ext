import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { createProject } from '../packages/core/model.js';
import { ensureWorkspace, writeProject } from '../packages/engine/workspace.mjs';
import { addCodeScene } from '../packages/engine/scenes.mjs';
import { auditBriefJargon, planStoryBrief } from '../packages/engine/story-brief.mjs';
import { buildArtPrompt, generateSceneArt, listArtAssets, matteSolidBackgroundToAlpha } from '../packages/engine/art-pipeline.mjs';
import { BUILTIN_MODELS_3D_ROOT, import3dAsset, list3dAssets, validateGlbBuffer } from '../packages/engine/models-3d-library.mjs';
import { detectBlender, validateBlenderScript } from '../packages/engine/render/blender-runner.mjs';
import { coldReadAudit, openStage } from '../packages/engine/render/stage-composer.mjs';
import { handleMessage } from '../mcp/server.mjs';
import { startBridge } from '../packages/engine/bridge/index.mjs';
import { chromiumPath } from '../packages/engine/browser.mjs';
import { SKILL_NAMES } from '../scripts/install-skills.mjs';

const { createCanvas, loadImage } = createRequire(new URL('../packages/engine/package.json', import.meta.url))('@napi-rs/canvas');
let hasBrowser = false;
try { hasBrowser = Boolean(chromiumPath()); } catch {}

function tempDir(t, prefix = 'cv-v5-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('v5 M1 Checkpoint 0 story brief enforces audience jargon checks and coldReadAudit catches PPT-slop scenes', { skip: !hasBrowser }, async (t) => {
  const root = tempDir(t, 'cv-v5-m1-');
  ensureWorkspace(root);
  writeProject(root, createProject({
    projectId: 'v5-m1',
    canvas: { width: 960, height: 540, fps: 30 },
    script: { blocks: [{ id: 'b1', sceneId: 'scn_ppt', text: '这里使用 Protobuf 和 TLS 1.3 AEAD 与 SyncKey 游标传输数据。' }] },
  }));

  // General-public brief flags unexplained jargon with plain-language analogy suggestions
  const planned = planStoryBrief(root, {
    topic: '微信消息怎么发送',
    audience: 'general-public',
    artDirection: 'clay-diorama',
    analogyMap: [{ term: 'Protobuf', analogy: '把纸条折小压缩', showTermOnScreen: false }],
  });
  assert.equal(planned.brief.audience, 'general-public');
  assert.equal(planned.jargonAudit.ok, false);
  const flaggedTerms = new Set(planned.jargonAudit.jargonWarnings.map((w) => w.term));
  assert.ok(flaggedTerms.has('tls 1.3') || flaggedTerms.has('tls'));
  assert.ok(flaggedTerms.has('synckey'));
  assert.ok(!flaggedTerms.has('protobuf'), 'Protobuf was covered in analogyMap so it should not warn');

  // Engineer profile allows technical terms cleanly
  const eng = auditBriefJargon({ brief: { audience: 'engineer' }, script: { blocks: [{ id: 'b1', text: 'Protobuf + TLS 1.3 + SyncKey' }] } });
  assert.equal(eng.ok, true);

  // Build an intentionally PPT-like scene (top kicker + title + 2 static bordered cards + long paragraph) -> coldReadAudit catches PPT-slop!
  const pptHtml = `<!doctype html><html><body style="margin:0;background:#0b0d10;color:#f2f0ea;font-family:Inter,sans-serif;padding:24px;">
    <div style="font-size:14px;">01 · ARCHITECTURE</div>
    <h1 style="margin:6px 0 16px;font-size:32px;">这是一个非常典型的幻灯片标题栏</h1>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:20px;">
      <div style="background:#14181f;border:1px solid #334155;padding:18px;height:220px;">
        <p style="font-size:18px;">这里是一大段超过二十二个字的说明文字段落，把所有旁白都直接贴在了静态幻灯片卡片里面，让观众像在读文档一样枯燥。</p>
      </div>
      <div style="background:#14181f;border:1px solid #334155;padding:18px;height:220px;">
        <p style="font-size:18px;">第二张同样静止不动的说明卡片，用来验证我们的自动化 PPT 幻灯片结构与停滞检测是否生效。</p>
      </div>
    </div>
    <script>window.__CLICKVIDEO_SCENE__={init(){},seek(){},destroy(){}};</script>
  </body></html>`;
  const sc = addCodeScene(root, { source: pptHtml, durationMs: 6000 });
  const audit = await coldReadAudit(root, { sceneId: sc.sceneId, nativeWidth: 640, nativeHeight: 360 });
  const codes = new Set(audit.issues.map((i) => i.code));
  assert.ok(codes.has('ppt-text-wall'), `Expected ppt-text-wall in ${[...codes]}`);
  assert.ok(codes.has('ppt-slide-header'), `Expected ppt-slide-header in ${[...codes]}`);
  assert.ok(codes.has('action-cadence-gap'), `Expected action-cadence-gap in ${[...codes]}`);
  assert.ok(codes.has('jargon-overload'), `Expected jargon-overload in ${[...codes]}`);
  assert.ok(audit.heroStillPath && existsSync(audit.heroStillPath));
  assert.equal(audit.coldReadChecklist.length, 5);
});

test('v5 M2 AI art pipeline flood-fill alpha matting + Style Lock + Stage25D panoramic parallax render cleanly', { skip: !hasBrowser }, async (t) => {
  const root = tempDir(t, 'cv-v5-m2-');
  const configDir = tempDir(t, 'cv-v5-m2-cfg-');
  ensureWorkspace(root);
  writeProject(root, createProject({ projectId: 'v5-m2', canvas: { width: 960, height: 540, fps: 30 } }));

  const promptInfo = buildArtPrompt('a cute clay golden safe box', { artDirection: 'clay-diorama', kind: 'sprite' });
  assert.match(promptInfo.prompt, /polymer clay/i);
  assert.match(promptInfo.prompt, /no text/i);

  // Create a synthetic sprite on solid #F4F0E6 background with an inner bright white highlight (must NOT be punched out!)
  const rawCanvas = createCanvas(200, 200);
  const g = rawCanvas.getContext('2d');
  g.fillStyle = '#F4F0E6'; g.fillRect(0, 0, 200, 200);
  g.fillStyle = '#07C160'; g.beginPath(); g.arc(100, 100, 58, 0, Math.PI * 2); g.fill();
  g.fillStyle = '#F4F0E6'; g.beginPath(); g.arc(100, 100, 14, 0, Math.PI * 2); g.fill(); // enclosed interior highlight!
  const rawPng = rawCanvas.toBuffer('image/png');

  const matted = await matteSolidBackgroundToAlpha(rawPng);
  const mImg = await loadImage(matted.bytes);
  const check = createCanvas(200, 200);
  check.getContext('2d').drawImage(mImg, 0, 0);
  const px = check.getContext('2d').getImageData(0, 0, 200, 200).data;
  assert.equal(px[3], 0, 'Outer corner background must be transparent (alpha=0)');
  assert.equal(px[(100 * 200 + 130) * 4 + 3], 255, 'Green subject body must stay opaque');
  assert.equal(px[(100 * 200 + 100) * 4 + 3], 255, 'Enclosed interior highlight must NOT be punched out by border flood-fill');

  // Attach matted sprite via generateSceneArt & save to ~/.clickvideo/art/
  const srcFile = join(root, 'raw_sprite.png');
  writeFileSync(srcFile, rawPng);
  const attached = await generateSceneArt(root, {
    sourceImagePath: srcFile,
    name: 'clay_orb',
    kind: 'sprite',
    artDirection: 'clay-diorama',
    matteSubject: true,
    saveToLibrary: true,
    configDir,
  });
  assert.equal(attached.ok, true);
  assert.equal(attached.matted, true);
  assert.ok(attached.src.startsWith('assets/art/'));
  const listed = listArtAssets({ projectDir: root, configDir });
  assert.ok(listed.some((a) => a.source === 'project' && a.src === attached.src));
  assert.ok(listed.some((a) => a.source === 'user' && a.name === 'clay_orb'));

  // Render a real 2.5D parallax panoramic scene using createStage25D + the matted PNG sprite in Chromium
  const stage25dHtml = `<!doctype html><html><body style="margin:0;overflow:hidden;"><div id="root" style="width:100vw;height:100vh;"></div>
    <script type="module">
      import { createStage25D, clamp01, lerp } from 'cv/kit';
      let stage;
      window.__CLICKVIDEO_SCENE__ = {
        async init(props, ctx) {
          stage = createStage25D(document.getElementById('root'), ctx, { worldWidth: 2400, worldHeight: 540, bgColor: '#F4EFE6' });
          await stage.addSprite('orb', { src: props.spriteSrc, x: 300, y: 270, width: 160 });
        },
        seek(t, state) {
          const p = clamp01(state.progress);
          const route = [{ x: 260, y: 300 }, { x: 800, y: 210 }, { x: 1400, y: 290 }];
          const pt = stage.moveSpriteOnPath('orb', route, p, { trailColor: '#07C160' });
          stage.setCamera({ x: Math.max(480, pt.x), y: 270, zoom: 1.05 });
          stage.drawVectorPath(route, { progress: p, color: '#07C160', width: 5 });
          stage.addPinLabel({ x: pt.x, y: pt.y, text: '包裹', accent: '#07C160' });
          stage.render(t);
        },
        destroy() { stage?.dispose(); },
      };
    </script></body></html>`;
  addCodeScene(root, { source: stage25dHtml, props: { spriteSrc: attached.src }, durationMs: 3000 });
  const stage = await openStage(root, { width: 640, height: 360 });
  try {
    await stage.seek(300); const f1 = await stage.screenshot();
    await stage.seek(1800); const f2 = await stage.screenshot();
    assert.ok(!f1.equals(f2), 'Stage25D camera & sprite motion must advance visibly');
    assert.equal(stage.blockedRequests.length, 0);
  } finally { await stage.close(); }
});

test('v5 M3 .glb 3D model library validates GLB headers, renders via loadModel3D in Chromium, and blender-runner validates safety', { skip: !hasBrowser }, async (t) => {
  const root = tempDir(t, 'cv-v5-m3-');
  const configDir = tempDir(t, 'cv-v5-m3-cfg-');
  ensureWorkspace(root);
  writeProject(root, createProject({ projectId: 'v5-m3', canvas: { width: 640, height: 360, fps: 30 } }));

  const builtins = list3dAssets({ configDir });
  assert.ok(builtins.length >= 2);
  assert.ok(builtins.some((m) => m.id === 'monolith-rack' && m.source === 'builtin'));

  // Reject invalid GLB binary
  assert.throws(() => validateGlbBuffer(Buffer.from('not a glb file at all')), /glTF 2\.0/);

  // Import valid GLB into ~/.clickvideo/models-3d/
  const sampleGlb = join(BUILTIN_MODELS_3D_ROOT, 'monolith-rack.glb');
  const imported = import3dAsset({ sourcePath: sampleGlb, id: 'custom-server', name: 'Custom Server', configDir });
  assert.equal(imported.ok, true);
  assert.equal(imported.id, 'custom-server');
  assert.equal(list3dAssets({ configDir }).length, builtins.length + 1);

  // Blender runner detection & static security validation
  const bl = detectBlender();
  assert.equal(typeof bl.available, 'boolean');
  assert.throws(() => validateBlenderScript('import subprocess\nsubprocess.run(["calc"])'), /subprocess/);
  assert.throws(() => validateBlenderScript('import requests\nrequests.get("https://evil.test")'), /offline/);
  assert.equal(validateBlenderScript('import bpy\nprint("ok")').valid, true);

  // Render real GLB asset inside Chromium via loadModel3D('models-3d/monolith-rack')
  const glbHtml = `<!doctype html><html><body style="margin:0;overflow:hidden;background:#0b0d10;"><div id="root" style="width:100vw;height:100vh;"></div>
    <script type="module">
      import { createCinemaStage3D, loadModel3D } from 'cv/kit';
      let stage, model;
      window.__CLICKVIDEO_SCENE__ = {
        async init(props, ctx) {
          stage = createCinemaStage3D(document.getElementById('root'), ctx, { theme: 'studio-dark', bloom: false, shadows: true });
          model = await loadModel3D('models-3d/monolith-rack', { context: ctx, targetHeight: 3.6 });
          stage.scene.add(model.group);
          stage.camera.position.set(0, 2.8, 7.5);
          stage.camera.lookAt(0, 1.8, 0);
        },
        seek(t, state) {
          model.group.rotation.y = state.progress * 1.4;
          stage.render();
        },
        destroy() { stage?.dispose(); },
      };
    </script></body></html>`;
  addCodeScene(root, { source: glbHtml, durationMs: 2500 });
  const stage = await openStage(root, { width: 640, height: 360, configDir });
  try {
    await stage.seek(300); const a = await stage.screenshot();
    await stage.seek(1800); const b = await stage.screenshot();
    assert.ok(!a.equals(b), 'GLB 3D model should visibly rotate across frames');
    assert.equal(stage.blockedRequests.length, 0);
  } finally { await stage.close(); }
});

test('v5 M4 5-skill suite, Worked Examples, MCP v3 tools, and Bridge v5 asset endpoints work end-to-end', async (t) => {
  assert.equal(SKILL_NAMES.length, 5);
  assert.ok(SKILL_NAMES.includes('clickvideo-story'));
  assert.ok(existsSync('packages/visual-skills/skills/clickvideo-motion/examples/vibe-25d-parallax-story.html'));
  assert.ok(existsSync('packages/visual-skills/skills/clickvideo-motion/examples/system-map-to-glb-3d.html'));
  assert.ok(existsSync('packages/visual-skills/skills/clickvideo-motion/examples/blender-cycles-shot.py'));

  const wsDir = tempDir(t, 'cv-v5-m4-ws-');
  const configDir = tempDir(t, 'cv-v5-m4-cfg-');
  const projDir = join(wsDir, 'v5proj');
  ensureWorkspace(projDir);
  writeProject(projDir, createProject({ projectId: 'v5proj', title: 'v5 MCP Test' }));

  const call = async (name, args) => {
    const res = await handleMessage({ id: Math.random(), method: 'tools/call', params: { name, arguments: { configDir, ...args } } });
    assert.ok(!res.error && !res.result.isError, `MCP ${name} failed: ${JSON.stringify(res)}`);
    return JSON.parse(res.result.content[0].text);
  };

  const brief = await call('plan_story_brief', { projectPath: projDir, topic: '测试', audience: 'general-public', artDirection: 'clay-diorama' });
  assert.equal(brief.brief.audience, 'general-public');

  const artDelegated = await call('generate_scene_art', { projectPath: projDir, prompt: 'cute clay letter', kind: 'sprite' });
  assert.equal(artDelegated.ok, true);
  assert.equal(artDelegated.delegated, true);

  const models = await call('list_3d_assets', { projectPath: projDir });
  assert.ok(models.models.length >= 2);

  const bridge = await startBridge({ configDir, workspaceDir: wsDir, port: 0 });
  t.after(() => bridge.close());
  const headers = { Authorization: `Bearer ${bridge.runtime.token}` };
  const base = `http://127.0.0.1:${bridge.runtime.port}`;
  assert.equal((await fetch(`${base}/v1/assets/art`, { headers })).status, 200);
  const m3d = await (await fetch(`${base}/v1/assets/models-3d`, { headers })).json();
  assert.ok(m3d.models.length >= 2);
  const blStat = await (await fetch(`${base}/v1/blender/status`, { headers })).json();
  assert.equal(typeof blStat.available, 'boolean');
});
