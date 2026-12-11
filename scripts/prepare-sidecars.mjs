#!/usr/bin/env node
/**
 * Prepares zero-setup Windows bundle sidecars (node.exe, ffmpeg.exe, ffprobe.exe,
 * and pruned ClickVideo Engine runtime) under `apps/desktop/src-tauri/resources/`.
 *
 * Run:
 *   node scripts/prepare-sidecars.mjs
 *   node scripts/prepare-sidecars.mjs --dry-run
 */
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_TARGET = resolve(ROOT, 'apps/desktop/src-tauri/resources');

const PRUNED_DIR_NAMES = new Set(['.cache', 'test', 'tests', '__tests__', 'docs', 'example', 'examples', '.github']);
const PRUNED_EXTENSIONS = new Set(['.map', '.d.ts', '.md', '.ts']);

function resolveExecutable(name, explicit) {
  if (explicit && existsSync(explicit)) return resolve(explicit);
  const cmd = process.platform === 'win32' ? 'where.exe' : 'which';
  const res = spawnSync(cmd, [name], { encoding: 'utf8', windowsHide: true });
  if (res.status !== 0) return null;
  const first = String(res.stdout || '').split(/\r?\n/).map((s) => s.trim()).find((line) => line && existsSync(line));
  return first ? resolve(first) : null;
}

function sha256File(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

function copyPrunedTree(srcDir, dstDir, { skipPrune = false } = {}) {
  mkdirSync(dstDir, { recursive: true });
  let count = 0;
  let bytes = 0;
  for (const entry of readdirSync(srcDir, { withFileTypes: true })) {
    const src = join(srcDir, entry.name);
    const dst = join(dstDir, entry.name);
    if (entry.isDirectory()) {
      if (!skipPrune && PRUNED_DIR_NAMES.has(entry.name)) continue;
      // Never bundle Playwright's downloaded Chromium binaries; Edge/Chrome on Windows are reused automatically.
      if (entry.name === '.local-browsers' || entry.name === 'chromium') continue;
      const sub = copyPrunedTree(src, dst, { skipPrune });
      count += sub.count;
      bytes += sub.bytes;
    } else if (entry.isFile()) {
      if (!skipPrune && [...PRUNED_EXTENSIONS].some((ext) => entry.name.endsWith(ext))) continue;
      copyFileSync(src, dst);
      count += 1;
      bytes += statSync(src).size;
    }
  }
  return { count, bytes };
}

export function prepareSidecars({
  targetDir = DEFAULT_TARGET,
  nodePath = process.env.CLICKVIDEO_BUNDLE_NODE || process.execPath,
  ffmpegPath = process.env.CLICKVIDEO_BUNDLE_FFMPEG || process.env.CLICKVIDEO_FFMPEG_PATH,
  ffprobePath = process.env.CLICKVIDEO_BUNDLE_FFPROBE || process.env.CLICKVIDEO_FFPROBE_PATH,
  dryRun = false,
  includeEngine = true,
} = {}) {
  const isWin = process.platform === 'win32';
  const nodeBin = resolveExecutable(isWin ? 'node.exe' : 'node', nodePath);
  const ffmpegBin = resolveExecutable(isWin ? 'ffmpeg.exe' : 'ffmpeg', ffmpegPath);
  const ffprobeBin = resolveExecutable(isWin ? 'ffprobe.exe' : 'ffprobe', ffprobePath);

  if (!nodeBin) throw new Error('Node binary not found for sidecar bundling.');
  if (!ffmpegBin) throw new Error('FFmpeg binary not found. Install ffmpeg or set CLICKVIDEO_BUNDLE_FFMPEG.');
  if (!ffprobeBin) throw new Error('FFprobe binary not found. Install ffprobe or set CLICKVIDEO_BUNDLE_FFPROBE.');

  const resolvedTarget = resolve(targetDir);
  const binDir = join(resolvedTarget, 'bin');
  const engineRoot = join(resolvedTarget, 'engine', 'packages');

  const manifest = {
    generatedAt: new Date().toISOString(),
    platform: process.platform,
    arch: process.arch,
    binaries: {
      node: { source: nodeBin, target: isWin ? 'bin/node.exe' : 'bin/node', size: statSync(nodeBin).size },
      ffmpeg: { source: ffmpegBin, target: isWin ? 'bin/ffmpeg.exe' : 'bin/ffmpeg', size: statSync(ffmpegBin).size },
      ffprobe: { source: ffprobeBin, target: isWin ? 'bin/ffprobe.exe' : 'bin/ffprobe', size: statSync(ffprobeBin).size },
    },
    engine: { included: includeEngine, files: 0, bytes: 0 },
  };

  if (dryRun) {
    return { dryRun: true, targetDir: resolvedTarget, manifest };
  }

  rmSync(resolvedTarget, { recursive: true, force: true });
  mkdirSync(binDir, { recursive: true });

  for (const key of ['node', 'ffmpeg', 'ffprobe']) {
    const item = manifest.binaries[key];
    const dest = join(resolvedTarget, item.target);
    copyFileSync(item.source, dest);
    item.sha256 = sha256File(dest);
    delete item.source;
  }

  if (includeEngine) {
    let totalFiles = 0;
    let totalBytes = 0;
    for (const [pkg, skipPrune] of [
      ['core', true],
      ['scene-runtime', true],
      ['visual-skills', true],
      ['engine', false],
    ]) {
      const src = join(ROOT, 'packages', pkg);
      if (!existsSync(src)) throw new Error(`Required runtime package missing: packages/${pkg}`);
      const stats = copyPrunedTree(src, join(engineRoot, pkg), { skipPrune });
      totalFiles += stats.count;
      totalBytes += stats.bytes;
    }
    manifest.engine.files = totalFiles;
    manifest.engine.bytes = totalBytes;
  }

  writeFileSync(join(resolvedTarget, 'sidecars-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  return { dryRun: false, targetDir: resolvedTarget, manifest };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dryRun = process.argv.includes('--dry-run');
  const result = prepareSidecars({ dryRun });
  console.log(
    `${dryRun ? '[dry-run] ' : ''}Prepared sidecars → ${relative(ROOT, result.targetDir) || result.targetDir} `
      + `(node=${(result.manifest.binaries.node.size / 1048576).toFixed(1)}MB, `
      + `ffmpeg=${(result.manifest.binaries.ffmpeg.size / 1048576).toFixed(1)}MB, `
      + `engine=${result.manifest.engine.files} files)`,
  );
}
