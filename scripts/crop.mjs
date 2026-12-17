// Crop helper: node scripts/crop.mjs <in.png> <x> <y> <w> <h> <out.png> [scale]
import { chromium } from 'playwright';
import fs from 'node:fs';
const [inp, x, y, w, h, out, sc] = process.argv.slice(2);
const S = Number(sc || 3);
const b64 = fs.readFileSync(inp).toString('base64');
const browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
const page = await browser.newPage({ viewport: { width: Math.round(w * S), height: Math.round(h * S) } });
await page.setContent(`<body style="margin:0;overflow:hidden;background:#000"><img src="data:image/png;base64,${b64}" style="position:absolute;left:${-x * S}px;top:${-y * S}px;transform-origin:0 0;transform:scale(${S})"></body>`);
await page.waitForTimeout(500);
await page.screenshot({ path: out });
await browser.close();
