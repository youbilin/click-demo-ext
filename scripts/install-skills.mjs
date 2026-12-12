#!/usr/bin/env node
/**
 * Cross-Agent Skill Installer for ClickVideo v4.
 *
 * Installs the 4 modular ClickVideo Agent Skills (`clickvideo-workflow`, `clickvideo-style`,
 * `clickvideo-motion`, `clickvideo-sound`) into detected local Agent skill directories:
 *   - ~/.claude/skills
 *   - ~/.codex/skills
 *   - ~/.gemini/config/skills
 *   - ~/.agents/skills
 *
 * Windows-friendly by default: uses atomic directory copy with `.clickvideo-skill.json`
 * version fingerprint (no admin/Developer Mode required). Supports `--link`, `--dry-run`,
 * and `--targets claude,codex,gemini,agents`. Never touches any other user skill!
 */

import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE_ROOT = join(ROOT, 'packages/visual-skills/skills');
export const SKILL_NAMES = Object.freeze([
  'clickvideo-workflow',
  'clickvideo-story',
  'clickvideo-style',
  'clickvideo-motion',
  'clickvideo-sound',
]);

export function resolveTargetMap(home = homedir()) {
  return {
    claude: { root: join(home, '.claude'), skillsDir: join(home, '.claude', 'skills') },
    codex: { root: join(home, '.codex'), skillsDir: join(home, '.codex', 'skills') },
    gemini: { root: join(home, '.gemini'), skillsDir: join(home, '.gemini', 'config', 'skills') },
    agents: { root: join(home, '.agents'), skillsDir: join(home, '.agents', 'skills') },
  };
}

export function installClickVideoSkills({
  home = homedir(),
  targets = null,
  link = false,
  dryRun = false,
  sourceRoot = SOURCE_ROOT,
} = {}) {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  const targetMap = resolveTargetMap(home);
  const selectedKeys = targets && targets.length
    ? targets.filter((k) => Boolean(targetMap[k]))
    : Object.entries(targetMap)
        .filter(([key, info]) => key === 'claude' || existsSync(info.root))
        .map(([key]) => key);

  const installed = [];
  for (const key of selectedKeys) {
    const destBase = targetMap[key].skillsDir;
    if (!dryRun) mkdirSync(destBase, { recursive: true });
    for (const skill of SKILL_NAMES) {
      const src = join(sourceRoot, skill);
      if (!existsSync(join(src, 'SKILL.md'))) throw new Error(`Missing source skill: ${src}`);
      const dest = join(destBase, skill);
      const entry = { target: key, skill, src, dest, mode: link ? 'symlink' : 'copy', dryRun };
      if (!dryRun) {
        if (existsSync(dest) || isSymlink(dest)) {
          rmSync(dest, { recursive: true, force: true });
        }
        if (link) {
          symlinkSync(src, dest, process.platform === 'win32' ? 'junction' : 'dir');
        } else {
          cpSync(src, dest, { recursive: true, force: true });
          writeFileSync(
            join(dest, '.clickvideo-skill.json'),
            JSON.stringify({ skill, version: pkg.version, installedAt: new Date().toISOString(), source: src }, null, 2) + '\n',
            'utf8',
          );
        }
      }
      installed.push(entry);
    }
  }
  return { targets: selectedKeys, installed };
}

function isSymlink(p) {
  try { return lstatSync(p).isSymbolicLink(); } catch { return false; }
}

if (resolve(process.argv[1] || '') === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const link = args.includes('--link');
  const tIdx = args.indexOf('--targets');
  const targets = tIdx >= 0 && args[tIdx + 1]
    ? args[tIdx + 1].split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)
    : null;
  const result = installClickVideoSkills({ targets, link, dryRun });
  console.log(`${dryRun ? '[DRY RUN] ' : ''}Installed ${result.installed.length} skill entries across targets: ${result.targets.join(', ') || 'none'}`);
  for (const item of result.installed) {
    console.log(`  [${item.target}] ${item.skill} -> ${item.dest} (${item.mode})`);
  }
}
