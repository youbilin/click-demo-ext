import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';

function candidateBrowserPaths(explicit) {
  let playwrightPath = null;
  try { playwrightPath = chromium.executablePath(); } catch {}
  return [
    explicit,
    process.env.CLICKVIDEO_CHROMIUM_PATH,
    playwrightPath,
    process.env.ProgramFiles && join(process.env.ProgramFiles, 'Microsoft/Edge/Application/msedge.exe'),
    process.env['ProgramFiles(x86)'] && join(process.env['ProgramFiles(x86)'], 'Microsoft/Edge/Application/msedge.exe'),
    process.env.ProgramFiles && join(process.env.ProgramFiles, 'Google/Chrome/Application/chrome.exe'),
    process.env['ProgramFiles(x86)'] && join(process.env['ProgramFiles(x86)'], 'Google/Chrome/Application/chrome.exe'),
    process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Google/Chrome/Application/chrome.exe'),
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  ];
}

export function chromiumPath(explicit) {
  const found = candidateBrowserPaths(explicit).find((path) => path && existsSync(path));
  if (!found) throw new Error('Chromium was not found. Set CLICKVIDEO_CHROMIUM_PATH or run npx playwright install chromium in packages/engine.');
  return found;
}

export function detectBrowserInfo(explicit) {
  try {
    const path = chromiumPath(explicit);
    const kind = /msedge/i.test(path) ? 'edge' : /chrome/i.test(path) ? 'chrome' : 'chromium';
    return { available: true, path, kind };
  } catch {
    return { available: false, path: null, kind: null };
  }
}

const BASE_RENDER_ARGS = [
  '--disable-background-timer-throttling',
  '--disable-renderer-backgrounding',
  '--font-render-hinting=none',
];

const SWIFTSHADER_ARGS = [
  ...BASE_RENDER_ARGS,
  '--enable-unsafe-swiftshader',
  '--use-angle=swiftshader',
];

const GPU_RENDER_ARGS = [
  ...BASE_RENDER_ARGS,
  '--enable-webgl',
  '--ignore-gpu-blocklist',
];

export function isGpuRenderEnabled(options = {}) {
  if (options.gpu === false || process.env.CLICKVIDEO_RENDER_GPU === '0') return false;
  if (options.gpu === true || process.env.CLICKVIDEO_RENDER_GPU === '1') return true;
  // Default to hardware GPU WebGL2 on Windows/macOS desktop workstations (auto-falls back to SwiftShader if unavailable)
  return process.platform === 'win32' || process.platform === 'darwin';
}

export async function launchBrowser(options = {}) {
  const executablePath = chromiumPath(options.executablePath);
  const headless = options.headless !== false;
  if (!options.render) {
    return chromium.launch({ executablePath, headless, args: [] });
  }
  if (isGpuRenderEnabled(options)) {
    try {
      return await chromium.launch({ executablePath, headless, args: GPU_RENDER_ARGS });
    } catch {
      /* Fall back cleanly to deterministic SwiftShader software GL. */
    }
  }
  return chromium.launch({ executablePath, headless, args: SWIFTSHADER_ARGS });
}
