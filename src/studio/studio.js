import { exportInteractiveHtml } from '../core/html-exporter.js';

const exportBtn = document.getElementById('export-html-btn');
const summaryEl = document.getElementById('preview-summary');

// TODO(P0): Load recorded sessions from IndexedDB via src/core/storage.js, render timeline, and support drag-to-blur + WebCodecs MP4/GIF export.
exportBtn?.addEventListener('click', () => {
  const html = exportInteractiveHtml({
    title: 'Local Studio Demo Export',
    steps: [
      { label: 'Click Connect Workspace', x: 320, y: 200, viewport: { width: 1280, height: 720 } },
    ],
  });

  const blob = new Blob([html], { type: 'text/html' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'clickdemo-export.html';
  link.click();
  URL.revokeObjectURL(url);

  if (summaryEl) {
    summaryEl.textContent = 'Exported self-contained single-file HTML demo locally.';
  }
});
