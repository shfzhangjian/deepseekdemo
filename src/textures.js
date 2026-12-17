// Procedural texture library for the Kamakurakokomae No.1 crossing scene.
// Everything is generated synchronously with Canvas 2D + seeded PRNG (deterministic, no network, no external images).
// Import-safe: no DOM access at module evaluation time; canvas creation happens only inside functions.
//
// Public surface (see references/CONTRACT.md):
//   createTextureLibrary() -> T  (17 texture sets + makeTextTexture / makeSignTexture / makeLabelTexture)
//   disposeTextureLibrary(T)     (optional helper)
//
// All texture sets: { map, roughnessMap?, bumpMap? }.  map = SRGB, aux maps = NoColorSpace, anisotropy 8.
// Ground / wall sets use RepeatWrapping on every map.

import * as THREE from 'three';

// ---------------------------------------------------------------------------
// Deterministic PRNG + tileable value noise
// ---------------------------------------------------------------------------

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Grids are indexed by (log2(size) * 16 + channel). Sizes are powers of two (2..512).
// Sampling at u*size / v*size guarantees exact wrap-around at u,v = 1.
const GRIDS = [];

function gridAt(lg, ch) {
  const key = lg * 16 + ch;
  let g = GRIDS[key];
  if (g === undefined) {
    const size = 1 << lg;
    const rnd = mulberry32(((size * 2654435761) ^ (ch * 40503 + 977) ^ 0x9e3779b9) >>> 0);
    g = new Float32Array(size * size);
    for (let i = 0; i < g.length; i++) g[i] = rnd();
    GRIDS[key] = g;
  }
  return g;
}

// Single octave of smooth value noise. sy / sx are integer stretch factors (keeps tiling exact).
// sy > 1  -> fine along v, smooth along u  (horizontal streaks)
// sx > 1  -> fine along u, smooth along v  (vertical streaks)
function noiseAt(g, lg, u, v, sy = 1, sx = 1) {
  const size = 1 << lg;
  const mask = size - 1;
  const x = u * size * sx;
  const y = v * size * sy;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const tx = fx * fx * (3 - 2 * fx);
  const ty = fy * fy * (3 - 2 * fy);
  const ix0 = x0 & mask;
  const ix1 = (x0 + 1) & mask;
  const r0 = (y0 & mask) * size;
  const r1 = ((y0 + 1) & mask) * size;
  const a = g[r0 + ix0];
  const b = g[r0 + ix1];
  const c = g[r1 + ix0];
  const d = g[r1 + ix1];
  const top = a + (b - a) * tx;
  const bot = c + (d - c) * tx;
  return top + (bot - top) * ty;
}

// Fractal Brownian motion built from tileable grids. lg0 = log2(cells across), oct octaves, ch..ch+oct-1 channels.
function fbm(u, v, lg0, oct, ch = 0, gain = 0.5, sy = 1) {
  let amp = 1;
  let sum = 0;
  let norm = 0;
  for (let o = 0; o < oct; o++) {
    const lg = lg0 + o;
    sum += amp * noiseAt(gridAt(lg, ch + o), lg, u, v, sy);
    norm += amp;
    amp *= gain;
  }
  return sum / norm;
}

// Precomputed tileable low-frequency field (res x res, res power of two). Built from fbm once, then
// bilinearly sampled per pixel — 3-4x cheaper than re-evaluating multi-octave fbm for every texel.
function makeField(lg0, oct, ch, res, gain = 0.5) {
  const f = new Float32Array(res * res);
  for (let y = 0; y < res; y++) {
    const v = (y + 0.5) / res;
    for (let x = 0; x < res; x++) f[y * res + x] = fbm((x + 0.5) / res, v, lg0, oct, ch, gain);
  }
  return f;
}

function fsample(f, res, u, v) {
  const x = u * res - 0.5;
  const y = v * res - 0.5;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const m = res - 1;
  const ix0 = x0 & m;
  const ix1 = (x0 + 1) & m;
  const r0 = (y0 & m) * res;
  const r1 = ((y0 + 1) & m) * res;
  const a = f[r0 + ix0];
  const b = f[r0 + ix1];
  const c = f[r1 + ix0];
  const d = f[r1 + ix1];
  const top = a + (b - a) * fx;
  const bot = c + (d - c) * fx;
  return top + (bot - top) * fy;
}

function vstreak(u, v, lg, ch, k) {
  return noiseAt(gridAt(lg, ch), lg, u, v, 1, k);
}

function hstreak(u, v, lg, ch, k) {
  return noiseAt(gridAt(lg, ch), lg, u, v, k, 1);
}

// ---------------------------------------------------------------------------
// Small math / colour helpers
// ---------------------------------------------------------------------------

const sat = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const clampN = (v, a, b) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;
function sstep(a, b, x) {
  const t = sat((x - a) / (b - a));
  return t * t * (3 - 2 * t);
}
const css = (r, g, b, a) =>
  a === undefined
    ? `rgb(${Math.round(clampN(r, 0, 255))},${Math.round(clampN(g, 0, 255))},${Math.round(clampN(b, 0, 255))})`
    : `rgba(${Math.round(clampN(r, 0, 255))},${Math.round(clampN(g, 0, 255))},${Math.round(clampN(b, 0, 255))},${a})`;

// ---------------------------------------------------------------------------
// Canvas / texture helpers
// ---------------------------------------------------------------------------

function createCanvas(w, h) {
  if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  }
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  throw new Error('textures.js: Canvas 2D is not available in this environment');
}

function canvasTexture(canvas, { srgb = true, repeat = true, name = '' } = {}) {
  const t = new THREE.CanvasTexture(canvas);
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.wrapS = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  t.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  t.anisotropy = 8;
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.name = name;
  t.needsUpdate = true;
  return t;
}

// Bake per-pixel RGB into a 2D context.
function bake(ctx, w, h, fn) {
  const img = ctx.createImageData(w, h);
  const d = img.data;
  const out = new Float32Array(8);
  let i = 0;
  for (let y = 0; y < h; y++) {
    const v = (y + 0.5) / h;
    for (let x = 0; x < w; x++) {
      fn((x + 0.5) / w, v, out);
      d[i] = out[0];
      d[i + 1] = out[1];
      d[i + 2] = out[2];
      d[i + 3] = 255;
      i += 4;
    }
  }
  ctx.putImageData(img, 0, 0);
}

// Bake one scalar channel (out[idx], 0..255) as a grayscale map.
function bakeGray(ctx, w, h, fn, idx) {
  const img = ctx.createImageData(w, h);
  const d = img.data;
  const out = new Float32Array(8);
  let i = 0;
  for (let y = 0; y < h; y++) {
    const v = (y + 0.5) / h;
    for (let x = 0; x < w; x++) {
      fn((x + 0.5) / w, v, out);
      const g = out[idx];
      d[i] = g;
      d[i + 1] = g;
      d[i + 2] = g;
      d[i + 3] = 255;
      i += 4;
    }
  }
  ctx.putImageData(img, 0, 0);
}

// Bake map (out[0..2]) + roughness (out[3]) + bump (out[4]) in a single pixel pass (all same size).
function bakeSet(mctx, rctx, bctx, w, h, fn) {
  const mi = mctx.createImageData(w, h);
  const ri = rctx.createImageData(w, h);
  const bi = bctx.createImageData(w, h);
  const md = mi.data;
  const rd = ri.data;
  const bd = bi.data;
  const out = new Float32Array(8);
  let i = 0;
  for (let y = 0; y < h; y++) {
    const v = (y + 0.5) / h;
    for (let x = 0; x < w; x++, i += 4) {
      fn((x + 0.5) / w, v, out);
      md[i] = out[0];
      md[i + 1] = out[1];
      md[i + 2] = out[2];
      md[i + 3] = 255;
      const rv = out[3];
      rd[i] = rv;
      rd[i + 1] = rv;
      rd[i + 2] = rv;
      rd[i + 3] = 255;
      const bv = out[4];
      bd[i] = bv;
      bd[i + 1] = bv;
      bd[i + 2] = bv;
      bd[i + 3] = 255;
    }
  }
  mctx.putImageData(mi, 0, 0);
  rctx.putImageData(ri, 0, 0);
  bctx.putImageData(bi, 0, 0);
}

// Bake map (out[0..2]) and roughness (out[3]) in one pass, bump (out[4]) separately at another size.
function bakeMapRough(mctx, rctx, w, h, fn) {
  const mi = mctx.createImageData(w, h);
  const ri = rctx.createImageData(w, h);
  const md = mi.data;
  const rd = ri.data;
  const out = new Float32Array(8);
  let i = 0;
  for (let y = 0; y < h; y++) {
    const v = (y + 0.5) / h;
    for (let x = 0; x < w; x++, i += 4) {
      fn((x + 0.5) / w, v, out);
      md[i] = out[0];
      md[i + 1] = out[1];
      md[i + 2] = out[2];
      md[i + 3] = 255;
      const rv = out[3];
      rd[i] = rv;
      rd[i + 1] = rv;
      rd[i + 2] = rv;
      rd[i + 3] = 255;
    }
  }
  mctx.putImageData(mi, 0, 0);
  rctx.putImageData(ri, 0, 0);
}

// Wrap offsets (in S-space) for a bbox that may cross tile edges.
function wrapOffsets(minX, minY, maxX, maxY, S, margin = 0) {
  const xs = [0];
  const ys = [0];
  if (minX - margin < 0) xs.push(S);
  if (maxX + margin > S) xs.push(-S);
  if (minY - margin < 0) ys.push(S);
  if (maxY + margin > S) ys.push(-S);
  const res = [];
  for (const ox of xs) for (const oy of ys) res.push([ox, oy]);
  return res;
}

// Soft vertical rain / runoff streak in S-space (layered rects for soft horizontal edges).
function drawStreak(ctx, x, y0, len, w, col, alpha) {
  const y1 = y0 + len;
  const g = ctx.createLinearGradient(0, y0, 0, y1);
  g.addColorStop(0, `rgba(${col[0]},${col[1]},${col[2]},${alpha})`);
  g.addColorStop(0.2, `rgba(${col[0]},${col[1]},${col[2]},${alpha * 0.8})`);
  g.addColorStop(0.65, `rgba(${col[0]},${col[1]},${col[2]},${alpha * 0.35})`);
  g.addColorStop(1, `rgba(${col[0]},${col[1]},${col[2]},0)`);
  ctx.fillStyle = g;
  const layers = [
    [1, 0.3],
    [0.62, 0.34],
    [0.3, 0.46]
  ];
  for (const [wf, af] of layers) {
    ctx.globalAlpha = af;
    ctx.fillRect(x - (w * wf) / 2, y0, w * wf, len);
  }
  ctx.globalAlpha = 1;
}

// Stroke crack polylines with tile wrapping. `style(ctx, line)` performs the stroke calls.
function drawCrackLines(ctx, lines, S, scale, style) {
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  for (const ln of lines) {
    const pts = ln.pts;
    let minX = 1e9;
    let minY = 1e9;
    let maxX = -1e9;
    let maxY = -1e9;
    for (const p of pts) {
      if (p[0] < minX) minX = p[0];
      if (p[0] > maxX) maxX = p[0];
      if (p[1] < minY) minY = p[1];
      if (p[1] > maxY) maxY = p[1];
    }
    const m = 40 + ln.w * 2;
    for (let ox = -S; ox <= S; ox += S) {
      if (maxX + ox < -m || minX + ox > S + m) continue;
      for (let oy = -S; oy <= S; oy += S) {
        if (maxY + oy < -m || minY + oy > S + m) continue;
        ctx.save();
        ctx.scale(scale, scale);
        ctx.translate(ox, oy);
        ctx.beginPath();
        ctx.moveTo(pts[0][0], pts[0][1]);
        if (pts.length === 2) {
          ctx.lineTo(pts[1][0], pts[1][1]);
        } else {
          for (let i = 1; i < pts.length - 1; i++) {
            const mx = (pts[i][0] + pts[i + 1][0]) * 0.5;
            const my = (pts[i][1] + pts[i + 1][1]) * 0.5;
            ctx.quadraticCurveTo(pts[i][0], pts[i][1], mx, my);
          }
          const lp = pts[pts.length - 1];
          ctx.lineTo(lp[0], lp[1]);
        }
        style(ctx, ln);
        ctx.restore();
      }
    }
  }
  ctx.restore();
}

// Random-walk cracks (optionally branching).
function makeCrackLines(rnd, S, count, lenMin, lenMax, wMin, wMax, branchP = 0.3) {
  const lines = [];
  const walk = (x, y, ang, len, w, depth) => {
    const pts = [[x, y]];
    let a = ang;
    let t = 0;
    while (t < len) {
      const step = 10 + rnd() * 20;
      a += (rnd() - 0.5) * 0.7 + (ang - a) * 0.1;
      x += Math.cos(a) * step;
      y += Math.sin(a) * step;
      t += step;
      pts.push([x, y]);
      if (depth < 2 && rnd() < branchP * 0.16) {
        walk(x, y, a + (rnd() < 0.5 ? 1 : -1) * (0.45 + rnd() * 0.7), len * (0.25 + rnd() * 0.3), w * 0.78, depth + 1);
      }
    }
    if (pts.length > 1) lines.push({ pts, w });
  };
  for (let i = 0; i < count; i++) {
    walk(rnd() * S, rnd() * S, rnd() * Math.PI * 2, lenMin + rnd() * (lenMax - lenMin), wMin + rnd() * (wMax - wMin), 0);
  }
  return lines;
}

// Clusters of roughly parallel cracks with short cross links ("alligator" / fatigue cracking).
function makeAlligator(rnd, S, clusters) {
  const lines = [];
  for (let c = 0; c < clusters; c++) {
    const cx = rnd() * S;
    const cy = rnd() * S;
    const ang = rnd() * Math.PI;
    const ca = Math.cos(ang);
    const sa = Math.sin(ang);
    const n = 5 + ((rnd() * 5) | 0);
    const span = 110 + rnd() * 170;
    for (let k = 0; k < n; k++) {
      const off = (k / (n - 1) - 0.5) * span + (rnd() - 0.5) * 24;
      const len = 90 + rnd() * 190;
      const start = (rnd() - 0.5) * len * 0.7;
      let x = cx - sa * off + ca * start;
      let y = cy + ca * off + sa * start;
      let a = ang + (rnd() - 0.5) * 0.45;
      const pts = [[x, y]];
      let t = 0;
      while (t < len) {
        const st = 12 + rnd() * 16;
        a += (rnd() - 0.5) * 0.6 + (ang - a) * 0.12;
        x += Math.cos(a) * st;
        y += Math.sin(a) * st;
        t += st;
        pts.push([x, y]);
      }
      lines.push({ pts, w: 1.1 + rnd() * 1.1 });
    }
    const m = 2 + ((rnd() * 3) | 0);
    for (let k = 0; k < m; k++) {
      const a0 = rnd() * Math.PI * 2;
      const r0 = rnd() * span * 0.35;
      let x = cx + Math.cos(a0) * r0;
      let y = cy + Math.sin(a0) * r0;
      let a = a0;
      const pts = [[x, y]];
      for (let s = 0; s < 6; s++) {
        a += (rnd() - 0.5) * 1.6;
        const st = 10 + rnd() * 14;
        x += Math.cos(a) * st;
        y += Math.sin(a) * st;
        pts.push([x, y]);
      }
      lines.push({ pts, w: 1.0 + rnd() * 0.9 });
    }
  }
  return lines;
}

// ---------------------------------------------------------------------------
// ASPHALT (standard / worn / patch)  — 1024 map, 512 roughness + bump
// ---------------------------------------------------------------------------

// Builds all three asphalt variants in one shared-noise pass (cheap) then adds per-variant 2D features.
function buildAsphaltAll() {
  const S = 1024;
  const A = 512;
  const ORDER = ['standard', 'worn', 'patch'];
  const MODES = {
    standard: {
      seed: 1011,
      base: [84, 84, 87],
      saltTo: [142, 139, 132],
      saltAmt: 0.46,
      aggLight: [160, 156, 148],
      aggAmt: 0.62,
      darkAmt: 0.5,
      band: 0.55,
      roughBase: 0.885,
      tarN: 3,
      tarLen: [420, 820],
      tarW: [3.6, 6.0],
      clusters: 2,
      oil: 4,
      scuffs: 0,
      patches: [{ x0: 0.52, y0: 0.07, x1: 0.95, y1: 0.43, tone: 0.86, saltMul: 0.55 }]
    },
    worn: {
      seed: 2029,
      base: [110, 108, 102],
      saltTo: [172, 167, 155],
      saltAmt: 0.68,
      aggLight: [190, 184, 172],
      aggAmt: 0.82,
      darkAmt: 0.42,
      band: 0.0,
      roughBase: 0.915,
      tarN: 2,
      tarLen: [320, 620],
      tarW: [3.0, 5.0],
      clusters: 5,
      oil: 2,
      scuffs: 9,
      patches: [{ x0: 0.06, y0: 0.55, x1: 0.4, y1: 0.92, tone: 1.1, saltMul: 1.25 }]
    },
    patch: {
      seed: 3041,
      base: [64, 65, 68],
      saltTo: [112, 110, 106],
      saltAmt: 0.28,
      aggLight: [132, 129, 122],
      aggAmt: 0.55,
      darkAmt: 0.55,
      band: 0.0,
      roughBase: 0.875,
      tarN: 4,
      tarLen: [380, 720],
      tarW: [3.8, 6.4],
      clusters: 2,
      oil: 2,
      scuffs: 2,
      patches: [
        { x0: 0.04, y0: 0.05, x1: 0.5, y1: 0.39, tone: 0.84, saltMul: 0.5 },
        { x0: 0.57, y0: 0.5, x1: 0.96, y1: 0.94, tone: 0.78, saltMul: 0.4 },
        { x0: 0.1, y0: 0.62, x1: 0.43, y1: 0.92, tone: 0.9, saltMul: 0.6 }
      ]
    }
  };
  // --- shared-noise pixel pass: sample the noise fields once, write all three variants with
  // decorrelating transforms (standard: identity, worn: mirror-X, patch: rotate 180).
  const ST = {};
  for (const m of ORDER) {
    ST[m] = { P: MODES[m], mapC: createCanvas(S, S), roughC: createCanvas(A, A), bumpC: createCanvas(A, A) };
  }
  const F_n1 = makeField(2, 3, 0, 32);
  const F_n2 = makeField(5, 2, 3, 128);
  const F_salt = makeField(3, 3, 5, 64);
  const G_G1 = gridAt(9, 9);
  const G_G2 = gridAt(8, 10);
  const G_FINE = gridAt(9, 11);
  const o = new Float32Array(8);

  // colour (o[0..2]) + roughness (o[3]) + bump (o[4]) for one variant from shared noise samples
  function shadeMode(P, u, v, n1, n2, saltN, g1, g2, fine, o) {
    const patches = P.patches;
    let tone = 1;
    let saltMul = 1;
    let inPatch = 0;
    if (patches.length) {
      const j = (fine - 0.5) * 0.014;
      for (let i = 0; i < patches.length; i++) {
        const p = patches[i];
        if (u > p.x0 + j && u < p.x1 - j && v > p.y0 + j && v < p.y1 - j) {
          tone = p.tone;
          saltMul = p.saltMul;
          inPatch = 1;
          break;
        }
      }
    }
    let L = (1 + (n1 - 0.5) * 0.24 + (n2 - 0.5) * 0.11) * tone;
    let band = 0;
    if (P.band > 0) {
      const d1 = (u - 0.27) / 0.07;
      const d2 = (u - 0.73) / 0.07;
      band = (Math.exp(-d1 * d1) + Math.exp(-d2 * d2)) * P.band;
      L *= 1 + band * 0.1;
    }
    const salt = sstep(0.5, 0.78, saltN + (n1 - 0.5) * 0.5) * P.saltAmt * saltMul;
    const agg = g1 * 0.62 + g2 * 0.38;
    const lightA = sstep(0.72, 0.9, agg) * P.aggAmt;
    const darkA = sstep(0.74, 0.92, (1 - g1) * 0.6 + (1 - g2) * 0.4) * P.darkAmt;
    const base = P.base;
    const st = P.saltTo;
    const al = P.aggLight;
    let r = base[0] * L;
    let g = base[1] * L;
    let b = base[2] * L;
    r += (st[0] - r) * salt;
    g += (st[1] - g) * salt;
    b += (st[2] - b) * salt;
    r += (al[0] - r) * lightA;
    g += (al[1] - g) * lightA;
    b += (al[2] - b) * lightA;
    const dk = 1 - darkA * 0.52;
    r *= dk;
    g *= dk;
    b *= dk;
    const f = (fine - 0.5) * 16 + (g2 - 0.5) * 10;
    o[0] = r + f;
    o[1] = g + f;
    o[2] = b + f;
    o[3] =
      clampN(P.roughBase + (g2 - 0.5) * 0.07 + (n2 - 0.5) * 0.05 + salt * 0.045 - band * 0.045 - lightA * 0.02, 0.82, 0.97) * 255;
    o[4] =
      clampN(0.5 + (g1 - 0.5) * 0.34 + (g2 - 0.5) * 0.16 + lightA * 0.2 - darkA * 0.22 + (n2 - 0.5) * 0.12 + inPatch * 0.04, 0, 1) * 255;
  }

  // map pass (1024)
  {
    const S0 = ST.standard;
    const S1 = ST.worn;
    const S2 = ST.patch;
    const c0 = S0.mapC.getContext('2d');
    const c1 = S1.mapC.getContext('2d');
    const c2 = S2.mapC.getContext('2d');
    const img0 = c0.createImageData(S, S);
    const img1 = c1.createImageData(S, S);
    const img2 = c2.createImageData(S, S);
    const d0 = img0.data;
    const d1 = img1.data;
    const d2 = img2.data;
    for (let y = 0; y < S; y++) {
      const v = (y + 0.5) / S;
      const y2 = S - 1 - y;
      for (let x = 0; x < S; x++) {
        const u = (x + 0.5) / S;
        const n1 = fsample(F_n1, 32, u, v);
        const n2 = fsample(F_n2, 128, u, v);
        const saltN = fsample(F_salt, 64, u, v);
        const g1 = noiseAt(G_G1, 9, u, v);
        const g2 = noiseAt(G_G2, 8, u, v);
        const fine = noiseAt(G_FINE, 9, u, v);
        const x2 = S - 1 - x;
        let i = (y * S + x) * 4;
        shadeMode(S0.P, u, v, n1, n2, saltN, g1, g2, fine, o);
        d0[i] = o[0];
        d0[i + 1] = o[1];
        d0[i + 2] = o[2];
        d0[i + 3] = 255;
        i = (y * S + x2) * 4;
        shadeMode(S1.P, 1 - u, v, n1, n2, saltN, g1, g2, fine, o);
        d1[i] = o[0];
        d1[i + 1] = o[1];
        d1[i + 2] = o[2];
        d1[i + 3] = 255;
        i = (y2 * S + x2) * 4;
        shadeMode(S2.P, 1 - u, 1 - v, n1, n2, saltN, g1, g2, fine, o);
        d2[i] = o[0];
        d2[i + 1] = o[1];
        d2[i + 2] = o[2];
        d2[i + 3] = 255;
      }
    }
    c0.putImageData(img0, 0, 0);
    c1.putImageData(img1, 0, 0);
    c2.putImageData(img2, 0, 0);
  }

  // aux pass (512): roughness + bump
  {
    const rr = [];
    const bb = [];
    for (const m of ORDER) {
      const rc = ST[m].roughC.getContext('2d');
      const bc = ST[m].bumpC.getContext('2d');
      const ri = rc.createImageData(A, A);
      const bi = bc.createImageData(A, A);
      rr.push(ri.data);
      bb.push(bi.data);
      ST[m].roughImg = ri;
      ST[m].bumpImg = bi;
    }
    for (let y = 0; y < A; y++) {
      const v = (y + 0.5) / A;
      const y2 = A - 1 - y;
      for (let x = 0; x < A; x++) {
        const u = (x + 0.5) / A;
        const n1 = fsample(F_n1, 32, u, v);
        const n2 = fsample(F_n2, 128, u, v);
        const saltN = fsample(F_salt, 64, u, v);
        const g1 = noiseAt(G_G1, 9, u, v);
        const g2 = noiseAt(G_G2, 8, u, v);
        const fine = noiseAt(G_FINE, 9, u, v);
        const x2 = A - 1 - x;
        const idx = [(y * A + x) * 4, (y * A + x2) * 4, (y2 * A + x2) * 4];
        shadeMode(ST.standard.P, u, v, n1, n2, saltN, g1, g2, fine, o);
        let i = idx[0];
        rr[0][i] = rr[0][i + 1] = rr[0][i + 2] = o[3];
        rr[0][i + 3] = 255;
        bb[0][i] = bb[0][i + 1] = bb[0][i + 2] = o[4];
        bb[0][i + 3] = 255;
        shadeMode(ST.worn.P, 1 - u, v, n1, n2, saltN, g1, g2, fine, o);
        i = idx[1];
        rr[1][i] = rr[1][i + 1] = rr[1][i + 2] = o[3];
        rr[1][i + 3] = 255;
        bb[1][i] = bb[1][i + 1] = bb[1][i + 2] = o[4];
        bb[1][i + 3] = 255;
        shadeMode(ST.patch.P, 1 - u, 1 - v, n1, n2, saltN, g1, g2, fine, o);
        i = idx[2];
        rr[2][i] = rr[2][i + 1] = rr[2][i + 2] = o[3];
        rr[2][i + 3] = 255;
        bb[2][i] = bb[2][i + 1] = bb[2][i + 2] = o[4];
        bb[2][i + 3] = 255;
      }
    }
    for (const m of ORDER) {
      ST[m].roughC.getContext('2d').putImageData(ST[m].roughImg, 0, 0);
      ST[m].bumpC.getContext('2d').putImageData(ST[m].bumpImg, 0, 0);
    }
  }

  // --- per-variant 2D features (oil, cracks, seams, scuffs)
  for (const mode of ORDER) {
  const P = MODES[mode];
  const patches = P.patches;
  const mapC = ST[mode].mapC;
  const roughC = ST[mode].roughC;
  const bumpC = ST[mode].bumpC;
  const mctx = mapC.getContext('2d');
  const rctx = roughC.getContext('2d');
  const bctx = bumpC.getContext('2d');
  const rnd = mulberry32(P.seed);

  // --- faded light scuff / oxidation smudges (worn variant mostly)
  if (P.scuffs > 0) {
    for (let i = 0; i < P.scuffs; i++) {
      const cx = (0.08 + rnd() * 0.84) * S;
      const cy = (0.08 + rnd() * 0.84) * S;
      const rx = (0.05 + rnd() * 0.1) * S;
      const ry = rx * (0.35 + rnd() * 0.4);
      const a = 0.06 + rnd() * 0.08;
      const rot = rnd() * Math.PI;
      mctx.save();
      mctx.translate(cx, cy);
      mctx.rotate(rot);
      mctx.scale(1, ry / rx);
      const g = mctx.createRadialGradient(0, 0, rx * 0.1, 0, 0, rx);
      g.addColorStop(0, `rgba(214,208,196,${a})`);
      g.addColorStop(0.6, `rgba(206,200,188,${a * 0.55})`);
      g.addColorStop(1, 'rgba(200,195,184,0)');
      mctx.fillStyle = g;
      mctx.beginPath();
      mctx.arc(0, 0, rx, 0, 6.2832);
      mctx.fill();
      mctx.restore();
    }
  }

  // --- oil drips (soft dark stains, slightly glossier in roughness map)
  for (let i = 0; i < P.oil; i++) {
    const cx = 0.12 + rnd() * 0.76;
    const cy = 0.12 + rnd() * 0.76;
    const nb = 3 + ((rnd() * 4) | 0);
    for (let k = 0; k < nb; k++) {
      const bx = (cx + (rnd() - 0.5) * 0.075) * S;
      const by = (cy + (rnd() - 0.5) * 0.075) * S;
      const rad = (0.014 + rnd() * 0.034) * S;
      const a = 0.55 + rnd() * 0.45;
      const rot = rnd() * Math.PI;
      mctx.save();
      mctx.translate(bx, by);
      mctx.rotate(rot);
      mctx.scale(1, 0.72);
      const g = mctx.createRadialGradient(0, 0, rad * 0.1, 0, 0, rad);
      g.addColorStop(0, `rgba(13,12,11,${0.36 * a})`);
      g.addColorStop(0.55, `rgba(15,14,13,${0.22 * a})`);
      g.addColorStop(1, 'rgba(16,15,14,0)');
      mctx.fillStyle = g;
      mctx.beginPath();
      mctx.arc(0, 0, rad, 0, 6.2832);
      mctx.fill();
      mctx.restore();

      rctx.save();
      rctx.scale(0.5, 0.5);
      rctx.translate(bx, by);
      rctx.rotate(rot);
      rctx.scale(1, 0.72);
      const g2 = rctx.createRadialGradient(0, 0, rad * 0.1, 0, 0, rad);
      g2.addColorStop(0, `rgba(74,74,74,${0.55 * a})`);
      g2.addColorStop(1, 'rgba(74,74,74,0)');
      rctx.fillStyle = g2;
      rctx.beginPath();
      rctx.arc(0, 0, rad, 0, 6.2832);
      rctx.fill();
      rctx.restore();
    }
  }

  // --- cracks: tar-sealed veins + hairline / alligator fatigue cracking
  const tarLines = makeCrackLines(mulberry32(P.seed + 1), S, P.tarN, P.tarLen[0], P.tarLen[1], P.tarW[0], P.tarW[1], 0.42);
  const hairLines = makeAlligator(mulberry32(P.seed + 2), S, P.clusters);
  hairLines.push(...makeCrackLines(mulberry32(P.seed + 3), S, 3 + P.clusters, 120, 380, 1.1, 2.0, 0.25));

  drawCrackLines(mctx, tarLines, S, 1, (ctx, ln) => {
    ctx.strokeStyle = 'rgba(22,22,24,0.16)';
    ctx.lineWidth = ln.w + 5;
    ctx.stroke();
    ctx.strokeStyle = 'rgba(24,24,26,0.52)';
    ctx.lineWidth = ln.w;
    ctx.stroke();
    ctx.strokeStyle = 'rgba(92,92,98,0.16)';
    ctx.lineWidth = Math.max(1, ln.w * 0.28);
    ctx.stroke();
  });
  drawCrackLines(bctx, tarLines, S, 0.5, (ctx, ln) => {
    ctx.strokeStyle = 'rgba(186,186,186,0.55)';
    ctx.lineWidth = ln.w * 1.1;
    ctx.stroke();
    ctx.strokeStyle = 'rgba(58,58,58,0.55)';
    ctx.lineWidth = Math.max(1, ln.w * 0.35);
    ctx.stroke();
  });
  drawCrackLines(rctx, tarLines, S, 0.5, (ctx, ln) => {
    ctx.strokeStyle = 'rgba(56,56,56,0.82)';
    ctx.lineWidth = ln.w;
    ctx.stroke();
  });

  drawCrackLines(mctx, hairLines, S, 1, (ctx, ln) => {
    ctx.strokeStyle = 'rgba(24,24,26,0.46)';
    ctx.lineWidth = ln.w;
    ctx.stroke();
    ctx.strokeStyle = 'rgba(190,188,180,0.10)';
    ctx.lineWidth = ln.w * 0.5;
    ctx.stroke();
  });
  drawCrackLines(bctx, hairLines, S, 0.5, (ctx, ln) => {
    ctx.strokeStyle = 'rgba(22,22,22,0.82)';
    ctx.lineWidth = Math.max(1.2, ln.w);
    ctx.stroke();
  });
  drawCrackLines(rctx, hairLines, S, 0.5, (ctx, ln) => {
    ctx.strokeStyle = 'rgba(120,120,120,0.35)';
    ctx.lineWidth = Math.max(1, ln.w);
    ctx.stroke();
  });

  // --- sealed seams around rectangular repair patches
  for (const p of patches) {
    const jr = mulberry32(P.seed + 7 + Math.round(p.x0 * 1000));
    const pts = [];
    const edges = [
      [p.x0, p.y0, p.x1, p.y0],
      [p.x1, p.y0, p.x1, p.y1],
      [p.x1, p.y1, p.x0, p.y1],
      [p.x0, p.y1, p.x0, p.y0]
    ];
    for (const [ax, ay, bx, by] of edges) {
      const n = 14;
      for (let i = 0; i < n; i++) {
        const t = i / n;
        pts.push([(ax + (bx - ax) * t) * S + (jr() - 0.5) * 5, (ay + (by - ay) * t) * S + (jr() - 0.5) * 5]);
      }
    }
    pts.push(pts[0]);
    const seam = { pts, w: 7 };
    drawCrackLines(mctx, [seam], S, 1, (ctx) => {
      ctx.strokeStyle = 'rgba(16,16,18,0.34)';
      ctx.lineWidth = 13;
      ctx.stroke();
      ctx.strokeStyle = 'rgba(16,16,18,0.92)';
      ctx.lineWidth = 6.5;
      ctx.stroke();
      ctx.strokeStyle = 'rgba(86,86,92,0.28)';
      ctx.lineWidth = 1.8;
      ctx.stroke();
    });
    drawCrackLines(bctx, [seam], S, 0.5, (ctx) => {
      ctx.strokeStyle = 'rgba(172,172,172,0.55)';
      ctx.lineWidth = 7;
      ctx.stroke();
    });
    drawCrackLines(rctx, [seam], S, 0.5, (ctx) => {
      ctx.strokeStyle = 'rgba(54,54,54,0.82)';
      ctx.lineWidth = 6.5;
      ctx.stroke();
    });
  }

  ST[mode].set = {
    map: canvasTexture(mapC, { srgb: true, repeat: true, name: `asphalt_${mode}_map` }),
    roughnessMap: canvasTexture(roughC, { srgb: false, repeat: true, name: `asphalt_${mode}_rough` }),
    bumpMap: canvasTexture(bumpC, { srgb: false, repeat: true, name: `asphalt_${mode}_bump` })
  };
  } // end for mode
  return { standard: ST.standard.set, worn: ST.worn.set, patch: ST.patch.set };
}

// ---------------------------------------------------------------------------
// CONCRETE retaining wall — 1024 map, 512 roughness + bump
// Designed for 0..1 vertical mapping (top = v0 / canvas top, bottom = canvas bottom);
// horizontally seamless.
// ---------------------------------------------------------------------------

function buildConcrete() {
  const S = 1024;
  const A = 512;
  const mapC = createCanvas(S, S);
  const roughC = createCanvas(A, A);
  const bumpC = createCanvas(A, A);
  const mctx = mapC.getContext('2d');
  const rctx = roughC.getContext('2d');
  const bctx = bumpC.getContext('2d');

  const HOLE_COLS = [0.125, 0.375, 0.625, 0.875];
  const HOLE_ROWS = [0.15, 0.4, 0.65, 0.9];
  const HOLE_R = 11;
  const HOLES = [];
  for (const cu of HOLE_COLS) for (const rv of HOLE_ROWS) HOLES.push([cu * S, rv * S]);

  const F_n1 = makeField(2, 4, 0, 64);
  const F_n2 = makeField(4, 3, 4, 128);
  const F_eff = makeField(4, 3, 7, 128);
  const F_damp = makeField(2, 2, 10, 16);
  const F_alg = makeField(4, 3, 12, 128);
  const G_FINE = gridAt(9, 15);
  const G_PORE = gridAt(9, 6);
  const BOARD_TONE = [];
  for (let b = 0; b < 8; b++) BOARD_TONE.push(1 + (noiseAt(gridAt(3, 6), 3, (b + 0.5) / 8, 0.37) - 0.5) * 0.1);

  function evalFn(u, v, o) {
    const n1 = fsample(F_n1, 64, u, v);
    const n2 = fsample(F_n2, 128, u, v);
    const effN = fsample(F_eff, 128, u, v);
    const damp = fsample(F_damp, 16, u, v);
    const algN = fsample(F_alg, 128, u, v);
    const fine = noiseAt(G_FINE, 9, u, v);
    const pore = noiseAt(G_PORE, 9, u, v);

    // formwork boards (8 horizontal boards, 128 px each)
    const by = v * 8;
    const bi = Math.floor(by) & 7;
    const fy = by - Math.floor(by);
    const dEdge = Math.min(fy, 1 - fy) * 128;
    const groove = sstep(3.4, 0.0, dEdge);
    const lip = Math.exp(-Math.pow((fy - 0.055) * 128, 2) / 12);
    const bt = BOARD_TONE[bi];

    // tie holes (soft recess + rust ring)
    let hole = 0;
    let ring = 0;
    {
      const cx = u * S;
      const cy = v * S;
      for (let i = 0; i < HOLES.length; i++) {
        const dx = cx - HOLES[i][0];
        if (dx > 60 || dx < -60) continue;
        const dy = cy - HOLES[i][1];
        if (dy > 60 || dy < -60) continue;
        const d = Math.sqrt(dx * dx + dy * dy);
        if (d < 60) {
          const h = sstep(HOLE_R + 2.5, HOLE_R - 2.0, d);
          if (h > hole) hole = h;
          const rg = sstep(30, 13, d) * sstep(8, 14, d);
          if (rg > ring) ring = rg;
        }
      }
    }

    const L = 1 + (n1 - 0.5) * 0.17 + (n2 - 0.5) * 0.085 + (fine - 0.5) * 0.055;
    let r = 166 * bt * L;
    let g = 160 * bt * L;
    let b = 147 * bt * L;

    // pinholes / bug holes
    const pm = sstep(0.86, 0.96, pore);
    r -= pm * 36;
    g -= pm * 34;
    b -= pm * 31;

    // board grooves + lip highlight
    const gk = 1 - groove * 0.42;
    r *= gk;
    g *= gk;
    b *= gk;
    r += lip * 9;
    g += lip * 9;
    b += lip * 8;

    // salt efflorescence (white bloom, stronger mid/lower)
    const eff = sstep(0.54, 0.8, effN + (n2 - 0.5) * 0.5) * (0.3 + 0.7 * sstep(0.12, 0.7, v));
    r += (230 - r) * eff * 0.55;
    g += (226 - g) * eff * 0.55;
    b += (216 - b) * eff * 0.55;

    // damp darkening
    const dm = sstep(0.45, 0.8, damp) * 0.24 + sstep(0.5, 1.0, v) * 0.12;
    const dk = 1 - dm * 0.34;
    r *= dk;
    g *= dk;
    b *= dk;

    // moss / algae growth toward the bottom
    const bot = sstep(0.6, 1.0, v);
    const alg = sstep(0.42, 0.72, algN * 0.75 + bot * 0.45) * bot;
    r += (58 - r) * alg * 0.74;
    g += (72 - g) * alg * 0.74;
    b += (44 - b) * alg * 0.74;
    const deep = sstep(0.86, 1.0, v) * sstep(0.35, 0.65, algN);
    r += (34 - r) * deep * 0.62;
    g += (46 - g) * deep * 0.62;
    b += (28 - b) * deep * 0.62;

    // tie hole recess + rust ring
    if (ring > 0) {
      r += (104 - r) * ring * 0.5;
      g += (84 - g) * ring * 0.5;
      b += (62 - b) * ring * 0.5;
    }
    if (hole > 0) {
      r += (40 - r) * hole * 0.92;
      g += (34 - g) * hole * 0.92;
      b += (28 - b) * hole * 0.92;
    }

    o[0] = r;
    o[1] = g;
    o[2] = b;
    o[3] =
      clampN(0.88 + (fine - 0.5) * 0.07 + eff * 0.03 - dm * 0.04 + alg * 0.04 + groove * 0.02, 0.82, 0.96) * 255;
    o[4] =
      clampN(0.56 + (fine - 0.5) * 0.2 + (n2 - 0.5) * 0.1 - pm * 0.24 - groove * 0.38 + eff * 0.06 - alg * 0.05 - hole * 0.5 - ring * 0.08, 0, 1) *
      255;
  }

  bake(mctx, S, S, evalFn);
  bakeGray(rctx, A, A, evalFn, 3);
  bakeGray(bctx, A, A, evalFn, 4);

  const rnd = mulberry32(5150);

  // helper: draw in S-space with wrap, scaling for aux canvases
  const wrapped = (ctx, scale, x0, y0, x1, y1, fn) => {
    for (const [ox, oy] of wrapOffsets(x0, y0, x1, y1, S)) {
      ctx.save();
      ctx.scale(scale, scale);
      ctx.translate(ox, oy);
      fn(ctx);
      ctx.restore();
    }
  };

  // --- rain runoff streaks from the top edge
  const streaks = [];
  for (let i = 0; i < 30; i++) {
    streaks.push({
      x: (0.02 + rnd() * 0.96) * S,
      y0: -20 - rnd() * 30,
      len: 200 + rnd() * 760,
      w: 8 + rnd() * 30,
      col: [50 + rnd() * 14, 46 + rnd() * 12, 38 + rnd() * 10],
      a: 0.1 + rnd() * 0.22
    });
  }
  for (let i = 0; i < 18; i++) {
    streaks.push({
      x: (0.02 + rnd() * 0.96) * S,
      y0: -10 - rnd() * 30,
      len: 180 + rnd() * 620,
      w: 6 + rnd() * 22,
      col: [236, 232, 220],
      a: 0.07 + rnd() * 0.15
    });
  }
  for (let i = 0; i < 16; i++) {
    streaks.push({
      x: (0.02 + rnd() * 0.96) * S,
      y0: -10 - rnd() * 20,
      len: 140 + rnd() * 420,
      w: 5 + rnd() * 16,
      col: [50 + rnd() * 12, 62 + rnd() * 12, 36 + rnd() * 8],
      a: 0.1 + rnd() * 0.16
    });
  }
  for (const s of streaks) {
    wrapped(mctx, 1, s.x - s.w, s.y0, s.x + s.w, s.y0 + s.len, (ctx) => drawStreak(ctx, s.x, s.y0, s.len, s.w, s.col, s.a));
  }

  // --- drips below tie holes
  for (let i = 0; i < HOLE_COLS.length; i++) {
    for (let j = 0; j < HOLE_ROWS.length; j++) {
      const hx = HOLE_COLS[i] * S;
      const hy = HOLE_ROWS[j] * S;
      const n = 2 + ((rnd() * 2) | 0);
      for (let k = 0; k < n; k++) {
        const sx = hx + (rnd() - 0.5) * 12;
        const len = 70 + rnd() * 190;
        const w = 6 + rnd() * 12;
        const dark = rnd() < 0.6;
        const col = dark ? [58 + rnd() * 10, 48 + rnd() * 8, 36 + rnd() * 8] : [60, 70, 42];
        const a = dark ? 0.16 + rnd() * 0.2 : 0.12 + rnd() * 0.14;
        wrapped(mctx, 1, sx - w, hy + 8, sx + w, hy + 8 + len, (ctx) => drawStreak(ctx, sx, hy + 8, len, w, col, a));
      }
    }
  }

  // --- hairline cracks
  const cracks = [];
  for (let i = 0; i < 7; i++) {
    const pts = [];
    let x = rnd() * S;
    let y = rnd() * S * 0.55;
    let a = Math.PI / 2 + (rnd() - 0.5) * 0.9;
    pts.push([x, y]);
    const len = 200 + rnd() * 520;
    let t = 0;
    while (t < len) {
      const st = 14 + rnd() * 22;
      a += (rnd() - 0.5) * 0.5 + (Math.PI / 2 - a) * 0.14;
      x += Math.cos(a) * st;
      y += Math.sin(a) * st;
      t += st;
      pts.push([x, y]);
    }
    cracks.push({ pts, w: 1.4 + rnd() * 1.4 });
  }
  drawCrackLines(mctx, cracks, S, 1, (ctx, ln) => {
    ctx.strokeStyle = 'rgba(212,206,192,0.22)';
    ctx.lineWidth = ln.w + 1.2;
    ctx.save();
    ctx.translate(1.2, 1.2);
    ctx.stroke();
    ctx.restore();
    ctx.strokeStyle = 'rgba(42,38,32,0.8)';
    ctx.lineWidth = ln.w;
    ctx.stroke();
  });
  drawCrackLines(bctx, cracks, S, 0.5, (ctx, ln) => {
    ctx.strokeStyle = 'rgba(16,16,16,0.85)';
    ctx.lineWidth = Math.max(1.2, ln.w * 1.1);
    ctx.stroke();
  });
  drawCrackLines(rctx, cracks, S, 0.5, (ctx, ln) => {
    ctx.strokeStyle = 'rgba(90,90,90,0.4)';
    ctx.lineWidth = Math.max(1, ln.w);
    ctx.stroke();
  });

  // --- chipped spalls exposing aggregate
  const spalls = [
    { cx: 0.2, cy: 0.335, rx: 62, ry: 34 },
    { cx: 0.7, cy: 0.56, rx: 48, ry: 40 },
    { cx: 0.48, cy: 0.79, rx: 74, ry: 32 },
    { cx: 0.9, cy: 0.24, rx: 34, ry: 46 }
  ];
  for (const sp of spalls) {
    const sr = mulberry32(700 + Math.round(sp.cx * 997 + sp.cy * 131));
    const pts = [];
    const n = 14;
    for (let i = 0; i < n; i++) {
      const an = (i / n) * Math.PI * 2;
      const rr = 0.78 + sr() * 0.34;
      pts.push([sp.cx * S + Math.cos(an) * sp.rx * rr, sp.cy * S + Math.sin(an) * sp.ry * rr]);
    }
    const traceSpall = (ctx) => {
      ctx.beginPath();
      for (let i = 0; i < n; i++) {
        const p = pts[i];
        const q = pts[(i + 1) % n];
        if (i === 0) ctx.moveTo((pts[n - 1][0] + p[0]) / 2, (pts[n - 1][1] + p[1]) / 2);
        ctx.quadraticCurveTo(p[0], p[1], (p[0] + q[0]) / 2, (p[1] + q[1]) / 2);
      }
      ctx.closePath();
    };
    wrapped(mctx, 1, sp.cx * S - sp.rx * 1.2, sp.cy * S - sp.ry * 1.2, sp.cx * S + sp.rx * 1.2, sp.cy * S + sp.ry * 1.2, (ctx) => {
      const g = ctx.createRadialGradient(sp.cx * S - sp.rx * 0.3, sp.cy * S - sp.ry * 0.3, 4, sp.cx * S, sp.cy * S, Math.max(sp.rx, sp.ry) * 1.1);
      g.addColorStop(0, 'rgb(128,120,108)');
      g.addColorStop(0.7, 'rgb(110,103,92)');
      g.addColorStop(1, 'rgb(96,90,80)');
      traceSpall(ctx);
      ctx.fillStyle = g;
      ctx.fill();
      ctx.save();
      ctx.clip();
      // exposed aggregate dots
      const dr = mulberry32(900 + Math.round(sp.cx * 1000));
      for (let k = 0; k < 90; k++) {
        const px = sp.cx * S + (dr() - 0.5) * sp.rx * 2.4;
        const py = sp.cy * S + (dr() - 0.5) * sp.ry * 2.4;
        const rr = 1.2 + dr() * 3.2;
        ctx.fillStyle = dr() < 0.55 ? `rgba(62,56,48,${0.4 + dr() * 0.35})` : `rgba(176,168,152,${0.35 + dr() * 0.3})`;
        ctx.beginPath();
        ctx.arc(px, py, rr, 0, 6.2832);
        ctx.fill();
      }
      // shadowed upper rim (recess) and light lower lip
      traceSpall(ctx);
      ctx.strokeStyle = 'rgba(34,28,22,0.6)';
      ctx.lineWidth = 7;
      ctx.stroke();
      ctx.restore();
      traceSpall(ctx);
      ctx.strokeStyle = 'rgba(232,226,212,0.30)';
      ctx.lineWidth = 2.5;
      ctx.stroke();
    });
    wrapped(bctx, 0.5, sp.cx * S - sp.rx * 1.2, sp.cy * S - sp.ry * 1.2, sp.cx * S + sp.rx * 1.2, sp.cy * S + sp.ry * 1.2, (ctx) => {
      traceSpall(ctx);
      ctx.fillStyle = 'rgba(52,52,52,0.85)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(30,30,30,0.6)';
      ctx.lineWidth = 6;
      ctx.stroke();
    });
    wrapped(rctx, 0.5, sp.cx * S - sp.rx * 1.2, sp.cy * S - sp.ry * 1.2, sp.cx * S + sp.rx * 1.2, sp.cy * S + sp.ry * 1.2, (ctx) => {
      traceSpall(ctx);
      ctx.fillStyle = 'rgba(244,244,244,0.7)';
      ctx.fill();
    });
  }

  return {
    map: canvasTexture(mapC, { srgb: true, repeat: true, name: 'concrete_map' }),
    roughnessMap: canvasTexture(roughC, { srgb: false, repeat: true, name: 'concrete_rough' }),
    bumpMap: canvasTexture(bumpC, { srgb: false, repeat: true, name: 'concrete_bump' })
  };
}

// ---------------------------------------------------------------------------
// STONE WALL — rough mortared masonry, 1024 map + bump, 512 roughness
// ---------------------------------------------------------------------------

function traceSmoothClosed(ctx, pts) {
  const n = pts.length;
  if (typeof ctx.beginPath === 'function') ctx.beginPath();
  ctx.moveTo((pts[n - 1][0] + pts[0][0]) * 0.5, (pts[n - 1][1] + pts[0][1]) * 0.5);
  for (let i = 0; i < n; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % n];
    ctx.quadraticCurveTo(p[0], p[1], (p[0] + q[0]) * 0.5, (p[1] + q[1]) * 0.5);
  }
  ctx.closePath();
}

function buildStoneWall() {
  const S = 1024;
  const A = 512;
  const mapC = createCanvas(S, S);
  const bumpC = createCanvas(S, S);
  const roughC = createCanvas(A, A);
  const mctx = mapC.getContext('2d');
  const bctx = bumpC.getContext('2d');
  const rctx = roughC.getContext('2d');
  const rnd = mulberry32(90210);

  const palette = [
    [126, 117, 102],
    [112, 105, 94],
    [140, 129, 110],
    [100, 94, 86],
    [122, 108, 90],
    [134, 126, 112],
    [108, 99, 86],
    [146, 134, 114]
  ];

  // --- layout: 5 irregular courses, each split into 5-7 stones (wraps in both axes)
  const nC = 5;
  const cw = [];
  let cwSum = 0;
  for (let i = 0; i < nC; i++) {
    const w = 0.8 + rnd() * 0.45;
    cw.push(w);
    cwSum += w;
  }
  const stones = [];
  let y = 0;
  for (let c = 0; c < nC; c++) {
    const h = c === nC - 1 ? S - y : Math.round((S * cw[c]) / cwSum);
    const nS = 5 + ((rnd() * 3) | 0);
    const ww = [];
    let ws = 0;
    for (let i = 0; i < nS; i++) {
      const w = 0.75 + rnd() * 0.6;
      ww.push(w);
      ws += w;
    }
    let x = -rnd() * 100;
    for (let i = 0; i < nS; i++) {
      const w = (S * ww[i]) / ws;
      const sr = mulberry32((rnd() * 1e9) | 0);
      const base = palette[(sr() * palette.length) | 0].slice();
      const tone = (sr() < 0.18 ? 0.82 : 1) * (0.92 + sr() * 0.16);
      base[0] = clampN(base[0] * tone + (sr() - 0.5) * 14, 0, 255);
      base[1] = clampN(base[1] * tone + (sr() - 0.5) * 12, 0, 255);
      base[2] = clampN(base[2] * tone + (sr() - 0.5) * 10, 0, 255);

      // irregular rounded-rectangle outline
      const g = 4.5 + sr() * 3.5;
      const x0 = x + g;
      const y0 = y + g;
      const x1 = x + w - g;
      const y1 = y + h - g;
      const rad = 14 + sr() * 18;
      const jit = 4 + sr() * 5;
      const corners = [
        [x1 - rad, y0 + rad, -Math.PI / 2, 0],
        [x1 - rad, y1 - rad, 0, Math.PI / 2],
        [x0 + rad, y1 - rad, Math.PI / 2, Math.PI],
        [x0 + rad, y0 + rad, Math.PI, Math.PI * 1.5]
      ];
      const groups = [];
      for (const [cx, cy, a0, a1] of corners) {
        const grp = [];
        for (let k = 0; k <= 3; k++) {
          const an = a0 + (a1 - a0) * (k / 3);
          const rr = rad + (sr() - 0.5) * jit * 0.9;
          grp.push([cx + Math.cos(an) * rr, cy + Math.sin(an) * rr]);
        }
        groups.push(grp);
      }
      const pts = [];
      for (let ci = 0; ci < 4; ci++) {
        for (const p of groups[ci]) pts.push(p);
        const a = groups[ci][3];
        const b = groups[(ci + 1) % 4][0];
        const dx = b[0] - a[0];
        const dy = b[1] - a[1];
        const len = Math.hypot(dx, dy) || 1;
        const off = (sr() - 0.5) * jit * 1.7;
        pts.push([(a[0] + b[0]) / 2 - (dy / len) * off, (a[1] + b[1]) / 2 + (dx / len) * off]);
      }
      const path = new Path2D();
      traceSmoothClosed(path, pts);
      stones.push({ x, y, w, h, base, path, seed: (sr() * 1e9) | 0 });
      x += w;
    }
    y += h;
  }

  // --- base fills
  mctx.fillStyle = 'rgb(84,77,66)';
  mctx.fillRect(0, 0, S, S);
  bctx.fillStyle = 'rgb(44,44,44)';
  bctx.fillRect(0, 0, S, S);

  // --- draw stones (map + bump) with wrap
  for (const st of stones) {
    const offs = wrapOffsets(st.x, st.y, st.x + st.w, st.y + st.h, S, 4);
    const br = st.base[0];
    const bg = st.base[1];
    const bb = st.base[2];
    for (const [ox, oy] of offs) {
      // map
      mctx.save();
      mctx.translate(ox, oy);
      const cx = st.x + st.w * 0.4;
      const cy = st.y + st.h * 0.36;
      const gr = mctx.createRadialGradient(
        cx,
        cy,
        Math.min(st.w, st.h) * 0.06,
        st.x + st.w * 0.5,
        st.y + st.h * 0.52,
        Math.max(st.w, st.h) * 0.68
      );
      gr.addColorStop(0, css(br + 18, bg + 17, bb + 15));
      gr.addColorStop(0.55, css(br, bg, bb));
      gr.addColorStop(1, css(br - 26, bg - 24, bb - 20));
      mctx.fillStyle = gr;
      mctx.fill(st.path);
      mctx.save();
      mctx.clip(st.path);
      mctx.strokeStyle = 'rgba(26,22,17,0.55)';
      mctx.lineWidth = 12;
      mctx.stroke(st.path);
      mctx.translate(-2.5, -2.5);
      mctx.strokeStyle = 'rgba(255,246,226,0.18)';
      mctx.lineWidth = 5;
      mctx.stroke(st.path);
      mctx.restore();
      mctx.restore();

      // bump
      bctx.save();
      bctx.translate(ox, oy);
      const gb = bctx.createRadialGradient(cx, cy, Math.min(st.w, st.h) * 0.05, st.x + st.w * 0.5, st.y + st.h * 0.5, Math.max(st.w, st.h) * 0.64);
      gb.addColorStop(0, 'rgb(238,238,238)');
      gb.addColorStop(0.55, 'rgb(200,200,200)');
      gb.addColorStop(1, 'rgb(104,104,104)');
      bctx.fillStyle = gb;
      bctx.fill(st.path);
      bctx.save();
      bctx.clip(st.path);
      bctx.strokeStyle = 'rgba(0,0,0,0.35)';
      bctx.lineWidth = 12;
      bctx.stroke(st.path);
      bctx.restore();
      bctx.restore();
    }
  }

  // --- weathering overlay on map + bump (pixel pass)
  const F_n1 = makeField(3, 4, 0, 128);
  const F_n2 = makeField(5, 2, 4, 128);
  const F_salt = makeField(4, 3, 6, 128);
  const F_moss = makeField(5, 3, 9, 256);
  const G_FINE = gridAt(9, 12);
  const mImg = mctx.getImageData(0, 0, S, S);
  const md = mImg.data;
  const bImg = bctx.getImageData(0, 0, S, S);
  const bd = bImg.data;
  let i = 0;
  for (let py = 0; py < S; py++) {
    const v = (py + 0.5) / S;
    for (let px = 0; px < S; px++, i += 4) {
      const u = (px + 0.5) / S;
      const n1 = fsample(F_n1, 128, u, v);
      const n2 = fsample(F_n2, 128, u, v);
      const saltN = fsample(F_salt, 128, u, v);
      const mossN = fsample(F_moss, 256, u, v);
      const fine = noiseAt(G_FINE, 9, u, v);
      const bn = bd[i] / 255;
      const joint = 1 - sstep(0.3, 0.62, bn);

      let r = md[i];
      let g = md[i + 1];
      let b = md[i + 2];
      const k = 0.84 + 0.32 * n1 + (n2 - 0.5) * 0.1 + (fine - 0.5) * 0.07;
      r *= k;
      g *= k;
      b *= k;

      // salt efflorescence
      const salt = sstep(0.56, 0.8, saltN + (n1 - 0.5) * 0.4) * 0.34;
      r += (226 - r) * salt;
      g += (220 - g) * salt;
      b += (206 - b) * salt;

      // moss / algae: joints, bottom, creeping from top
      const bot = sstep(0.4, 1.0, v);
      let moss = sstep(0.5, 0.78, mossN * 0.78 + joint * 0.26 + bot * 0.26 + (1 - sstep(0.0, 0.2, v)) * 0.14);
      moss = Math.min(1, moss) * 0.7;
      r += (62 - bot * 16 - r) * moss;
      g += (76 - bot * 18 - g) * moss;
      b += (46 - bot * 12 - b) * moss;

      // damp joints
      const dk = 1 - joint * 0.22;
      r *= dk;
      g *= dk;
      b *= dk;

      md[i] = r;
      md[i + 1] = g;
      md[i + 2] = b;

      bd[i] = bd[i + 1] = bd[i + 2] = sat(bn + (fine - 0.5) * 0.14 + (n2 - 0.5) * 0.08) * 255;
    }
  }
  mctx.putImageData(mImg, 0, 0);
  bctx.putImageData(bImg, 0, 0);

  // --- roughness derived from bump + noise (512)
  bakeGray(
    rctx,
    A,
    A,
    (u, v, o) => {
      const bn = bd[(((Math.floor(v * A) * 2 + 1) * S) + Math.floor(u * A) * 2 + 1) * 4] / 255;
      const n2 = fsample(F_n2, 128, u, v);
      const fine = noiseAt(G_FINE, 9, u, v);
      o[0] = clampN(0.935 - 0.115 * bn + (n2 - 0.5) * 0.05 + (fine - 0.5) * 0.03, 0.8, 0.96) * 255;
    },
    0
  );

  return {
    map: canvasTexture(mapC, { srgb: true, repeat: true, name: 'stoneWall_map' }),
    roughnessMap: canvasTexture(roughC, { srgb: false, repeat: true, name: 'stoneWall_rough' }),
    bumpMap: canvasTexture(bumpC, { srgb: false, repeat: true, name: 'stoneWall_bump' })
  };
}

// ---------------------------------------------------------------------------
// BALLAST — crushed angular gravel, 512 seamless, strong bump
// ---------------------------------------------------------------------------

function buildBallast() {
  const S = 512;
  const mapC = createCanvas(S, S);
  const bumpC = createCanvas(S, S);
  const roughC = createCanvas(S, S);
  const mctx = mapC.getContext('2d');
  const bctx = bumpC.getContext('2d');
  const rctx = roughC.getContext('2d');
  const rnd = mulberry32(77123);

  mctx.fillStyle = 'rgb(34,30,27)';
  mctx.fillRect(0, 0, S, S);
  bctx.fillStyle = 'rgb(18,18,18)';
  bctx.fillRect(0, 0, S, S);
  rctx.fillStyle = 'rgb(252,252,252)';
  rctx.fillRect(0, 0, S, S);

  const palette = [
    [134, 126, 116],
    [112, 106, 98],
    [152, 144, 132],
    [94, 88, 80],
    [130, 100, 78],
    [146, 110, 84],
    [76, 70, 64],
    [170, 162, 150],
    [120, 110, 98],
    [140, 118, 96],
    [102, 92, 82],
    [124, 112, 98]
  ];

  const stones = [];
  // primary stones: 24 x 24 jittered grid
  const cell = S / 24;
  for (let gy = 0; gy < 24; gy++) {
    for (let gx = 0; gx < 24; gx++) {
      stones.push({
        cx: (gx + 0.5 + (rnd() - 0.5) * 0.66) * cell,
        cy: (gy + 0.5 + (rnd() - 0.5) * 0.66) * cell,
        r: 8.6 + rnd() * 5.4,
        seed: (rnd() * 1e9) | 0,
        col: palette[(rnd() * palette.length) | 0],
        tone: 0.86 + rnd() * 0.28
      });
    }
  }
  // secondary small filler stones
  const cell2 = S / 17;
  for (let gy = 0; gy < 17; gy++) {
    for (let gx = 0; gx < 17; gx++) {
      stones.push({
        cx: (gx + 0.5 + (rnd() - 0.5) * 0.85) * cell2,
        cy: (gy + 0.5 + (rnd() - 0.5) * 0.85) * cell2,
        r: 5.4 + rnd() * 3.6,
        seed: (rnd() * 1e9) | 0,
        col: palette[(rnd() * palette.length) | 0],
        tone: 0.8 + rnd() * 0.3
      });
    }
  }

  for (const s of stones) {
    const sr = mulberry32(s.seed);
    const n = 5 + ((sr() * 3) | 0);
    const rot = sr() * Math.PI * 2;
    const ax = 0.94 + sr() * 0.28;
    const ay = 0.94 + sr() * 0.28;
    const pts = [];
    for (let k = 0; k < n; k++) {
      const a = rot + (k + (sr() - 0.5) * 0.4) * ((Math.PI * 2) / n);
      const rr = s.r * (0.7 + sr() * 0.44);
      pts.push([s.cx + Math.cos(a) * rr * ax, s.cy + Math.sin(a) * rr * ay]);
    }
    const offs = wrapOffsets(s.cx - s.r * 1.4, s.cy - s.r * 1.4, s.cx + s.r * 1.4, s.cy + s.r * 1.4, S, 0);
    const cr = clampN(s.col[0] * s.tone, 0, 255);
    const cg = clampN(s.col[1] * s.tone, 0, 255);
    const cb = clampN(s.col[2] * s.tone, 0, 255);
    for (const [ox, oy] of offs) {
      const cx = s.cx + ox;
      const cy = s.cy + oy;
      // map
      const g = mctx.createLinearGradient(cx - s.r, cy - s.r, cx + s.r, cy + s.r);
      g.addColorStop(0, css(cr * 1.26 + 16, cg * 1.26 + 16, cb * 1.26 + 14));
      g.addColorStop(0.45, css(cr, cg, cb));
      g.addColorStop(1, css(cr * 0.52, cg * 0.52, cb * 0.52));
      mctx.beginPath();
      mctx.moveTo(pts[0][0] + ox, pts[0][1] + oy);
      for (let k = 1; k < n; k++) mctx.lineTo(pts[k][0] + ox, pts[k][1] + oy);
      mctx.closePath();
      mctx.fillStyle = g;
      mctx.fill();
      mctx.strokeStyle = 'rgba(18,16,14,0.6)';
      mctx.lineWidth = 1.3;
      mctx.stroke();
      // facet edge highlight
      mctx.strokeStyle = 'rgba(255,244,224,0.14)';
      mctx.lineWidth = 1;
      mctx.beginPath();
      mctx.moveTo(pts[0][0] + ox, pts[0][1] + oy);
      mctx.lineTo(pts[1][0] + ox, pts[1][1] + oy);
      mctx.stroke();

      // bump
      const gb = bctx.createRadialGradient(cx - s.r * 0.28, cy - s.r * 0.28, s.r * 0.08, cx, cy, s.r * 1.32);
      gb.addColorStop(0, 'rgb(246,246,246)');
      gb.addColorStop(0.55, 'rgb(200,200,200)');
      gb.addColorStop(1, 'rgb(66,66,66)');
      bctx.beginPath();
      bctx.moveTo(pts[0][0] + ox, pts[0][1] + oy);
      for (let k = 1; k < n; k++) bctx.lineTo(pts[k][0] + ox, pts[k][1] + oy);
      bctx.closePath();
      bctx.fillStyle = gb;
      bctx.fill();
      bctx.strokeStyle = 'rgba(0,0,0,0.55)';
      bctx.lineWidth = 1.6;
      bctx.stroke();
    }
  }

  // dust / rust overlay on map (pixel pass over the painted stones)
  const F_n1 = makeField(3, 3, 0, 64);
  const F_rust = makeField(3, 3, 3, 64);
  const F_n2 = makeField(6, 2, 6, 256);
  const G_FINE = gridAt(8, 8);
  const mImg = mctx.getImageData(0, 0, S, S);
  const md = mImg.data;
  const bImg = bctx.getImageData(0, 0, S, S);
  const bd = bImg.data;
  const rImg = rctx.createImageData(S, S);
  const rd = rImg.data;
  let i = 0;
  for (let py = 0; py < S; py++) {
    const v = (py + 0.5) / S;
    for (let px = 0; px < S; px++, i += 4) {
      const u = (px + 0.5) / S;
      const n1 = fsample(F_n1, 64, u, v);
      const rustN = fsample(F_rust, 64, u, v);
      const n2 = fsample(F_n2, 256, u, v);
      const fine = noiseAt(G_FINE, 8, u, v);
      const k = 0.9 + (n1 - 0.5) * 0.28 + (fine - 0.5) * 0.1;
      let r = md[i] * k;
      let g = md[i + 1] * k;
      let b = md[i + 2] * k;
      // rusty dust tint
      const ru = sstep(0.5, 0.76, rustN) * 0.24;
      r += (132 - r) * ru;
      g += (94 - g) * ru;
      b += (64 - b) * ru;
      const f = (fine - 0.5) * 12;
      md[i] = r + f;
      md[i + 1] = g + f;
      md[i + 2] = b + f;
      // bump detail
      bd[i] = bd[i + 1] = bd[i + 2] = clampN(bd[i] / 255 + (fine - 0.5) * 0.18 + (n2 - 0.5) * 0.08, 0, 1) * 255;
      // roughness: matte crushed stone
      const rv = clampN(0.93 + (n1 - 0.5) * 0.07 + (fine - 0.5) * 0.04, 0.88, 0.97) * 255;
      rd[i] = rd[i + 1] = rd[i + 2] = rv;
      rd[i + 3] = 255;
    }
  }
  mctx.putImageData(mImg, 0, 0);
  bctx.putImageData(bImg, 0, 0);
  rctx.putImageData(rImg, 0, 0);

  return {
    map: canvasTexture(mapC, { srgb: true, repeat: true, name: 'ballast_map' }),
    roughnessMap: canvasTexture(roughC, { srgb: false, repeat: true, name: 'ballast_rough' }),
    bumpMap: canvasTexture(bumpC, { srgb: false, repeat: true, name: 'ballast_bump' })
  };
}

// ---------------------------------------------------------------------------
// SAND (dry + wet) — 512 seamless
// ---------------------------------------------------------------------------

function buildSand(wet) {
  const S = 512;
  const mapC = createCanvas(S, S);
  const roughC = createCanvas(S, S);
  const bumpC = createCanvas(S, S);
  const mctx = mapC.getContext('2d');
  const rctx = roughC.getContext('2d');
  const bctx = bumpC.getContext('2d');

  const F_n1 = makeField(2, 4, 0, 64);
  const F_n2 = makeField(5, 3, 4, 256);
  const F_ripWarp = makeField(2, 3, 7, 32);
  const F_ripMask = makeField(3, 2, 10, 32);
  const F_lt = makeField(4, 2, 12, 64);
  const G_FINE = gridAt(9, 14);
  const G_FINE2 = gridAt(8, 15);

  function evalFn(u, v, o) {
    const n1 = fsample(F_n1, 64, u, v);
    const n2 = fsample(F_n2, 256, u, v);
    const ripWarp = fsample(F_ripWarp, 32, u, v);
    const ripMask = sstep(0.3, 0.7, fsample(F_ripMask, 32, u, v));
    const ltN = fsample(F_lt, 64, u, v);
    const fine = noiseAt(G_FINE, 9, u, v);
    const fine2 = noiseAt(G_FINE2, 8, u, v);
    const phase = (u * 3 + v * 6) * Math.PI * 2 + ripWarp * 7.0 + n1 * 2.2;
    const rip = Math.sin(phase);
    const ripAmp = wet ? 0.035 : 0.06;
    const L = 1 + (n1 - 0.5) * 0.14 + (n2 - 0.5) * 0.06 + rip * ripMask * ripAmp + (fine - 0.5) * 0.1 + (fine2 - 0.5) * 0.05;

    const base = wet ? [128, 114, 95] : [200, 184, 158];
    const dark = wet ? [88, 79, 66] : [166, 150, 126];
    const light = wet ? [158, 144, 122] : [224, 210, 186];
    let r = base[0] * L;
    let g = base[1] * L;
    let b = base[2] * L;

    const bl = sstep(0.4, 0.75, n2 + (n1 - 0.5) * 0.5) * (wet ? 0.55 : 0.35);
    r += (dark[0] - r) * bl;
    g += (dark[1] - g) * bl;
    b += (dark[2] - b) * bl;
    const lt = sstep(0.52, 0.84, ltN) * (wet ? 0.3 : 0.45);
    r += (light[0] - r) * lt;
    g += (light[1] - g) * lt;
    b += (light[2] - b) * lt;

    // dark mineral grains & pale shell flecks
    const dg = sstep(0.84, 0.95, fine) * (wet ? 0.16 : 0.22);
    r *= 1 - dg;
    g *= 1 - dg;
    b *= 1 - dg;
    const sf = sstep(0.9, 0.98, fine2) * (wet ? 0.35 : 0.55);
    r += (238 - r) * sf;
    g += (230 - g) * sf;
    b += (214 - b) * sf;

    // wet: dark glossy water-film pools
    let pool = 0;
    if (wet) {
      pool = sstep(0.5, 0.75, 1 - n1 + (ripWarp - 0.5) * 0.4) * 0.5;
      r += (70 - r) * pool * 0.45;
      g += (64 - g) * pool * 0.45;
      b += (56 - b) * pool * 0.45;
    }

    o[0] = r;
    o[1] = g;
    o[2] = b;
    const rough = wet
      ? clampN(0.44 + (n1 - 0.5) * 0.26 - pool * 0.22 + (fine - 0.5) * 0.05, 0.26, 0.64)
      : clampN(0.93 + (fine - 0.5) * 0.045 + rip * 0.012 + (n2 - 0.5) * 0.03, 0.9, 0.97);
    o[3] = rough * 255;
    const bump = 0.5 + rip * ripMask * (wet ? 0.09 : 0.22) + (fine - 0.5) * 0.2 + (n2 - 0.5) * 0.08 - pool * 0.2;
    o[4] = clampN(bump, 0, 1) * 255;
  }

  bakeSet(mctx, rctx, bctx, S, S, evalFn);

  // debris flecks / small pebbles
  const rnd = mulberry32(wet ? 8123 : 8121);
  const n = wet ? 70 : 160;
  for (let i = 0; i < n; i++) {
    const x = rnd() * S;
    const y = rnd() * S;
    const r = 0.7 + rnd() * rnd() * 2.4;
    const rx = r * (1 + rnd() * 0.5);
    const rot = rnd() * 3.14;
    const dark = rnd() < 0.8;
    const a = (dark ? 0.42 : 0.5) + rnd() * 0.35;
    const col = dark ? [64, 54, 42] : [238, 230, 214];
    for (const [ox, oy] of wrapOffsets(x - rx - 2, y - r - 2, x + rx + 2, y + r + 2, S, 0)) {
      mctx.fillStyle = css(col[0], col[1], col[2], a);
      mctx.beginPath();
      mctx.ellipse(x + ox, y + oy, rx, r, rot, 0, 6.2832);
      mctx.fill();
    }
  }

  return {
    map: canvasTexture(mapC, { srgb: true, repeat: true, name: wet ? 'sandWet_map' : 'sand_map' }),
    roughnessMap: canvasTexture(roughC, { srgb: false, repeat: true, name: wet ? 'sandWet_rough' : 'sand_rough' }),
    bumpMap: canvasTexture(bumpC, { srgb: false, repeat: true, name: wet ? 'sandWet_bump' : 'sand_bump' })
  };
}

// ---------------------------------------------------------------------------
// ROOF TILE (Japanese kawara, dark blue-grey) — 512 seamless
// ---------------------------------------------------------------------------

function buildRoofTile() {
  const S = 512;
  const mapC = createCanvas(S, S);
  const roughC = createCanvas(S, S);
  const bumpC = createCanvas(S, S);
  const mctx = mapC.getContext('2d');
  const rctx = roughC.getContext('2d');
  const bctx = bumpC.getContext('2d');

  const F_n1 = makeField(3, 3, 1, 64);
  const F_moss = makeField(4, 3, 5, 128);
  const F_wea = makeField(5, 3, 8, 256);
  const G_FINE = gridAt(8, 4);
  const TILE_VAR = [];
  for (let rr = 0; rr < 8; rr++) for (let cc = 0; cc < 8; cc++) TILE_VAR.push(noiseAt(gridAt(3, 0), 3, (cc + 0.5) / 8, (rr + 0.5) / 8));

  function evalFn(u, v, o) {
    const NC = 8;
    const NR = 8;
    const tu = u * NC;
    const tv = v * NR;
    const col = Math.floor(tu) & 7;
    const row = Math.floor(tv) & 7;
    const fx = tu - Math.floor(tu);
    const fy = tv - Math.floor(tv);
    const tv1 = TILE_VAR[row * 8 + col];
    // profile: round ridge at fx~0.74, shadowed valley at fx~0.05
    const ridge = Math.exp(-((fx - 0.74) * (fx - 0.74)) / (2 * 0.13 * 0.13));
    const valley = Math.exp(-((fx - 0.05) * (fx - 0.05)) / (2 * 0.09 * 0.09));
    const h = 0.42 + 0.36 * ridge + 0.08 * (fx - 0.5) - 0.26 * valley;
    // row overlap: shadow at top of each tile row, bright lip just below
    const stepSh = sstep(0.09, 0.0, fy);
    const edgeHi = Math.exp(-((fy - 0.11) * (fy - 0.11)) / (2 * 0.03 * 0.03));
    const n1 = fsample(F_n1, 64, u, v);
    const fine = noiseAt(G_FINE, 8, u, v);
    const mossN = fsample(F_moss, 128, u, v);
    const weaN = fsample(F_wea, 256, u, v);

    const shade = h * (0.9 + (tv1 - 0.5) * 0.24) - stepSh * 0.34 + edgeHi * 0.1 + (fine - 0.5) * 0.07 + (n1 - 0.5) * 0.1;
    const t = sat(shade);
    let r;
    let g;
    let b;
    if (t < 0.5) {
      const k = t / 0.5;
      r = 22 + (62 - 22) * k;
      g = 27 + (72 - 27) * k;
      b = 34 + (84 - 34) * k;
    } else {
      const k = (t - 0.5) / 0.5;
      r = 62 + (124 - 62) * k;
      g = 72 + (138 - 72) * k;
      b = 84 + (152 - 84) * k;
    }
    // silver / salt weathering, stronger on ridges
    const wea = sstep(0.55, 0.82, weaN + (ridge - 0.5) * 0.25) * 0.36;
    r += (152 - r) * wea;
    g += (160 - g) * wea;
    b += (166 - b) * wea;
    // moss / black grime collecting in valleys
    const moss = sstep(0.52, 0.8, mossN + valley * 0.3) * (0.22 + 0.78 * valley) * 0.72;
    r += (46 - r) * moss;
    g += (56 - g) * moss;
    b += (40 - b) * moss;
    // warm dust film
    const dust = sstep(0.6, 0.85, n1) * 0.16;
    r += (112 - r) * dust;
    g += (106 - g) * dust;
    b += (94 - b) * dust;

    o[0] = r;
    o[1] = g;
    o[2] = b;
    o[3] = clampN(0.52 + (n1 - 0.5) * 0.16 + moss * 0.25 + wea * 0.15 + (fine - 0.5) * 0.08, 0.42, 0.85) * 255;
    o[4] = sat(0.14 + h * 0.72 + edgeHi * 0.1 - stepSh * 0.12 + (fine - 0.5) * 0.08) * 255;
  }

  bakeSet(mctx, rctx, bctx, S, S, evalFn);

  return {
    map: canvasTexture(mapC, { srgb: true, repeat: true, name: 'roofTile_map' }),
    roughnessMap: canvasTexture(roughC, { srgb: false, repeat: true, name: 'roofTile_rough' }),
    bumpMap: canvasTexture(bumpC, { srgb: false, repeat: true, name: 'roofTile_bump' })
  };
}

// ---------------------------------------------------------------------------
// STUCCO — off-white stained seaside wall, 512 (horizontally seamless)
// ---------------------------------------------------------------------------

function buildStucco() {
  const S = 512;
  const mapC = createCanvas(S, S);
  const roughC = createCanvas(S, S);
  const bumpC = createCanvas(S, S);
  const mctx = mapC.getContext('2d');
  const rctx = roughC.getContext('2d');
  const bctx = bumpC.getContext('2d');

  const F_n1 = makeField(2, 3, 0, 32);
  const F_n2 = makeField(5, 2, 3, 128);
  const F_eff = makeField(4, 3, 5, 128);
  const F_damp = makeField(3, 3, 8, 64);
  const G_TROWEL = gridAt(6, 11);
  const G_FINE = gridAt(9, 12);

  function evalFn(u, v, o) {
    const n1 = fsample(F_n1, 32, u, v);
    const n2 = fsample(F_n2, 128, u, v);
    const effN = fsample(F_eff, 128, u, v);
    const dampN = fsample(F_damp, 64, u, v);
    const trowel = noiseAt(G_TROWEL, 6, u, v, 3, 1);
    const fine = noiseAt(G_FINE, 9, u, v);
    const L = 1 + (n1 - 0.5) * 0.1 + (n2 - 0.5) * 0.05 + (trowel - 0.5) * 0.06 + (fine - 0.5) * 0.05;
    let r = 216 * L;
    let g = 208 * L;
    let b = 192 * L;
    // yellowing
    const yel = sstep(0.45, 0.75, n2 + (n1 - 0.5) * 0.4) * 0.35;
    r += (208 - r) * yel;
    g += (194 - g) * yel;
    b += (166 - b) * yel;
    // salt bloom
    const eff = sstep(0.58, 0.82, effN + (n1 - 0.5) * 0.45) * 0.55;
    r += (238 - r) * eff;
    g += (234 - g) * eff;
    b += (224 - b) * eff;
    // damp grey-green staining, stronger lower
    const dm = sstep(0.48, 0.8, dampN + sstep(0.45, 1.0, v) * 0.25) * 0.42;
    r += (148 - r) * dm;
    g += (148 - g) * dm;
    b += (130 - b) * dm;
    // bottom dirt gradient
    const bot = sstep(0.78, 1.0, v) * 0.35;
    r += (120 - r) * bot;
    g += (118 - g) * bot;
    b += (104 - b) * bot;

    o[0] = r;
    o[1] = g;
    o[2] = b;
    o[3] = clampN(0.89 + (fine - 0.5) * 0.06 + (n2 - 0.5) * 0.04 + eff * 0.03 - dm * 0.03 + bot * 0.03, 0.84, 0.96) * 255;
    o[4] = clampN(0.5 + (fine - 0.5) * 0.3 + (trowel - 0.5) * 0.22 + (n2 - 0.5) * 0.12 + eff * 0.06, 0, 1) * 255;
  }

  bakeSet(mctx, rctx, bctx, S, S, evalFn);

  const rnd = mulberry32(3311);
  const wrapped = (ctx, x0, y0, x1, y1, fn) => {
    for (const [ox, oy] of wrapOffsets(x0, y0, x1, y1, S)) {
      ctx.save();
      ctx.translate(ox, oy);
      fn(ctx);
      ctx.restore();
    }
  };

  // rain streaks from top
  for (let i = 0; i < 30; i++) {
    const salt = i < 8;
    const green = i >= 8 && i < 14;
    const x = (0.03 + rnd() * 0.94) * S;
    const y0 = -8 - rnd() * 12;
    const len = 110 + rnd() * (green ? 300 : 430);
    const w = 3 + rnd() * (salt ? 16 : 13);
    const col = salt ? [240, 236, 226] : green ? [64 + rnd() * 10, 76 + rnd() * 10, 50 + rnd() * 8] : [78 + rnd() * 14, 72 + rnd() * 12, 60 + rnd() * 10];
    const a = salt ? 0.1 + rnd() * 0.14 : 0.07 + rnd() * 0.15;
    wrapped(mctx, x - w, y0, x + w, y0 + len, (ctx) => drawStreak(ctx, x, y0, len, w, col, a));
  }

  // hairline cracks
  const cracks = [];
  for (let i = 0; i < 4; i++) {
    const pts = [];
    let x = rnd() * S;
    let y = rnd() * S * 0.5;
    let a = Math.PI / 2 + (rnd() - 0.5) * 0.9;
    pts.push([x, y]);
    const len = 90 + rnd() * 190;
    let t = 0;
    while (t < len) {
      const st = 10 + rnd() * 16;
      a += (rnd() - 0.5) * 0.6 + (Math.PI / 2 - a) * 0.15;
      x += Math.cos(a) * st;
      y += Math.sin(a) * st;
      t += st;
      pts.push([x, y]);
    }
    cracks.push({ pts, w: 1.0 + rnd() * 0.8 });
  }
  drawCrackLines(mctx, cracks, S, 1, (ctx, ln) => {
    ctx.strokeStyle = 'rgba(60,54,46,0.72)';
    ctx.lineWidth = ln.w;
    ctx.stroke();
  });
  drawCrackLines(bctx, cracks, S, 1, (ctx, ln) => {
    ctx.strokeStyle = 'rgba(24,24,24,0.8)';
    ctx.lineWidth = Math.max(1.1, ln.w);
    ctx.stroke();
  });
  drawCrackLines(rctx, cracks, S, 1, (ctx, ln) => {
    ctx.strokeStyle = 'rgba(130,130,130,0.4)';
    ctx.lineWidth = Math.max(1, ln.w);
    ctx.stroke();
  });

  // small chips / flaked plaster spots
  for (let i = 0; i < 22; i++) {
    const x = rnd() * S;
    const y = rnd() * S;
    const r = 2 + rnd() * rnd() * 9;
    const n = 6;
    const rot = rnd() * 6.28;
    const pts = [];
    for (let k = 0; k < n; k++) {
      const an = rot + (k / n) * 6.2832;
      const rr = r * (0.6 + rnd() * 0.6);
      pts.push([x + Math.cos(an) * rr * 1.25, y + Math.sin(an) * rr * 0.85]);
    }
    const trace = (ctx) => {
      ctx.beginPath();
      ctx.moveTo(pts[0][0], pts[0][1]);
      for (let k = 1; k < n; k++) ctx.lineTo(pts[k][0], pts[k][1]);
      ctx.closePath();
    };
    wrapped(mctx, x - r * 2, y - r * 2, x + r * 2, y + r * 2, (ctx) => {
      trace(ctx);
      ctx.fillStyle = 'rgba(150,140,124,0.85)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(238,232,220,0.5)';
      ctx.lineWidth = 1.2;
      ctx.stroke();
    });
    wrapped(bctx, x - r * 2, y - r * 2, x + r * 2, y + r * 2, (ctx) => {
      trace(ctx);
      ctx.fillStyle = 'rgba(60,60,60,0.7)';
      ctx.fill();
    });
  }

  return {
    map: canvasTexture(mapC, { srgb: true, repeat: true, name: 'stucco_map' }),
    roughnessMap: canvasTexture(roughC, { srgb: false, repeat: true, name: 'stucco_rough' }),
    bumpMap: canvasTexture(bumpC, { srgb: false, repeat: true, name: 'stucco_bump' })
  };
}

// ---------------------------------------------------------------------------
// WOOD — weathered grey-brown vertical planks, 512 seamless
// ---------------------------------------------------------------------------

function buildWood() {
  const S = 512;
  const NP = 6;
  const mapC = createCanvas(S, S);
  const roughC = createCanvas(S, S);
  const bumpC = createCanvas(S, S);
  const mctx = mapC.getContext('2d');
  const rctx = roughC.getContext('2d');
  const bctx = bumpC.getContext('2d');
  const pal = [
    [126, 108, 88],
    [138, 128, 112],
    [106, 90, 72],
    [144, 132, 114],
    [114, 100, 84],
    [130, 116, 98]
  ];

  const F_warp = makeField(3, 2, 0, 32);
  const F_n1 = makeField(3, 3, 4, 64);
  const F_wea = makeField(4, 3, 7, 128);
  const G_G1 = gridAt(7, 2);
  const G_G2 = gridAt(8, 3);
  const PLANK_TONE = [];
  for (let pi = 0; pi < NP; pi++) PLANK_TONE.push(0.93 + noiseAt(gridAt(3, 1), 3, (pi + 0.5) / NP, 0.31) * 0.14);

  function evalFn(u, v, o) {
    const pu = u * NP;
    const pi = Math.floor(pu) % NP;
    const fx = pu - Math.floor(pu);
    const c = pal[pi];
    const warp = (fsample(F_warp, 32, u, v) - 0.5) * 0.035;
    const g1 = noiseAt(G_G1, 7, u + warp, v, 3, 1);
    const g2 = noiseAt(G_G2, 8, u + warp * 1.6, v, 4, 1);
    const grain = g1 * 0.6 + g2 * 0.4;
    const line = sstep(0.42, 0.3, grain);
    const n1 = fsample(F_n1, 64, u, v);
    const weaN = fsample(F_wea, 128, u, v);
    const pt = PLANK_TONE[pi];

    const L = (0.9 + (n1 - 0.5) * 0.22 + (grain - 0.5) * 0.3 - line * 0.17) * pt;
    let r = c[0] * L;
    let g = c[1] * L;
    let b = c[2] * L;

    // silver-grey weathering
    const wea = sstep(0.5, 0.8, weaN) * 0.46;
    r += (164 - r) * wea;
    g += (158 - g) * wea;
    b += (148 - b) * wea;
    // dark grain lines
    const dkl = 1 - line * 0.2;
    r *= dkl;
    g *= dkl;
    b *= dkl;

    // plank edges / gaps
    const edge = Math.min(fx, 1 - fx);
    const gap = sstep(0.05, 0.014, edge);
    const ek = 1 - sstep(0.17, 0.03, edge) * 0.36;
    r *= ek;
    g *= ek;
    b *= ek;
    r += (26 - r) * gap * 0.94;
    g += (22 - g) * gap * 0.94;
    b += (18 - b) * gap * 0.94;

    // damp bottom
    const damp = sstep(0.6, 1.0, v) * 0.26;
    r += (72 - r) * damp;
    g += (64 - g) * damp;
    b += (54 - b) * damp;

    o[0] = r;
    o[1] = g;
    o[2] = b;
    o[3] = clampN(0.86 + (grain - 0.5) * 0.1 + wea * 0.04 + gap * 0.08 + (n1 - 0.5) * 0.05, 0.8, 0.95) * 255;
    o[4] = clampN(0.6 + (grain - 0.5) * 0.24 + (n1 - 0.5) * 0.1 - gap * 0.55 - line * 0.07 + (fx - 0.5) * 0.1, 0, 1) * 255;
  }

  bakeSet(mctx, rctx, bctx, S, S, evalFn);

  // nail heads (rusty halo + dark head)
  const nr = mulberry32(4411);
  for (let pi = 0; pi < NP; pi++) {
    for (const vy of [0.09, 0.91]) {
      const x = ((pi + 0.5 + (nr() - 0.5) * 0.22) * S) / NP;
      const y = vy * S;
      for (const ctx of [mctx]) {
        const halo = ctx.createRadialGradient(x, y, 1, x, y, 8);
        halo.addColorStop(0, 'rgba(104,66,40,0.55)');
        halo.addColorStop(1, 'rgba(104,66,40,0)');
        ctx.fillStyle = halo;
        ctx.beginPath();
        ctx.arc(x, y, 8, 0, 6.2832);
        ctx.fill();
        ctx.fillStyle = 'rgba(38,32,28,0.95)';
        ctx.beginPath();
        ctx.arc(x, y, 3.1, 0, 6.2832);
        ctx.fill();
        ctx.fillStyle = 'rgba(170,160,146,0.5)';
        ctx.beginPath();
        ctx.arc(x - 1, y - 1, 1.1, 0, 6.2832);
        ctx.fill();
      }
      bctx.fillStyle = 'rgba(20,20,20,0.85)';
      bctx.beginPath();
      bctx.arc(x, y, 3.6, 0, 6.2832);
      bctx.fill();
    }
  }

  return {
    map: canvasTexture(mapC, { srgb: true, repeat: true, name: 'wood_map' }),
    roughnessMap: canvasTexture(roughC, { srgb: false, repeat: true, name: 'wood_rough' }),
    bumpMap: canvasTexture(bumpC, { srgb: false, repeat: true, name: 'wood_bump' })
  };
}

// ---------------------------------------------------------------------------
// RUSTED METAL — steel with orange-brown rust blooms and drip streaks, 512
// ---------------------------------------------------------------------------

function buildRustedMetal() {
  const S = 512;
  const mapC = createCanvas(S, S);
  const roughC = createCanvas(S, S);
  const bumpC = createCanvas(S, S);
  const mctx = mapC.getContext('2d');
  const rctx = roughC.getContext('2d');
  const bctx = bumpC.getContext('2d');

  const F_n1 = makeField(2, 4, 0, 64);
  const F_n2 = makeField(5, 3, 4, 256);
  const F_rf = makeField(6, 2, 7, 256);
  const G_ST = gridAt(5, 9);
  const G_BR = gridAt(6, 10);
  const G_FINE = gridAt(9, 11);

  function evalFn(u, v, o) {
    const n1 = fsample(F_n1, 64, u, v);
    const n2 = fsample(F_n2, 256, u, v);
    const rf = fsample(F_rf, 256, u, v);
    const st = noiseAt(G_ST, 5, u, v, 1, 4);
    const br = noiseAt(G_BR, 6, u, v, 6, 1);
    const fine = noiseAt(G_FINE, 9, u, v);
    const topW = 1 - sstep(0.0, 0.75, v) * 0.75;

    // steel base (cool grey, brushed)
    const L = 0.9 + (br - 0.5) * 0.16 + (n1 - 0.5) * 0.16 + (fine - 0.5) * 0.05;
    let r = 118 * L;
    let g = 117 * L;
    let b = 112 * L;

    // rust mask: blooms + downward drip streaks (stronger near top)
    const rm = n1 * 0.62 + n2 * 0.34 + (st - 0.5) * 0.36 * (0.4 + 0.6 * topW) + topW * 0.1;
    const rust = sstep(0.5, 0.7, rm);

    // rust palette: dark brown -> orange -> bright orange
    const t = sstep(0.3, 0.7, rf);
    let rr;
    let rg;
    let rb;
    if (t < 0.5) {
      const k = t / 0.5;
      rr = 82 + (162 - 82) * k;
      rg = 46 + (84 - 46) * k;
      rb = 28 + (40 - 28) * k;
    } else {
      const k = (t - 0.5) / 0.5;
      rr = 162 + (198 - 162) * k;
      rg = 84 + (120 - 84) * k;
      rb = 40 + (58 - 40) * k;
    }
    r += (rr - r) * rust;
    g += (rg - g) * rust;
    b += (rb - b) * rust;

    // pitting speckle inside rust
    const pit = sstep(0.84, 0.96, fine) * rust;
    const pk = 1 - pit * 0.3;
    r *= pk;
    g *= pk;
    b *= pk;

    o[0] = r;
    o[1] = g;
    o[2] = b;
    o[3] = clampN(0.56 + (br - 0.5) * 0.12 + rust * 0.33 + (fine - 0.5) * 0.06, 0.45, 0.94) * 255;
    o[4] = clampN(0.46 + rust * 0.22 + (rf - 0.5) * 0.16 * rust + (fine - 0.5) * 0.16 + (br - 0.5) * 0.06, 0, 1) * 255;
  }

  bakeSet(mctx, rctx, bctx, S, S, evalFn);

  // scratches
  const sr = mulberry32(6621);
  for (let i = 0; i < 16; i++) {
    const x = sr() * S;
    const y = sr() * S;
    const len = 20 + sr() * 110;
    const a = (sr() - 0.5) * 1.2;
    const dx = Math.cos(a) * len;
    const dy = Math.sin(a) * len;
    for (const [ox, oy] of wrapOffsets(Math.min(x, x + dx), Math.min(y, y + dy), Math.max(x, x + dx), Math.max(y, y + dy), S)) {
      mctx.strokeStyle = `rgba(196,194,188,${0.12 + sr() * 0.2})`;
      mctx.lineWidth = 0.7 + sr() * 1.2;
      mctx.beginPath();
      mctx.moveTo(x + ox, y + oy);
      mctx.lineTo(x + dx + ox, y + dy + oy);
      mctx.stroke();
    }
  }

  return {
    map: canvasTexture(mapC, { srgb: true, repeat: true, name: 'rustedMetal_map' }),
    roughnessMap: canvasTexture(roughC, { srgb: false, repeat: true, name: 'rustedMetal_rough' }),
    bumpMap: canvasTexture(bumpC, { srgb: false, repeat: true, name: 'rustedMetal_bump' })
  };
}

// ---------------------------------------------------------------------------
// CORRUGATED SHEET — vertical waves, galvanized grey with vertical rust runs, 512
// ---------------------------------------------------------------------------

function buildCorrugated() {
  const S = 512;
  const NC = 14;
  const mapC = createCanvas(S, S);
  const roughC = createCanvas(S, S);
  const bumpC = createCanvas(S, S);
  const mctx = mapC.getContext('2d');
  const rctx = roughC.getContext('2d');
  const bctx = bumpC.getContext('2d');

  const F_n1 = makeField(3, 3, 1, 64);
  const F_rm = makeField(4, 3, 6, 128);
  const F_rf = makeField(6, 2, 4, 256);
  const G_ST = gridAt(5, 9);
  const G_FINE = gridAt(9, 10);
  const WAVE_TONE = [];
  for (let wi = 0; wi < NC; wi++) WAVE_TONE.push(0.92 + noiseAt(gridAt(4, 0), 4, (wi + 0.5) / NC, 0.5) * 0.16);

  function evalFn(u, v, o) {
    const wu = u * NC;
    const wi = Math.floor(wu) % NC;
    const fx = wu - Math.floor(wu);
    const wave = Math.sin(fx * Math.PI * 2);
    const hi = Math.pow(Math.max(0, Math.sin(fx * Math.PI * 2 - 0.6)), 6) * 0.22;
    const perWave = WAVE_TONE[wi];
    const n1 = fsample(F_n1, 64, u, v);
    const rmN = fsample(F_rm, 128, u, v);
    const rf = fsample(F_rf, 256, u, v);
    const st = noiseAt(G_ST, 5, u, v, 1, 4);
    const fine = noiseAt(G_FINE, 9, u, v);
    const topW = 1 - sstep(0.0, 0.8, v) * 0.7;

    // galvanized sheet shading across the corrugation
    const L = (0.52 + 0.34 * wave + hi) * perWave * (0.92 + (n1 - 0.5) * 0.16 + (fine - 0.5) * 0.05);
    let r = 168 * L;
    let g = 174 * L;
    let b = 178 * L;

    // horizontal overlap seam at v = 0.5
    const seamD = Math.abs(v - 0.5) * S;
    const seamSh = sstep(6, 0, seamD);

    // rust runs from top and along valleys
    const valley = sstep(0.35, -0.6, wave);
    const rm = rmN * 0.55 + (st - 0.5) * 0.5 * (0.35 + 0.65 * topW) + valley * 0.18 + topW * 0.12;
    const rust = sstep(0.52, 0.72, rm);
    const t = sstep(0.3, 0.7, rf);
    let rr;
    let rg;
    let rb;
    if (t < 0.5) {
      const k = t / 0.5;
      rr = 104 + (166 - 104) * k;
      rg = 58 + (90 - 58) * k;
      rb = 32 + (44 - 32) * k;
    } else {
      const k = (t - 0.5) / 0.5;
      rr = 166 + (194 - 166) * k;
      rg = 90 + (118 - 90) * k;
      rb = 44 + (60 - 44) * k;
    }
    const rustMix = Math.min(1, rust * 0.94 + seamSh * 0.3);
    r += (rr - r) * rustMix;
    g += (rg - g) * rustMix;
    b += (rb - b) * rustMix;

    const dk = 1 - seamSh * 0.4;
    r *= dk;
    g *= dk;
    b *= dk;

    o[0] = r;
    o[1] = g;
    o[2] = b;
    o[3] = clampN(0.44 + (n1 - 0.5) * 0.14 + rust * 0.36 + (fine - 0.5) * 0.06, 0.36, 0.9) * 255;
    o[4] = sat(0.5 + wave * 0.42 + rust * 0.06 - seamSh * 0.18 + (fine - 0.5) * 0.05) * 255;
  }

  bakeSet(mctx, rctx, bctx, S, S, evalFn);

  return {
    map: canvasTexture(mapC, { srgb: true, repeat: true, name: 'corrugated_map' }),
    roughnessMap: canvasTexture(roughC, { srgb: false, repeat: true, name: 'corrugated_rough' }),
    bumpMap: canvasTexture(bumpC, { srgb: false, repeat: true, name: 'corrugated_bump' })
  };
}

// ---------------------------------------------------------------------------
// TRAIN PAINT — Enoden cream / deep green, 512, seamless horizontally
// (vertical gradient: top clean -> bottom dirty / skirt grime)
// ---------------------------------------------------------------------------

function buildTrainPaint(kind) {
  const S = 512;
  const cream = kind === 'cream';
  const mapC = createCanvas(S, S);
  const roughC = createCanvas(S, S);
  const bumpC = createCanvas(256, 256);
  const mctx = mapC.getContext('2d');
  const rctx = roughC.getContext('2d');
  const bctx = bumpC.getContext('2d');

  const F_n1 = makeField(2, 3, 0, 32);
  const F_n2 = makeField(5, 2, 3, 128);
  const F_salt = makeField(4, 3, 7, 128);
  const G_VS = gridAt(6, 5);
  const G_HS = gridAt(6, 6);
  const G_FINE = gridAt(8, 10);

  function evalFn(u, v, o) {
    const n1 = fsample(F_n1, 32, u, v);
    const n2 = fsample(F_n2, 128, u, v);
    const vs = noiseAt(G_VS, 6, u, v, 1, 3);
    const hs = noiseAt(G_HS, 6, u, v, 4, 1);
    const saltN = fsample(F_salt, 128, u, v);
    const fine = noiseAt(G_FINE, 8, u, v);
    const grime = sstep(0.55, 1.0, v);
    const skirt = sstep(0.93, 1.0, v);
    const dirt = grime * (0.22 + 0.6 * sstep(0.35, 0.75, vs + (n1 - 0.5) * 0.4));
    const ws = sstep(0.55, 0.85, vs) * (0.25 + 0.75 * sstep(0.12, 0.9, v));
    const salt = sstep(0.62, 0.82, saltN) * (0.35 + 0.65 * sstep(0.15, 0.7, v));

    let r;
    let g;
    let b;
    if (cream) {
      const L = 1 + (n1 - 0.5) * 0.05 + (n2 - 0.5) * 0.025 + (hs - 0.5) * 0.035;
      r = 240 * L;
      g = 226 * L;
      b = 189 * L;
      // gentle yellowing
      const yel = sstep(0.45, 0.8, n1 + (n2 - 0.5) * 0.3) * 0.25;
      r += (234 - r) * yel;
      g += (214 - g) * yel;
      b += (168 - b) * yel;
      // lower dirt gradient + runoff streaks
      r += (190 - r) * dirt * 0.55;
      g += (172 - g) * dirt * 0.55;
      b += (134 - b) * dirt * 0.55;
      r += (176 - r) * ws * 0.16;
      g += (162 - g) * ws * 0.16;
      b += (130 - b) * ws * 0.16;
      // salt bloom
      r += (252 - r) * salt * 0.22;
      g += (246 - g) * salt * 0.22;
      b += (228 - b) * salt * 0.22;
      // skirt grime
      r += (150 - r) * skirt * 0.55;
      g += (136 - g) * skirt * 0.55;
      b += (108 - b) * skirt * 0.55;
    } else {
      const L = 1 + (n1 - 0.5) * 0.09 + (n2 - 0.5) * 0.04 + (hs - 0.5) * 0.05;
      r = 31 * L;
      g = 107 * L;
      b = 79 * L;
      // sun-faded top
      const fade = (1 - sstep(0.0, 0.5, v)) * (0.25 + 0.3 * sstep(0.4, 0.8, n2));
      r += (52 - r) * fade * 0.55;
      g += (124 - g) * fade * 0.55;
      b += (94 - b) * fade * 0.55;
      // lower grime gradient
      r += (18 - r) * dirt * 0.6;
      g += (62 - g) * dirt * 0.6;
      b += (46 - b) * dirt * 0.6;
      r += (74 - r) * ws * 0.14;
      g += (92 - g) * ws * 0.14;
      b += (74 - b) * ws * 0.14;
      // salt bloom
      r += (140 - r) * salt * 0.16;
      g += (178 - g) * salt * 0.16;
      b += (158 - b) * salt * 0.16;
      // skirt
      r += (14 - r) * skirt * 0.5;
      g += (46 - g) * skirt * 0.5;
      b += (36 - b) * skirt * 0.5;
    }
    const f = (fine - 0.5) * 4.5;
    r += f;
    g += f;
    b += f;

    o[0] = r;
    o[1] = g;
    o[2] = b;
    o[3] = clampN(0.26 + (n2 - 0.5) * 0.06 + (hs - 0.5) * 0.05 + dirt * 0.22 + skirt * 0.18 + ws * 0.08 + salt * 0.04, 0.2, 0.56) * 255;
    o[4] = clampN(0.5 + (fine - 0.5) * 0.1 + (n2 - 0.5) * 0.06, 0, 1) * 255;
  }

  bakeMapRough(mctx, rctx, S, S, evalFn);
  bakeGray(bctx, 256, 256, evalFn, 4);

  return {
    map: canvasTexture(mapC, { srgb: true, repeat: true, name: `train${cream ? 'Cream' : 'Green'}_map` }),
    roughnessMap: canvasTexture(roughC, { srgb: false, repeat: true, name: `train${cream ? 'Cream' : 'Green'}_rough` }),
    bumpMap: canvasTexture(bumpC, { srgb: false, repeat: true, name: `train${cream ? 'Cream' : 'Green'}_bump` })
  };
}

// ---------------------------------------------------------------------------
// PAINTED WHITE — off-white enamel with grime, streaks and chips, 512
// ---------------------------------------------------------------------------

function buildPaintedWhite() {
  const S = 512;
  const mapC = createCanvas(S, S);
  const roughC = createCanvas(S, S);
  const bumpC = createCanvas(S, S);
  const mctx = mapC.getContext('2d');
  const rctx = roughC.getContext('2d');
  const bctx = bumpC.getContext('2d');

  const F_n1 = makeField(2, 3, 0, 32);
  const F_n2 = makeField(5, 2, 3, 128);
  const F_chip = makeField(5, 2, 6, 128);
  const G_VS = gridAt(6, 5);
  const G_FINE = gridAt(8, 8);

  function evalFn(u, v, o) {
    const n1 = fsample(F_n1, 32, u, v);
    const n2 = fsample(F_n2, 128, u, v);
    const vs = noiseAt(G_VS, 6, u, v, 1, 3);
    const chipN = fsample(F_chip, 128, u, v);
    const fine = noiseAt(G_FINE, 8, u, v);
    const topW = 1 - sstep(0.0, 0.8, v) * 0.7;
    const L = 1 + (n1 - 0.5) * 0.08 + (n2 - 0.5) * 0.045 + (fine - 0.5) * 0.04;
    let r = 232 * L;
    let g = 228 * L;
    let b = 216 * L;
    // yellowing
    const yel = sstep(0.45, 0.78, n2 + (n1 - 0.5) * 0.4) * 0.38;
    r += (222 - r) * yel;
    g += (206 - g) * yel;
    b += (176 - b) * yel;
    // vertical grime streaks from top
    const gr = sstep(0.52, 0.82, vs + (n1 - 0.5) * 0.25) * (0.25 + 0.75 * topW);
    r += (120 - r) * gr * 0.5;
    g += (118 - g) * gr * 0.5;
    b += (102 - b) * gr * 0.5;
    // greenish algae streaks
    const grn = sstep(0.62, 0.86, vs) * (0.2 + 0.8 * topW) * sstep(0.4, 0.7, n1);
    r += (96 - r) * grn * 0.35;
    g += (104 - g) * grn * 0.35;
    b += (82 - b) * grn * 0.35;
    // damp bottom
    const bot = sstep(0.62, 1.0, v);
    r += (122 - r) * bot * 0.38;
    g += (120 - g) * bot * 0.38;
    b += (104 - b) * bot * 0.38;
    // chips exposing primer / rust
    const chip = sstep(0.64, 0.7, chipN + (fine - 0.5) * 0.1);
    const cr = 108 + (fine - 0.5) * 44;
    const cg = 84 + (fine - 0.5) * 36;
    const cb = 62 + (fine - 0.5) * 28;
    r += (cr - r) * chip;
    g += (cg - g) * chip;
    b += (cb - b) * chip;

    o[0] = r;
    o[1] = g;
    o[2] = b;
    o[3] = clampN(0.56 + (n2 - 0.5) * 0.12 + gr * 0.2 + bot * 0.2 + chip * 0.25 + (fine - 0.5) * 0.06, 0.45, 0.9) * 255;
    o[4] = clampN(0.56 + (fine - 0.5) * 0.14 + (n2 - 0.5) * 0.06 - chip * 0.3, 0, 1) * 255;
  }

  bakeSet(mctx, rctx, bctx, S, S, evalFn);

  return {
    map: canvasTexture(mapC, { srgb: true, repeat: true, name: 'paintedWhite_map' }),
    roughnessMap: canvasTexture(roughC, { srgb: false, repeat: true, name: 'paintedWhite_rough' }),
    bumpMap: canvasTexture(bumpC, { srgb: false, repeat: true, name: 'paintedWhite_bump' })
  };
}

// ---------------------------------------------------------------------------
// TACTILE PAVING — yellow tenji blocks (dots / bars), 512 seamless (2x2 blocks)
// ---------------------------------------------------------------------------

function buildTactile(kind) {
  const S = 512;
  const bars = kind === 'bars';
  const mapC = createCanvas(S, S);
  const roughC = createCanvas(S, S);
  const bumpC = createCanvas(S, S);
  const mctx = mapC.getContext('2d');
  const rctx = roughC.getContext('2d');
  const bctx = bumpC.getContext('2d');

  const F_n1 = makeField(3, 3, 0, 64);
  const F_n2 = makeField(6, 2, 3, 256);
  const F_wear = makeField(4, 3, 5, 128);
  const F_scuff = makeField(8, 2, 8, 256);
  const G_FINE = gridAt(8, 10);

  function evalFn(u, v, o) {
    const bu = u * 2;
    const bv = v * 2;
    const fx = bu - Math.floor(bu);
    const fy = bv - Math.floor(bv);
    let dome = 0;
    if (bars) {
      const gx = fx * 4 - 0.5;
      const ix = Math.round(gx);
      const dx = (gx - ix) * (256 / 4);
      const hw = 15;
      const inY = sstep(0.06, 0.09, fy) * sstep(0.94, 0.91, fy);
      if (Math.abs(dx) < hw) dome = Math.sqrt(1 - (dx / hw) * (dx / hw)) * inY;
    } else {
      const gx = fx * 5 - 0.5;
      const gy = fy * 5 - 0.5;
      const ix = Math.round(gx);
      const iy = Math.round(gy);
      const dx = (gx - ix) * (256 / 5);
      const dy = (gy - iy) * (256 / 5);
      const d = Math.sqrt(dx * dx + dy * dy);
      const R = 12.5;
      if (d < R) dome = Math.sqrt(1 - (d / R) * (d / R));
    }
    const edge = Math.min(fx, 1 - fx, fy, 1 - fy) * 256;
    const joint = sstep(3.6, 0.6, edge);
    const n1 = fsample(F_n1, 64, u, v);
    const n2 = fsample(F_n2, 256, u, v);
    const wearN = fsample(F_wear, 128, u, v);
    const scuffN = fsample(F_scuff, 256, u, v);
    const fine = noiseAt(G_FINE, 8, u, v);

    let r = 216;
    let g = 166;
    let b = 24;
    // grime between the studs
    const grime = sstep(0.45, 0.78, n2 + (1 - dome) * 0.24) * (1 - dome);
    r += (128 - r) * grime * 0.5;
    g += (100 - g) * grime * 0.5;
    b += (30 - b) * grime * 0.5;
    // worn, lighter stud tops
    const top = sstep(0.55, 0.95, dome);
    const tw = 0.4 + 0.35 * wearN;
    r += (244 - r) * top * tw;
    g += (204 - g) * top * tw;
    b += (70 - b) * top * tw;
    // dark scuffs
    const scuff = sstep(0.62, 0.82, scuffN + (n1 - 0.5) * 0.3) * 0.22 * (1 - dome * 0.6);
    r *= 1 - scuff;
    g *= 1 - scuff;
    b *= 1 - scuff;
    const L = 1 + (n1 - 0.5) * 0.08 + (fine - 0.5) * 0.05;
    r *= L;
    g *= L;
    b *= L;
    // joints
    r += (62 - r) * joint * 0.9;
    g += (50 - g) * joint * 0.9;
    b += (22 - b) * joint * 0.9;

    o[0] = r;
    o[1] = g;
    o[2] = b;
    o[3] = clampN(0.66 + (n2 - 0.5) * 0.14 - top * 0.14 + grime * 0.12 + joint * 0.1 + scuff * 0.2, 0.48, 0.88) * 255;
    o[4] = sat(0.28 + dome * 0.6 + (fine - 0.5) * 0.06 - joint * 0.25 - grime * 0.06) * 255;
  }

  bakeSet(mctx, rctx, bctx, S, S, evalFn);

  const nm = bars ? 'tactileBars' : 'tactileYellow';
  return {
    map: canvasTexture(mapC, { srgb: true, repeat: true, name: `${nm}_map` }),
    roughnessMap: canvasTexture(roughC, { srgb: false, repeat: true, name: `${nm}_rough` }),
    bumpMap: canvasTexture(bumpC, { srgb: false, repeat: true, name: `${nm}_bump` })
  };
}

// ---------------------------------------------------------------------------
// TEXT / PAINT / SIGN / LABEL HELPERS
// ---------------------------------------------------------------------------

const FONT_STACK = '"Yu Gothic", "Meiryo", "Microsoft YaHei", "Noto Sans JP", sans-serif';
const DEFAULT_TEXT_FONT = '900 180px "Yu Gothic", "Microsoft YaHei", sans-serif';

const _textCache = new Map();
const _signCache = new Map();
const _labelCache = new Map();

function rrPath(ctx, x, y, w, h, r) {
  const rad = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

function triPath(ctx, a, b, c) {
  ctx.beginPath();
  ctx.moveTo(a[0], a[1]);
  ctx.lineTo(b[0], b[1]);
  ctx.lineTo(c[0], c[1]);
  ctx.closePath();
}

function diamondPath(ctx, cx, cy, r) {
  ctx.beginPath();
  ctx.moveTo(cx, cy - r);
  ctx.lineTo(cx + r, cy);
  ctx.lineTo(cx, cy + r);
  ctx.lineTo(cx - r, cy);
  ctx.closePath();
}

// Shrink a CSS font string (px size) until all lines fit maxW x maxH. Never enlarges.
function fitFont(ctx, font, lines, maxW, maxH, lineH = 1.1) {
  const m = /(\d+(?:\.\d+)?)px/.exec(font);
  if (!m) return { font, px: 0, width: 0 };
  let px = parseFloat(m[1]);
  const build = (p) => font.replace(/(\d+(?:\.\d+)?)px/, `${p.toFixed(2)}px`);
  for (let i = 0; i < 24; i++) {
    const f = build(px);
    ctx.font = f;
    let w = 0;
    for (const ln of lines) w = Math.max(w, ctx.measureText(ln).width);
    const h = px * lineH * lines.length;
    const k = Math.max(w / maxW, h / maxH, 1);
    if (k <= 1.002) return { font: f, px, width: w };
    px = px / k;
  }
  const f = build(px);
  ctx.font = f;
  let w = 0;
  for (const ln of lines) w = Math.max(w, ctx.measureText(ln).width);
  return { font: f, px, width: w };
}

function drawTextBlock(ctx, lines, cx, cy, font, px, color, lineH = 1.1, stroke = null) {
  ctx.save();
  ctx.font = font;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  const total = px * lineH * lines.length;
  for (let i = 0; i < lines.length; i++) {
    const y = cy - total / 2 + px * lineH * (i + 0.5);
    if (stroke) {
      ctx.strokeStyle = stroke.color;
      ctx.lineWidth = stroke.width;
      ctx.strokeText(lines[i], cx, y);
    }
    ctx.fillStyle = color;
    ctx.fillText(lines[i], cx, y);
  }
  ctx.restore();
}

// Grime mottling tinted only inside existing paint (source-atop).
function addPaintDirt(ctx, w, h, amount, seed) {
  if (!(amount > 0)) return;
  const mw = Math.max(48, Math.round(w / 4));
  const mh = Math.max(24, Math.round(h / 4));
  const tc = createCanvas(mw, mh);
  const tctx = tc.getContext('2d');
  const img = tctx.createImageData(mw, mh);
  const d = img.data;
  const chBase = (seed * 3) % 5;
  let i = 0;
  for (let y = 0; y < mh; y++) {
    const v = (y + 0.5) / mh;
    for (let x = 0; x < mw; x++, i += 4) {
      const u = (x + 0.5) / mw;
      const n = fbm(u, v, 3, 3, chBase);
      const n2 = fbm(u, v, 6, 2, chBase + 3);
      const a = sstep(0.42, 0.8, n + (n2 - 0.5) * 0.3) * amount * 0.55;
      d[i] = 92;
      d[i + 1] = 84;
      d[i + 2] = 70;
      d[i + 3] = a * 255;
    }
  }
  tctx.putImageData(img, 0, 0);
  ctx.save();
  ctx.globalCompositeOperation = 'source-atop';
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(tc, 0, 0, w, h);
  ctx.restore();
}

// Worn / flaked paint erosion: noise threshold mask + hard chips + scuff scratches (destination-out).
function erodePaint(ctx, w, h, wear, seed) {
  const wv = sat(wear);
  if (wv <= 0.001) return;
  const mw = Math.max(64, Math.round(w / 2));
  const mh = Math.max(32, Math.round(h / 2));
  const mc = createCanvas(mw, mh);
  const mctx2 = mc.getContext('2d');
  const img = mctx2.createImageData(mw, mh);
  const d = img.data;
  const chBase = (seed * 5) % 4;
  // threshold grows with wear: 0 -> nothing removed, 0.35 -> ~12%, 0.6 -> ~40%, 1 -> almost gone
  const t = -0.05 + 1.05 * wv - 0.32 * wv * wv;
  const soft = 0.05 + 0.04 * wv;
  let i = 0;
  for (let y = 0; y < mh; y++) {
    const v = (y + 0.5) / mh;
    for (let x = 0; x < mw; x++, i += 4) {
      const u = (x + 0.5) / mw;
      const broad = fbm(u, v, 3, 3, chBase);
      const mid = fbm(u, v, 6, 2, chBase + 3);
      const fine = noiseAt(gridAt(8, chBase + 6), 8, u, v);
      const scuff = hstreak(u, v, 5, chBase + 7, 4);
      const m = 0.42 * sstep(0.28, 0.72, broad) + 0.2 * sstep(0.3, 0.7, mid) + 0.22 * fine + 0.16 * scuff;
      const rem = 1 - sstep(t - soft, t + soft, m);
      d[i] = 0;
      d[i + 1] = 0;
      d[i + 2] = 0;
      d[i + 3] = rem * 255;
    }
  }
  mctx2.putImageData(img, 0, 0);

  ctx.save();
  ctx.globalCompositeOperation = 'destination-out';
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(mc, 0, 0, w, h);

  const rnd = mulberry32(((seed + 1) * 7919 + 17) >>> 0);
  const areaK = (w * h) / (1024 * 512);
  const unit = Math.max(0.55, w / 1024);
  // irregular chips
  const nChips = Math.round(wv * 170 * areaK) + 4;
  for (let k = 0; k < nChips; k++) {
    const x = rnd() * w;
    const y = rnd() * h;
    const r = (0.7 + rnd() * rnd() * 5) * unit;
    const a = 0.5 + rnd() * 0.5;
    const n = 5 + ((rnd() * 3) | 0);
    const rot = rnd() * 6.283;
    const sq = 0.6 + rnd() * 0.5;
    ctx.fillStyle = `rgba(0,0,0,${a})`;
    ctx.beginPath();
    for (let q = 0; q < n; q++) {
      const an = rot + (q / n) * 6.283;
      const rr = r * (0.55 + rnd() * 0.7);
      const px = x + Math.cos(an) * rr * 1.25;
      const py = y + Math.sin(an) * rr * sq;
      if (q === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fill();
  }
  // scuff scratches
  const nScr = Math.round(wv * 16) + 2;
  ctx.lineCap = 'round';
  for (let k = 0; k < nScr; k++) {
    const x = rnd() * w;
    const y = rnd() * h;
    const len = (30 + rnd() * 190) * unit;
    const ang = (rnd() - 0.5) * 0.5 + (rnd() < 0.22 ? 1.25 : 0);
    ctx.strokeStyle = `rgba(0,0,0,${0.22 + rnd() * 0.45})`;
    ctx.lineWidth = (0.8 + rnd() * 2.2) * unit;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + Math.cos(ang) * len, y + Math.sin(ang) * len);
    ctx.stroke();
  }
  ctx.restore();
}

// Worn road paint text / glyphs (transparent background when bg = null).
// Text is drawn upright in texture space so it reads correctly on planes laid flat on the road.
function makeTextTexture(text, opts = {}) {
  const o = Object.assign(
    { font: DEFAULT_TEXT_FONT, color: '#f2f1e8', width: 1024, height: 512, wear: 0.35, stroke: null, bg: null },
    opts || {}
  );
  const key = 'T|' + JSON.stringify([String(text), o.font, o.color, o.width, o.height, o.wear, o.stroke, o.bg]);
  const hit = _textCache.get(key);
  if (hit) return hit;

  const w = Math.max(8, Math.round(o.width));
  const h = Math.max(8, Math.round(o.height));
  const lines = String(text).split('\n');

  // paint layer (transparent background) so erosion only affects the paint itself
  const paint = createCanvas(w, h);
  const pctx = paint.getContext('2d');
  const fit = fitFont(pctx, o.font, lines, w * 0.92, h * 0.88, 1.08);
  let stroke = null;
  if (o.stroke) {
    if (typeof o.stroke === 'string') stroke = { color: o.stroke, width: Math.max(2, fit.px * 0.07) };
    else
      stroke = {
        color: o.stroke.color || '#111111',
        width: o.stroke.width != null ? o.stroke.width : Math.max(2, fit.px * 0.07)
      };
  }
  drawTextBlock(pctx, lines, w / 2, h / 2, fit.font, fit.px, o.color, 1.08, stroke);

  // aged paint: grime mottling + flaked / chipped erosion
  addPaintDirt(pctx, w, h, 0.35 + 0.45 * sat(o.wear), 1);
  erodePaint(pctx, w, h, o.wear, 1);

  let out = paint;
  if (o.bg) {
    out = createCanvas(w, h);
    const octx = out.getContext('2d');
    octx.fillStyle = o.bg;
    octx.fillRect(0, 0, w, h);
    octx.drawImage(paint, 0, 0);
  }
  const tex = canvasTexture(out, { srgb: true, repeat: false, name: 'text_paint' });
  tex.userData = { kind: 'text', width: w, height: h, text: String(text), wear: o.wear };
  _textCache.set(key, tex);
  return tex;
}

// --- sign helpers ----------------------------------------------------------

function drawRivets(ctx, w, h) {
  const inset = 30;
  const pts = [
    [inset, inset],
    [w - inset, inset],
    [inset, h - inset],
    [w - inset, h - inset]
  ];
  const r = Math.max(5, Math.min(w, h) * 0.019);
  for (const [x, y] of pts) {
    const g = ctx.createRadialGradient(x - r * 0.3, y - r * 0.3, 0.5, x, y, r);
    g.addColorStop(0, 'rgba(228,225,215,0.95)');
    g.addColorStop(0.6, 'rgba(150,146,136,0.95)');
    g.addColorStop(1, 'rgba(84,80,72,0.9)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, 6.2832);
    ctx.fill();
  }
}

// Grime streaks, bottom dirt, small rust chips (+ optional rivets). Optionally clipped to a shape.
function weatherEnamel(ctx, w, h, seed, strength = 0.5, rivets = true, clipFn = null) {
  const rnd = mulberry32(seed * 131 + 7);
  ctx.save();
  if (clipFn) {
    clipFn(ctx);
    ctx.clip();
  }
  const n = 14;
  for (let i = 0; i < n; i++) {
    const x = rnd() * w;
    const wd = (2 + rnd() * 12) * (w / 1024);
    const len = h * (0.2 + rnd() * 0.7);
    const a = (0.03 + rnd() * 0.08) * (0.6 + strength);
    drawStreak(ctx, x, -4, len, wd, [70, 66, 58], a);
  }
  const bg = ctx.createLinearGradient(0, h * 0.55, 0, h);
  bg.addColorStop(0, 'rgba(96,88,72,0)');
  bg.addColorStop(1, `rgba(96,88,72,${0.16 * strength + 0.04})`);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);
  const nc = Math.round(10 * strength) + 3;
  for (let i = 0; i < nc; i++) {
    const x = rnd() * w;
    const y = rnd() * h;
    const r = (0.8 + rnd() * 2.2) * (w / 1024);
    ctx.fillStyle = `rgba(112,84,58,${0.3 + rnd() * 0.35})`;
    ctx.beginPath();
    ctx.ellipse(x, y, r * 1.4, r, rnd() * 3, 0, 6.2832);
    ctx.fill();
  }
  if (rivets) drawRivets(ctx, w, h);
  ctx.restore();
}

function drawEnamelBase(ctx, w, h) {
  const g = ctx.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0, '#f7f6f1');
  g.addColorStop(1, '#e8e5dc');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
}

function drawSign(kind) {
  switch (kind) {
    case 'stop': {
      // Inverted red triangle, white inner border, white 止まれ
      const S = 512;
      const c = createCanvas(S, S);
      const ctx = c.getContext('2d');
      ctx.lineJoin = 'round';
      const outer = (cx) => triPath(cx, [256, 68], [478, 446], [34, 446]);
      const g = ctx.createLinearGradient(0, 40, 0, 480);
      g.addColorStop(0, '#d82b32');
      g.addColorStop(1, '#b01b24');
      ctx.fillStyle = g;
      ctx.strokeStyle = g;
      ctx.lineWidth = 44;
      outer(ctx);
      ctx.fill();
      ctx.stroke();
      // white inner border
      ctx.strokeStyle = '#f6f4ed';
      ctx.lineWidth = 16;
      triPath(ctx, [256, 120], [426, 420], [86, 420]);
      ctx.stroke();
      // 止まれ
      ctx.fillStyle = '#faf8f2';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = `900 60px ${FONT_STACK}`;
      ctx.fillText('止まれ', 256, 312);
      // glossy enamel sheen across the top
      ctx.save();
      outer(ctx);
      ctx.clip();
      const sh = ctx.createLinearGradient(0, 40, 0, 300);
      sh.addColorStop(0, 'rgba(255,255,255,0.14)');
      sh.addColorStop(0.55, 'rgba(255,255,255,0)');
      ctx.fillStyle = sh;
      ctx.fillRect(0, 0, S, 320);
      ctx.restore();
      weatherEnamel(ctx, S, S, 11, 0.3, false, outer);
      return c;
    }
    case 'crosswalk': {
      // Blue square, white triangle outline, white pedestrian on zebra stripes
      const S = 512;
      const c = createCanvas(S, S);
      const ctx = c.getContext('2d');
      const frame = (cx) => rrPath(cx, 14, 14, 484, 484, 34);
      const bg = ctx.createLinearGradient(0, 14, 0, 498);
      bg.addColorStop(0, '#2265b8');
      bg.addColorStop(1, '#164a8e');
      frame(ctx);
      ctx.fillStyle = bg;
      ctx.fill();
      rrPath(ctx, 34, 34, 444, 444, 22);
      ctx.strokeStyle = '#f4f5f2';
      ctx.lineWidth = 10;
      ctx.stroke();
      // white triangle
      ctx.lineJoin = 'round';
      const tri = () => triPath(ctx, [256, 96], [414, 386], [98, 386]);
      ctx.strokeStyle = '#f6f6f2';
      ctx.lineWidth = 28;
      tri();
      ctx.stroke();
      // pictogram clipped inside the triangle
      ctx.save();
      tri();
      ctx.clip();
      ctx.fillStyle = '#f6f6f2';
      for (let i = 0; i < 3; i++) {
        const y = 328 + i * 22;
        const w = 236 - i * 22;
        rrPath(ctx, 256 - w / 2, y, w, 12, 4);
        ctx.fill();
      }
      ctx.strokeStyle = '#f6f6f2';
      ctx.fillStyle = '#f6f6f2';
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.arc(262, 158, 25, 0, 6.2832);
      ctx.fill();
      ctx.lineWidth = 38;
      ctx.beginPath();
      ctx.moveTo(258, 190);
      ctx.lineTo(244, 266);
      ctx.stroke();
      ctx.lineWidth = 26;
      ctx.beginPath();
      ctx.moveTo(244, 266);
      ctx.lineTo(302, 330);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(244, 266);
      ctx.lineTo(190, 328);
      ctx.stroke();
      ctx.lineWidth = 22;
      ctx.beginPath();
      ctx.moveTo(254, 204);
      ctx.lineTo(320, 240);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(254, 204);
      ctx.lineTo(196, 240);
      ctx.stroke();
      ctx.restore();
      weatherEnamel(ctx, S, S, 21, 0.3, false, frame);
      return c;
    }
    case 'noparking': {
      // Blue disc, red ring, red diagonal slash
      const S = 512;
      const c = createCanvas(S, S);
      const ctx = c.getContext('2d');
      const cx = 256;
      const cy = 256;
      const R = 230;
      const disc = (k) => {
        k.beginPath();
        k.arc(cx, cy, R, 0, 6.2832);
      };
      const g = ctx.createRadialGradient(cx - 60, cy - 70, 30, cx, cy, R);
      g.addColorStop(0, '#2a6cc0');
      g.addColorStop(1, '#164a8e');
      ctx.fillStyle = g;
      disc(ctx);
      ctx.fill();
      ctx.strokeStyle = '#f4f5f2';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.arc(cx, cy, 204, 0, 6.2832);
      ctx.stroke();
      ctx.strokeStyle = '#cf2530';
      ctx.lineWidth = 52;
      ctx.beginPath();
      ctx.arc(cx, cy, 184, 0, 6.2832);
      ctx.stroke();
      ctx.lineWidth = 48;
      ctx.lineCap = 'butt';
      ctx.beginPath();
      ctx.moveTo(cx - 122, cy - 122);
      ctx.lineTo(cx + 122, cy + 122);
      ctx.stroke();
      weatherEnamel(ctx, S, S, 31, 0.3, false, disc);
      return c;
    }
    case 'speed30': {
      // White disc, red ring, blue "30"
      const S = 512;
      const c = createCanvas(S, S);
      const ctx = c.getContext('2d');
      const cx = 256;
      const cy = 256;
      const R = 230;
      const disc = (k) => {
        k.beginPath();
        k.arc(cx, cy, R, 0, 6.2832);
      };
      const g = ctx.createRadialGradient(cx - 60, cy - 70, 30, cx, cy, R);
      g.addColorStop(0, '#fbfaf6');
      g.addColorStop(1, '#e9e6dc');
      ctx.fillStyle = g;
      disc(ctx);
      ctx.fill();
      ctx.strokeStyle = '#cf2530';
      ctx.lineWidth = 52;
      ctx.beginPath();
      ctx.arc(cx, cy, 184, 0, 6.2832);
      ctx.stroke();
      ctx.strokeStyle = '#f4f5f2';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(cx, cy, 210, 0, 6.2832);
      ctx.stroke();
      ctx.fillStyle = '#1b3f8e';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = `900 196px ${FONT_STACK}`;
      ctx.fillText('30', cx, cy + 12);
      weatherEnamel(ctx, S, S, 41, 0.3, false, disc);
      return c;
    }
    case 'station': {
      // White enamel station sign: 鎌倉高校前 / Kamakura-koko-mae
      const W = 1024;
      const H = 512;
      const c = createCanvas(W, H);
      const ctx = c.getContext('2d');
      drawEnamelBase(ctx, W, H);
      ctx.strokeStyle = '#1c4f9e';
      ctx.lineWidth = 14;
      ctx.strokeRect(26, 26, W - 52, H - 52);
      ctx.lineWidth = 4;
      ctx.strokeRect(50, 50, W - 100, H - 100);
      ctx.fillStyle = '#1c4f9e';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = `900 168px ${FONT_STACK}`;
      ctx.fillText('鎌倉高校前', W / 2, 206);
      ctx.beginPath();
      ctx.arc(W / 2, 298, 5, 0, 6.2832);
      ctx.fill();
      ctx.font = `700 66px ${FONT_STACK}`;
      ctx.fillText('Kamakura-koko-mae', W / 2, 368);
      weatherEnamel(ctx, W, H, 51, 0.45, true);
      return c;
    }
    case 'direction': {
      // White arrow pointing +X on a dark lens (used as emissive direction indicator)
      const S = 256;
      const c = createCanvas(S, S);
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#0b0a09';
      ctx.fillRect(0, 0, S, S);
      const g = ctx.createRadialGradient(128, 128, 10, 128, 128, 180);
      g.addColorStop(0, '#2a2622');
      g.addColorStop(0.7, '#141210');
      g.addColorStop(1, '#070606');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, S, S);
      ctx.strokeStyle = '#34302b';
      ctx.lineWidth = 10;
      ctx.strokeRect(8, 8, S - 16, S - 16);
      // arrow -> +X
      ctx.save();
      ctx.shadowColor = 'rgba(255,236,196,0.9)';
      ctx.shadowBlur = 14;
      ctx.fillStyle = '#fff3d8';
      ctx.beginPath();
      ctx.moveTo(46, 106);
      ctx.lineTo(142, 106);
      ctx.lineTo(142, 70);
      ctx.lineTo(222, 128);
      ctx.lineTo(142, 186);
      ctx.lineTo(142, 150);
      ctx.lineTo(46, 150);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
      return c;
    }
    case 'crossingName': {
      // White plate, black text 鎌倉高校前1号踏切
      const W = 1024;
      const H = 256;
      const c = createCanvas(W, H);
      const ctx = c.getContext('2d');
      drawEnamelBase(ctx, W, H);
      ctx.strokeStyle = '#1b1c1e';
      ctx.lineWidth = 9;
      ctx.strokeRect(16, 16, W - 32, H - 32);
      ctx.fillStyle = '#17181a';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = `900 84px ${FONT_STACK}`;
      ctx.fillText('鎌倉高校前1号踏切', W / 2, H / 2 + 2);
      weatherEnamel(ctx, W, H, 61, 0.45, true);
      return c;
    }
    case 'busStop': {
      // Enoden bus stop plate: blue roundel with bus pictogram + stop name
      const W = 512;
      const H = 640;
      const c = createCanvas(W, H);
      const ctx = c.getContext('2d');
      const plate = (k) => rrPath(k, 20, 20, W - 40, H - 40, 44);
      const bg = ctx.createLinearGradient(0, 20, 0, H - 20);
      bg.addColorStop(0, '#f7f6f0');
      bg.addColorStop(1, '#e6e3d9');
      plate(ctx);
      ctx.fillStyle = bg;
      ctx.fill();
      ctx.strokeStyle = '#c9c6ba';
      ctx.lineWidth = 5;
      ctx.stroke();
      // blue circle
      const cx = W / 2;
      const cy = 222;
      const R = 168;
      const cg = ctx.createRadialGradient(cx - 40, cy - 50, 20, cx, cy, R);
      cg.addColorStop(0, '#2a72c4');
      cg.addColorStop(1, '#174c90');
      ctx.fillStyle = cg;
      ctx.beginPath();
      ctx.arc(cx, cy, R, 0, 6.2832);
      ctx.fill();
      ctx.strokeStyle = '#f4f5f2';
      ctx.lineWidth = 8;
      ctx.beginPath();
      ctx.arc(cx, cy, R - 10, 0, 6.2832);
      ctx.stroke();
      // bus pictogram
      const white = '#f6f6f2';
      ctx.fillStyle = white;
      rrPath(ctx, 166, 146, 180, 100, 18);
      ctx.fill();
      ctx.fillStyle = '#1c5aa8';
      rrPath(ctx, 180, 160, 152, 38, 8);
      ctx.fill();
      ctx.fillStyle = white;
      ctx.fillRect(250, 160, 8, 38);
      ctx.fillStyle = '#1c5aa8';
      rrPath(ctx, 206, 136, 100, 14, 5);
      ctx.fill();
      ctx.fillStyle = white;
      ctx.beginPath();
      ctx.arc(184, 226, 8, 0, 6.2832);
      ctx.fill();
      ctx.beginPath();
      ctx.arc(328, 226, 8, 0, 6.2832);
      ctx.fill();
      for (const wx of [204, 308]) {
        ctx.fillStyle = white;
        ctx.beginPath();
        ctx.arc(wx, 250, 20, 0, 6.2832);
        ctx.fill();
        ctx.fillStyle = '#1c5aa8';
        ctx.beginPath();
        ctx.arc(wx, 250, 9, 0, 6.2832);
        ctx.fill();
      }
      ctx.fillStyle = white;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = `800 30px ${FONT_STACK}`;
      ctx.fillText('BUS STOP', cx, 322);
      // stop name
      ctx.fillStyle = '#173c74';
      ctx.font = `900 74px ${FONT_STACK}`;
      ctx.fillText('鎌倉高校前', cx, 452);
      ctx.fillStyle = '#4a5a70';
      ctx.font = `700 32px ${FONT_STACK}`;
      ctx.fillText('江ノ電バス  Enoden Bus', cx, 530);
      weatherEnamel(ctx, W, H, 71, 0.35, false, plate);
      return c;
    }
    case 'schoolRoute': {
      // Yellow diamond with black 通学路
      const S = 512;
      const c = createCanvas(S, S);
      const ctx = c.getContext('2d');
      ctx.lineJoin = 'round';
      const outer = (k) => diamondPath(k, 256, 256, 228);
      const g = ctx.createLinearGradient(0, 30, 0, 480);
      g.addColorStop(0, '#f8cc24');
      g.addColorStop(1, '#e4ab0e');
      ctx.fillStyle = g;
      ctx.strokeStyle = g;
      ctx.lineWidth = 30;
      outer(ctx);
      ctx.fill();
      ctx.stroke();
      ctx.strokeStyle = '#1a1814';
      ctx.lineWidth = 12;
      diamondPath(ctx, 256, 256, 182);
      ctx.stroke();
      ctx.fillStyle = '#1a1814';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = `900 84px ${FONT_STACK}`;
      ctx.fillText('通学路', 256, 260);
      weatherEnamel(ctx, S, S, 81, 0.3, false, outer);
      return c;
    }
    default:
      throw new Error(`makeSignTexture: unknown sign kind "${kind}"`);
  }
}

function makeSignTexture(kind) {
  const k = String(kind);
  const hit = _signCache.get(k);
  if (hit) return hit;
  const c = drawSign(k);
  const tex = canvasTexture(c, { srgb: true, repeat: false, name: `sign_${k}` });
  tex.userData = { kind: 'sign', sign: k, width: c.width, height: c.height };
  _signCache.set(k, tex);
  return tex;
}

// Flat label / sign plate (destination signs, number plates, vending machine fronts, shop signs).
function makeLabelTexture(text, opts = {}) {
  const o = Object.assign({ width: 512, height: 128, bg: '#fff', color: '#111', font: null, border: null }, opts || {});
  const key =
    'L|' + JSON.stringify([String(text), o.width, o.height, o.bg, o.color, o.font, o.border, o.radius, o.grime, o.pad]);
  const hit = _labelCache.get(key);
  if (hit) return hit;

  const w = Math.max(8, Math.round(o.width));
  const h = Math.max(8, Math.round(o.height));
  const c = createCanvas(w, h);
  const ctx = c.getContext('2d');
  const radius = o.radius != null ? o.radius : 0;

  if (o.bg) {
    ctx.fillStyle = o.bg;
    if (radius > 0) {
      rrPath(ctx, 0, 0, w, h, radius);
      ctx.fill();
    } else {
      ctx.fillRect(0, 0, w, h);
    }
  }
  if (o.border) {
    const b = typeof o.border === 'string' ? { color: o.border } : o.border;
    const bw = b.width != null ? b.width : Math.max(2, Math.round(Math.min(w, h) * 0.045));
    const inset = b.inset != null ? b.inset : bw;
    ctx.strokeStyle = b.color || '#111';
    ctx.lineWidth = bw;
    if (radius > 0) {
      rrPath(ctx, inset, inset, w - inset * 2, h - inset * 2, Math.max(0, radius - inset * 0.5));
      ctx.stroke();
    } else {
      ctx.strokeRect(inset, inset, w - inset * 2, h - inset * 2);
    }
  }
  const lines = String(text).split('\n');
  const font = o.font || `900 ${Math.max(10, Math.round(h * 0.54))}px ${FONT_STACK}`;
  const padX = o.pad != null ? o.pad : Math.max(10, w * 0.08);
  const fit = fitFont(ctx, font, lines, w - padX * 2, h * 0.84, 1.06);
  drawTextBlock(ctx, lines, w / 2, h / 2, fit.font, fit.px, o.color, 1.06, null);
  if (o.grime) addPaintDirt(ctx, w, h, o.grime, 2);

  const tex = canvasTexture(c, { srgb: true, repeat: false, name: 'label' });
  tex.userData = { kind: 'label', width: w, height: h, text: String(text) };
  _labelCache.set(key, tex);
  return tex;
}

// ---------------------------------------------------------------------------
// PUBLIC API
// ---------------------------------------------------------------------------

const _now = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());

/**
 * Build the full procedural texture library synchronously.
 * @returns {object} T — texture sets + makeTextTexture / makeSignTexture / makeLabelTexture
 */
export function createTextureLibrary() {
  const t0 = _now();
  const T = {};
  const timings = {};
  const step = (name, fn) => {
    const s = _now();
    T[name] = fn();
    timings[name] = Math.round(_now() - s);
  };
  const ta = _now();
  const asph = buildAsphaltAll();
  T.asphalt = asph.standard;
  T.asphaltWorn = asph.worn;
  T.asphaltPatch = asph.patch;
  const taMs = Math.round(_now() - ta);
  timings.asphalt = taMs;
  timings.asphaltWorn = 0;
  timings.asphaltPatch = 0;
  step('concrete', buildConcrete);
  step('stoneWall', buildStoneWall);
  step('ballast', buildBallast);
  step('sand', () => buildSand(false));
  step('sandWet', () => buildSand(true));
  step('roofTile', buildRoofTile);
  step('stucco', buildStucco);
  step('wood', buildWood);
  step('rustedMetal', buildRustedMetal);
  step('corrugated', buildCorrugated);
  step('trainCream', () => buildTrainPaint('cream'));
  step('trainGreen', () => buildTrainPaint('green'));
  step('paintedWhite', buildPaintedWhite);
  step('tactileYellow', () => buildTactile('dots'));
  // extra (not in contract, safe bonus): guidance-type tenji blocks with bars
  step('tactileBars', () => buildTactile('bars'));

  T.makeTextTexture = makeTextTexture;
  T.makeSignTexture = makeSignTexture;
  T.makeLabelTexture = makeLabelTexture;

  Object.defineProperty(T, 'generationMs', { value: Math.round(_now() - t0), enumerable: false });
  Object.defineProperty(T, 'timings', { value: timings, enumerable: false });
  return T;
}

/**
 * Dispose all textures held by a library (sets, cached helper textures) and clear helper caches.
 * @param {object} T
 */
export function disposeTextureLibrary(T) {
  const seen = new Set();
  const kill = (t) => {
    if (t && t.isTexture && !seen.has(t)) {
      seen.add(t);
      t.dispose();
    }
  };
  const fromSet = (v) => {
    if (!v || typeof v !== 'object') return;
    if (v.isTexture) {
      kill(v);
      return;
    }
    kill(v.map);
    kill(v.roughnessMap);
    kill(v.bumpMap);
    kill(v.normalMap);
    kill(v.aoMap);
    kill(v.emissiveMap);
  };
  if (T) {
    for (const k of Object.keys(T)) {
      const v = T[k];
      if (typeof v === 'function') continue;
      fromSet(v);
    }
  }
  for (const map of [_textCache, _signCache, _labelCache]) {
    for (const t of map.values()) kill(t);
    map.clear();
  }
}

export default createTextureLibrary;


