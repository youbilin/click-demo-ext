import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const root = new URL('../apps/desktop/src-tauri/', import.meta.url);
const read = (name) => readFileSync(new URL(name, root), 'utf8');

test('every native command participates in the application permission manifest', () => {
  const handler = read('src/lib.rs').split('tauri::generate_handler![')[1].split('])')[0];
  const commands = handler.split(',').map((name) => name.trim()).filter(Boolean).sort();
  const manifest = [...read('build.rs').split('const COMMANDS')[1].split('];')[0].matchAll(/"([a-z_]+)"/g)].map((match) => match[1]).sort();
  assert.deepEqual(manifest, commands);
  const capabilities = readdirSync(new URL('capabilities/', root)).filter((name) => name.endsWith('.json'))
    .map((name) => JSON.parse(read(`capabilities/${name}`)));
  assert.equal(capabilities.length, 4);
  for (const cap of capabilities) {
    assert.equal(cap.local, true);
    assert.equal(cap.remote, undefined);
    assert.ok(!cap.permissions.includes('core:default'));
  }
  const main = capabilities.find((cap) => cap.windows.includes('main'));
  const hud = capabilities.find((cap) => cap.windows.includes('hud'));
  const selector = capabilities.find((cap) => cap.windows.includes('selector-*'));
  const teleprompter = capabilities.find((cap) => cap.windows.includes('teleprompter'));
  assert.ok(teleprompter, 'teleprompter capability must exist');
  for (const cap of [hud, selector, teleprompter]) {
    assert.ok(!cap.permissions.includes('allow-workspace-clear'));
    assert.ok(!cap.permissions.includes('allow-workspace-delete-session'));
    assert.ok(!cap.permissions.includes('allow-desktop-save-file'));
    assert.ok(!cap.permissions.includes('allow-desktop-set-config'));
    assert.ok(!cap.permissions.includes('allow-desktop-drag-export'));
    assert.ok(!cap.permissions.includes('allow-desktop-engine-runtime'));
  }
  const all = new Set(capabilities.flatMap((cap) => cap.permissions));
  for (const cmd of commands) assert.ok(all.has(`allow-${cmd.replaceAll('_', '-')}`), cmd);
  assert.ok(main.permissions.includes('allow-workspace-commit-project'));
  assert.ok(main.permissions.includes('allow-desktop-engine-runtime'));
  assert.ok(main.permissions.includes('allow-desktop-drag-export'));
  assert.ok(main.permissions.includes('allow-desktop-teleprompter-show'));
});

test('desktop CSP permits local capture images, loopback engine and IPC while blocking remote executable content', () => {
  const { csp } = JSON.parse(read('tauri.conf.json')).app.security;
  assert.equal(csp['script-src'], "'self'");
  assert.ok(!JSON.stringify(csp).includes('unsafe-eval'));
  assert.ok(!JSON.stringify(csp).includes('https://'));
  assert.ok(csp['connect-src'].includes('http://ipc.localhost'));
  assert.ok(csp['connect-src'].includes('http://127.0.0.1:*'));
  assert.ok(csp['img-src'].includes('http://clickvideo.localhost'));
  assert.equal(csp['object-src'], "'none'");
  assert.equal(csp['frame-src'], "'self' http://127.0.0.1:*");
  assert.equal(csp['base-uri'], "'none'");
});
