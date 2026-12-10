import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { projectKey } from '../../core/model.js';
import { atomicWrite } from '../workspace.mjs';
import { DEFAULT_CONFIG_DIR, protectLocalBytes, unprotectLocalBytes } from '../config/index.mjs';

/** Login cookies and IndexedDB state stay encrypted and outside projects/exports. */
export function createAuthStore({ configDir = DEFAULT_CONFIG_DIR, adapter = { protect: protectLocalBytes, unprotect: unprotectLocalBytes } } = {}) {
  const file = (profile) => { if (!projectKey(profile)) throw new Error('Invalid authentication profile.'); return join(resolve(configDir), 'auth-state', `${profile}.bin`); };
  return {
    async save(profile, state) {
      const bytes = Buffer.from(JSON.stringify(state)); if (bytes.length > 8 * 1024 * 1024) throw new Error('Authentication state is too large.');
      atomicWrite(file(profile), await adapter.protect(bytes)); return { profile, encrypted: true };
    },
    async load(profile) { const path = file(profile); return existsSync(path) ? JSON.parse(Buffer.from(await adapter.unprotect(readFileSync(path))).toString('utf8')) : undefined; },
    has(profile) { return existsSync(file(profile)); },
  };
}
