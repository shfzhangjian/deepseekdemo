// Visual QA runner: loads the live scene in headless Chrome (WebGPU) and captures key viewpoints.
// Usage: node scripts/shoot.mjs [baseUrl] [outDir]
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const base = process.argv[2] || 'http://127.0.0.1:5199/';
const outDir = process.argv[3] || 'shots';
fs.mkdirSync(outDir, { recursive: true });

const shots = [
  { name: '01_classic_train', view: 'classic', train: 0.465, crossing: true, wait: 3200 },
  { name: '02_crossing_close', view: 'crossing', train: 0.47, crossing: true, wait: 3000 },
  { name: '03_signal_barrier', view: 'signal', train: 0.455, crossing: true, wait: 2800 },
  { name: '04_seaside_lookback', view: 'seaside', train: 0.475, crossing: true, wait: 3000 },
  { name: '05_beach_enoshima', view: 'beach', train: 0.46, crossing: true, wait: 4200 },
  { name: '06_overview', view: 'overview', train: 0.47, crossing: true, wait: 3000 }
];

const browser = await chromium.launch({
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true,
  args: ['--enable-unsafe-webgpu', '--enable-features=WebGPU,Vulkan', '--use-angle=d3d11', '--ignore-gpu-blocklist', '--enable-gpu', '--disable-background-timer-throttling']
});
const page = await browser.newPage({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1 });
const logs = [];
page.on('console', (m) => {
  if (m.type() === 'error' || m.type() === 'warning') {
    const t = m.text();
    if (!t.includes('favicon') && !t.includes('404')) logs.push(`[${m.type()}] ${t.slice(0, 500)}`);
  }
});
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message.slice(0, 800)}`));

const only = process.env.SHOTS ? process.env.SHOTS.split(',') : null;
try {
  await page.goto(base + '?autostart=1&ui=0&view=classic&q=high', { waitUntil: 'load', timeout: 60000 });
  await page.waitForFunction(() => window.__app && window.__app.ready, null, { timeout: 90000 });
  await page.waitForTimeout(5500);
  console.log('info:', JSON.stringify(await page.evaluate(() => window.__app.info())));

  for (const s of shots) {
    if (only && !only.some((o) => s.name.includes(o))) continue;
    await page.evaluate(({ view, train, crossing }) => {
      const a = window.__app;
      a.freeze(true);
      a.setView(view);
      if (train !== undefined) a.setTrainPhase(train);
      if (crossing !== undefined) a.setCrossing(crossing);
    }, s);
    await page.waitForTimeout(s.wait);
    const file = path.join(outDir, s.name + '.png');
    await page.screenshot({ path: file });
    console.log('shot', file, JSON.stringify(await page.evaluate(() => {
      const i = window.__app.info();
      return { fps: i.fps, exp: +i.exposure.value.toFixed(2), avg: +i.exposure.avgLum.toFixed(3), trainX: i.trainX && +i.trainX.toFixed(1) };
    })));
  }
} catch (e) {
  console.log('RUN ERROR:', e.message.slice(0, 1500));
  try { await page.screenshot({ path: path.join(outDir, 'error.png') }); } catch {}
}
if (logs.length) console.log('LOGS:/n' + [...new Set(logs)].slice(0, 25).join('\n'));
await browser.close();
process.exit(0);
