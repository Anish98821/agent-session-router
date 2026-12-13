import path from 'node:path';
import fs from 'node:fs';

import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const BASE = 'http://127.0.0.1:4800';
const OUT = path.join(ROOT, 'docs/assets/shots');
fs.mkdirSync(OUT, { recursive: true });

const browser = await puppeteer.launch({
  // Any installed Chrome/Chromium; puppeteer-core downloads no browser.
  executablePath: process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true,
  args: ['--hide-scrollbars', '--font-render-hinting=none'],
});

async function open(theme, viewport) {
  const page = await browser.newPage();
  await page.setViewport(viewport);
  await page.goto(BASE + '/', { waitUntil: 'networkidle0' });
  await page.evaluate((t) => localStorage.setItem('asr-theme-v2', t), theme);
  await page.goto(BASE + '/', { waitUntil: 'networkidle0' });
  await page.evaluate(() => document.fonts.ready);
  return page;
}

const settle = (ms = 500) => new Promise((r) => setTimeout(r, ms));
async function shot(page, name) {
  await settle();
  const file = path.join(OUT, `${name}.webp`);
  await page.screenshot({ path: file, type: 'webp', quality: 90 });
  console.log(name, Math.round(fs.statSync(file).size / 1024) + ' kB');
}

// The site uses one view, a session's overview, in both themes; the page
// shows the one matching its own theme (system, or the toggle).
const DESKTOP = { width: 1440, height: 900, deviceScaleFactor: 2 };
for (const theme of ['light', 'dark']) {
  const page = await open(theme, DESKTOP);
  await page.click('::-p-text(fix flaky CI)');
  await page.waitForSelector('::-p-text(Endpoint)');
  await shot(page, `session-${theme}`);
  await page.close();
}

await browser.close();
