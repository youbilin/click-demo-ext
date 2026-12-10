# Privacy

The browser extension and ClickVideo Desktop process recordings locally. A portable project bundle is written to the destination you choose.

## Windows desktop storage

Desktop stores project metadata and frame files in a local workspace. It queues local Windows OCR after recording each frame, so the workspace can contain frames awaiting redaction. Studio checks the OCR status before exporting or copying captured images. If a check fails, review the frame, cover private details as needed, and confirm the review in the inspector.

## Permissions and why each one exists

| Permission | Why | What it does **not** allow |
| --- | --- | --- |
| `activeTab` | Read the current tab only after you click the toolbar icon or press the shortcut | No background access to any other tab, no history, no cookies |
| `scripting` | Inject `src/content/recorder.js` into that one tab | Cannot inject without the `activeTab` grant |
| `storage` | `chrome.storage.session` for the recording state machine, `chrome.storage.local` for four settings toggles | Both are per-extension and local |
| `unlimitedStorage` | A 20-step demo is a few MB of WebP frames | No network access implied |

There is **no** `host_permissions` and **no** `<all_urls>` anywhere in the manifest.
This is asserted by the test-suite, so a future PR cannot quietly add one.

There is **no** `tabs` permission either: the popup reads the active tab through
`chrome.tabs.query({ active: true, currentWindow: true })`, which is available to
an extension action with `activeTab` alone.

## Where data lives

| Data | Location | Lifetime |
| --- | --- | --- |
| Screenshot frames (WebP) | IndexedDB `clickdemo_db` → `frames` | Until you delete the demo |
| Sessions (steps, regions, captions) | IndexedDB `clickdemo_db` → `sessions` | Until you delete the demo |
| Recording state machine | `chrome.storage.session` | Cleared when the browser session ends |
| Four settings toggles | `chrome.storage.local` | Until you uninstall |

Deleting a demo removes its session row **and** every frame belonging to it, in a
single transaction (`deleteSession` → `deleteFrames`). Nothing is written to disk
outside the extension's own origin.

## Exported metadata

Public project JSON, agent scripts and HTML scrub visible text as well as desktop window/control names, selectors, and keystroke captions. Metadata URLs lose user credentials, query parameters and fragments; sensitive text in URL paths is redacted. Stable project/revision IDs and embedded media are preserved so project transfers remain editable. Private credential fields are replaced with a redaction marker.

## Network

The extension makes zero network requests:

- no remote fonts (`system-ui` only),
- no CDN scripts — the Studio and the exported player ship their own CSS and JS,
- no analytics, no crash reporting, no licence check,
- the only `http` string anywhere in the shipped code is the GitHub URL in the
  exported file's footer, and that is a link the user can see, not a fetch.

Exported HTML files open from `file://`, `https://`, or a `data:` URL and behave
identically because every asset is inlined.

## Why the redaction is not cosmetic

The naive implementation of "blur" is a CSS layer: `backdrop-filter: blur(12px)`
over a region of the screenshot. Anyone can open DevTools, delete that element, and
read the original pixels, because the original pixels were always in the file.

ClickVideo never does that. `applyRedactions()` reads the frame's `ImageData`,
rewrites the covered pixels (mosaic block average, box blur, or solid fill), and
the WebP encoder is fed the **rewritten** buffer. The exported file's bytes simply
do not contain the private content — there is nothing to un-hide.

When pixel verification is enabled for HTML export, Studio reports how many pixels changed where it applied new redactions. Regions marked as baked are already present in the stored screenshot.

### What it does redact automatically

E-mail addresses, API keys (`sk-…`, `ghp_…`, `AKIA…`, Google API keys), JWTs,
`Bearer` tokens, card-number-shaped digit strings, phone numbers (CN + intl),
SSN-shaped numbers, IPv4 addresses, and the full bounds of any password / e-mail /
tel / `cc-*` input on screen at click time.

### What it cannot know

PII inside a `<canvas>` chart, an `<iframe>` from another origin, or an image (an
avatar, a scanned document) is invisible to text scanning. Use the manual
drag-to-redact tool in the Studio for those — it operates on pixels, so it works on
anything that is visible.

## Threat model boundaries

ClickVideo protects against **accidental disclosure in the artifact you publish**:
you record a demo and accidentally ship a screenshot with a customer's e-mail in
it. It is not a screen-recording DLP product and makes no claim about a hostile
local process reading your Chrome profile directly — that is outside the browser
sandbox and outside this extension's reach.

## Reproducing the privacy claim

```bash
# 1. Export the sample (contains an e-mail, an API key and two redaction regions)
node scripts/export-sample.mjs

# 2. The private strings must not exist anywhere in the artifact
grep -c "alice@acme.dev" dist/sample-demo.html   # → 0
grep -c "sk_live_51H8xQ2eZvKYlo2C" dist/sample-demo.html   # → 0

# 3. No remote resource is referenced
grep -Eo 'src="https?://[^"]+' dist/sample-demo.html || echo "no remote sources"
```

The test-suite runs the same assertions on every commit.
