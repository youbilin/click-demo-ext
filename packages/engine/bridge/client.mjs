import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_CONFIG_DIR } from '../config/index.mjs';

export function readRuntime(configDir = DEFAULT_CONFIG_DIR) {
  const file = join(configDir, 'runtime.json'); if (!existsSync(file)) return null;
  const runtime = JSON.parse(readFileSync(file, 'utf8'));
  if (!Number.isInteger(runtime.port) || runtime.port < 1 || runtime.port > 65535 || typeof runtime.token !== 'string') throw new Error('Invalid Engine runtime configuration.');
  return runtime;
}
export async function bridgeRequest(path, { configDir, runtime = readRuntime(configDir), method = 'GET', body, timeoutMs = 15000 } = {}) {
  if (!runtime) throw new Error('Open the desktop Studio or start the local Engine first.');
  if (!path.startsWith('/v1/') || path.includes('..')) throw new Error('Invalid bridge endpoint.');
  const response = await fetch(`http://127.0.0.1:${runtime.port}${path}`, { method, headers: { Authorization: `Bearer ${runtime.token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(timeoutMs) });
  const result = await response.json(); if (!response.ok) throw new Error(result.error || `Engine request failed (${response.status}).`); return result;
}
