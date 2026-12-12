#!/usr/bin/env node
/**
 * ClickVideo MCP Server — local JSON-RPC 2.0 stdio server.
 *
 * Gives Claude Desktop, Claude Code, Gemini CLI, Cursor, Windsurf, and
 * Antigravity full 1:1 parity with ClickVideo Studio over local `.clickdemo.json`
 * project bundles — including multimodal screenshot vision (`get_step_screenshot`),
 * atomic cursor/motion/caption/callout/backdrop/step editing, single-file HTML
 * export, and Remotion/FFmpeg asset unpacking.
 *
 * Local image renderer isolated in mcp/package.json. 100% local. Never writes non-JSON-RPC output to stdout.
 */

import { closeSync, copyFileSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, extname, join, resolve } from 'node:path';
import {
  applyDirectorPatch,
  ASPECT_RATIOS,
  BACKDROP_PRESETS,
  CALLOUT_PLACEMENTS,
  CALLOUT_STYLES,
  CALLOUT_THEMES,
  CAPTION_ANIMATIONS,
  CAPTION_POSITIONS,
  CURSOR_PRESETS,
  diagnoseDemoSession,
  extractCompactScript,
  HIGHLIGHT_STYLES,
  MOTION_PRESETS,
  normalizeDirector,
  resolveAspectViewport,
  resolveCursorStyle,
  resolveHighlightStyle,
  resolveMotionPacing,
  RIPPLE_STYLES,
} from '../packages/core/director.js';
import { buildTimeline } from '../packages/core/motion-engine.js';
import { exportInteractiveHtml, exportSessionJson, estimateExportSize } from '../packages/core/html-exporter.js';
import { addRegion, createSession, isFrameAwaitingReview, moveStepTo, removeStep, updateStep } from '../packages/core/model.js';
import { bytesToDataUrl, dataUrlToBytes, isVersionedBundle, sanitizeImportedSession } from '../packages/core/storage.js';
import { advanceProject } from '../packages/core/project-versions.js';
import { prepareExportFrames } from '../packages/core/export-safety.js';
import { renderRedactedFrame } from './raster.mjs';
import { redactMetadata } from '../packages/core/privacy-metadata.js';
import { stepFrameAssets } from '../packages/core/frame-assets.js';
import { readProject, readProjectFrames, resolveProjectAsset, writeProject } from '../packages/engine/workspace.mjs';
import { bridgeRequest, readRuntime } from '../packages/engine/bridge/client.mjs';
import { V2_TOOLS, handleV2Tool, closeBrowserSessions } from './v2-tools.mjs';
import { validateArguments } from './schema.mjs';

const SERVER_INFO = { name: 'clickdemo-mcp', version: '2.0.0' };
const PROTOCOL_VERSION = '2026-07-28';
const SUPPORTED_VERSIONS = [PROTOCOL_VERSION, '2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const PROTOCOL_META = 'io.modelcontextprotocol/protocolVersion';

function parseDefaultDir() {
  const idx = process.argv.indexOf('--dir');
  if (idx >= 0 && process.argv[idx + 1]) return resolve(process.argv[idx + 1]);
  if (process.env.CLICKDEMO_DIR) return resolve(process.env.CLICKDEMO_DIR);
  return process.cwd();
}

const DEFAULT_DIR = parseDefaultDir();
const HAS_EXPLICIT_DIR = process.argv.includes('--dir') || Boolean(process.env.CLICKDEMO_DIR);

function detectDefaultProjectDirs() {
  const found = [];
  const add = (p) => {
    if (!p) return;
    const abs = resolve(p);
    if (existsSync(abs) && !found.includes(abs)) found.push(abs);
  };
  // 1. Default desktop workspace folders under Documents/ClickVideo (and legacy ClickDemo).
  add(join(homedir(), 'Documents', 'ClickVideo'));
  add(join(homedir(), 'Documents', 'ClickDemo'));
  // 2. Read Chrome/Edge configured download folder if available (handles custom D:\Downloads etc.).
  const localAppData = process.env.LOCALAPPDATA;
  if (localAppData) {
    for (const browser of [
      join(localAppData, 'Google', 'Chrome', 'User Data', 'Default', 'Preferences'),
      join(localAppData, 'Microsoft', 'Edge', 'User Data', 'Default', 'Preferences'),
    ]) {
      try {
        if (!existsSync(browser)) continue;
        const prefs = JSON.parse(readFileSync(browser, 'utf8'));
        add(prefs?.download?.default_directory);
      } catch {
        /* ignore unreadable browser preferences */
      }
    }
  }
  // 3. Standard home Downloads + common relocated Windows drives.
  add(join(homedir(), 'Downloads'));
  if (process.platform === 'win32') {
    for (const drive of ['D:', 'E:', 'F:']) add(`${drive}\\Downloads`);
  }
  return found;
}

function searchDirs(explicitDir) {
  if (explicitDir) return [resolve(DEFAULT_DIR, String(explicitDir))];
  const dirs = [DEFAULT_DIR];
  if (!HAS_EXPLICIT_DIR) {
    for (const dir of detectDefaultProjectDirs()) {
      if (!dirs.includes(dir)) dirs.push(dir);
    }
  }
  return dirs;
}

function resolvePath(inputPath) {
  if (!inputPath) return DEFAULT_DIR;
  const direct = resolve(DEFAULT_DIR, String(inputPath));
  if (existsSync(direct)) return direct;
  if (!HAS_EXPLICIT_DIR) {
    for (const dir of detectDefaultProjectDirs()) {
      const candidate = join(dir, String(inputPath));
      if (existsSync(candidate)) return candidate;
    }
  }
  return direct;
}

const FRAME_EXT_MIME = {
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
};

function readFolderFrames(projectDir, session) {
  const framesDir = join(projectDir, 'frames');
  if (!existsSync(framesDir)) return {};
  const byStem = new Map();
  for (const name of readdirSync(framesDir)) {
    const ext = extname(name).toLowerCase();
    const mime = FRAME_EXT_MIME[ext];
    if (!mime) continue;
    const full = join(framesDir, name);
    try {
      if (!statSync(full).isFile()) continue;
      byStem.set(basename(name, extname(name)), { full, mime });
    } catch {
      /* ignore unreadable frame file */
    }
  }
  const frames = readProjectFrames({ project: session, projectDir });
  const matched = new Set();
  for (const step of session.steps || []) {
    const match = byStem.get(step.id) || (step.frameId ? byStem.get(step.frameId) : null);
    if (!match) continue;
    const stem = basename(match.full, extname(match.full));
    matched.add(stem);
    frames[step.id] = bytesToDataUrl(readFileSync(match.full), match.mime);
  }
  for (const [stem, info] of byStem.entries()) {
    if (matched.has(stem)) continue;
    frames[stem] = bytesToDataUrl(readFileSync(info.full), info.mime);
  }
  return frames;
}

function loadProject(projectPath) {
  const abs = resolvePath(projectPath);
  if (!existsSync(abs)) throw new Error(`Project file or directory not found: ${abs}`);
  const st = statSync(abs);

  let format = 'bundle';
  let projectDir = dirname(abs);
  let sessionFile = abs;
  if (st.isDirectory()) {
    const candidate = existsSync(join(abs, 'project.json')) ? join(abs, 'project.json') : join(abs, 'session.json');
    if (!existsSync(candidate)) throw new Error(`Folder workspace missing project.json or session.json: ${abs}`);
    format = basename(candidate) === 'project.json' ? 'workspace' : 'folder';
    projectDir = abs;
    sessionFile = candidate;
  } else if (['project.json', 'session.json'].includes(basename(abs)) && existsSync(join(dirname(abs), 'frames'))) {
    format = existsSync(join(dirname(abs), 'project.json')) ? 'workspace' : 'folder';
    projectDir = dirname(abs);
    if (format === 'workspace') sessionFile = join(projectDir, 'project.json');
  }

  const sourceText = readFileSync(sessionFile, 'utf8');
  const raw = JSON.parse(sourceText);
  const session = format === 'workspace' ? readProject(sessionFile).project : sanitizeImportedSession(raw);
  session.director = normalizeDirector(session.director, { stageStyle: session.stageStyle });
  const frames = format !== 'bundle'
    ? readFolderFrames(projectDir, session)
    : (raw?.frames && typeof raw.frames === 'object' ? { ...raw.frames } : {});
  return { abs: format !== 'bundle' ? projectDir : abs, format, projectDir, sessionFile, sourceText, session, frames, versioned: isVersionedBundle(raw, session), baseRevision: session.revision };
}

function atomicWrite(path, bytes) {
  mkdirSync(dirname(path), { recursive: true });
  const temp = join(dirname(path), `.${basename(path)}.${process.pid}.tmp`);
  let fd;
  try {
    fd = openSync(temp, 'w');
    writeFileSync(fd, bytes);
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    renameSync(temp, path);
  } finally {
    if (fd !== undefined) closeSync(fd);
    if (existsSync(temp)) rmSync(temp);
  }
}

function saveProject(target, session, frames) {
  if (session.historyOf) throw new Error('Restore this checkpoint in Studio before editing it.');
  const info = typeof target === 'string'
    ? {
        abs: target,
        format: existsSync(target) && statSync(target).isDirectory() ? 'folder' : 'bundle',
        projectDir: existsSync(target) && statSync(target).isDirectory() ? target : dirname(target),
      }
    : target;

  if (info.sourceText !== undefined && readFileSync(info.sessionFile, 'utf8') !== info.sourceText) {
    throw new Error('The project changed on disk. Reopen it before saving.');
  }

  if (info.format === 'workspace') {
    const saved = writeProject(info.projectDir, createSession(session), { expectedRevision: info.baseRevision, updatedBy: 'mcp' });
    Object.assign(session, saved);
    return;
  }

  if (session.revisionId && (info.format === 'folder' || info.versioned)) session = advanceProject({ ...session, updatedAt: Date.now() });

  if (info.format === 'folder') {
    mkdirSync(info.projectDir, { recursive: true });
    const framesDir = join(info.projectDir, 'frames');
    mkdirSync(framesDir, { recursive: true });
    for (const [key, dataUrl] of Object.entries(frames || {})) {
      if (typeof dataUrl !== 'string') continue;
      const match = /^data:image\/([a-z0-9+.-]+);base64,/i.exec(dataUrl);
      if (!match) continue;
      const ext = match[1].toLowerCase() === 'jpeg' ? 'jpg' : match[1].toLowerCase();
      const safeKey = basename(String(key)).replace(/[^a-z0-9_.-]/gi, '_');
      const asset = session.steps.flatMap((step) => stepFrameAssets(step).map((item) => ({ ...item, step }))).find((item) => item.key === key);
      const src = asset?.src && !asset.src.startsWith('data:') ? asset.src : `frames/${safeKey}.${ext}`;
      const filePath = resolveProjectAsset(info.projectDir, src);
      if (asset?.role === 'micro') asset.step.input.microFrames[asset.index].src = src;
      else if (asset) { asset.step.frame ||= { before: null, after: null }; asset.step.frame[asset.role] = src; }
      const nextBytes = Buffer.from(dataUrlToBytes(dataUrl));
      if (existsSync(filePath)) {
        try {
          if (readFileSync(filePath).equals(nextBytes)) continue;
        } catch {
          /* overwrite if existing file cannot be read */
        }
      }
      atomicWrite(filePath, nextBytes);
    }
    const sessionFile = join(info.projectDir, 'session.json');
    if (existsSync(sessionFile)) atomicWrite(join(info.projectDir, 'session.previous.json'), readFileSync(sessionFile));
    atomicWrite(sessionFile, exportSessionJson(createSession(session)));
    return;
  }

  mkdirSync(dirname(info.abs), { recursive: true });
  atomicWrite(info.abs, exportSessionJson(session, { frames, projectHistory: info.versioned }));
}

function findStepIndex(session, { stepIndex, stepId } = {}) {
  const steps = session.steps || [];
  if (stepId) {
    const idx = steps.findIndex((s) => s.id === stepId);
    if (idx >= 0) return idx;
  }
  if (Number.isInteger(stepIndex)) {
    const idx = stepIndex >= 1 ? stepIndex - 1 : stepIndex;
    if (idx >= 0 && idx < steps.length) return idx;
  }
  throw new Error(`Step not found (stepIndex=${stepIndex}, stepId=${stepId})`);
}

function frameDataUrlForStep(session, frames, idx) {
  const step = session.steps[idx];
  if (!step) return null;
  return frames[step.id] || frames[`f${idx}`] || frames[String(idx)] || null;
}

function checkExportFrames(session) {
  if (session.steps.some(isFrameAwaitingReview)) {
    throw new Error('Review frames awaiting desktop OCR before exporting');
  }
}

function textResult(obj) {
  return {
    content: [{ type: 'text', text: typeof obj === 'string' ? redactMetadata(obj) : JSON.stringify(redactMetadata(obj), null, 2) }],
  };
}

/* ----------------------------- MCP Tool Catalog ----------------------------- */

const LEGACY_TOOLS = [
  {
    name: 'list_projects',
    description: 'List local ClickVideo projects (.clickdemo.json bundles and workspace folders with project.json / session.json + frames/), scanning workspace, ~/Documents/ClickVideo (and legacy ClickDemo), and ~/Downloads sorted newest-first.',
    inputSchema: {
      type: 'object',
      properties: { dir: { type: 'string', description: 'Optional directory path (defaults to workspace + ~/Documents/ClickVideo + ~/Downloads).' } },
    },
  },
  {
    name: 'inspect_project',
    description: 'Inspect a ClickVideo project bundle: returns compact semantic timeline, step metadata, and full director settings (cursor, motion preset, caption/callout styling, backdrop, title cards).',
    inputSchema: {
      type: 'object',
      required: ['projectPath'],
      properties: { projectPath: { type: 'string' } },
    },
  },
  {
    name: 'get_step_screenshot',
    description: 'View the actual captured screenshot of a step as a multimodal image so you can inspect layout, check for text overlaps, and pick optimal subtitle/callout placements.',
    inputSchema: {
      type: 'object',
      required: ['projectPath'],
      properties: {
        projectPath: { type: 'string' },
        stepIndex: { type: 'integer', description: '1-based step index.' },
        stepId: { type: 'string', description: 'Optional step ID.' },
      },
    },
  },
  {
    name: 'set_cursor_style',
    description: 'Customize cursor appearance, size, colors, and click ripple style across Studio, HTML, GIF, and MP4.',
    inputSchema: {
      type: 'object',
      required: ['projectPath'],
      properties: {
        projectPath: { type: 'string' },
        preset: { type: 'string', enum: Object.keys(CURSOR_PRESETS) },
        size: { type: 'number', minimum: 0.75, maximum: 1.8 },
        fillColor: { type: 'string', description: 'Hex color e.g. #0f172a' },
        strokeColor: { type: 'string', description: 'Hex color e.g. #ffffff' },
        clickColor: { type: 'string', description: 'Hex color e.g. #38bdf8' },
        ripple: { type: 'string', enum: RIPPLE_STYLES },
        springPhysics: { type: 'boolean', description: 'Enable damped spring cursor interpolation.' },
        motionBlur: { type: 'boolean', description: 'Render velocity ghost trails during fast cursor moves.' },
        hideIdle: { type: 'boolean', description: 'Fade out cursor while resting on a step.' },
      },
    },
  },
  {
    name: 'set_highlight_style',
    description: 'Configure target highlight box style (halo, brackets, lift, outline, none), color, stroke width, padding, corner radius, pulse animation, and spotlight dimming.',
    inputSchema: {
      type: 'object',
      required: ['projectPath'],
      properties: {
        projectPath: { type: 'string' },
        style: { type: 'string', enum: HIGHLIGHT_STYLES },
        color: { type: 'string', description: 'Hex accent color e.g. #3b82f6' },
        strokeWidth: { type: 'number', minimum: 1, maximum: 5 },
        padding: { type: 'integer', minimum: 0, maximum: 16 },
        radius: { type: 'integer', minimum: 0, maximum: 24 },
        pulse: { type: 'boolean' },
        spotlightEnabled: { type: 'boolean' },
        spotlightDimOpacity: { type: 'number', minimum: 0, maximum: 0.8 },
      },
    },
  },
  {
    name: 'set_aspect_ratio',
    description: 'Set output canvas framing ratio (auto, 16:9, 9:16, 1:1, 4:3) for horizontal, square, or vertical social players.',
    inputSchema: {
      type: 'object',
      required: ['projectPath', 'aspectRatio'],
      properties: {
        projectPath: { type: 'string' },
        aspectRatio: { type: 'string', enum: ASPECT_RATIOS },
      },
    },
  },
  {
    name: 'diagnose_demo',
    description: 'Run AI Director diagnostics over a project to detect unreviewed OCR frames, unmasked PII text, form-input streaks, pacing outliers, and oversized zoom scales, returning structured issues and a ready-to-apply suggestedPatch.',
    inputSchema: {
      type: 'object',
      required: ['projectPath'],
      properties: {
        projectPath: { type: 'string' },
      },
    },
  },
  {
    name: 'set_motion_preset',
    description: 'Set the motion choreography & zoom speed template (apple-keynote, snappy-saas, cinematic, tutorial-calm, punchy-social) and global playback speed multiplier.',
    inputSchema: {
      type: 'object',
      required: ['projectPath'],
      properties: {
        projectPath: { type: 'string' },
        preset: { type: 'string', enum: Object.keys(MOTION_PRESETS) },
        speed: { type: 'number', minimum: 0.5, maximum: 2.0 },
        easing: { type: 'string', enum: ['smooth', 'spring', 'glide', 'snap', 'linear'] },
        pullOutMs: { type: 'integer', minimum: 100, maximum: 900 },
      },
    },
  },
  {
    name: 'set_caption_style',
    description: 'Customize subtitle/caption position (bottom/top/corners/custom X-Y%), font size, weight, text/background colors, opacity, border radius, max width, and animation.',
    inputSchema: {
      type: 'object',
      required: ['projectPath'],
      properties: {
        projectPath: { type: 'string' },
        position: { type: 'string', enum: CAPTION_POSITIONS },
        customX: { type: 'number', minimum: 5, maximum: 95 },
        customY: { type: 'number', minimum: 5, maximum: 95 },
        fontSize: { type: 'integer', minimum: 12, maximum: 28 },
        fontWeight: { type: 'integer', enum: [400, 500, 600, 700] },
        textColor: { type: 'string' },
        bgColor: { type: 'string' },
        bgOpacity: { type: 'number', minimum: 0, maximum: 1 },
        radius: { type: 'integer', minimum: 0, maximum: 24 },
        maxWidth: { type: 'integer', minimum: 240, maximum: 960 },
        animation: { type: 'string', enum: CAPTION_ANIMATIONS },
        template: { type: 'string', enum: ['kinetic-pop', 'apple-glass', 'dual-lang', 'minimal-outline', 'sidebar-script'] },
        avoidUiTargets: { type: 'boolean' },
        fontFamily: { type: 'string' },
        wordFontSize: { type: 'integer', minimum: 16, maximum: 120 },
      },
    },
  },
  {
    name: 'set_callout_style',
    description: 'Customize anchored floating callout mode, placement relative to target, visual theme, font size, max width, and accent color.',
    inputSchema: {
      type: 'object',
      required: ['projectPath'],
      properties: {
        projectPath: { type: 'string' },
        style: { type: 'string', enum: CALLOUT_STYLES },
        placement: { type: 'string', enum: CALLOUT_PLACEMENTS },
        theme: { type: 'string', enum: CALLOUT_THEMES },
        fontSize: { type: 'integer', minimum: 11, maximum: 18 },
        maxWidth: { type: 'integer', minimum: 200, maximum: 480 },
        accentColor: { type: 'string' },
      },
    },
  },
  {
    name: 'set_backdrop',
    description: 'Configure wallpaper backdrop preset, padding, corner radius, shadow, macOS window frame chrome, window title, and spotlight background dimming.',
    inputSchema: {
      type: 'object',
      required: ['projectPath'],
      properties: {
        projectPath: { type: 'string' },
        preset: { type: 'string', enum: Object.keys(BACKDROP_PRESETS) },
        padding: { type: 'integer', minimum: 0, maximum: 64 },
        radius: { type: 'integer', minimum: 0, maximum: 28 },
        shadow: { type: 'boolean' },
        windowChrome: { type: 'boolean' },
        windowTitle: { type: 'string' },
        spotlightEnabled: { type: 'boolean' },
        spotlightDimOpacity: { type: 'number', minimum: 0, maximum: 0.8 },
      },
    },
  },
  {
    name: 'set_title_cards',
    description: 'Configure intro and/or outro promo title cards (headline, subtitle, badge, CTA button/URL, duration).',
    inputSchema: {
      type: 'object',
      required: ['projectPath'],
      properties: {
        projectPath: { type: 'string' },
        intro: { type: 'object' },
        outro: { type: 'object' },
      },
    },
  },
  {
    name: 'update_step',
    description: 'Edit a specific step caption, note, floating callout title/body, zoom scale, timing, spotlight toggle, or click target coordinates.',
    inputSchema: {
      type: 'object',
      required: ['projectPath'],
      properties: {
        projectPath: { type: 'string' },
        stepIndex: { type: 'integer', description: '1-based step index.' },
        stepId: { type: 'string' },
        label: { type: 'string' },
        note: { type: 'string' },
        calloutTitle: { type: 'string' },
        calloutBody: { type: 'string' },
        kind: { type: 'string', enum: ['click', 'right-click', 'double-click', 'input', 'shortcut', 'pan', 'result'] },
        scale: { type: 'number', minimum: 1, maximum: 2.6 },
        zoomEnabled: { type: 'boolean' },
        highlightEnabled: { type: 'boolean' },
        durationMs: { type: 'integer', minimum: 200, maximum: 6000 },
        holdMs: { type: 'integer', minimum: 400, maximum: 12000 },
        spotlight: { type: 'boolean' },
        nx: { type: 'number', minimum: 0, maximum: 1 },
        ny: { type: 'number', minimum: 0, maximum: 1 },
      },
    },
  },
  {
    name: 'reorder_steps',
    description: 'Move a step to a new 1-based position or delete a step by 1-based index.',
    inputSchema: {
      type: 'object',
      required: ['projectPath'],
      properties: {
        projectPath: { type: 'string' },
        fromIndex: { type: 'integer', description: '1-based source step index.' },
        toIndex: { type: 'integer', description: '1-based target step index.' },
        deleteIndex: { type: 'integer', description: '1-based step index to delete.' },
      },
    },
  },
  {
    name: 'add_redaction',
    description: 'Add a manual pixelate, blur, or solid redaction rectangle (normalized 0..1 coordinates) to a step.',
    inputSchema: {
      type: 'object',
      required: ['projectPath', 'x', 'y', 'w', 'h'],
      properties: {
        projectPath: { type: 'string' },
        stepIndex: { type: 'integer' },
        stepId: { type: 'string' },
        x: { type: 'number', minimum: 0, maximum: 1 },
        y: { type: 'number', minimum: 0, maximum: 1 },
        w: { type: 'number', minimum: 0.002, maximum: 1 },
        h: { type: 'number', minimum: 0.002, maximum: 1 },
        mode: { type: 'string', enum: ['pixelate', 'blur', 'solid'] },
      },
    },
  },
  {
    name: 'apply_director_patch',
    description: 'Batch-apply a complete AI Director JSON patch (title, motion, director styles, and multiple step updates) in one call.',
    inputSchema: {
      type: 'object',
      required: ['projectPath', 'patch'],
      properties: {
        projectPath: { type: 'string' },
        patch: { description: 'Director patch object or JSON string.' },
      },
    },
  },
  {
    name: 'export_html',
    description: 'Export the edited project bundle into a self-contained, zero-backend interactive HTML file.',
    inputSchema: {
      type: 'object',
      required: ['projectPath', 'outputPath'],
      properties: {
        projectPath: { type: 'string' },
        outputPath: { type: 'string' },
        lang: { type: 'string', enum: ['zh', 'en'] },
        mode: { type: 'string', enum: ['full', 'embed'] },
        autoplay: { type: 'boolean' },
        showLabels: { type: 'boolean' },
        guided: { type: 'boolean', description: 'Enable interactive click-to-advance Guided Tour mode.' },
        theme: { type: 'string', enum: ['auto', 'dark', 'light'] },
        hideFooter: { type: 'boolean' },
      },
    },
  },
  {
    name: 'export_remotion_assets',
    description: 'Unpack clean per-step image frames (frames/step-01.webp etc.) and a complete timeline.json (with resolved director styles, camera targets, nRects, and pacing) into a folder ready for Remotion, FFmpeg, or custom video code.',
    inputSchema: {
      type: 'object',
      required: ['projectPath', 'outputDir'],
      properties: {
        projectPath: { type: 'string' },
        outputDir: { type: 'string' },
      },
    },
  },
];
const READ_ONLY_TOOLS = new Set(['list_projects', 'inspect_project', 'get_step_screenshot', 'diagnose_demo']);
export const TOOLS = [...LEGACY_TOOLS.map((tool) => ({ ...tool,
  inputSchema: { ...tool.inputSchema, properties: { ...tool.inputSchema.properties, expectedRevision: { type: 'integer', minimum: 0 }, configDir: { type: 'string' } } },
  annotations: { readOnlyHint: READ_ONLY_TOOLS.has(tool.name), destructiveHint: tool.name === 'reorder_steps', idempotentHint: READ_ONLY_TOOLS.has(tool.name), openWorldHint: false },
})), ...V2_TOOLS];

/* ------------------------------ Tool Handlers ------------------------------ */

export async function handleToolCall(name, args = {}, context = {}) {
  const tool = TOOLS.find((item) => item.name === name);
  if (!tool) throw new Error(`Unknown tool: ${name}`);
  validateArguments(args, tool.inputSchema);
  if (context.signal?.aborted) throw new Error('Operation cancelled.');
  if (args.expectedRevision !== undefined && args.projectPath && !['create_project', 'init_production'].includes(name)) {
    if (readProject(resolvePath(args.projectPath)).project.revision !== args.expectedRevision) throw new Error('The project changed. Reload before editing.');
  }
  const result = V2_TOOLS.some((item) => item.name === name)
    ? await handleV2Tool(name, args, { resolvePath, textResult, ...context })
    : await handleLegacyToolCall(name, args);
  const sanitized = { ...result, content: result.content.map((item) => {
    if (item.type !== 'text') return item;
    try { return { ...item, text: JSON.stringify(redactMetadata(JSON.parse(item.text)), null, 2) }; }
    catch { return { ...item, text: redactMetadata(item.text) }; }
  }) };
  try {
    const configDir = args.configDir || process.env.CLICKVIDEO_CONFIG_DIR, runtime = readRuntime(configDir);
    if (runtime) await bridgeRequest('/v1/activity', { runtime, method: 'POST', timeoutMs: 700,
      body: { tool: name, projectId: args.projectPath ? readProject(resolvePath(args.projectPath)).project.projectId : undefined } });
  } catch { /* The stdio server also operates without a desktop Bridge. */ }
  return sanitized;
}

async function handleLegacyToolCall(name, args = {}) {
  switch (name) {
    case 'list_projects': {
      const dirs = searchDirs(args.dir);
      const seen = new Set();
      const entries = [];
      const inspectFolderProject = (folderPath, label) => {
        if (seen.has(folderPath)) return;
        const sessionPath = existsSync(join(folderPath, 'project.json')) ? join(folderPath, 'project.json') : join(folderPath, 'session.json');
        if (!existsSync(sessionPath)) return;
        seen.add(folderPath);
        try {
          const sSt = statSync(sessionPath);
          if (!sSt.isFile() || sSt.size > 40 * 1024 * 1024) return;
          const raw = JSON.parse(readFileSync(sessionPath, 'utf8'));
          const source = raw?.session || raw;
          if ((!Array.isArray(source?.steps) && !Array.isArray(source?.tracks?.visual)) || source.historyOf) return;
          const s = createSession(source);
          const framesDir = join(folderPath, 'frames');
          let frameCount = 0;
          let totalBytes = sSt.size;
          if (existsSync(framesDir)) {
            for (const fname of readdirSync(framesDir)) {
              const ext = extname(fname).toLowerCase();
              if (!FRAME_EXT_MIME[ext]) continue;
              const fSt = statSync(join(framesDir, fname));
              if (fSt.isFile()) {
                frameCount += 1;
                totalBytes += fSt.size;
              }
            }
          }
          entries.push({
            path: folderPath,
            format: 'folder',
            title: s.title || label,
            projectId: s.projectId,
            revision: s.revision,
            sceneCount: s.tracks.visual.length,
            steps: s.steps.length,
            hasFrames: frameCount > 0,
            frameCount,
            bytes: totalBytes,
            modifiedAt: new Date(sSt.mtimeMs).toISOString(),
            _mtime: sSt.mtimeMs,
          });
        } catch {
          /* skip unreadable or non-ClickVideo session.json */
        }
      };

      for (const dir of dirs) {
        if (!existsSync(dir)) continue;
        inspectFolderProject(dir, basename(dir));
        for (const name of readdirSync(dir)) {
          const full = join(dir, name);
          try {
            const st = statSync(full);
            if (st.isDirectory()) {
              inspectFolderProject(full, name);
              continue;
            }
            if (!st.isFile() || st.size > 40 * 1024 * 1024) continue;
            if ((!name.endsWith('.clickdemo.json') && !name.endsWith('.json')) || name === 'workspace.json') continue;
            if (seen.has(full)) continue;
            seen.add(full);
            const raw = JSON.parse(readFileSync(full, 'utf8'));
            const s = raw?.session || raw;
            if (!Array.isArray(s?.steps)) continue;
            const frameCount = raw?.frames && typeof raw.frames === 'object' ? Object.keys(raw.frames).length : 0;
            entries.push({
              path: full,
              format: 'bundle',
              title: s.title || name,
              steps: s.steps.length,
              hasFrames: frameCount > 0,
              frameCount,
              bytes: st.size,
              modifiedAt: new Date(st.mtimeMs).toISOString(),
              _mtime: st.mtimeMs,
            });
          } catch {
            /* skip unreadable or non-ClickVideo entry */
          }
        }
      }
      entries.sort((a, b) => b._mtime - a._mtime);
      const projects = entries.map(({ _mtime, ...rest }) => rest);
      return textResult({ searchedDirs: dirs, latest: projects[0]?.path || null, projects });
    }

    case 'inspect_project': {
      const { abs, session, frames } = loadProject(args.projectPath);
      return textResult({
        projectPath: abs,
        frameCount: Object.keys(frames).length,
        script: extractCompactScript(session),
        schemaVersion: session.schemaVersion,
        projectId: session.projectId,
        revision: session.revision,
        canvas: session.canvas,
        tracks: session.tracks,
        scriptBlocks: session.script,
        audioCoverage: { voicedScenes: [...new Set(session.tracks.audio.voiceovers.map((track) => track.sceneId).filter(Boolean))],
          voiceCount: session.tracks.audio.voiceovers.length, bgmCount: session.tracks.audio.bgm.length },
      });
    }

    case 'get_step_screenshot': {
      const { session, frames } = loadProject(args.projectPath);
      const idx = findStepIndex(session, args);
      const step = session.steps[idx];
      if (isFrameAwaitingReview(step)) throw new Error('This frame is awaiting desktop redaction review');
      const originalUrl = frameDataUrlForStep(session, frames, idx);
      const safe = await prepareExportFrames({ ...session, steps: [step] }, { [step.id]: originalUrl }, { renderFrame: renderRedactedFrame });
      const url = safe.frames[step.id];
      const meta = {
        index: idx + 1,
        id: step.id,
        kind: step.kind,
        label: step.label,
        calloutTitle: step.calloutTitle,
        calloutBody: step.calloutBody,
        nx: step.nx,
        ny: step.ny,
        nRect: step.nRect,
        scale: step.scale,
      };
      if (!url) {
        return textResult({ ...meta, hasImage: false, note: 'No screenshot frame stored for this step.' });
      }
      const match = /^data:(image\/[a-z0-9+.-]+);base64,(.+)$/i.exec(url);
      if (!match) {
        return textResult({ ...meta, hasImage: false, note: 'Unrecognized frame data URL.' });
      }
      return {
        content: [
          { type: 'text', text: JSON.stringify({ ...meta, hasImage: true }, null, 2) },
          { type: 'image', mimeType: match[1], data: match[2] },
        ],
      };
    }

    case 'set_cursor_style': {
      const project = loadProject(args.projectPath);
      const { session, frames } = project;
      const cur = { ...session.director.cursor };
      if (args.preset !== undefined) {
        cur.preset = args.preset;
        if (args.fillColor === undefined) cur.fillColor = '';
        if (args.strokeColor === undefined) cur.strokeColor = '';
        if (args.clickColor === undefined) cur.clickColor = '';
      }
      if (args.size !== undefined) cur.size = args.size;
      if (args.fillColor !== undefined) cur.fillColor = args.fillColor;
      if (args.strokeColor !== undefined) cur.strokeColor = args.strokeColor;
      if (args.clickColor !== undefined) cur.clickColor = args.clickColor;
      if (args.ripple !== undefined) cur.ripple = args.ripple;
      if (args.springPhysics !== undefined) cur.springPhysics = Boolean(args.springPhysics);
      if (args.motionBlur !== undefined) cur.motionBlur = Boolean(args.motionBlur);
      if (args.hideIdle !== undefined) cur.hideIdle = Boolean(args.hideIdle);
      session.director = normalizeDirector({ ...session.director, cursor: cur }, { stageStyle: session.stageStyle });
      saveProject(project, session, frames);
      return textResult({ ok: true, cursor: session.director.cursor, resolved: resolveCursorStyle(session.director) });
    }

    case 'set_highlight_style': {
      const project = loadProject(args.projectPath);
      const { session, frames } = project;
      const highlight = { ...session.director.highlight };
      const spotlight = { ...session.director.spotlight };
      for (const k of ['style', 'color', 'strokeWidth', 'padding', 'radius', 'pulse']) {
        if (args[k] !== undefined) highlight[k] = args[k];
      }
      if (args.spotlightEnabled !== undefined) spotlight.enabled = args.spotlightEnabled;
      if (args.spotlightDimOpacity !== undefined) spotlight.dimOpacity = args.spotlightDimOpacity;
      session.director = normalizeDirector({ ...session.director, highlight, spotlight }, { stageStyle: session.stageStyle });
      saveProject(project, session, frames);
      return textResult({
        ok: true,
        highlight: session.director.highlight,
        spotlight: session.director.spotlight,
        resolved: resolveHighlightStyle(session.director),
      });
    }

    case 'set_aspect_ratio': {
      const project = loadProject(args.projectPath);
      const { session, frames } = project;
      if (!ASPECT_RATIOS.includes(args.aspectRatio)) {
        throw new Error(`Unsupported aspect ratio "${args.aspectRatio}". Choose from: ${ASPECT_RATIOS.join(', ')}`);
      }
      session.director = normalizeDirector({ ...session.director, aspectRatio: args.aspectRatio }, { stageStyle: session.stageStyle });
      session.canvas = { ...session.canvas, aspectRatio: args.aspectRatio, ...resolveAspectViewport(args.aspectRatio, session.viewport, 1920) };
      saveProject(project, session, frames);
      return textResult({
        ok: true,
        aspectRatio: session.director.aspectRatio,
        viewport: resolveAspectViewport(session.director.aspectRatio, session.viewport, 1600),
      });
    }

    case 'diagnose_demo': {
      const { abs, session } = loadProject(args.projectPath);
      const diagnosis = diagnoseDemoSession(session);
      return textResult({ ok: true, projectPath: abs, ...diagnosis });
    }

    case 'set_motion_preset': {
      const project = loadProject(args.projectPath);
      const { session, frames } = project;
      const pacing = { ...session.director.pacing };
      if (args.preset !== undefined) pacing.preset = args.preset;
      if (args.speed !== undefined) pacing.speed = args.speed;
      if (args.pullOutMs !== undefined) pacing.pullOutMs = args.pullOutMs;
      session.director = normalizeDirector({ ...session.director, pacing }, { stageStyle: session.stageStyle });
      if (args.easing) session.motion = args.easing;
      else if (args.preset && MOTION_PRESETS[args.preset]) session.motion = MOTION_PRESETS[args.preset].easing;
      saveProject(project, session, frames);
      return textResult({ ok: true, motion: session.motion, pacing: resolveMotionPacing(session.director) });
    }

    case 'set_caption_style': {
      const project = loadProject(args.projectPath);
      const { session, frames } = project;
      const cap = { ...session.director.caption };
      for (const k of ['position', 'customX', 'customY', 'fontSize', 'fontWeight', 'textColor', 'bgColor', 'bgOpacity', 'radius', 'maxWidth', 'animation', 'template', 'avoidUiTargets', 'fontFamily']) {
        if (args[k] !== undefined) cap[k] = args[k];
      }
      const captionStyle = { ...session.director.captionStyle,
        ...(args.template !== undefined ? { template: args.template } : {}),
        ...(args.avoidUiTargets !== undefined ? { autoAvoidTarget: args.avoidUiTargets } : {}),
        ...(args.fontFamily !== undefined ? { fontFamily: args.fontFamily } : {}),
        ...(args.wordFontSize !== undefined ? { fontSize: args.wordFontSize } : {}),
        ...(args.position !== undefined ? { position: args.position } : {}) };
      session.director = normalizeDirector({ ...session.director, caption: cap, captionStyle }, { stageStyle: session.stageStyle });
      saveProject(project, session, frames);
      return textResult({ ok: true, caption: session.director.caption, captionStyle: session.director.captionStyle });
    }

    case 'set_callout_style': {
      const project = loadProject(args.projectPath);
      const { session, frames } = project;
      const co = { ...session.director.callout };
      for (const k of ['style', 'placement', 'theme', 'fontSize', 'maxWidth', 'accentColor']) {
        if (args[k] !== undefined) co[k] = args[k];
      }
      session.director = normalizeDirector({ ...session.director, callout: co }, { stageStyle: session.stageStyle });
      saveProject(project, session, frames);
      return textResult({ ok: true, callout: session.director.callout });
    }

    case 'set_backdrop': {
      const project = loadProject(args.projectPath);
      const { session, frames } = project;
      const backdrop = { ...session.director.backdrop };
      const spotlight = { ...session.director.spotlight };
      for (const k of ['preset', 'padding', 'radius', 'shadow', 'windowChrome', 'windowTitle']) {
        if (args[k] !== undefined) backdrop[k] = args[k];
      }
      if (args.spotlightEnabled !== undefined) spotlight.enabled = args.spotlightEnabled;
      if (args.spotlightDimOpacity !== undefined) spotlight.dimOpacity = args.spotlightDimOpacity;
      session.director = normalizeDirector({ ...session.director, backdrop, spotlight }, { stageStyle: session.stageStyle });
      session.stageStyle = session.director.backdrop.preset === 'none' ? 'bleed' : 'framed';
      saveProject(project, session, frames);
      return textResult({ ok: true, backdrop: session.director.backdrop, spotlight: session.director.spotlight });
    }

    case 'set_title_cards': {
      const project = loadProject(args.projectPath);
      const { session, frames } = project;
      const intro = args.intro ? { ...session.director.intro, ...args.intro } : session.director.intro;
      const outro = args.outro ? { ...session.director.outro, ...args.outro } : session.director.outro;
      session.director = normalizeDirector({ ...session.director, intro, outro }, { stageStyle: session.stageStyle });
      saveProject(project, session, frames);
      return textResult({ ok: true, intro: session.director.intro, outro: session.director.outro });
    }

    case 'update_step': {
      const project = loadProject(args.projectPath);
      const { session, frames } = project;
      const idx = findStepIndex(session, args);
      const step = session.steps[idx];
      const patch = {};
      for (const k of ['label', 'note', 'calloutTitle', 'calloutBody', 'kind', 'scale', 'zoomEnabled', 'highlightEnabled', 'durationMs', 'holdMs', 'spotlight', 'nx', 'ny']) {
        if (args[k] !== undefined) patch[k] = args[k];
      }
      const { session: next } = updateStep(session, step.id, patch);
      saveProject(project, next, frames);
      return textResult({ ok: true, index: idx + 1, step: next.steps[idx] });
    }

    case 'reorder_steps': {
      const project = loadProject(args.projectPath);
      const { session, frames } = project;
      let next = session;
      if (Number.isInteger(args.deleteIndex)) {
        const idx = findStepIndex(session, { stepIndex: args.deleteIndex });
        const removedId = session.steps[idx].id;
        next = removeStep(session, removedId).session;
        delete frames[removedId];
      } else if (Number.isInteger(args.fromIndex) && Number.isInteger(args.toIndex)) {
        const from = findStepIndex(session, { stepIndex: args.fromIndex });
        const to = findStepIndex(session, { stepIndex: args.toIndex });
        next = moveStepTo(session, from, to).session;
      } else {
        throw new Error('Provide either deleteIndex or both fromIndex and toIndex.');
      }
      saveProject(project, next, frames);
      return textResult({ ok: true, stepCount: next.steps.length, order: next.steps.map((s, i) => ({ index: i + 1, id: s.id, label: s.label })) });
    }

    case 'add_redaction': {
      const project = loadProject(args.projectPath);
      const { session, frames } = project;
      const idx = findStepIndex(session, args);
      const step = session.steps[idx];
      const { session: next } = addRegion(session, step.id, {
        x: args.x,
        y: args.y,
        w: args.w,
        h: args.h,
        mode: args.mode || 'blur',
        source: 'manual',
      });
      saveProject(project, next, frames);
      return textResult({ ok: true, stepId: step.id, regionCount: next.steps[idx].regions.length });
    }

    case 'apply_director_patch': {
      const project = loadProject(args.projectPath);
      const { session, frames } = project;
      const res = applyDirectorPatch(session, args.patch);
      if (!res.ok) throw new Error(res.error || 'Failed to apply director patch');
      saveProject(project, res.session, frames);
      return textResult({ ok: true, summary: res.summary, warnings: res.warnings });
    }

    case 'export_html': {
      const project = loadProject(args.projectPath);
      const { session, frames } = await prepareExportFrames(project.session, project.frames, { renderFrame: renderRedactedFrame });
      const html = exportInteractiveHtml(session, {
        frames,
        lang: args.lang === 'en' ? 'en' : 'zh',
        mode: args.mode === 'embed' ? 'embed' : 'full',
        autoplay: Boolean(args.autoplay),
        showLabels: args.showLabels !== false,
        guided: Boolean(args.guided),
        theme: args.theme || 'auto',
        watermark: args.hideFooter ? false : undefined,
      });
      const outAbs = resolvePath(args.outputPath);
      mkdirSync(dirname(outAbs), { recursive: true });
      writeFileSync(outAbs, html, 'utf8');
      const size = estimateExportSize(html);
      return textResult({ ok: true, outputPath: outAbs, kb: size.kb, bytes: size.bytes });
    }

    case 'export_remotion_assets': {
      const project = loadProject(args.projectPath);
      const { session, frames } = await prepareExportFrames(project.session, project.frames, { renderFrame: renderRedactedFrame });
      const outDir = resolvePath(args.outputDir);
      const framesDir = join(outDir, 'frames');
      mkdirSync(framesDir, { recursive: true });

      const timeline = buildTimeline(session);
      const frameFiles = new Map(), frameVariants = new Map();
      session.steps.forEach((step, idx) => {
        const variants = {};
        for (const asset of stepFrameAssets(step)) {
          const url = frames[asset.key] || (asset.role === 'before' ? frameDataUrlForStep(session, frames, idx) : null);
          if (!url) continue;
          const mimeMatch = /^data:image\/([a-z0-9+.-]+);base64,/i.exec(url);
          const ext = mimeMatch ? (mimeMatch[1] === 'jpeg' ? 'jpg' : mimeMatch[1]) : 'webp';
          const suffix = asset.role === 'before' ? '' : asset.role === 'after' ? '-after' : `-micro-${asset.index}`;
          const src = `frames/step-${String(idx + 1).padStart(2, '0')}${suffix}.${ext}`;
          writeFileSync(join(outDir, src), dataUrlToBytes(url));
          variants[asset.role === 'micro' ? `micro:${asset.index}` : asset.role] = src;
          if (asset.role === 'before') frameFiles.set(step.id, src);
        }
        frameVariants.set(step.id, variants);
      });

      const exported = createSession(session), copied = new Set();
      const copyAsset = (src) => {
        if (!src || src.startsWith('data:') || copied.has(src)) return;
        const file = resolveProjectAsset(project.projectDir, src), target = resolveProjectAsset(outDir, src);
        if (!existsSync(file) || !statSync(file).isFile()) throw new Error(`Missing media asset: ${src}`);
        mkdirSync(dirname(target), { recursive: true });
        if (file !== target) copyFileSync(file, target);
        copied.add(src);
      };
      const copyTree = (folder) => {
        const file = resolveProjectAsset(project.projectDir, folder);
        if (!existsSync(file)) return;
        for (const entry of readdirSync(file, { withFileTypes: true })) {
          const src = `${folder.replace(/\/$/, '')}/${entry.name}`;
          if (entry.isDirectory()) copyTree(src); else if (entry.isFile()) copyAsset(src);
        }
      };
      for (const scene of exported.tracks.visual) {
        if (scene.type === 'capture-step') {
          const variants = frameVariants.get(scene.id) || {};
          scene.frame.before = variants.before || null; scene.frame.after = variants.after || null;
          for (const [index, frame] of (scene.input?.microFrames || []).entries()) frame.src = variants[`micro:${index}`] || null;
        } else { copyAsset(scene.entry || scene.src); if (scene.assetsBase) copyTree(scene.assetsBase); }
      }
      for (const track of [...exported.tracks.webcam, ...Object.values(exported.tracks.audio).flat()]) {
        copyAsset(track.src); copyAsset(track.wordsSrc);
      }

      const manifest = {
        format: 'clickdemo-remotion-assets',
        version: 2,
        title: session.title,
        viewport: session.viewport,
        totalMs: timeline.totalMs,
        sourceTotalMs: timeline.sourceTotalMs,
        cuts: timeline.cuts,
        canvas: session.canvas,
        tracks: exported.tracks,
        script: exported.script,
        fps: 60,
        director: timeline.director,
        cursorStyle: resolveCursorStyle(timeline.director),
        pacing: resolveMotionPacing(timeline.director),
        scenes: timeline.scenes.map((scene) => ({
          ...scene,
          frameFile: frameFiles.get(scene.id) || null,
          frameVariants: frameVariants.get(scene.id),
        })),
      };
      const timelinePath = join(outDir, 'timeline.json');
      atomicWrite(timelinePath, JSON.stringify(redactMetadata(manifest), null, 2));
      return textResult({
        ok: true,
        outputDir: outDir,
        timelinePath,
        exportedFrames: frameFiles.size,
        exportedAssets: copied.size,
        totalMs: timeline.totalMs,
      });
    }

    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

/* ----------------------------- JSON-RPC Stdio ------------------------------ */

export async function handleMessage(msg, context = {}) {
  if (!msg || typeof msg !== 'object') return null;
  const { id, method, params } = msg;

  // Notifications have no id and expect no reply.
  if (id === undefined || id === null) return null;

  try {
    const requested = params?._meta?.[PROTOCOL_META] || msg._meta?.[PROTOCOL_META];
    if (requested && !SUPPORTED_VERSIONS.includes(requested)) {
      return { jsonrpc: '2.0', id, error: { code: -32022, message: 'Unsupported protocol version', data: { supported: SUPPORTED_VERSIONS, requested } } };
    }
    const modern = requested === PROTOCOL_VERSION;
    const complete = (result) => modern ? { resultType: 'complete', ...result } : result;
    if (method === 'server/discover') {
      return { jsonrpc: '2.0', id, result: { resultType: 'complete', supportedVersions: SUPPORTED_VERSIONS,
        capabilities: { tools: {} }, ttlMs: 3600000, cacheScope: 'public', _meta: { 'io.modelcontextprotocol/serverInfo': SERVER_INFO } } };
    }
    if (method === 'initialize') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: SUPPORTED_VERSIONS.includes(params?.protocolVersion) ? params.protocolVersion : '2025-11-25',
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO,
        },
      };
    }
    if (method === 'ping') {
      return { jsonrpc: '2.0', id, result: {} };
    }
    if (method === 'tools/list') {
      return { jsonrpc: '2.0', id, result: complete({ tools: TOOLS }) };
    }
    if (method === 'tools/call') {
      const result = await handleToolCall(params?.name, params?.arguments || {}, context);
      return { jsonrpc: '2.0', id, result: complete(result) };
    }
    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    };
  } catch (err) {
    if (err.code === -32602) return { jsonrpc: '2.0', id, error: { code: -32602, message: redactMetadata(err.message) } };
    if (method === 'tools/call') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          isError: true,
          ...(params?._meta?.[PROTOCOL_META] === PROTOCOL_VERSION ? { resultType: 'complete' } : {}),
          content: [{ type: 'text', text: `Error: ${redactMetadata(err?.message || String(err))}` }],
        },
      };
    }
    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32603, message: err?.message || String(err) },
    };
  }
}

const isMain = process.argv[1] && resolve(process.argv[1]).endsWith(join('mcp', 'server.mjs'));

if (isMain) {
  let buffer = '';
  const active = new Map(), tasks = new Set();
  const send = (msg) => process.stdout.write(`${JSON.stringify(msg)}\n`);
  const dispatch = async (msg) => {
    if (msg.method === 'notifications/cancelled') { active.get(msg.params?.requestId)?.abort(); return; }
    if (msg.id === undefined || msg.id === null) return;
    if (active.has(msg.id)) { send({ jsonrpc: '2.0', id: msg.id, error: { code: -32600, message: 'Duplicate active request ID' } }); return; }
    const controller = new AbortController(); active.set(msg.id, controller);
    try {
      const reply = await handleMessage(msg, { signal: controller.signal,
        onProgress: (value) => {
          const progressToken = msg.params?._meta?.progressToken;
          if (progressToken !== undefined) send({ jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken,
            progress: value.frame ?? value.done ?? value.progress ?? 0, total: value.frameCount ?? value.total ?? 1 } });
        } });
      if (reply) send(reply);
    } finally { active.delete(msg.id); }
  };
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    buffer += chunk;
    if (buffer.length > 64 * 1024 * 1024) { buffer = ''; send({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Request exceeds 64MB' } }); return; }
    let nl;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line) continue;
      try {
        const msg = JSON.parse(line);
        const task = dispatch(msg); tasks.add(task); task.finally(() => tasks.delete(task)).catch(() => {});
      } catch (err) {
        process.stdout.write(
          `${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: `Parse error: ${err?.message || err}` } })}\n`,
        );
      }
    }
  });
  process.stdin.on('end', async () => { await Promise.allSettled([...tasks]); await closeBrowserSessions(); });
  const stop = async () => { for (const controller of active.values()) controller.abort(); await Promise.allSettled([...tasks]); await closeBrowserSessions(); process.exit(0); };
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
}
