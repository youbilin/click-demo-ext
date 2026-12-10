import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright';
import { createProject, createStep, createSession, MAX_STEPS } from '../../core/model.js';
import { redactMetadata, sanitizePublicUrl } from '../../core/privacy-metadata.js';
import { detectPiiMatches } from '../../core/pii-redactor.js';
import { launchBrowser } from '../browser.mjs';
import { readProject, writeProject, writeAsset } from '../workspace.mjs';
import { createAuthStore } from './auth-store.mjs';
import { createPixelScanner, safeScreenshot } from './privacy.mjs';

function webUrl(value) { const url = new URL(value); if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error('Use an HTTP(S) product URL without credentials.'); return url.href; }
function cdpEndpoint(value) { const url = new URL(value); if (!['http:', 'ws:', 'wss:'].includes(url.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.username || url.password) throw new Error('CDP must use a local loopback endpoint.'); return url.href; }
const id = () => `browser_${randomUUID().replaceAll('-', '')}`;
export class AutoRecorder {
  constructor(options = {}) { this.options = options; this.sessions = new Map(); this.auth = options.authStore || createAuthStore(options); }
  async open(options = {}) {
    const browser = options.cdpUrl ? await chromium.connectOverCDP(cdpEndpoint(options.cdpUrl), { timeout: 10000 }) : await launchBrowser({ ...options, headless: options.headless !== false });
    try {
      const storageState = options.authProfile ? await this.auth.load(options.authProfile) : undefined;
      const context = options.cdpUrl ? browser.contexts()[0] : await browser.newContext({ viewport: options.viewport || { width: 1280, height: 800 }, deviceScaleFactor: 2, storageState, acceptDownloads: false });
      const page = options.cdpUrl ? context.pages().find((page) => !options.url || page.url() === options.url) : await context.newPage();
      if (!page) throw new Error('No matching CDP tab. Provide its exact URL or open a tab first.');
      if (options.url && !options.cdpUrl) await page.goto(webUrl(options.url), { waitUntil: 'domcontentloaded', timeout: 30000 });
      const sessionId = id(), session = { browser, context, page, owned: !options.cdpUrl, profile: options.authProfile, busy: false, scanner: null };
      this.sessions.set(sessionId, session); return { sessionId, status: 'ready', pageUrl: sanitizePublicUrl(page.url()), authProfile: options.authProfile || null, deviceScaleFactor: options.cdpUrl ? 'existing-browser' : 2 };
    } catch (error) { await browser.close(); throw error; }
  }
  get(sessionId) { const session = this.sessions.get(sessionId); if (!session) throw new Error('Browser session not found. Open a new session.'); return session; }
  async openAuthBrowser(options = {}) {
    if (options.action === 'save') { const session = this.get(options.sessionId), profile = options.authProfile || session.profile || 'default'; await this.auth.save(profile, await session.context.storageState({ indexedDB: true })); if (options.close !== false) await this.close(options.sessionId); return { profile, encrypted: true, status: 'saved' }; }
    if (options.action === 'close') { await this.close(options.sessionId); return { status: 'closed' }; }
    const result = await this.open({ ...options, headless: false }); return { ...result, status: 'awaiting-login', nextStep: { tool: 'open_auth_browser', args: { action: 'save', sessionId: result.sessionId, authProfile: options.authProfile || 'default' } } };
  }
  async close(sessionId) { const session = this.get(sessionId); if (session.busy) throw new Error('Wait for the active browser step before closing.'); this.sessions.delete(sessionId); await session.scanner?.close(); await session.browser.close(); }
  async closeAll() { for (const sessionId of [...this.sessions.keys()]) await this.close(sessionId); }
  async summary(session) {
    const elements = await session.page.locator('button,a,input,textarea,select,[role="button"],[contenteditable]').evaluateAll((elements) => elements.slice(0, 80).map((el) => ({
      tag: el.tagName.toLowerCase(), id: el.id, role: el.getAttribute('role'), label: el.getAttribute('aria-label') || (el.matches('input,textarea') ? el.getAttribute('placeholder') : el.textContent?.trim().slice(0, 100)),
      sensitive: el.type === 'password' || /password|secret|token|key|otp/i.test([el.id, el.name, el.autocomplete].join(' ')),
    })));
    return redactMetadata({ pageUrl: session.page.url(), title: await session.page.title(), elements });
  }
  async recordStep(projectPath, options = {}) {
    const session = this.get(options.sessionId); if (session.busy) throw new Error('This browser is processing another step.'); session.busy = true;
    try {
      const action = options.action || {}, type = action.type || action.action || 'capture_result';
      if (!['navigate', 'click', 'type', 'wait', 'scroll', 'capture_result'].includes(type)) throw new Error('Unsupported browser action.');
      let info = readProject(projectPath); if (options.expectedRevision !== undefined && info.project.revision !== options.expectedRevision) throw new Error('The project changed. Reload before recording.');
      if (info.project.steps.length >= MAX_STEPS) throw new Error('Project step limit reached.');
      if (!session.scanner) session.scanner = this.options.scannerFactory ? await this.options.scannerFactory() : await createPixelScanner(this.options);
      const page = session.page, locator = action.selector ? page.locator(action.selector) : null;
      if (['click', 'type'].includes(type) && !locator) throw new Error('Click/type actions require a selector.');
      if (locator && await locator.count() !== 1) throw new Error('The selector must match exactly one element.');
      if (locator && ['click', 'type'].includes(type)) await locator.scrollIntoViewIfNeeded({ timeout: 10000 });
      const viewport = page.viewportSize() || await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
      let rect = locator ? await locator.boundingBox() : null, input = null, protectedRegion;
      if (type === 'type') {
        const text = String(action.text ?? ''); if (text.length > 2000) throw new Error('Auto-recorded input is limited to 2000 characters per step.');
        const props = await locator.evaluate((el) => { const s = getComputedStyle(el); return { initialText: 'value' in el ? el.value : el.textContent, sensitive: el.type === 'password' || /password|secret|token|api.?key|ssn|otp/i.test([el.id, el.name, el.autocomplete, el.getAttribute('aria-label')].join(' ')), multiline: el.tagName === 'TEXTAREA' || el.isContentEditable,
          computedStyle: { fontFamily: s.fontFamily, fontSizePx: parseFloat(s.fontSize), fontWeight: parseInt(s.fontWeight), color: s.color, backgroundColor: s.backgroundColor, paddingPx: [s.paddingTop, s.paddingRight, s.paddingBottom, s.paddingLeft].map(parseFloat), textAlign: s.textAlign, lineHeightPx: parseFloat(s.lineHeight) || parseFloat(s.fontSize) * 1.4 } }; });
        const masked = props.sensitive || detectPiiMatches(text).length > 0 || detectPiiMatches(props.initialText).length > 0;
        input = { ...props, masked, typedText: masked ? '•'.repeat(Math.min(16, [...text].length)) : text, initialText: masked ? '' : props.initialText, charCount: [...text].length, charDelayMs: Math.max(12, Math.min(200, Number(action.charDelayMs) || 30)), timestamps: [] };
        delete input.sensitive;
        if (masked && rect) protectedRegion = { x: rect.x / viewport.width, y: rect.y / viewport.height, w: rect.width / viewport.width, h: rect.height / viewport.height, mode: 'solid', piiTypes: ['sensitive_input'] };
      }
      const before = ['click', 'type'].includes(type) ? await safeScreenshot(page, session.scanner, protectedRegion ? [protectedRegion] : []) : null;
      const start = performance.now();
      if (type === 'navigate') await page.goto(webUrl(action.url), { waitUntil: 'domcontentloaded', timeout: 30000 });
      else if (type === 'click') await locator.click({ timeout: 10000 });
      else if (type === 'type') {
        await locator.fill('', { timeout: 10000 });
        await locator.evaluate((el) => { const start = performance.now(), times = []; const listener = (event) => { if (!event.isComposing) times.push(performance.now() - start); }; el.addEventListener('input', listener); el.__cvInputClock = { times, listener }; });
        await locator.pressSequentially(String(action.text ?? ''), { delay: input.charDelayMs, timeout: Math.min(120000, 15000 + input.charCount * input.charDelayMs) });
        input.capturedDurationMs = Math.round(performance.now() - start);
        input.timestamps = await locator.evaluate((el) => { const state = el.__cvInputClock; el.removeEventListener('input', state.listener); delete el.__cvInputClock; return state.times.map(Math.round); });
      } else if (type === 'scroll') await page.evaluate(({ x, y }) => scrollBy(x, y), { x: Number(action.x) || 0, y: Number(action.y) || 500 });
      else if (type === 'wait' && action.selector) await locator.waitFor({ state: action.state || 'visible', timeout: Math.min(30000, action.timeoutMs || 10000) });
      if (action.waitMs) await new Promise((resolve) => setTimeout(resolve, Math.max(0, Math.min(10000, action.waitMs))));
      await page.evaluate(() => document.fonts.ready);
      const after = await safeScreenshot(page, session.scanner, protectedRegion ? [protectedRegion] : []), stepId = `step_${randomUUID().replaceAll('-', '')}`;
      const frame = writeAsset(info.projectDir, 'frames', (before || after).bytes, 'png', 'capture');
      const afterFrame = before ? writeAsset(info.projectDir, 'frames', after.bytes, 'png', 'capture') : null;
      const region = rect ? { x: rect.x / viewport.width, y: rect.y / viewport.height, w: rect.width / viewport.width, h: rect.height / viewport.height } : null;
      const scroll = await page.evaluate(() => ({ x: scrollX, y: scrollY }));
      const step = createStep({ id: stepId, source: 'browser', kind: type === 'type' ? 'input' : type === 'click' ? 'click' : type === 'scroll' ? 'scroll' : 'result',
        label: String(action.label || (type === 'type' ? 'Enter text' : type === 'click' ? 'Click' : 'Result overview')), viewport, devicePixelRatio: after.width / viewport.width,
        selector: action.selector || '', pageUrl: sanitizePublicUrl(page.url()), nx: region ? region.x + region.w / 2 : .5, ny: region ? region.y + region.h / 2 : .5, rect, nRect: region,
        input, frameId: stepId, afterFrameId: afterFrame ? `${stepId}_after` : null, frame: { before: frame, after: afterFrame }, captureStatus: 'ready',
        regions: [...(before?.regions || []), ...after.regions], scroll, zoomEnabled: ['click', 'type'].includes(type), timestamp: Date.now() });
      info.project.steps.push(step); info.project = createSession(info.project);
      const saved = writeProject(info.projectDir, createProject(info.project), { expectedRevision: info.project.revision, updatedBy: 'auto-recorder' });
      const summary = await this.summary(session);
      return { sessionId: options.sessionId, sceneId: stepId, revision: saved.revision, stepCount: saved.steps.length, privacy: after.privacy, ...summary, image: { bytes: after.bytes, mimeType: 'image/png' } };
    } catch (error) {
      // Browser errors may include DOM values, URLs and the requested input.
      const requested = options.action?.text;
      const message = requested ? error.message.replaceAll(String(requested), '[protected]') : error.message;
      throw new Error(redactMetadata(message.split('\n')[0]).slice(0, 800));
    } finally { session.busy = false; }
  }
  async autoRecordWebFlow(projectPath, options = {}) {
    if (!Array.isArray(options.actions) || !options.actions.length || options.actions.length > 300) throw new Error('Provide 1 to 300 browser actions.');
    const opened = options.sessionId ? { sessionId: options.sessionId } : await this.open(options), results = [];
    try { for (const action of options.actions) { options.signal?.throwIfAborted(); const result = await this.recordStep(projectPath, { sessionId: opened.sessionId, action }); results.push({ sceneId: result.sceneId, revision: result.revision, privacy: result.privacy }); options.onProgress?.({ done: results.length, total: options.actions.length }); } return { sessionId: opened.sessionId, projectPath, steps: results, revision: results.at(-1).revision }; }
    finally { if (!options.sessionId && options.keepOpen !== true) await this.close(opened.sessionId); }
  }
}
export const autoRecorder = new AutoRecorder();
