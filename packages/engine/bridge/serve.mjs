#!/usr/bin/env node
import { startBridge } from './index.mjs';

function argValue(flag) {
  const index = process.argv.indexOf(flag);
  return index >= 0 && index + 1 < process.argv.length ? process.argv[index + 1] : undefined;
}

const stdioIpc = process.argv.includes('--stdio-ipc');
const portArg = argValue('--port');
const parsedPort = portArg !== undefined ? Number(portArg) : undefined;
const emitIpc = (payload) => {
  if (!stdioIpc) return;
  try {
    process.stdout.write(`${JSON.stringify(payload)}\n`);
  } catch {
    /* Parent pipe closed during shutdown. */
  }
};

const bridge = await startBridge({
  configDir: argValue('--config-dir'),
  workspaceDir: argValue('--workspace'),
  studioDir: argValue('--studio-dir'),
  ...(Number.isInteger(parsedPort) && parsedPort >= 0 ? { port: parsedPort } : {}),
  onOpenProject: (project) => emitIpc({
    type: 'event',
    event: { type: 'project.open', projectId: project.projectId },
  }),
  onTeleprompter: (payload) => emitIpc({
    type: 'event',
    event: { type: 'teleprompter.launch', ...payload },
  }),
});

if (stdioIpc) {
  emitIpc({
    type: 'ready',
    runtime: {
      port: bridge.runtime.port,
      token: bridge.runtime.token,
      workspaceDir: bridge.runtime.workspaceDir,
      instanceId: bridge.runtime.instanceId,
      pid: bridge.runtime.pid,
    },
  });
} else {
  console.error(`ClickVideo Engine listening on 127.0.0.1:${bridge.runtime.port}`);
  console.error(`Pairing code: ${bridge.pairingCode}`);
}

let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  try {
    await bridge.close();
  } finally {
    process.exit(0);
  }
}

process.on('SIGINT', () => { void shutdown(); });
process.on('SIGTERM', () => { void shutdown(); });

if (stdioIpc) {
  process.stdin.resume();
  process.stdin.on('end', () => { void shutdown(); });
  process.stdin.on('close', () => { void shutdown(); });
}
