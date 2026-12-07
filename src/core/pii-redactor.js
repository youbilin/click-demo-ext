const PII_RULES = [
  { type: 'email', regex: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g },
  { type: 'api_key', regex: /\b(?:sk-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{8,}|Bearer\s+[A-Za-z0-9._-]{12,})\b/g },
];

/**
 * Detects email addresses and API tokens in captured DOM text snippets.
 */
export function detectPiiMatches(text) {
  const matches = [];
  for (const rule of PII_RULES) {
    const regex = new RegExp(rule.regex.source, rule.regex.flags);
    let match = regex.exec(text);
    while (match !== null) {
      matches.push({
        type: rule.type,
        value: match[0],
        index: match.index,
      });
      match = regex.exec(text);
    }
  }
  return matches;
}

/**
 * Redacts detected PII spans with deterministic mask blocks.
 * TODO(P1): Add DOM bounding-box blur regions and click-to-blur manual region list.
 */
export function redactText(text) {
  let output = text;
  for (const rule of PII_RULES) {
    output = output.replace(rule.regex, '[REDACTED]');
  }
  return output;
}
