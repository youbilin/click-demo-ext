import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { createProject, normalizeTransition, TRANSITION_TYPES } from '../packages/core/model.js';
import { buildTimeline, sampleTimelineState } from '../packages/core/motion-engine.js';
import { alignKnownScript, applyEmphasisToWords, balanceCaptionLines, parseEmphasisMarkup, stripEmphasisMarkup } from '../packages/core/captions.js';
import { ensureWorkspace, readProject, resolveProjectAsset, writeAsset, writeProject } from '../packages/engine/workspace.mjs';
import { addPresetScene, listVisualSkills } from '../packages/engine/scenes.mjs';
import { downloadAssetPack, importUserBgm, importUserSkill, listBgmTracks, resolveBgmFile, watchAssetsLibrary } from '../packages/engine/assets-library.mjs';
import { setBgmAndSfx } from '../packages/engine/editing.mjs';
import { sfxEvents, synthesizeSfx } from '../packages/engine/render/audio-mixer.mjs';
import { pcmToWav, probeMedia } from '../packages/engine/render/media.mjs';
import { renderVideo } from '../packages/engine/render/stage-composer.mjs';
import { chromiumPath } from '../packages/engine/browser.mjs';

const { createCanvas } = createRequire(new URL('../packages/engine/package.json', import.meta.url))('@napi-rs/canvas');
const hasFfmpeg = spawnSync('ffmpeg', ['-version'], { windowsHide: true }).status === 0;
let hasBrowser = false;
try { hasBrowser = Boolean(chromiumPath()); } catch {}

function tempDir(t, prefix = 'clickvideo-m2-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('dual-layer Visual Skills library merges builtin + user skills, prevents ID hijacking, and validates safety', (t) => {
  const configDir = tempDir(t, 'cv-cfg-');
  const projectDir = tempDir(t, 'cv-proj-');
  ensureWorkspace(projectDir);
  writeProject(projectDir, createProject({ projectId: 'm2skills', canvas: { width: 640, height: 360, fps: 30 } }));

  const base = listVisualSkills({ configDir });
  assert.equal(base.length, 20);
  assert.ok(base.every((s) => s.source === 'builtin'));

  // Reject unsafe user skill
  assert.throws(
    () => importUserSkill({ configDir, id: 'bad-skill', manifest: { name: 'Bad' }, source: '<script>setInterval(()=>{},10);window.__CLICKVIDEO_SCENE__={}</script>' }),
    /timers/,
  );

  // Import valid custom user skill
  const customHtml = '<!doctype html><html><body><div id="box"></div><script>window.__CLICKVIDEO_SCENE__={init(p){document.getElementById("box").textContent=p.label||"ok"},seek(t){},destroy(){}}</script></body></html>';
  const imported = importUserSkill({
    configDir,
    id: 'my-custom-card',
    manifest: { name: 'My Custom Card', description: 'Local user card', category: 'custom', durationMs: 3000, propsSchema: { type: 'object', properties: { label: { type: 'string' } }, additionalProperties: false } },
    source: customHtml,
  });
  assert.equal(imported.source, 'user');
  assert.equal(imported.id, 'my-custom-card');

  // Collision with builtin ID is safely namespaced as user:<id>
  const shadowed = importUserSkill({ configDir, id: 'hero-title', manifest: { name: 'My Hero Override' }, source: customHtml });
  assert.equal(shadowed.id, 'user:hero-title');

  const merged = listVisualSkills({ configDir });
  assert.equal(merged.length, 22);
  assert.ok(merged.some((s) => s.id === 'my-custom-card' && s.source === 'user'));
  assert.ok(merged.some((s) => s.id === 'user:hero-title' && s.source === 'user'));

  // User skill can be added into a project
  const added = addPresetScene(projectDir, { skillId: 'my-custom-card', props: { label: 'Hello Local' }, configDir });
  assert.equal(added.skillId, 'my-custom-card');
});

test('dual-layer BGM library lists builtin + user tracks, validates audio with ffprobe, applies via bgmTrackId, and watches hot updates', { skip: !hasFfmpeg }, async (t) => {
  const configDir = tempDir(t, 'cv-bgm-cfg-');
  const projectDir = tempDir(t, 'cv-bgm-proj-');
  ensureWorkspace(projectDir);
  writeProject(projectDir, createProject({ projectId: 'm2bgm', canvas: { width: 640, height: 360, fps: 30 } }));

  const initial = await listBgmTracks({ configDir });
  assert.equal(initial.length, 4);
  assert.ok(initial.every((track) => track.source === 'builtin'));

  // Built-in BGM materializes cleanly and can be applied to a project
  const appliedBuiltin = await setBgmAndSfx(projectDir, { bgmTrackId: 'builtin:aurora-ambient', configDir, volume: 0.25 });
  assert.equal(appliedBuiltin.project.tracks.audio.bgm.length, 1);
  assert.equal(appliedBuiltin.project.tracks.audio.bgm[0].trackId, 'builtin:aurora-ambient');

  // Reject corrupt non-audio BGM import
  await assert.rejects(() => importUserBgm({ configDir, name: 'fake.wav', bytes: Buffer.from('not audio') }));

  // Watch hot update & import valid user WAV
  let watchEvents = 0;
  const watcher = watchAssetsLibrary(configDir, () => { watchEvents += 1; });
  t.after(() => watcher.close());

  const wavBytes = pcmToWav(Float32Array.from({ length: 48000 }, (_, i) => Math.sin(i * 0.05) * 0.2), 48000, 1);
  const userTrack = await importUserBgm({ configDir, name: 'my-theme.wav', bytes: wavBytes, mood: 'upbeat', bpm: 120 });
  assert.equal(userTrack.source, 'user');
  assert.equal(userTrack.id, 'user:my-theme.wav');
  assert.ok(userTrack.durationMs >= 900);

  const after = await listBgmTracks({ configDir });
  assert.equal(after.length, 5);
  const resolved = await resolveBgmFile('user:my-theme.wav', { configDir });
  assert.equal(resolved.track.id, 'user:my-theme.wav');

  // Optional pack download enforces HTTPS and SHA-256
  await assert.rejects(() => downloadAssetPack({ url: 'http://example.com/a.wav', sha256: '0'.repeat(64), configDir }), /HTTPS/);
  await assert.rejects(() => downloadAssetPack({
    url: 'https://example.com/a.wav',
    sha256: '0'.repeat(64),
    configDir,
    fetchImpl: async () => new Response(wavBytes),
  }), /SHA-256/);
  const goodDigest = createHash('sha256').update(wavBytes).digest('hex');
  const downloaded = await downloadAssetPack({
    url: 'https://example.com/pack-track.wav',
    sha256: goodDigest,
    configDir,
    fetchImpl: async () => new Response(wavBytes),
  });
  assert.equal(downloaded.id, 'user:pack-track.wav');

  await new Promise((r) => setTimeout(r, 250));
  assert.ok(watchEvents >= 1);
});

test('scene transition schema, global transition SFX, and Skia/DOM renders work deterministically', { skip: !hasFfmpeg }, async (t) => {
  for (const legacy of ['cut', 'crossfade', 'zoom-push', 'slide-wipe', 'glow-dissolve']) {
    assert.ok(TRANSITION_TYPES.includes(legacy), `Missing legacy transition ${legacy}`);
  }
  assert.ok(TRANSITION_TYPES.length >= 11);
  const tr = normalizeTransition({ type: 'glow-dissolve', durationMs: 360, easing: 'smooth', sfx: 'subtle-pop' });
  assert.equal(tr.type, 'glow-dissolve');
  assert.equal(tr.durationMs, 360);
  assert.equal(tr.sfx, 'subtle-pop');

  const root = tempDir(t, 'cv-tr-');
  ensureWorkspace(root);
  const mk = (bg) => { const c = createCanvas(320, 180); const g = c.getContext('2d'); g.fillStyle = bg; g.fillRect(0, 0, 320, 180); return c.toBuffer('image/png'); };
  const f1 = writeAsset(root, 'frames', mk('#122038'), 'png', 'a');
  const f2 = writeAsset(root, 'frames', mk('#2b1544'), 'png', 'b');
  const project = createProject({
    projectId: 'transitions',
    canvas: { width: 320, height: 180, fps: 30 },
    tracks: {
      visual: [
        { id: 's1', type: 'capture-step', kind: 'click', durationMs: 500, holdMs: 450, frame: { before: f1 }, captureStatus: 'ready', ocrStatus: 'skipped' },
        { id: 's2', type: 'capture-step', kind: 'click', durationMs: 500, holdMs: 450, frame: { before: f2 }, captureStatus: 'ready', ocrStatus: 'skipped', transition: { type: 'slide-wipe', durationMs: 300, sfx: 'soft-whoosh' } },
      ],
    },
  });
  writeProject(root, project);

  const timeline = buildTimeline(readProject(root).project);
  const midTransition = sampleTimelineState(timeline, timeline.scenes[1].startMs + 150);
  assert.equal(midTransition.sceneTransition.active, true);
  assert.equal(midTransition.sceneTransition.type, 'slide-wipe');
  assert.ok(midTransition.sceneTransition.progress > 0.3 && midTransition.sceneTransition.progress < 0.7);

  // Global transition SFX works for code-scene transitions too
  const codeOnly = createProject({
    projectId: 'code-tr',
    tracks: {
      visual: [
        { id: 'a', type: 'code-scene', entry: 'scenes/a.html', durationMs: 2000 },
        { id: 'b', type: 'code-scene', entry: 'scenes/b.html', durationMs: 2000, transition: { type: 'crossfade', durationMs: 320, sfx: 'subtle-pop' } },
      ],
    },
  });
  const events = sfxEvents(buildTimeline(codeOnly), []);
  assert.equal(events.length, 1);
  assert.equal(events[0].kind, 'subtle-pop');
  assert.equal(events[0].timeMs, 2000);
  assert.ok(synthesizeSfx('soft-whoosh').length > 4000);
  assert.ok(synthesizeSfx('subtle-pop').length > 1000);

  // Skia Fast Track renders transitions with exact frame count and audio
  const out = resolveProjectAsset(root, 'exports/tr.mp4');
  const rendered = await renderVideo(root, { outputPath: out });
  assert.equal(rendered.pipeline, 'skia');
  const measured = await probeMedia(out);
  assert.equal(Number(measured.streams.find((s) => s.codec_type === 'video').nb_frames), rendered.frameCount);
  assert.ok(measured.streams.some((s) => s.codec_type === 'audio'));
});

test('captions support **emphasis** markup stripping/alignment and balanced two-line wrapping', () => {
  const parsed = parseEmphasisMarkup('ClickVideo 支持 **极速渲染** 和 **双语字幕**！');
  assert.equal(parsed.plainText, 'ClickVideo 支持 极速渲染 和 双语字幕！');
  assert.equal(stripEmphasisMarkup('Hello **World**'), 'Hello World');

  const samples = Float32Array.from({ length: 48000 }, (_, i) => Math.sin(i * 0.09) * 0.25);
  const aligned = alignKnownScript('ClickVideo 支持 **极速渲染** 功能', samples, 48000);
  assert.ok(!aligned.words.some((w) => w.word.includes('*')));
  assert.ok(aligned.words.some((w) => w.emphasis === true));

  const applied = applyEmphasisToWords([{ word: 'Fast', startMs: 0, endMs: 300, emphasis: false }, { word: 'Render', startMs: 300, endMs: 600, emphasis: false }], 'Fast **Render**');
  assert.equal(applied[0].emphasis, false);
  assert.equal(applied[1].emphasis, true);

  const longWords = ['今天', '我们', '正式', '发布', '全新', '升级的', '双管线', '渲染', '引擎，', '速度', '提升', '五倍！'].map((word, i) => ({ word, startMs: i * 200, endMs: (i + 1) * 200 }));
  const lines = balanceCaptionLines(longWords, 16);
  assert.equal(lines.length, 2);
  assert.ok(lines[0].length >= 3 && lines[1].length >= 3, 'two lines should be balanced with no orphan tail');
});

test('new general-purpose visual skills render cleanly in Chromium across portrait aspect ratio', { skip: !hasBrowser }, async (t) => {
  const root = tempDir(t, 'cv-newskills-');
  ensureWorkspace(root);
  writeProject(root, createProject({ projectId: 'portrait', canvas: { width: 360, height: 640, fps: 30, aspectRatio: '9:16' } }));
  addPresetScene(root, { skillId: 'bento-feature-grid', props: { title: 'Bento', items: [{ title: 'A', metric: '10×' }, { title: 'B', metric: '0ms' }] }, durationMs: 1000 });
  addPresetScene(root, { skillId: 'kinetic-quote-card', props: { quote: '极速渲染，本地优先。', highlight: '本地优先' }, durationMs: 1000 });
  const project = readProject(root).project;
  project.tracks.visual[1].transition = { type: 'crossfade', durationMs: 300, sfx: 'soft-whoosh' };
  writeProject(root, project);
  const out = resolveProjectAsset(root, 'exports/portrait-skills.mp4');
  const res = await renderVideo(root, { outputPath: out, audio: false, preset: 'draft' });
  assert.ok(res.frameCount > 0);
  const measured = await probeMedia(out);
  assert.equal(Number(measured.streams.find((s) => s.codec_type === 'video').nb_frames), res.frameCount);
});
