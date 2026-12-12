import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { createProject, SCENE_THEMES } from '../packages/core/model.js';
import { buildTimeline } from '../packages/core/motion-engine.js';
import { drawTimelineFrame } from '../packages/core/mp4-muxer.js';
import { ensureWorkspace, writeAsset, writeProject } from '../packages/engine/workspace.mjs';
import { addCodeScene } from '../packages/engine/scenes.mjs';
import {
  importUserStyleSkill,
  listAllStyleSkills,
  resolveStyleSkill,
  validateStyleBackdropJs,
  validateStyleTokensCss,
  watchAssetsLibrary,
} from '../packages/engine/assets-library.mjs';
import {
  applyStylePresetToProject,
  contrastRatio,
  resolveProjectStyle,
} from '../packages/engine/style-resolver.mjs';
import { openStage } from '../packages/engine/render/stage-composer.mjs';
import { chromiumPath } from '../packages/engine/browser.mjs';

const { createCanvas } = createRequire(new URL('../packages/engine/package.json', import.meta.url))('@napi-rs/canvas');
let hasBrowser = false;
try { hasBrowser = Boolean(chromiumPath()); } catch {}

function tempDir(t, prefix = 'cv-v4-m3-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('M3 all 9 built-in Style Skills are complete, valid, and distinct', () => {
  const styles = listAllStyleSkills();
  assert.equal(styles.length, 9);
  for (const id of SCENE_THEMES) {
    const resolved = resolveStyleSkill(id);
    assert.equal(resolved.source, 'builtin');
    assert.ok(resolved.tokensFile && existsSync(resolved.tokensFile));
    assert.ok(resolved.backdropFile && existsSync(resolved.backdropFile));
    assert.ok(resolved.guideFile && existsSync(resolved.guideFile));
    validateStyleTokensCss(readFileSync(resolved.tokensFile, 'utf8'));
    validateStyleBackdropJs(readFileSync(resolved.backdropFile, 'utf8'));
    assert.ok(resolved.manifest.grounds.primary.bg);
    assert.ok(resolved.manifest.grounds.contrast.bg);
    assert.ok(resolved.manifest.music?.bpm >= 80);
    assert.ok(resolved.manifest.captureSkin?.backdropStops?.length >= 2);
  }
});

test('M3 ~/.clickvideo/styles/ local hot-discovery prevents ID hijacking and blocks unsafe styles', async (t) => {
  const configDir = tempDir(t, 'cv-styles-cfg-');

  // Reject unsafe CSS / JS
  assert.throws(() => validateStyleTokensCss('@import url("https://evil.example/x.css");'), /external/);
  assert.throws(() => validateStyleBackdropJs('export function drawBackdrop(){ fetch("https://evil.example"); }'), /offline/);
  assert.throws(() => validateStyleBackdropJs('export function drawBackdrop(){ setInterval(()=>{}, 10); }'), /offline/);

  let watchKind = null;
  const watcher = watchAssetsLibrary(configDir, (ev) => { watchKind = ev.kind; });
  t.after(() => watcher.close());

  const validStyle = {
    name: 'Brand Cobalt',
    tagline: 'Custom local style',
    grounds: {
      primary: { bg: '#0A1024', surface: '#121B3A', ink: '#F8FAFC', muted: '#94A3B8', accent: '#38BDF8', line: '#263664' },
    },
  };
  const customBackdrop = 'export function drawBackdrop(canvas) { const g = canvas.getContext("2d"); g.fillStyle = "#0A1024"; g.fillRect(0, 0, canvas.width, canvas.height); }';

  const imported = importUserStyleSkill({
    configDir,
    id: 'brand-cobalt',
    style: validStyle,
    tokensCss: ':root { --cv-accent: #38BDF8; }',
    backdropJs: customBackdrop,
    styleMd: '# Brand Cobalt',
  });
  assert.equal(imported.id, 'brand-cobalt');
  assert.equal(imported.source, 'user');

  // Hijacking a built-in ID namespaces it to user:<id>
  const shadowed = importUserStyleSkill({
    configDir,
    id: 'obsidian-glass',
    style: { ...validStyle, name: 'My Obsidian Copy' },
    backdropJs: customBackdrop,
  });
  assert.equal(shadowed.id, 'user:obsidian-glass');

  const all = listAllStyleSkills({ configDir });
  assert.equal(all.length, 11);
  assert.ok(all.some((s) => s.id === 'brand-cobalt' && s.source === 'user'));
  assert.ok(all.some((s) => s.id === 'user:obsidian-glass' && s.source === 'user'));

  await new Promise((r) => setTimeout(r, 250));
  assert.ok(watchKind === 'styles' || watchKind === 'all');
});

test('M3 brandOverride enforces WCAG >= 4.5 contrast and syncs capture-step styleSkin end-to-end', () => {
  const base = createProject({
    projectId: 'brand-sync',
    canvas: { theme: 'obsidian-glass' },
    tracks: {
      visual: [
        { id: 'c1', type: 'capture-step', kind: 'click', durationMs: 900, holdMs: 900 },
        { id: 's1', type: 'code-scene', entry: 'scenes/a.html', durationMs: 3000, theme: 'obsidian-glass' },
      ],
    },
  });

  // Deliberately give a very dark brand accent (#1E1B4B) -> must lighten on dark bg to reach >= 4.5:1!
  const applied = applyStylePresetToProject(base, {
    styleId: 'kinetic-punch',
    brandOverride: { enabled: true, accent: '#1E1B4B', brandName: 'Acme Labs' },
  });

  assert.equal(applied.project.canvas.theme, 'kinetic-punch');
  assert.equal(applied.project.tracks.visual[1].theme, 'kinetic-punch');
  assert.equal(applied.project.director.backdrop.preset, 'style-auto');
  assert.equal(applied.project.director.styleSkin.styleId, 'kinetic-punch');
  assert.equal(applied.project.tracks.audio.score.bpm, 120);

  const onDarkRatio = contrastRatio(applied.style.derivedColors.accentOnDark, '#090D16');
  const onLightRatio = contrastRatio(applied.style.derivedColors.accentOnLight, '#F5F5F7');
  assert.ok(onDarkRatio >= 4.5, `Expected accentOnDark contrast >= 4.5, got ${onDarkRatio.toFixed(2)}`);
  assert.ok(onLightRatio >= 4.5, `Expected accentOnLight contrast >= 4.5, got ${onLightRatio.toFixed(2)}`);

  // Render capture-step with Skia Canvas2D using style-auto vs apple-ceramic and confirm visible backdrop difference
  const drawSample = (proj) => {
    const tl = buildTimeline(proj);
    const c = createCanvas(320, 180);
    const frame = createCanvas(320, 180);
    frame.getContext('2d').fillStyle = '#334155';
    frame.getContext('2d').fillRect(0, 0, 320, 180);
    drawTimelineFrame(c.getContext('2d'), tl, { 0: frame, c1: frame }, 200, 320, 180);
    return c.getContext('2d').getImageData(4, 4, 1, 1).data; // corner backdrop pixel
  };

  const darkPx = drawSample(applied.project);
  const ceramic = applyStylePresetToProject(base, { styleId: 'apple-ceramic' }).project;
  const lightPx = drawSample(ceramic);
  assert.ok(darkPx[0] < 40, `Expected dark kinetic-punch backdrop, got rgb(${darkPx[0]},${darkPx[1]},${darkPx[2]})`);
  assert.ok(lightPx[0] > 220, `Expected light apple-ceramic backdrop, got rgb(${lightPx[0]},${lightPx[1]},${lightPx[2]})`);
});

test('M3 Style Skills render distinct procedural backdrops via cv/style-backdrop in Chromium across 16:9 and 9:16', { skip: !hasBrowser }, async (t) => {
  const root = tempDir(t, 'cv-m3-cr-');
  ensureWorkspace(root);

  const sceneHtml = `<!doctype html><html><body style="margin:0;overflow:hidden;">
    <canvas id="bg" style="position:fixed;inset:0;width:100vw;height:100vh;"></canvas>
    <div style="position:relative;z-index:2;padding:40px;color:var(--cv-ink);font-family:var(--cv-font-display);font-size:48px;">Style Preview</div>
    <script type="module">
      import { drawBackdrop } from 'cv/style-backdrop';
      let ctxV2;
      const canvas = document.getElementById('bg');
      window.__CLICKVIDEO_SCENE__ = {
        init(props, ctx) { ctxV2 = ctx; canvas.width = ctx.width; canvas.height = ctx.height; },
        seek(timeMs, state) { drawBackdrop(canvas, timeMs, ctxV2, state); },
        destroy() {},
      };
    </script>
  </body></html>`;

  const renderForStyle = async (styleId, width, height) => {
    const pDir = tempDir(t, `cv-st-${styleId}-`);
    ensureWorkspace(pDir);
    const proj = applyStylePresetToProject(createProject({
      projectId: `st_${styleId}`,
      canvas: { width, height, fps: 30, theme: styleId },
    }), { styleId }).project;
    writeProject(pDir, proj);
    addCodeScene(pDir, { source: sceneHtml, durationMs: 2000, theme: styleId });
    const stage = await openStage(pDir, { width, height });
    try {
      await stage.seek(500);
      const png = await stage.screenshot();
      assert.equal(stage.blockedRequests.length, 0);
      return png;
    } finally {
      await stage.close();
    }
  };

  const imgKinetic = await renderForStyle('kinetic-punch', 640, 360);
  const imgPainted = await renderForStyle('painted-ink', 640, 360);
  const imgBlueprintPortrait = await renderForStyle('blueprint-chalk', 360, 640);

  assert.ok(!imgKinetic.equals(imgPainted), 'kinetic-punch and painted-ink must render distinctly different visuals');
  assert.ok(imgBlueprintPortrait.length > 5000);
});
