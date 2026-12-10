#!/usr/bin/env node
import { startBridge } from './index.mjs';
const configIndex = process.argv.indexOf('--config-dir'), workspaceIndex = process.argv.indexOf('--workspace');
const bridge = await startBridge({ configDir: configIndex >= 0 ? process.argv[configIndex + 1] : undefined, workspaceDir: workspaceIndex >= 0 ? process.argv[workspaceIndex + 1] : undefined });
console.error(`ClickVideo Engine listening on 127.0.0.1:${bridge.runtime.port}`);
console.error(`Pairing code: ${bridge.pairingCode}`);
process.on('SIGINT', async () => { await bridge.close(); process.exit(0); });
process.on('SIGTERM', async () => { await bridge.close(); process.exit(0); });
