import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';

export function chromiumPath(explicit) {
  const paths = [explicit, process.env.CLICKVIDEO_CHROMIUM_PATH, chromium.executablePath(),
    process.env.ProgramFiles && join(process.env.ProgramFiles, 'Google/Chrome/Application/chrome.exe'),
    process.env['ProgramFiles(x86)'] && join(process.env['ProgramFiles(x86)'], 'Microsoft/Edge/Application/msedge.exe'),
    '/usr/bin/chromium', '/usr/bin/google-chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'];
  const found = paths.find((path) => path && existsSync(path));
  if (!found) throw new Error('Chromium was not found. Set CLICKVIDEO_CHROMIUM_PATH or run npx playwright install chromium in packages/engine.');
  return found;
}
export function launchBrowser(options = {}) {
  return chromium.launch({ executablePath: chromiumPath(options.executablePath), headless: options.headless !== false,
    args: options.render ? ['--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--font-render-hinting=none'] : [] });
}
