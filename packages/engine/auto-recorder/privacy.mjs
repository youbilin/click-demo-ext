import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { mkdirSync } from 'node:fs';
import { createWorker } from 'tesseract.js';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { PII_RULES, detectPiiMatches, mergeRegions, applyRedactions } from '../../core/pii-redactor.js';
import { DEFAULT_CONFIG_DIR } from '../config/index.mjs';
const require = createRequire(import.meta.url);

export async function createPixelScanner({ configDir = DEFAULT_CONFIG_DIR } = {}) {
  const cachePath = join(configDir, 'models', 'ocr'); mkdirSync(cachePath, { recursive: true });
  const langPath = join(dirname(require.resolve('@tesseract.js-data/eng/package.json')), '4.0.0_best_int');
  const worker = await createWorker('eng', 1, { langPath, cachePath, gzip: true, logger: () => {}, errorHandler: () => {} });
  return {
    async scan(bytes, width, height) {
      const { data } = await worker.recognize(bytes, {}, { blocks: true, text: true });
      const regions = [];
      for (const block of data.blocks || []) for (const paragraph of block.paragraphs || []) for (const line of paragraph.lines || []) {
        if (!detectPiiMatches(line.text).length) continue;
        const box = line.bbox; regions.push({ x: Math.max(0, box.x0 - 4) / width, y: Math.max(0, box.y0 - 4) / height,
          w: Math.min(width, box.x1 + 4) / width - Math.max(0, box.x0 - 4) / width,
          h: Math.min(height, box.y1 + 4) / height - Math.max(0, box.y0 - 4) / height,
          mode: 'solid', source: 'auto', piiTypes: detectPiiMatches(line.text).map((match) => match.type) });
      }
      return regions;
    },
    close: () => worker.terminate(),
  };
}

/** Scan the rendered DOM in every accessible frame. Unreadable frames are masked. */
export async function domPrivacyRegions(page) {
  const regions = [];
  for (const frame of page.frames()) {
    const owner = frame === page.mainFrame() ? null : await frame.frameElement(), box = owner ? await owner.boundingBox() : null;
    const scanned = await frame.evaluate((rules) => {
      const result = [], vp = { width: innerWidth, height: innerHeight };
      const matches = (text) => rules.flatMap((rule) => { const regex = new RegExp(rule.source, rule.flags); return Array.from(String(text).matchAll(regex)).map((hit) => ({ start: hit.index, end: hit.index + hit[0].length, type: rule.type })); });
      const add = (r, types) => { if (r.width < 1 || r.height < 1 || r.right < 0 || r.bottom < 0 || r.x > vp.width || r.y > vp.height) return; result.push({ x: Math.max(0, r.x), y: Math.max(0, r.y), width: Math.min(vp.width, r.right) - Math.max(0, r.x), height: Math.min(vp.height, r.bottom) - Math.max(0, r.y), types }); };
      const visit = (root) => {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); let node, count = 0;
        while ((node = walker.nextNode()) && count++ < 20000) {
          const parent = node.parentElement; if (!parent || /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(parent.tagName)) continue;
          const style = getComputedStyle(parent); if (style.visibility === 'hidden' || style.display === 'none') continue;
          for (const hit of matches(node.nodeValue)) { const range = document.createRange(); range.setStart(node, hit.start); range.setEnd(node, hit.end); for (const r of range.getClientRects()) add(r, [hit.type]); }
        }
        for (const element of root.querySelectorAll('input,textarea,[contenteditable]')) {
          const value = 'value' in element ? element.value : element.textContent;
          const secret = element.type === 'password' || /password|secret|token|api.?key|credit.?card|ssn|otp/i.test([element.name, element.id, element.autocomplete, element.getAttribute('aria-label')].join(' '));
          const hits = matches(value); if (secret || hits.length) add(element.getBoundingClientRect(), secret ? ['sensitive_input'] : hits.map((hit) => hit.type));
        }
        for (const el of root.querySelectorAll('*')) if (el.shadowRoot) visit(el.shadowRoot);
      };
      visit(document); return { rectangles: result, viewport: vp };
    }, PII_RULES.map((rule) => ({ source: rule.regex.source, flags: 'g', type: rule.type }))).catch(() => null);
    const vp = page.viewportSize() || await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
    if (!scanned) { if (box) regions.push({ x: box.x / vp.width, y: box.y / vp.height, w: box.width / vp.width, h: box.height / vp.height, mode: 'solid', piiTypes: ['unreadable_frame'] }); continue; }
    for (const r of scanned.rectangles) regions.push({ x: ((box?.x || 0) + r.x - 3) / vp.width, y: ((box?.y || 0) + r.y - 3) / vp.height,
      w: (r.width + 6) / vp.width, h: (r.height + 6) / vp.height, mode: 'solid', source: 'auto', piiTypes: r.types });
  }
  return mergeRegions(regions);
}

export async function safeScreenshot(page, scanner, extraRegions = []) {
  if (!scanner?.scan) throw new Error('Pixel OCR must be available before auto-recording can save screenshots.');
  const dom = await domPrivacyRegions(page), raw = await page.screenshot({ type: 'png', animations: 'disabled', timeout: 15000 });
  const image = await loadImage(raw), canvas = createCanvas(image.width, image.height), ctx = canvas.getContext('2d'); ctx.drawImage(image, 0, 0);
  const pixelRegions = await scanner.scan(raw, image.width, image.height), regions = mergeRegions([...dom, ...pixelRegions, ...extraRegions]);
  const pixels = ctx.getImageData(0, 0, image.width, image.height); applyRedactions(pixels, regions); ctx.putImageData(pixels, 0, 0);
  return { bytes: await canvas.encode('png'), regions: regions.map((region) => ({ ...region, baked: true })), width: image.width, height: image.height, privacy: { domScanned: true, pixelScanned: true } };
}
