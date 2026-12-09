/**
 * Desktop entry bootstrapper for Tauri WebView2.
 *
 * Installs the Tauri PlatformAdapter and LocalFS StorageBackend before loading
 * Studio so Studio runs transparently against local workspace folders.
 */

import { setCustomBackend } from '../../../packages/core/storage.js';
import { setPlatformAdapter } from '../../../packages/studio/adapter.js';
import { createTauriAdapter, createTauriStorageBackend } from './tauri-adapter.js';

if (typeof window !== 'undefined' && window.__TAURI__) {
  const adapter = createTauriAdapter();
  const backend = createTauriStorageBackend();
  setCustomBackend(backend);
  setPlatformAdapter(adapter);
  globalThis.__CLICKDEMO_ADAPTER__ = adapter;
}

await import('../../../packages/studio/studio.js');
