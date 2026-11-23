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

const DESKTOP = { width: 1440, height: 900, deviceScaleFactor: 2 };
for (const theme of ['light', 'dark']) {
  const page = await open(theme, DESKTOP);
  await shot(page, `dashboard-${theme}`);

  await page.click('::-p-text(fix flaky CI)');
  await page.waitForSelector('::-p-text(Endpoint)');
  await shot(page, `session-${theme}`);

  await page.click('[role="tab"]::-p-text(Activity)');
  await page.waitForSelector('::-p-text(retries a 503)');
  await shot(page, `activity-${theme}`);

  await page.click('[role="tab"]::-p-text(Terminal)');
  await page.waitForSelector('.xterm-rows');
  await settle(900);
  await shot(page, `terminal-${theme}`);
  // The terminal panel on its own (key row + xterm), for the features grid.
  const panel = await page.$('[role="tabpanel"][data-state="active"]');
  const file = path.join(OUT, `terminal-panel-${theme}.webp`);
  await panel.screenshot({ path: file, type: 'webp', quality: 90 });
  console.log(`terminal-panel-${theme}`, Math.round(fs.statSync(file).size / 1024) + ' kB');
  await page.close();
}

const PHONE = { width: 390, height: 844, deviceScaleFactor: 3, isMobile: true, hasTouch: true };
for (const theme of ['light', 'dark']) {
  const page = await open(theme, PHONE);
  await shot(page, `mobile-${theme}`);
  await page.close();
}

await browser.close();
