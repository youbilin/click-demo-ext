#!/usr/bin/env node
import { startBridge } from './index.mjs';
import { randomUUID } from 'node:crypto';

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

// Native responses share the parent pipe, never the browser event broadcast.
let pending = null;
function onRecording(command) {
  if (pending) throw new Error('A recorder command is in progress.');
  return new Promise((resolve, reject) => {
    const id = randomUUID();
    const timer = setTimeout(() => {
      pending = null;
      reject(new Error('No native acknowledgement. Check Desktop status before retrying.'));
    }, command.action === 'stop' ? 45000 : 8000);
    pending = { id, finish: result => { clearTimeout(timer); pending = null; resolve(result); } };
    emitIpc({ type: 'recording', id, ...command });
  });
}

const bridge = await startBridge({
  onRecording: stdioIpc ? onRecording : undefined,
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
  let buffer = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', chunk => {
    const lines = (buffer + chunk).split('\n');
    buffer = lines.pop();
    if (buffer.length > 65536) buffer = '';
    for (const line of lines) {
      let reply;
      try { reply = JSON.parse(line); } catch { continue; }
      if (pending && reply?.id === pending.id) pending.finish(reply.result);
    }
  });
  process.stdin.on('end', () => { void shutdown(); });
  process.stdin.on('close', () => { void shutdown(); });
}
