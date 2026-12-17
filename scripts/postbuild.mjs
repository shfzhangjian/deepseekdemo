// Post-build step for GitHub Pages: make sure Jekyll never touches the bundle.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'docs');
if (!fs.existsSync(path.join(out, 'index.html'))) {
  console.error('[postbuild] docs/index.html missing — run vite build first');
  process.exit(1);
}
fs.writeFileSync(path.join(out, '.nojekyll'), '');
const files = [];
const walk = (dir, rel = '') => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) walk(path.join(dir, e.name), r);
    else files.push([r, fs.statSync(path.join(dir, e.name)).size]);
  }
};
walk(out);
const total = files.reduce((s, f) => s + f[1], 0);
console.log(`[postbuild] docs/ ready: ${files.length} files, ${(total / 1024).toFixed(0)} KB`);
for (const [f, s] of files) console.log(`  ${f}  ${(s / 1024).toFixed(1)} KB`);
