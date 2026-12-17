// Ad-hoc pose screenshots. Usage: node scripts/snap.mjs <outDir> '<json array of {name,x,z,eye?,look:[x,y,z],train?,crossing?,wait?}>'
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
const outDir = process.argv[2] || 'shots/tmp';
const poses = JSON.parse(process.argv[3] || '[]');
fs.mkdirSync(outDir, { recursive: true });
const browser = await chromium.launch({
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true,
  args: ['--enable-unsafe-webgpu', '--enable-features=WebGPU,Vulkan', '--use-angle=d3d11', '--ignore-gpu-blocklist', '--enable-gpu', '--disable-background-timer-throttling']
});
const page = await browser.newPage({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1 });
const logs = [];
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') { const t = m.text(); if (!t.includes('favicon') && !t.includes('powerPreference') && !t.includes('PCFSoft')) logs.push(`[${m.type()}] ${t.slice(0, 400)}`); } });
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message.slice(0, 600)}`));
try {
  await page.goto('http://127.0.0.1:5199/?autostart=1&ui=0&view=classic&q=high', { waitUntil: 'load', timeout: 60000 });
  await page.waitForFunction(() => window.__app && window.__app.ready, null, { timeout: 90000 });
  await page.waitForTimeout(5000);
  for (const s of poses) {
    await page.evaluate((s) => {
      const a = window.__app; a.freeze(true);
      if (s.train !== undefined) a.setTrainPhase(s.train);
      if (s.crossing !== undefined) a.setCrossing(s.crossing);
      a.teleport(s.x, s.z, s.look, s.eye || 1.66);
      if (s.fov && a.camera) { a.camera.fov = s.fov; a.camera.updateProjectionMatrix(); }
      if (s.exposure !== undefined) a.setExposure(s.exposure);
    }, s);
    await page.waitForTimeout(s.wait || 2800);
    await page.screenshot({ path: path.join(outDir, s.name + '.png') });
    console.log('shot', s.name, JSON.stringify(await page.evaluate(() => { const i = window.__app.info(); return { fps: i.fps, exp: +i.exposure.value.toFixed(2), avg: +i.exposure.avgLum.toFixed(3) }; })));
  }
} catch (e) { console.log('RUN ERROR:', e.message.slice(0, 1000)); }
if (logs.length) console.log('LOGS:/n' + [...new Set(logs)].slice(0, 12).join('\n'));
await browser.close(); process.exit(0);
