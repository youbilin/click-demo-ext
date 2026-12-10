#!/usr/bin/env node
/**
 * ClickVideo Agent CLI — local AI post-production pipeline.
 *
 * Lets any Coding Agent (Antigravity, Claude Code, Cursor, Codex) or script:
 *   1. `inspect` a recorded `.clickdemo.json` bundle into a token-light script.
 *   2. `prompt`  generate a bilingual AI Director prompt + compact script.
 *   3. `apply`   apply an AI-generated `director` JSON patch to a bundle and
 *                directly emit an updated bundle and/or single-file HTML demo.
 *
 * Usage:
 *   node scripts/director.mjs inspect demo.clickdemo.json
 *   node scripts/director.mjs prompt  demo.clickdemo.json --lang zh --goal "Product Hunt launch"
 *   node scripts/director.mjs apply   demo.clickdemo.json patch.json --out edited.clickdemo.json --html demo.html --lang zh
 */

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { extractCompactScript, buildAiDirectorPrompt, applyDirectorPatch } from '../packages/core/director.js';
import { exportInteractiveHtml, exportSessionJson, estimateExportSize } from '../packages/core/html-exporter.js';
import { isFrameAwaitingReview } from '../packages/core/model.js';
import { isVersionedBundle, sanitizeImportedSession } from '../packages/core/storage.js';
import { advanceProject } from '../packages/core/project-versions.js';
import { prepareExportFrames } from '../packages/core/export-safety.js';
import { renderRedactedFrame } from '../mcp/raster.mjs';

function parseArgs(argv) {
  const args = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        flags[key] = true;
      } else {
        flags[key] = next;
        i += 1;
      }
    } else {
      args.push(token);
    }
  }
  return { cmd: args[0] || '', positional: args.slice(1), flags };
}

function loadBundle(filePath) {
  const raw = JSON.parse(readFileSync(resolve(filePath), 'utf8'));
  const session = sanitizeImportedSession(raw);
  const frames = raw?.frames && typeof raw.frames === 'object' ? raw.frames : {};
  return { session, frames, versioned: isVersionedBundle(raw, session) };
}

function writeOut(filePath, content) {
  const abs = resolve(filePath);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, content, 'utf8');
  return abs;
}

function printUsage() {
  console.log([
    'ClickVideo AI Director CLI (100% local)',
    '',
    'Commands:',
    '  inspect <bundle.json>',
    '      Print compact semantic timeline JSON (no base64 frames).',
    '  prompt <bundle.json> [--lang zh|en] [--goal "..."]',
    '      Print ready-to-use AI Director prompt + compact timeline.',
    '  apply <bundle.json> <patch.json> [--out updated.json] [--html demo.html] [--lang zh|en] [--autoplay] [--embed]',
    '      Apply an AI Director JSON patch and optionally export bundle and/or single-file HTML.',
  ].join('\n'));
}

const { cmd, positional, flags } = parseArgs(process.argv.slice(2));

if (!cmd || cmd === 'help' || flags.help) {
  printUsage();
  process.exit(0);
}

if (cmd === 'inspect') {
  if (!positional[0]) {
    console.error('Error: inspect requires <bundle.json>');
    process.exit(1);
  }
  const { session } = loadBundle(positional[0]);
  console.log(JSON.stringify(extractCompactScript(session), null, 2));
  process.exit(0);
}

if (cmd === 'prompt') {
  if (!positional[0]) {
    console.error('Error: prompt requires <bundle.json>');
    process.exit(1);
  }
  const { session } = loadBundle(positional[0]);
  const lang = flags.lang === 'en' ? 'en' : 'zh';
  console.log(buildAiDirectorPrompt(session, { lang, goal: typeof flags.goal === 'string' ? flags.goal : '' }));
  process.exit(0);
}

if (cmd === 'apply') {
  if (!positional[0] || !positional[1]) {
    console.error('Error: apply requires <bundle.json> <patch.json>');
    process.exit(1);
  }
  const { session, frames, versioned } = loadBundle(positional[0]);
  const patchText = readFileSync(resolve(positional[1]), 'utf8');
  const res = applyDirectorPatch(session, patchText);
  if (!res.ok) {
    console.error(JSON.stringify({ ok: false, error: res.error, warnings: res.warnings }, null, 2));
    process.exit(1);
  }

  const report = { ok: true, summary: res.summary, warnings: res.warnings };
  if ((typeof flags.out === 'string' || typeof flags.html === 'string') && res.session.steps.some(isFrameAwaitingReview)) {
    console.error('Review frames awaiting desktop OCR before exporting');
    process.exit(1);
  }
  let exportSession = res.session;
  let exportFrames = frames;
  if (typeof flags.out === 'string' || typeof flags.html === 'string') {
    try {
      const safe = await prepareExportFrames(res.session, frames, { renderFrame: renderRedactedFrame });
      exportSession = safe.session;
      exportFrames = safe.frames;
    } catch (error) {
      console.error(error.message);
      process.exit(1);
    }
  }
  if (typeof flags.out === 'string') {
    const output = versioned ? advanceProject(exportSession, session) : exportSession;
    report.outPath = writeOut(flags.out, exportSessionJson(output, { frames: exportFrames, projectHistory: versioned }));
  }
  if (typeof flags.html === 'string') {
    const html = exportInteractiveHtml(exportSession, {
      frames: exportFrames,
      lang: flags.lang === 'en' ? 'en' : 'zh',
      mode: flags.embed ? 'embed' : 'full',
      autoplay: Boolean(flags.autoplay),
      watermark: flags['no-footer'] ? false : undefined,
    });
    const size = estimateExportSize(html);
    report.htmlPath = writeOut(flags.html, html);
    report.htmlKb = size.kb;
  }
  console.log(JSON.stringify(report, null, 2));
  process.exit(0);
}

console.error(`Unknown command: ${cmd}`);
printUsage();
process.exit(1);
