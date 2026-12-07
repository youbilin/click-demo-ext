# Privacy & Minimal Permissions Policy

`click-demo-ext` is 100% client-side and zero-backend:

- **Minimal Manifest V3 Permissions**: Uses `activeTab`, `storage`, and `scripting` only — never requests `<all_urls>` background page scraping.
- **IndexedDB Local Storage**: All captured frames, DOM hotspots, and redacted demo sessions remain inside the user's local browser IndexedDB.
- **Zero Cloud Upload**: No accounts, no tracking pixels, no watermarked SaaS storage, and zero outbound network requests.
- **Built-in PII Redaction**: Emails and common API tokens are masked before exporting single-file HTML demos.
