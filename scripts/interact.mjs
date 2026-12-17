// Interactive smoke test: start curtain, HUD, WASD walking, mouse drag look, shortcuts.
import { chromium } from 'playwright';
import fs from 'node:fs';
fs.mkdirSync('shots/ui', { recursive: true });
const browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, args: ['--enable-unsafe-webgpu', '--enable-features=WebGPU,Vulkan', '--use-angle=d3d11', '--ignore-gpu-blocklist', '--enable-gpu', '--disable-background-timer-throttling'] });
const page = await browser.newPage({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1 });
const logs = [];
page.on('console', (m) => { if (m.type() === 'error') { const t = m.text(); if (!t.includes('favicon') && !t.includes('404')) logs.push('[error] ' + t.slice(0, 300)); } });
page.on('pageerror', (e) => logs.push('[pageerror] ' + e.message.slice(0, 400)));
await page.goto('http://127.0.0.1:5199/?q=high', { waitUntil: 'load', timeout: 60000 });
await page.waitForFunction(() => window.__app && window.__app.ready, null, { timeout: 90000 });
await page.waitForTimeout(2500);
await page.screenshot({ path: 'shots/ui/01_curtain.png' });
console.log('curtain visible:', await page.locator('#curtain').isVisible(), 'start btn:', await page.locator('#startBtn').isVisible());
await page.click('#startBtn');
await page.waitForTimeout(3500);
await page.screenshot({ path: 'shots/ui/02_started_hud.png' });
const p0 = await page.evaluate(() => { const i = window.__app.info(); return { x: i.player.x, z: i.player.z, started: window.__app.info().started ?? null }; });
console.log('after start', JSON.stringify(p0), 'hud hidden attr:', await page.locator('#hud').getAttribute('hidden'));
// walk forward 3 s
await page.keyboard.down('KeyW');
await page.waitForTimeout(3000);
await page.keyboard.up('KeyW');
await page.waitForTimeout(400);
const p1 = await page.evaluate(() => { const i = window.__app.info(); return { x: i.player.x, z: i.player.z, yaw: i.player.yaw, pitch: i.player.pitch }; });
console.log('after W 3s', JSON.stringify(p1));
await page.screenshot({ path: 'shots/ui/03_walked.png' });
// strafe + look drag
await page.mouse.move(800, 450); await page.mouse.down(); await page.mouse.move(1000, 430, { steps: 12 }); await page.mouse.up();
await page.keyboard.down('KeyD'); await page.waitForTimeout(1200); await page.keyboard.up('KeyD');
await page.waitForTimeout(300);
const p2 = await page.evaluate(() => { const i = window.__app.info(); return { x: i.player.x, z: i.player.z, yaw: i.player.yaw, pitch: i.player.pitch, fps: i.fps, quality: window.__app.getQuality() }; });
console.log('after drag+D', JSON.stringify(p2));
await page.screenshot({ path: 'shots/ui/04_looked.png' });
// shortcuts
await page.keyboard.press('Digit5'); await page.waitForTimeout(1500);
await page.screenshot({ path: 'shots/ui/05_key5_beach.png' });
await page.keyboard.press('KeyT'); await page.waitForTimeout(500);
console.log('after T crossing:', JSON.stringify(await page.evaluate(() => { const i = window.__app.info(); return { crossing: i.crossing, trainX: i.trainX }; })));
await page.keyboard.press('Digit1'); await page.keyboard.press('KeyH'); await page.waitForTimeout(1200);
console.log('HUD hidden class:', await page.locator('#hud').getAttribute('class'));
await page.screenshot({ path: 'shots/ui/06_hud_hidden.png' });
if (logs.length) console.log('LOGS:/n' + [...new Set(logs)].slice(0, 10).join('\n'));
await browser.close(); process.exit(0);
