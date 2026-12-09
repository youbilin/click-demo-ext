/**
 * Blog Trio exporter & non-destructive annotation / keystroke renderers.
 *
 * Pure zero-dependency ES module:
 *  - Text/Markdown/HTML builders run in both Node.js (unit tests & CLI) and browser/WebView2.
 *  - Canvas helpers draw non-destructive vector annotations (`rect`, `arrow`, `badge`, `highlight`),
 *    keystroke pills, annotated step frames, and vertical magazine-style long tutorial guides.
 */

import { redactText } from './pii-redactor.js';
import { hexToRgba } from './director.js';

function clamp01(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.min(1, Math.max(0, n));
}

function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeMarkdownAlt(text) {
  return String(text ?? '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/[[\]]/g, '')
    .trim();
}

export function slugifyTitle(title, fallback = 'clickvideo-tutorial') {
  const raw = redactText(String(title || ''))
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return raw || fallback;
}

function mimeToExt(mime = 'image/webp') {
  const m = String(mime || '').toLowerCase();
  if (m.includes('png')) return 'png';
  if (m.includes('jpeg') || m.includes('jpg')) return 'jpg';
  return 'webp';
}

function detectMimeFromDataUrl(url, fallback = 'image/webp') {
  const match = /^data:(image\/[a-z0-9+.-]+);/i.exec(String(url || ''));
  return match ? match[1].toLowerCase() : fallback;
}

function resolveStepFrameUrl(framesMap, step, index) {
  if (!framesMap) return '';
  if (framesMap instanceof Map) {
    const entry = framesMap.get(step.id) ?? framesMap.get(index) ?? framesMap.get(String(index));
    return typeof entry === 'string' ? entry : entry?.dataUrl || '';
  }
  const entry = framesMap[step.id] ?? framesMap[index] ?? framesMap[String(index)];
  return typeof entry === 'string' ? entry : entry?.dataUrl || '';
}

function roundedRectPath(ctx, x, y, w, h, r) {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  ctx.lineTo(x + rr, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
  ctx.lineTo(x, y + rr);
  ctx.quadraticCurveTo(x, y, x + rr, y);
  ctx.closePath();
}

/* --------------------- Vector Annotations & Keystrokes --------------------- */

/**
 * Draws a step's non-destructive vector annotations (`rect`, `arrow`, `badge`, `highlight`)
 * in normalized 0..1 coordinates onto a 2D canvas context covering `(0, 0, width, height)`.
 */
export function drawStepAnnotations(ctx, annotations, width, height) {
  if (!ctx || !Array.isArray(annotations) || !annotations.length) return;
  const scale = Math.max(0.65, Math.min(2.2, width / 1280));
  let badgeSeq = 0;

  for (const ann of annotations) {
    if (!ann || typeof ann !== 'object') continue;
    const type = ann.type;
    const color = ann.color || (type === 'highlight' ? '#facc15' : '#ef4444');
    const strokeW = Math.max(2, (Number(ann.strokeWidth) || 3) * scale);

    ctx.save();
    if (type === 'highlight') {
      const x = clamp01(ann.x) * width;
      const y = clamp01(ann.y) * height;
      const w = Math.max(4, clamp01(ann.w) * width);
      const h = Math.max(4, clamp01(ann.h) * height);
      roundedRectPath(ctx, x, y, w, h, Math.max(4, 6 * scale));
      ctx.fillStyle = hexToRgba(color, 0.34);
      ctx.fill();
    } else if (type === 'rect') {
      const x = clamp01(ann.x) * width;
      const y = clamp01(ann.y) * height;
      const w = Math.max(6, clamp01(ann.w) * width);
      const h = Math.max(6, clamp01(ann.h) * height);
      roundedRectPath(ctx, x, y, w, h, Math.max(5, 8 * scale));
      ctx.fillStyle = hexToRgba(color, 0.1);
      ctx.fill();
      ctx.strokeStyle = color;
      ctx.lineWidth = strokeW;
      ctx.shadowColor = 'rgba(2,6,23,0.38)';
      ctx.shadowBlur = Math.round(6 * scale);
      ctx.stroke();
    } else if (type === 'arrow') {
      const x1 = clamp01(ann.x1 ?? ann.x) * width;
      const y1 = clamp01(ann.y1 ?? ann.y) * height;
      const x2 = clamp01(ann.x2) * width;
      const y2 = clamp01(ann.y2) * height;
      const dx = x2 - x1;
      const dy = y2 - y1;
      const len = Math.hypot(dx, dy);
      if (len >= 4) {
        const angle = Math.atan2(dy, dx);
        const headLen = Math.max(12, Math.min(28 * scale, len * 0.42));
        const headSpread = Math.PI / 6.5;
        const shaftEndX = x2 - Math.cos(angle) * (headLen * 0.72);
        const shaftEndY = y2 - Math.sin(angle) * (headLen * 0.72);

        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.shadowColor = 'rgba(2,6,23,0.45)';
        ctx.shadowBlur = Math.round(6 * scale);

        // White halo for legibility over dark or busy screenshots.
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(shaftEndX, shaftEndY);
        ctx.strokeStyle = 'rgba(255,255,255,0.88)';
        ctx.lineWidth = strokeW + 2.4 * scale;
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(shaftEndX, shaftEndY);
        ctx.strokeStyle = color;
        ctx.lineWidth = strokeW;
        ctx.stroke();

        // Arrowhead triangle.
        ctx.beginPath();
        ctx.moveTo(x2, y2);
        ctx.lineTo(x2 - headLen * Math.cos(angle - headSpread), y2 - headLen * Math.sin(angle - headSpread));
        ctx.lineTo(x2 - headLen * Math.cos(angle + headSpread), y2 - headLen * Math.sin(angle + headSpread));
        ctx.closePath();
        ctx.fillStyle = color;
        ctx.strokeStyle = 'rgba(255,255,255,0.92)';
        ctx.lineWidth = Math.max(1.5, 1.8 * scale);
        ctx.stroke();
        ctx.fill();
      }
    } else if (type === 'badge') {
      badgeSeq += 1;
      const cx = clamp01(ann.x) * width;
      const cy = clamp01(ann.y) * height;
      const r = Math.max(13, Math.round(16 * scale));
      const label = String(ann.number ?? ann.text ?? badgeSeq).slice(0, 4);

      ctx.shadowColor = 'rgba(2,6,23,0.48)';
      ctx.shadowBlur = Math.round(10 * scale);
      ctx.shadowOffsetY = Math.round(2 * scale);
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = Math.max(2, 2.5 * scale);
      ctx.stroke();

      ctx.fillStyle = '#ffffff';
      ctx.font = `700 ${Math.max(11, Math.round(14 * scale))}px ui-sans-serif, system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, cx, cy + 0.5);
    }
    ctx.restore();
  }
}

/**
 * Draws a sleek desktop keystroke pill (e.g. `Ctrl + Shift + P`) in the corner of the frame.
 */
export function drawKeystrokeBadge(ctx, keystroke, width, height, options = {}) {
  if (!ctx || !keystroke) return;
  const keys = Array.isArray(keystroke.keys) && keystroke.keys.length
    ? keystroke.keys.map((k) => String(k || '').trim()).filter(Boolean)
    : String(keystroke.display || '')
        .split('+')
        .map((k) => k.trim())
        .filter(Boolean);
  if (!keys.length) return;

  const scale = Math.max(0.68, Math.min(1.8, width / 1280));
  const fontSize = Math.max(11, Math.round(14 * scale));
  const keyPadX = Math.round(9 * scale);
  const keyH = Math.round(26 * scale);
  const plusW = Math.round(14 * scale);
  const outerPadX = Math.round(10 * scale);
  const outerPadY = Math.round(7 * scale);
  const margin = Math.round(18 * scale);

  ctx.save();
  ctx.font = `650 ${fontSize}px ui-monospace, "Cascadia Code", Consolas, monospace`;
  const keyWidths = keys.map((k) => {
    const measured = typeof ctx.measureText === 'function' ? ctx.measureText(k).width : k.length * fontSize * 0.62;
    return Math.max(Math.round(26 * scale), Math.ceil(measured) + keyPadX * 2);
  });

  const innerW = keyWidths.reduce((s, w) => s + w, 0) + Math.max(0, keys.length - 1) * plusW;
  const pillW = innerW + outerPadX * 2;
  const pillH = keyH + outerPadY * 2;
  const corner = options.corner || 'bottom-right';
  const px = corner.includes('left') ? margin : width - pillW - margin;
  const py = corner.includes('top') ? margin : height - pillH - margin;

  ctx.shadowColor = 'rgba(2,6,23,0.45)';
  ctx.shadowBlur = Math.round(16 * scale);
  ctx.shadowOffsetY = Math.round(4 * scale);
  roundedRectPath(ctx, px, py, pillW, pillH, Math.round(11 * scale));
  ctx.fillStyle = 'rgba(11,17,32,0.88)';
  ctx.fill();
  ctx.shadowBlur = 0;
  ctx.strokeStyle = 'rgba(56,189,248,0.45)';
  ctx.lineWidth = 1.2;
  ctx.stroke();

  let cursorX = px + outerPadX;
  const cy = py + pillH / 2;
  keys.forEach((k, idx) => {
    const kw = keyWidths[idx];
    const ky = py + outerPadY;
    roundedRectPath(ctx, cursorX, ky, kw, keyH, Math.round(6 * scale));
    ctx.fillStyle = 'rgba(30,41,59,0.96)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(148,163,184,0.38)';
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.fillStyle = '#f8fafc';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(k, cursorX + kw / 2, cy + 0.5);

    cursorX += kw;
    if (idx < keys.length - 1) {
      ctx.fillStyle = 'rgba(148,163,184,0.85)';
      ctx.fillText('+', cursorX + plusW / 2, cy);
      cursorX += plusW;
    }
  });
  ctx.restore();
}

/**
 * Composites a step screenshot with its vector annotations, optional click target ring,
 * and optional keystroke pill onto a fresh canvas.
 */
export function renderAnnotatedFrameCanvas(source, step, options = {}) {
  const w = Math.max(1, Number(options.width || source?.naturalWidth || source?.width || step?.viewport?.width || 1280));
  const h = Math.max(1, Number(options.height || source?.naturalHeight || source?.height || step?.viewport?.height || 800));
  const canvas = options.canvas || document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');

  if (source) {
    ctx.drawImage(source, 0, 0, w, h);
  } else {
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, w, h);
  }

  // Subtle click indicator ring for click/input steps in static blog screenshots.
  const showHotspot = options.showHotspot !== false && step && step.kind !== 'result' && step.kind !== 'shortcut';
  if (showHotspot && Number.isFinite(step.nx) && Number.isFinite(step.ny)) {
    const scale = Math.max(0.7, w / 1280);
    const cx = clamp01(step.nx) * w;
    const cy = clamp01(step.ny) * h;
    ctx.save();
    if (step.nRect && step.nRect.w > 0.004 && step.nRect.h > 0.004) {
      const rx = clamp01(step.nRect.x) * w - 3;
      const ry = clamp01(step.nRect.y) * h - 3;
      const rw = clamp01(step.nRect.w) * w + 6;
      const rh = clamp01(step.nRect.h) * h + 6;
      roundedRectPath(ctx, rx, ry, rw, rh, Math.max(5, 8 * scale));
      ctx.fillStyle = 'rgba(14,165,233,0.12)';
      ctx.strokeStyle = 'rgba(14,165,233,0.92)';
      ctx.lineWidth = Math.max(2, 2.4 * scale);
      ctx.fill();
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.arc(cx, cy, Math.round(14 * scale), 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(14,165,233,0.22)';
    ctx.strokeStyle = '#0ea5e9';
    ctx.lineWidth = Math.max(2, 2.5 * scale);
    ctx.fill();
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(cx, cy, Math.round(4.5 * scale), 0, Math.PI * 2);
    ctx.fillStyle = '#0ea5e9';
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = Math.max(1.5, 2 * scale);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  if (Array.isArray(step?.annotations) && step.annotations.length) {
    drawStepAnnotations(ctx, step.annotations, w, h);
  }
  if (step?.keystroke) {
    drawKeystrokeBadge(ctx, step.keystroke, w, h, { corner: 'bottom-right' });
  }
  return canvas;
}

/* --------------------- Blog Trio: Markdown Package --------------------- */

/**
 * Generates a ready-to-publish Markdown tutorial document and asset manifest.
 * Pure function — runs cleanly in Node.js and the browser.
 *
 * @param {object} session
 * @param {object} [options]
 * @param {Map|object} [options.frames]      optional stepId -> dataUrl map
 * @param {string} [options.assetPrefix]     default './assets/'
 * @param {'en'|'zh'} [options.lang]         default 'en'
 * @param {'webp'|'png'} [options.assetExt]  default inferred or 'webp'
 * @param {boolean} [options.includeMeta]    default true
 */
export function buildMarkdownBlogPackage(session, options = {}) {
  const lang = options.lang === 'zh' ? 'zh' : 'en';
  const title = redactText(session?.title || (lang === 'zh' ? '操作教程' : 'Step-by-Step Guide'));
  const description = redactText(session?.description || '');
  const slug = slugifyTitle(title);
  const assetPrefix = options.assetPrefix ?? './assets/';
  const steps = Array.isArray(session?.steps) ? session.steps : [];

  const lines = [`# ${title}`, ''];
  if (description) {
    lines.push(description, '');
  }
  if (options.includeMeta !== false) {
    const metaLine = lang === 'zh'
      ? `> 共 ${steps.length} 个步骤 · 由 ClickVideo 本地生成`
      : `> ${steps.length} step${steps.length === 1 ? '' : 's'} · Created locally with ClickVideo`;
    lines.push(metaLine, '');
  }

  const assets = [];

  steps.forEach((step, idx) => {
    const num = idx + 1;
    const label = redactText(step.label || (lang === 'zh' ? `步骤 ${num}` : `Step ${num}`));
    const note = redactText(step.note || step.calloutBody || '');
    const frameUrl = resolveStepFrameUrl(options.frames, step, idx);
    const hasFrame = Boolean(frameUrl || step.frameId || options.includeMissingAssets);

    lines.push(`## ${num}. ${label}`, '');

    if (step.keystroke?.keys?.length || step.keystroke?.display) {
      const keys = Array.isArray(step.keystroke.keys) && step.keystroke.keys.length
        ? step.keystroke.keys
        : String(step.keystroke.display).split('+').map((k) => k.trim()).filter(Boolean);
      const kbdHtml = keys.map((k) => `<kbd>${escapeHtml(k)}</kbd>`).join(' + ');
      lines.push(lang === 'zh' ? `**快捷键**：${kbdHtml}` : `**Shortcut**: ${kbdHtml}`, '');
    }

    if (note) {
      lines.push(note, '');
    }

    if (hasFrame) {
      const mime = frameUrl ? detectMimeFromDataUrl(frameUrl) : (options.assetExt === 'png' ? 'image/png' : 'image/webp');
      const ext = options.assetExt || mimeToExt(mime);
      const filename = `step-${String(num).padStart(2, '0')}.${ext}`;
      assets.push({
        stepId: step.id || `step_${num}`,
        index: idx,
        filename,
        mime: ext === 'png' ? 'image/png' : ext === 'jpg' ? 'image/jpeg' : 'image/webp',
      });
      const alt = escapeMarkdownAlt(lang === 'zh' ? `步骤 ${num}：${label}` : `Step ${num}: ${label}`);
      lines.push(`![${alt}](${assetPrefix}${filename})`, '');
    }
  });

  return {
    slug,
    filename: `${slug}.md`,
    markdown: `${lines.join('\n').trim()}\n`,
    assets,
  };
}

/* --------------------- Blog Trio: Rich HTML Clipboard --------------------- */

/**
 * Builds clean inline-styled HTML suitable for one-click pasting into
 * WeChat Official Account (公众号), Zhihu (知乎), Juejin (掘金), Yuque (语雀), and Notion.
 */
export function buildRichBlogHtml(session, framesMap = {}, options = {}) {
  const lang = options.lang === 'zh' ? 'zh' : 'en';
  const title = redactText(session?.title || (lang === 'zh' ? '操作教程' : 'Step-by-Step Guide'));
  const description = redactText(session?.description || '');
  const steps = Array.isArray(session?.steps) ? session.steps : [];

  const stepBlocks = steps.map((step, idx) => {
    const num = idx + 1;
    const label = redactText(step.label || (lang === 'zh' ? `步骤 ${num}` : `Step ${num}`));
    const note = redactText(step.note || step.calloutBody || '');
    const frameUrl = resolveStepFrameUrl(framesMap, step, idx);
    const appName = redactText(step.desktop?.appName || '');

    let keyHtml = '';
    if (step.keystroke?.keys?.length || step.keystroke?.display) {
      const keys = Array.isArray(step.keystroke.keys) && step.keystroke.keys.length
        ? step.keystroke.keys
        : String(step.keystroke.display).split('+').map((k) => k.trim()).filter(Boolean);
      const chips = keys
        .map(
          (k) =>
            `<kbd style="display:inline-block;padding:2px 7px;margin:0 2px;font-size:12px;font-family:ui-monospace,Consolas,monospace;background:#f1f5f9;color:#0f172a;border:1px solid #cbd5e1;border-radius:5px;">${escapeHtml(k)}</kbd>`,
        )
        .join(' + ');
      keyHtml = `<p style="margin:6px 0 10px;font-size:13px;color:#475569;">${lang === 'zh' ? '快捷键：' : 'Shortcut: '}${chips}</p>`;
    }

    const appTag = appName
      ? `<span style="display:inline-block;margin-left:8px;padding:1px 7px;font-size:11px;font-weight:500;color:#0369a1;background:#e0f2fe;border-radius:999px;vertical-align:middle;">${escapeHtml(appName.replace(/\.exe$/i, ''))}</span>`
      : '';

    const noteHtml = note
      ? `<p style="margin:8px 0 12px;font-size:15px;line-height:1.7;color:#334155;">${escapeHtml(note).replace(/\n/g, '<br/>')}</p>`
      : '';

    const imgHtml = frameUrl
      ? `<p style="margin:10px 0 0;"><img src="${escapeHtml(frameUrl)}" alt="${escapeHtml(label)}" style="max-width:100%;height:auto;display:block;border-radius:10px;border:1px solid #e2e8f0;box-shadow:0 4px 16px rgba(15,23,42,0.08);" /></p>`
      : '';

    return `<section style="margin:24px 0;padding-bottom:20px;border-bottom:1px solid #f1f5f9;">
  <h2 style="margin:0 0 8px;font-size:18px;font-weight:700;line-height:1.4;color:#0f172a;"><span style="display:inline-block;min-width:24px;height:24px;line-height:24px;text-align:center;margin-right:8px;border-radius:999px;background:#0284c7;color:#ffffff;font-size:13px;vertical-align:text-bottom;">${num}</span>${escapeHtml(label)}${appTag}</h2>
  ${keyHtml}${noteHtml}${imgHtml}
</section>`;
  });

  const footer = options.hideFooter || options.watermark === false
    ? ''
    : `<p style="margin:20px 0 0;font-size:12px;color:#94a3b8;text-align:center;">${lang === 'zh' ? '使用 ClickVideo 本地生成' : 'Created locally with ClickVideo'}</p>`;

  return `<article style="max-width:820px;margin:0 auto;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'PingFang SC','Microsoft YaHei',sans-serif;color:#0f172a;line-height:1.65;">
  <h1 style="margin:0 0 10px;font-size:26px;font-weight:800;letter-spacing:-0.02em;color:#0f172a;">${escapeHtml(title)}</h1>
  ${description ? `<p style="margin:0 0 20px;font-size:15px;color:#475569;line-height:1.7;">${escapeHtml(description)}</p>` : ''}
  ${stepBlocks.join('\n  ')}
  ${footer}
</article>`;
}

/* --------------------- Blog Trio: Vertical Long Guide PNG --------------------- */

function wrapCanvasLines(ctx, text, maxWidth) {
  const clean = String(text || '').trim();
  if (!clean) return [];
  const paragraphs = clean.split(/\r?\n/);
  const out = [];
  for (const para of paragraphs) {
    if (!para.trim()) {
      out.push('');
      continue;
    }
    let line = '';
    for (const ch of para) {
      const next = line + ch;
      const w = typeof ctx.measureText === 'function' ? ctx.measureText(next).width : next.length * 14;
      if (line && w > maxWidth) {
        out.push(line.trimEnd());
        line = ch.trimStart();
      } else {
        line = next;
      }
    }
    if (line) out.push(line.trimEnd());
  }
  return out;
}

/**
 * Renders a vertical magazine-style long tutorial image onto a Canvas ready for
 * `.toBlob(..., 'image/png')`.
 *
 * @param {object} session
 * @param {Array<HTMLCanvasElement|HTMLImageElement|null>} stepMedia
 * @param {object} [options]
 */
export function renderLongGuideCanvas(session, stepMedia = [], options = {}) {
  const lang = options.lang === 'zh' ? 'zh' : 'en';
  const isDark = options.theme === 'dark';
  const width = Math.max(720, Number(options.width) || 1080);
  const padX = 52;
  const cardPad = 28;
  const contentW = width - padX * 2;
  const imgMaxW = contentW - cardPad * 2;
  const steps = Array.isArray(session?.steps) ? session.steps : [];

  const title = redactText(session?.title || (lang === 'zh' ? '分步操作教程' : 'Step-by-Step Guide'));
  const description = redactText(session?.description || '');

  const probe = document.createElement('canvas');
  const pctx = probe.getContext('2d');

  // Measure header height.
  pctx.font = '800 34px "Segoe UI", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif';
  const titleLines = wrapCanvasLines(pctx, title, contentW);
  pctx.font = '400 17px "Segoe UI", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif';
  const descLines = description ? wrapCanvasLines(pctx, description, contentW) : [];
  const headerH = 52 + titleLines.length * 44 + (descLines.length ? 12 + descLines.length * 26 : 0) + 34;

  // Measure each step card height.
  const layouts = steps.map((step, idx) => {
    const label = redactText(step.label || (lang === 'zh' ? `步骤 ${idx + 1}` : `Step ${idx + 1}`));
    const note = redactText(step.note || step.calloutBody || '');
    pctx.font = '700 22px "Segoe UI", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif';
    const headingLines = wrapCanvasLines(pctx, label, imgMaxW - 48);
    pctx.font = '400 16px "Segoe UI", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif';
    const noteLines = note ? wrapCanvasLines(pctx, note, imgMaxW) : [];
    const media = stepMedia[idx] || null;
    const mw = media ? (media.naturalWidth || media.width || 1280) : 0;
    const mh = media ? (media.naturalHeight || media.height || 800) : 0;
    const drawW = media ? imgMaxW : 0;
    const drawH = media && mw > 0 ? Math.round((mh / mw) * drawW) : 0;

    let cardH = cardPad * 2 + Math.max(34, headingLines.length * 30);
    if (noteLines.length) cardH += 10 + noteLines.length * 25;
    if (drawH > 0) cardH += 18 + drawH;

    return { label, headingLines, noteLines, media, drawW, drawH, cardH, keystroke: step.keystroke };
  });

  const gap = 26;
  const footerH = options.hideFooter || options.watermark === false ? 36 : 74;
  const totalH = Math.min(
    24000,
    headerH + layouts.reduce((sum, l) => sum + l.cardH + gap, 0) + footerH,
  );

  const canvas = options.canvas || document.createElement('canvas');
  canvas.width = width;
  canvas.height = totalH;
  const ctx = canvas.getContext('2d');

  // Background.
  ctx.fillStyle = isDark ? '#0b1120' : '#f8fafc';
  ctx.fillRect(0, 0, width, totalH);

  // Subtle accent bar across top.
  const barGrad = ctx.createLinearGradient(0, 0, width, 0);
  barGrad.addColorStop(0, '#0284c7');
  barGrad.addColorStop(0.5, '#38bdf8');
  barGrad.addColorStop(1, '#6366f1');
  ctx.fillStyle = barGrad;
  ctx.fillRect(0, 0, width, 6);

  // Header text.
  let y = 56;
  ctx.fillStyle = isDark ? '#f8fafc' : '#0f172a';
  ctx.font = '800 34px "Segoe UI", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  for (const line of titleLines) {
    ctx.fillText(line, padX, y);
    y += 44;
  }

  if (descLines.length) {
    y += 10;
    ctx.fillStyle = isDark ? '#94a3b8' : '#475569';
    ctx.font = '400 17px "Segoe UI", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif';
    for (const line of descLines) {
      ctx.fillText(line, padX, y);
      y += 26;
    }
  }

  // Step count badge line.
  y += 10;
  ctx.fillStyle = isDark ? '#38bdf8' : '#0284c7';
  ctx.font = '600 13px "Segoe UI", "PingFang SC", system-ui, sans-serif';
  ctx.fillText(
    lang === 'zh' ? `共 ${steps.length} 个步骤 · ClickVideo 图文教程` : `${steps.length} STEPS · CLICKVIDEO GUIDE`,
    padX,
    y,
  );
  y = headerH;

  // Step cards.
  layouts.forEach((item, idx) => {
    if (y + item.cardH > totalH - 12) return;

    ctx.save();
    ctx.shadowColor = isDark ? 'rgba(2,6,23,0.45)' : 'rgba(15,23,42,0.06)';
    ctx.shadowBlur = 22;
    ctx.shadowOffsetY = 6;
    roundedRectPath(ctx, padX, y, contentW, item.cardH, 16);
    ctx.fillStyle = isDark ? '#111a2e' : '#ffffff';
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = isDark ? 'rgba(148,163,184,0.16)' : '#e2e8f0';
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.restore();

    let innerY = y + cardPad;
    const innerX = padX + cardPad;

    // Step number circle.
    const badgeR = 16;
    ctx.save();
    ctx.beginPath();
    ctx.arc(innerX + badgeR, innerY + badgeR, badgeR, 0, Math.PI * 2);
    ctx.fillStyle = isDark ? '#38bdf8' : '#0284c7';
    ctx.fill();
    ctx.fillStyle = isDark ? '#06202f' : '#ffffff';
    ctx.font = '700 15px "Segoe UI", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(idx + 1), innerX + badgeR, innerY + badgeR + 0.5);
    ctx.restore();

    // Step heading.
    ctx.fillStyle = isDark ? '#f1f5f9' : '#0f172a';
    ctx.font = '700 22px "Segoe UI", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    let headY = innerY + 2;
    for (const line of item.headingLines) {
      ctx.fillText(line, innerX + 46, headY);
      headY += 30;
    }
    innerY += Math.max(34, item.headingLines.length * 30);

    // Note paragraph.
    if (item.noteLines.length) {
      innerY += 10;
      ctx.fillStyle = isDark ? '#cbd5e1' : '#475569';
      ctx.font = '400 16px "Segoe UI", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif';
      for (const line of item.noteLines) {
        ctx.fillText(line, innerX, innerY);
        innerY += 25;
      }
    }

    // Rounded screenshot.
    if (item.media && item.drawH > 0) {
      innerY += 18;
      ctx.save();
      roundedRectPath(ctx, innerX, innerY, item.drawW, item.drawH, 10);
      ctx.clip();
      ctx.drawImage(item.media, innerX, innerY, item.drawW, item.drawH);
      ctx.restore();

      ctx.save();
      roundedRectPath(ctx, innerX, innerY, item.drawW, item.drawH, 10);
      ctx.strokeStyle = isDark ? 'rgba(148,163,184,0.22)' : 'rgba(15,23,42,0.1)';
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.restore();
    }

    y += item.cardH + gap;
  });

  // Footer.
  if (!options.hideFooter && options.watermark !== false) {
    ctx.fillStyle = isDark ? '#64748b' : '#94a3b8';
    ctx.font = '500 13px "Segoe UI", "PingFang SC", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const footText = lang === 'zh'
      ? '由 ClickVideo 本地生成 · 100% 离线隐私保护'
      : 'Created locally with ClickVideo · 100% offline & private';
    ctx.fillText(footText, width / 2, totalH - 36);
  }

  return canvas;
}
