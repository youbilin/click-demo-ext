import { pathToFileURL } from 'node:url';
import { computeZoomKeyframe } from './motion-engine.js';
import { redactText } from './pii-redactor.js';

function escapeHtml(text) {
  return String(text)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/**
 * Exports a demo session as a zero-dependency, self-contained single-file interactive HTML.
 */
export function exportInteractiveHtml(session) {
  const safeTitle = escapeHtml(session.title || 'Interactive Product Demo');
  const steps = (session.steps || []).map((step, index) => ({
    index,
    label: redactText(step.label || `Step ${index + 1}`),
    x: step.x ?? 640,
    y: step.y ?? 360,
    zoom: computeZoomKeyframe({ x: step.x ?? 640, y: step.y ?? 360 }, step.viewport, step.scale ?? 1.6),
  }));

  const embeddedPayload = JSON.stringify(steps).replaceAll('</script>', '<\\/script>');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${safeTitle}</title>
  <style>
    body { margin: 0; font-family: system-ui, sans-serif; background: #0b1020; color: #f8fafc; padding: 24px; }
    .stage { max-width: 900px; margin: 0 auto; background: #111827; border: 1px solid #1f2937; border-radius: 12px; padding: 20px; }
    .viewport { position: relative; height: 320px; border-radius: 8px; background: #1e293b; overflow: hidden; display: flex; align-items: center; justify-content: center; transition: transform 450ms cubic-bezier(0.22, 1, 0.36, 1); }
    .controls { display: flex; gap: 8px; align-items: center; justify-content: space-between; margin-top: 16px; }
    button { background: #38bdf8; color: #0f172a; border: 0; border-radius: 6px; padding: 8px 14px; font-weight: 600; cursor: pointer; }
  </style>
</head>
<body>
  <div class="stage">
    <h1>${safeTitle}</h1>
    <div id="viewport" class="viewport"><span id="step-label">Ready</span></div>
    <div class="controls">
      <button id="prev-btn" type="button">Previous</button>
      <span id="counter"></span>
      <button id="next-btn" type="button">Next Step</button>
    </div>
  </div>
  <script type="application/json" id="clickdemo-steps">${embeddedPayload}</script>
  <script>
    (function initDemo() {
      const steps = JSON.parse(document.getElementById('clickdemo-steps').textContent || '[]');
      let current = 0;
      const viewport = document.getElementById('viewport');
      const label = document.getElementById('step-label');
      const counter = document.getElementById('counter');

      function render() {
        if (!steps.length) {
          counter.textContent = '0 / 0';
          return;
        }
        const s = steps[current];
        label.textContent = s.label;
        counter.textContent = (current + 1) + ' / ' + steps.length;
        viewport.style.transformOrigin = s.zoom.originXPercent + '% ' + s.zoom.originYPercent + '%';
        viewport.style.transform = 'scale(' + s.zoom.scale + ')';
      }

      document.getElementById('prev-btn').addEventListener('click', () => {
        if (current > 0) { current -= 1; render(); }
      });
      document.getElementById('next-btn').addEventListener('click', () => {
        if (current + 1 < steps.length) { current += 1; render(); }
      });
      render();
    })();
  </script>
</body>
</html>
`;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url && process.argv.includes('--sample')) {
  const html = exportInteractiveHtml({
    title: 'Sample Product Tour',
    steps: [
      { label: 'Click Connect Workspace (user@example.com)', x: 320, y: 180, viewport: { width: 1280, height: 720 } },
      { label: 'Paste API token sk-demo123456789', x: 760, y: 410, viewport: { width: 1280, height: 720 } },
    ],
  });
  console.log(`Generated self-contained interactive HTML (${Buffer.byteLength(html, 'utf8')} bytes, 2 steps).`);
}
