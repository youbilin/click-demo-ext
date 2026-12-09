import test from 'node:test';
import assert from 'node:assert/strict';
import { createSession } from '../packages/core/model.js';
import { exportInteractiveHtml, exportSessionJson } from '../packages/core/html-exporter.js';
import { extractCompactScript } from '../packages/core/director.js';
import { redactMetadata, sanitizePublicUrl } from '../packages/core/privacy-metadata.js';

test('public URLs remove credentials, queries and fragments and redact encoded sensitive path segments', () => {
  const safe = sanitizePublicUrl('https://user:password@example.com/team/alice%40example.com?token=opaque-secret#private-token');
  assert.ok(safe.startsWith('https://example.com/team/'));
  assert.ok(!safe.includes('alice') && !safe.includes('password') && !safe.includes('opaque-secret') && !safe.includes('#'));
  assert.equal(sanitizePublicUrl('file:///C:/Users/private/project.html'), '');
  assert.equal(sanitizePublicUrl('https://example.com/tutorial/intro'), 'https://example.com/tutorial/intro');
});

test('project JSON and agent scripts scrub metadata without changing revision identities or media', () => {
  const audio = 'data:audio/webm;base64,QUJD';
  const session = createSession({
    id: 'session_private', revisionId: 'revision_private', ancestors: ['revision_parent'],
    siteUrl: 'https://example.com/?email=alice%40example.com&token=opaque-secret',
    steps: [{
      id: 'step_private', pageUrl: 'https://example.com/team?email=alice@example.com',
      selector: 'button[aria-label="alice@example.com"]',
      desktop: { appName: 'Editor', windowTitle: 'alice@example.com', controlName: 'alice@example.com' },
      audio: { dataUrl: audio, durationMs: 1000 },
    }],
  });
  const source = JSON.stringify(session);
  const json = exportSessionJson(session);
  const compact = JSON.stringify(extractCompactScript(session));
  for (const text of [json, compact]) {
    assert.ok(!text.includes('alice@example.com') && !text.includes('alice%40example.com') && !text.includes('opaque-secret'));
  }
  const result = JSON.parse(json);
  assert.equal(result.id, session.id);
  assert.equal(result.revisionId, session.revisionId);
  assert.deepEqual(result.ancestors, session.ancestors);
  assert.equal(result.steps[0].audio.dataUrl, audio);
  assert.equal(result.siteUrl, 'https://example.com/');
  assert.equal(JSON.stringify(session), source);
});

test('metadata scrub removes nested credential fields and HTML cannot serialize private director URLs', () => {
  const value = redactMetadata({ privateKey: 'opaque', extra: { accessToken: 'opaque', harmless: 'hello' } });
  assert.equal(value.privateKey, '[redacted]');
  assert.equal(value.extra.accessToken, '[redacted]');
  assert.equal(value.extra.harmless, 'hello');
  const session = createSession({
    director: { outro: { enabled: true, ctaUrl: 'https://example.com/?access_token=opaque-secret', title: 'All done' } },
    steps: [{ keystroke: { display: 'alice@example.com', keys: ['alice@example.com'] } }],
  });
  const html = exportInteractiveHtml(session);
  assert.ok(!html.includes('opaque-secret') && !html.includes('alice@example.com'));
});
