import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createProject, normalizeTransition, TRANSITION_TYPES } from '../packages/core/model.js';
import { alignKnownScript, captionsForVoiceover, parseNarrationMarkup, rejoinSubwordsWithScript, resolveCuesFromWords, stripCueMarkup } from '../packages/core/captions.js';
import { buildTimeline } from '../packages/core/motion-engine.js';
import { ensureWorkspace, writeProject } from '../packages/engine/workspace.mjs';
import { addCodeScene } from '../packages/engine/scenes.mjs';
import { synthesizeVoiceover } from '../packages/engine/ai-router/tts.mjs';
import { pcmToWav } from '../packages/engine/render/media.mjs';
import { resolveVoiceoverPlacements } from '../packages/engine/render/audio-mixer.mjs';
import { auditSceneMotion, renderTransitionStrip } from '../packages/engine/render/stage-composer.mjs';
import { chromiumPath } from '../packages/engine/browser.mjs';
import {
  beatPulse,
  createChoreographer,
  easeOutBack,
  safeRadius,
  seededRandom,
  springPreset,
} from '../packages/scene-runtime/kit/choreo.js';
import { boilSeed } from '../packages/scene-runtime/kit/painted-ink.js';
import { hasIcon, iconSvg, listIcons } from '../packages/scene-runtime/dist/lucide-icons.js';

const hasFfmpeg = spawnSync('ffmpeg', ['-version'], { windowsHide: true }).status === 0;
let hasBrowser = false;
try { hasBrowser = Boolean(chromiumPath()); } catch {}

function tempDir(t, prefix = 'cv-v4-m1-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('M1 Motion Kit deterministic math, choreographer cues, boilSeed isolation, and offline Lucide icons', () => {
  // Deterministic PRNG & safeRadius
  assert.equal(seededRandom('scene-1', 7), seededRandom('scene-1', 7));
  assert.notEqual(seededRandom('scene-1', 7), seededRandom('scene-1', 8));
  assert.equal(safeRadius(-4.2), 0);
  assert.equal(safeRadius(NaN), 0);
  assert.equal(safeRadius(12), 12);

  // Springs & easings — beatPulse is C1-continuous (0 jump across beat boundary 0.99 -> 0.00)
  assert.equal(springPreset(0, 'punch-slam'), 0);
  assert.ok(springPreset(400, 'punch-slam') > 0.85);
  assert.ok(easeOutBack(0.75) > 1.0);
  assert.equal(beatPulse({ beatPhase: 0, audioEnergy: 0 }), beatPulse({ beatPhase: 1, audioEnergy: 0 }));
  assert.ok(beatPulse({ beatPhase: 0.14, audioEnergy: 0.5 }) > beatPulse({ beatPhase: 0.8, audioEnergy: 0.5 }));

  // Subword English merging & natural clause captioning (zero "sc ulta" or mid-sentence chop)
  const rawSubwords = [
    { word: '榜首', startMs: 0, endMs: 200 },
    { word: 'sc', startMs: 200, endMs: 320 },
    { word: 'ulta', startMs: 320, endMs: 480 },
    { word: '用', startMs: 480, endMs: 560 },
    { word: 'R', startMs: 560, endMs: 640 },
    { word: 'ust', startMs: 640, endMs: 760 },
    { word: '和', startMs: 760, endMs: 840 },
    { word: 'M', startMs: 840, endMs: 920 },
    { word: 'C', startMs: 920, endMs: 1000 },
    { word: 'P', startMs: 1000, endMs: 1120 },
    { word: '构建。', startMs: 1120, endMs: 1400 },
  ];
  const joined = rejoinSubwordsWithScript(rawSubwords, '榜首 sculta 用 Rust 和 MCP 构建。');
  assert.ok(joined.some((w) => w.word === 'sculta'));
  assert.ok(joined.some((w) => w.word === 'Rust'));
  assert.ok(joined.some((w) => w.word === 'MCP'));
  const caps = captionsForVoiceover({ id: 'v1', sceneId: 's1', startMs: 0 }, joined);
  assert.equal(caps.length, 1);
  assert.ok(caps[0].text.includes('sculta') && !caps[0].text.includes('sc ulta'));
  assert.ok(caps[0].text.includes('Rust') && !caps[0].text.includes('R ust'));
  assert.ok(caps[0].text.includes('MCP') && !caps[0].text.includes('M C P'));

  // boilSeed isolates distinct elements at 8fps step
  assert.equal(boilSeed('bg-frame', 0), boilSeed('bg-frame', 100));
  assert.notEqual(boilSeed('bg-frame', 0), boilSeed('bg-frame', 130));
  assert.notEqual(boilSeed('bg-frame', 0), boilSeed('fg-arrow', 0));

  // Choreographer cue resolution & fallback
  const ch = createChoreographer({
    durationMs: 4000,
    narration: { cues: [{ id: 'reveal', atMs: 1400 }], cuesById: { reveal: 1400 } },
  });
  assert.equal(ch.cueTime('reveal', 0.5), 1400);
  assert.equal(ch.cueTime('missing-cue', 0.5), 2000);
  const fn = ch.atCue('reveal', { durationMs: 400, preset: 'apple-smooth' });
  assert.equal(fn(1399), 0);
  assert.ok(fn(1800) > 0.9);
  const active = ch.activeIndex({ count: 4, cuePrefix: 'item-' }, 2200);
  assert.equal(active.index, 2);

  // Offline Lucide icons bundle
  assert.ok(listIcons().length >= 180);
  assert.equal(hasIcon('sparkles'), true);
  assert.equal(hasIcon('git-branch'), true);
  const svg = iconSvg('rocket', { size: 32, color: '#38bdf8' });
  assert.match(svg, /^<svg[^>]+width="32"/);
  assert.match(svg, /stroke="#38bdf8"/);
});

test('M1 [cue:id] markup parses accurately, strips from speech/captions, and resolves exact timestamps', { skip: !hasFfmpeg }, async (t) => {
  const script = 'Traditional flow copies thrice, [cue:zero-copy] while **shared memory** streams directly to [cue:encode] the encoder.';
  const parsed = parseNarrationMarkup(script);
  assert.equal(parsed.cues.length, 2);
  assert.equal(parsed.cues[0].id, 'zero-copy');
  assert.equal(parsed.cues[1].id, 'encode');
  assert.ok(!parsed.plainText.includes('[cue:'));
  assert.ok(!parsed.plainText.includes('**'));
  assert.ok(parsed.emphasizedWords.includes('shared'));
  assert.ok(parsed.emphasizedWords.includes('memory'));
  assert.equal(stripCueMarkup('Hello [cue:a] world'), 'Hello world');

  // Synthesize via mock provider returning deterministic word timings and verify < 30ms cue accuracy
  const root = tempDir(t, 'cv-cue-');
  ensureWorkspace(root);
  const project = createProject({
    projectId: 'cue-test',
    tracks: { visual: [{ id: 'scn_1', type: 'code-scene', entry: 'scenes/a.html', durationMs: 4000 }] },
    script: { blocks: [{ id: 'blk_1', sceneId: 'scn_1', text: script }] },
  });
  writeProject(root, project);

  const tone = Float32Array.from({ length: 48000 * 3 }, (_, i) => Math.sin(i * 0.04) * 0.25);
  const wavBytes = pcmToWav(tone, 48000, 1);
  let spokenPayload = '';
  const result = await synthesizeVoiceover(root, {
    provider: 'openai-compatible',
    providerRequest: async (speakText) => {
      spokenPayload = speakText;
      const words = [
        { word: 'Traditional', startMs: 100, endMs: 350 },
        { word: 'flow', startMs: 360, endMs: 550 },
        { word: 'copies', startMs: 560, endMs: 800 },
        { word: 'thrice,', startMs: 810, endMs: 1050 },
        { word: 'while', startMs: 1120, endMs: 1320 },
        { word: 'shared', startMs: 1330, endMs: 1600 },
        { word: 'memory', startMs: 1610, endMs: 1900 },
        { word: 'streams', startMs: 1910, endMs: 2180 },
        { word: 'directly', startMs: 2190, endMs: 2450 },
        { word: 'to', startMs: 2460, endMs: 2560 },
        { word: 'the', startMs: 2600, endMs: 2720 },
        { word: 'encoder.', startMs: 2730, endMs: 2950 },
      ];
      return { audio: wavBytes, extension: 'wav', words, alignment: 'provider' };
    },
  });

  // Never leaked [cue:] or ** into TTS provider or captions
  assert.ok(!spokenPayload.includes('[cue:'));
  assert.ok(!spokenPayload.includes('**'));
  assert.equal(result.voiceovers.length, 1);
  const vo = result.voiceovers[0];
  assert.equal(vo.cues.length, 2);
  assert.equal(vo.cues[0].id, 'zero-copy');
  assert.ok(Math.abs(vo.cues[0].atMs - 1120) < 30);
  assert.equal(vo.cues[1].id, 'encode');
  assert.ok(Math.abs(vo.cues[1].atMs - 2600) < 30);

  // Alignment with VAD also strips [cue:] cleanly
  const vad = alignKnownScript('第一步，[cue:step-2] 第二步完成。', tone, 48000);
  assert.ok(!vad.words.some((w) => w.word.includes('cue')));
  const resolved = resolveCuesFromWords(parseNarrationMarkup('第一步，[cue:step-2] 第二步完成。').cues, vad.words, 3000);
  assert.equal(resolved[0].id, 'step-2');
  assert.ok(resolved[0].atMs > 0);
});

test('M1 J-cut audioLeadMs shifts voiceover earlier while clamping collisions safely', () => {
  const project = createProject({
    projectId: 'jcut-test',
    tracks: {
      visual: [
        { id: 's1', type: 'code-scene', entry: 'scenes/a.html', durationMs: 2000 },
        { id: 's2', type: 'code-scene', entry: 'scenes/b.html', durationMs: 2000, audioLeadMs: 240 },
      ],
      audio: {
        voiceovers: [
          { id: 'v1', sceneId: 's1', src: 'audio/v1.wav', startMs: 100, durationMs: 1400 },
          { id: 'v2', sceneId: 's2', src: 'audio/v2.wav', startMs: 2120, durationMs: 1500 },
        ],
      },
    },
  });
  const timeline = buildTimeline(project);
  const placed = resolveVoiceoverPlacements(project.tracks.audio.voiceovers, timeline);
  assert.equal(placed[0].startMs, 100);
  assert.equal(placed[1].startMs, 1880); // 2120 - 240ms J-cut, safely > 1500 + 40

  // Now make v1 long enough to collide -> collision guard clamps safely
  project.tracks.audio.voiceovers[0].durationMs = 1850;
  const clamped = resolveVoiceoverPlacements(project.tracks.audio.voiceovers, timeline);
  assert.equal(clamped[1].startMs, 1990); // 100 + 1850 + 40ms safe gap
});

test('M1 Contract v2, focusAnchor transitions (zoom-through/iris), transition strip, and automated motion audit catch broken vs healthy scenes', { skip: !hasBrowser }, async (t) => {
  const root = tempDir(t, 'cv-m1-audit-');
  ensureWorkspace(root);
  writeProject(root, createProject({
    projectId: 'm1-audit',
    canvas: { width: 960, height: 540, fps: 30 },
    tracks: {
      captions: [
        { id: 'cap_1', sceneId: 'scn_bad', startMs: 0, endMs: 3000, text: 'Bottom subtitle caption test', words: [{ word: 'Bottom', startMs: 0, endMs: 3000 }] },
      ],
    },
  }));

  // 1. Healthy Contract v2 scene using cv/kit + cv/icons + focusAnchor + continuous motion
  const healthySource = `<!doctype html><html><body style="margin:0;overflow:hidden;background:#090d16;color:#f8fafc;font-family:Inter,sans-serif;">
    <div id="stage" style="position:relative;width:100vw;height:100vh;padding:48px;">
      <div id="card" style="width:420px;padding:28px;border-radius:16px;background:#141d2b;border:1px solid #38bdf8;">
        <div id="ico"></div>
        <h1 id="title" style="margin:12px 0 8px;font-size:38px;">Contract v2 Active</h1>
        <div id="bar" style="height:10px;border-radius:99px;background:#38bdf8;width:20%;"></div>
      </div>
    </div>
    <script type="module">
      import { createChoreographer, iconSvg, clamp01 } from 'cv/kit';
      let ch;
      window.__CLICKVIDEO_SCENE__ = {
        init(props, ctx) {
          ch = createChoreographer(ctx);
          document.getElementById('ico').innerHTML = iconSvg('sparkles', { size: 32, color: '#38bdf8' });
        },
        seek(timeMs, state) {
          const p = clamp01(state.progress);
          const card = document.getElementById('card');
          card.style.transform = \`translate3d(\${Math.round(40 + p * 260)}px, \${Math.round(30 + Math.sin(p * Math.PI * 2) * 36)}px, 0)\`;
          document.getElementById('bar').style.width = \`\${Math.round(20 + p * 80)}%\`;
        },
        getFocusAnchor(timeMs) {
          return { x: 0.25, y: 0.22, w: 0.42, h: 0.36, cx: 0.46, cy: 0.40, kind: 'card' };
        },
        destroy() {},
      };
    </script>
  </body></html>`;

  const s1 = addCodeScene(root, { source: healthySource, durationMs: 3000 });

  // 2. Second scene with zoom-through transition from s1
  const s2Source = `<!doctype html><html><body style="margin:0;overflow:hidden;background:#101828;color:#f8fafc;display:grid;place-items:center;">
    <div id="box" style="padding:36px 56px;border-radius:20px;background:#1d2939;font-size:36px;font-weight:800;">Target Detail View</div>
    <script>
      window.__CLICKVIDEO_SCENE__ = {
        init() {},
        seek(t, state) { document.getElementById('box').style.transform = 'scale(' + (0.9 + state.progress * 0.14).toFixed(4) + ')'; },
        destroy() {},
      };
    </script>
  </body></html>`;
  const s2 = addCodeScene(root, { source: s2Source, durationMs: 3000 });

  // Attach zoom-through transition on s2
  const { readProject } = await import('../packages/engine/workspace.mjs');
  const loaded = readProject(root);
  loaded.project.tracks.visual[1].transition = normalizeTransition({ type: 'zoom-through', durationMs: 480, sfx: 'glide' });
  writeProject(root, loaded.project, { expectedRevision: loaded.project.revision });

  // Audit healthy scene -> ok: true, contact sheet PNG created
  const healthyAudit = await auditSceneMotion(root, { sceneId: s1.sceneId });
  assert.equal(healthyAudit.ok, true, `Unexpected audit issues: ${JSON.stringify(healthyAudit.issues)}`);
  assert.equal(healthyAudit.deterministic, true);
  assert.equal(healthyAudit.blockedRequests.length, 0);
  assert.ok(existsSync(healthyAudit.contactSheetPath));
  assert.ok(healthyAudit.contactSheetBytes.length > 5000);

  // Render 6-frame transition strip for zoom-through
  const strip = await renderTransitionStrip(root, { sceneId: s2.sceneId, frames: 6 });
  assert.equal(strip.transitionType, 'zoom-through');
  assert.equal(strip.frames.length, 6);
  assert.ok(existsSync(strip.stripPath));
  assert.ok(strip.stripBytes.length > 5000);

  // 3. Intentionally broken scene: empty first frame (hidden at t=0), overflow off viewport, caption collision, and static middle
  const brokenSource = `<!doctype html><html><body style="margin:0;overflow:hidden;background:#090d16;color:#f8fafc;">
    <div id="wrap" style="opacity:0;">
      <div style="position:absolute;left:880px;top:40px;width:240px;font-size:28px;">Overflowing text outside right edge</div>
      <div style="position:absolute;left:120px;top:460px;font-size:28px;">Colliding directly with bottom caption band</div>
    </div>
    <script>
      window.__CLICKVIDEO_SCENE__ = {
        init() {},
        seek(t) { document.getElementById('wrap').style.opacity = t > 10 ? '1' : '0'; },
        destroy() {},
      };
    </script>
  </body></html>`;
  const sBad = addCodeScene(root, { source: brokenSource, durationMs: 3000 });
  const loaded2 = readProject(root);
  loaded2.project.tracks.captions = [{ id: 'cap_bad', sceneId: sBad.sceneId, startMs: 6000, endMs: 9000, text: 'Subtitle', words: [{ word: 'Subtitle', startMs: 6000, endMs: 9000 }] }];
  writeProject(root, loaded2.project, { expectedRevision: loaded2.project.revision });

  const brokenAudit = await auditSceneMotion(root, { sceneId: sBad.sceneId });
  assert.equal(brokenAudit.ok, false);
  const codes = new Set(brokenAudit.issues.map((i) => i.code));
  assert.ok(codes.has('empty-first-frame'), `Expected empty-first-frame in ${[...codes]}`);
  assert.ok(codes.has('overflow-clipping'), `Expected overflow-clipping in ${[...codes]}`);
  assert.ok(codes.has('caption-safe-zone-collision'), `Expected caption-safe-zone-collision in ${[...codes]}`);
  assert.ok(codes.has('static-mid-section'), `Expected static-mid-section in ${[...codes]}`);
});
