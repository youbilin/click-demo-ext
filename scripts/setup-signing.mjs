#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const key = resolve(process.argv[2] || `${homedir()}/.clickvideo-signing/updater.key`);
if (key.toLowerCase().startsWith((root + sep).toLowerCase())) throw new Error('Keep the private update key outside the repository.');
const configFile = resolve(root, 'apps/desktop/src-tauri/tauri.conf.json');
const config = JSON.parse(readFileSync(configFile, 'utf8'));
const cli = resolve(root, 'tooling/node_modules/@tauri-apps/cli/tauri.js');
if (!existsSync(cli)) throw new Error('Install release tools with npm ci --prefix tooling.');
if (!existsSync(key)) {
  if (config.plugins?.updater?.pubkey) throw new Error('An update public key is already configured. Restore its private key instead of replacing it.');
  mkdirSync(dirname(key), { recursive: true });
  const result = spawnSync(process.execPath, [cli, 'signer', 'generate', '--ci', '-w', key, '-p', process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD || ''], { encoding: 'utf8', stdio: 'pipe' });
  if (result.status !== 0) throw new Error('Could not generate the local signing key.');
}
const pubkey = readFileSync(`${key}.pub`, 'utf8').trim();
if (config.plugins?.updater?.pubkey && config.plugins.updater.pubkey !== pubkey) throw new Error('This signing key does not match the installed app public key.');
config.bundle.createUpdaterArtifacts = true;
config.plugins ||= {};
config.plugins.updater = {
  ...config.plugins.updater, pubkey, requireSignedVersion: true,
  endpoints: ['https://github.com/youbilin/click-demo-ext/releases/latest/download/latest.json'],
};
writeFileSync(configFile, `${JSON.stringify(config, null, 2)}\n`);
console.log(`Configured the update public key. Private key retained outside Git: ${key}`);
