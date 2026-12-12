import { redactText } from './pii-redactor.js';

const ID_FIELDS = new Set(['id', 'originId', 'projectId', 'revisionId', 'historyOf', 'frameId', 'afterFrameId', 'captureMutationId', 'ancestors', 'sceneId', 'voiceoverId', 'takeId', 'cacheKey']);
const URL_FIELDS = new Set(['siteUrl', 'pageUrl', 'ctaUrl']);
const PRIVATE_FIELD = /(?:^|_)(?:password|passwd|secret|token|authorization|cookie|credentials?|api_key|access_key|private_key)(?:_|$)/;

/** Public recordings do not need login credentials, URL queries or fragments. */
export function sanitizePublicUrl(value) {
  if (!value) return '';
  try {
    const url = new URL(String(value));
    if (!['http:', 'https:'].includes(url.protocol)) return '';
    if (redactText(url.hostname) !== url.hostname) return '';
    url.username = '';
    url.password = '';
    url.search = '';
    url.hash = '';
    url.pathname = url.pathname.split('/').map((segment) => {
      let decoded;
      try { decoded = decodeURIComponent(segment); } catch { return ''; }
      const safe = redactText(decoded);
      return safe === decoded ? segment : encodeURIComponent(safe);
    }).join('/');
    return url.href;
  } catch {
    return '';
  }
}

/** Keep project identities and binary media intact while scrubbing every text field. */
export function redactMetadata(value, key = '', depth = 0) {
  if (depth > 16) return null;
  if (ID_FIELDS.has(key)) return value;
  const field = key.replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase();
  if (PRIVATE_FIELD.test(field)) return '[redacted]';
  if (typeof value === 'string') {
    if (['stateHash', 'renderHash', 'artifactHash', 'preflightHash', 'upstreamHash', 'buildHash', 'qaHash', 'sha256'].includes(key) && /^sha256:[a-f0-9]{64}$/.test(value)) return value;
    if (/^data:(?:image\/(?:png|jpeg|webp)|audio\/[a-z0-9.+-]+);(?:[^,]*;)?base64,/i.test(value)) return value;
    return URL_FIELDS.has(key) ? sanitizePublicUrl(value) : redactText(value);
  }
  if (Array.isArray(value)) return value.map((item) => redactMetadata(item, key, depth + 1));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).filter(([name]) => name !== 'secretRef')
    .map(([name, item]) => [name, redactMetadata(item, name, depth + 1)]));
}
