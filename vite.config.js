import { defineConfig } from 'vite';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const three = path.resolve(root, 'node_modules/three');

export default defineConfig({
  // Relative base so the production build can be served from any sub-path
  // (e.g. GitHub Pages: https://<user>.github.io/deepseekdemo/).
  base: './',
  server: { host: '127.0.0.1', port: 5173, strictPort: false },
  preview: { host: '127.0.0.1', port: 4173 },
  resolve: {
    alias: [
      { find: /^three\/webgpu$/, replacement: path.join(three, 'build/three.webgpu.js') },
      { find: /^three\/tsl$/, replacement: path.join(three, 'build/three.tsl.js') },
      { find: /^three\/addons\/(.*)$/, replacement: path.join(three, 'examples/jsm/$1') },
      { find: /^three$/, replacement: path.join(three, 'build/three.webgpu.js') }
    ]
  },
  cacheDir: '.vitecache',
  optimizeDeps: { noDiscovery: true, include: [] },
  // Build straight into docs/ so GitHub Pages can serve it from main:/docs.
  build: { target: 'esnext', outDir: 'docs', emptyOutDir: true, chunkSizeWarningLimit: 4000 }
});
