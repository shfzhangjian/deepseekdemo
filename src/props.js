// src/props.js — Kamakurakokomae No.1 crossing: props, crossing alarms/barriers,
// Enoden 2001F train, catenary, utility poles + wires, guard rails, signs, vehicles, small life.
// All meshes use plain three.js materials (no GLSL). Static props are layer 0 (voxelised by VXGI);
// animated objects (train, barrier arms, lamp lenses, moving cars, seagulls) are layer 1.
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import {
  WORLD, PALETTE, LAYER, slopeY, rampY, clamp, lerp, smoothstep, setLayerRecursive
} from './config.js';

// ---------------------------------------------------------------------------
// Timing / layout constants
// ---------------------------------------------------------------------------
const CYCLE = 28;              // seconds per train cycle
const T_WARN = 0.55;           // warning lamps on before barriers move
const T_MOVE = 3.0;            // barrier lowering / raising time
const T_DEACT = 9.6;           // cycle time at which the crossing reopens (train has cleared)
const TRAIN_SPEED = 7.8;       // m/s
const TRAIN_START_X = 37.5;    // leading-car centre at cycle time 0 (reaches crossing at ~4.95 s)
const TRAIN_PASS_T = 4.95;     // approx. cycle time when train front reaches x = 0
const TRAIN_EXIT_X = -88;
const TRAIN_WAIT_SPEED = (Math.abs(TRAIN_EXIT_X) - TRAIN_START_X) / (CYCLE - 16.2);
const CAR_LEN = 12.6;
const CAR_GAP = 0.32;
const CAR_W = 2.35;
const CAR_STEP = CAR_LEN + CAR_GAP; // 12.92
const TRACK_Z = WORLD.trackZ;
const RAIL_TOP = WORLD.railTopY;
const CONTACT_Y = 7.9;         // contact wire height (pantograph top)

const BARRIER_POS = [
  { x: 3.75, z: 3.55, key: 'NW' },
  { x: -3.75, z: 3.55, key: 'NE' },
  { x: 3.75, z: -3.55, key: 'SW' },
  { x: -3.75, z: -3.55, key: 'SE' }
];
// The NE signal sits at the deck corner just in front of the east retaining wall (wall face x≈-3.35),
// the other three at the nominal contract coordinates.
const SIGNAL_POS = [
  { x: 4.25, z: 3.25, key: 'NW' },
  { x: -3.68, z: 3.02, key: 'NE' },
  { x: 4.25, z: -3.25, key: 'SW' },
  { x: -4.25, z: -3.25, key: 'SE' }
];

const RED_ON = 9.0;
const RED_OFF = 0.14;
const HEAD_EM = 14.0;
const TAIL_EM = 5.0;

// ---------------------------------------------------------------------------
// Tiny math / scene helpers
// ---------------------------------------------------------------------------
function rng(seed) {
  let s = (seed >>> 0) || 1;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** Approximate walking-surface height used to plant props. */
function groundAt(x, z) {
  if (z >= WORLD.slopeStartZ) return slopeY(z);
  if (z >= -3.0) return WORLD.deckY;
  if (z >= WORLD.rampEndZ) return rampY(z);
  if (z >= WORLD.routeFarZ) return WORLD.routeY;
  return WORLD.sidewalkY;
}

const _e = new THREE.Euler();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
function mat4(x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1, order = 'XYZ') {
  _e.set(rx, ry, rz, order);
  _q.setFromEuler(_e);
  _p.set(x, y, z);
  _s.set(sx, sy, sz);
  return new THREE.Matrix4().compose(_p, _q, _s);
}

const geoCache = new Map();
function cached(key, make) {
  let g = geoCache.get(key);
  if (!g) { g = make(); geoCache.set(key, g); }
  return g;
}
const boxGeo = (w, h, d) => cached(`b:${w}:${h}:${d}`, () => new THREE.BoxGeometry(w, h, d));
const planeGeo = (w, h) => cached(`p:${w}:${h}`, () => new THREE.PlaneGeometry(w, h));
const cylGeo = (rt, rb, h, seg = 10, open = false) =>
  cached(`c:${rt}:${rb}:${h}:${seg}:${open}`, () => new THREE.CylinderGeometry(rt, rb, h, seg, 1, open));
const rboxGeo = (w, h, d, r = 0.1, seg = 2) =>
  cached(`r:${w}:${h}:${d}:${r}:${seg}`, () => new RoundedBoxGeometry(w, h, d, seg, r));
const sphereGeo = (r, ws = 12, hs = 8) =>
  cached(`s:${r}:${ws}:${hs}`, () => new THREE.SphereGeometry(r, ws, hs));

function addMesh(parent, geom, mat, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, opts = {}) {
  const m = new THREE.Mesh(geom, mat);
  m.position.set(x, y, z);
  m.rotation.set(rx, ry, rz);
  m.castShadow = opts.cast ?? true;
  m.receiveShadow = opts.receive ?? true;
  if (opts.name) m.name = opts.name;
  parent.add(m);
  return m;
}
const addBox = (parent, w, h, d, mat, x, y, z, rx = 0, ry = 0, rz = 0, opts = {}) =>
  addMesh(parent, boxGeo(w, h, d), mat, x, y, z, rx, ry, rz, opts);
const addCyl = (parent, rt, rb, h, seg, mat, x, y, z, rx = 0, ry = 0, rz = 0, opts = {}) =>
  addMesh(parent, cylGeo(rt, rb, h, seg), mat, x, y, z, rx, ry, rz, opts);
const addRBox = (parent, w, h, d, r, mat, x, y, z, rx = 0, ry = 0, rz = 0, opts = {}, seg = 2) =>
  addMesh(parent, rboxGeo(w, h, d, r, seg), mat, x, y, z, rx, ry, rz, opts);

/** Merge bucket: accumulates transformed indexed geometries, emits one mesh per material. */
class Bucket {
  constructor() { this.geoms = []; }
  add(geom, matrix) {
    const g = geom.clone();
    if (matrix) g.applyMatrix4(matrix);
    this.geoms.push(g);
    return this;
  }
  box(w, h, d, x, y, z, rx = 0, ry = 0, rz = 0) {
    return this.add(boxGeo(w, h, d), mat4(x, y, z, rx, ry, rz));
  }
  cyl(rt, rb, h, seg, x, y, z, rx = 0, ry = 0, rz = 0) {
    return this.add(cylGeo(rt, rb, h, seg), mat4(x, y, z, rx, ry, rz));
  }
  strut(a, b, r, seg = 6) { return this.add(strutGeo(a, b, r, seg)); }
  build(material, { cast = true, receive = true, layer = LAYER.STATIC, name = '' } = {}) {
    if (!this.geoms.length) return null;
    const merged = mergeGeometries(this.geoms, false);
    for (const g of this.geoms) g.dispose();
    this.geoms = [];
    if (!merged) { console.warn('[props] merge failed for', name); return null; }
    const m = new THREE.Mesh(merged, material);
    m.castShadow = cast;
    m.receiveShadow = receive;
    m.layers.set(layer);
    if (name) m.name = name;
    return m;
  }
}

/** Cylinder geometry spanning a → b. */
function strutGeo(a, b, r, seg = 6) {
  const dir = new THREE.Vector3().subVectors(b, a);
  const len = dir.length() || 1e-4;
  const g = new THREE.CylinderGeometry(r, r, len, seg, 1, false);
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize());
  const mid = new THREE.Vector3().addVectors(a, b).multiplyScalar(0.5);
  g.applyMatrix4(new THREE.Matrix4().compose(mid, q, new THREE.Vector3(1, 1, 1)));
  return g;
}

/** Points of a sagging wire between a and b (parabolic sag, optional lateral wind offset). */
function sagPoints(a, b, sag, n = 10, side = 0) {
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const s = 4 * t * (1 - t);
    pts.push(new THREE.Vector3(
      lerp(a.x, b.x, t) + side * s,
      lerp(a.y, b.y, t) - sag * s,
      lerp(a.z, b.z, t) + side * 0.35 * s
    ));
  }
  return pts;
}

function wireGeom(pts, radius, tubular = 20, radial = 4) {
  const curve = new THREE.CatmullRomCurve3(pts);
  return new THREE.TubeGeometry(curve, tubular, radius, radial, false);
}

// ---------------------------------------------------------------------------
// Canvas textures (procedural; no external assets)
// ---------------------------------------------------------------------------
function makeCanvas(w, h) {
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
}

function canvasTex(w, h, draw, { srgb = true, repeat = false } = {}) {
  const c = makeCanvas(w, h);
  if (!c) return null;
  const ctx = c.getContext('2d');
  draw(ctx, w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.anisotropy = 8;
  if (repeat) { t.wrapS = THREE.RepeatWrapping; t.wrapT = THREE.RepeatWrapping; }
  t.needsUpdate = true;
  return t;
}

const JP_FONT = '"Yu Gothic", "Yu Gothic UI", "Meiryo", "MS Gothic", "Microsoft YaHei", "Noto Sans JP", sans-serif';

function grime(ctx, w, h, seed = 1, alpha = 0.10) {
  const r = rng(seed);
  ctx.save();
  for (let i = 0; i < 70; i++) {
    const x = r() * w, y = r() * h, ww = 2 + r() * 18, hh = 6 + r() * 50;
    ctx.fillStyle = `rgba(${20 + r() * 30 | 0},${18 + r() * 24 | 0},${14 + r() * 20 | 0},${alpha * (0.3 + r() * 0.7)})`;
    ctx.fillRect(x, y, ww, hh);
  }
  ctx.restore();
}

/** Diagonal hazard stripes, seamless horizontally (period divides w) and vertically when slope*2*period|h. */
function drawHazard(ctx, w, h, period, c1, c2) {
  ctx.fillStyle = c1; ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = c2;
  const p2 = period * 2;
  const dy = Math.round(p2 * Math.max(1, Math.round(h / (p2 * 2))));
  for (let x = -p2 - dy - p2; x < w + p2 * 2; x += p2) {
    ctx.beginPath();
    ctx.moveTo(x, h); ctx.lineTo(x + dy, 0); ctx.lineTo(x + dy + period, 0); ctx.lineTo(x + period, h);
    ctx.closePath(); ctx.fill();
  }
}

function makeArmTexture() {
  return canvasTex(1024, 64, (ctx, w, h) => {
    const bands = 8;
    const bw = w / bands;
    for (let i = 0; i < bands; i++) {
      ctx.fillStyle = i % 2 === 0 ? '#f0ae1a' : '#191714';
      ctx.fillRect(i * bw, 0, bw + 1, h);
    }
    // tip warning red block
    ctx.fillStyle = '#d42a18'; ctx.fillRect(w - 30, 0, 30, h);
    ctx.fillStyle = '#f4f1e6'; ctx.fillRect(w - 42, 0, 12, h);
    // weathering / dirt gradient and scratches
    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, 'rgba(255,255,255,0.10)');
    g.addColorStop(0.45, 'rgba(0,0,0,0)');
    g.addColorStop(1, 'rgba(0,0,0,0.28)');
    ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
    const r = rng(77);
    for (let i = 0; i < 40; i++) {
      ctx.fillStyle = `rgba(40,30,20,${0.10 + r() * 0.2})`;
      ctx.fillRect(r() * w, r() * h, 2 + r() * 26, 1 + r() * 3);
    }
  }, { repeat: false });
}

function makeCrossbuckTexture() {
  return canvasTex(512, 128, (ctx, w, h) => {
    ctx.fillStyle = '#f2b21b'; ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#161513';
    for (let x = -128; x < w + 128; x += 128) {
      ctx.beginPath();
      ctx.moveTo(x, h); ctx.lineTo(x + 64, 0); ctx.lineTo(x + 128, 0); ctx.lineTo(x + 64, h);
      ctx.closePath(); ctx.fill();
    }
    // edge bevel shading
    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, 'rgba(255,255,255,0.18)');
    g.addColorStop(0.3, 'rgba(0,0,0,0)');
    g.addColorStop(1, 'rgba(0,0,0,0.30)');
    ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
    grime(ctx, w, h, 21, 0.12);
  }, { repeat: false });
}

function makeInteriorWindowTexture() {
  // Warm train interior seen through dark teal side glass.
  return canvasTex(256, 256, (ctx, w, h) => {
    const bg = ctx.createLinearGradient(0, 0, 0, h);
    bg.addColorStop(0, '#102a31'); bg.addColorStop(0.5, '#0d2229'); bg.addColorStop(1, '#0a181d');
    ctx.fillStyle = bg; ctx.fillRect(0, 0, w, h);
    // ceiling glow
    const cg = ctx.createLinearGradient(0, 0, 0, 70);
    cg.addColorStop(0, 'rgba(255,225,170,0.85)'); cg.addColorStop(1, 'rgba(255,220,160,0)');
    ctx.fillStyle = cg; ctx.fillRect(0, 0, w, 80);
    // ceiling light strips
    for (const x of [40, 136, 214]) {
      ctx.fillStyle = 'rgba(255,240,205,0.95)';
      ctx.fillRect(x - 16, 10, 44, 9);
    }
    // hanging straps
    ctx.strokeStyle = 'rgba(235,225,200,0.55)'; ctx.lineWidth = 3;
    for (let i = 0; i < 7; i++) {
      const x = 22 + i * 36;
      ctx.beginPath(); ctx.moveTo(x, 22); ctx.lineTo(x, 52); ctx.stroke();
      ctx.beginPath(); ctx.arc(x, 62, 9, 0, Math.PI * 2); ctx.stroke();
    }
    // seat backs (lower third)
    ctx.fillStyle = 'rgba(84,110,92,0.85)';
    for (let i = 0; i < 4; i++) ctx.fillRect(8 + i * 64, 168, 52, 88);
    ctx.fillStyle = 'rgba(150,130,96,0.75)';
    for (let i = 0; i < 4; i++) ctx.fillRect(8 + i * 64, 160, 52, 16);
    // passenger silhouettes
    ctx.fillStyle = 'rgba(12,20,26,0.88)';
    ctx.beginPath(); ctx.arc(82, 132, 20, 0, Math.PI * 2); ctx.fill();
    ctx.fillRect(54, 150, 56, 70);
    ctx.beginPath(); ctx.arc(190, 140, 17, 0, Math.PI * 2); ctx.fill();
    ctx.fillRect(166, 156, 48, 64);
    // glass reflections (diagonal sheen)
    const sg = ctx.createLinearGradient(0, 0, w, h);
    sg.addColorStop(0.25, 'rgba(140,200,220,0)');
    sg.addColorStop(0.42, 'rgba(160,215,235,0.22)');
    sg.addColorStop(0.52, 'rgba(160,215,235,0.04)');
    sg.addColorStop(0.68, 'rgba(160,215,235,0.14)');
    sg.addColorStop(0.8, 'rgba(140,200,220,0)');
    ctx.fillStyle = sg; ctx.fillRect(0, 0, w, h);
  });
}

function makeVendingTexture(variant) {
  const r = rng(variant === 0 ? 11 : 47);
  const palette = variant === 0
    ? ['#e23a2e', '#f4f1ea', '#2b6fc4', '#f0b429', '#3c9a5f', '#f4f1ea', '#d6336c', '#1d3557', '#ffd166', '#06a77d']
    : ['#1f6fd1', '#f7f7f2', '#e63946', '#ffb703', '#2a9d8f', '#f1faee', '#457b9d', '#e76f51', '#8ecae6', '#ffffff'];
  return canvasTex(256, 512, (ctx, w, h) => {
    // cabinet body colour
    ctx.fillStyle = variant === 0 ? '#e9e6df' : '#eef1f4'; ctx.fillRect(0, 0, w, h);
    // header band
    ctx.fillStyle = variant === 0 ? '#c8281e' : '#1b5fb8'; ctx.fillRect(0, 0, w, 58);
    ctx.fillStyle = '#ffffff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.font = `900 30px ${JP_FONT}`;
    ctx.fillText(variant === 0 ? 'つめた〜い' : 'あったか〜い', w / 2, 30);
    // lit display window
    const dw = w - 28, dh = 300, dx = 14, dy = 70;
    const g = ctx.createLinearGradient(0, dy, 0, dy + dh);
    g.addColorStop(0, '#fbfdff'); g.addColorStop(1, '#dfe9ef');
    ctx.fillStyle = g; ctx.fillRect(dx, dy, dw, dh);
    // shelves with cans / bottles
    const rows = 4;
    for (let row = 0; row < rows; row++) {
      const sy = dy + 12 + row * 72;
      ctx.fillStyle = '#b9c6ce'; ctx.fillRect(dx + 4, sy + 54, dw - 8, 5);
      const cols = 7;
      for (let c = 0; c < cols; c++) {
        const cx = dx + 12 + c * ((dw - 24) / cols);
        const cw = (dw - 24) / cols - 6;
        const col = palette[(r() * palette.length) | 0];
        const isBottle = r() > 0.55;
        ctx.fillStyle = col;
        if (isBottle) {
          ctx.fillRect(cx, sy + 10, cw, 44);
          ctx.fillRect(cx + cw * 0.3, sy, cw * 0.4, 12);
          ctx.fillStyle = 'rgba(255,255,255,0.55)'; ctx.fillRect(cx + 2, sy + 16, cw * 0.25, 34);
        } else {
          ctx.fillRect(cx, sy + 14, cw, 40);
          ctx.fillStyle = 'rgba(255,255,255,0.65)'; ctx.fillRect(cx + 1, sy + 22, cw - 2, 12);
        }
        ctx.fillStyle = '#f4f4f4'; ctx.fillRect(cx, sy + 59, cw, 9);
        ctx.fillStyle = (row + c) % 3 === 0 ? '#e03131' : '#2f6fd0';
        ctx.fillRect(cx + 2, sy + 61, cw - 4, 5);
      }
    }
    // glass sheen
    ctx.fillStyle = 'rgba(255,255,255,0.18)';
    ctx.beginPath(); ctx.moveTo(dx + 20, dy); ctx.lineTo(dx + 80, dy); ctx.lineTo(dx + 20, dy + dh); ctx.lineTo(dx - 40 + 30, dy + dh); ctx.closePath(); ctx.fill();
    // lower panel: coin slot, display, pickup flap
    ctx.fillStyle = variant === 0 ? '#d9d5cc' : '#dde3e8'; ctx.fillRect(0, 380, w, 132);
    ctx.fillStyle = '#2b2f33'; ctx.fillRect(28, 396, 120, 34);
    ctx.fillStyle = '#ff5a36'; ctx.font = `700 20px ${JP_FONT}`; ctx.fillText('130', 88, 414);
    ctx.fillStyle = '#3a3f44'; ctx.fillRect(168, 392, 58, 46);
    ctx.fillStyle = '#f2b21b'; ctx.fillRect(180, 400, 34, 8);
    ctx.fillStyle = '#23272b'; ctx.fillRect(28, 452, w - 56, 44);
    ctx.fillStyle = '#8d979e'; ctx.fillRect(40, 462, w - 80, 6);
    ctx.fillStyle = variant === 0 ? '#c8281e' : '#1b5fb8'; ctx.fillRect(0, 500, w, 12);
    grime(ctx, w, h, 5 + variant, 0.06);
  });
}

function makeArrowTexture() {
  return canvasTex(128, 128, (ctx, w, h) => {
    ctx.fillStyle = '#0a0a0a'; ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#ffd27a';
    // arrow pointing +u (right)
    ctx.beginPath();
    ctx.moveTo(18, 46); ctx.lineTo(70, 46); ctx.lineTo(70, 22); ctx.lineTo(112, 64);
    ctx.lineTo(70, 106); ctx.lineTo(70, 82); ctx.lineTo(18, 82); ctx.closePath();
    ctx.fill();
    // lens grid dots
    ctx.fillStyle = 'rgba(0,0,0,0.35)';
    for (let y = 8; y < h; y += 12) for (let x = 8; x < w; x += 12) ctx.fillRect(x - 1, y - 1, 2, 2);
  });
}

function makeGuideSignTexture() {
  return canvasTex(512, 256, (ctx, w, h) => {
    ctx.fillStyle = '#1657b8'; ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = '#f4f6f8'; ctx.lineWidth = 8; ctx.strokeRect(10, 10, w - 20, h - 20);
    ctx.fillStyle = '#ffffff'; ctx.textBaseline = 'middle';
    ctx.font = `900 62px ${JP_FONT}`;
    ctx.textAlign = 'left';
    ctx.fillText('江ノ島', 96, 78); ctx.fillText('鎌倉', 96, 178);
    ctx.font = `700 30px ${JP_FONT}`;
    ctx.fillText('Enoshima', 290, 88); ctx.fillText('Kamakura', 290, 188);
    // up arrow (left) and right arrow
    ctx.lineWidth = 12; ctx.strokeStyle = '#fff'; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(52, 110); ctx.lineTo(52, 46); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(34, 64); ctx.lineTo(52, 44); ctx.lineTo(70, 64); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(30, 178); ctx.lineTo(76, 178); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(60, 160); ctx.lineTo(80, 178); ctx.lineTo(60, 196); ctx.stroke();
    grime(ctx, w, h, 9, 0.07);
  });
}

function makePosterTexture() {
  return canvasTex(512, 320, (ctx, w, h) => {
    ctx.fillStyle = '#d8d2c2'; ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = '#6d5a3f'; ctx.lineWidth = 14; ctx.strokeRect(7, 7, w - 14, h - 14);
    const cards = [
      { x: 26, y: 26, w: 140, h: 180, bg: '#f6f1e2', title: '踏切注意', tc: '#c0201a', sub: '安全第一' },
      { x: 180, y: 26, w: 140, h: 180, bg: '#fdf6d8', title: '海開き', tc: '#14539a', sub: '7月1日' },
      { x: 334, y: 26, w: 152, h: 180, bg: '#eaf3ee', title: 'ごみ持ち帰り', tc: '#1f6b4f', sub: '鎌倉市' },
      { x: 26, y: 218, w: 290, h: 76, bg: '#ffffff', title: '江ノ電 鎌倉高校前', tc: '#1f6b4f', sub: '撮影マナーを守りましょう' },
      { x: 334, y: 218, w: 152, h: 76, bg: '#fbe9e7', title: '津波避難', tc: '#b3261e', sub: '高台へ' }
    ];
    for (const c of cards) {
      ctx.fillStyle = c.bg; ctx.fillRect(c.x, c.y, c.w, c.h);
      ctx.strokeStyle = 'rgba(0,0,0,0.25)'; ctx.lineWidth = 2; ctx.strokeRect(c.x, c.y, c.w, c.h);
      ctx.fillStyle = c.tc; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      const big = c.h > 100;
      ctx.font = `900 ${big ? 24 : 20}px ${JP_FONT}`;
      ctx.fillText(c.title, c.x + c.w / 2, c.y + c.h * (big ? 0.32 : 0.36));
      ctx.font = `700 ${big ? 18 : 14}px ${JP_FONT}`;
      ctx.fillStyle = '#3a3a3a';
      ctx.fillText(c.sub, c.x + c.w / 2, c.y + c.h * (big ? 0.56 : 0.72));
      if (big) { ctx.fillStyle = c.tc; ctx.globalAlpha = 0.25; ctx.fillRect(c.x + 14, c.y + c.h * 0.72, c.w - 28, 18); ctx.globalAlpha = 1; }
    }
    grime(ctx, w, h, 31, 0.10);
  });
}

// ---------------------------------------------------------------------------
// Label / sign helpers (delegate to textures.js when available, else fallback)
// ---------------------------------------------------------------------------
function makeLabel(text, opts = {}) {
  const { T, ...rest } = opts;
  if (T && typeof T.makeLabelTexture === 'function') {
    try {
      const t = T.makeLabelTexture(text, rest);
      if (t) return t;
    } catch (e) { /* fall through */ }
  }
  const { width = 512, height = 128, bg = '#fff', color = '#111', font = null, border = null } = opts;
  return canvasTex(width, height, (ctx, w, h) => {
    if (bg) { ctx.fillStyle = bg; ctx.fillRect(0, 0, w, h); } else ctx.clearRect(0, 0, w, h);
    if (border) {
      ctx.strokeStyle = border; ctx.lineWidth = Math.max(4, h * 0.06);
      ctx.strokeRect(ctx.lineWidth / 2, ctx.lineWidth / 2, w - ctx.lineWidth, h - ctx.lineWidth);
    }
    ctx.fillStyle = color; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    let fs = Math.floor(h * 0.62);
    const setF = () => { ctx.font = font || `900 ${fs}px ${JP_FONT}`; };
    setF();
    while (ctx.measureText(text).width > w * 0.9 && fs > 8) { fs -= 3; setF(); }
    ctx.fillText(text, w / 2, h / 2 + h * 0.02);
  });
}

function fallbackSign(kind) {
  switch (kind) {
    case 'stop':
      return canvasTex(512, 512, (ctx, w, h) => {
        ctx.clearRect(0, 0, w, h);
        ctx.fillStyle = '#f4f2ec';
        ctx.beginPath(); ctx.moveTo(8, 24); ctx.lineTo(w - 8, 24); ctx.lineTo(w / 2, h - 10); ctx.closePath(); ctx.fill();
        ctx.fillStyle = '#d4231b';
        ctx.beginPath(); ctx.moveTo(46, 48); ctx.lineTo(w - 46, 48); ctx.lineTo(w / 2, h - 58); ctx.closePath(); ctx.fill();
        ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.font = `900 118px ${JP_FONT}`; ctx.fillText('止まれ', w / 2, 180);
        ctx.font = `700 40px ${JP_FONT}`; ctx.fillText('STOP', w / 2, 268);
      });
    case 'crosswalk':
      return canvasTex(512, 512, (ctx, w, h) => {
        ctx.fillStyle = '#f2f2ee'; ctx.fillRect(0, 0, w, h);
        ctx.fillStyle = '#1c5fb8'; ctx.fillRect(18, 18, w - 36, h - 36);
        ctx.fillStyle = '#fff';
        ctx.beginPath(); ctx.moveTo(w / 2, 50); ctx.lineTo(w - 70, h - 70); ctx.lineTo(70, h - 70); ctx.closePath(); ctx.fill();
        ctx.fillStyle = '#1c1c1c';
        ctx.beginPath(); ctx.arc(w / 2, 190, 26, 0, Math.PI * 2); ctx.fill();
        ctx.lineWidth = 20; ctx.strokeStyle = '#1c1c1c'; ctx.lineCap = 'round';
        ctx.beginPath(); ctx.moveTo(w / 2, 226); ctx.lineTo(w / 2 - 10, 318); ctx.lineTo(w / 2 - 58, 392); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(w / 2 - 6, 318); ctx.lineTo(w / 2 + 46, 392); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(w / 2 - 40, 262); ctx.lineTo(w / 2 + 44, 250); ctx.stroke();
        ctx.fillStyle = '#1c1c1c';
        for (let i = 0; i < 5; i++) ctx.fillRect(110 + i * 64, h - 96, 40, 26);
      });
    case 'noparking':
      return canvasTex(512, 512, (ctx, w, h) => {
        ctx.clearRect(0, 0, w, h);
        ctx.fillStyle = '#d4231b'; ctx.beginPath(); ctx.arc(w / 2, h / 2, 250, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#1c5fb8'; ctx.beginPath(); ctx.arc(w / 2, h / 2, 190, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = '#d4231b'; ctx.lineWidth = 46; ctx.lineCap = 'butt';
        ctx.beginPath(); ctx.moveTo(132, 132); ctx.lineTo(w - 132, h - 132); ctx.stroke();
      });
    case 'speed30':
      return canvasTex(512, 512, (ctx, w, h) => {
        ctx.clearRect(0, 0, w, h);
        ctx.fillStyle = '#f4f2ec'; ctx.beginPath(); ctx.arc(w / 2, h / 2, 250, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = '#d4231b'; ctx.lineWidth = 46; ctx.beginPath(); ctx.arc(w / 2, h / 2, 222, 0, Math.PI * 2); ctx.stroke();
        ctx.fillStyle = '#1b4fa0'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.font = `900 210px Arial, sans-serif`; ctx.fillText('30', w / 2, h / 2 + 14);
      });
    case 'schoolRoute':
      return canvasTex(512, 512, (ctx, w, h) => {
        ctx.clearRect(0, 0, w, h);
        ctx.fillStyle = '#f2b21b';
        ctx.beginPath(); ctx.moveTo(w / 2, 16); ctx.lineTo(w - 16, h / 2); ctx.lineTo(w / 2, h - 16); ctx.lineTo(16, h / 2); ctx.closePath(); ctx.fill();
        ctx.strokeStyle = '#1a1a1a'; ctx.lineWidth = 12; ctx.stroke();
        ctx.fillStyle = '#1a1a1a'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.font = `900 112px ${JP_FONT}`; ctx.fillText('通学路', w / 2, h / 2);
      });
    case 'busStop':
      return canvasTex(256, 512, (ctx, w, h) => {
        ctx.fillStyle = '#f3f1ea'; ctx.fillRect(0, 0, w, h);
        ctx.fillStyle = '#1f6b9a'; ctx.fillRect(0, 0, w, 120);
        ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.font = `900 74px ${JP_FONT}`; ctx.fillText('バス', w / 2, 44);
        ctx.font = `700 40px ${JP_FONT}`; ctx.fillText('のりば', w / 2, 96);
        ctx.fillStyle = '#222'; ctx.font = `700 40px ${JP_FONT}`;
        ctx.fillText('鎌倉高校前', w / 2, 190);
        ctx.font = `700 34px ${JP_FONT}`; ctx.fillStyle = '#555';
        ctx.fillText('江ノ電バス', w / 2, 260); ctx.fillText('藤沢駅', w / 2, 320);
        ctx.fillStyle = '#1f6b9a'; ctx.fillRect(40, 380, w - 80, 10);
      });
    case 'crossingName':
      return canvasTex(512, 160, (ctx, w, h) => {
        ctx.fillStyle = '#f2f0e8'; ctx.fillRect(0, 0, w, h);
        ctx.strokeStyle = '#222'; ctx.lineWidth = 6; ctx.strokeRect(6, 6, w - 12, h - 12);
        ctx.fillStyle = '#111'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.font = `900 72px ${JP_FONT}`; ctx.fillText('鎌倉高校前1号踏切', w / 2, h / 2 + 4);
      });
    case 'direction':
      return makeArrowTexture();
    case 'station':
      return canvasTex(512, 160, (ctx, w, h) => {
        ctx.fillStyle = '#f4f2ea'; ctx.fillRect(0, 0, w, h);
        ctx.fillStyle = '#123a6b'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.font = `900 66px ${JP_FONT}`; ctx.fillText('鎌倉高校前', w / 2, 62);
        ctx.font = `700 34px ${JP_FONT}`; ctx.fillText('Kamakura-koko-mae', w / 2, 122);
      });
    default:
      return makeLabel(kind, { bg: '#eee', color: '#222' });
  }
}

function makeSign(kind, T) {
  if (T && typeof T.makeSignTexture === 'function') {
    try {
      const t = T.makeSignTexture(kind);
      if (t) return t;
    } catch (e) { /* fall through */ }
  }
  return fallbackSign(kind);
}

// ---------------------------------------------------------------------------
// Materials
// ---------------------------------------------------------------------------
function createMaterials(T) {
  const set = (k) => (T && T[k]) || null;
  const std = (o) => new THREE.MeshStandardMaterial(o);
  const phy = (o) => new THREE.MeshPhysicalMaterial(o);

  const paint = (hex, ts, extra = {}) => phy({
    color: ts && ts.map ? 0xffffff : hex,
    map: ts && ts.map ? ts.map : null,
    metalness: 0.06, roughness: 0.28, clearcoat: 0.6, clearcoatRoughness: 0.1, envMapIntensity: 1.3,
    ...extra
  });

  const concreteSet = set('concrete');
  const rustSet = set('rustedMetal');
  const whiteSet = set('paintedWhite');

  const M = {
    // --- metals & paint ---
    steelDark: std({ color: 0x44474b, metalness: 0.85, roughness: 0.42, envMapIntensity: 1.2 }),
    steelGalv: std({ color: 0x9fa5a6, metalness: 0.85, roughness: 0.36, envMapIntensity: 1.3 }),
    steelBlack: std({ color: 0x1c1d20, metalness: 0.65, roughness: 0.48, envMapIntensity: 1.1 }),
    steelBlackDS: std({ color: 0x1c1d20, metalness: 0.65, roughness: 0.48, envMapIntensity: 1.1, side: THREE.DoubleSide }),
    chrome: std({ color: 0xdfe3e6, metalness: 1.0, roughness: 0.12, envMapIntensity: 1.6 }),
    paintWhite: std({ color: 0xdedbd0, metalness: 0.35, roughness: 0.46, envMapIntensity: 1.1, map: whiteSet && whiteSet.map ? whiteSet.map : null }),
    paintWhiteClean: std({ color: 0xe8e6dd, metalness: 0.25, roughness: 0.45, envMapIntensity: 1.0 }),
    paintYellow: std({ color: PALETTE.warningYellow, metalness: 0.2, roughness: 0.48, envMapIntensity: 0.9 }),
    paintBlack: std({ color: 0x151515, metalness: 0.3, roughness: 0.5 }),
    concrete: std({ color: concreteSet && concreteSet.map ? 0xffffff : 0x9b968c, map: concreteSet && concreteSet.map ? concreteSet.map : null, roughness: 0.93, metalness: 0.0 }),
    concreteDark: std({ color: 0x7f7b74, roughness: 0.92, metalness: 0.0 }),
    stoneBase: std({ color: 0x8a8880, roughness: 0.95 }),
    rust: std({ color: 0x8a4a26, metalness: 0.45, roughness: 0.82, map: rustSet && rustSet.map ? rustSet.map : null }),
    rustDark: std({ color: 0x5e3520, metalness: 0.4, roughness: 0.86 }),
    wireDark: std({ color: 0x161719, metalness: 0.25, roughness: 0.62, envMapIntensity: 0.9 }),
    wireCatenary: std({ color: 0x2a2b2e, metalness: 0.78, roughness: 0.4, envMapIntensity: 1.2 }),
    insulator: std({ color: 0xe6e3da, roughness: 0.32, metalness: 0.05, envMapIntensity: 1.0 }),
    insulatorGrey: std({ color: 0xb7b4ac, roughness: 0.4, metalness: 0.05 }),
    plasticDark: std({ color: 0x232528, roughness: 0.62, metalness: 0.08 }),
    plasticGrey: std({ color: 0x8d9195, roughness: 0.55, metalness: 0.12 }),
    rubber: std({ color: 0x141414, roughness: 0.88, metalness: 0.0 }),
    orange: std({ color: 0xef6a1a, roughness: 0.42, metalness: 0.2, envMapIntensity: 1.0 }),
    white: std({ color: 0xf0efe8, roughness: 0.5, metalness: 0.05 }),
    redPlastic: std({ color: 0xc8231b, roughness: 0.45, metalness: 0.1 }),
    bluePlastic: std({ color: 0x1d5fb5, roughness: 0.45, metalness: 0.1 }),
    greenPaint: std({ color: 0x2c5c46, roughness: 0.55, metalness: 0.1 }),
    creamSign: std({ color: 0xe9e4d2, roughness: 0.6, metalness: 0.05 }),
    wood: std({ color: 0x7a5a3a, roughness: 0.85, metalness: 0.0 }),
    woodDark: std({ color: 0x4d3826, roughness: 0.85, metalness: 0.0 }),
    soil: std({ color: 0x3a2c20, roughness: 0.95 }),
    leaf: std({ color: 0x2f6b34, roughness: 0.75, metalness: 0.0 }),
    leafLight: std({ color: 0x4f8f45, roughness: 0.75, metalness: 0.0 }),
    leafPalm: std({ color: 0x3f7a3c, roughness: 0.7, metalness: 0.0, side: THREE.DoubleSide }),
    trunk: std({ color: 0x6b5a45, roughness: 0.9 }),

    // --- glass ---
    glassDark: phy({ color: 0x0d1a22, metalness: 0.0, roughness: 0.05, envMapIntensity: 2.0, clearcoat: 1.0, clearcoatRoughness: 0.03 }),
    glassCar: phy({ color: 0x0c161c, metalness: 0.1, roughness: 0.05, envMapIntensity: 2.2, clearcoat: 1.0, clearcoatRoughness: 0.03 }),
    glassTrain: phy({ color: 0x14343d, metalness: 0.0, roughness: 0.04, envMapIntensity: 2.3, clearcoat: 1.0, clearcoatRoughness: 0.03, transparent: true, opacity: 0.38, depthWrite: false, side: THREE.DoubleSide }),
    mirror: std({ color: 0xe8eef2, metalness: 1.0, roughness: 0.03, envMapIntensity: 1.7 }),

    // --- train paint ---
    trainCream: paint(PALETTE.enodenCream, set('trainCream')),
    trainGreen: paint(PALETTE.enodenGreen, set('trainGreen'), { roughness: 0.26 }),
    trainGreenDeep: paint(PALETTE.enodenDeepGreen, null, { roughness: 0.32, clearcoat: 0.5 }),
    trainStripe: paint(PALETTE.enodenStripe, null, { roughness: 0.3 }),
    trainRoof: std({ color: 0xc9c3b4, roughness: 0.62, metalness: 0.1 }),
    trainRoofGrey: std({ color: 0x9ea3a4, roughness: 0.55, metalness: 0.35 }),
    trainUnder: std({ color: 0x33373a, roughness: 0.7, metalness: 0.45 }),
    trainWheel: std({ color: 0x6a6d70, metalness: 0.92, roughness: 0.28, envMapIntensity: 1.4 }),
    trainWheelHub: std({ color: 0x3b3e41, metalness: 0.8, roughness: 0.45 }),
    trainSeat: std({ color: 0x7a8a6a, roughness: 0.85 }),
    trainSeatTop: std({ color: 0xb8a27a, roughness: 0.85 }),
    trainPole: std({ color: 0xd8d2c2, metalness: 0.5, roughness: 0.35 }),
    cabDark: std({ color: 0x2c2a28, roughness: 0.85, metalness: 0.05, side: THREE.BackSide }),
    driverNavy: std({ color: 0x1b2433, roughness: 0.8 }),
    driverWhite: std({ color: 0xd9d9d2, roughness: 0.8 }),
    skin: std({ color: 0xc89a7a, roughness: 0.8 }),

    // --- vegetation / life ---
    clothNavy: std({ color: 0x27324a, roughness: 0.85 }),
    clothWhite: std({ color: 0xe6e2d8, roughness: 0.85 }),
    clothBeige: std({ color: 0xc9b28c, roughness: 0.85 }),
    clothRed: std({ color: 0xa23a32, roughness: 0.85 }),
    clothDenim: std({ color: 0x3d5674, roughness: 0.85 }),
    gull: std({ color: 0xf4f4f0, roughness: 0.8, metalness: 0.0, emissive: 0x333333, emissiveIntensity: 0.25 }),
    gullTip: std({ color: 0x3a3d42, roughness: 0.8 })
  };

  // --- generated textures & their materials ---
  const hazardTex = canvasTex(256, 256, (ctx, w, h) => {
    drawHazard(ctx, w, h, 32, '#f0ae1a', '#171614');
    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, 'rgba(255,255,255,0.10)'); g.addColorStop(0.5, 'rgba(0,0,0,0)'); g.addColorStop(1, 'rgba(0,0,0,0.30)');
    ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
    grime(ctx, w, h, 13, 0.10);
  }, { repeat: true });
  const armTex = makeArmTexture();
  const crossbuckTex = makeCrossbuckTexture();
  const interiorTex = makeInteriorWindowTexture();
  const vendTexA = makeVendingTexture(0);
  const vendTexB = makeVendingTexture(1);
  const arrowTex = makeArrowTexture();
  const guideTex = makeGuideSignTexture();
  const posterTex = makePosterTexture();

  M.hazard = std({ map: hazardTex, color: 0xffffff, metalness: 0.25, roughness: 0.5, envMapIntensity: 0.9 });
  M.arm = std({ map: armTex, color: 0xffffff, metalness: 0.25, roughness: 0.45, envMapIntensity: 1.0 });
  M.crossbuck = std({ map: crossbuckTex, color: 0xffffff, metalness: 0.25, roughness: 0.45, envMapIntensity: 1.0 });
  M.crossbuckBack = std({ color: 0x8c9094, metalness: 0.7, roughness: 0.45 });
  M.poleSleeve = std({ map: hazardTex, color: 0xffffff, metalness: 0.2, roughness: 0.55 });
  M.interiorGlass = phy({
    map: interiorTex, emissiveMap: interiorTex, emissive: 0xffffff, emissiveIntensity: 0.6,
    color: 0xffffff, metalness: 0.15, roughness: 0.06, clearcoat: 1.0, clearcoatRoughness: 0.04, envMapIntensity: 2.0
  });
  M.arrow = std({ map: arrowTex, emissiveMap: arrowTex, emissive: 0xffc46a, emissiveIntensity: 0.06, color: 0x1a1a1a, roughness: 0.3, metalness: 0.1 });
  M.guide = std({ map: guideTex, color: 0xffffff, roughness: 0.45, metalness: 0.15, envMapIntensity: 1.0 });
  M.poster = std({ map: posterTex, color: 0xffffff, roughness: 0.7, metalness: 0.0 });
  M.vendA = std({ map: vendTexA, emissiveMap: vendTexA, emissive: 0xffffff, emissiveIntensity: 1.35, color: 0xffffff, roughness: 0.35, metalness: 0.1 });
  M.vendB = std({ map: vendTexB, emissiveMap: vendTexB, emissive: 0xffffff, emissiveIntensity: 1.35, color: 0xffffff, roughness: 0.35, metalness: 0.1 });

  // --- emissive lamps (animated materials kept on M) ---
  M.redLampA = std({ color: 0x3a0503, emissive: 0xff2410, emissiveIntensity: RED_OFF, roughness: 0.3, metalness: 0.0 });
  M.redLampB = std({ color: 0x3a0503, emissive: 0xff2410, emissiveIntensity: RED_OFF, roughness: 0.3, metalness: 0.0 });
  M.headLens = std({ color: 0x3a382c, emissive: 0xfff0cf, emissiveIntensity: HEAD_EM, roughness: 0.18, metalness: 0.0 });
  M.tailLens = std({ color: 0x3a0806, emissive: 0xff1a0c, emissiveIntensity: TAIL_EM, roughness: 0.25, metalness: 0.0 });
  M.ceilingStrip = std({ color: 0x3a362c, emissive: 0xffe3b4, emissiveIntensity: 2.6, roughness: 0.4 });
  M.instrument = std({ color: 0x0c0c0c, emissive: 0xffb45a, emissiveIntensity: 1.6, roughness: 0.4 });
  M.streetLamp = std({ color: 0x3a382e, emissive: 0xffd6a0, emissiveIntensity: 2.4, roughness: 0.35 });
  M.carHead = std({ color: 0x3a382c, emissive: 0xfff1d4, emissiveIntensity: 7.0, roughness: 0.2 });
  M.carTail = std({ color: 0x3a0806, emissive: 0xff1a0c, emissiveIntensity: 3.2, roughness: 0.25 });
  M.carAmber = std({ color: 0x3a2606, emissive: 0xff9a1e, emissiveIntensity: 1.2, roughness: 0.3 });
  M.vendGlow = std({ color: 0x2a2a2a, emissive: 0xdcecff, emissiveIntensity: 1.2, roughness: 0.4 });

  return M;
}

// ---------------------------------------------------------------------------
// 1. Crossing barriers (4 units)
// ---------------------------------------------------------------------------
function buildBarriers(M) {
  const barriers = [];

  // Arm textures: main section uses u ∈ [0, 0.78], tapered tip uses u ∈ [0.78, 1.0] (last band + red tip).
  const mainGeo = cached('armMain', () => {
    const g = new THREE.BoxGeometry(3.5, 0.17, 0.058);
    const uv = g.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setX(i, uv.getX(i) * 0.78);
    return g;
  });
  const tipGeo = cached('armTip', () => {
    const g = new THREE.BoxGeometry(0.5, 0.128, 0.05);
    const uv = g.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setX(i, 0.78 + uv.getX(i) * 0.22);
    return g;
  });

  const PIVOT_Y = 1.17;

  for (const bp of BARRIER_POS) {
    const baseY = groundAt(bp.x, bp.z);
    const root = new THREE.Group();
    root.name = `barrier-${bp.key}`;
    root.position.set(bp.x, baseY, bp.z);
    root.rotation.y = bp.x > 0 ? Math.PI : 0; // local +X → road centre

    // concrete footing + hazard-striped cabinet
    addBox(root, 0.64, 0.26, 0.68, M.concreteDark, 0, -0.06, 0);
    addBox(root, 0.45, 0.90, 0.50, M.hazard, 0, 0.40, 0);
    addBox(root, 0.50, 0.05, 0.55, M.steelBlack, 0, 0.875, 0);
    // cabinet door seam + latch + small label
    addBox(root, 0.012, 0.78, 0.012, M.steelBlack, 0.12, 0.40, 0.253);
    addBox(root, 0.05, 0.10, 0.02, M.chrome, 0.06, 0.42, 0.26);
    addBox(root, 0.004, 0.80, 0.004, M.steelBlack, 0, 0.40, -0.253);
    // pivot housing + axle
    addBox(root, 0.30, 0.36, 0.36, M.steelDark, 0, 1.07, 0);
    addBox(root, 0.36, 0.05, 0.42, M.steelDark, 0, 1.25, 0);
    addCyl(root, 0.055, 0.055, 0.62, 10, M.steelGalv, 0, PIVOT_Y, 0, Math.PI / 2, 0, 0);
    // warning lamp on top of the housing (lens is dynamic)
    addCyl(root, 0.07, 0.085, 0.05, 12, M.steelBlack, -0.02, 1.295, 0);

    // --- articulated arm (dynamic layer) ---
    const arm = new THREE.Group();
    arm.name = `barrier-arm-${bp.key}`;
    arm.position.set(0, PIVOT_Y, 0);
    addMesh(arm, mainGeo, M.arm, 1.85, 0, 0);
    addMesh(arm, tipGeo, M.arm, 3.85, 0, 0);
    // tip end cap + red reflectors on both faces
    addBox(arm, 0.03, 0.13, 0.055, M.steelBlack, 4.105, 0, 0);
    addBox(arm, 0.11, 0.085, 0.012, M.tailLens, 3.95, 0, 0.034);
    addBox(arm, 0.11, 0.085, 0.012, M.tailLens, 3.95, 0, -0.034);
    // pivot collar, counterweight arms and round counterweights on both sides of the housing
    addCyl(arm, 0.088, 0.088, 0.13, 12, M.steelDark, 0.06, 0, 0, Math.PI / 2, 0, 0);
    addBox(arm, 0.36, 0.11, 0.07, M.steelDark, -0.16, 0, 0.27);
    addBox(arm, 0.36, 0.11, 0.07, M.steelDark, -0.16, 0, -0.27);
    addCyl(arm, 0.155, 0.155, 0.075, 20, M.steelBlack, -0.3, 0, 0.285, Math.PI / 2, 0, 0);
    addCyl(arm, 0.155, 0.155, 0.075, 20, M.steelBlack, -0.3, 0, -0.285, Math.PI / 2, 0, 0);
    addCyl(arm, 0.045, 0.045, 0.1, 10, M.steelGalv, -0.3, 0, 0.285, Math.PI / 2, 0, 0);
    addCyl(arm, 0.045, 0.045, 0.1, 10, M.steelGalv, -0.3, 0, -0.285, Math.PI / 2, 0, 0);
    setLayerRecursive(arm, LAYER.DYNAMIC);
    root.add(arm);

    // warning lamp lens (dynamic)
    const lamp = new THREE.Group();
    const lens = addMesh(lamp, sphereGeo(0.062, 12, 8), M.redLampA, -0.02, 1.355, 0);
    lens.castShadow = false;
    setLayerRecursive(lamp, LAYER.DYNAMIC);
    root.add(lamp);

    const upright = Math.PI / 2 + 0.075; // tilted ~4° outward (away from the road)
    const lowered = 0.03;
    arm.rotation.z = upright;

    barriers.push({ root, arm, baseY, upright, lowered, key: bp.key });
  }
  return barriers;
}

// ---------------------------------------------------------------------------
// 2. Crossing alarm signal posts (4 units)
// ---------------------------------------------------------------------------
function buildSignals(M, T) {
  const bSteel = new Bucket();
  const bSleeve = new Bucket();
  const bCross = new Bucket();
  const bGrey = new Bucket();
  const bConc = new Bucket();
  const bVisor = new Bucket();
  const bPlateFude = new Bucket();
  const bPlateName = new Bucket();
  const bLampA = new Bucket();
  const bLampB = new Bucket();
  const bArrow = new Bucket();

  const fudeTex = makeLabel('踏切あり', { T, width: 512, height: 160, bg: '#f0ae1a', color: '#15130f', border: '#15130f' });
  const nameTex = makeSign('crossingName', T);
  const plateFudeMat = new THREE.MeshStandardMaterial({ map: fudeTex, color: 0xffffff, roughness: 0.5, metalness: 0.15 });
  const plateNameMat = new THREE.MeshStandardMaterial({ map: nameTex, color: 0xffffff, roughness: 0.45, metalness: 0.1 });

  const visorGeo = cached('visor', () => {
    const g = new THREE.CylinderGeometry(0.132, 0.132, 0.16, 12, 1, true, 0, Math.PI);
    g.rotateX(Math.PI / 2);   // axis → Z, arc on +X half
    g.rotateZ(Math.PI / 2);   // arc on top (+Y)
    return g;
  });
  const lensGeo = cached('lampLens', () => new THREE.CircleGeometry(0.102, 20));
  const bezelGeo = cached('lampBezel', () => new THREE.CylinderGeometry(0.128, 0.128, 0.055, 18));

  const lights = [];
  const posts = [];

  for (const sp of SIGNAL_POS) {
    const baseY = groundAt(sp.x, sp.z);
    const root = new THREE.Group();
    root.name = `signal-${sp.key}`;
    root.position.set(sp.x, baseY, sp.z);

    // concrete footing, pole, hazard sleeve, cap
    bConc.box(0.44, 0.75, 0.44, sp.x, baseY + 0.06, sp.z);
    bSteel.cyl(0.068, 0.082, 4.62, 12, sp.x, baseY + 2.46, sp.z);
    bSleeve.cyl(0.088, 0.092, 1.58, 14, sp.x, baseY + 1.06, sp.z);
    bSteel.cyl(0.086, 0.086, 0.06, 12, sp.x, baseY + 4.79, sp.z);
    bSteel.add(sphereGeo(0.07, 10, 6), mat4(sp.x, baseY + 4.83, sp.z));

    // crossbuck (two crossed yellow/black bars facing ±Z)
    for (const rz of [Math.PI / 4, -Math.PI / 4]) {
      bCross.box(1.16, 0.15, 0.03, sp.x, baseY + 4.04, sp.z + (rz > 0 ? 0.024 : -0.024), 0, 0, rz);
    }
    bSteel.box(0.2, 0.2, 0.07, sp.x, baseY + 4.04, sp.z);
    // crossbuck bracket behind
    bSteel.box(0.06, 0.5, 0.06, sp.x, baseY + 4.04, sp.z - 0.05);

    // twin red lamp housing
    bSteel.box(0.68, 0.38, 0.17, sp.x, baseY + 3.32, sp.z);
    bSteel.box(0.74, 0.05, 0.24, sp.x, baseY + 3.52, sp.z);
    bSteel.box(0.10, 0.16, 0.10, sp.x, baseY + 3.59, sp.z); // neck to pole/bracket
    for (const side of [1, -1]) {
      for (const sx of [-0.185, 0.185]) {
        const lx = sp.x + sx;
        const lz = sp.z + side * 0.082;
        bSteel.add(bezelGeo, mat4(lx, baseY + 3.32, lz, Math.PI / 2, 0, 0));
        bVisor.add(visorGeo, mat4(lx, baseY + 3.32, sp.z + side * 0.155, 0, 0, 0));
        const m = mat4(lx, baseY + 3.32, sp.z + side * 0.113, 0, side > 0 ? 0 : Math.PI, 0);
        if (sx < 0) bLampA.add(lensGeo, m); else bLampB.add(lensGeo, m);
      }
    }

    // direction indicator box (below lamps) with arrow lens on both faces
    bSteel.box(0.48, 0.48, 0.15, sp.x, baseY + 2.76, sp.z);
    bSteel.box(0.52, 0.04, 0.19, sp.x, baseY + 3.0, sp.z);
    for (const side of [1, -1]) {
      bArrow.add(planeGeo(0.41, 0.41), mat4(sp.x, baseY + 2.76, sp.z + side * 0.077, 0, side > 0 ? 0 : Math.PI, 0));
    }

    // crossing name plate (both faces) and 踏切あり plate
    for (const side of [1, -1]) {
      bPlateName.add(planeGeo(0.66, 0.21), mat4(sp.x, baseY + 2.42, sp.z + side * 0.082, 0, side > 0 ? 0 : Math.PI, 0));
      bPlateFude.add(planeGeo(0.46, 0.15), mat4(sp.x, baseY + 1.97, sp.z + side * 0.086, 0, side > 0 ? 0 : Math.PI, 0));
    }
    bSteel.box(0.70, 0.025, 0.09, sp.x, baseY + 2.54, sp.z);
    bSteel.box(0.50, 0.025, 0.09, sp.x, baseY + 2.06, sp.z);

    // horn speaker (cone) pointing sideways/down
    bGrey.cyl(0.036, 0.135, 0.26, 12, sp.x + 0.2, baseY + 2.14, sp.z + 0.02, 1.25, 0, -0.35);
    bGrey.cyl(0.05, 0.05, 0.05, 10, sp.x + 0.17, baseY + 2.19, sp.z - 0.02, 1.25, 0, -0.35);
    bSteel.box(0.12, 0.05, 0.05, sp.x + 0.1, baseY + 2.2, sp.z);

    // control box on the pole (front side)
    bGrey.box(0.3, 0.46, 0.2, sp.x, baseY + 1.22, sp.z + 0.17);
    bSteel.box(0.26, 0.02, 0.01, sp.x, baseY + 1.26, sp.z + 0.272);
    bSteel.box(0.03, 0.06, 0.02, sp.x + 0.1, baseY + 1.2, sp.z + 0.275);

    // red point light for local glow on road/barriers
    const light = new THREE.PointLight(0xff2a12, 0, 8.5, 2.0);
    light.position.set(sp.x, baseY + 3.3, sp.z + (sp.z > 0 ? 0.55 : -0.55));
    light.castShadow = false;
    root.add(light);
    lights.push(light);

    posts.push({ root, baseY, key: sp.key, light });
  }

  return { posts, lights, buckets: { bSteel, bSleeve, bCross, bGrey, bConc, bVisor, bPlateFude, bPlateName, bLampA, bLampB, bArrow }, mats: { plateFudeMat, plateNameMat } };
}

// ---------------------------------------------------------------------------
// 3. Enoden 2001F two-car set
// ---------------------------------------------------------------------------
function textTexture(text, { w = 512, h = 160, color = '#f3ead2', font = null, weight = 900, spacing = 0 } = {}) {
  return canvasTex(w, h, (ctx) => {
    ctx.clearRect(0, 0, w, h);
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    let fs = Math.floor(h * 0.76);
    const setF = () => {
      ctx.font = font || `${weight} ${fs}px ${JP_FONT}`;
      if (spacing && 'letterSpacing' in ctx) ctx.letterSpacing = `${spacing}px`;
    };
    setF();
    while (ctx.measureText(text).width > w * 0.92 && fs > 8) { fs -= 3; setF(); }
    ctx.fillStyle = color;
    ctx.fillText(text, w / 2, h / 2 + h * 0.03);
  });
}

function buildTrain(M, T) {
  const train = new THREE.Group();
  train.name = 'enoden-2001F';
  train.position.set(TRAIN_START_X, 0, TRACK_Z);

  const car1 = new THREE.Group(); car1.name = 'car-2001';
  const car2 = new THREE.Group(); car2.name = 'car-2002';
  car1.position.set(0, RAIL_TOP, 0);
  car2.position.set(-CAR_STEP, RAIL_TOP, 0);
  train.add(car1, car2);

  // shared lettering materials
  const kanaMat = new THREE.MeshStandardMaterial({
    map: textTexture('江ノ電', { w: 512, h: 160, color: '#f4ead0' }),
    transparent: true, alphaTest: 0.02, depthWrite: false, roughness: 0.4, metalness: 0.05, polygonOffset: true, polygonOffsetFactor: -2
  });
  const enodenMat = new THREE.MeshStandardMaterial({
    map: textTexture('ENODEN', { w: 512, h: 96, color: '#f4ead0', font: '900 72px "Arial Black", Arial, sans-serif', spacing: 10 }),
    transparent: true, alphaTest: 0.02, depthWrite: false, roughness: 0.4, metalness: 0.05, polygonOffset: true, polygonOffsetFactor: -2
  });
  const numMats = {};
  const numMat = (txt, color = '#f4ead0') => {
    const k = txt + color;
    if (!numMats[k]) {
      numMats[k] = new THREE.MeshStandardMaterial({
        map: textTexture(txt, { w: 256, h: 80, color, font: '900 64px Arial, Helvetica, sans-serif', spacing: 3 }),
        transparent: true, alphaTest: 0.02, depthWrite: false, roughness: 0.4, metalness: 0.05, polygonOffset: true, polygonOffsetFactor: -2
      });
    }
    return numMats[k];
  };
  const destMat = (txt) => new THREE.MeshStandardMaterial({
    map: makeLabel(txt, { T, width: 512, height: 144, bg: '#0d0f10', color: '#f6f0dc', font: `900 108px ${JP_FONT}`, border: '#3a3a34' }),
    emissiveMap: makeLabel(txt, { T, width: 512, height: 144, bg: '#0d0f10', color: '#f6f0dc', font: `900 108px ${JP_FONT}`, border: '#3a3a34' }),
    emissive: 0xffffff, emissiveIntensity: 1.5, roughness: 0.4, metalness: 0.0, color: 0xffffff
  });

  // shared geometries
  const wheelGeo = cached('trainWheel', () => {
    const tread = new THREE.CylinderGeometry(0.43, 0.43, 0.10, 22, 1, false);
    tread.rotateX(Math.PI / 2);
    const flange = new THREE.CylinderGeometry(0.468, 0.468, 0.024, 22, 1, false);
    flange.rotateX(Math.PI / 2); flange.translate(0, 0, -0.058);
    const hub = new THREE.CylinderGeometry(0.16, 0.16, 0.125, 14, 1, false);
    hub.rotateX(Math.PI / 2);
    const g = mergeGeometries([tread.toNonIndexed(), flange.toNonIndexed(), hub.toNonIndexed()], false);
    tread.dispose(); flange.dispose(); hub.dispose();
    return g;
  });
  const wheelSpin = [];

  function buildCar(car, dir, isLead, number) {
    const c = dir; // cab end direction along X
    const bGreen = new Bucket(), bGlass = new Bucket(), bDark = new Bucket(), bUnder = new Bucket();
    const bGrey = new Bucket(), bChrome = new Bucket(), bPanto = new Bucket(), bIns = new Bucket();
    const bNavy = new Bucket(), bSkin = new Bucket(), bCrewWhite = new Bucket();

    // --- body slabs ---
    // lower green body (y 0.74..1.79)
    addRBox(car, CAR_LEN, 1.05, CAR_W, 0.16, M.trainGreen, 0, 1.265, 0, 0, 0, 0, {}, 3);
    // cream waist stripe (y 1.79..1.93), slightly proud
    addRBox(car, CAR_LEN + 0.05, 0.14, CAR_W + 0.035, 0.06, M.trainStripe, 0, 1.86, 0, 0, 0, 0, {}, 2);
    // upper cream body (y 1.93..3.45), shortened at the cab end
    addRBox(car, 11.6, 1.52, CAR_W, 0.22, M.trainCream, -c * 0.5, 2.69, 0, 0, 0, 0, {}, 4);

    // --- cab end frame ---
    // roof band (rounded top) above the windshield
    addRBox(car, 1.2, 0.56, CAR_W, 0.25, M.trainCream, c * 5.72, 3.18, 0, 0, 0, 0, {}, 4);
    // pillars
    addBox(car, 1.0, 0.75, 0.23, M.trainCream, c * 5.82, 2.555, 1.06);
    addBox(car, 1.0, 0.75, 0.23, M.trainCream, c * 5.82, 2.555, -1.06);
    // lower front panel (y 1.86..2.20)
    addRBox(car, 1.1, 0.34, CAR_W, 0.12, M.trainStripe, c * 5.78, 2.03, 0, 0, 0, 0, {}, 2);
    // windshield glass (slightly raked)
    const shield = addRBox(car, 0.06, 1.04, 1.96, 0.10, M.glassTrain, c * 6.272, 2.54, 0, 0, 0, c * 0.045, { cast: false, receive: false }, 3);
    shield.renderOrder = 2;
    // window rubber surround
    addBox(car, 0.03, 0.06, 1.96, M.rubber, c * 6.30, 2.19, 0);
    addBox(car, 0.03, 0.06, 1.96, M.rubber, c * 6.27, 2.905, 0);

    // cab interior room (BackSide box → visible only through the windshield)
    addBox(car, 1.04, 2.3, 2.2, M.cabDark, c * 5.74, 2.08, 0, 0, 0, 0, { cast: false, receive: false });
    // dashboard + instrument glow + steering wheel
    bDark.box(0.5, 0.2, 1.9, c * 6.0, 1.95, 0);
    bDark.box(0.3, 0.34, 0.5, c * 5.9, 1.74, -0.42);
    addBox(car, 0.02, 0.07, 0.5, M.instrument, c * 5.75, 1.99, -0.42);
    addBox(car, 0.02, 0.05, 0.3, M.instrument, c * 5.85, 2.04, 0.38);
    const sw = addMesh(car, cached('steerWheel', () => new THREE.TorusGeometry(0.15, 0.017, 6, 18)), M.steelBlack, c * 5.76, 2.13, -0.42);
    sw.rotation.order = 'ZYX';
    sw.rotation.set(0, c * Math.PI / 2, c * 0.5);
    // cab ceiling light strip
    addBox(car, 0.42, 0.03, 0.3, M.ceilingStrip, c * 5.92, 2.86, 0, 0, 0, 0, { cast: false });

    // driver (left side, z = -0.42) and second crew member (right, z = +0.4)
    bNavy.add(sphereGeo(1, 10, 8), mat4(c * 5.42, 2.2, -0.42, 0, 0, 0, 0.2, 0.29, 0.21));      // torso
    bSkin.add(sphereGeo(1, 12, 10), mat4(c * 5.47, 2.57, -0.42, 0, 0, 0, 0.112, 0.125, 0.112)); // head
    bNavy.cyl(0.122, 0.128, 0.085, 12, c * 5.47, 2.675, -0.42);                                // cap
    bNavy.box(0.15, 0.022, 0.17, c * 5.59, 2.645, -0.42);                                       // brim
    bNavy.strut(new THREE.Vector3(c * 5.4, 2.36, -0.6), new THREE.Vector3(c * 5.68, 2.16, -0.52), 0.048, 6);
    bNavy.strut(new THREE.Vector3(c * 5.4, 2.36, -0.24), new THREE.Vector3(c * 5.68, 2.16, -0.32), 0.048, 6);
    bCrewWhite.add(sphereGeo(1, 10, 8), mat4(c * 5.36, 2.2, 0.4, 0, 0, 0, 0.2, 0.3, 0.2));
    bSkin.add(sphereGeo(1, 12, 10), mat4(c * 5.41, 2.59, 0.4, 0, 0, 0, 0.11, 0.122, 0.11));
    bNavy.cyl(0.12, 0.126, 0.08, 12, c * 5.41, 2.69, 0.4);
    bNavy.box(0.14, 0.02, 0.16, c * 5.52, 2.662, 0.4);

    // --- front / rear face fittings ---
    const isFront = c > 0;
    const lampMat = isFront ? M.headLens : M.tailLens;
    for (const sz of [-0.8, 0.8]) {
      // chrome bezel ring
      const ring = addMesh(car, cached('lampRing', () => new THREE.TorusGeometry(0.118, 0.024, 8, 20)), M.chrome, c * 6.345, 1.99, sz, 0, c * Math.PI / 2, 0);
      ring.castShadow = false;
      // lens disc
      const lens = addMesh(car, cached('lampDisc', () => new THREE.CircleGeometry(0.102, 20)), lampMat, c * 6.362, 1.99, sz, 0, c * Math.PI / 2, 0, { cast: false });
      if (!isFront) lens.scale.setScalar(0.66);
      // small amber marker
      addMesh(car, cached('lampSmall', () => new THREE.CircleGeometry(0.036, 12)), isFront ? M.carAmber : M.carTail, c * 6.36, 1.99, sz * 0.62, 0, c * Math.PI / 2, 0, { cast: false });
    }
    // destination sign
    const dMat = destMat(isFront ? '藤沢' : '鎌倉');
    const dSign = addMesh(car, planeGeo(0.74, 0.2), dMat, c * 6.342, 1.985, 0, 0, c * Math.PI / 2, 0, { cast: false });
    dSign.name = isFront ? 'dest-sign' : 'dest-sign-rear';
    // front / rear 江ノ電 logo on green band
    const logo = addMesh(car, planeGeo(0.66, 0.2), kanaMat, c * 6.315, 1.36, 0, 0, c * Math.PI / 2, 0, { cast: false });
    logo.name = 'front-logo';
    // car number on cream panel
    addMesh(car, planeGeo(0.3, 0.085), numMat(number, '#245a45'), c * 6.338, 2.085, c * 0.5, 0, c * Math.PI / 2, 0, { cast: false });
    // wipers
    bDark.box(0.025, 0.56, 0.03, c * 6.325, 2.34, 0.45, 0.62 * c, 0, c * 0.045);
    bDark.box(0.025, 0.56, 0.03, c * 6.325, 2.34, -0.45, -0.62 * c, 0, c * 0.045);
    // mirrors on stalks
    for (const sz of [1, -1]) {
      bDark.strut(new THREE.Vector3(c * 6.1, 2.72, sz * 1.12), new THREE.Vector3(c * 6.22, 2.78, sz * 1.34), 0.018, 6);
      bDark.box(0.035, 0.24, 0.15, c * 6.23, 2.78, sz * 1.36);
      bChrome.box(0.012, 0.2, 0.11, c * 6.25, 2.78, sz * 1.36);
    }
    // skirt / pilot / coupler
    addRBox(car, 0.14, 0.62, 2.12, 0.05, M.trainGreenDeep, c * 6.26, 0.62, 0, 0, 0, 0, {}, 2);
    bUnder.box(0.12, 0.12, 1.9, c * 6.37, 0.42, 0);
    bUnder.box(0.42, 0.16, 0.2, c * 6.55, 0.66, 0);
    bUnder.box(0.18, 0.26, 0.26, c * 6.76, 0.66, 0);
    bDark.cyl(0.035, 0.035, 0.5, 8, c * 6.42, 0.52, 0.22, 0, 0, 1.2);
    bDark.cyl(0.035, 0.035, 0.5, 8, c * 6.42, 0.52, -0.22, 0, 0, 1.2);

    // --- side windows, frames, doors ---
    const winY = 2.65, winH = 0.94;
    const addWindow = (x, w, h, y) => {
      for (const side of [1, -1]) {
        const z = side * 1.174;
        bGreen.box(w + 0.12, h + 0.12, 0.032, x, y, z);
        bGlass.add(planeGeo(w, h), mat4(x, y, side * 1.193, 0, side > 0 ? 0 : Math.PI, 0));
      }
    };
    for (const wx of [-1.99, -0.67, 0.67, 1.99]) addWindow(wx, 1.08, winH, winY);
    addWindow(c * 4.62, 1.1, 1.0, 2.68);
    addWindow(-c * 4.72, 1.1, winH, winY);
    addWindow(-c * 5.58, 0.62, winH, winY);

    // doors at x = ±3.3
    for (const dx of [-3.3, 3.3]) {
      for (const side of [1, -1]) {
        const z = side * 1.19;
        for (const lx of [-0.315, 0.315]) {
          bGreen.box(0.62, 2.16, 0.036, dx + lx, 2.06, z);
          bGlass.add(planeGeo(0.42, 0.82), mat4(dx + lx, 2.62, side * 1.211, 0, side > 0 ? 0 : Math.PI, 0));
        }
        // seams (centre split + outer edges)
        bDark.box(0.014, 2.16, 0.012, dx, 2.06, side * 1.21);
        bDark.box(0.014, 2.16, 0.012, dx - 0.632, 2.06, side * 1.206);
        bDark.box(0.014, 2.16, 0.012, dx + 0.632, 2.06, side * 1.206);
        // door step + threshold
        bDark.box(1.16, 0.05, 0.14, dx, 0.96, side * 1.13);
        bGrey.box(1.2, 0.035, 0.06, dx, 0.93, side * 1.19);
        // grab rails beside doors
        bChrome.cyl(0.016, 0.016, 0.62, 8, dx - 0.72, 2.08, side * 1.2);
        bChrome.cyl(0.016, 0.016, 0.62, 8, dx + 0.72, 2.08, side * 1.2);
        bChrome.box(0.02, 0.02, 0.05, dx - 0.72, 2.36, side * 1.18);
        bChrome.box(0.02, 0.02, 0.05, dx + 0.72, 2.36, side * 1.18);
        // door button
        bGrey.box(0.07, 0.1, 0.02, dx - 0.56, 1.3, side * 1.21);
      }
    }

    // --- side lettering ---
    for (const side of [1, -1]) {
      const ry = side > 0 ? 0 : Math.PI;
      addMesh(car, planeGeo(1.0, 0.32), kanaMat, 0, 1.38, side * 1.181, 0, ry, 0, { cast: false });
      addMesh(car, planeGeo(1.3, 0.17), enodenMat, 0, 1.07, side * 1.181, 0, ry, 0, { cast: false });
      addMesh(car, planeGeo(0.5, 0.13), numMat(number), c * 5.3, 1.38, side * 1.181, 0, ry, 0, { cast: false });
    }

    // --- roof ---
    addRBox(car, 12.0, 0.09, 1.92, 0.04, M.trainRoof, 0, 3.465, 0, 0, 0, 0, {}, 2);
    for (const sx of [-5, -3, -1, 1, 3, 5]) bGrey.box(0.03, 0.016, 1.84, sx, 3.512, 0);
    // AC unit
    addRBox(car, 2.5, 0.3, 1.42, 0.08, M.trainRoofGrey, 1.7, 3.66, 0);
    for (const sz of [-0.36, 0, 0.36]) bDark.box(1.9, 0.018, 0.06, 1.7, 3.815, sz);
    bGrey.cyl(0.27, 0.27, 0.05, 18, 1.05, 3.83, 0);
    bGrey.cyl(0.27, 0.27, 0.05, 18, 2.35, 3.83, 0);
    bDark.cyl(0.05, 0.05, 0.03, 10, 1.05, 3.86, 0);
    bDark.cyl(0.05, 0.05, 0.03, 10, 2.35, 3.86, 0);
    // vents
    bGrey.cyl(0.13, 0.15, 0.14, 12, -3.6, 3.57, 0.36);
    bGrey.cyl(0.13, 0.15, 0.14, 12, -3.6, 3.57, -0.36);
    bGrey.cyl(0.12, 0.14, 0.13, 12, -4.8, 3.57, 0.3);
    // roof cable conduit
    bDark.box(6.4, 0.05, 0.09, -1.2, 3.545, 0.66);
    // antenna
    bDark.cyl(0.02, 0.03, 0.1, 8, -5.55, 3.55, -0.42);
    bDark.cyl(0.011, 0.014, 1.0, 6, -5.55, 4.08, -0.42);

    // --- pantograph (car 1 only) ---
    if (isLead) {
      const px = -2.7, baseY = 3.66;
      for (const sx of [-0.5, 0.5]) for (const sz of [-0.36, 0.36]) {
        bIns.cyl(0.05, 0.06, 0.15, 10, px + sx, 3.57, sz);
        bIns.cyl(0.075, 0.075, 0.025, 10, px + sx, 3.6, sz);
        bIns.cyl(0.075, 0.075, 0.025, 10, px + sx, 3.54, sz);
      }
      // base frame
      bPanto.box(1.12, 0.05, 0.05, px, baseY, 0.36);
      bPanto.box(1.12, 0.05, 0.05, px, baseY, -0.36);
      bPanto.box(0.05, 0.05, 0.76, px - 0.5, baseY, 0);
      bPanto.box(0.05, 0.05, 0.76, px + 0.5, baseY, 0);
      const kneeY = 4.03, headY = 4.40;
      for (const sz of [-0.34, 0.34]) {
        // lower V arms
        bPanto.strut(new THREE.Vector3(px - 0.48, baseY, sz), new THREE.Vector3(px, kneeY, sz), 0.028, 6);
        bPanto.strut(new THREE.Vector3(px + 0.48, baseY, sz), new THREE.Vector3(px, kneeY, sz), 0.028, 6);
        // upper V arms
        bPanto.strut(new THREE.Vector3(px, kneeY, sz), new THREE.Vector3(px - 0.4, headY - 0.02, sz * 0.2), 0.022, 6);
        bPanto.strut(new THREE.Vector3(px, kneeY, sz), new THREE.Vector3(px + 0.4, headY - 0.02, sz * 0.2), 0.022, 6);
      }
      // knee cross tube
      bPanto.cyl(0.03, 0.03, 0.72, 8, px, kneeY, 0, Math.PI / 2, 0, 0);
      // pan head: cross bar + two contact strips + horns
      bPanto.box(0.07, 0.045, 0.42, px, headY, 0);
      bGrey.box(1.28, 0.038, 0.06, px, headY, 0.07);
      bGrey.box(1.28, 0.038, 0.06, px, headY, -0.07);
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
        bPanto.strut(new THREE.Vector3(px + sx * 0.62, headY, sz * 0.07), new THREE.Vector3(px + sx * 0.8, headY - 0.1, sz * 0.07), 0.02, 5);
      }
      // brace
      bPanto.strut(new THREE.Vector3(px - 0.24, 3.86, -0.34), new THREE.Vector3(px + 0.24, 3.86, 0.34), 0.014, 5);
    }

    // --- underfloor ---
    // equipment boxes
    bUnder.box(2.6, 0.42, 1.5, 0, 0.52, 0);
    for (const sx of [-0.85, 0, 0.85]) bGrey.box(0.04, 0.44, 1.52, sx, 0.52, 0);
    bUnder.box(1.1, 0.4, 0.7, 2.35, 0.52, 0.42);
    bUnder.box(1.0, 0.36, 0.62, 2.35, 0.52, -0.44);
    bUnder.box(1.2, 0.34, 0.8, -2.35, 0.53, 0.35);
    // air tanks
    bGrey.cyl(0.19, 0.19, 1.5, 14, -2.2, 0.48, -0.46, 0, 0, Math.PI / 2);
    bGrey.cyl(0.17, 0.17, 1.2, 14, 2.3, 0.48, -0.2, 0, 0, Math.PI / 2);
    // bogie frames
    for (const bx of [-4.15, 4.15]) {
      for (const sz of [-0.78, 0.78]) bUnder.box(2.3, 0.17, 0.1, bx, 0.52, sz);
      for (const sx of [-0.6, 0.6]) bUnder.box(0.2, 0.15, 1.56, bx + sx, 0.55, 0);
      bUnder.box(0.55, 0.2, 1.32, bx, 0.64, 0);
      for (const sx of [-0.95, 0.95]) for (const sz of [-0.86, 0.86]) {
        bUnder.box(0.2, 0.26, 0.17, bx + sx, 0.43, sz);
        bGrey.cyl(0.085, 0.085, 0.24, 10, bx + sx * 0.72, 0.5, sz);
      }
      bGrey.cyl(0.12, 0.12, 0.42, 12, bx + 0.25, 0.62, 0.86, 0, 0, Math.PI / 2);
      // wheels (spinning meshes)
      for (const sx of [-0.95, 0.95]) for (const sz of [-0.5335, 0.5335]) {
        const w = new THREE.Mesh(wheelGeo, M.trainWheel);
        w.position.set(bx + sx, 0.43, sz);
        w.castShadow = true; w.receiveShadow = true;
        if (sz < 0) w.rotation.y = Math.PI;
        car.add(w);
        wheelSpin.push(w);
      }
      // axle
      bUnder.cyl(0.06, 0.06, 1.0, 8, bx - 0.95, 0.43, 0, Math.PI / 2, 0, 0);
      bUnder.cyl(0.06, 0.06, 1.0, 8, bx + 0.95, 0.43, 0, Math.PI / 2, 0, 0);
    }

    // --- build buckets ---
    const add = (b, mat, name, cast = true, receive = true) => {
      const m = b.build(mat, { cast, receive, layer: LAYER.DYNAMIC, name });
      if (m) car.add(m);
    };
    add(bGreen, M.trainGreen, 'car-green');
    add(bGlass, M.interiorGlass, 'car-glass', false, false);
    add(bDark, M.steelBlack, 'car-dark');
    add(bUnder, M.trainUnder, 'car-under');
    add(bGrey, M.trainRoofGrey, 'car-grey');
    add(bChrome, M.chrome, 'car-chrome', false, false);
    add(bPanto, M.steelDark, 'car-panto');
    add(bIns, M.insulator, 'car-insulators');
    add(bNavy, M.driverNavy, 'car-crew-navy', false, false);
    add(bSkin, M.skin, 'car-crew-skin', false, false);
    add(bCrewWhite, M.driverWhite, 'car-crew-white', false, false);
  }

  buildCar(car1, +1, true, '2001');
  buildCar(car2, -1, false, '2002');

  // gangway bellows + coupler between the cars (in car1-local coordinates, x ≈ -6.46)
  const bellows = addRBox(car1, 0.46, 2.2, 1.5, 0.08, M.rubber, -CAR_STEP / 2, 2.08, 0, 0, 0, 0, {}, 2);
  bellows.name = 'gangway';
  addBox(car1, 0.56, 0.14, 0.16, M.steelDark, -CAR_STEP / 2, 0.64, 0);
  addBox(car1, 0.18, 0.12, 0.5, M.steelDark, -CAR_STEP / 2, 0.64, 0);

  // --- lights ---
  const headlights = [];
  for (const sz of [-0.8, 0.8]) {
    const sl = new THREE.SpotLight(0xfff0d2, 30, 36, 0.38, 0.7, 1.4);
    sl.position.set(6.5, 2.0, sz);
    sl.target.position.set(24, 0.2, sz * 1.4);
    sl.castShadow = false;
    car1.add(sl, sl.target);
    headlights.push(sl);
  }
  const headSpill = new THREE.PointLight(0xffe6c2, 4.0, 9, 2.0);
  headSpill.position.set(7.0, 2.0, 0);
  car1.add(headSpill);
  const interior = new THREE.PointLight(0xffd6a0, 2.4, 6.0, 2.0);
  interior.position.set(3.4, 2.7, 0);
  car1.add(interior);

  setLayerRecursive(train, LAYER.DYNAMIC);
  // lights should not be layer-restricted (point/spot lights are global in WebGPU; keep default layer anyway)
  headlights.forEach((l) => { l.layers.set(LAYER.STATIC); l.target.layers.set(LAYER.STATIC); });
  headSpill.layers.set(LAYER.STATIC);
  interior.layers.set(LAYER.STATIC);

  return { train, car1, car2, wheelSpin, headlights, headSpill, interior };
}

// ---------------------------------------------------------------------------
// 4. Catenary masts, contact / messenger wires, droppers, feeders
// ---------------------------------------------------------------------------
function tubeFrame(a, b) {
  const dir = new THREE.Vector3().subVectors(b, a);
  const len = dir.length() || 1e-4;
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize());
  const mid = new THREE.Vector3().addVectors(a, b).multiplyScalar(0.5);
  return { mid, q, len };
}

function addInsulator(bucket, a, b, r = 0.06, discs = 3) {
  const t = tubeFrame(a, b);
  bucket.add(cylGeo(r, r, t.len, 10), new THREE.Matrix4().compose(t.mid, t.q, new THREE.Vector3(1, 1, 1)));
  for (let i = 0; i < discs; i++) {
    const p = new THREE.Vector3().lerpVectors(a, b, (i + 0.5) / discs);
    bucket.add(cylGeo(r * 1.6, r * 1.6, 0.026, 12), new THREE.Matrix4().compose(p, t.q, new THREE.Vector3(1, 1, 1)));
  }
}

function buildCatenary(M, group) {
  const bSteel = new Bucket(), bIns = new Bucket(), bConc = new Bucket(), bWire = new Bucket();
  const masts = [-110, -80, -52, -30, -10, 10, 30, 52, 80, 110];
  const MZ = 2.95;         // mast line on the inland side of the track
  const baseY = 3.25;
  const MESS_Y = 8.68;     // messenger wire height at supports
  const CONT_Y = 7.90;     // contact wire height (pantograph top)

  for (const x of masts) {
    const far = Math.abs(x) >= 80;
    // footing + weathered steel pole
    bConc.box(0.56, 0.62, 0.56, x, baseY + 0.12, MZ);
    bSteel.cyl(0.105, 0.15, 8.7, 10, x, baseY + 4.35, MZ);
    bSteel.box(0.38, 0.05, 0.38, x, baseY + 0.46, MZ);
    bSteel.cyl(0.12, 0.12, 0.07, 10, x, baseY + 8.72, MZ);
    // identification plate
    bSteel.box(0.16, 0.22, 0.02, x, baseY + 2.1, MZ + 0.14);

    // cantilever tubes reaching over the track
    const topA = new THREE.Vector3(x, 9.42, MZ - 0.08);
    const topB = new THREE.Vector3(x, MESS_Y - 0.03, 0.16);
    const lowA = new THREE.Vector3(x, 7.86, MZ - 0.08);
    const lowB = new THREE.Vector3(x, 8.56, 0.22);
    bSteel.strut(topA, topB, 0.036, 8);
    bSteel.strut(lowA, lowB, 0.032, 8);
    // clamps at pole
    bSteel.box(0.22, 0.12, 0.16, x, 9.42, MZ - 0.02);
    bSteel.box(0.22, 0.12, 0.16, x, 7.86, MZ - 0.02);
    if (!far) {
      // insulators at the pole ends of both tubes
      addInsulator(bIns, topA.clone().lerp(topB, 0.06), topA.clone().lerp(topB, 0.26), 0.06, 3);
      addInsulator(bIns, lowA.clone().lerp(lowB, 0.06), lowA.clone().lerp(lowB, 0.26), 0.058, 3);
      // messenger support clamp + steady arm + registration bracket
      const ms = new THREE.Vector3(x, MESS_Y, 0.04);
      bSteel.box(0.12, 0.12, 0.14, ms.x, ms.y, ms.z);
      const pSteady = lowA.clone().lerp(lowB, 0.74);
      const contactClamp = new THREE.Vector3(x, CONT_Y + 0.02, 0.0);
      bSteel.strut(pSteady, contactClamp, 0.018, 6);
      const pReg = topA.clone().lerp(topB, 0.8);
      const pMid = pSteady.clone().lerp(contactClamp, 0.45);
      bSteel.strut(pReg, pMid, 0.012, 5);
      bSteel.box(0.07, 0.1, 0.16, x, CONT_Y + 0.02, 0.02);
      addInsulator(bIns, pMid.clone().lerp(contactClamp, 0.12), pMid.clone().lerp(contactClamp, 0.34), 0.034, 2);
    } else {
      // simplified far masts: just the support clamp
      bSteel.box(0.12, 0.12, 0.14, x, MESS_Y, 0.04);
      bSteel.strut(new THREE.Vector3(x, 8.56, 0.22), new THREE.Vector3(x, CONT_Y + 0.02, 0.0), 0.018, 6);
    }
  }

  // contact + messenger wires, droppers
  for (let i = 0; i < masts.length - 1; i++) {
    const x0 = masts[i], x1 = masts[i + 1];
    const span = x1 - x0;
    // contact wire (almost level)
    bWire.add(wireGeom(sagPoints(new THREE.Vector3(x0, CONT_Y, 0), new THREE.Vector3(x1, CONT_Y, 0), 0.035, 8), 0.022, 22, 5));
    // messenger wire (sagging)
    bWire.add(wireGeom(sagPoints(new THREE.Vector3(x0, MESS_Y, 0), new THREE.Vector3(x1, MESS_Y, 0), 0.62, 12), 0.02, 26, 5));
    // droppers
    const nd = Math.max(3, Math.round(span / 4.2));
    for (let k = 1; k <= nd; k++) {
      const t = k / (nd + 1);
      const s = 4 * t * (1 - t);
      const yTop = MESS_Y - 0.62 * s;
      const yBot = CONT_Y - 0.035 * s;
      const dx = x0 + span * t;
      bWire.strut(new THREE.Vector3(dx, yBot, 0), new THREE.Vector3(dx, yTop, 0), 0.008, 4);
      bSteel.box(0.04, 0.035, 0.04, dx, yBot, 0);
    }
    // feeder wires on pole tops (2) + lower communication cable
    bWire.add(wireGeom(sagPoints(new THREE.Vector3(x0, 11.58, MZ - 0.24), new THREE.Vector3(x1, 11.58, MZ - 0.24), 0.55, 10), 0.02, 22, 4));
    bWire.add(wireGeom(sagPoints(new THREE.Vector3(x0, 11.58, MZ + 0.24), new THREE.Vector3(x1, 11.58, MZ + 0.24), 0.62, 10), 0.02, 22, 4));
    bWire.add(wireGeom(sagPoints(new THREE.Vector3(x0, 10.85, MZ + 0.1), new THREE.Vector3(x1, 10.85, MZ + 0.1), 0.5, 10), 0.028, 22, 4));
  }
  // pole-top feeder brackets
  for (const x of masts) {
    bSteel.box(0.06, 0.06, 0.72, x, 11.55, MZ);
    bSteel.box(0.05, 0.28, 0.05, x, 11.4, MZ);
    for (const dz of [-0.24, 0.24]) {
      bIns.cyl(0.045, 0.045, 0.12, 8, x, 11.64, MZ + dz);
      bIns.cyl(0.07, 0.07, 0.025, 10, x, 11.66, MZ + dz);
    }
  }
  // section insulators on contact wire
  for (const sx of [-31, 31]) {
    for (const dx of [-0.45, 0.45]) {
      bIns.cyl(0.055, 0.055, 0.5, 10, sx + dx, CONT_Y, 0, 0, 0, Math.PI / 2);
      bSteel.box(0.08, 0.07, 0.09, sx + dx * 1.55, CONT_Y, 0);
    }
  }

  const add = (b, mat, name, cast = true, receive = true) => {
    const m = b.build(mat, { cast, receive, layer: LAYER.STATIC, name });
    if (m) group.add(m);
  };
  add(bConc, M.concrete, 'catenary-footings');
  add(bSteel, M.steelDark, 'catenary-steel');
  add(bIns, M.insulator, 'catenary-insulators');
  add(bWire, M.wireCatenary, 'catenary-wires', false, false);
}

// ---------------------------------------------------------------------------
// 5. Utility poles + tangled overhead wires
// ---------------------------------------------------------------------------
function buildUtility(M, T, group) {
  const bConc = new Bucket(), bSteel = new Bucket(), bIns = new Bucket(), bGrey = new Bucket();
  const bSleeve = new Bucket(), bWire = new Bucket(), bComm = new Bucket(), bRust = new Bucket();
  const bLamp = new Bucket();
  const rand = rng(2024);

  const defs = [
    { id: 'A', x: 3.75, z: 38, h: 9.6, arm: 'x' },
    { id: 'B', x: 3.75, z: 28, h: 9.6, arm: 'x', lamp: [-1, 0] },
    { id: 'C', x: 3.72, z: 13.7, h: 9.6, arm: 'x', trans: true },
    { id: 'D', x: 3.75, z: 8, h: 9.8, arm: 'x', lamp: [-1, 0], box: true },
    { id: 'E', x: -5.2, z: 4.5, h: 9.8, arm: 'z', trans: true, lamp: [1, 0], box: true },
    { id: 'F', x: 6.0, z: -8.05, h: 9.6, arm: 'z', lamp: [0, -1], box: true },
    { id: 'G', x: -30, z: -8.05, h: 9.6, arm: 'z', trans: true, box: true },
    { id: 'H', x: -58, z: -8.05, h: 9.6, arm: 'z' },
    { id: 'I', x: 34, z: -8.05, h: 9.6, arm: 'z', lamp: [0, -1] },
    { id: 'J', x: 58, z: -8.05, h: 9.6, arm: 'z' },
    { id: 'K', x: -22, z: -19.9, h: 9.2, arm: 'z', lamp: [0, 1] },
    { id: 'L', x: 26, z: -19.9, h: 9.2, arm: 'z' }
  ];
  const P = {};

  for (const d of defs) {
    const inRamp = Math.abs(d.x) > 3.3 && d.z < -3.0 && d.z > -8.6;
    const baseY = inRamp ? WORLD.routeY : groundAt(d.x, d.z);
    const topY = baseY + d.h - 0.35;
    const pole = { ...d, baseY, topY };
    P[d.id] = pole;

    // concrete pole + collar
    bConc.cyl(0.11, 0.17, d.h, 12, d.x, baseY - 0.35 + d.h / 2, d.z);
    bConc.cyl(0.2, 0.24, 0.26, 12, d.x, baseY + 0.05, d.z);
    // hazard sleeve at the base
    bSleeve.cyl(0.185, 0.19, 1.5, 14, d.x, baseY + 0.75, d.z);
    // cap
    bSteel.cyl(0.115, 0.115, 0.06, 10, d.x, topY + 0.03, d.z);

    // crossarms
    const armX = d.arm === 'x';
    const armHeights = [topY - 0.28, topY - 1.12];
    const att = { power: [], low: [], comm: [] };
    for (let ai = 0; ai < 2; ai++) {
      const ay = armHeights[ai];
      if (armX) bSteel.box(1.95, 0.085, 0.085, d.x, ay, d.z);
      else bSteel.box(0.085, 0.085, 1.95, d.x, ay, d.z);
      // braces
      for (const s of [-1, 1]) {
        const bx = armX ? d.x + s * 0.7 : d.x;
        const bz = armX ? d.z : d.z + s * 0.7;
        bSteel.strut(new THREE.Vector3(d.x, ay - 0.42, d.z), new THREE.Vector3(bx, ay - 0.03, bz), 0.018, 5);
      }
      // insulators
      const offs = ai === 0 ? [-0.85, -0.3, 0.3, 0.85] : [-0.72, 0, 0.72];
      for (const o of offs) {
        const ix = armX ? d.x + o : d.x;
        const iz = armX ? d.z : d.z + o;
        bIns.cyl(0.045, 0.052, 0.15, 8, ix, ay + 0.12, iz);
        bIns.cyl(0.075, 0.075, 0.028, 10, ix, ay + 0.1, iz);
        bIns.cyl(0.075, 0.075, 0.028, 10, ix, ay + 0.17, iz);
        if (ai === 0) att.power.push(new THREE.Vector3(ix, ay + 0.2, iz));
        else att.low.push(new THREE.Vector3(ix, ay + 0.2, iz));
      }
    }
    // lower communication brackets (both sides of pole)
    att.comm.push(new THREE.Vector3(d.x - 0.19, topY - 1.85, d.z));
    att.comm.push(new THREE.Vector3(d.x + 0.19, topY - 2.2, d.z));
    bSteel.box(0.5, 0.05, 0.05, d.x, topY - 1.85, d.z);
    bSteel.box(0.5, 0.05, 0.05, d.x, topY - 2.2, d.z);
    pole.att = att;

    // step bolts
    for (let i = 0; i < 9; i++) {
      const y = baseY + 2.1 + i * 0.52;
      if (i % 2 === 0) bRust.cyl(0.016, 0.016, 0.34, 5, d.x, y, d.z, 0, 0, Math.PI / 2);
      else bRust.cyl(0.016, 0.016, 0.34, 5, d.x, y, d.z, Math.PI / 2, 0, 0);
    }

    // pole-mounted transformer
    if (d.trans) {
      const ty = topY - 2.75;
      bGrey.cyl(0.27, 0.27, 0.82, 16, d.x, ty, d.z + 0.48);
      bGrey.cyl(0.29, 0.29, 0.05, 16, d.x, ty + 0.42, d.z + 0.48);
      bGrey.cyl(0.29, 0.29, 0.05, 16, d.x, ty - 0.42, d.z + 0.48);
      for (const bx of [-0.24, 0.24]) bSteel.box(0.06, 0.09, 0.42, d.x + bx, ty + 0.25, d.z + 0.25);
      bSteel.box(0.06, 0.09, 0.42, d.x, ty - 0.25, d.z + 0.25);
      for (const ix of [-0.14, 0, 0.14]) {
        bIns.cyl(0.04, 0.05, 0.2, 8, d.x + ix, ty + 0.54, d.z + 0.48);
        bIns.cyl(0.065, 0.065, 0.03, 8, d.x + ix, ty + 0.56, d.z + 0.48);
      }
    }

    // street lamp arm + warm lamp head
    if (d.lamp) {
      const [lx, lz] = d.lamp;
      const ay = topY - 1.55;
      const a0 = new THREE.Vector3(d.x, ay, d.z);
      const a1 = new THREE.Vector3(d.x + lx * 0.85, ay + 0.5, d.z + lz * 0.85);
      const a2 = new THREE.Vector3(d.x + lx * 1.55, ay + 0.56, d.z + lz * 1.55);
      bSteel.strut(a0, a1, 0.03, 6);
      bSteel.strut(a1, a2, 0.03, 6);
      const headRotY = lx !== 0 ? 0 : Math.PI / 2;
      const hy = ay + 0.54;
      bGrey.box(0.62, 0.1, 0.26, d.x + lx * 1.68, hy, d.z + lz * 1.68, 0, headRotY, 0);
      bGrey.box(0.34, 0.08, 0.18, d.x + lx * 1.62, hy + 0.07, d.z + lz * 1.62, 0, headRotY, 0);
      bLamp.box(0.42, 0.03, 0.17, d.x + lx * 1.72, hy - 0.06, d.z + lz * 1.72, 0, headRotY, 0);
      pole.lampPos = new THREE.Vector3(d.x + lx * 1.72, hy - 0.08, d.z + lz * 1.72);
    }

    // junction box + tag
    if (d.box) {
      bGrey.box(0.34, 0.5, 0.24, d.x, baseY + 2.75, d.z + 0.26);
      bSteel.box(0.26, 0.02, 0.01, d.x, baseY + 2.86, d.z + 0.385);
    }
    bSteel.box(0.14, 0.2, 0.02, d.x, baseY + 1.72, d.z + 0.185);
    bRust.box(0.12, 0.02, 0.02, d.x, baseY + 1.62, d.z + 0.2);
  }

  // --- wires ---
  const addCable = (bucket, a, b, sag, radius, side = 0, tubular = 18) => {
    bucket.add(wireGeom(sagPoints(a, b, sag, 9, side), radius, tubular, 4));
  };
  const span = (ida, idb, { power = 0, low = 0, comm = 0, sag = 0.8 } = {}) => {
    const a = P[ida], b = P[idb];
    for (let k = 0; k < power; k++) {
      addCable(bWire, a.att.power[k], b.att.power[k], sag * (0.85 + 0.3 * rand()), 0.024, (rand() - 0.5) * 0.5);
    }
    for (let k = 0; k < low; k++) {
      addCable(bWire, a.att.low[k], b.att.low[k], sag * (0.8 + 0.35 * rand()), 0.02, (rand() - 0.5) * 0.5);
    }
    for (let k = 0; k < comm; k++) {
      addCable(bComm, a.att.comm[k], b.att.comm[k], sag * 1.25 * (0.85 + 0.3 * rand()), 0.044, (rand() - 0.5) * 0.6, 20);
    }
  };
  span('A', 'B', { power: 4, low: 3, comm: 2, sag: 0.85 });
  span('B', 'C', { power: 4, low: 3, comm: 2, sag: 0.85 });
  span('C', 'D', { power: 4, low: 3, comm: 2, sag: 0.85 });
  span('D', 'E', { power: 3, low: 2, comm: 2, sag: 0.8 });
  span('E', 'G', { power: 3, low: 2, comm: 2, sag: 1.05 });
  span('E', 'F', { power: 2, low: 1, comm: 0, sag: 0.7 });
  span('D', 'F', { low: 2, comm: 2, sag: 0.75 });
  span('F', 'G', { power: 4, low: 3, comm: 2, sag: 0.9 });
  span('G', 'H', { power: 4, low: 2, comm: 2, sag: 0.9 });
  span('F', 'I', { power: 4, low: 3, comm: 2, sag: 0.9 });
  span('I', 'J', { power: 4, low: 2, comm: 2, sag: 0.9 });
  span('F', 'K', { low: 2, comm: 2, sag: 0.85 });
  span('K', 'L', { power: 3, low: 2, comm: 2, sag: 1.15 });
  span('L', 'I', { low: 2, comm: 1, sag: 0.8 });

  // service drops to buildings / shop fronts (each terminates at a small bracket fitting)
  const drop = (id, kind, idx, target, sag = 0.45) => {
    const a = P[id].att[kind][idx];
    const b = new THREE.Vector3(target[0], target[1], target[2]);
    addCable(bWire, a, b, sag, 0.016, 0, 12);
    // weather-head bracket at the building end
    bSteel.box(0.12, 0.12, 0.12, b.x, b.y, b.z);
    bIns.cyl(0.035, 0.035, 0.1, 6, b.x, b.y - 0.06, b.z);
  };
  drop('D', 'low', 1, [7.9, slopeY(10.5) + 5.0, 10.8], 0.4);
  drop('D', 'comm', 0, [7.6, slopeY(8.4) + 4.4, 8.6], 0.3);
  drop('C', 'low', 1, [8.4, slopeY(15.4) + 5.4, 15.8], 0.5);
  drop('C', 'comm', 1, [7.9, slopeY(11.6) + 4.6, 11.4], 0.45);
  drop('B', 'low', 1, [8.2, slopeY(27.0) + 5.2, 26.4], 0.5);
  drop('B', 'comm', 0, [8.0, slopeY(30.0) + 4.8, 30.8], 0.45);
  drop('E', 'low', 1, [-8.4, slopeY(5.6) + 5.2, 6.0], 0.45);
  drop('E', 'comm', 1, [-8.8, slopeY(8.0) + 4.8, 8.4], 0.5);
  drop('G', 'low', 1, [-27.5, WORLD.routeY + 4.7, -5.6], 0.35);
  drop('G', 'comm', 0, [-33.0, WORLD.routeY + 4.5, -5.8], 0.4);
  drop('F', 'low', 1, [10.4, WORLD.routeY + 4.6, -5.6], 0.35);
  drop('F', 'comm', 1, [1.2, WORLD.routeY + 4.4, -5.9], 0.35);
  drop('I', 'low', 1, [36.6, WORLD.routeY + 4.5, -5.8], 0.4);
  drop('I', 'comm', 1, [30.2, WORLD.routeY + 4.4, -5.9], 0.35);

  const add = (b, mat, name, cast = true, receive = true) => {
    const m = b.build(mat, { cast, receive, layer: LAYER.STATIC, name });
    if (m) group.add(m);
  };
  add(bConc, M.concrete, 'utility-poles');
  add(bSteel, M.steelDark, 'utility-steel');
  add(bIns, M.insulator, 'utility-insulators');
  add(bGrey, M.plasticGrey, 'utility-grey');
  add(bSleeve, M.poleSleeve, 'utility-sleeves');
  add(bRust, M.rustDark, 'utility-rust');
  add(bLamp, M.streetLamp, 'utility-lamps', false, false);
  add(bWire, M.wireDark, 'utility-wires', false, false);
  add(bComm, M.wireDark, 'utility-comm-wires', false, false);
}

// ---------------------------------------------------------------------------
// 6. Guard rails / pedestrian fences
// ---------------------------------------------------------------------------
function buildRailings(M, group) {
  const bWhite = new Bucket(), bRust = new Bucket(), bBolt = new Bucket(), bGalv = new Bucket();

  // --- sea-side promenade guardrail (z ≈ -20.25), gap at the beach stairs ---
  const gz = -20.25, gy = WORLD.sidewalkY;
  const runs = [[-70, WORLD.stairsMinX], [WORLD.stairsMaxX, 70]];
  for (const [xa, xb] of runs) {
    const n = Math.round((xb - xa) / 2.0);
    const step = (xb - xa) / n;
    for (let i = 0; i <= n; i++) {
      const x = xa + i * step;
      // post + cap
      bWhite.box(0.09, 0.82, 0.09, x, gy + 0.41, gz);
      bWhite.box(0.12, 0.03, 0.12, x, gy + 0.83, gz);
      // rust bloom at base + bolts
      bRust.box(0.11, 0.14, 0.11, x, gy + 0.07, gz);
      bBolt.cyl(0.018, 0.018, 0.04, 6, x, gy + 0.62, gz + 0.06, Math.PI / 2, 0, 0);
      bBolt.cyl(0.018, 0.018, 0.04, 6, x, gy + 0.45, gz + 0.06, Math.PI / 2, 0, 0);
    }
    // continuous top pipe + W-beam ridges + centre groove
    const mid = (xa + xb) / 2, len = xb - xa;
    bWhite.cyl(0.036, 0.036, len, 8, mid, gy + 0.80, gz, 0, 0, Math.PI / 2);
    bWhite.box(len, 0.17, 0.055, mid, gy + 0.625, gz - 0.055);
    bWhite.box(len, 0.17, 0.055, mid, gy + 0.455, gz - 0.07);
    bGalv.box(len, 0.07, 0.03, mid, gy + 0.54, gz - 0.032);
    // end caps at the stair gap
    bWhite.box(0.12, 0.92, 0.12, xa, gy + 0.46, gz);
    bWhite.box(0.12, 0.92, 0.12, xb, gy + 0.46, gz);
  }

  // --- pedestrian pipe railing along the slope west edge (x ≈ 3.24, z 4.6..20) ---
  const rx = 3.24, z0 = 4.6, z1 = 19.8, posts = 9;
  const postZ = [];
  for (let i = 0; i < posts; i++) postZ.push(lerp(z0, z1, i / (posts - 1)));
  for (const z of postZ) {
    const by = slopeY(z);
    bWhite.box(0.06, 1.04, 0.06, rx, by + 0.52, z);
    bWhite.box(0.09, 0.03, 0.09, rx, by + 1.05, z);
    bRust.box(0.075, 0.1, 0.075, rx, by + 0.05, z);
  }
  for (let i = 0; i < postZ.length - 1; i++) {
    const za = postZ[i], zb = postZ[i + 1];
    const ya = slopeY(za), yb = slopeY(zb);
    bWhite.strut(new THREE.Vector3(rx, ya + 1.0, za), new THREE.Vector3(rx, yb + 1.0, zb), 0.032, 8);
    bWhite.strut(new THREE.Vector3(rx, ya + 0.56, za), new THREE.Vector3(rx, yb + 0.56, zb), 0.024, 8);
    bWhite.strut(new THREE.Vector3(rx, ya + 0.12, za), new THREE.Vector3(rx, yb + 0.12, zb), 0.022, 8);
    // vertical bars
    const nb = Math.floor((zb - za) / 0.34);
    for (let k = 1; k <= nb; k++) {
      const z = za + ((zb - za) * k) / (nb + 1);
      const by = slopeY(z);
      bWhite.box(0.022, 0.44, 0.022, rx, by + 0.34, z);
    }
  }

  // --- vertical-bar fence panels near the crossing corners ---
  const panelRun = (x, zA, zB, panels, yFn, h = 1.06) => {
    for (let p = 0; p <= panels; p++) {
      const z = lerp(zA, zB, p / panels);
      const by = yFn(z);
      bWhite.box(0.065, h + 0.06, 0.065, x, by + (h + 0.06) / 2, z);
      bWhite.box(0.09, 0.035, 0.09, x, by + h + 0.07, z);
      bRust.box(0.085, 0.1, 0.085, x, by + 0.05, z);
    }
    for (let p = 0; p < panels; p++) {
      const za = lerp(zA, zB, p / panels), zb = lerp(zA, zB, (p + 1) / panels);
      const ya = yFn(za), yb = yFn(zb);
      bWhite.strut(new THREE.Vector3(x, ya + h - 0.04, za), new THREE.Vector3(x, yb + h - 0.04, zb), 0.028, 6);
      bWhite.strut(new THREE.Vector3(x, ya + 0.14, za), new THREE.Vector3(x, yb + 0.14, zb), 0.026, 6);
      const nb = Math.round(Math.abs(zb - za) / 0.115);
      for (let k = 1; k < nb; k++) {
        const z = lerp(za, zb, k / nb);
        const by = yFn(z);
        bWhite.box(0.022, h - 0.22, 0.022, x, by + 0.14 + (h - 0.22) / 2, z);
      }
    }
  };
  panelRun(3.42, -4.0, -7.3, 3, rampY);
  panelRun(-3.42, -4.0, -7.3, 3, rampY);
  panelRun(3.28, 3.92, 4.58, 1, slopeY, 1.0);

  const add = (b, mat, name, cast = true, receive = true) => {
    const m = b.build(mat, { cast, receive, layer: LAYER.STATIC, name });
    if (m) group.add(m);
  };
  add(bWhite, M.paintWhiteClean, 'railings-white');
  add(bRust, M.rustDark, 'railings-rust');
  add(bBolt, M.steelGalv, 'railings-bolts', false, false);
  add(bGalv, M.steelGalv, 'railings-groove');
}

// ---------------------------------------------------------------------------
// 7. Signs, convex mirrors, vending machines, cabinets, street furniture
// ---------------------------------------------------------------------------
function buildFurniture(M, T, group) {
  const signMats = new Map();
  const signMaterial = (tex) => {
    let m = signMats.get(tex);
    if (!m) {
      m = new THREE.MeshStandardMaterial({
        map: tex, transparent: true, alphaTest: 0.3, roughness: 0.42, metalness: 0.15, envMapIntensity: 1.0, side: THREE.FrontSide
      });
      signMats.set(tex, m);
    }
    return m;
  };
  const triGeo = cached('triSign', () => {
    const s = new THREE.Shape();
    s.moveTo(-0.5, 0.46); s.lineTo(0.5, 0.46); s.lineTo(0, -0.5); s.closePath();
    return new THREE.ShapeGeometry(s);
  });
  const discGeo = cached('unitDisc', () => new THREE.CircleGeometry(1, 28));

  const addSign = ({ x, z, baseY, poleH = 2.6, poleR = 0.036, kind, size = 0.62, y = 2.25, faceRy = 0, shape = 'square', tex = null }) => {
    const g = new THREE.Group();
    g.position.set(x, baseY, z);
    g.rotation.y = faceRy;
    addCyl(g, poleR, poleR * 1.2, poleH, 10, M.steelGalv, 0, poleH / 2, 0);
    addCyl(g, poleR * 1.5, poleR * 1.9, 0.07, 10, M.steelDark, 0, 0.035, 0);
    const texture = tex || makeSign(kind, T);
    addMesh(g, planeGeo(size, size), signMaterial(texture), 0, y, 0.052, 0, 0, 0, { cast: true, receive: false });
    if (shape === 'round') {
      const b = addMesh(g, discGeo, M.steelGalv, 0, y, 0.036, 0, Math.PI, 0);
      b.scale.set(size * 0.47, size * 0.47, 1);
    } else if (shape === 'triangle') {
      const b = addMesh(g, triGeo, M.steelGalv, 0, y, 0.036, 0, Math.PI, 0);
      b.scale.set(size * 0.96, size * 0.96, 1);
    } else {
      addBox(g, size * 0.94, size * 0.94, 0.022, M.steelGalv, 0, y, 0.034);
    }
    addBox(g, 0.1, 0.045, 0.06, M.steelDark, 0, y + size * 0.28, 0.03);
    addBox(g, 0.1, 0.045, 0.06, M.steelDark, 0, y - size * 0.28, 0.03);
    group.add(g);
    return g;
  };

  // --- road signs ---
  addSign({ x: 3.42, z: 5.25, baseY: slopeY(5.25), poleH: 2.5, kind: 'stop', size: 0.8, y: 2.1, shape: 'triangle', faceRy: 0 });
  addSign({ x: -3.34, z: 4.25, baseY: slopeY(4.25), poleH: 2.75, kind: 'crosswalk', size: 0.62, y: 2.38, faceRy: 0.06 });
  addSign({ x: -3.34, z: 7.3, baseY: slopeY(7.3), poleH: 2.65, kind: 'schoolRoute', size: 0.62, y: 2.3, faceRy: 0.06 });
  addSign({ x: 1.9, z: -19.78, baseY: WORLD.sidewalkY, poleH: 2.65, kind: 'noparking', size: 0.6, y: 2.25, shape: 'round', faceRy: -0.1 });
  addSign({ x: -13.5, z: -19.78, baseY: WORLD.sidewalkY, poleH: 2.65, kind: 'speed30', size: 0.6, y: 2.25, shape: 'round', faceRy: 0.12 });

  // bus stop (pole + tall plate + blue roundel)
  {
    const g = new THREE.Group();
    const bx = 20.4, bz = -20.0, by = WORLD.sidewalkY;
    g.position.set(bx, by, bz); g.rotation.y = -0.15;
    addCyl(g, 0.04, 0.048, 2.55, 10, M.steelGalv, 0, 1.275, 0);
    addCyl(g, 0.2, 0.22, 0.08, 12, M.concreteDark, 0, 0.04, 0);
    addBox(g, 0.46, 0.9, 0.03, M.steelGalv, 0, 1.95, 0.03);
    addMesh(g, planeGeo(0.42, 0.84), signMaterial(makeSign('busStop', T)), 0, 1.95, 0.052, 0, 0, 0, { cast: false });
    addCyl(g, 0.19, 0.19, 0.035, 18, M.bluePlastic, 0, 2.52, 0.04, Math.PI / 2, 0, 0);
    addMesh(g, discGeo, M.white, 0, 2.52, 0.062).scale.set(0.12, 0.12, 1);
    group.add(g);
  }

  // big blue direction sign on Route 134
  {
    const g = new THREE.Group();
    g.position.set(31.0, WORLD.sidewalkY, -20.05); g.rotation.y = -0.32;
    addCyl(g, 0.055, 0.065, 3.45, 10, M.steelGalv, -0.55, 1.725, 0);
    addCyl(g, 0.055, 0.065, 3.45, 10, M.steelGalv, 0.55, 1.725, 0);
    addCyl(g, 0.16, 0.18, 0.08, 12, M.concreteDark, -0.55, 0.04, 0);
    addCyl(g, 0.16, 0.18, 0.08, 12, M.concreteDark, 0.55, 0.04, 0);
    addBox(g, 1.76, 0.9, 0.035, M.steelGalv, 0, 2.85, 0.02);
    addMesh(g, planeGeo(1.7, 0.85), M.guide, 0, 2.85, 0.042, 0, 0, 0, { cast: false });
    group.add(g);
  }

  // station name plate on utility pole E (faces the sea / Route 134)
  {
    const st = makeSign('station', T);
    const m = addMesh(group, planeGeo(0.86, 0.27), signMaterial(st), -5.2, slopeY(4.5) + 3.4, 4.5 + 0.2, 0, Math.PI, 0, { cast: false });
    addBox(group, 0.92, 0.32, 0.02, M.steelGalv, -5.2, slopeY(4.5) + 3.4, 4.5 + 0.185);
  }

  // --- convex traffic mirrors ---
  const mirrorGeo = cached('mirrorCap', () => {
    const g = new THREE.SphereGeometry(0.95, 30, 20, 0, Math.PI * 2, 0, 0.47);
    g.rotateX(Math.PI / 2);
    g.translate(0, 0, -0.95 * Math.cos(0.47));
    return g;
  });
  const rimGeo = cached('mirrorRim', () => new THREE.TorusGeometry(0.438, 0.036, 8, 30));
  const hoodGeo = cached('mirrorHood', () => new THREE.TorusGeometry(0.452, 0.03, 6, 18, Math.PI));
  const addMirror = (x, z, baseY, { ry = 0, rx = 0.1, scale = 1, poleH = 3.45 } = {}) => {
    const g = new THREE.Group();
    g.position.set(x, baseY, z);
    addCyl(g, 0.042, 0.052, poleH, 10, M.orange, 0, poleH / 2, 0);
    addCyl(g, 0.12, 0.14, 0.14, 10, M.concreteDark, 0, 0.05, 0);
    addBox(g, 0.08, 0.08, 0.24, M.orange, 0, poleH - 0.12, 0.02);
    const head = new THREE.Group();
    head.position.set(0, poleH - 0.05, 0.12);
    head.rotation.set(rx, ry, 0);
    head.scale.setScalar(scale);
    addMesh(head, mirrorGeo, M.mirror, 0, 0, 0.0, 0, 0, 0, { cast: false, receive: false });
    const back = addMesh(head, discGeo, M.orange, 0, 0, -0.012, 0, Math.PI, 0);
    back.scale.set(0.455, 0.455, 1);
    addMesh(head, rimGeo, M.orange, 0, 0, 0.01);
    addMesh(head, hoodGeo, M.orange, 0, 0, 0.11);
    g.add(head);
    group.add(g);
    return g;
  };
  addMirror(3.5, 11.6, slopeY(11.6), { ry: -0.32, rx: 0.11, scale: 1.0, poleH: 3.5 });
  addMirror(8.4, -19.72, WORLD.sidewalkY, { ry: 1.05, rx: 0.12, scale: 0.9, poleH: 3.3 });

  // --- vending machines (lit fronts) ---
  const addVending = (x, z, variant) => {
    const g = new THREE.Group();
    g.position.set(x, WORLD.routeY, z);
    g.rotation.y = Math.PI; // front faces -Z (the road)
    addBox(g, 1.06, 0.07, 0.78, M.concreteDark, 0, 0.035, 0);
    addBox(g, 1.0, 1.83, 0.7, variant === 0 ? M.white : M.bluePlastic, 0, 0.985, 0);
    addBox(g, 0.96, 1.79, 0.02, variant === 0 ? M.redPlastic : M.white, 0, 0.985, 0.345);
    addMesh(g, planeGeo(0.94, 1.76), variant === 0 ? M.vendA : M.vendB, 0, 0.985, 0.362, 0, 0, 0, { cast: false, receive: false });
    addBox(g, 1.04, 0.055, 0.74, M.steelBlack, 0, 1.925, 0);
    addBox(g, 0.1, 0.06, 0.03, M.steelDark, 0.36, 1.16, 0.37);
    addBox(g, 0.16, 0.1, 0.03, M.steelDark, 0.3, 0.5, 0.37);
    group.add(g);
    return g;
  };
  addVending(-18.0, -8.02, 0);
  addVending(22.0, -8.02, 1);

  // --- utility cabinets ---
  const addCabinet = (x, z, baseY, ry = Math.PI) => {
    const g = new THREE.Group();
    g.position.set(x, baseY, z); g.rotation.y = ry;
    addBox(g, 1.04, 0.14, 0.6, M.concrete, 0, 0.07, 0);
    addBox(g, 0.92, 1.42, 0.46, M.plasticGrey, 0, 0.14 + 0.71, 0);
    addBox(g, 0.98, 0.06, 0.52, M.steelDark, 0, 1.59, 0);
    addBox(g, 0.012, 1.3, 0.012, M.steelBlack, 0, 0.85, 0.235);
    addBox(g, 0.04, 0.14, 0.03, M.chrome, 0.07, 0.9, 0.24);
    for (let i = 0; i < 4; i++) addBox(g, 0.34, 0.025, 0.02, M.steelBlack, -0.18, 0.48 + i * 0.06, 0.235);
    addBox(g, 0.24, 0.12, 0.02, M.paintYellow, 0.2, 1.34, 0.238);
    addBox(g, 0.06, 0.02, 0.03, M.rustDark, 0.3, 0.3, 0.24);
    group.add(g);
  };
  addCabinet(-9.3, -8.02, WORLD.routeY);
  addCabinet(4.6, -7.98, WORLD.routeY);
  addCabinet(3.05, -8.45, WORLD.routeY + 0.02, Math.PI - 0.3);

  // --- bollards ---
  const addBollard = (x, z, baseY, striped = false) => {
    if (striped) {
      addCyl(group, 0.068, 0.072, 0.78, 12, M.white, x, baseY + 0.39, z);
      addCyl(group, 0.074, 0.074, 0.12, 12, M.redPlastic, x, baseY + 0.6, z);
      addCyl(group, 0.074, 0.074, 0.12, 12, M.redPlastic, x, baseY + 0.32, z);
      addMesh(group, sphereGeo(0.07, 12, 8), M.white, x, baseY + 0.78, z);
    } else {
      addCyl(group, 0.058, 0.062, 0.82, 12, M.steelGalv, x, baseY + 0.41, z);
      addMesh(group, sphereGeo(0.06, 12, 8), M.steelGalv, x, baseY + 0.82, z);
      addCyl(group, 0.08, 0.085, 0.03, 12, M.steelDark, x, baseY + 0.015, z);
    }
  };
  addBollard(11.82, -20.2, WORLD.sidewalkY, false);
  addBollard(16.38, -20.2, WORLD.sidewalkY, false);
  addBollard(-16.55, -8.3, WORLD.routeY, true);
  addBollard(-19.45, -8.3, WORLD.routeY, true);
  addBollard(20.8, -8.3, WORLD.routeY, true);
  addBollard(23.3, -8.3, WORLD.routeY, true);
  addBollard(-3.3, -8.35, WORLD.routeY, true);
  addBollard(3.3, -8.35, WORLD.routeY, true);

  // --- traffic cones ---
  const coneBody = cached('coneBody', () => new THREE.ConeGeometry(0.155, 0.56, 14));
  const coneBand = cached('coneBand', () => new THREE.CylinderGeometry(0.07, 0.1, 0.1, 14, 1, true));
  const addCone = (x, z, baseY, ry = 0) => {
    const g = new THREE.Group(); g.position.set(x, baseY, z); g.rotation.y = ry;
    addBox(g, 0.36, 0.035, 0.36, M.orange, 0, 0.018, 0);
    addMesh(g, coneBody, M.orange, 0, 0.3, 0);
    const band = addMesh(g, coneBand, M.white, 0, 0.3, 0);
    band.material = M.white;
    group.add(g);
  };
  addCone(-10.5, -8.32, WORLD.routeY, 0.3);
  addCone(-11.05, -8.5, WORLD.routeY, 1.1);
  addCone(3.15, -6.7, rampY(-6.7), 0.5);

  // --- notice board with local posters ---
  {
    const g = new THREE.Group();
    const bx = 3.1, bz = 4.02, by = slopeY(bz);
    g.position.set(bx, by, bz); g.rotation.y = -0.18;
    addBox(g, 0.07, 1.72, 0.07, M.woodDark, -0.58, 0.86, 0);
    addBox(g, 0.07, 1.72, 0.07, M.woodDark, 0.58, 0.86, 0);
    addBox(g, 1.3, 0.88, 0.05, M.woodDark, 0, 1.32, 0);
    addMesh(g, planeGeo(1.16, 0.74), M.poster, 0, 1.32, 0.032, 0, 0, 0, { cast: false });
    addBox(g, 1.4, 0.035, 0.16, M.wood, 0, 1.8, 0.04, 0.18, 0, 0);
    addBox(g, 0.6, 0.03, 0.1, M.wood, 0, 0.62, 0.03);
    group.add(g);
  }

  // --- planters & pots ---
  const bConc = new Bucket(), bSoil = new Bucket(), bLeaf = new Bucket(), bLeafL = new Bucket(), bPot = new Bucket();
  const planter = (x, z, ry = 0) => {
    const by = groundAt(x, z);
    bConc.add(boxGeo(0.92, 0.42, 0.42), mat4(x, by + 0.21, z, 0, ry, 0));
    bConc.add(boxGeo(0.98, 0.05, 0.48), mat4(x, by + 0.43, z, 0, ry, 0));
    bSoil.add(boxGeo(0.82, 0.04, 0.32), mat4(x, by + 0.44, z, 0, ry, 0));
    for (let i = 0; i < 3; i++) {
      const ox = (i - 1) * 0.28, oxr = ox * Math.cos(ry), ozr = -ox * Math.sin(ry);
      bLeaf.add(sphereGeo(1, 8, 6), mat4(x + oxr, by + 0.62, z + ozr, 0, 0, 0, 0.2, 0.2, 0.18));
      bLeafL.add(sphereGeo(1, 8, 6), mat4(x + oxr * 0.8, by + 0.74, z + ozr + 0.04, 0, 0, 0, 0.14, 0.13, 0.13));
    }
  };
  planter(3.06, 9.3); planter(3.06, 13.4); planter(3.06, 15.7);
  planter(-16.9, -7.82, Math.PI / 2); planter(23.6, -7.84, Math.PI / 2);
  const pot = (x, z, s = 1, flowers = false) => {
    const by = groundAt(x, z);
    bPot.cyl(0.19 * s, 0.14 * s, 0.32 * s, 12, x, by + 0.16 * s, z);
    bPot.cyl(0.2 * s, 0.2 * s, 0.035 * s, 12, x, by + 0.32 * s, z);
    bLeaf.add(sphereGeo(1, 8, 6), mat4(x, by + 0.52 * s, z, 0, 0, 0, 0.24 * s, 0.24 * s, 0.24 * s));
    bLeafL.add(sphereGeo(1, 8, 6), mat4(x + 0.08, by + 0.66 * s, z - 0.04, 0, 0, 0, 0.15 * s, 0.16 * s, 0.15 * s));
    if (flowers) bLeafL.add(sphereGeo(1, 6, 5), mat4(x - 0.1, by + 0.7 * s, z + 0.05, 0, 0, 0, 0.06, 0.06, 0.06));
  };
  pot(-15.7, -7.8, 1.0); pot(-20.35, -7.82, 0.9, true); pot(24.4, -7.86, 1.05, true); pot(20.9, -7.86, 0.85);
  pot(-17.2, -8.36, 0.75); pot(25.2, -8.3, 0.8, true); pot(2.98, 10.6, 0.7);

  // --- parked scooter & bicycle on the slope edge ---
  const scooter = makeScooter(M);
  scooter.position.set(3.06, slopeY(6.55), 6.55);
  scooter.rotation.y = 0.06;
  group.add(scooter);
  const bicycle = makeBicycle(M);
  bicycle.position.set(3.06, slopeY(7.75), 7.75);
  bicycle.rotation.set(0, -0.04, 0.09);
  group.add(bicycle);

  const add = (b, mat, name) => { const m = b.build(mat, { layer: LAYER.STATIC, name }); if (m) group.add(m); };
  add(bConc, M.concrete, 'planter-boxes');
  add(bSoil, M.soil, 'planter-soil');
  add(bLeaf, M.leaf, 'planter-shrubs');
  add(bLeafL, M.leafLight, 'planter-shrubs-light');
  add(bPot, new THREE.MeshStandardMaterial({ color: 0xa85c3a, roughness: 0.8 }), 'flower-pots');
}

function makeScooter(M) {
  const g = new THREE.Group();
  const wheel = cached('scooterWheel', () => new THREE.TorusGeometry(0.2, 0.062, 8, 18));
  addMesh(g, wheel, M.rubber, 0, 0.265, 0.52, 0, Math.PI / 2, 0);
  addMesh(g, wheel, M.rubber, 0, 0.265, -0.5, 0, Math.PI / 2, 0);
  addCyl(g, 0.15, 0.15, 0.075, 12, M.steelGalv, 0, 0.265, 0.52, 0, 0, Math.PI / 2);
  addCyl(g, 0.15, 0.15, 0.075, 12, M.steelGalv, 0, 0.265, -0.5, 0, 0, Math.PI / 2);
  addRBox(g, 0.34, 0.62, 0.13, 0.05, M.paintBlack, 0, 0.64, 0.43, -0.2, 0, 0);
  addRBox(g, 0.17, 0.12, 0.46, 0.05, M.steelBlack, 0, 0.5, 0.52);
  addCyl(g, 0.022, 0.022, 0.56, 8, M.steelGalv, 0.07, 0.52, 0.48, 0.25, 0, 0);
  addCyl(g, 0.022, 0.022, 0.56, 8, M.steelGalv, -0.07, 0.52, 0.48, 0.25, 0, 0);
  addCyl(g, 0.02, 0.02, 0.62, 8, M.steelBlack, 0, 0.98, 0.34, 0, 0, Math.PI / 2);
  addCyl(g, 0.03, 0.03, 0.12, 8, M.rubber, 0.26, 0.98, 0.34, 0, 0, Math.PI / 2);
  addCyl(g, 0.03, 0.03, 0.12, 8, M.rubber, -0.26, 0.98, 0.34, 0, 0, Math.PI / 2);
  addCyl(g, 0.085, 0.075, 0.12, 12, M.steelBlack, 0, 0.92, 0.4, Math.PI / 2, 0, 0);
  addCyl(g, 0.065, 0.065, 0.02, 12, M.chrome, 0, 0.92, 0.465, Math.PI / 2, 0, 0);
  addRBox(g, 0.3, 0.1, 0.5, 0.04, M.steelBlack, 0, 0.36, 0.14);
  addRBox(g, 0.28, 0.34, 0.62, 0.1, M.steelBlack, 0, 0.52, -0.28);
  addRBox(g, 0.27, 0.09, 0.52, 0.04, M.rubber, 0, 0.75, -0.22);
  addBox(g, 0.3, 0.03, 0.3, M.steelGalv, 0, 0.76, -0.6);
  addRBox(g, 0.38, 0.34, 0.36, 0.05, M.plasticGrey, 0, 0.95, -0.66);
  addBox(g, 0.4, 0.03, 0.38, M.steelBlack, 0, 1.13, -0.66);
  addCyl(g, 0.008, 0.008, 0.22, 6, M.steelGalv, 0.24, 1.08, 0.36);
  addCyl(g, 0.008, 0.008, 0.22, 6, M.steelGalv, -0.24, 1.08, 0.36);
  addBox(g, 0.1, 0.07, 0.02, M.steelBlack, 0.26, 1.2, 0.36);
  addBox(g, 0.1, 0.07, 0.02, M.steelBlack, -0.26, 1.2, 0.36);
  addCyl(g, 0.018, 0.018, 0.34, 6, M.steelGalv, 0.2, 0.16, -0.1, 0.2, 0, -0.45);
  addCyl(g, 0.045, 0.045, 0.55, 10, M.steelDark, 0.17, 0.28, -0.35, Math.PI / 2, 0, 0);
  return g;
}

function makeBicycle(M) {
  const g = new THREE.Group();
  const wheel = cached('bikeWheel', () => new THREE.TorusGeometry(0.31, 0.022, 6, 22));
  addMesh(g, wheel, M.rubber, 0, 0.33, 0.52, 0, Math.PI / 2, 0);
  addMesh(g, wheel, M.rubber, 0, 0.33, -0.5, 0, Math.PI / 2, 0);
  const P = (x, y, z) => new THREE.Vector3(x, y, z);
  const S = (a, b, r = 0.016, mat = M.steelGalv) => addMesh(g, strutGeo(a, b, r, 6), mat);
  S(P(0, 0.33, -0.5), P(0, 0.86, -0.2));
  S(P(0, 0.86, -0.2), P(0, 0.82, 0.3));
  S(P(0, 0.36, -0.02), P(0, 0.82, 0.3));
  S(P(0, 0.33, -0.5), P(0, 0.36, -0.02));
  S(P(0, 0.36, -0.02), P(0, 0.86, -0.2));
  S(P(0, 0.86, 0.36), P(0, 0.33, 0.52));
  S(P(0, 0.86, 0.36), P(0, 0.99, 0.32));
  S(P(-0.26, 0.99, 0.3), P(0.26, 0.99, 0.3), 0.014, M.steelBlack);
  addRBox(g, 0.14, 0.05, 0.26, 0.02, M.rubber, 0, 0.9, -0.24);
  addBox(g, 0.3, 0.2, 0.24, M.steelGalv, 0, 0.82, 0.58);
  addBox(g, 0.26, 0.02, 0.2, M.steelDark, 0, 0.73, 0.58);
  addCyl(g, 0.055, 0.055, 0.03, 12, M.steelGalv, 0, 0.33, -0.5, 0, 0, Math.PI / 2);
  addCyl(g, 0.055, 0.055, 0.03, 12, M.steelGalv, 0, 0.33, 0.52, 0, 0, Math.PI / 2);
  S(P(0.02, 0.33, -0.1), P(0.16, 0.02, -0.2), 0.014);
  return g;
}

// ---------------------------------------------------------------------------
// 8. Vehicles (Route 134 parked + moving, waiting kei car on the slope)
// ---------------------------------------------------------------------------
function makePlateTexture(kei, T) {
  return canvasTex(256, 128, (ctx, w, h) => {
    ctx.fillStyle = kei ? '#efc41f' : '#f2f2ec'; ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = kei ? '#1a1a1a' : '#1f5e3c'; ctx.lineWidth = 6; ctx.strokeRect(5, 5, w - 10, h - 10);
    ctx.fillStyle = kei ? '#161616' : '#1f5e3c'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.font = `700 34px ${JP_FONT}`; ctx.fillText('鎌倉 580', w / 2, 34);
    ctx.font = `900 64px Arial, Helvetica, sans-serif`; ctx.fillText(kei ? '· 42-18' : '· 7-25', w / 2, 88);
  });
}

function buildCarModel(M, T, opt, layer = LAYER.STATIC) {
  const g = new THREE.Group();
  const {
    L, W, H, wheelR = 0.3, wb = 2.5, color = 0xe8e8e4, metalness = 0.35, roughness = 0.32,
    kind = 'compact', kei = false
  } = opt;
  const paintMat = new THREE.MeshPhysicalMaterial({
    color, metalness, roughness, clearcoat: 0.8, clearcoatRoughness: 0.08, envMapIntensity: 1.3
  });
  const bPaint = new Bucket(), bDark = new Bucket(), bTire = new Bucket(), bHub = new Bucket();
  const bHead = new Bucket(), bTail = new Bucket(), bAmber = new Bucket(), bChrome = new Bucket(), bGlass = new Bucket();

  const isVan = kind === 'van' || kind === 'minivan';
  const isTruck = kind === 'truck';
  const beltY = isVan ? 1.0 : isTruck ? 1.02 : 0.94;
  const floorY = wheelR * 0.72;
  const bodyH = beltY - floorY;

  // wheels + dark arch discs
  const tireGeo = cached(`tire:${wheelR}`, () => { const t = new THREE.CylinderGeometry(wheelR, wheelR, 0.2, 18); t.rotateX(Math.PI / 2); return t; });
  const hubGeo = cached(`hub:${wheelR}`, () => { const t = new THREE.CylinderGeometry(wheelR * 0.58, wheelR * 0.58, 0.21, 12); t.rotateX(Math.PI / 2); return t; });
  const archGeo = cached(`arch:${wheelR}`, () => { const t = new THREE.CylinderGeometry(wheelR + 0.07, wheelR + 0.07, 0.05, 16); t.rotateX(Math.PI / 2); return t; });
  const wz = W / 2 - 0.09;
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const wx = sx * wb / 2, wzs = sz * wz;
    bTire.add(tireGeo, mat4(wx, wheelR, wzs));
    bHub.add(hubGeo, mat4(wx, wheelR, wzs));
    bDark.add(archGeo, mat4(wx, wheelR + 0.02, sz * (W / 2 - 0.015)));
  }

  // lower body
  const lower = addRBox(g, L, bodyH, W, 0.1, paintMat, 0, floorY + bodyH / 2, 0, 0, 0, 0, {}, 2);
  lower.name = 'car-body';

  // greenhouse
  let cx = 0, cl = 2.6;
  if (isTruck) {
    // cab-over kei truck: cab at the front, flat bed behind
    const cabX = L / 2 - 0.72;
    addRBox(g, 1.45, bodyH, W, 0.1, paintMat, cabX, floorY + bodyH / 2, 0, 0, 0, 0, {}, 2);
    const ch = H - beltY - 0.04;
    addRBox(g, 1.34, ch, W - 0.1, 0.12, M.glassCar, cabX - 0.04, beltY + ch / 2 - 0.02, 0, 0, 0, 0, {}, 2);
    addRBox(g, 1.3, 0.07, W - 0.04, 0.04, paintMat, cabX - 0.04, H - 0.04, 0);
    for (const sz of [-1, 1]) bPaint.box(0.09, ch - 0.03, 0.05, cabX - 0.68, beltY + ch / 2, sz * (W / 2 - 0.075));
    bPaint.box(0.09, ch - 0.03, W - 0.1, cabX - 0.04, beltY + ch / 2, 0); // rear cab pillar panel
    // bed
    const bedL = L - 1.62;
    bDark.box(bedL, 0.14, W - 0.3, -0.74, floorY + 0.44, 0);
    bPaint.box(bedL, 0.06, W - 0.04, -0.74, floorY + 0.52, 0);
    for (const sz of [-1, 1]) bPaint.box(bedL, 0.3, 0.04, -0.74, floorY + 0.69, sz * (W / 2 - 0.04));
    bPaint.box(0.04, 0.3, W - 0.04, -L / 2 + 0.03, floorY + 0.69, 0);
    bDark.box(0.06, 0.32, W - 0.1, L / 2 - 1.44, floorY + 0.68, 0);
  } else {
    cl = kind === 'kei' ? 2.35 : kind === 'compact' ? 2.55 : kind === 'minivan' ? 3.25 : 3.0;
    cx = kind === 'compact' ? -0.28 : kind === 'kei' ? -0.12 : -0.06;
    const ch = H - beltY - 0.05;
    addRBox(g, cl, ch, W - 0.12, 0.15, M.glassCar, cx, beltY + ch / 2 - 0.02, 0, 0, 0, 0, {}, 2);
    addRBox(g, cl - 0.02, 0.09, W - 0.03, 0.045, paintMat, cx, H - 0.048, 0);
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      bPaint.box(0.13, ch - 0.04, 0.06, cx + sx * (cl / 2 - 0.1), beltY + ch / 2 - 0.02, sz * (W / 2 - 0.08));
    }
    // B/C pillars, waist trim and roof rails break up the glass band
    for (const sz of [-1, 1]) {
      for (const px of [cx - cl * 0.17, cx + cl * 0.17]) bPaint.box(0.085, ch - 0.04, 0.05, px, beltY + ch / 2 - 0.02, sz * (W / 2 - 0.08));
      bChrome.box(cl - 0.24, 0.022, 0.02, cx, beltY + 0.012, sz * (W / 2 - 0.072));
      if (kind === 'van' || kind === 'minivan') bDark.box(cl - 0.3, 0.035, 0.035, cx, H + 0.035, sz * (W / 2 - 0.16));
    }
    if (kind === 'compact' || kind === 'minivan') {
      // raked windshield and rear glass
      const rake = kind === 'compact' ? 0.62 : 0.45;
      const wl = Math.hypot(ch, rake);
      const ang = Math.atan2(rake, ch);
      bGlass.add(boxGeo(0.05, wl, W - 0.22), mat4(cx + cl / 2 + rake / 2, beltY + ch / 2 - 0.03, 0, 0, 0, -ang));
      const rr = kind === 'compact' ? 0.38 : 0.22;
      const rl = Math.hypot(ch, rr);
      const ra = Math.atan2(rr, ch);
      bGlass.add(boxGeo(0.05, rl, W - 0.24), mat4(cx - cl / 2 - rr / 2, beltY + ch / 2 - 0.03, 0, 0, 0, ra));
    }
  }

  // bumpers, grille, trim
  bDark.box(0.12, 0.17, W + 0.03, L / 2 - 0.03, floorY + 0.07, 0);
  bDark.box(0.12, 0.17, W + 0.03, -L / 2 + 0.03, floorY + 0.07, 0);
  bDark.box(0.04, 0.11, W * 0.42, L / 2 + 0.012, beltY - 0.27, 0);
  bChrome.box(0.045, 0.025, W * 0.4, L / 2 + 0.014, beltY - 0.215, 0);
  for (const sz of [-1, 1]) bDark.box(L * 0.78, 0.035, 0.02, 0, beltY - 0.36, sz * (W / 2 + 0.006));

  // lights
  for (const sz of [-1, 1]) {
    bHead.box(0.05, 0.14, 0.27, L / 2 + 0.012, beltY - 0.18, sz * (W / 2 - 0.25));
    bAmber.box(0.055, 0.09, 0.07, L / 2 + 0.006, beltY - 0.18, sz * (W / 2 - 0.055));
    bTail.box(0.05, 0.16, 0.2, -L / 2 - 0.012, beltY - 0.18, sz * (W / 2 - 0.2));
    bAmber.box(0.05, 0.07, 0.06, -L / 2 - 0.008, beltY - 0.18, sz * (W / 2 - 0.07));
  }

  // mirrors, handles, seams
  const mirrorX = isTruck ? L / 2 - 0.2 : cx + cl / 2 - 0.12;
  for (const sz of [-1, 1]) {
    bPaint.box(0.11, 0.095, 0.15, mirrorX, beltY + 0.13, sz * (W / 2 + 0.07));
    bChrome.box(0.15, 0.028, 0.02, cx - 0.42, beltY - 0.13, sz * (W / 2 + 0.008));
    bChrome.box(0.15, 0.028, 0.02, cx + 0.5, beltY - 0.13, sz * (W / 2 + 0.008));
    bDark.box(0.014, bodyH - 0.14, 0.014, cx - 0.42, floorY + bodyH / 2 + 0.03, sz * (W / 2 + 0.004));
    bDark.box(0.014, bodyH - 0.14, 0.014, cx + 0.5, floorY + bodyH / 2 + 0.03, sz * (W / 2 + 0.004));
  }
  if (!isTruck) {
    bDark.cyl(0.01, 0.014, 0.5, 5, cx - cl / 2 + 0.25, H + 0.2, -W / 2 + 0.25, 0.25, 0, 0.12);
  }

  // licence plates
  const plateMat = plateMatFor(kei, T);
  addMesh(g, planeGeo(0.34, 0.17), plateMat, L / 2 + 0.065, floorY + 0.2, 0, 0, Math.PI / 2, 0, { cast: false });
  addMesh(g, planeGeo(0.34, 0.17), plateMat, -L / 2 - 0.065, floorY + 0.2, 0, 0, -Math.PI / 2, 0, { cast: false });
  bDark.box(0.02, 0.2, 0.38, L / 2 + 0.05, floorY + 0.2, 0);
  bDark.box(0.02, 0.2, 0.38, -L / 2 - 0.05, floorY + 0.2, 0);

  const add = (b, mat, name, cast = true, receive = true) => {
    const m = b.build(mat, { cast, receive, layer, name });
    if (m) g.add(m);
  };
  add(bPaint, paintMat, 'car-paint-trim');
  add(bGlass, M.glassCar, 'car-windshields');
  add(bDark, M.steelBlack, 'car-dark');
  add(bTire, M.rubber, 'car-tires');
  add(bHub, M.steelGalv, 'car-hubs', false, false);
  add(bHead, M.carHead, 'car-headlamps', false, false);
  add(bTail, M.carTail, 'car-taillamps', false, false);
  add(bAmber, M.carAmber, 'car-ambers', false, false);
  add(bChrome, M.chrome, 'car-chrome', false, false);
  return g;
}

let _plateWhite = null, _plateYellow = null;
function plateMatFor(kei, T) {
  if (!_plateWhite) {
    _plateWhite = new THREE.MeshStandardMaterial({ map: makePlateTexture(false, T), roughness: 0.45, metalness: 0.1 });
    _plateYellow = new THREE.MeshStandardMaterial({ map: makePlateTexture(true, T), roughness: 0.45, metalness: 0.1 });
  }
  return kei ? _plateYellow : _plateWhite;
}

function buildVehicles(M, T, group) {
  const movers = [];

  // parked white kei van on the sea-side edge of Route 134
  const van = buildCarModel(M, T, { kind: 'van', L: 3.4, W: 1.48, H: 1.9, wheelR: 0.29, wb: 2.42, color: 0xe9e9e3, metalness: 0.15, roughness: 0.3, kei: true }, LAYER.STATIC);
  van.position.set(-13.0, WORLD.routeY, -17.3);
  van.rotation.y = 0.015;
  group.add(van);

  // parked silver compact
  const compact = buildCarModel(M, T, { kind: 'compact', L: 4.15, W: 1.7, H: 1.5, wheelR: 0.31, wb: 2.55, color: 0xb9bdc0, metalness: 0.75, roughness: 0.3 }, LAYER.STATIC);
  compact.position.set(21.6, WORLD.routeY, -17.35);
  compact.rotation.y = -0.02;
  group.add(compact);

  // parked white kei truck (inland lane edge)
  const truck = buildCarModel(M, T, { kind: 'truck', L: 3.4, W: 1.48, H: 1.78, wheelR: 0.28, wb: 1.95, color: 0xe6e7e4, metalness: 0.15, roughness: 0.34, kei: true }, LAYER.STATIC);
  truck.position.set(-35.0, WORLD.routeY, -9.95);
  truck.rotation.y = Math.PI;
  group.add(truck);

  // moving: dark minivan heading east (-X) in the inland lane
  const minivan = buildCarModel(M, T, { kind: 'minivan', L: 4.65, W: 1.76, H: 1.86, wheelR: 0.33, wb: 2.85, color: 0x1d242b, metalness: 0.55, roughness: 0.3 }, LAYER.DYNAMIC);
  minivan.position.set(38, WORLD.routeY, -11.3);
  minivan.rotation.y = Math.PI;
  group.add(minivan);
  movers.push({ obj: minivan, z: -11.3, dir: -1, speed: 8.2, x: 38, span: 80 });

  // moving: white compact heading west (+X) in the sea-side lane
  const white = buildCarModel(M, T, { kind: 'compact', L: 4.05, W: 1.68, H: 1.48, wheelR: 0.3, wb: 2.5, color: 0xe8e8e3, metalness: 0.2, roughness: 0.3 }, LAYER.DYNAMIC);
  white.position.set(-46, WORLD.routeY, -16.2);
  white.rotation.y = 0;
  group.add(white);
  movers.push({ obj: white, z: -16.2, dir: 1, speed: 8.6, x: -46, span: 80 });

  // moving: small silver hatch heading east (-X), offset phase
  const silver = buildCarModel(M, T, { kind: 'kei', L: 3.38, W: 1.46, H: 1.56, wheelR: 0.28, wb: 2.35, color: 0xa9aeb2, metalness: 0.65, roughness: 0.32, kei: true }, LAYER.DYNAMIC);
  silver.position.set(-6, WORLD.routeY, -12.0);
  silver.rotation.y = Math.PI;
  group.add(silver);
  movers.push({ obj: silver, z: -12.0, dir: -1, speed: 7.4, x: -6, span: 80 });

  // white kei car waiting on the slope near the crossing (static, layer 0)
  const waiting = new THREE.Group();
  const waitingModel = buildCarModel(M, T, { kind: 'kei', L: 3.38, W: 1.46, H: 1.62, wheelR: 0.28, wb: 2.36, color: 0xeceae2, metalness: 0.18, roughness: 0.3, kei: true }, LAYER.STATIC);
  waitingModel.rotation.z = -Math.atan(WORLD.slopeGradient);
  waiting.add(waitingModel);
  waiting.position.set(-1.74, slopeY(9.7), 9.7);
  waiting.rotation.y = Math.PI / 2; // faces downhill (-Z), in the east lane
  waiting.name = 'waiting-kei-car';
  group.add(waiting);

  return { movers, waitingCar: waiting };
}

// ---------------------------------------------------------------------------
// 9. Vegetation & small life (pedestrians, palms, grass, gulls)
// ---------------------------------------------------------------------------
function makePerson(M, o = {}) {
  const g = new THREE.Group();
  const { shirt = M.clothWhite, pants = M.clothNavy, height = 1.68, hat = false, bag = false, skirt = false } = o;
  const s = height / 1.68;
  for (const sx of [-0.085, 0.085]) {
    if (skirt) addCyl(g, 0.068 * s, 0.058 * s, 0.62 * s, 8, M.skin, sx * s, 0.33 * s, 0);
    else addCyl(g, 0.075 * s, 0.062 * s, 0.84 * s, 8, pants, sx * s, 0.43 * s, 0);
    addBox(g, 0.1 * s, 0.07 * s, 0.24 * s, M.rubber, sx * s, 0.035 * s, 0.035 * s);
  }
  if (skirt) addCyl(g, 0.2 * s, 0.29 * s, 0.5 * s, 10, shirt, 0, 0.84 * s, 0);
  addRBox(g, 0.38 * s, 0.56 * s, 0.23 * s, 0.09 * s, shirt, 0, 1.14 * s, 0);
  for (const sx of [-0.235, 0.235]) {
    addCyl(g, 0.052 * s, 0.044 * s, 0.56 * s, 8, skirt ? M.skin : shirt, sx * s, 1.1 * s, 0.01, 0, 0, sx > 0 ? -0.09 : 0.09);
  }
  addCyl(g, 0.045 * s, 0.05 * s, 0.08 * s, 8, M.skin, 0, 1.44 * s, 0);
  addMesh(g, sphereGeo(0.108 * s, 14, 10), M.skin, 0, 1.56 * s, 0.01);
  addMesh(g, cached('hairCap', () => new THREE.SphereGeometry(0.117, 14, 8, 0, Math.PI * 2, 0, Math.PI * 0.56)), M.steelBlack, 0, 1.572 * s, -0.006, -0.22, 0, 0);
  if (hat) {
    addCyl(g, 0.17 * s, 0.17 * s, 0.025 * s, 14, M.clothBeige, 0, 1.655 * s, 0);
    addCyl(g, 0.1 * s, 0.112 * s, 0.09 * s, 12, M.clothBeige, 0, 1.705 * s, 0);
  }
  if (bag) addRBox(g, 0.3 * s, 0.34 * s, 0.14 * s, 0.05, M.steelBlack, 0, 1.15 * s, -0.19 * s);
  return g;
}

function makeGull(M) {
  const g = new THREE.Group();
  const body = addMesh(g, sphereGeo(0.12, 8, 6), M.gull, 0, 0, 0);
  body.scale.set(2.3, 0.85, 0.9);
  addMesh(g, sphereGeo(0.072, 8, 6), M.gull, 0.25, 0.03, 0);
  addMesh(g, cached('gullBeak', () => new THREE.ConeGeometry(0.024, 0.14, 6)), M.orange, 0.37, 0.015, 0, 0, 0, -Math.PI / 2);
  addBox(g, 0.24, 0.02, 0.16, M.gull, -0.3, 0, 0);
  const wings = [];
  for (const sz of [-1, 1]) {
    const w = new THREE.Group();
    w.position.set(0.02, 0.04, sz * 0.08);
    addBox(w, 0.28, 0.024, 0.56, M.gull, 0, 0, sz * 0.28);
    addBox(w, 0.18, 0.02, 0.34, M.gullTip, -0.02, 0, sz * 0.7);
    g.add(w);
    wings.push({ node: w, sign: sz });
  }
  g.userData.wings = wings;
  return g;
}

function makePalm(M, x, z, baseY, height = 3.8) {
  const g = new THREE.Group();
  g.position.set(x, baseY, z);
  const bTrunk = new Bucket(), bFrond = new Bucket();
  const segs = 4;
  let prev = new THREE.Vector3(0, 0, 0);
  for (let i = 1; i <= segs; i++) {
    const t = i / segs;
    const p = new THREE.Vector3(0.24 * t * t, height * t, 0.1 * t * t);
    bTrunk.strut(prev, p, 0.155 - 0.05 * t, 8);
    prev = p;
  }
  const top = prev.clone();
  bTrunk.add(sphereGeo(0.21, 10, 8), mat4(top.x, top.y, top.z));
  const frondGeo = cached('palmFrondFeather', () => {
    // feathery frond: rachis along +Y with drooping paired leaflets
    const pos = [], idx = [];
    const L = 2.5, W = 0.5;
    const spine = (t) => [0, L * t, -0.85 * t * t];
    const NS = 6;
    for (let i = 0; i <= NS; i++) {
      const t = i / NS; const [, y, z] = spine(t); const w = 0.02 * (1 - 0.6 * t);
      pos.push(-w, y, z, w, y, z);
    }
    for (let i = 0; i < NS; i++) { const k = i * 2; idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2); }
    const NL = 14;
    for (let i = 0; i < NL; i++) {
      const t = 0.1 + (i / (NL - 1)) * 0.88;
      const [px, py, pz] = spine(t);
      const env = Math.pow(Math.sin(Math.PI * clamp(t * 0.88 + 0.08, 0, 1)), 0.55);
      const len = (0.26 + W) * (0.5 + 0.6 * env) * (1 - 0.2 * t);
      for (const sd of [-1, 1]) {
        const s0 = pos.length / 3;
        const bw = 0.05;
        pos.push(px - bw, py, pz, px + bw, py, pz, px + sd * len * 0.9, py + len * 0.42, pz - len * 0.55);
        if (sd === 1) idx.push(s0, s0 + 1, s0 + 2); else idx.push(s0 + 1, s0, s0 + 2);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setIndex(idx); geo.computeVertexNormals();
    return geo;
  });
  const n = 13;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 + (i % 2) * 0.17;
    const tilt = 0.9 + (i % 3) * 0.3;
    bFrond.add(frondGeo, mat4(top.x, top.y - 0.06, top.z, tilt, a, 0, 1, 1, 1, 'YXZ'));
  }
  const tm = bTrunk.build(M.trunk, { layer: LAYER.STATIC, name: 'palm-trunk' });
  const fm = bFrond.build(M.leafPalm, { layer: LAYER.STATIC, name: 'palm-fronds' });
  if (tm) g.add(tm);
  if (fm) g.add(fm);
  return g;
}

function buildLife(M, T, group) {
  // --- distant static figures on the sea-side promenade (kept far from the classic view corridor) ---
  const p3 = makePerson(M, { shirt: M.clothDenim, pants: M.clothNavy, height: 1.72 });
  p3.position.set(-27.4, WORLD.sidewalkY, -19.55); p3.rotation.y = Math.PI + 0.5; p3.scale.setScalar(0.97); group.add(p3);
  const p4 = makePerson(M, { shirt: M.clothWhite, pants: M.clothNavy, height: 1.66, hat: true });
  p4.position.set(-25.6, WORLD.sidewalkY, -19.7); p4.rotation.y = -0.6; p4.scale.setScalar(0.96); group.add(p4);

  // --- small palms near the shops ---
  group.add(makePalm(M, -16.2, -7.2, WORLD.routeY, 3.9));
  group.add(makePalm(M, 9.6, -7.25, WORLD.routeY, 3.4));

  // --- grass tufts along kerbs / wall feet ---
  const bGrass = new Bucket();
  const tuftGeo = cached('grassTuft', () => new THREE.ConeGeometry(0.02, 0.26, 4));
  const r = rng(7);
  const tuft = (x, y, z) => {
    for (let i = 0; i < 5; i++) {
      const a = r() * Math.PI * 2, d = r() * 0.09, h = 0.7 + r() * 0.6;
      bGrass.add(tuftGeo, mat4(x + Math.cos(a) * d, y + 0.11 * h, z + Math.sin(a) * d, (r() - 0.5) * 0.7, a, (r() - 0.5) * 0.7, 1, h, 1));
    }
  };
  for (let i = 0; i < 16; i++) { const z = 4.6 + r() * 14.5; tuft(3.33 + r() * 0.05, slopeY(z), z); }
  for (let i = 0; i < 10; i++) { const z = 4.8 + r() * 13; tuft(-3.3 + r() * 0.04, slopeY(z), z); }
  for (let i = 0; i < 12; i++) { const x = -44 + r() * 88; tuft(x, WORLD.routeY, -8.52 + r() * 0.06); }
  for (let i = 0; i < 8; i++) { const x = -30 + r() * 60; tuft(x, WORLD.sidewalkY, -19.25 + r() * 0.1); }
  const gm = bGrass.build(M.leafLight, { layer: LAYER.STATIC, name: 'grass-tufts', cast: false });
  if (gm) group.add(gm);

  // --- seagulls circling high above the bay (dynamic) ---
  const defs = [
    { cx: -6, cz: -34, r: 17, y: 21.5, w: 0.22, ph: 0.0, flap: 3.1 },
    { cx: 9, cz: -41, r: 22, y: 25.5, w: -0.17, ph: 2.1, flap: 2.7 },
    { cx: -19, cz: -29, r: 12, y: 18.5, w: 0.27, ph: 4.0, flap: 3.5 }
  ];
  const gulls = defs.map((d) => {
    const obj = makeGull(M);
    setLayerRecursive(obj, LAYER.DYNAMIC);
    group.add(obj);
    return { ...d, obj };
  });

  return { gulls };
}

// ---------------------------------------------------------------------------
// createProps — public API
// ---------------------------------------------------------------------------
export function createProps(scene, textures) {
  const T = textures || {};
  const M = createMaterials(T);
  const group = new THREE.Group();
  group.name = 'props';

  // 1. barriers
  const barriers = buildBarriers(M);
  for (const b of barriers) group.add(b.root);

  // 2. signal posts (static parts merged, lenses/arrows dynamic)
  const sig = buildSignals(M, T);
  for (const p of sig.posts) group.add(p.root);
  const addB = (bucket, mat, layer, name, cast = true, receive = true) => {
    const m = bucket.build(mat, { cast, receive, layer, name });
    if (m) group.add(m);
    return m;
  };
  const sB = sig.buckets;
  addB(sB.bSteel, M.steelDark, LAYER.STATIC, 'signal-steel');
  addB(sB.bSleeve, M.poleSleeve, LAYER.STATIC, 'signal-sleeves');
  addB(sB.bCross, M.crossbuck, LAYER.STATIC, 'signal-crossbucks');
  addB(sB.bGrey, M.plasticGrey, LAYER.STATIC, 'signal-grey');
  addB(sB.bConc, M.concrete, LAYER.STATIC, 'signal-footings');
  addB(sB.bVisor, M.steelBlackDS, LAYER.STATIC, 'signal-visors');
  addB(sB.bPlateFude, sig.mats.plateFudeMat, LAYER.STATIC, 'signal-plates', false, false);
  addB(sB.bPlateName, sig.mats.plateNameMat, LAYER.STATIC, 'signal-nameplates', false, false);
  addB(sB.bLampA, M.redLampA, LAYER.DYNAMIC, 'signal-lamps-a', false, false);
  addB(sB.bLampB, M.redLampB, LAYER.DYNAMIC, 'signal-lamps-b', false, false);
  addB(sB.bArrow, M.arrow, LAYER.DYNAMIC, 'signal-arrows', false, false);

  // 3. train
  const tr = buildTrain(M, T);
  group.add(tr.train);

  // 4. catenary
  buildCatenary(M, group);

  // 5. utility poles + wires
  buildUtility(M, T, group);

  // 6. railings
  buildRailings(M, group);

  // 7. signs, mirrors, vending, furniture
  buildFurniture(M, T, group);

  // 8. vehicles
  const veh = buildVehicles(M, T, group);

  // 9. vegetation & small life
  const life = buildLife(M, T, group);

  scene.add(group);

  // -------------------------------------------------------------------------
  // Crossing / train controller
  // -------------------------------------------------------------------------
  const cross = {
    state: 'idle', stateT: 0, arm: 0,
    mode: 'auto', manualActive: false, phaseActive: false, phase: 0,
    frozen: false, phaseX: TRAIN_START_X, cycleTime: 0, soundEnabled: false
  };

  const autoTrainX = (tc) => {
    if (tc < 16.2) {
      return TRAIN_START_X - TRAIN_SPEED * tc + 0.9 * smoothstep(0, 5, tc) - 0.9 * smoothstep(5, 10, tc);
    }
    return TRAIN_START_X + (CYCLE - tc) * TRAIN_WAIT_SPEED;
  };

  function advanceCrossing(desired, d) {
    cross.stateT += d;
    switch (cross.state) {
      case 'idle':
        if (desired) { cross.state = 'warning'; cross.stateT = 0; }
        break;
      case 'warning':
        if (!desired) { cross.state = 'idle'; cross.stateT = 0; }
        else if (cross.stateT >= T_WARN) { cross.state = 'lowering'; cross.stateT = 0; }
        break;
      case 'lowering':
        if (!desired) { cross.state = 'raising'; cross.stateT = 0; }
        else {
          cross.arm = Math.min(1, cross.arm + d / T_MOVE);
          if (cross.arm >= 1) { cross.state = 'closed'; cross.stateT = 0; }
        }
        break;
      case 'closed':
        if (!desired) { cross.state = 'raising'; cross.stateT = 0; }
        break;
      case 'raising':
        if (desired) { cross.state = 'lowering'; cross.stateT = 0; }
        else {
          cross.arm = Math.max(0, cross.arm - d / T_MOVE);
          if (cross.arm <= 0) { cross.state = 'idle'; cross.stateT = 0; }
        }
        break;
    }
    const e = cross.arm * cross.arm * (3 - 2 * cross.arm);
    for (const b of barriers) b.arm.rotation.z = lerp(b.upright, b.lowered, e);
  }

  function applyLamps(t) {
    const active = cross.state !== 'idle';
    const p = ((t * 1.0) % 1 + 1) % 1;
    const on = (x) => smoothstep(0.0, 0.05, x) * (1 - smoothstep(0.45, 0.5, x));
    const a = active ? on(p) : 0;
    const b = active ? on((p + 0.5) % 1) : 0;
    M.redLampA.emissiveIntensity = RED_OFF + (RED_ON - RED_OFF) * a;
    M.redLampB.emissiveIntensity = RED_OFF + (RED_ON - RED_OFF) * b;
    M.arrow.emissiveIntensity = active ? 3.2 : 0.06;
    const glow = active ? 1.1 + 2.3 * Math.max(a, b) : 0;
    for (const l of sig.lights) l.intensity = glow;
  }

  let simT = 0;

  function computeTimeToTrain() {
    if (cross.frozen) return cross.phaseX > 0 ? cross.phaseX / TRAIN_SPEED : 0;
    const tc = cross.cycleTime;
    if (tc <= TRAIN_PASS_T) return Math.max(0, TRAIN_PASS_T - tc);
    if (tc < 11.2) return 0;
    return (CYCLE - tc) + TRAIN_PASS_T;
  }

  function reset() {
    cross.frozen = false;
    cross.mode = 'auto';
    cross.manualActive = false;
    cross.phaseActive = false;
    cross.phase = 0;
    cross.cycleTime = 0;
    cross.state = 'warning';
    cross.stateT = 0;
    cross.arm = 0;
    tr.train.position.x = TRAIN_START_X;
    advanceCrossing(true, 0);
    applyLamps(simT);
  }

  function setTrainPhase(p) {
    let ph = Number(p);
    if (!isFinite(ph)) ph = 0;
    ph = ((ph % 1) + 1) % 1;
    cross.mode = 'phase';
    cross.frozen = true;
    cross.phase = ph;
    cross.phaseX = 80 - 160 * ph;
    cross.phaseActive = ph >= 0.30 && ph <= 0.68;
    tr.train.position.x = cross.phaseX;
    if (cross.phaseActive) { cross.state = 'closed'; cross.arm = 1; }
    else { cross.state = 'idle'; cross.arm = 0; }
    cross.stateT = 0;
    const e = cross.arm * cross.arm * (3 - 2 * cross.arm);
    for (const b of barriers) b.arm.rotation.z = lerp(b.upright, b.lowered, e);
    applyLamps(simT);
  }

  const crossing = {
    setActive(v) { cross.mode = 'manual'; cross.manualActive = !!v; },
    isActive() { return cross.state !== 'idle'; },
    trigger() {
      cross.frozen = false;
      cross.mode = 'auto';
      const midPass = cross.cycleTime > 0.5 && cross.cycleTime < 11.2;
      if (!midPass) {
        cross.cycleTime = 0;
        tr.train.position.x = TRAIN_START_X;
        if (cross.state === 'idle' || cross.state === 'raising') { cross.state = 'warning'; cross.stateT = 0; }
      } else if (cross.state === 'idle') {
        cross.state = 'warning'; cross.stateT = 0;
      }
    },
    setSoundEnabled(v) { cross.soundEnabled = !!v; },
    get soundEnabled() { return cross.soundEnabled; },
    get state() { return cross.state; },
    get timeToTrain() { return computeTimeToTrain(); },
    get armProgress() { return cross.arm; },
    get mode() { return cross.mode; }
  };

  // optional WebAudio bell (off by default: main.js already synthesises its own crossing bell)
  const bell = { ctx: null, master: null, bp: null, next: 0 };
  function ensureAudio() {
    if (typeof window === 'undefined' || bell.ctx) {
      if (bell.ctx && bell.ctx.state === 'suspended') bell.ctx.resume().catch(() => {});
      return;
    }
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      const ctx = new AC();
      const master = ctx.createGain(); master.gain.value = 0; master.connect(ctx.destination);
      const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1150; bp.Q.value = 2.0; bp.connect(master);
      bell.ctx = ctx; bell.master = master; bell.bp = bp; bell.next = 0;
    } catch (e) { bell.ctx = null; }
  }
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('pointerdown', ensureAudio, { passive: true });
    window.addEventListener('keydown', ensureAudio, { passive: true });
  }
  function updateBell() {
    if (!bell.ctx) return;
    const active = cross.state !== 'idle' && cross.soundEnabled;
    const now = bell.ctx.currentTime;
    bell.master.gain.setTargetAtTime(active && bell.ctx.state === 'running' ? 0.22 : 0, now, 0.08);
    if (!active) { bell.next = 0; return; }
    if (bell.next < now) bell.next = now + 0.05;
    while (bell.next < now + 0.25) {
      const alt = Math.round(bell.next * 2.1) % 2;
      const o1 = bell.ctx.createOscillator(), o2 = bell.ctx.createOscillator(), env = bell.ctx.createGain();
      o1.type = 'square'; o1.frequency.value = alt ? 740 : 880;
      o2.type = 'sine'; o2.frequency.value = alt ? 1480 : 1760;
      env.gain.setValueAtTime(0.0001, bell.next);
      env.gain.exponentialRampToValueAtTime(0.8, bell.next + 0.004);
      env.gain.exponentialRampToValueAtTime(0.0001, bell.next + 0.11);
      o1.connect(env); o2.connect(env); env.connect(bell.bp);
      o1.start(bell.next); o2.start(bell.next);
      o1.stop(bell.next + 0.13); o2.stop(bell.next + 0.13);
      bell.next += 1 / 2.1;
    }
  }

  // -------------------------------------------------------------------------
  // update(t, dt)
  // -------------------------------------------------------------------------
  function update(t, dt) {
    const d = clamp(Number(dt) || 0, 0, 0.1);
    simT = Number(t) || 0;

    if (!cross.frozen) cross.cycleTime = (cross.cycleTime + d) % CYCLE;
    const desired = cross.mode === 'auto' ? cross.cycleTime < T_DEACT
      : cross.mode === 'phase' ? cross.phaseActive : cross.manualActive;
    advanceCrossing(desired, d);

    // train motion + wheel spin
    const tx = cross.frozen ? cross.phaseX : autoTrainX(cross.cycleTime);
    tr.train.position.x = tx;
    const speed = cross.frozen ? 0 : (cross.cycleTime < 16.2 ? TRAIN_SPEED : TRAIN_WAIT_SPEED);
    const dRot = (speed / 0.43) * d;
    for (const w of tr.wheelSpin) w.rotation.z += dRot;

    applyLamps(simT);

    // moving cars along Route 134
    for (const m of veh.movers) {
      m.x += m.dir * m.speed * d;
      if (m.x > m.span) m.x -= m.span * 2;
      if (m.x < -m.span) m.x += m.span * 2;
      m.obj.position.x = m.x;
    }

    // seagulls
    for (const g of life.gulls) {
      const a = g.ph + g.w * simT;
      const x = g.cx + Math.cos(a) * g.r;
      const z = g.cz + Math.sin(a) * g.r * 0.8;
      g.obj.position.set(x, g.y + Math.sin(simT * 0.45 + g.ph) * 1.3, z);
      const vx = -Math.sin(a) * g.w * g.r;
      const vz = Math.cos(a) * g.w * g.r * 0.8;
      g.obj.rotation.y = Math.atan2(-vz, vx);
      g.obj.rotation.z = (g.w > 0 ? 1 : -1) * 0.22; // bank into the turn
      const flap = 0.16 + 0.4 * Math.sin(simT * g.flap + g.ph);
      for (const w of g.obj.userData.wings) w.node.rotation.x = -w.sign * flap;
    }

    if (cross.soundEnabled) updateBell();
  }

  reset();

  return {
    group,
    update,
    crossing,
    train: tr.train,
    reset,
    setTrainPhase,
    lights: {
      warningLights: sig.lights,
      headlights: tr.headlights,
      headSpill: tr.headSpill,
      interior: tr.interior,
      lampMaterials: { redA: M.redLampA, redB: M.redLampB, arrow: M.arrow }
    },
    // extras (not required by contract, handy for QA / UI)
    barriers,
    signals: sig.posts,
    waitingCar: veh.waitingCar,
    movers: veh.movers,
    gulls: life.gulls
  };
}

