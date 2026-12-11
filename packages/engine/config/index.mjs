import { createHash, randomUUID } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { DEFAULT_WORKSPACE } from '../workspace.mjs';

export const DEFAULT_CONFIG_DIR = join(homedir(), '.clickvideo');
export const DEFAULT_CONFIG = {
  configVersion: 2, revision: 0, workspaceDir: DEFAULT_WORKSPACE,
  providers: {
    dashscope: { baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', secretRef: '' },
    tts: { activeProvider: 'edge-tts-builtin',
      openaiCompatible: { baseUrl: '', secretRef: '', model: 'cosyvoice-v2', voice: 'longxiaochun', speed: 1.12, extraHeaders: {}, extraBody: {} },
      dashscopeTts: { baseUrl: '', secretRef: '', model: 'qwen-audio-3.1-tts-flash', voice: 'longanhuan_v3.1', speed: 1.05, format: 'mp3', sampleRate: 24000, useSharedDashScope: true, extraHeaders: {}, extraBody: {} },
      edgeTts: { mode: 'builtin', pythonBin: 'python', voice: 'zh-CN-YunxiNeural', rate: '+10%', pitch: '+0Hz' },
      customScript: { command: '', args: [], voice: 'default', speed: 1 } },
    imageGen: { agentCallPolicy: 'delegate-to-agent', activeProvider: 'procedural',
      openaiCompatible: { baseUrl: '', secretRef: '', model: 'gpt-image-1' },
      dashscopeImage: { baseUrl: '', secretRef: '', model: 'wanx2.1-t2i-turbo', useSharedDashScope: true } },
    asr: { activeProvider: 'script-vad', scriptAwareCorrection: true, autoDetectRetakes: true,
      sensevoiceOnnx: { autoDownload: true, modelId: 'sensevoice-int8-2025-09-09', numThreads: 2 },
      openaiCompatible: { baseUrl: '', secretRef: '', model: 'whisper-1' },
      dashscopeAsr: { baseUrl: '', secretRef: '', model: 'paraformer-realtime-v2', useSharedDashScope: true } },
  },
  stylePresets: { defaultTheme: 'obsidian-glass', defaultAspectRatio: '16:9', defaultCameraMode: 'calm',
    defaultCaptionTemplate: 'kinetic-pop', ttsStylePrompt: '', imageStylePrompt: 'Clean architectural backdrop, subtle light, no text or UI',
    imageNegativePrompt: 'text, watermark, letters, clutter', brandKit: { authorName: '', logoPath: '', portraitLibrary: [] } },
  bridge: { port: 17890, allowedOrigins: ['tauri://localhost', 'http://tauri.localhost', 'https://tauri.localhost'] },
};

export function atomicConfigWrite(file, value) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  const fd = openSync(temporary, 'wx', 0o600);
  try { writeFileSync(fd, typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value, null, 2)); fsyncSync(fd); }
  finally { closeSync(fd); }
  try { renameSync(temporary, file); } finally { if (existsSync(temporary)) unlinkSync(temporary); }
}

function merge(base, patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return structuredClone(patch ?? base);
  const result = structuredClone(base || {});
  for (const [key, value] of Object.entries(patch)) {
    if (['__proto__', 'constructor', 'prototype'].includes(key)) throw new Error('Invalid configuration key.');
    result[key] = value && typeof value === 'object' && !Array.isArray(value) ? merge(result[key], value) : structuredClone(value);
  }
  return result;
}

function rejectPlainSecrets(value, key = '') {
  if (/(?:^|[-_])(?:api[-_]?key|access[-_]?key|password|authorization|cookie|credentials?|token)(?:$|[-_])/i.test(key)) throw new Error('Store credentials in the OS vault and use secretRef.');
  if (value && typeof value === 'object') for (const [name, item] of Object.entries(value)) rejectPlainSecrets(item, name);
}

export function validateProviderUrl(raw) {
  if (!raw) return '';
  const url = new URL(raw);
  if (url.username || url.password || url.search || url.hash) throw new Error('Provider URLs must not contain credentials, queries or fragments.');
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (!['https:', 'wss:'].includes(url.protocol) && !(['http:', 'ws:'].includes(url.protocol) && local)) throw new Error('Use HTTPS/WSS or a local loopback provider.');
  return url.href.replace(/\/$/, '');
}

export function readUserConfig(configDir = DEFAULT_CONFIG_DIR) {
  const file = join(resolve(configDir), 'app-config.json');
  const raw = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  if (Number(raw.configVersion) > 2) throw new Error('Unsupported app configuration version.');
  rejectPlainSecrets(raw);
  return merge(DEFAULT_CONFIG, raw);
}

export function writeUserConfig(patch, { configDir = DEFAULT_CONFIG_DIR, expectedRevision } = {}) {
  rejectPlainSecrets(patch);
  const root = resolve(configDir); mkdirSync(root, { recursive: true });
  const lock = join(root, 'config.lock');
  let fd;
  try { fd = openSync(lock, 'wx', 0o600); } catch { throw new Error('Configuration is being updated. Try again.'); }
  try {
    const current = readUserConfig(root);
    if (expectedRevision !== undefined && current.revision !== expectedRevision) throw new Error('The configuration changed. Reload before saving.');
    const next = merge(current, patch);
    next.configVersion = 2; next.revision = current.revision + 1;
    if (next.providers.dashscope) next.providers.dashscope.baseUrl = validateProviderUrl(next.providers.dashscope.baseUrl);
    for (const provider of Object.values(next.providers)) {
      if (provider.openaiCompatible) provider.openaiCompatible.baseUrl = validateProviderUrl(provider.openaiCompatible.baseUrl);
      if (provider.dashscopeTts) provider.dashscopeTts.baseUrl = validateProviderUrl(provider.dashscopeTts.baseUrl);
      if (provider.dashscopeImage) provider.dashscopeImage.baseUrl = validateProviderUrl(provider.dashscopeImage.baseUrl);
      if (provider.dashscopeAsr) provider.dashscopeAsr.baseUrl = validateProviderUrl(provider.dashscopeAsr.baseUrl);
    }
    if (!['openai-compatible', 'dashscope-tts', 'edge-tts-builtin', 'edge-tts-python', 'custom-script'].includes(next.providers.tts.activeProvider)) throw new Error('Unknown TTS provider.');
    if (!['procedural', 'openai-compatible', 'dashscope-image'].includes(next.providers.imageGen.activeProvider)) throw new Error('Unknown image provider.');
    if (!['script-vad', 'sensevoice-onnx', 'openai-compatible', 'dashscope-asr'].includes(next.providers.asr.activeProvider)) throw new Error('Unknown ASR provider.');
    next.workspaceDir = resolve(next.workspaceDir);
    atomicConfigWrite(join(root, 'app-config.json'), next);
    return next;
  } finally { closeSync(fd); unlinkSync(lock); }
}

// The plaintext travels over a pipe, never a command argument or a config file.
const DPAPI_SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$request = [Console]::In.ReadToEnd() | ConvertFrom-Json
$bytes = [Convert]::FromBase64String($request.data)
$entropy = [Text.Encoding]::UTF8.GetBytes('ClickVideo-v2')
$scope = [Security.Cryptography.DataProtectionScope]::CurrentUser
if ($request.action -eq 'protect') { $result = [Security.Cryptography.ProtectedData]::Protect($bytes, $entropy, $scope) }
else { $result = [Security.Cryptography.ProtectedData]::Unprotect($bytes, $entropy, $scope) }
[Console]::Out.Write([Convert]::ToBase64String($result))
`;

function dpapi(action, bytes) {
  if (process.platform !== 'win32') throw new Error('An OS secret-store adapter is required on this platform.');
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', DPAPI_SCRIPT], {
    input: JSON.stringify({ action, data: Buffer.from(bytes).toString('base64') }), encoding: 'utf8', windowsHide: true, timeout: 15000,
  });
  if (result.status !== 0) throw new Error('The OS credential vault operation failed.');
  return Buffer.from(result.stdout.trim(), 'base64');
}

export async function protectLocalBytes(bytes) { return dpapi('protect', bytes); }
export async function unprotectLocalBytes(bytes) { return dpapi('unprotect', bytes); }

export function createSecretStore(configDir = DEFAULT_CONFIG_DIR, adapter = { protect: (bytes) => dpapi('protect', bytes), unprotect: (bytes) => dpapi('unprotect', bytes) }) {
  const root = join(resolve(configDir), 'secrets');
  const fileFor = (ref) => {
    if (typeof ref !== 'string' || !/^clickvideo:[a-z0-9:_-]{1,160}$/i.test(ref)) throw new Error('Invalid secret reference.');
    return join(root, `${createHash('sha256').update(ref).digest('hex')}.bin`);
  };
  return {
    async set(ref, secret) {
      if (typeof secret !== 'string' || !secret || secret.length > 16000) throw new Error('Invalid credential.');
      const file = fileFor(ref); mkdirSync(root, { recursive: true });
      const encrypted = await adapter.protect(Buffer.from(secret, 'utf8'));
      atomicConfigWrite(file, Buffer.from(encrypted)); return { secretRef: ref };
    },
    async get(ref) { if (!ref) return null; const file = fileFor(ref); return existsSync(file) ? Buffer.from(await adapter.unprotect(readFileSync(file))).toString('utf8') : null; },
    has(ref) { return Boolean(ref && existsSync(fileFor(ref))); },
    delete(ref) { const file = fileFor(ref); if (existsSync(file)) unlinkSync(file); return true; },
  };
}

export function resolveDashScopeProfile(config, sub = {}) {
  const shared = config?.providers?.dashscope || {};
  const useShared = sub?.useSharedDashScope !== false;
  const baseUrl = validateProviderUrl((sub?.baseUrl || (useShared ? shared.baseUrl : '')) || 'https://dashscope.aliyuncs.com/compatible-mode/v1');
  const secretRef = sub?.secretRef || (useShared ? shared.secretRef : '') || '';
  return { ...sub, baseUrl, secretRef };
}

export function getUserPresets(configDir = DEFAULT_CONFIG_DIR) {
  const config = readUserConfig(configDir);
  const vault = createSecretStore(configDir);
  const clean = (value) => Array.isArray(value) ? value.map(clean) : value && typeof value === 'object'
    ? Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'secretRef').map(([key, item]) => [key, clean(item)])) : value;
  const result = clean(config);
  const sharedHasKey = vault.has(config.providers.dashscope?.secretRef);
  if (result.providers.dashscope) result.providers.dashscope.hasCredential = sharedHasKey;
  for (const [name, provider] of Object.entries(config.providers)) {
    if (provider.openaiCompatible) result.providers[name].openaiCompatible.hasCredential = vault.has(provider.openaiCompatible.secretRef);
    if (provider.dashscopeTts) result.providers[name].dashscopeTts.hasCredential = vault.has(provider.dashscopeTts.secretRef) || (provider.dashscopeTts.useSharedDashScope !== false && sharedHasKey);
    if (provider.dashscopeImage) result.providers[name].dashscopeImage.hasCredential = vault.has(provider.dashscopeImage.secretRef) || (provider.dashscopeImage.useSharedDashScope !== false && sharedHasKey);
    if (provider.dashscopeAsr) result.providers[name].dashscopeAsr.hasCredential = vault.has(provider.dashscopeAsr.secretRef) || (provider.dashscopeAsr.useSharedDashScope !== false && sharedHasKey);
  }
  return result;
}
