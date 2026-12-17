// ============================================================================
// src/world.js — static world geometry for the Kamakurakokomae No.1 crossing
// Axes: +X west, -X east, +Z inland/uphill, -Z sea (Sagami Bay). Metres.
// Everything here is static, layer 0 (voxelised by VXGI). No GLSL / TSL.
// ============================================================================
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import {
  WORLD, LAYER, PALETTE, slopeY, rampY, beachY, clamp, lerp, smoothstep, markShadows
} from './config.js';

const TAU = Math.PI * 2;
const PI = Math.PI;

/* ==========================================================================
   0. Small utilities
   ========================================================================== */
function makeRng(seed) {
  let s = (seed >>> 0) || 1;
  return () => {
    s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0;
    return s / 4294967296;
  };
}
const _colorCache = new Map();
function C(hex) {
  let c = _colorCache.get(hex);
  if (!c) { c = new THREE.Color(hex); _colorCache.set(hex, c); }
  return c;
}
function shade(color, k) {
  const c = (color && color.isColor) ? color.clone() : new THREE.Color(color);
  c.multiplyScalar(k);
  return c;
}
function mixColor(a, b, t) {
  return new THREE.Color(a).lerp(new THREE.Color(b), t);
}
function setColor(g, color) {
  const c = (color && color.isColor) ? color : C(color);
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

/** World-space triplanar-ish UVs so tiling density is uniform regardless of box size. */
function worldUV(geo, tile = 1, swap = false) {
  const pos = geo.attributes.position, nor = geo.attributes.normal;
  const uv = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    const nx = Math.abs(nor.getX(i)), ny = Math.abs(nor.getY(i)), nz = Math.abs(nor.getZ(i));
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    let u, v;
    if (ny >= nx && ny >= nz) { u = x / tile; v = z / tile; }
    else if (nx >= nz) { u = z / tile; v = y / tile; }
    else { u = x / tile; v = y / tile; }
    if (swap) { const t = u; u = v; v = t; }
    uv[i * 2] = u; uv[i * 2 + 1] = v;
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return geo;
}

/* ==========================================================================
   1. Geometry primitives (all return BufferGeometry in world coordinates)
   ========================================================================== */
function boxGeo(w, h, d, x = 0, y = 0, z = 0, rot) {
  const g = new THREE.BoxGeometry(w, h, d);
  if (rot) {
    g.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rot[0] || 0, rot[1] || 0, rot[2] || 0)));
  }
  g.translate(x, y, z);
  return g;
}
/** Box given by extents [x0,x1]×[y0,y1]×[z0,z1]. */
function spanBox(x0, x1, y0, y1, z0, z1, rot, pivot) {
  const w = Math.abs(x1 - x0), h = Math.abs(y1 - y0), d = Math.abs(z1 - z0);
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, cz = (z0 + z1) / 2;
  const g = new THREE.BoxGeometry(w, h, d);
  if (rot) {
    const m = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rot[0] || 0, rot[1] || 0, rot[2] || 0));
    g.translate(-cx, -cy, -cz);
    g.applyMatrix4(m);
    g.translate(cx, cy, cz);
  } else {
    g.translate(cx, cy, cz);
  }
  return g;
}
function cylGeo(rt, rb, h, x = 0, y = 0, z = 0, seg = 10, rot, open = false) {
  const g = new THREE.CylinderGeometry(rt, rb, h, seg, 1, open);
  if (rot) g.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rot[0] || 0, rot[1] || 0, rot[2] || 0)));
  g.translate(x, y, z);
  return g;
}
function cylBetween(a, b, r, seg = 8, r2) {
  const A = Array.isArray(a) ? new THREE.Vector3(a[0], a[1], a[2]) : a.clone();
  const Bp = Array.isArray(b) ? new THREE.Vector3(b[0], b[1], b[2]) : b.clone();
  const dir = Bp.clone().sub(A); const len = dir.length();
  const g = new THREE.CylinderGeometry(r2 !== undefined ? r2 : r, r, len, seg, 1);
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize());
  g.applyQuaternion(q);
  const mid = A.clone().add(Bp).multiplyScalar(0.5);
  g.translate(mid.x, mid.y, mid.z);
  return g;
}
/**
 * Box positioned in a wall-local frame. facing = outward normal of the wall.
 * u = horizontal offset along the wall (world z for ±x walls, world x for ±z walls).
 */
function lbox(facing, w, h, d, u, y, n, x0, z0, rot) {
  if (facing === '+x') return boxGeo(d, h, w, x0 + n, y, z0 - u, rot);
  if (facing === '-x') return boxGeo(d, h, w, x0 - n, y, z0 + u, rot);
  if (facing === '+z') return boxGeo(w, h, d, x0 + u, y, z0 + n, rot);
  return boxGeo(w, h, d, x0 - u, y, z0 - n, rot); // '-z'
}
function lpoint(facing, u, y, n, x0, z0) {
  if (facing === '+x') return [x0 + n, y, z0 - u];
  if (facing === '-x') return [x0 - n, y, z0 + u];
  if (facing === '+z') return [x0 + u, y, z0 + n];
  return [x0 - u, y, z0 - n];
}
/** Flat disc (cylinder) oriented along the wall normal. */
function ldisc(facing, r, thick, u, y, n, x0, z0, seg = 14) {
  const [px, py, pz] = lpoint(facing, u, y, n, x0, z0);
  if (facing === '+x' || facing === '-x') return cylGeo(r, r, thick, px, py, pz, seg, [0, 0, PI / 2]);
  return cylGeo(r, r, thick, px, py, pz, seg, [PI / 2, 0, 0]);
}
function wallPlane(w, h, facing, x, y, z) {
  const g = new THREE.PlaneGeometry(w, h);
  if (facing === '+x') g.rotateY(PI / 2);
  else if (facing === '-x') g.rotateY(-PI / 2);
  else if (facing === '-z') g.rotateY(PI);
  g.translate(x, y, z);
  return g;
}
/** Convex planar polygon with world-position UVs projected on uDir (roof tiles). */
function polyGeo(pts, uDir = [1, 0], tile = 2.2) {
  const pos = [], uv = [], idx = [];
  const ux = uDir[0], uz = uDir[1];
  const vx = -uz, vz = ux;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    pos.push(p[0], p[1], p[2]);
    uv.push((p[0] * ux + p[2] * uz) / tile, (p[0] * vx + p[2] * vz) / tile);
  }
  for (let i = 1; i < pts.length - 1; i++) idx.push(0, i, i + 1);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  g.userData.keepUV = true;
  return g;
}
/** Height-field grid in XZ. */
function surfaceGeo(xs, zs, yFn, uvFn, colorFn) {
  const nx = xs.length, nz = zs.length;
  const positions = [], uvs = [], colors = [], indices = [];
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      const x = xs[i], z = zs[j];
      positions.push(x, yFn(x, z, i, j), z);
      const t = uvFn(x, z);
      uvs.push(t[0], t[1]);
      const c = colorFn ? colorFn(x, z, i, j) : [1, 1, 1];
      colors.push(c[0], c[1], c[2]);
    }
  }
  for (let j = 0; j < nz - 1; j++) {
    for (let i = 0; i < nx - 1; i++) {
      const a = j * nx + i, b = a + 1, c = a + nx, d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  g.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  g.setIndex(indices);
  g.computeVertexNormals();
  g.userData.keepUV = true;
  return g;
}
/** Flat decal conforming to a height function; keeps 0..1 UVs (text / grate textures). */
function decalPlane(w, l, cx, cz, yaw, yFn, lift = 0.02, segX = 4, segZ = 3) {
  const g = new THREE.PlaneGeometry(w, l, segX, segZ);
  g.rotateX(-PI / 2);
  if (yaw) g.rotateY(yaw);
  g.translate(cx, 0, cz);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), z = p.getZ(i);
    p.setY(i, yFn(x, z) + lift);
  }
  g.computeVertexNormals();
  g.userData.keepUV = true;
  return g;
}

/* ==========================================================================
   2. Buckets: collect geometries per material, merge into one mesh each
   ========================================================================== */
class Bucket {
  constructor(name, material, tile = 1, opts = {}) {
    this.name = name; this.material = material; this.tile = tile;
    this.geos = [];
    this.cast = opts.cast !== false;
    this.receive = opts.receive !== false;
    this.renderOrder = opts.renderOrder || 0;
  }
  add(geo, color) {
    const keepUV = !!geo.userData.keepUV, swap = !!geo.userData.uvSwap;
    const g = geo.index ? geo.toNonIndexed() : geo;
    if (!g.attributes.normal) g.computeVertexNormals();
    if (!keepUV) worldUV(g, this.tile, swap);
    if (color !== undefined && color !== null) setColor(g, color);
    else if (!g.attributes.color) setColor(g, 0xffffff);
    for (const k of Object.keys(g.attributes)) {
      if (k !== 'position' && k !== 'normal' && k !== 'uv' && k !== 'color') g.deleteAttribute(k);
    }
    this.geos.push(g);
    return g;
  }
  build(parent) {
    if (!this.geos.length) return null;
    const merged = this.geos.length === 1 ? this.geos[0] : mergeGeometries(this.geos, false);
    if (!merged) { console.error('[world] merge failed for bucket', this.name); return null; }
    merged.computeBoundingSphere();
    const mesh = new THREE.Mesh(merged, this.material);
    mesh.name = 'w_' + this.name;
    mesh.castShadow = this.cast;
    mesh.receiveShadow = this.receive;
    mesh.renderOrder = this.renderOrder;
    mesh.matrixAutoUpdate = false;
    parent.add(mesh);
    this.geos.length = 0;
    return mesh;
  }
}

/* ==========================================================================
   3. Road surface functions (shared by geometry, decals, props alignment)
   ========================================================================== */
const ROAD_HALF = 3.1;
const ROUTE_MID_Z = -13.8;
const ROUTE_HALF = 5.2;
function crownX(x) { const t = x / ROAD_HALF; return 0.04 * Math.max(0, 1 - t * t); }
function slopeCrown(x, z) { return crownX(x) * smoothstep(3.0, 4.3, z); }
function slopeSurf(x, z) { return slopeY(z) + slopeCrown(x, z); }
function rampHalfWidth(z) { return 3.1 + 0.3 * clamp((-6.5 - z) / 2.1, 0, 1); }
function rampCrown(x, z) {
  return crownX(x) * (1 - smoothstep(-5.4, -3.0, z)) * smoothstep(-8.6, -8.0, z);
}
function rampSurf(x, z) { return rampY(z) + rampCrown(x, z); }
function routeCrown(z) { const t = (z - ROUTE_MID_Z) / ROUTE_HALF; return 0.03 * Math.max(0, 1 - t * t); }
function routeSurf(x, z) { return WORLD.routeY + routeCrown(z); }

/* ==========================================================================
   4. Procedural helper textures (paint wear, manhole, drain grate)
   ========================================================================== */
function makePaintWearTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 256;
  const x = c.getContext('2d');
  x.fillStyle = '#ffffff'; x.fillRect(0, 0, 256, 256);
  const r = makeRng(4471);
  // worn blotches
  x.globalCompositeOperation = 'destination-out';
  for (let i = 0; i < 26; i++) {
    const px = r() * 256, py = r() * 256, rad = 10 + r() * 34;
    for (let ox = -1; ox <= 1; ox++) for (let oy = -1; oy <= 1; oy++) {
      const gx = px + ox * 256, gy = py + oy * 256;
      const gr = x.createRadialGradient(gx, gy, 0, gx, gy, rad);
      gr.addColorStop(0, 'rgba(0,0,0,0.34)');
      gr.addColorStop(0.6, 'rgba(0,0,0,0.16)');
      gr.addColorStop(1, 'rgba(0,0,0,0)');
      x.fillStyle = gr; x.fillRect(gx - rad, gy - rad, rad * 2, rad * 2);
    }
  }
  // speckle erosion
  for (let i = 0; i < 1500; i++) {
    const px = r() * 256, py = r() * 256, rad = 0.4 + r() * 1.8;
    x.globalAlpha = 0.25 + r() * 0.55;
    x.fillStyle = '#000';
    x.beginPath(); x.ellipse(px, py, rad * (0.7 + r()), rad * (0.5 + r() * 0.8), r() * 3, 0, TAU); x.fill();
  }
  x.globalAlpha = 1;
  // long tyre scratches (wrapped)
  for (let i = 0; i < 46; i++) {
    const px = r() * 256, py = r() * 256, len = 20 + r() * 90, ang = r() * TAU, wd = 0.6 + r() * 1.8;
    x.save(); x.translate(px, py); x.rotate(ang);
    x.globalAlpha = 0.2 + r() * 0.35; x.fillStyle = '#000';
    x.fillRect(-len / 2, -wd / 2, len, wd);
    x.restore();
  }
  x.globalAlpha = 1;
  x.globalCompositeOperation = 'source-over';
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}
function makeManholeTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 256;
  const x = c.getContext('2d');
  x.fillStyle = '#2c2a27'; x.fillRect(0, 0, 256, 256);
  x.translate(128, 128);
  // outer rim
  x.strokeStyle = '#4a463f'; x.lineWidth = 10; x.beginPath(); x.arc(0, 0, 118, 0, TAU); x.stroke();
  x.strokeStyle = '#1b1a18'; x.lineWidth = 4; x.beginPath(); x.arc(0, 0, 104, 0, TAU); x.stroke();
  // radial ribs
  for (let i = 0; i < 24; i++) {
    const a = (i / 24) * TAU;
    x.strokeStyle = i % 2 ? '#4d4840' : '#3c3833';
    x.lineWidth = i % 2 ? 7 : 4;
    x.beginPath(); x.moveTo(Math.cos(a) * 34, Math.sin(a) * 34); x.lineTo(Math.cos(a) * 98, Math.sin(a) * 98); x.stroke();
  }
  // concentric rings
  for (const [rad, lw, col] of [[98, 6, '#514c44'], [68, 5, '#474239'], [38, 6, '#514c44'], [16, 8, '#3f3b35']]) {
    x.strokeStyle = col; x.lineWidth = lw; x.beginPath(); x.arc(0, 0, rad, 0, TAU); x.stroke();
  }
  // rust speckles
  const r = makeRng(77);
  for (let i = 0; i < 160; i++) {
    x.fillStyle = r() > 0.5 ? 'rgba(96,62,38,0.35)' : 'rgba(20,18,16,0.4)';
    const a = r() * TAU, rr = r() * 110;
    x.beginPath(); x.arc(Math.cos(a) * rr, Math.sin(a) * rr, 1 + r() * 3, 0, TAU); x.fill();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  return t;
}
function makeGrateTexture() {
  const c = document.createElement('canvas'); c.width = 128; c.height = 128;
  const x = c.getContext('2d');
  x.fillStyle = '#35332f'; x.fillRect(0, 0, 128, 128);
  x.fillStyle = '#0c0c0b';
  for (let i = 0; i < 9; i++) x.fillRect(12, 10 + i * 13, 104, 6);
  x.strokeStyle = '#55524b'; x.lineWidth = 5; x.strokeRect(3, 3, 122, 122);
  x.fillStyle = '#4b4842';
  for (let i = 0; i < 4; i++) x.fillRect(34 + i * 24 - 3, 0, 6, 128);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  return t;
}

/* ==========================================================================
   5. Materials & buckets
   ========================================================================== */
function buildWorldMaterials(T) {
  const set = (k) => (T && T[k]) ? T[k] : {};
  const std = (o) => new THREE.MeshStandardMaterial(o);
  const tex = (k, o = {}) => {
    const s = set(k);
    return std({
      map: s.map || null,
      roughnessMap: s.roughnessMap || null,
      bumpMap: s.bumpMap || null,
      bumpScale: o.bumpScale ?? 0.7,
      roughness: o.roughness ?? 0.95,
      metalness: o.metalness ?? 0.0,
      color: o.color ?? 0xffffff,
      vertexColors: o.vertexColors !== false,
      side: o.side ?? THREE.FrontSide,
      transparent: !!o.transparent,
      depthWrite: o.depthWrite !== false,
      polygonOffset: !!o.polygonOffset,
      polygonOffsetFactor: o.polygonOffsetFactor || 0,
      polygonOffsetUnits: o.polygonOffsetUnits || 0,
      opacity: o.opacity ?? 1
    });
  };
  const paintWear = makePaintWearTexture();
  const M = {
    underlay: std({ color: 0x16191c, roughness: 1.0, metalness: 0.0 }),
    asphaltWorn: tex('asphaltWorn', { roughness: 0.96, bumpScale: 0.9 }),
    asphalt: tex('asphalt', { roughness: 0.95, bumpScale: 0.9 }),
    asphaltPatch: tex('asphaltPatch', { roughness: 0.92, bumpScale: 0.5, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }),
    concrete: tex('concrete', { roughness: 0.95, bumpScale: 0.8 }),
    stone: tex('stoneWall', { roughness: 0.97, bumpScale: 1.0 }),
    ballast: tex('ballast', { roughness: 0.98, bumpScale: 1.0 }),
    rustMetal: tex('rustedMetal', { roughness: 0.78, metalness: 0.35, bumpScale: 0.4 }),
    sleeper: tex('wood', { roughness: 0.9, bumpScale: 0.4, vertexColors: false }),
    deckYellow: tex('tactileYellow', { roughness: 0.84, bumpScale: 0.5 }),
    stucco: tex('stucco', { roughness: 0.93, bumpScale: 0.5 }),
    roof: tex('roofTile', { roughness: 0.72, bumpScale: 0.7 }),
    wood: tex('wood', { roughness: 0.86, bumpScale: 0.4 }),
    corrugated: tex('corrugated', { roughness: 0.55, metalness: 0.35, bumpScale: 0.4 }),
    trunk: tex('wood', { roughness: 0.95, bumpScale: 0.3 }),
    sand: tex('sand', { roughness: 0.96, bumpScale: 0.9 }),
    sandWet: tex('sandWet', { roughness: 0.34, bumpScale: 0.5 }),
    railTop: std({ color: 0xdccbb2, roughness: 0.16, metalness: 1.0 }),
    rubber: std({ vertexColors: true, roughness: 0.95, metalness: 0.0 }),
    plastic: std({ vertexColors: true, roughness: 0.5, metalness: 0.0 }),
    metalDark: std({ vertexColors: true, roughness: 0.55, metalness: 0.65 }),
    metalLight: std({ vertexColors: true, roughness: 0.42, metalness: 0.55 }),
    glass: std({ vertexColors: true, roughness: 0.07, metalness: 0.9 }),
    foliage: std({ vertexColors: true, roughness: 0.88, metalness: 0.0, side: THREE.DoubleSide }),
    stain: std({ vertexColors: true, roughness: 0.95, metalness: 0.0, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }),
    soil: std({ vertexColors: true, roughness: 1.0, metalness: 0.0 }),
    paintW: std({
      map: paintWear, color: 0xf1efe6, roughness: 0.8, metalness: 0.0, vertexColors: true,
      transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2
    }),
    paintY: std({
      map: paintWear, color: 0xe0b23c, roughness: 0.8, metalness: 0.0, vertexColors: true,
      transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2
    }),
    fenceMesh: std({
      color: 0x2f6b46, roughness: 0.8, metalness: 0.1, transparent: true, opacity: 0.34,
      depthWrite: false, side: THREE.DoubleSide
    }),
    grate: std({
      map: makeGrateTexture(), roughness: 0.55, metalness: 0.6,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2
    }),
    manhole: std({ map: makeManholeTexture(), roughness: 0.5, metalness: 0.7, vertexColors: true })
  };
  return M;
}

/* ==========================================================================
   6. Terrain, roads, sidewalks, seawall, stairs, beach surface
   ========================================================================== */
function ribbonGeo(zs, x0Fn, x1Fn, yFn, tile, k = 0.85) {
  const pos = [], uv = [], col = [], idx = [];
  for (let j = 0; j < zs.length; j++) {
    const z = zs[j];
    for (let i = 0; i < 2; i++) {
      const x = i === 0 ? x0Fn(z) : x1Fn(z);
      pos.push(x, yFn(x, z), z); uv.push(x / tile, z / tile);
      col.push(k, k, k);
    }
  }
  for (let j = 0; j < zs.length - 1; j++) { const a = j * 2, b = a + 1, c = a + 2, d = a + 3; idx.push(a, c, b, b, c, d); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx); g.computeVertexNormals(); g.userData.keepUV = true;
  return g;
}

function buildTerrain(ctx) {
  const { B, rr, gray } = ctx;

  // ---- dark underlay so nothing shows through holes
  {
    const g = new THREE.PlaneGeometry(440, 280);
    g.rotateX(-PI / 2); g.translate(0, -0.2, -30);
    g.userData.keepUV = true;
    B.underlay.add(g, 0xffffff);
  }

  // ---- slope street (z 3 → 48, x ±3.1, crown + cross-fall)
  const xs = [-3.1, -2.35, -1.6, -0.85, 0, 0.85, 1.6, 2.35, 3.1];
  const slopeColor = (x, z) => {
    const ax = Math.abs(x);
    let k = 1.0 - 0.10 * Math.exp(-(((ax - 0.85) / 0.38) ** 2)) - 0.08 * Math.exp(-(((ax - 2.3) / 0.32) ** 2));
    k *= 0.94 + 0.035 * Math.sin(z * 2.3 + x * 1.7) + 0.025 * Math.sin(z * 0.7 - x * 3.1);
    return [k, k, k];
  };
  {
    const zsLow = []; for (let z = 3.0; z < 16.0; z += 0.5) zsLow.push(z); zsLow.push(16.0);
    const zsHigh = []; for (let z = 16.0; z < 48.0; z += 1.0) zsHigh.push(z); zsHigh.push(48.0);
    const uv = (x, z) => [x / 4.5, z / 4.5];
    B.asphaltWorn.add(surfaceGeo(xs, zsLow, slopeSurf, uv, slopeColor));
    B.asphalt.add(surfaceGeo(xs, zsHigh, slopeSurf, uv, slopeColor));
  }
  // concrete gutter strips along both slope walls
  {
    const gz = []; for (let z = 3.0; z <= 48.001; z += 1.0) gz.push(z);
    for (const sgn of [-1, 1]) {
      B.concrete.add(ribbonGeo(gz,
        (z) => sgn > 0 ? 3.1 : -3.38, (z) => sgn > 0 ? 3.38 : -3.1,
        (x, z) => slopeY(z) + 0.015, 3.5, 0.84));
    }
  }

  // ---- ramp z -8.6 → -3.0 (flares to ±3.4 at the bottom)
  {
    const cols = [-1, -0.78, -0.52, -0.26, 0, 0.26, 0.52, 0.78, 1];
    const zsR = []; for (let z = -8.6; z < -3.0; z += 0.35) zsR.push(z); zsR.push(-3.0);
    const nx = cols.length, nz = zsR.length;
    const positions = [], uvs = [], colors = [], indices = [];
    for (let j = 0; j < nz; j++) {
      const z = zsR[j], hw = rampHalfWidth(z);
      for (let i = 0; i < nx; i++) {
        const x = cols[i] * hw;
        positions.push(x, rampSurf(x, z), z);
        uvs.push(x / 4.5, z / 4.5);
        const ax = Math.abs(x);
        let k = 1.0 - 0.10 * Math.exp(-(((ax - 0.85) / 0.38) ** 2)) - 0.08 * Math.exp(-(((ax - 2.3) / 0.32) ** 2));
        k *= 0.93 + 0.035 * Math.sin(z * 2.3 + x * 1.7);
        colors.push(k, k, k);
      }
    }
    for (let j = 0; j < nz - 1; j++) for (let i = 0; i < nx - 1; i++) {
      const a = j * nx + i, b = a + 1, c = a + nx, d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    g.setIndex(indices); g.computeVertexNormals(); g.userData.keepUV = true;
    B.asphaltWorn.add(g);
    // ramp gutters
    const gz = []; for (let z = -8.6; z <= -3.001; z += 0.4) gz.push(z);
    for (const sgn of [-1, 1]) {
      B.concrete.add(ribbonGeo(gz,
        (z) => { const hw = rampHalfWidth(z); return sgn > 0 ? hw - 0.28 : -hw; },
        (z) => { const hw = rampHalfWidth(z); return sgn > 0 ? hw : -hw + 0.28; },
        (x, z) => rampY(z) + 0.02, 3.5, 0.84));
    }
  }

  // ---- Route 134 (x ±75, z -19.0 → -8.6, y 2.25 + slight crown)
  {
    const xsR = []; for (let x = -75; x < 75; x += 5) xsR.push(x); xsR.push(75);
    const zsRoute = [-19.0, -17.6, -15.8, -13.8, -11.8, -10.0, -8.6];
    const rcol = (x, z) => {
      let k = 1.0 - 0.09 * Math.exp(-(((z + 11.2) / 0.55) ** 2)) - 0.09 * Math.exp(-(((z + 16.4) / 0.55) ** 2));
      k *= 0.94 + 0.03 * Math.sin(x * 0.31 + z * 1.9) + 0.025 * Math.sin(x * 0.11 - z * 2.7);
      return [k, k, k];
    };
    B.asphalt.add(surfaceGeo(xsR, zsRoute, routeSurf, (x, z) => [x / 4.5, z / 4.5], rcol));
  }

  // ---- inland sidewalk (z -8.6 → -7.45, y 2.40) broken at the ramp mouth
  for (const [xa, xb] of [[-75, -3.4], [3.4, 75]]) {
    B.concrete.add(spanBox(xa, xb, 1.9, 2.40, -8.6, -7.45), gray(0.94));
    B.concrete.add(spanBox(xa, xb, 1.9, 2.43, -8.6, -8.47), gray(1.05));       // curb
    for (let x = Math.ceil(xa / 6) * 6; x < xb - 0.1; x += 6) {
      if (x - 0.02 <= xa + 0.05) continue;
      B.concrete.add(spanBox(x - 0.015, x + 0.015, 2.40, 2.404, -8.46, -7.5), gray(0.6));
    }
  }
  // curb returns at the ramp mouth corners
  B.concrete.add(spanBox(-3.55, -3.4, 1.9, 2.43, -8.6, -7.45), gray(1.05));
  B.concrete.add(spanBox(3.4, 3.55, 1.9, 2.43, -8.6, -7.45), gray(1.05));

  // ---- sea-side sidewalk (z -19.0 → -20.6, y 2.40) with 15 cm curb
  {
    B.concrete.add(spanBox(-75, 75, 1.7, 2.40, -20.6, -19.0), gray(0.93));
    B.concrete.add(spanBox(-75, 75, 1.7, 2.43, -19.13, -19.0), gray(1.06));
    for (let x = -72; x <= 72.1; x += 6) {
      B.concrete.add(spanBox(x - 0.015, x + 0.015, 2.40, 2.404, -20.55, -19.2), gray(0.6));
    }
    // tactile paving strips (yellow)
    B.deckYellow.add(spanBox(12.45, 15.75, 2.40, 2.414, -20.52, -20.18), C(0xf0e4b4));
    B.deckYellow.add(spanBox(-2.6, 2.6, 2.40, 2.414, -19.74, -19.38), C(0xf0e4b4));
    // low kerb blocks / bollard bases are left to props
  }

  // ---- seawall + parapet + cap (gap at beach stairs)
  const gapA = WORLD.stairsMinX, gapB = WORLD.stairsMaxX;
  const FACE_Z = -21.15, IN_Z = -20.6;
  for (const [xa, xb] of [[-75, gapA], [gapB, 75]]) {
    for (let x0 = xa; x0 < xb - 0.01; x0 += 6) {
      const x1 = Math.min(xb, x0 + 6);
      const k = rr(0.86, 0.98);
      B.concrete.add(spanBox(x0, x1, -0.6, 2.86, FACE_Z, -20.95), gray(k * 0.88));
      B.concrete.add(spanBox(x0, x1, 1.7, 2.86, -20.95, IN_Z), gray(k));
      B.concrete.add(spanBox(x0 - 0.02, x1 + 0.02, 2.86, 2.94, FACE_Z - 0.07, IN_Z + 0.05), gray(Math.min(1.08, k + 0.1)));
      if (x0 > xa + 0.01) {
        B.stain.add(spanBox(x0 - 0.022, x0 + 0.022, -0.45, 2.84, FACE_Z - 0.014, FACE_Z), C(0x2b2a26));
      }
      // horizontal grime band just under the cap on the sea face
      B.stain.add(spanBox(x0 + 0.01, x1 - 0.01, 2.50, 2.86, FACE_Z - 0.008, FACE_Z), new THREE.Color(0.16, 0.16, 0.145));
    }
  }
  // buttresses + drain outlets + rust streaks on the sea face
  for (let x = -66; x <= 66; x += 9) {
    if (x > gapA - 0.5 && x < gapB + 0.5) continue;
    B.concrete.add(spanBox(x - 0.2, x + 0.2, -0.55, 2.25, FACE_Z - 0.32, FACE_Z), gray(0.8));
  }
  for (const x of [-60, -34, -10, 24, 44, 62]) {
    B.concrete.add(cylGeo(0.075, 0.075, 0.5, x, 1.38, FACE_Z - 0.24, 10, [PI / 2, 0, 0]), gray(0.5));
    B.stain.add(wallPlane(0.42, 1.05, '-z', x, 0.78, FACE_Z - 0.008), new THREE.Color(0.22, 0.15, 0.09));
    B.stain.add(wallPlane(0.2, 1.4, '-z', x + 0.08, 0.62, FACE_Z - 0.009), new THREE.Color(0.3, 0.26, 0.18));
  }
  // random vertical water streaks on the sea face
  {
    const r2 = makeRng(551);
    for (let i = 0; i < 26; i++) {
      const x = -73 + r2() * 146;
      if (x > gapA - 0.4 && x < gapB + 0.4) continue;
      const w = 0.15 + r2() * 0.4, h = 0.7 + r2() * 1.5, yc = 2.82 - h / 2 - 0.05;
      const c = new THREE.Color().setRGB(0.14 + r2() * 0.06, 0.14 + r2() * 0.05, 0.125 + r2() * 0.04);
      B.stain.add(wallPlane(w, h, '-z', x, yc, FACE_Z - 0.007), c);
    }
  }

  // ---- beach stairs x 12.2..16.0 (10 steps, rise 0.17, run 0.30)
  {
    const sx0 = gapA, sx1 = gapB;
    const N = 10, rise = 0.17, run = 0.30;
    for (let i = 0; i < N; i++) {
      const topY = 2.40 - rise * (i + 1);
      const zf = -20.6 - run * i, zb = zf - run;
      B.concrete.add(spanBox(sx0, sx1, topY - 0.8, topY, zb - 0.012, zf + 0.012), gray(0.9 + 0.04 * Math.sin(i * 1.7)));
      B.concrete.add(spanBox(sx0 + 0.02, sx1 - 0.02, topY, topY + 0.007, zb + 0.004, zb + 0.055), gray(0.62));
    }
    // landing pad on the sand at the foot of the stairs
    B.concrete.add(spanBox(sx0 + 0.15, sx1 - 0.15, 0.45, 0.71, -24.35, -23.58), gray(0.82));
    // cheek walls + handrails
    for (const side of [0, 1]) {
      const x0 = side === 0 ? sx0 - 0.22 : sx1, x1 = side === 0 ? sx0 : sx1 + 0.22;
      const segs = [[-20.55, -21.62, 2.98], [-21.62, -22.68, 2.30], [-22.68, -23.86, 1.68]];
      for (const [za, zb, y1] of segs) {
        B.concrete.add(spanBox(x0, x1, -0.3, y1, zb, za), gray(0.86));
        B.concrete.add(spanBox(x0 - 0.035, x1 + 0.035, y1, y1 + 0.07, zb - 0.035, za + 0.035), gray(0.98));
      }
      const hx = side === 0 ? sx0 + 0.07 : sx1 - 0.07;
      const tops = [];
      for (const pz of [-20.88, -21.85, -22.85, -23.52]) {
        const idx = clamp(Math.floor((-20.6 - pz) / run), 0, N - 1);
        const by = 2.40 - rise * (idx + 1);
        B.metalLight.add(cylGeo(0.028, 0.028, 0.95, hx, by + 0.475, pz, 8), C(0x8f9694));
        tops.push([hx, by + 0.95, pz]);
      }
      for (let i = 0; i < tops.length - 1; i++) {
        B.metalLight.add(cylBetween(tops[i], tops[i + 1], 0.026, 8), C(0x8f9694));
        const mid = (a) => [a[0], a[1] - 0.48, a[2]];
        B.metalLight.add(cylBetween(mid(tops[i]), mid(tops[i + 1]), 0.02, 8), C(0x8f9694));
      }
    }
  }

  // ---- beach surface (dry sand → wet sand near the waterline)
  const xsB = []; for (let x = -75; x < 75; x += 3) xsB.push(x); xsB.push(75);
  const zsDry = []; for (let z = -50.0; z < -20.9; z += 1.2) zsDry.push(z); zsDry.push(-20.9);
  const zsWet = []; for (let z = -58.0; z < -50.0; z += 0.8) zsWet.push(z); zsWet.push(-50.0);
  const duneFade = (z) => 1 - smoothstep(-27.0, -22.2, z);
  const dune = (x, z) => 0.055 * Math.sin(x * 0.21 + z * 0.33) + 0.035 * Math.sin(x * 0.47 - z * 0.19 + 1.3) + 0.02 * Math.sin(x * 1.1 + z * 0.7);
  ctx.beachHeight = (x, z) => beachY(z) + dune(x, z) * duneFade(z);
  {
    const bh = ctx.beachHeight;
    B.sand.add(surfaceGeo(xsB, zsDry, bh, (x, z) => [x / 6.5, z / 6.5], (x, z) => {
      const k = 0.92 + 0.06 * Math.sin(x * 0.5 + z * 0.8) + 0.03 * Math.sin(x * 1.3 - z * 0.4);
      return [k, k * 0.985, k * 0.95];
    }));
    B.sandWet.add(surfaceGeo(xsB, zsWet, bh, (x, z) => [x / 6.5, z / 6.5], (x, z) => {
      const t = clamp((-50 - z) / 8, 0, 1);
      const k = lerp(0.9, 0.62, t);
      return [k, k * 0.99, k * 0.96];
    }));
  }
}

/* ==========================================================================
   7. Railway: ballast, sleepers, rails, fasteners, crossing deck, trackside
   ========================================================================== */
function buildRailway(ctx) {
  const { B, M, rr, gray, group } = ctx;

  // ---- ballast bed
  {
    const prof = [[-2.75, 3.05], [-2.3, 3.15], [-1.9, 3.21], [-1.0, 3.23], [0, 3.235], [1.0, 3.23], [1.9, 3.21], [2.3, 3.15], [2.75, 3.05]];
    const nx = prof.length;
    const xs = []; for (let x = -130; x <= 130.001; x += 2) xs.push(x);
    const positions = [], uvs = [], colors = [], indices = [];
    for (let j = 0; j < xs.length; j++) {
      const x = xs[j];
      for (let i = 0; i < nx; i++) {
        const z = prof[i][0], y0 = prof[i][1];
        const edge = Math.abs(i - (nx - 1) / 2) / ((nx - 1) / 2);
        const noise = (0.02 * Math.sin(x * 1.7 + z * 3.1) + 0.014 * Math.sin(x * 0.9 - z * 5.3 + 1.0)) * (1 - 0.6 * edge);
        positions.push(x, y0 + noise, z);
        uvs.push(x / 2.6, z / 2.6);
        let k = (0.88 + 0.1 * Math.sin(x * 0.8 + i * 1.3) + 0.06 * Math.sin(x * 2.3 - i * 0.7)) * (1 - 0.24 * edge * edge);
        k = clamp(k, 0.55, 1.08);
        colors.push(k, k, k * 0.98);
      }
    }
    for (let j = 0; j < xs.length - 1; j++) for (let i = 0; i < nx - 1; i++) {
      const a = j * nx + i, b = a + 1, c = a + nx, d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    g.setIndex(indices); g.computeVertexNormals(); g.userData.keepUV = true;
    B.ballast.add(g);
  }

  // ---- sleepers (instanced)
  const SLEEPER_STEP = 0.58;
  const nSleep = Math.floor(260 / SLEEPER_STEP) + 1;
  {
    const g = new THREE.BoxGeometry(0.24, 0.16, 2.1);
    worldUV(g, 0.9);
    const mesh = new THREE.InstancedMesh(g, M.sleeper, nSleep);
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), v = new THREE.Vector3(), s = new THREE.Vector3();
    const c = new THREE.Color();
    for (let i = 0; i < nSleep; i++) {
      const x = -130 + i * SLEEPER_STEP;
      e.set(0, rr(-0.012, 0.012), rr(-0.008, 0.008));
      q.setFromEuler(e);
      v.set(x, 3.27 + rr(-0.006, 0.006), rr(-0.02, 0.02));
      s.set(rr(0.95, 1.05), 1, rr(0.98, 1.02));
      m4.compose(v, q, s);
      mesh.setMatrixAt(i, m4);
      const k = rr(0.6, 0.98);
      c.setRGB(k * rr(0.98, 1.06), k * rr(0.84, 0.92), k * rr(0.68, 0.78));
      mesh.setColorAt(i, c);
    }
    mesh.instanceMatrix.needsUpdate = true; mesh.instanceColor.needsUpdate = true;
    mesh.castShadow = true; mesh.receiveShadow = true;
    mesh.name = 'w_sleepers';
    group.add(mesh);
  }

  // ---- rails (foot + web + head in rust, polished running strip on top)
  const RAIL_Z = WORLD.gauge / 2;
  for (const zc of [-RAIL_Z, RAIL_Z]) {
    B.rustMetal.add(spanBox(-130, 130, 3.35, 3.375, zc - 0.055, zc + 0.055), C(0x5a4034));
    B.rustMetal.add(spanBox(-130, 130, 3.375, 3.472, zc - 0.017, zc + 0.017), C(0x4a352b));
    B.rustMetal.add(spanBox(-130, 130, 3.470, 3.494, zc - 0.034, zc + 0.034), C(0x6d5b50));
    B.railTop.add(spanBox(-130, 130, 3.492, 3.50, zc - 0.03, zc + 0.03));
  }
  // joint bars every 25 m + bolts
  for (let x = -125; x <= 125; x += 25) {
    for (const zc of [-RAIL_Z, RAIL_Z]) {
      for (const sgn of [-1, 1]) {
        const z = zc + sgn * 0.046;
        B.rustMetal.add(spanBox(x - 0.3, x + 0.3, 3.395, 3.458, z - 0.013, z + 0.013), C(0x3f2e26));
        for (const bx of [-0.2, 0, 0.2]) {
          B.metalDark.add(spanBox(x + bx - 0.022, x + bx + 0.022, 3.41, 3.445, z + sgn * 0.008, z + sgn * 0.03), C(0x2c2825));
        }
      }
    }
  }

  // ---- rail fasteners / base plates (instanced)
  {
    const parts = [
      boxGeo(0.2, 0.024, 0.24, 0, 0, 0),
      boxGeo(0.045, 0.055, 0.035, 0, 0.035, 0.075),
      boxGeo(0.045, 0.055, 0.035, 0, 0.035, -0.075),
      boxGeo(0.032, 0.03, 0.032, 0, 0.028, 0.1),
      boxGeo(0.032, 0.03, 0.032, 0, 0.028, -0.1)
    ];
    const g = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
    worldUV(g, 1);
    const mat = new THREE.MeshStandardMaterial({ color: 0x4d3c31, roughness: 0.72, metalness: 0.55 });
    const mesh = new THREE.InstancedMesh(g, mat, nSleep * 2);
    const m4 = new THREE.Matrix4();
    let idx = 0;
    for (let i = 0; i < nSleep; i++) {
      const x = -130 + i * SLEEPER_STEP;
      for (const zc of [-RAIL_Z, RAIL_Z]) {
        m4.makeTranslation(x, 3.363, zc + (i % 2 ? 0.004 : -0.004));
        mesh.setMatrixAt(idx++, m4);
      }
    }
    mesh.instanceMatrix.needsUpdate = true;
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.name = 'w_fasteners';
    group.add(mesh);
  }

  // ---- crossing deck x ±3.6, z ±3.0, flush at y = 3.42
  {
    // dark base slab (shows through the panel seams)
    B.rubber.add(spanBox(-3.6, 3.6, 3.26, 3.398, -3.0, 3.0), C(0x222120));
    // ochre anti-slip panels
    const rows = [[-2.95, -0.632], [-0.45, 0.45], [0.632, 2.95]];
    const panelLen = 1.2, gap = 0.022;
    for (const [z0, z1] of rows) {
      for (let x0 = -3.6; x0 < 3.599; x0 += panelLen) {
        const x1 = Math.min(3.6, x0 + panelLen);
        B.deckYellow.add(spanBox(x0 + gap / 2, x1 - gap / 2, 3.398, 3.42, z0, z1), gray(rr(0.84, 0.98)));
      }
    }
    // rubber flangeway strips alongside each rail
    for (const zc of [-RAIL_Z, RAIL_Z]) {
      for (const sgn of [-1, 1]) {
        B.rubber.add(spanBox(-3.6, 3.6, 3.398, 3.426, zc + sgn * 0.06 - 0.017, zc + sgn * 0.06 + 0.017), C(0x1b1b1a));
      }
    }
    // outer rubber border strips
    B.rubber.add(spanBox(-3.6, 3.6, 3.398, 3.423, 2.95, 3.0), C(0x1e1d1c));
    B.rubber.add(spanBox(-3.6, 3.6, 3.398, 3.423, -3.0, -2.95), C(0x1e1d1c));
    // bolts along the panel seams of the outer rows
    for (let x = -2.4; x <= 2.41; x += 1.2) {
      for (const z of [-2.86, -2.0, -1.25, 1.25, 2.0, 2.86]) {
        B.metalDark.add(spanBox(x - 0.022, x + 0.022, 3.42, 3.43, z - 0.022, z + 0.022), C(0x4a443c));
      }
    }
    // concrete wing blocks at the four deck corners (close the gap to walls / gutters)
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const xa = sx > 0 ? 3.1 : -3.62, xb = sx > 0 ? 3.62 : -3.1;
        const za = sz > 0 ? 2.56 : -3.3, zb = sz > 0 ? 3.3 : -2.56;
        B.concrete.add(spanBox(xa, xb, 2.95, 3.46, za, zb), gray(0.82));
        B.concrete.add(spanBox(xa - 0.02, xb + 0.02, 3.46, 3.50, za - 0.02, zb + 0.02), gray(0.94));
      }
    }
  }

  // ---- cable trough along the inland ballast edge (z ≈ +2.4)
  for (const [xa, xb] of [[-75, -4.3], [4.3, 75]]) {
    for (let x = xa; x < xb - 0.01; x += 1.0) {
      const x1 = Math.min(xb, x + 1.0);
      B.concrete.add(spanBox(x + 0.01, x1 - 0.01, 3.05, 3.30, 2.26, 2.66), gray(rr(0.76, 0.9)));
    }
  }

  // ---- relay box, km marker, small lineside cabinet
  {
    // relay box on concrete plinth
    const bx = -6.8, bz = 2.86;
    B.concrete.add(spanBox(bx - 0.42, bx + 0.42, 3.05, 3.38, bz - 0.3, bz + 0.3), gray(0.8));
    B.metalLight.add(spanBox(bx - 0.32, bx + 0.32, 3.38, 4.32, bz - 0.22, bz + 0.22), C(0x8e958f));
    B.metalDark.add(spanBox(bx - 0.3, bx + 0.3, 4.32, 4.37, bz - 0.25, bz + 0.25), C(0x50524e));
    B.metalDark.add(spanBox(bx - 0.012, bx + 0.012, 3.42, 4.28, bz - 0.235, bz - 0.215), C(0x3a3c38));
    B.plastic.add(spanBox(bx + 0.1, bx + 0.26, 3.95, 4.15, bz - 0.245, bz - 0.225), C(0xd8c25a));
    // km marker post
    B.concrete.add(spanBox(12.7, 12.86, 3.05, 3.62, 2.86, 2.98), gray(0.9));
    B.plastic.add(spanBox(12.68, 12.88, 3.42, 3.6, 2.845, 2.86), C(0xe8e4d8));
    // signal relay cabinet further east
    B.concrete.add(spanBox(-19.3, -18.7, 3.05, 3.3, 2.7, 3.1), gray(0.82));
    B.metalLight.add(spanBox(-19.22, -18.78, 3.3, 4.1, 2.75, 3.05), C(0x9aa09a));
  }
}

/* ==========================================================================
   8. Road markings, text, manholes, grates, patches
   ========================================================================== */
function addTextDecal(ctx, tex, w, l, cx, cz, yaw, yFn, lift = 0.024, color = 0xf4f2ea, segX = 6, segZ = 4) {
  if (!tex) return;
  const g = decalPlane(w, l, cx, cz, yaw, yFn, lift, segX, segZ);
  const mat = new THREE.MeshStandardMaterial({
    map: tex, color, transparent: true, depthWrite: false, roughness: 0.82, metalness: 0.0,
    polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3
  });
  const mesh = new THREE.Mesh(g, mat);
  mesh.name = 'w_text_' + (ctx.textCount = (ctx.textCount || 0) + 1);
  mesh.renderOrder = 2; mesh.castShadow = false; mesh.receiveShadow = false;
  mesh.matrixAutoUpdate = false;
  ctx.group.add(mesh);
}

function buildMarkings(ctx) {
  const { B, T, rr, gray } = ctx;
  const sY = (x, z) => slopeSurf(x, z);
  const rY = (x, z) => rampSurf(x, z);
  const nY = (x, z) => routeSurf(x, z);
  const WHITE = C(0xffffff);
  const flat = (bucket, w, l, cx, cz, yFn, color = WHITE, yaw = 0, lift = 0.016, segX = 4, segZ = 3) => {
    B[bucket].add(decalPlane(w, l, cx, cz, yaw, yFn, lift, segX, segZ), color);
  };

  /* ---------- slope street ---------- */
  // zebra crosswalk across the slope road, z 4.4 .. 6.2 (7 bars)
  for (let i = 0; i < 7; i++) {
    const x = -2.7 + i * 0.9;
    flat('paintW', 0.45, 1.8, x, 5.3, sY, WHITE, 0, 0.018, 2, 4);
  }
  // stop line for downhill-bound traffic (left lane = -X side)
  flat('paintW', 2.8, 0.42, -1.55, 7.25, sY, WHITE, 0, 0.018, 4, 1);
  // worn edge lines along the slope (both sides, broken at crosswalk/ramp)
  for (const sgn of [-1, 1]) {
    flat('paintW', 0.1, 7.5, sgn * 2.86, 10.4, sY, gray(0.92), 0, 0.016, 1, 8);
    flat('paintW', 0.1, 28.0, sgn * 2.86, 33.2, sY, gray(0.92), 0, 0.016, 1, 20);
  }
  // straight arrow (downhill lane, z ≈ 12.6)
  flat('paintW', 0.16, 1.5, -1.55, 12.72, sY, WHITE, 0, 0.018, 1, 3);
  flat('paintW', 0.15, 0.8, -1.34, 11.8, sY, WHITE, 0.57, 0.018, 1, 2);
  flat('paintW', 0.15, 0.8, -1.76, 11.8, sY, WHITE, -0.57, 0.018, 1, 2);

  // lettering
  let tx = null;
  try { tx = T.makeTextTexture ? T.makeTextTexture('止まれ', { wear: 0.36 }) : null; } catch (e) { tx = null; }
  addTextDecal(ctx, tx, 2.35, 2.05, -1.55, 9.75, 0, sY, 0.022);
  try { tx = T.makeTextTexture ? T.makeTextTexture('停车', { font: '900 200px "Microsoft YaHei", "Yu Gothic", sans-serif', width: 1024, height: 640, wear: 0.4 }) : null; } catch (e) { tx = null; }
  addTextDecal(ctx, tx, 1.85, 1.55, 1.55, 10.0, PI, sY, 0.022);
  try { tx = T.makeTextTexture ? T.makeTextTexture('30', { width: 768, height: 768, wear: 0.48 }) : null; } catch (e) { tx = null; }
  addTextDecal(ctx, tx, 1.45, 1.65, -1.55, 19.6, 0, sY, 0.022);
  try { tx = T.makeTextTexture ? T.makeTextTexture('通学路', { width: 1024, height: 384, wear: 0.5 }) : null; } catch (e) { tx = null; }
  addTextDecal(ctx, tx, 2.3, 0.95, 1.55, 15.4, PI, sY, 0.022);

  // patched trench seam across the slope near z ≈ 15 + a few repair patches
  flat('asphaltPatch', 6.2, 0.5, 0, 15.0, sY, gray(0.7), 0, 0.008, 8, 1);
  flat('asphaltPatch', 2.2, 1.1, 0.9, 21.4, sY, gray(0.86), 0.04, 0.008, 3, 2);
  flat('asphaltPatch', 1.8, 1.4, -1.2, 29.5, sY, gray(0.88), -0.05, 0.008, 3, 2);
  flat('asphaltPatch', 2.6, 0.9, 0.4, 38.0, sY, gray(0.85), 0.02, 0.008, 3, 1);

  /* ---------- ramp ---------- */
  // faded zebra across the ramp near Route 134
  for (let i = 0; i < 6; i++) {
    flat('paintW', 0.45, 1.8, -2.5 + i * 1.0, -6.95, rY, gray(0.95), 0, 0.018, 2, 4);
  }
  // edge lines on the ramp
  for (const sgn of [-1, 1]) {
    flat('paintW', 0.1, 3.0, sgn * 2.86, -4.75, rY, gray(0.9), 0, 0.016, 1, 6);
  }

  /* ---------- Route 134 ---------- */
  // dashed white centre line away from the crossing
  for (const sgn of [-1, 1]) {
    for (let k = 0; k < 6; k++) {
      const cx = sgn * (20 + k * 10);
      flat('paintW', 5.0, 0.15, cx, ROUTE_MID_Z, nY, WHITE, 0, 0.016, 4, 1);
    }
    // yellow no-overtaking centre section near the crossing
    flat('paintY', 11.6, 0.16, sgn * 10.1, ROUTE_MID_Z, nY, WHITE, 0, 0.017, 6, 1);
    // solid white edge lines
    flat('paintW', 71.0, 0.15, sgn * 39.5, -9.35, nY, gray(0.94), 0, 0.016, 14, 1);
    flat('paintW', 71.6, 0.15, sgn * 39.2, -18.25, nY, gray(0.94), 0, 0.016, 14, 1);
  }
  // second zebra across Route 134 (bars long in X), x ±2.8, z -18.6 .. -9.1
  for (let i = 0; i < 10; i++) {
    const z = -18.35 + i * 1.0;
    flat('paintW', 5.6, 0.45, 0, z, nY, gray(0.97), 0, 0.018, 6, 1);
  }
  // stop lines: westbound (+X) in the sea-side lane, eastbound (-X) in the inland lane
  flat('paintW', 0.45, 4.4, -4.35, -16.38, nY, WHITE, 0, 0.018, 1, 4);
  flat('paintW', 0.45, 4.4, 4.35, -11.22, nY, WHITE, 0, 0.018, 1, 4);
  // lane arrows
  // westbound (+X travel, sea lane z=-16.4)
  flat('paintW', 1.5, 0.16, 10.2, -16.4, nY, WHITE, 0, 0.018, 3, 1);
  flat('paintW', 0.15, 0.8, 11.22, -16.19, nY, WHITE, 0.98, 0.018, 1, 2);
  flat('paintW', 0.15, 0.8, 11.22, -16.61, nY, WHITE, -0.98, 0.018, 1, 2);
  // eastbound (-X travel, inland lane z=-11.2)
  flat('paintW', 1.5, 0.16, -10.2, -11.2, nY, WHITE, 0, 0.018, 3, 1);
  flat('paintW', 0.15, 0.8, -11.22, -10.99, nY, WHITE, -0.98, 0.018, 1, 2);
  flat('paintW', 0.15, 0.8, -11.22, -11.41, nY, WHITE, 0.98, 0.018, 1, 2);
  // faded "30" in each lane
  try { tx = T.makeTextTexture ? T.makeTextTexture('30', { width: 768, height: 768, wear: 0.55 }) : null; } catch (e) { tx = null; }
  addTextDecal(ctx, tx, 1.5, 1.9, 15.2, -16.4, -PI / 2, nY, 0.024, 0xdcd9d0, 2, 5);
  addTextDecal(ctx, tx, 1.5, 1.9, -15.2, -11.2, PI / 2, nY, 0.024, 0xdcd9d0, 2, 5);

  // worn patches / resurfacing strips on Route 134
  const patches = [
    [-21, -12.4, 5.2, 1.6, 0.03], [22, -15.6, 4.2, 2.0, -0.04], [-8.5, -10.6, 2.4, 1.3, 0.07],
    [38, -16.5, 6.0, 1.8, 0.01], [-42, -14.6, 4.5, 1.5, 0.04], [8, -12.8, 2.6, 1.1, -0.02],
    [52, -11.4, 3.2, 1.5, -0.03], [-58, -16.0, 5.0, 1.9, 0.02], [-30, -9.9, 2.8, 0.8, 0.0],
    [33, -10.2, 3.6, 0.9, 0.02], [-14, -17.6, 3.0, 1.2, -0.02], [62, -15.2, 4.0, 1.6, 0.03]
  ];
  for (const [cx, cz, w, l, yaw] of patches) flat('asphaltPatch', w, l, cx, cz, nY, gray(rr(0.72, 0.9)), yaw, 0.008, 4, 2);

  // white edge lines painted over the crossing deck
  flat('paintW', 6.9, 0.1, 0, 2.8, () => 3.42, gray(0.95), 0, 0.014, 8, 1);
  flat('paintW', 6.9, 0.1, 0, -2.8, () => 3.42, gray(0.95), 0, 0.014, 8, 1);

  /* ---------- manholes ---------- */
  const manhole = (x, z, yFn, r = 0.34) => {
    const g = new THREE.CircleGeometry(r, 24);
    g.rotateX(-PI / 2);
    g.translate(x, 0, z);
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) p.setY(i, yFn(p.getX(i), p.getZ(i)) + 0.018);
    g.computeVertexNormals();
    g.userData.keepUV = true;
    B.manhole.add(g, gray(0.95));
  };
  manhole(0.8, 17.4, sY);
  manhole(1.3, -12.3, nY);
  manhole(-19.5, -15.7, nY, 0.36);
  manhole(27.5, -12.1, nY, 0.32);
  manhole(-0.6, 25.5, sY, 0.3);

  /* ---------- drain grates ---------- */
  const grate = (w, l, cx, cz, yFn, lift = 0.012, segZ = 1) => {
    B.grate.add(decalPlane(w, l, cx, cz, 0, yFn, lift, 1, segZ));
  };
  // sea-side sidewalk gutter grates
  for (const x of [-56, -44, -32, -20, -8, 7, 22, 34, 46, 58]) grate(0.55, 0.34, x, -19.42, () => 2.40, 0.01);
  // inland sidewalk grates
  for (const x of [-52, -36, -22, 10, 26, 42, 58]) grate(0.55, 0.34, x, -7.78, () => 2.40, 0.01);
  // Route 134 gutter grates (near both curbs)
  for (const x of [-62, -46, -30, -14, 10, 25, 40, 56]) grate(0.62, 0.36, x, -8.93, nY, 0.012);
  for (const x of [-68, -52, -38, -24, 8, 21, 36, 52, 66]) grate(0.62, 0.36, x, -18.66, nY, 0.012);
  // slope left gutter grates
  for (const z of [8.4, 14.8, 21.2, 27.6, 34.0, 40.4, 46.2]) grate(0.26, 0.72, -3.24, z, (x, zz) => slopeY(zz) + 0.017, 0.008, 2);
  // long trench grate across the bottom of the ramp (just above Route 134)
  grate(5.3, 0.34, 0, -8.12, rY, 0.014);
}

/* __WORLD_BUILDERS__ */

/* ==========================================================================
   createWorld — public API
   ========================================================================== */
export function createWorld(scene, textures) {
  const group = new THREE.Group();
  group.name = 'world';
  const T = textures || {};
  const M = buildWorldMaterials(T);
  const rng = makeRng(20261215);
  const rr = (a, b) => a + (b - a) * rng();

  // ---- buckets -------------------------------------------------------------
  const B = {};
  const mk = (key, matKey, tile, opts) => { B[key] = new Bucket(key, M[matKey], tile, opts); };
  mk('underlay', 'underlay', 1, { cast: false, receive: false });
  mk('asphaltWorn', 'asphaltWorn', 4.5, { cast: false });
  mk('asphalt', 'asphalt', 4.5, { cast: false });
  mk('asphaltPatch', 'asphaltPatch', 4.0, { cast: false });
  mk('concrete', 'concrete', 3.5);
  mk('stone', 'stone', 2.5);
  mk('ballast', 'ballast', 2.6, { cast: false });
  mk('rustMetal', 'rustMetal', 1.5);
  mk('railTop', 'railTop', 1, { cast: false });
  mk('deckYellow', 'deckYellow', 0.55);
  mk('rubber', 'rubber', 1);
  mk('paintW', 'paintW', 1.7, { cast: false, receive: false, renderOrder: 1 });
  mk('paintY', 'paintY', 1.7, { cast: false, receive: false, renderOrder: 1 });
  mk('stucco', 'stucco', 3.0);
  mk('roof', 'roof', 2.2);
  mk('wood', 'wood', 1.5);
  mk('corrugated', 'corrugated', 1.0);
  mk('trunk', 'trunk', 0.7);
  mk('sand', 'sand', 6.5, { cast: false });
  mk('sandWet', 'sandWet', 6.5, { cast: false });
  mk('plastic', 'plastic', 1);
  mk('metalDark', 'metalDark', 1);
  mk('metalLight', 'metalLight', 1);
  mk('glass', 'glass', 1);
  mk('foliage', 'foliage', 1);
  mk('stain', 'stain', 1, { cast: false, renderOrder: 0 });
  mk('soil', 'soil', 1, { cast: false });
  mk('fenceMesh', 'fenceMesh', 1, { cast: false, receive: false, renderOrder: 3 });
  mk('grate', 'grate', 1, { cast: false, receive: false, renderOrder: 1 });
  mk('manhole', 'manhole', 1, { cast: false });

  const ctx = { B, M, T, rng, rr, group, gray: (k) => new THREE.Color(k, k, k) };

  buildTerrain(ctx);
  buildRailway(ctx);
  buildMarkings(ctx);
  buildWalls(ctx);
  buildBeachDetails(ctx);
  buildBuildings(ctx);
  buildStation(ctx);
  buildVegetation(ctx);

  // ---- finalize buckets -----------------------------------------------------
  for (const key of Object.keys(B)) {
    B[key].build(group);
  }

  // ---- layer / shadows --------------------------------------------------------
  group.traverse((o) => {
    o.layers.set(LAYER.STATIC);
    if (o.isMesh) {
      o.updateMatrix();
      o.matrixAutoUpdate = false;
    }
  });
  scene.add(group);

  const stats = { meshes: 0, triangles: 0, calls: 0 };
  group.traverse((o) => {
    if (o.isMesh) {
      stats.meshes++;
      const g = o.geometry;
      const tris = (g.index ? g.index.count : g.attributes.position.count) / 3;
      stats.triangles += Math.round(tris * (o.isInstancedMesh ? o.count : 1));
      stats.calls++;
    }
  });
  group.userData.stats = stats;

  function update(t, dt) { /* fully static world */ }

  return { group, update };
}

/* ==========================================================================
   9. Retaining walls, terraces, fences
   ========================================================================== */
function wallSegInfo() {
  const segs = [];
  for (let k = 0; k < 8; k++) {
    const z0 = 3.2 + 6 * k, z1 = Math.min(z0 + 6, 47.6), zm = (z0 + z1) / 2;
    const sy = slopeY(zm);
    segs.push({ k, z0, z1, zm, sy, leftTop: sy + 2.4, leftPad: sy + 2.46, rightTop: sy + 0.85, rightPad: sy + 0.90 });
  }
  return segs;
}

function buildWalls(ctx) {
  const { B, rr, gray } = ctx;
  const segs = wallSegInfo();
  ctx.segs = segs;
  const RIGHT = 3.38;

  /* ---------------- left / east tall retaining wall ---------------- */
  for (const s of segs) {
    const { k, z0, z1, leftTop: topY, sy } = s;
    const baseY = slopeY(z0) - 0.25;
    const stoneTop = sy + 1.55;
    const kk = rr(0.88, 1.0);
    // stone masonry lower section (face 5 cm proud at x = -3.33)
    B.stone.add(spanBox(-3.95, -3.33, baseY - 0.3, stoneTop, z0, z1), gray(kk));
    // stone footing plinth (slightly proud, darker, damp)
    B.stone.add(spanBox(-3.95, -3.285, baseY - 0.3, slopeY(z0) + 0.34, z0, z1), gray(kk * 0.78));
    // concrete upper section
    B.concrete.add(spanBox(-3.95, -3.38, stoneTop - 0.02, topY, z0, z1), gray(kk * 0.92 + 0.06));
    // string course band between stone and concrete
    B.concrete.add(spanBox(-3.96, -3.30, stoneTop - 0.07, stoneTop + 0.09, z0, z1), gray(0.98));
    // protruding cap
    B.concrete.add(spanBox(-4.03, -3.23, topY, topY + 0.14, z0 - 0.02, z1 + 0.02), gray(1.02));
    // buttress + pilaster at the start of every segment
    B.stone.add(spanBox(-3.95, -3.12, baseY - 0.3, stoneTop + 0.02, z0 - 0.02, z0 + 0.5), gray(kk * 0.92));
    B.concrete.add(spanBox(-3.95, -3.24, stoneTop + 0.02, topY - 0.04, z0, z0 + 0.42), gray(kk * 0.95 + 0.04));

    // weep holes along the stone face
    for (let z = z0 + 1.3; z < z1 - 0.4; z += 1.55) {
      const wy = slopeY(z) + 0.82;
      B.stain.add(cylGeo(0.038, 0.038, 0.05, -3.325, wy, z, 8, [0, 0, PI / 2]), C(0x14130f));
      B.stain.add(wallPlane(0.1, 0.5, '+x', -3.327, wy - 0.27, z), new THREE.Color(0.11, 0.115, 0.09));
    }
    // drainage pipe on the concrete section
    const pipeZ = z0 + (k % 2 ? 2.0 : 4.2);
    if (pipeZ < z1 - 0.5) {
      const py = topY - 0.62;
      B.concrete.add(cylGeo(0.055, 0.055, 0.3, -3.24, py, pipeZ, 10, [0, 0, PI / 2]), gray(0.55));
      B.stain.add(wallPlane(0.2, 0.85, '+x', -3.376, py - 0.5, pipeZ), new THREE.Color(0.1, 0.12, 0.085));
      B.stain.add(wallPlane(0.4, 0.5, '+x', -3.376, py - 0.95, pipeZ + 0.05), new THREE.Color(0.14, 0.15, 0.1));
    }
    // dark water streaks on the concrete face + moss patches near the joint
    const r3 = makeRng(900 + k * 17);
    for (let i = 0; i < 5; i++) {
      const sz = z0 + 0.6 + r3() * (z1 - z0 - 1.2);
      const w = 0.16 + r3() * 0.42, h = 0.5 + r3() * 1.3;
      const yc = topY - 0.18 - h / 2;
      const c = new THREE.Color().setRGB(0.1 + r3() * 0.05, 0.105 + r3() * 0.05, 0.09 + r3() * 0.03);
      B.stain.add(wallPlane(w, h, '+x', -3.376, yc, sz), c);
    }
    for (let i = 0; i < 4; i++) {
      const sz = z0 + 0.5 + r3() * (z1 - z0 - 1.0);
      const w = 0.4 + r3() * 0.8, h = 0.18 + r3() * 0.3;
      const c = new THREE.Color().setRGB(0.07 + r3() * 0.04, 0.12 + r3() * 0.05, 0.04);
      B.stain.add(wallPlane(w, h, '+x', -3.327, stoneTop - 0.1 - r3() * 0.5, sz), c);
      B.stain.add(wallPlane(w * 0.7, h * 0.8, '+x', -3.326, slopeY(sz) + 0.2 + r3() * 0.3, sz + 0.3), c);
    }
  }

  // concrete stair / storage-door niche near z ≈ 10.4 (segment 1)
  {
    const zc = 10.45, roadY = slopeY(zc);
    const top1 = roadY + 0.15, top2 = roadY + 0.30, thr = roadY + 0.45;
    B.concrete.add(spanBox(-3.33, -2.98, roadY - 0.3, top1, zc - 0.62, zc + 0.62), gray(0.86));
    B.concrete.add(spanBox(-3.33, -3.13, roadY - 0.3, top2, zc - 0.62, zc + 0.62), gray(0.9));
    B.concrete.add(spanBox(-3.34, -3.16, roadY - 0.3, thr, zc - 0.62, zc + 0.62), gray(0.94));
    // dark recess frame
    B.rubber.add(spanBox(-3.36, -3.315, thr, thr + 1.64, zc - 0.57, zc + 0.57), C(0x262624));
    // metal door
    B.metalLight.add(spanBox(-3.335, -3.305, thr + 0.02, thr + 1.6, zc - 0.49, zc + 0.49), C(0x3d4c48));
    for (const gy of [0.42, 0.86, 1.28]) {
      B.metalDark.add(spanBox(-3.308, -3.298, thr + gy, thr + gy + 0.025, zc - 0.46, zc + 0.46), C(0x1e2322));
    }
    B.metalLight.add(spanBox(-3.302, -3.27, thr + 0.78, thr + 0.86, zc + 0.32, zc + 0.42), C(0xb0aca0));
    // lintel + small drip hood
    B.concrete.add(spanBox(-3.42, -3.22, thr + 1.64, thr + 1.78, zc - 0.68, zc + 0.68), gray(1.0));
    B.concrete.add(spanBox(-3.44, -3.1, thr + 1.78, thr + 1.86, zc - 0.72, zc + 0.72), gray(0.94));
  }

  /* ---------------- chain-link / green mesh fence on the left wall cap ---------------- */
  for (const s of segs) {
    if (s.z0 > 40.5) continue;
    const capTop = s.leftTop + 0.14;
    const za = s.z0 + 0.15, zb = Math.min(s.z1 - 0.15, 40.6);
    if (zb - za < 1.0) continue;
    const fx = -3.62;
    for (let z = za; z <= zb + 0.01; z += 2.4) {
      B.metalLight.add(cylGeo(0.03, 0.03, 1.86, fx, capTop + 0.93, Math.min(z, zb), 8), C(0x8c9492));
    }
    B.metalLight.add(cylBetween([fx, capTop + 1.74, za], [fx, capTop + 1.74, zb], 0.024, 8), C(0x8c9492));
    B.metalLight.add(cylBetween([fx, capTop + 0.92, za], [fx, capTop + 0.92, zb], 0.018, 8), C(0x8c9492));
    const len = zb - za, h = 1.62;
    const g = new THREE.PlaneGeometry(len, h);
    g.rotateY(PI / 2);
    g.translate(fx, capTop + 0.14 + h / 2, (za + zb) / 2);
    B.fenceMesh.add(g);
  }

  /* ---------------- right / west low wall (broken by two step openings) ---------------- */
  const openings = { 1: [[13.8, 15.2]], 3: [[25.4, 26.8]] };
  for (const s of segs) {
    const opens = openings[s.k] || [];
    let zc = s.z0;
    const spans = [];
    for (const [oa, ob] of opens) { if (oa > zc) spans.push([zc, oa]); zc = ob; }
    if (zc < s.z1) spans.push([zc, s.z1]);
    const stoneTop = s.sy + 0.5;
    for (const [za, zb] of spans) {
      const kk = rr(0.88, 1.0);
      const baseY = slopeY(za) - 0.28;
      B.stone.add(spanBox(RIGHT, 3.82, baseY - 0.3, stoneTop, za, zb), gray(kk));
      B.stone.add(spanBox(RIGHT, 3.86, baseY - 0.3, slopeY(za) + 0.3, za, zb), gray(kk * 0.82));
      B.concrete.add(spanBox(3.42, 3.82, stoneTop - 0.02, s.rightTop, za, zb), gray(kk * 0.92 + 0.06));
      B.concrete.add(spanBox(3.30, 3.88, s.rightTop, s.rightTop + 0.12, za - 0.02, zb + 0.02), gray(1.0));
      // a few streaks / moss on the right wall too
      const r4 = makeRng(1300 + Math.round(za * 10));
      for (let i = 0; i < 3; i++) {
        const sz = za + 0.4 + r4() * Math.max(0.2, zb - za - 0.8);
        const h = 0.35 + r4() * 0.4, w = 0.15 + r4() * 0.3;
        const c = new THREE.Color().setRGB(0.1 + r4() * 0.04, 0.11 + r4() * 0.04, 0.085);
        B.stain.add(wallPlane(w, h, '-x', 3.418, s.rightTop - 0.08 - h / 2, sz), c);
      }
    }
    for (const [oa, ob] of opens) {
      const zm = (oa + ob) / 2, roadY = slopeY(zm), N = 4, rise = (s.rightPad - roadY) / N, run = 0.32;
      for (let i = 0; i < N; i++) {
        const top = roadY + rise * (i + 1);
        B.concrete.add(spanBox(3.42 + run * i, 3.42 + run * (i + 1) + 0.02, roadY - 0.3, top, oa, ob), gray(0.9 + 0.04 * (i % 2)));
      }
      B.concrete.add(spanBox(3.42 + run * N, 5.5, s.rightPad - 0.5, s.rightPad, oa, ob), gray(0.92));
      for (const [ca, cb] of [[oa - 0.22, oa], [ob, ob + 0.22]]) {
        B.concrete.add(spanBox(3.38, 5.55, roadY - 0.3, s.rightPad + 0.34, ca, cb), gray(0.88));
        B.concrete.add(spanBox(3.34, 5.58, s.rightPad + 0.34, s.rightPad + 0.41, ca - 0.03, cb + 0.03), gray(0.98));
      }
      // handrail on the uphill cheek
      const rz = ob - 0.07;
      const p0 = [3.66, roadY + 0.15 + 0.9, rz];
      const p1 = [3.66 + run * 2, roadY + rise * 2 + 0.9, rz];
      const p2 = [3.66 + run * 4, s.rightPad + 0.9, rz];
      for (const p of [p0, p1, p2]) B.metalLight.add(cylGeo(0.025, 0.025, 0.92, p[0], p[1] - 0.46, p[2], 8), C(0x8f9694));
      B.metalLight.add(cylBetween(p0, p1, 0.024, 8), C(0x8f9694));
      B.metalLight.add(cylBetween(p1, p2, 0.024, 8), C(0x8f9694));
    }
  }

  /* ---------------- terraces behind the walls ---------------- */
  for (const s of segs) {
    // left terrace pad
    B.concrete.add(spanBox(-34, -3.95, 2.6, s.leftPad, s.z0, s.z1), gray(0.76));
    const gcL = s.k <= 1 ? new THREE.Color(0.3, 0.31, 0.19) : new THREE.Color(0.44, 0.42, 0.32);
    B.soil.add(spanBox(-34, -3.98, s.leftPad, s.leftPad + 0.02, s.z0, s.z1), gcL);
    const prevL = s.k === 0 ? 3.02 : segs[s.k - 1].leftPad;
    B.stone.add(spanBox(-34, -3.84, prevL - 0.12, s.leftPad + 0.05, s.z0 - 0.07, s.z0 + 0.1), gray(rr(0.86, 0.98)));
    B.concrete.add(spanBox(-34, -3.84, s.leftPad + 0.05, s.leftPad + 0.13, s.z0 - 0.11, s.z0 + 0.14), gray(0.96));

    // right terrace pad
    B.concrete.add(spanBox(3.82, 34, 2.6, s.rightPad, s.z0, s.z1), gray(0.76));
    const gcR = s.k % 2 ? new THREE.Color(0.34, 0.34, 0.21) : new THREE.Color(0.4, 0.37, 0.25);
    B.soil.add(spanBox(3.85, 34, s.rightPad, s.rightPad + 0.02, s.z0, s.z1), gcR);
    const prevR = s.k === 0 ? 3.02 : segs[s.k - 1].rightPad;
    B.stone.add(spanBox(3.84, 34, prevR - 0.12, s.rightPad + 0.05, s.z0 - 0.07, s.z0 + 0.1), gray(rr(0.86, 0.98)));
    B.concrete.add(spanBox(3.84, 34, s.rightPad + 0.05, s.rightPad + 0.13, s.z0 - 0.11, s.z0 + 0.14), gray(0.96));
  }

  /* ---------------- ramp side walls (stone) ---------------- */
  for (const sgn of [-1, 1]) {
    const xa = sgn > 0 ? 3.38 : -3.83, xb = sgn > 0 ? 3.83 : -3.38;
    const faceX = sgn > 0 ? 3.38 : -3.38;
    B.stone.add(spanBox(xa, xb, 2.3, 3.36, -7.45, -3.2), gray(0.94));
    B.concrete.add(spanBox(xa - 0.05, xb + 0.05, 3.36, 3.44, -7.5, -3.15), gray(1.0));
    // buttress
    const bx0 = sgn > 0 ? faceX - 0.22 : faceX, bx1 = sgn > 0 ? faceX : faceX + 0.22;
    B.stone.add(spanBox(bx0, bx1, 2.4, 3.1, -5.45, -5.05), gray(0.84));
    // moss / streak on ramp wall
    for (let i = 0; i < 4; i++) {
      const sz = -6.9 + i * 0.95 + rr(-0.2, 0.2);
      const c = new THREE.Color().setRGB(0.09, 0.11, 0.07);
      B.stain.add(wallPlane(0.3 + rr(0, 0.3), 0.3 + rr(0, 0.35), sgn > 0 ? '-x' : '+x', faceX - sgn * 0.006, rampY(sz) + 0.45, sz), c);
    }
  }

  /* ---------------- embankment retaining wall facing Route 134 (z ≈ -7.45) ---------------- */
  const embSpans = [[-75, -30.1], [-22.3, -3.83], [3.83, 17.5], [23.5, 75]];
  for (const [xa, xb] of embSpans) {
    for (let x0 = xa; x0 < xb - 0.01; x0 += 6) {
      const x1 = Math.min(xb, x0 + 6);
      const kk = rr(0.86, 0.98);
      B.stone.add(spanBox(x0, x1, 2.3, 3.36, -7.45, -7.05), gray(kk));
      B.concrete.add(spanBox(x0 - 0.02, x1 + 0.02, 3.36, 3.44, -7.52, -7.0), gray(1.0));
      if (x0 > xa + 0.01) B.stain.add(spanBox(x0 - 0.02, x0 + 0.02, 2.42, 3.34, -7.462, -7.45), C(0x2a2824));
    }
    // streaks + moss on the embankment wall
    const r5 = makeRng(1700 + Math.round(xa));
    for (let x = xa + 1; x < xb - 1; x += 2.2) {
      const xx = x + r5() * 1.2;
      const c = new THREE.Color().setRGB(0.1 + r5() * 0.05, 0.11 + r5() * 0.05, 0.085);
      B.stain.add(wallPlane(0.2 + r5() * 0.35, 0.3 + r5() * 0.5, '-z', xx, 3.0 - r5() * 0.15, -7.457), c);
    }
  }
  // low green railing on top of the embankment wall
  for (const [xa, xb] of embSpans) {
    for (let x = Math.ceil((xa + 0.6) / 2.0) * 2.0; x < xb - 0.4; x += 2.0) {
      B.metalLight.add(cylGeo(0.028, 0.028, 0.85, x, 3.44 + 0.425, -7.24, 8), C(0x8b928e));
    }
    B.metalLight.add(cylBetween([xa + 0.2, 4.27, -7.24], [xb - 0.2, 4.27, -7.24], 0.026, 8), C(0x8b928e));
    B.metalLight.add(cylBetween([xa + 0.2, 3.86, -7.24], [xb - 0.2, 3.86, -7.24], 0.02, 8), C(0x8b928e));
  }

  /* ---------------- embankment soil strips either side of the track ---------------- */
  const soilCol = (x, z) => { const k = 0.9 + 0.1 * Math.sin(x * 0.7 + z * 2.1); return [0.33 * k, 0.32 * k, 0.2 * k]; };
  for (const [xa, xb] of [[-75, -3.38], [3.38, 75]]) {
    const xsS = []; for (let x = xa; x < xb; x += 4.5) xsS.push(x); xsS.push(xb);
    B.soil.add(surfaceGeo(xsS, [-7.05, -4.85, -2.68], () => 3.10, (x, z) => [x / 3, z / 3], soilCol));
    B.soil.add(surfaceGeo(xsS, [2.68, 3.2], () => 3.10, (x, z) => [x / 3, z / 3], soilCol));
  }
  // far ground strips beside the track beyond the terraces (station + backdrop houses)
  for (const [xa, xb] of [[-75, -34], [34, 75]]) {
    B.soil.add(spanBox(xa, xb, 3.02, 3.10, 3.2, 16.5), new THREE.Color(0.34, 0.33, 0.22));
  }
}

/* ==========================================================================
   10. Beach scatter: rocks, driftwood, seaweed, tetrapods
   ========================================================================== */
function buildBeachDetails(ctx) {
  const { B, rr, gray } = ctx;
  const bh = ctx.beachHeight;
  const r6 = makeRng(8123);

  // ---- rocks (jittered icosahedra)
  const rockGeo = (sx, sy, sz, x, y, z, rot) => {
    const g = new THREE.IcosahedronGeometry(1, 0);
    g.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rot[0], rot[1], rot[2])));
    g.scale(sx, sy, sz);
    g.translate(x, y, z);
    return g;
  };
  for (let i = 0; i < 30; i++) {
    const x = -68 + r6() * 136, z = -55.2 + r6() * 4.4;
    const s = 0.16 + r6() * 0.42;
    B.concrete.add(rockGeo(s * (0.9 + r6() * 0.6), s * (0.5 + r6() * 0.35), s * (0.8 + r6() * 0.5), x, bh(x, z) + s * 0.25, z, [r6() * 0.6, r6() * 6, r6() * 0.6]), gray(0.42 + r6() * 0.22));
  }
  for (let i = 0; i < 14; i++) {
    const x = -64 + r6() * 128, z = -22.0 - r6() * 1.6;
    if (x > 11.6 && x < 16.6) continue;
    const s = 0.18 + r6() * 0.34;
    B.concrete.add(rockGeo(s * (0.9 + r6() * 0.5), s * (0.55 + r6() * 0.3), s * (0.8 + r6() * 0.5), x, bh(x, z) + s * 0.25, z, [r6() * 0.5, r6() * 6, r6() * 0.5]), gray(0.4 + r6() * 0.18));
  }
  for (let i = 0; i < 12; i++) {
    const x = -40 + r6() * 80, z = -46 + r6() * 18;
    const s = 0.1 + r6() * 0.2;
    B.concrete.add(rockGeo(s * 1.2, s * 0.6, s, x, bh(x, z) + s * 0.2, z, [r6() * 0.5, r6() * 6, r6() * 0.5]), gray(0.46 + r6() * 0.18));
  }

  // ---- driftwood
  for (let i = 0; i < 10; i++) {
    const x = -36 + r6() * 76, z = -48 + r6() * 17;
    const len = 1.3 + r6() * 1.9, rad = 0.07 + r6() * 0.07;
    const yaw = r6() * PI, tilt = (r6() - 0.5) * 0.15;
    const y = bh(x, z) + rad * 0.85;
    B.wood.add(cylGeo(rad * 0.8, rad, len, x, y, z, 8, [tilt, yaw, PI / 2]), new THREE.Color(0.62 + r6() * 0.12, 0.56 + r6() * 0.1, 0.47 + r6() * 0.08));
    if (r6() > 0.4) {
      const bx = x + Math.cos(yaw) * len * 0.25, bz = z - Math.sin(yaw) * len * 0.25;
      B.wood.add(cylGeo(rad * 0.4, rad * 0.6, len * 0.4, bx, y + rad * 0.4, bz, 6, [tilt, yaw + 0.9, PI / 2]), new THREE.Color(0.6, 0.54, 0.45));
    }
  }

  // ---- seaweed wrack line (dark olive ribbon at z ≈ -50.5) + clumps
  {
    const xs = []; for (let x = -72; x <= 72.001; x += 2.0) xs.push(x);
    const cols = [-0.28, 0, 0.28];
    const zc = (x) => -50.4 + 0.45 * Math.sin(x * 0.17) + 0.2 * Math.sin(x * 0.53 + 1.0);
    const pos = [], col = [], uv = [], idx = [];
    const nx = xs.length;
    for (let i = 0; i < nx; i++) {
      const x = xs[i], z0 = zc(x);
      const gap = 0.5 + 0.5 * Math.sin(x * 0.31 + 2.0);
      for (let c = 0; c < 3; c++) {
        const z = z0 + cols[c] * (0.6 + 0.5 * gap);
        pos.push(x, bh(x, z) + 0.035, z);
        uv.push(x / 3, z / 3);
        const k = 0.7 + 0.3 * Math.sin(x * 1.3 + c * 2.1);
        col.push(0.13 * k, 0.12 * k, 0.055 * k);
      }
    }
    for (let i = 0; i < nx - 1; i++) for (let c = 0; c < 2; c++) {
      const a = i * 3 + c, b = a + 1, d = a + 3, e = a + 4;
      idx.push(a, d, b, b, d, e);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.setIndex(idx); g.computeVertexNormals(); g.userData.keepUV = true;
    B.soil.add(g);
    for (let i = 0; i < 26; i++) {
      const x = -60 + r6() * 120, z = -50.2 + (r6() - 0.5) * 2.2;
      const s = 0.18 + r6() * 0.3;
      const g2 = new THREE.IcosahedronGeometry(1, 0);
      g2.scale(s * 1.6, s * 0.22, s);
      g2.rotateY(r6() * 6);
      g2.translate(x, bh(x, z) + 0.04, z);
      B.soil.add(g2, new THREE.Color(0.1 + r6() * 0.04, 0.1 + r6() * 0.03, 0.045));
    }
  }

  // ---- concrete tetrapods near the east breakwater (-X side)
  {
    const dirs = [[1, 1, 1], [1, -1, -1], [-1, 1, -1], [-1, -1, 1]].map((d) => new THREE.Vector3(d[0], d[1], d[2]).normalize());
    const r7 = makeRng(31337);
    for (let i = 0; i < 10; i++) {
      const x = -66 + r7() * 15, z = -55.5 + r7() * 7.5;
      const y = bh(x, z) + 0.62 + r7() * 0.15;
      const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(r7() * 6, r7() * 6, r7() * 6));
      const k = 0.66 + r7() * 0.12;
      const parts = [];
      for (const d of dirs) {
        const dd = d.clone().applyQuaternion(q);
        const a = new THREE.Vector3(x, y, z).addScaledVector(dd, 0.2);
        const b = new THREE.Vector3(x, y, z).addScaledVector(dd, 1.62);
        parts.push(cylBetween(a, b, 0.3, 10, 0.21));
      }
      const hub = new THREE.IcosahedronGeometry(0.42, 1);
      hub.translate(x, y, z);
      parts.push(hub);
      for (const p of parts) B.concrete.add(p, gray(k));
    }
  }
}

/* ==========================================================================
   11. Building helpers: roofs, windows, balconies, houses
   ========================================================================== */
function addGableRoof(B, cx, baseY, cz, w, d, rise, over, ridgeAxis, roofColor, gableColor) {
  const thick = 0.13;
  const Yr = baseY + rise;
  const alongX = ridgeAxis === 'x';
  const span = alongX ? d : w;
  const len = alongX ? w : d;
  const m = rise / (span / 2);
  const run = span / 2 + over;
  const s = run * Math.sqrt(1 + m * m);
  const a = Math.atan(m);
  const slabLen = len + 2 * over;
  for (const sgn of [1, -1]) {
    const g = alongX ? new THREE.BoxGeometry(slabLen, thick, s) : new THREE.BoxGeometry(s, thick, slabLen);
    const off = run / 2, cy = Yr - m * run / 2 + thick * 0.35;
    if (alongX) {
      g.rotateX(sgn * a);
      g.translate(cx, cy, cz + sgn * off);
    } else {
      g.rotateZ(-sgn * a);
      g.translate(cx + sgn * off, cy, cz);
      g.userData.uvSwap = true;
    }
    B.roof.add(g, roofColor);
  }
  const cap = alongX ? boxGeo(slabLen + 0.05, 0.14, 0.34, cx, Yr + 0.09, cz) : boxGeo(0.34, 0.14, slabLen + 0.05, cx, Yr + 0.09, cz);
  B.roof.add(cap, shade(roofColor, 0.82));
  // gable end walls
  const shape = new THREE.Shape();
  shape.moveTo(-span / 2, 0); shape.lineTo(span / 2, 0); shape.lineTo(0, rise); shape.closePath();
  for (const sgn of [1, -1]) {
    const gg = new THREE.ShapeGeometry(shape);
    if (alongX) {
      gg.rotateY(sgn * PI / 2);
      gg.translate(cx + sgn * (w / 2 - 0.03), baseY, cz);
    } else {
      if (sgn < 0) gg.rotateY(PI);
      gg.translate(cx, baseY, cz + sgn * (d / 2 - 0.03));
    }
    B.stucco.add(gg, gableColor);
  }
}

function addHipRoof(B, cx, baseY, cz, w, d, rise, over, roofColor) {
  let alongZ = false;
  if (w < d) { const t = w; w = d; d = t; alongZ = true; }
  const Yr = baseY + rise;
  const wx = w / 2 + over, run = d / 2 + over, eY = Yr - (rise / (d / 2)) * run;
  const L = Math.max(0.01, w - d) / 2;
  const P = (lx, y, lz) => alongZ ? [cx + lz, y, cz - lx] : [cx + lx, y, cz + lz];
  const uDir = alongZ ? [0, 1] : [1, 0];
  const faces = [
    [P(-wx, eY, run), P(wx, eY, run), P(L, Yr, 0), P(-L, Yr, 0)],
    [P(wx, eY, -run), P(-wx, eY, -run), P(-L, Yr, 0), P(L, Yr, 0)],
    [P(wx, eY, run), P(wx, eY, -run), P(L, Yr, 0)],
    [P(-wx, eY, -run), P(-wx, eY, run), P(-L, Yr, 0)]
  ];
  for (const f of faces) B.roof.add(polyGeo(f, uDir, 2.2), roofColor);
  const cap = alongZ ? boxGeo(0.34, 0.13, 2 * L + 0.3, cx, Yr + 0.06, cz) : boxGeo(2 * L + 0.3, 0.13, 0.34, cx, Yr + 0.06, cz);
  B.roof.add(cap, shade(roofColor, 0.8));
  // eave fascia
  const fc = shade(roofColor, 0.55);
  const fw = 0.1, fh = 0.15, fy = eY - fh / 2 + 0.03;
  if (!alongZ) {
    B.roof.add(boxGeo(2 * wx + 0.06, fh, fw, cx, fy, cz + run), fc);
    B.roof.add(boxGeo(2 * wx + 0.06, fh, fw, cx, fy, cz - run), fc);
    B.roof.add(boxGeo(fw, fh, 2 * run + 0.06, cx + wx, fy, cz), fc);
    B.roof.add(boxGeo(fw, fh, 2 * run + 0.06, cx - wx, fy, cz), fc);
  } else {
    B.roof.add(boxGeo(fw, fh, 2 * wx + 0.06, cx + run, fy, cz), fc);
    B.roof.add(boxGeo(fw, fh, 2 * wx + 0.06, cx - run, fy, cz), fc);
    B.roof.add(boxGeo(2 * run + 0.06, fh, fw, cx, fy, cz + wx), fc);
    B.roof.add(boxGeo(2 * run + 0.06, fh, fw, cx, fy, cz - wx), fc);
  }
}

function addWindow(B, facing, x0, z0, u, y, w, h, opts = {}) {
  const glass = opts.glass ?? 0x2a4a54;
  const frame = opts.frame ?? 0xd6d3c8;
  B.glass.add(lbox(facing, w, h, 0.05, u, y, 0.03, x0, z0), glass);
  B.metalLight.add(lbox(facing, w + 0.16, 0.08, 0.12, u, y + h / 2 + 0.04, 0.05, x0, z0), frame);
  B.metalLight.add(lbox(facing, w + 0.2, 0.07, 0.2, u, y - h / 2 - 0.035, 0.07, x0, z0), frame);
  B.metalLight.add(lbox(facing, 0.07, h + 0.02, 0.12, u - w / 2 - 0.035, y, 0.05, x0, z0), frame);
  B.metalLight.add(lbox(facing, 0.07, h + 0.02, 0.12, u + w / 2 + 0.035, y, 0.05, x0, z0), frame);
  if (opts.mullion !== false) B.metalLight.add(lbox(facing, 0.05, h, 0.1, u, y, 0.055, x0, z0), frame);
  if (h > 1.25) B.metalLight.add(lbox(facing, w, 0.045, 0.1, u, y + 0.03, 0.055, x0, z0), frame);
}

function addBalcony(B, facing, x0, z0, u, y, w, depth, slabColor, railColor = 0x4a4a46) {
  B.concrete.add(lbox(facing, w, 0.14, depth, u, y, depth / 2, x0, z0), slabColor);
  const nEdge = depth - 0.05;
  B.concrete.add(lbox(facing, w, 0.92, 0.08, u, y + 0.53, nEdge, x0, z0), slabColor);
  B.concrete.add(lbox(facing, 0.08, 0.92, depth, u - w / 2 + 0.04, y + 0.53, depth / 2, x0, z0), slabColor);
  B.concrete.add(lbox(facing, 0.08, 0.92, depth, u + w / 2 - 0.04, y + 0.53, depth / 2, x0, z0), slabColor);
  B.metalLight.add(lbox(facing, w + 0.06, 0.06, 0.12, u, y + 1.02, nEdge, x0, z0), railColor);
}

function addAC(B, facing, x0, z0, u, y, n = 0.36) {
  B.metalLight.add(lbox(facing, 0.78, 0.56, 0.3, u, y, n, x0, z0), C(0xd9d6cc));
  B.metalLight.add(lbox(facing, 0.84, 0.05, 0.38, u, y - 0.3, n, x0, z0), C(0x6a6a64));
  B.metalDark.add(ldisc(facing, 0.19, 0.03, u - 0.14, y, n + 0.155, x0, z0), C(0x3a3a36));
  B.metalDark.add(lbox(facing, 0.13, 0.4, 0.02, u + 0.25, y, n + 0.16, x0, z0), C(0x8a8a82));
}

function addDoor(B, facing, x0, z0, u, yBase, w = 0.95, h = 2.05, color = 0x5a4636) {
  B.metalLight.add(lbox(facing, w + 0.14, h + 0.08, 0.1, u, yBase + h / 2 + 0.04, 0.03, x0, z0), C(0xcfccc2));
  B.wood.add(lbox(facing, w, h, 0.08, u, yBase + h / 2, 0.06, x0, z0), color);
  B.metalLight.add(lbox(facing, 0.03, 0.18, 0.06, u + w * 0.34, yBase + h * 0.48, 0.11, x0, z0), C(0xb0aca0));
  B.concrete.add(lbox(facing, w + 0.3, 0.16, 0.5, u, yBase - 0.06, 0.25, x0, z0), new THREE.Color(0.84, 0.83, 0.79));
}

function addDownpipe(B, x, y0, y1, z, color = 0x6b665e) {
  B.metalLight.add(cylGeo(0.045, 0.045, y1 - y0, x, (y0 + y1) / 2, z, 8), C(color));
}

/** Generic Japanese seaside house, front facade faces -X (toward the slope street). */
function addHouse(ctx, o) {
  const { B, gray } = ctx;
  const {
    x0, z0, w, d, base, floors = 2, floorH = 2.7, wall, roof,
    roofType = 'gable', ridge = 'z', rise = 2.0, over = 0.55,
    frontWins = [], sideWinsZ = [], sideWinsPZ = [], balcony = null, door = null, acs = [], pipes = []
  } = o;
  const H = o.H ?? (floors * floorH + 0.3);
  const cx = x0 + w / 2, cz = z0 + d / 2;
  const F = '-x';
  // foundation (reaches down to cover the lower terrace step)
  B.concrete.add(spanBox(x0 - 0.12, x0 + w + 0.12, base - 1.8, base + 0.14, z0 - 0.12, z0 + d + 0.12), gray(0.7));
  // body
  B.stucco.add(spanBox(x0, x0 + w, base, base + H, z0, z0 + d), wall);
  // floor band
  B.concrete.add(spanBox(x0 - 0.06, x0 + w + 0.06, base + floorH - 0.09, base + floorH + 0.03, z0 - 0.06, z0 + d + 0.06), gray(0.95));
  // roof
  if (roofType === 'hip') addHipRoof(B, cx, base + H, cz, w, d, rise, over, roof);
  else addGableRoof(B, cx, base + H, cz, w, d, rise, over, ridge, roof, wall);

  for (const [u, dy, ww, hh, gl] of frontWins) addWindow(B, F, x0, z0, u, base + dy, ww, hh, { glass: gl });
  for (const [wx, dy, ww, hh, gl] of sideWinsZ) addWindow(B, '-z', x0, z0, x0 - wx, base + dy, ww, hh, { glass: gl });
  for (const [wx, dy, ww, hh, gl] of sideWinsPZ) addWindow(B, '+z', x0, z0, wx - x0, base + dy, ww, hh, { glass: gl });
  if (balcony) addBalcony(B, F, x0, z0, balcony.u, base + balcony.dy, balcony.w, balcony.depth, balcony.slab ?? new THREE.Color(0.86, 0.86, 0.84));
  if (door) addDoor(B, F, x0, z0, door.u, base + 0.16, door.w ?? 0.95, door.h ?? 2.05, door.color ?? 0x5a4636);
  for (const [u, dy, n] of acs) addAC(B, F, x0, z0, u, base + dy, n ?? 0.36);
  for (const [px, pz, c] of pipes) addDownpipe(B, px, base - 0.2, base + H + 0.25, pz, c ?? 0x6b665e);
}

/* ==========================================================================
   12. Buildings: school, houses, kiosks, backdrop
   ========================================================================== */
function buildBuildings(ctx) {
  const { B, T, rr, gray } = ctx;
  const segs = ctx.segs;
  const padL = (k) => segs[k].leftPad, padR = (k) => segs[k].rightPad;

  /* ====================== SCHOOL (left / east terrace) ====================== */
  const WHITE = 0xf1eee4;
  {
    /* ---- Wing A (z 15.6..21.0, front +x at -9.4) ---- */
    const x0 = -21.5, x1 = -9.4, z0 = 15.6, z1 = 21.0, base = padL(3) - 0.01, H = 9.8, top = base + H;
    B.concrete.add(spanBox(x0 - 0.2, x1 + 0.2, base - 1.6, base + 0.25, z0 - 0.2, z1 + 0.2), gray(0.86));
    B.stucco.add(spanBox(x0, x1, base, top, z0, z1), WHITE);
    B.concrete.add(spanBox(x0 - 0.15, x1 + 0.15, top, top + 0.22, z0 - 0.15, z1 + 0.15), gray(0.97));
    const py = top + 0.22;
    // parapet upstand
    B.concrete.add(spanBox(x1 - 0.1, x1 + 0.12, py, py + 0.5, z0, z1), gray(1.0));
    B.concrete.add(spanBox(x0 - 0.12, x1 + 0.12, py, py + 0.5, z0 - 0.12, z0), gray(1.0));
    B.concrete.add(spanBox(x0 - 0.12, x0, py, py + 0.5, z0, z1), gray(1.0));
    B.concrete.add(spanBox(x0 - 0.12, x1 + 0.12, py, py + 0.5, z1, z1 + 0.12), gray(1.0));
    // balcony slabs + solid white parapets on the front (+x) and the south (-z) side
    for (const sy of [base + 3.2, base + 6.4]) {
      B.concrete.add(spanBox(x1 - 0.05, x1 + 0.85, sy, sy + 0.18, z0 - 0.05, z1 + 0.05), gray(1.03));
      B.concrete.add(spanBox(x1 + 0.72, x1 + 0.85, sy + 0.18, sy + 1.15, z0 - 0.05, z1 + 0.05), gray(1.0));
      B.concrete.add(spanBox(x1 - 0.05, x1 + 0.85, sy + 1.15, sy + 1.21, z0 - 0.08, z1 + 0.08), gray(1.05));
      B.concrete.add(spanBox(x0 - 0.05, x1 + 0.05, sy, sy + 0.18, z0 - 0.7, z0 + 0.05), gray(1.03));
      B.concrete.add(spanBox(x0 - 0.05, x1 - 0.3, sy + 0.18, sy + 1.15, z0 - 0.7, z0 - 0.58), gray(1.0));
      B.concrete.add(spanBox(x0 - 0.08, x1 - 0.27, sy + 1.15, sy + 1.21, z0 - 0.73, z0 - 0.55), gray(1.05));
    }
    // vertical fins on the front
    for (const zf of [16.3, 18.3, 20.3]) {
      B.concrete.add(spanBox(x1 - 0.05, x1 + 0.2, base, top, zf - 0.13, zf + 0.13), gray(1.02));
    }
    // front windows (+x): u = z0 - zw
    const rowsA = [[1.72, 1.75], [4.66, 1.55], [7.88, 1.5]];
    const gA = [0x2f6f76, 0x2a626c, 0x357a80, 0x2d6a72];
    let gi = 0;
    for (const [dy, hh] of rowsA) {
      for (const zw of [17.3, 19.3]) {
        addWindow(B, '+x', x1, z0, z0 - zw, base + dy, 1.5, hh, { glass: gA[gi++ % gA.length], frame: 0xe6e3d8 });
      }
    }
    // south facade windows (-z at z0): u = x0 - wx
    for (const [dy, hh] of rowsA) {
      for (const wx of [-20.3, -18.5, -16.7, -14.9]) {
        addWindow(B, '-z', x0, z0, x0 - wx, base + dy, 1.2, hh, { glass: gA[gi++ % gA.length], frame: 0xe6e3d8 });
      }
    }
    // rooftop: stair penthouse + water tank + railing
    B.stucco.add(spanBox(-13.6, -10.6, py, py + 2.3, 18.5, 20.6), WHITE);
    B.concrete.add(spanBox(-13.8, -10.4, py + 2.3, py + 2.46, 18.3, 20.8), gray(0.96));
    B.metalLight.add(cylGeo(1.0, 1.0, 1.75, -19.2, py + 1.75, 19.6, 16), C(0xc6c4ba));
    B.metalDark.add(cylGeo(1.03, 1.03, 0.08, -19.2, py + 2.65, 19.6, 16), C(0x6a6a64));
    for (const [lx, lz] of [[-19.8, 19.0], [-18.6, 19.0], [-19.8, 20.2], [-18.6, 20.2]]) {
      B.metalDark.add(spanBox(lx - 0.05, lx + 0.05, py, py + 0.9, lz - 0.05, lz + 0.05), C(0x55554f));
    }
    // rooftop railing along the front edge
    const rx = x1 - 0.05, ry = py + 1.35;
    B.metalLight.add(cylBetween([rx, ry, z0 + 0.1], [rx, ry, z1 - 0.1], 0.028, 8), C(0xc2c6c0));
    B.metalLight.add(cylBetween([rx, py + 0.55, z0 + 0.1], [rx, py + 0.55, z1 - 0.1], 0.02, 8), C(0xc2c6c0));
    for (let z = z0 + 0.2; z < z1; z += 1.35) B.metalLight.add(cylGeo(0.026, 0.026, 1.15, rx, py + 0.575, z, 6), C(0xc2c6c0));
  }
  // curved white corner tower
  {
    const base = padL(3) - 0.01;
    const tcx = -11.3, tcz = 16.1, tr = 2.65, tBase = base - 0.55, tTop = base + 10.7;
    B.stucco.add(cylGeo(tr, tr, tTop - tBase, tcx, (tBase + tTop) / 2, tcz, 28), 0xf4f1e8);
    const gT = [0x2f7078, 0x2a626c, 0x357a80];
    const wy = [base + 2.1, base + 5.2, base + 8.3];
    for (let i = 0; i < 3; i++) {
      B.glass.add(cylGeo(tr + 0.03, tr + 0.03, 1.5, tcx, wy[i], tcz, 28, null, true), gT[i]);
      B.metalLight.add(cylGeo(tr + 0.065, tr + 0.065, 0.07, tcx, wy[i] + 0.75, tcz, 28, null, true), C(0xdcdad2));
      B.metalLight.add(cylGeo(tr + 0.065, tr + 0.065, 0.07, tcx, wy[i] - 0.75, tcz, 28, null, true), C(0xdcdad2));
      // vertical mullions around the glass band
      for (let k = 0; k < 14; k++) {
        const a = (k / 14) * TAU;
        B.metalLight.add(boxGeo(0.06, 1.5, 0.05, tcx + Math.cos(a) * (tr + 0.055), wy[i], tcz + Math.sin(a) * (tr + 0.055), [0, -a + PI / 2, 0]), C(0xdcdad2));
      }
    }
    for (const sy of [base + 3.05, base + 6.15, base + 9.2]) {
      B.concrete.add(cylGeo(tr + 0.42, tr + 0.42, 0.2, tcx, sy, tcz, 28), gray(1.03));
      B.concrete.add(cylGeo(tr + 0.42, tr + 0.42, 0.95, tcx, sy + 0.675, tcz, 28, null, true), gray(0.99));
      B.concrete.add(cylGeo(tr + 0.47, tr + 0.47, 0.07, tcx, sy + 1.2, tcz, 28), gray(1.04));
    }
    B.concrete.add(cylGeo(tr + 0.25, tr + 0.32, 0.9, tcx, base + 0.1, tcz, 28), gray(0.86));
    B.concrete.add(cylGeo(tr + 0.16, tr + 0.16, 0.5, tcx, tTop + 0.25, tcz, 28), gray(1.0));
    // rooftop railing ring
    B.metalLight.add(cylGeo(tr - 0.05, tr - 0.05, 0.05, tcx, tTop + 1.05, tcz, 28, null, true), C(0xc2c6c0));
    for (let i = 0; i < 14; i++) {
      const a = (i / 14) * TAU;
      B.metalLight.add(cylGeo(0.025, 0.025, 0.95, tcx + Math.cos(a) * (tr - 0.05), tTop + 0.55, tcz + Math.sin(a) * (tr - 0.05), 6), C(0xc2c6c0));
    }
  }
  /* ---- Wing B (z 27.2..33.2, higher pad) ---- */
  {
    const x0 = -21.5, x1 = -9.8, z0 = 27.2, z1 = 33.2, base = padL(5) - 0.01, H = 9.2, top = base + H;
    const WH = 0xece9df;
    B.concrete.add(spanBox(x0 - 0.2, x1 + 0.2, base - 1.6, base + 0.25, z0 - 0.2, z1 + 0.2), gray(0.86));
    B.stucco.add(spanBox(x0, x1, base, top, z0, z1), WH);
    B.concrete.add(spanBox(x0 - 0.15, x1 + 0.15, top, top + 0.22, z0 - 0.15, z1 + 0.15), gray(0.97));
    const py = top + 0.22;
    B.concrete.add(spanBox(x1 - 0.1, x1 + 0.12, py, py + 0.5, z0, z1), gray(1.0));
    B.concrete.add(spanBox(x0 - 0.12, x1 + 0.12, py, py + 0.5, z0 - 0.12, z0), gray(1.0));
    for (const sy of [base + 3.2, base + 6.2]) {
      B.concrete.add(spanBox(x1 - 0.05, x1 + 0.6, sy, sy + 0.18, z0 - 0.05, z1 + 0.05), gray(1.03));
      B.concrete.add(spanBox(x1 + 0.47, x1 + 0.6, sy + 0.18, sy + 1.1, z0 - 0.05, z1 + 0.05), gray(1.0));
      B.concrete.add(spanBox(x1 - 0.05, x1 + 0.6, sy + 1.1, sy + 1.16, z0 - 0.08, z1 + 0.08), gray(1.05));
    }
    for (const zf of [28.2, 30.2, 32.2]) B.concrete.add(spanBox(x1 - 0.05, x1 + 0.18, base, top, zf - 0.13, zf + 0.13), gray(1.02));
    const rowsB = [[1.72, 1.75], [4.66, 1.55], [7.55, 1.5]];
    const gB = [0x2a626c, 0x2f7078, 0x2d6a72, 0x357a80];
    let gi = 0;
    for (const [dy, hh] of rowsB) {
      for (const zw of [29.2, 31.2]) addWindow(B, '+x', x1, z0, z0 - zw, base + dy, 1.5, hh, { glass: gB[gi++ % 4], frame: 0xe6e3d8 });
      for (const wx of [-20.3, -18.5, -16.7, -14.9, -13.1]) addWindow(B, '-z', x0, z0, x0 - wx, base + dy, 1.15, hh, { glass: gB[gi++ % 4], frame: 0xe6e3d8 });
    }
    // rooftop: stair penthouse + railing
    B.stucco.add(spanBox(-12.6, -10.2, py, py + 2.1, 31.4, 32.9), WH);
    B.concrete.add(spanBox(-12.8, -10.0, py + 2.1, py + 2.25, 31.2, 33.1), gray(0.96));
    const rx = x1 - 0.05, ry = py + 1.3;
    B.metalLight.add(cylBetween([rx, ry, z0 + 0.1], [rx, ry, z1 - 0.1], 0.028, 8), C(0xc2c6c0));
    for (let z = z0 + 0.2; z < z1; z += 1.35) B.metalLight.add(cylGeo(0.026, 0.026, 1.1, rx, py + 0.55, z, 6), C(0xc2c6c0));
  }
  /* ---- Connector block (z 21.0..27.2) ---- */
  {
    const x0 = -21.0, x1 = -11.4, z0 = 21.0, z1 = 27.2, base = padL(4) - 0.01, H = 6.4, top = base + H;
    const WH = 0xe7e3d7;
    B.concrete.add(spanBox(x0 - 0.2, x1 + 0.2, base - 1.5, base + 0.25, z0 - 0.1, z1 + 0.1), gray(0.86));
    B.stucco.add(spanBox(x0, x1, base, top, z0, z1), WH);
    B.concrete.add(spanBox(x0 - 0.15, x1 + 0.15, top, top + 0.22, z0 - 0.15, z1 + 0.15), gray(0.97));
    const py = top + 0.22;
    B.concrete.add(spanBox(x1 - 0.1, x1 + 0.12, py, py + 0.45, z0, z1), gray(1.0));
    for (const sy of [base + 3.1]) {
      B.concrete.add(spanBox(x1 - 0.05, x1 + 0.5, sy, sy + 0.18, z0, z1), gray(1.03));
      B.concrete.add(spanBox(x1 + 0.38, x1 + 0.5, sy + 0.18, sy + 1.05, z0, z1), gray(1.0));
    }
    const gC = [0x2f6f76, 0x2a626c, 0x357a80];
    let gi = 0;
    for (const [dy, hh] of [[1.68, 1.6], [4.6, 1.5]]) {
      for (const zw of [22.2, 24.1, 26.0]) addWindow(B, '+x', x1, z0, z0 - zw, base + dy, 1.35, hh, { glass: gC[gi++ % 3], frame: 0xe6e3d8 });
    }
    // roof railing
    const rx = x1 - 0.05, ry = py + 1.2;
    B.metalLight.add(cylBetween([rx, ry, z0 + 0.1], [rx, ry, z1 - 0.1], 0.028, 8), C(0xc2c6c0));
    for (let z = z0 + 0.3; z < z1; z += 1.5) B.metalLight.add(cylGeo(0.026, 0.026, 1.0, rx, py + 0.5, z, 6), C(0xc2c6c0));
  }
  /* ---- green mesh fence around the school yard (x = -7.2) ---- */
  for (const s of segs) {
    if (s.k < 2 || s.k > 5) continue;
    const fx = -7.2, z0 = s.z0, z1 = s.z1, y0 = s.leftPad;
    for (let z = z0; z <= z1 + 0.01; z += 2.0) {
      B.metalLight.add(cylGeo(0.035, 0.035, 1.92, fx, y0 + 0.96, Math.min(z, z1), 8), C(0x3d6b4d));
    }
    B.metalLight.add(cylBetween([fx, y0 + 1.86, z0], [fx, y0 + 1.86, z1], 0.028, 8), C(0x3d6b4d));
    B.metalLight.add(cylBetween([fx, y0 + 0.95, z0], [fx, y0 + 0.95, z1], 0.02, 8), C(0x3d6b4d));
    const g = new THREE.PlaneGeometry(z1 - z0, 1.74);
    g.rotateY(PI / 2);
    g.translate(fx, y0 + 0.12 + 0.87, (z0 + z1) / 2);
    B.fenceMesh.add(g);
  }

  /* ====================== RIGHT / WEST HOUSES ====================== */
  // Open sea-facing yard (z 8.4..15.6): kept clear of tall buildings so the classic
  // view down the slope reveals Sagami Bay and Enoshima between the palms and poles.
  {
    const base = padR(1) - 0.02;
    // gravel/asphalt yard pad
    B.asphalt.add(spanBox(5.6, 18.5, base - 0.4, base + 0.04, 8.2, 15.4), gray(0.92));
    // low sea-facing boundary wall along the road side
    B.concrete.add(spanBox(5.18, 5.42, base - 0.2, base + 1.05, 8.2, 15.5), gray(0.9));
    B.concrete.add(spanBox(5.12, 5.48, base + 1.05, base + 1.13, 8.15, 15.55), gray(0.99));
    // white pipe rail above the low wall
    for (let z = 8.5; z <= 15.3; z += 1.7) B.metalLight.add(cylGeo(0.032, 0.032, 0.92, 5.3, base + 1.13 + 0.46, z, 8), C(0xd6d6cf));
    B.metalLight.add(cylBetween([5.3, base + 2.02, 8.4], [5.3, base + 2.02, 15.4], 0.032, 8), C(0xd6d6cf));
    B.metalLight.add(cylBetween([5.3, base + 1.56, 8.4], [5.3, base + 1.56, 15.4], 0.024, 8), C(0xd6d6cf));
    // small single-storey flat-roofed boat shed set well back from the road
    const x0 = 12.9, x1 = 17.9, z0 = 9.3, z1 = 14.1, H = 2.85, top = base + H;
    B.stucco.add(spanBox(x0, x1, base, top, z0, z1), 0xddd6c6);
    B.concrete.add(spanBox(x0 - 0.22, x1 + 0.22, top, top + 0.18, z0 - 0.22, z1 + 0.22), gray(0.93));
    B.concrete.add(spanBox(x0 - 0.1, x0 + 0.02, top + 0.18, top + 0.42, z0 - 0.1, z1 + 0.1), gray(0.99));
    addWindow(B, '-x', x0, z0, 1.5, base + 1.55, 1.5, 1.15, { glass: 0x2a4a54, frame: 0xd9d6cc });
    addWindow(B, '-z', x0, z0, 3.3, base + 1.55, 1.3, 1.15, { glass: 0x2e5560, frame: 0xd9d6cc });
    addDownpipe(B, x0 - 0.07, base - 0.1, top + 0.18, z0 + 0.3, 0x6b665e);
    // a second low storage shed further west, behind the yard
    const sx0 = 19.4, sx1 = 24.2, sz0 = 10.2, sz1 = 15.2, sH = 3.4, sTop = base + sH;
    B.stucco.add(spanBox(sx0, sx1, base, sTop, sz0, sz1), 0xe6dfd0);
    addHipRoof(B, (sx0 + sx1) / 2, sTop, (sz0 + sz1) / 2, sx1 - sx0, sz1 - sz0, 1.5, 0.45, 0x3d4854);
    addWindow(B, '-x', sx0, sz0, 1.6, base + 1.6, 1.4, 1.2, { glass: 0x2c5560, frame: 0xcfccc2 });
    addWindow(B, '-z', sx0, sz0, 2.4, base + 1.6, 1.3, 1.2, { glass: 0x2a4a54, frame: 0xcfccc2 });
  }

  // House 2 (z 16.5..23.4) — white/cream, hip roof
  addHouse(ctx, {
    x0: 7.3, z0: 16.5, w: 8.0, d: 6.9, base: padR(3), floors: 2, floorH: 2.75,
    wall: 0xf0e8d6, roof: 0x3d4854, roofType: 'hip', rise: 2.2, over: 0.6,
    frontWins: [[1.4, 1.6, 1.6, 1.3, 0x2a4a54], [3.15, 1.6, 1.25, 1.3, 0x2e5560], [2.4, 4.4, 1.7, 1.5, 0x2c5560], [4.35, 4.4, 1.2, 1.45, 0x2b4d58], [0.85, 4.45, 0.9, 1.2, 0x284650]],
    sideWinsZ: [[9.0, 1.6, 1.4, 1.3, 0x2a4a54], [12.3, 1.6, 1.4, 1.3, 0x2c5560], [14.6, 1.6, 1.0, 1.3, 0x2e5560], [9.2, 4.4, 1.4, 1.4, 0x2b4d58], [12.4, 4.4, 1.4, 1.4, 0x24404a]],
    balcony: { u: 3.55, dy: 2.87, w: 3.8, depth: 0.9 },
    door: { u: 5.85, w: 1.0, h: 2.1, color: 0x4d6a5c },
    acs: [[4.55, 3.24, 0.48], [0.35, 0.45, 0.36]],
    pipes: [[7.22, 16.75, 0x6b665e], [7.22, 23.15, 0x6b665e]]
  });

  // House 3 (z 25.8..32.4) — grey-blue stucco, gable roof ridge along X
  addHouse(ctx, {
    x0: 6.7, z0: 25.8, w: 7.8, d: 6.6, base: padR(4), floors: 2, floorH: 2.7,
    wall: 0xd6d8d5, roof: 0x35404c, roofType: 'gable', ridge: 'x', rise: 2.0, over: 0.55,
    frontWins: [[1.5, 1.6, 1.5, 1.3, 0x2a4a54], [4.95, 1.6, 1.4, 1.3, 0x2c5560], [2.3, 4.35, 1.6, 1.5, 0x2c5560], [4.45, 4.35, 1.2, 1.45, 0x24404a], [0.8, 4.45, 0.9, 1.2, 0x2a4a54]],
    sideWinsZ: [[8.6, 1.6, 1.4, 1.3, 0x2c5560], [12.0, 1.6, 1.4, 1.3, 0x2a4a54], [8.8, 4.35, 1.4, 1.4, 0x2e5560], [12.0, 4.35, 1.4, 1.4, 0x24404a]],
    balcony: { u: 3.4, dy: 2.82, w: 3.6, depth: 0.85 },
    door: { u: 5.85, w: 0.95, h: 2.05, color: 0x5a4636 },
    acs: [[0.35, 0.45, 0.36]],
    pipes: [[6.62, 26.0, 0x7a7268], [6.62, 32.2, 0x6b665e]]
  });

  // House 4 (z 34.6..42.0) — warm white, hip roof (higher terrace)
  addHouse(ctx, {
    x0: 7.5, z0: 34.6, w: 8.6, d: 7.4, base: padR(6), floors: 2, floorH: 2.65,
    wall: 0xf2ead8, roof: 0x4a4f58, roofType: 'hip', rise: 2.1, over: 0.6,
    frontWins: [[1.5, 1.6, 1.6, 1.3, 0x2a4a54], [5.5, 1.6, 1.4, 1.3, 0x2e5560], [2.5, 4.3, 1.7, 1.5, 0x2c5560], [4.6, 4.3, 1.2, 1.45, 0x2b4d58], [0.9, 4.35, 0.9, 1.2, 0x2a4a54]],
    sideWinsZ: [[9.4, 1.6, 1.4, 1.3, 0x2c5560], [13.0, 1.6, 1.4, 1.3, 0x2a4a54], [9.6, 4.3, 1.4, 1.4, 0x2e5560], [13.0, 4.3, 1.4, 1.4, 0x24404a]],
    balcony: { u: 3.8, dy: 2.77, w: 3.8, depth: 0.9 },
    door: { u: 6.3, w: 1.0, h: 2.1, color: 0x4d6a5c },
    acs: [[0.35, 0.45, 0.36]],
    pipes: [[7.42, 34.8, 0x6b665e], [7.42, 41.8, 0x6b665e]]
  });

  // Small single-storey annex near the bottom (z 4.2..8.0) with flat roof
  {
    const x0 = 9.5, z0 = 4.4, w = 5.2, d = 3.6, base = padR(0), H = 2.72, top = base + H;
    B.concrete.add(spanBox(x0 - 0.1, x0 + w + 0.1, base - 1.2, base + 0.14, z0 - 0.1, z0 + d + 0.1), gray(0.7));
    B.stucco.add(spanBox(x0, x0 + w, base, top, z0, z0 + d), 0xe6dfd0);
    B.concrete.add(spanBox(x0 - 0.2, x0 + w + 0.2, top, top + 0.2, z0 - 0.2, z0 + d + 0.2), gray(0.95));
    B.concrete.add(spanBox(x0 - 0.12, x0 + 0.02, top + 0.2, top + 0.55, z0 - 0.12, z0 + d + 0.12), gray(1.0));
    addWindow(B, '-x', x0, z0, 1.3, base + 1.55, 1.4, 1.25, { glass: 0x2a4a54 });
    addWindow(B, '-x', x0, z0, 3.6, base + 1.55, 1.4, 1.25, { glass: 0x2e5560 });
    addWindow(B, '-z', x0, z0, x0 - 10.3, base + 1.55, 1.2, 1.2, { glass: 0x2c5560 });
    addDownpipe(B, x0 - 0.07, base - 0.1, top + 0.2, z0 + 0.25, 0x6b665e);
  }

  // Background houses behind the right terrace + simple backdrop houses along the track
  const simpleHouse = (x0, z0, w, d, base, H, wall, roof, roofType, ridge, rise, winZ = [], winX = []) => {
    const cx = x0 + w / 2, cz = z0 + d / 2;
    B.concrete.add(spanBox(x0 - 0.1, x0 + w + 0.1, base - 0.6, base + 0.15, z0 - 0.1, z0 + d + 0.1), gray(0.72));
    B.stucco.add(spanBox(x0, x0 + w, base, base + H, z0, z0 + d), wall);
    if (roofType === 'hip') addHipRoof(B, cx, base + H, cz, w, d, rise, 0.5, roof);
    else addGableRoof(B, cx, base + H, cz, w, d, rise, 0.5, ridge, roof, wall);
    for (const [wx, dy, ww, hh, gl] of winZ) addWindow(B, '-z', x0, z0, x0 - wx, base + dy, ww, hh, { glass: gl ?? 0x2a4a54, frame: 0xcfccc2 });
    for (const [wz, dy, ww, hh, gl] of winX) addWindow(B, '-x', x0, z0, wz - z0, base + dy, ww, hh, { glass: gl ?? 0x2a4a54, frame: 0xcfccc2 });
  };
  // behind right houses
  simpleHouse(19.0, 11.6, 8.0, 8.0, padR(1), 5.5, 0xe2d8c4, 0x3c444e, 'gable', 'x', 2.0,
    [[22.0, 1.7, 1.6, 1.3], [26.0, 1.7, 1.6, 1.3], [22.5, 4.4, 1.5, 1.4], [25.5, 4.4, 1.5, 1.4]],
    [[13.4, 1.7, 1.5, 1.3], [16.8, 1.7, 1.5, 1.3], [13.8, 4.4, 1.4, 1.4]]);
  simpleHouse(20.5, 30.2, 8.0, 7.0, padR(4), 5.5, 0xd8d2c6, 0x38424c, 'hip', 'x', 2.0,
    [[23.5, 1.7, 1.5, 1.3], [27.0, 1.7, 1.5, 1.3], [24.0, 4.4, 1.4, 1.4], [26.8, 4.4, 1.4, 1.4]],
    [[32.2, 1.7, 1.4, 1.3], [35.6, 1.7, 1.4, 1.3]]);
  // backdrop along the track (east: x < -34) — station sits at -56..-44, houses beyond
  simpleHouse(-41.5, 6.6, 8.0, 7.0, 3.1, 5.2, 0xe6dcc8, 0x3d4650, 'gable', 'x', 2.0,
    [[-39.0, 1.7, 1.5, 1.3], [-42.5, 1.7, 1.5, 1.3], [-39.4, 4.2, 1.4, 1.4]],
    [[7.6, 1.7, 1.3, 1.3], [10.4, 1.7, 1.3, 1.3]]);
  simpleHouse(-64.5, 6.4, 9.0, 7.5, 3.1, 5.4, 0xece3d2, 0x39424c, 'gable', 'z', 2.1,
    [[-61.5, 1.7, 1.6, 1.3], [-65.5, 1.7, 1.6, 1.3], [-62.0, 4.4, 1.5, 1.4], [-65.0, 4.4, 1.5, 1.4]],
    [[7.5, 1.7, 1.4, 1.3], [11.2, 1.7, 1.4, 1.3]]);
  // west (x > 34)
  simpleHouse(40.0, 6.2, 8.0, 7.0, 3.1, 5.2, 0xe4dac6, 0x3a444e, 'gable', 'z', 2.0,
    [[42.8, 1.7, 1.5, 1.3], [46.0, 1.7, 1.5, 1.3], [43.2, 4.3, 1.4, 1.4], [45.8, 4.3, 1.4, 1.4]],
    [[7.4, 1.7, 1.3, 1.3], [10.2, 1.7, 1.3, 1.3]]);
  simpleHouse(50.0, 7.0, 7.5, 7.0, 3.1, 5.0, 0xdcd4c6, 0x414952, 'hip', 'x', 1.9,
    [[52.5, 1.7, 1.4, 1.3], [55.6, 1.7, 1.4, 1.3], [53.0, 4.1, 1.3, 1.4]],
    [[8.4, 1.7, 1.2, 1.3], [11.0, 1.7, 1.2, 1.3]]);
  simpleHouse(61.5, 6.6, 9.0, 7.5, 3.1, 5.4, 0xeee5d4, 0x38414b, 'gable', 'x', 2.1,
    [[64.5, 1.7, 1.6, 1.3], [68.0, 1.7, 1.6, 1.3], [64.8, 4.4, 1.5, 1.4], [67.6, 4.4, 1.5, 1.4]],
    [[7.6, 1.7, 1.4, 1.3], [11.2, 1.7, 1.4, 1.3]]);

  /* ====================== KIOSK / CAFE on Route 134 (inland side) ====================== */
  {
    const x0 = -30.1, x1 = -22.3, z0 = -7.42, z1 = -3.6, base = 3.05;
    const cx = (x0 + x1) / 2, w = x1 - x0, d = z1 - z0, H = 3.3;
    B.concrete.add(spanBox(x0 - 0.1, x1 + 0.1, 2.2, base + 0.15, z0 - 0.1, z1 + 0.1), gray(0.7));
    B.stucco.add(spanBox(x0, x1, base, base + H, z0, z1), 0xeadfc8);
    B.wood.add(spanBox(x0 - 0.05, x1 + 0.05, base + 0.08, base + 1.15, z0 - 0.07, z0 + 0.02), 0x7a5a3e);
    addGableRoof(B, cx, base + H, (z0 + z1) / 2, w, d, 1.15, 0.55, 'x', 0x7a4a3c, 0xeadfc8);
    const F = '-z', zf = z0;
    // serving window
    B.glass.add(lbox(F, 2.6, 1.15, 0.06, 0, base + 1.86, 0.03, cx, zf), 0x1f2a2c);
    for (const [w2, h2, uu, yy] of [[2.84, 0.09, 0, base + 2.47], [2.84, 0.09, 0, base + 1.25], [0.09, 1.25, -1.38, base + 1.86], [0.09, 1.25, 1.38, base + 1.86], [0.06, 1.15, 0, base + 1.86]]) {
      B.metalLight.add(lbox(F, w2, h2, 0.14, uu, yy, 0.06, cx, zf), C(0xe8e2d2));
    }
    // wooden counter shelf
    B.wood.add(lbox(F, 2.9, 0.07, 0.34, 0, base + 1.22, 0.19, cx, zf), 0x9a7850);
    // door on the right side of the front
    addDoor(B, F, cx, zf, 2.95, base + 0.16, 0.9, 2.0, 0x4d6a5c);
    // striped awning above the serving window
    const awnW = 3.1, nStripe = 8;
    for (let i = 0; i < nStripe; i++) {
      const u = -awnW / 2 + (i + 0.5) * (awnW / nStripe);
      B.plastic.add(lbox(F, awnW / nStripe, 0.03, 1.0, u, base + 2.86, 0.5, cx, zf, [-0.36, 0, 0]), i % 2 ? C(0xf0ead8) : C(0x2f7a74));
    }
    // sign board
    B.wood.add(lbox(F, 3.5, 0.64, 0.08, 0, base + 3.62, 0.06, cx, zf), 0x3d3128);
    let lab = null;
    try { lab = T.makeLabelTexture ? T.makeLabelTexture('海辺食堂  SHONAN', { width: 768, height: 144, bg: '#f1e8d2', color: '#2e4a44', font: '900 84px "Yu Gothic", "Microsoft YaHei", sans-serif', border: '#2e4a44' }) : null; } catch (e) { lab = null; }
    addSignPlane(ctx, lab, 3.34, 0.54, cx, base + 3.62, zf - 0.11, '-z');
    // side window on the +x end
    addWindow(B, '+x', x1, z0, z0 - (z0 + 1.8), base + 1.75, 1.2, 1.1, { glass: 0x24383e, frame: 0xe8e2d2 });
  }

  /* ====================== SURF SHOP near x = +20 ====================== */
  {
    const x0 = 17.5, x1 = 23.5, z0 = -7.42, z1 = -4.2, base = 3.05;
    const cx = (x0 + x1) / 2, w = x1 - x0, d = z1 - z0, H = 2.9;
    B.concrete.add(spanBox(x0 - 0.1, x1 + 0.1, 2.2, base + 0.15, z0 - 0.1, z1 + 0.1), gray(0.7));
    B.wood.add(spanBox(x0, x1, base, base + H, z0, z1), 0xb9a88e);
    // mono-pitch corrugated roof, sloping up toward the street
    B.corrugated.add(boxGeo(w + 0.9, 0.1, d + 0.9, cx, base + H + 0.22, (z0 + z1) / 2, [-0.13, 0, 0]), 0x5e7f84);
    B.metalLight.add(spanBox(x0 - 0.45, x1 + 0.45, base + H + 0.02, base + H + 0.14, z0 - 0.46, z0 - 0.4), C(0xd9d6cc));
    const F = '-z', zf = z0;
    // shop window + door
    addWindow(B, F, cx, zf, -1.25, base + 1.65, 2.4, 1.5, { glass: 0x20343a, frame: 0xdedbd0 });
    addDoor(B, F, cx, zf, 1.45, base + 0.16, 0.92, 2.0, 0x6a8a8c);
    // sign
    B.wood.add(lbox(F, 3.0, 0.52, 0.07, 0, base + 2.62, 0.05, cx, zf), 0x2f3d3c);
    let lab = null;
    try { lab = T.makeLabelTexture ? T.makeLabelTexture('SURF & SEA', { width: 768, height: 128, bg: '#2f4f52', color: '#f4ecd8', font: '900 80px "Yu Gothic", sans-serif', border: '#f4ecd8' }) : null; } catch (e) { lab = null; }
    addSignPlane(ctx, lab, 2.86, 0.44, cx, base + 2.62, zf - 0.1, '-z');
    // surfboards leaning on the wall next to the shop + rack
    const boards = [[24.3, 0xf0ede4, 0x2f8a8a], [24.95, 0xd85a48, 0xf0ede4], [25.6, 0x2f8a8a, 0xe6bf4c], [26.25, 0xe6bf4c, 0xd85a48]];
    for (const [bx, c1, c2] of boards) {
      const g = new THREE.CapsuleGeometry(0.25, 1.75, 4, 10);
      g.scale(1, 1, 0.17);
      g.rotateX(0.2);
      g.rotateZ((rr(-0.06, 0.06)));
      g.translate(bx, base + 1.22, -7.08);
      B.plastic.add(g, c1);
      // centre stringer stripe
      const s = new THREE.CapsuleGeometry(0.035, 1.95, 2, 6);
      s.scale(1, 1, 0.4);
      s.rotateX(0.2); s.translate(bx, base + 1.22, -7.02);
      B.plastic.add(s, c2);
    }
    B.metalLight.add(cylBetween([23.9, base + 1.45, -7.12], [26.7, base + 1.45, -7.12], 0.03, 8), C(0x9aa09a));
    for (const px of [23.95, 26.65]) B.metalLight.add(cylGeo(0.03, 0.03, 1.45, px, base + 0.725, -7.12, 8), C(0x9aa09a));
    // side window
    addWindow(B, '+x', x1, z0, z0 - (z0 + 1.7), base + 1.65, 1.3, 1.1, { glass: 0x24383e, frame: 0xdedbd0 });
  }
}

function addSignPlane(ctx, tex, w, h, x, y, z, facing = '-z', opts = {}) {
  if (!tex) return null;
  const mat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.72, metalness: 0.0, color: opts.color ?? 0xffffff });
  const g = new THREE.PlaneGeometry(w, h);
  if (facing === '+x') g.rotateY(PI / 2);
  else if (facing === '-x') g.rotateY(-PI / 2);
  else if (facing === '-z') g.rotateY(PI);
  g.translate(x, y, z);
  const mesh = new THREE.Mesh(g, mat);
  mesh.name = 'w_sign_' + (ctx.signCount = (ctx.signCount || 0) + 1);
  mesh.castShadow = false; mesh.receiveShadow = false;
  mesh.matrixAutoUpdate = false;
  ctx.group.add(mesh);
  return mesh;
}

/* ==========================================================================
   13. Enoden station hint far east (platform, canopy, name board, hut)
   ========================================================================== */
function buildStation(ctx) {
  const { B, T, rr, gray } = ctx;
  const x0 = -56, x1 = -44, zf = 2.95, zb = 5.35, platY = 4.36;
  // forecourt slab + station hut behind
  B.concrete.add(spanBox(-60, -40, 3.05, 3.95, zb, 12.5), gray(0.82));
  // platform body
  B.concrete.add(spanBox(x0, x1, 3.06, platY, zf, zb), gray(0.9));
  // white edge line + yellow tactile line
  B.concrete.add(spanBox(x0, x1, platY, platY + 0.008, zf + 0.02, zf + 0.14), gray(1.06));
  B.deckYellow.add(spanBox(x0 + 0.3, x1 - 0.3, platY, platY + 0.014, zf + 0.55, zf + 0.85), C(0xf0e4b4));
  // platform end ramps (simple slope blocks)
  B.concrete.add(spanBox(x1, x1 + 1.6, 3.06, 4.1, zf, zb), gray(0.86));
  // canopy posts + beams + roof
  for (const px of [-55.2, -52.0, -48.8, -45.6]) {
    B.metalLight.add(cylGeo(0.075, 0.075, 2.75, px, platY + 1.375, 4.75, 10), C(0x3f6a58));
    B.metalLight.add(cylBetween([px, platY + 2.6, 4.75], [px, platY + 2.86, 3.1], 0.04, 8), C(0x3f6a58));
    B.metalLight.add(cylBetween([px, platY + 2.6, 4.75], [px, platY + 2.9, 5.3], 0.04, 8), C(0x3f6a58));
  }
  B.metalLight.add(cylBetween([x0 - 0.3, platY + 2.82, 3.15], [x1 + 0.3, platY + 2.82, 3.15], 0.06, 8), C(0x3f6a58));
  B.metalLight.add(cylBetween([x0 - 0.3, platY + 2.9, 4.75], [x1 + 0.3, platY + 2.9, 4.75], 0.06, 8), C(0x3f6a58));
  B.corrugated.add(boxGeo(12.9, 0.1, 3.0, -50.0, platY + 3.08, 4.15, [0.1, 0, 0]), 0x4f7a6a);
  B.plastic.add(spanBox(x0 - 0.45, x1 + 0.45, platY + 2.94, platY + 3.12, 2.66, 2.74), C(0xf0ede2)); // white fascia
  // back shelter wall + bench
  B.wood.add(spanBox(-53.6, -46.4, platY, platY + 1.85, 5.22, 5.34), 0x3f6a55);
  B.wood.add(spanBox(-52.8, -47.2, platY + 0.42, platY + 0.5, 4.95, 5.22), 0x8a6a48);
  for (const px of [-52.6, -50.0, -47.4]) B.metalDark.add(spanBox(px - 0.04, px + 0.04, platY, platY + 0.42, 5.05, 5.13), C(0x44443f));
  // station name board (double posts + sign)
  for (const px of [-51.45, -49.55]) B.metalDark.add(cylGeo(0.04, 0.04, 2.2, px, platY + 1.1, 4.55, 8), C(0x4a4a45));
  let stex = null;
  try { stex = T.makeSignTexture ? T.makeSignTexture('station') : null; } catch (e) { stex = null; }
  if (stex) {
    addSignPlane(ctx, stex, 2.5, 0.85, -50.5, platY + 1.62, 4.49, '-z');
    addSignPlane(ctx, stex, 2.5, 0.85, -50.5, platY + 1.62, 4.61, '+z');
  }
  // station hut behind the platform (Enoden cream + green)
  {
    const hx0 = -54.2, hx1 = -45.8, hz0 = 6.1, hz1 = 10.2, base = 3.95, H = 3.3;
    B.stucco.add(spanBox(hx0, hx1, base, base + H, hz0, hz1), 0xf0e2bd);
    B.wood.add(spanBox(hx0 - 0.04, hx1 + 0.04, base + 0.1, base + 1.25, hz0 - 0.05, hz0 + 0.02), 0x1f6b4f);
    addGableRoof(B, (hx0 + hx1) / 2, base + H, (hz0 + hz1) / 2, hx1 - hx0, hz1 - hz0, 1.25, 0.55, 'x', 0x3d5a55, 0xf0e2bd);
    addWindow(B, '-z', hx0, hz0, 1.6, base + 1.95, 1.8, 1.1, { glass: 0x2a4a54, frame: 0x2f5f4c });
    addWindow(B, '-z', hx0, hz0, 5.4, base + 1.95, 1.8, 1.1, { glass: 0x2c5560, frame: 0x2f5f4c });
    addDoor(B, '-z', hx0, hz0, 3.6, base + 0.16, 1.3, 2.1, 0x1f6b4f);
    // low green fence along the forecourt edge
    for (let x = -59; x <= -41; x += 2.2) B.metalLight.add(cylGeo(0.03, 0.03, 1.1, x, 4.5, 12.3, 8), C(0x3f6a55));
    B.metalLight.add(cylBetween([-59, 5.02, 12.3], [-41, 5.02, 12.3], 0.03, 8), C(0x3f6a55));
    B.metalLight.add(cylBetween([-59, 4.5, 12.3], [-41, 4.5, 12.3], 0.025, 8), C(0x3f6a55));
  }
}

/* ==========================================================================
   14. Vegetation: grass, palms, pines, hedges, ivy, bougainvillea
   ========================================================================== */
function jitterGeo(g, amp) {
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const nx = Math.sin(x * 12.9 + y * 7.3 + z * 5.1) * amp;
    const ny = Math.sin(x * 6.1 - y * 11.7 + z * 9.3) * amp;
    const nz = Math.sin(x * 8.7 + y * 5.9 - z * 13.1) * amp;
    p.setXYZ(i, x + nx, y + ny, z + nz);
  }
  g.computeVertexNormals();
  return g;
}

function frondGeo(ox, oy, oz, yaw, L, W, droop, cA, cB, rng) {
  // Feathery palm frond: a thin arched rachis with paired tapering leaflets.
  const cy = Math.cos(yaw), sy = Math.sin(yaw);
  const pos = [], col = [], idx = [];
  const spine = (t) => {
    const d = L * t;
    const h = L * (0.34 * Math.sin(t * 2.0) - droop * t * t);
    return [ox + d * cy, oy + h, oz - d * sy];
  };
  const NS = 8;
  for (let i = 0; i <= NS; i++) {
    const t = i / NS;
    const [px, py, pz] = spine(t);
    const w = 0.024 * (1 - 0.72 * t);
    const c = cA.clone().lerp(cB, t * 0.55);
    const lx = -sy * w, lz = cy * w;
    pos.push(px - lx, py, pz - lz, px + lx, py, pz + lz);
    col.push(c.r, c.g, c.b, c.r, c.g, c.b);
  }
  for (let i = 0; i < NS; i++) { const a = i * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }

  const NL = 15;
  for (let i = 0; i < NL; i++) {
    const t = 0.09 + (i / (NL - 1)) * 0.89;
    const [px, py, pz] = spine(t);
    const env = Math.pow(Math.sin(PI * clamp(t * 0.88 + 0.08, 0, 1)), 0.55);
    const len = (0.24 + W * 0.98) * (0.5 + 0.58 * env) * (1 - 0.22 * t) * (0.84 + (rng ? rng() : 0.5) * 0.32);
    for (const k of [-1, 1]) {
      const sweep = 0.6;
      const tipX = px + cy * len * sweep + sy * k * len * 0.84;
      const tipZ = pz - sy * len * sweep + cy * k * len * 0.84;
      const tipY = py - len * (0.4 + 0.3 * t) - 0.03;
      const bw = 0.05;
      const bx = cy * bw, bz = -sy * bw;
      const cb = cA.clone().lerp(cB, t * 0.45);
      const ct = cA.clone().lerp(cB, 0.5 + 0.5 * t);
      const s0 = pos.length / 3;
      pos.push(px - bx, py, pz - bz, px + bx, py, pz + bz, tipX, tipY, tipZ);
      col.push(cb.r, cb.g, cb.b, cb.r, cb.g, cb.b, ct.r, ct.g, ct.b);
      if (k === 1) idx.push(s0, s0 + 1, s0 + 2); else idx.push(s0 + 1, s0, s0 + 2);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

function addPalm(ctx, x, baseY, z, height, lean = 0.0, leanDir = 0.0, seed = 1) {
  const { B } = ctx;
  const r = makeRng(seed);
  const segs = 5;
  const topX = x + Math.cos(leanDir) * lean, topZ = z + Math.sin(leanDir) * lean;
  const pts = [];
  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    pts.push([lerp(x, topX, t * t), baseY + height * t, lerp(z, topZ, t * t)]);
  }
  for (let i = 0; i < segs; i++) {
    const ra = lerp(0.25, 0.135, i / segs), rb = lerp(0.25, 0.135, (i + 1) / segs);
    const c = new THREE.Color(0.44 + r() * 0.08, 0.38 + r() * 0.06, 0.29 + r() * 0.05);
    B.trunk.add(cylBetween(pts[i], pts[i + 1], ra, 9, rb), c);
  }
  const top = pts[segs];
  const bulb = new THREE.IcosahedronGeometry(0.36, 1);
  bulb.scale(1, 0.85, 1); bulb.translate(top[0], top[1] + 0.05, top[2]);
  B.foliage.add(bulb, new THREE.Color(0.16, 0.22, 0.1));
  const nF = 11;
  for (let i = 0; i < nF; i++) {
    const yaw = (i / nF) * TAU + r() * 0.45;
    const L = 2.4 + r() * 0.9, W = 0.36 + r() * 0.1;
    const droop = 0.5 + r() * 0.4;
    const cA = new THREE.Color(0.08 + r() * 0.05, 0.18 + r() * 0.06, 0.06 + r() * 0.03);
    const cB = new THREE.Color(0.18 + r() * 0.1, 0.32 + r() * 0.1, 0.09 + r() * 0.05);
    B.foliage.add(frondGeo(top[0], top[1] - 0.05, top[2], yaw, L, W, droop, cA, cB, r));
  }
  for (let i = 0; i < 3; i++) {
    const yaw = r() * TAU;
    B.foliage.add(frondGeo(top[0], top[1] - 0.18, top[2], yaw, 1.5, 0.2, 1.45, new THREE.Color(0.2, 0.15, 0.07), new THREE.Color(0.28, 0.22, 0.1), r));
  }
}

function addPine(ctx, x, baseY, z, height, seed) {
  const { B } = ctx;
  const r = makeRng(seed);
  const p0 = [x, baseY, z];
  const p1 = [x + (r() - 0.5) * 0.8, baseY + height * 0.45, z + (r() - 0.5) * 0.8];
  const p2 = [x + (r() - 0.5) * 1.3, baseY + height * 0.85, z + (r() - 0.5) * 1.1];
  B.trunk.add(cylBetween(p0, p1, 0.27, 9, 0.19), new THREE.Color(0.34, 0.28, 0.22));
  B.trunk.add(cylBetween(p1, p2, 0.19, 9, 0.11), new THREE.Color(0.36, 0.29, 0.23));
  const b1 = [p2[0] + (r() - 0.5) * 2.2, p2[1] - 0.3 + r() * 0.5, p2[2] + (r() - 0.5) * 2.2];
  B.trunk.add(cylBetween([p1[0], p1[1] + 0.4, p1[2]], b1, 0.1, 7, 0.05), new THREE.Color(0.34, 0.28, 0.22));
  const pads = [
    [p2[0], p2[1] + 0.25, p2[2], 2.0, 0.62],
    [b1[0], b1[1] + 0.2, b1[2], 1.55, 0.52],
    [p1[0] - 0.9, p1[1] + 0.75, p1[2] + 0.5, 1.45, 0.5],
    [p2[0] + 0.95, p2[1] - 0.2, p2[2] - 0.6, 1.35, 0.46]
  ];
  for (const [px, py, pz, rad, th] of pads) {
    const g = new THREE.IcosahedronGeometry(1, 1);
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const k = 1 + 0.26 * Math.sin(p.getX(i) * 6.3 + p.getY(i) * 4.7 + p.getZ(i) * 8.1);
      p.setXYZ(i, p.getX(i) * k, p.getY(i) * k, p.getZ(i) * k);
    }
    g.scale(rad, th, rad * 0.9);
    g.rotateY(r() * 3);
    g.translate(px, py, pz);
    g.computeVertexNormals();
    B.foliage.add(g, new THREE.Color(0.07 + r() * 0.04, 0.15 + r() * 0.05, 0.06 + r() * 0.03));
  }
}

function addHedge(ctx, x0, x1, yBase, z0, z1, h, color) {
  const { B } = ctx;
  const sx = Math.max(2, Math.round((x1 - x0) / 0.26));
  const sz = Math.max(2, Math.round((z1 - z0) / 0.32));
  const g = new THREE.BoxGeometry(x1 - x0, h, z1 - z0, sx, 3, sz);
  g.translate((x0 + x1) / 2, yBase + h / 2 - 0.02, (z0 + z1) / 2);
  const p = g.attributes.position;
  const y0 = yBase - 0.02;
  const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
  const base = color && color.isColor ? color : new THREE.Color(color);
  const col = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++) {
    let x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const ny = clamp((y - y0) / h, 0, 1);
    // crown: taper the top layer inward
    if (ny > 0.62) {
      const k = 0.84 + 0.16 * (1 - ny);
      x = cx + (x - cx) * k; z = cz + (z - cz) * k;
    }
    // lumpy, leafy silhouette
    const n = Math.sin(x * 6.3 + y * 4.1) * Math.sin(z * 5.7 - y * 3.3) * 0.52
      + Math.sin(x * 13.1 + z * 11.3 + y * 2.2) * 0.24
      + Math.sin(y * 17.0 + x * 7.7 + z * 9.1) * 0.16;
    const amp = Math.min(0.1, 0.045 + h * 0.055) * smoothstep(0.0, 0.22, ny);
    x += n * amp * 0.8;
    z += n * amp * 0.7;
    y += n * amp * (ny > 0.5 ? 1.5 : 0.3);
    p.setXYZ(i, x, y, z);
    const sh = 0.62 + 0.42 * (0.5 + 0.5 * n) + 0.16 * ny;
    col[i * 3] = base.r * sh; col[i * 3 + 1] = base.g * sh; col[i * 3 + 2] = base.b * sh;
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.computeVertexNormals();
  B.foliage.add(g);
}

let _leafBase = null;
function leafBaseGeo() {
  if (_leafBase) return _leafBase;
  // pointed-oval ivy leaf, ~1 unit tall, origin at the centre
  const shape = new THREE.Shape();
  shape.moveTo(0, -0.5);
  shape.quadraticCurveTo(0.36, -0.14, 0.06, 0.5);
  shape.lineTo(-0.06, 0.5);
  shape.quadraticCurveTo(-0.36, -0.14, 0, -0.5);
  const g = new THREE.ShapeGeometry(shape, 3);
  g.computeVertexNormals();
  _leafBase = g;
  return g;
}
function leafCluster(ctx, cx, cy, cz, sx, sy, sz, n, cols, seed) {
  const { B } = ctx;
  const r = makeRng(seed);
  const base = leafBaseGeo();
  const m = Math.max(1, Math.round(n * 2.6));
  for (let i = 0; i < m; i++) {
    const g = base.clone();
    const w = 0.1 + r() * 0.075;
    g.scale(w, w * (1.35 + r() * 0.55), w);
    g.rotateX((r() - 0.5) * 1.9);
    g.rotateY((r() - 0.5) * 2.4);
    g.rotateZ((r() - 0.5) * 2.2);
    g.translate(cx + (r() - 0.5) * 2 * sx, cy + (r() - 0.5) * 2 * sy, cz + (r() - 0.5) * 2 * sz);
    const c = cols[Math.floor(r() * cols.length)];
    const col = c && c.isColor ? c.clone() : new THREE.Color(c);
    col.multiplyScalar(0.72 + r() * 0.55);
    B.foliage.add(g, col);
  }
}

function buildVegetation(ctx) {
  const { B, M, rr, rng, gray, group } = ctx;
  const segs = ctx.segs;
  const padLAt = (z) => { const s = segs[clamp(Math.floor((z - 3.2) / 6), 0, 7)]; return s.leftPad; };
  const padRAt = (z) => { const s = segs[clamp(Math.floor((z - 3.2) / 6), 0, 7)]; return s.rightPad; };

  /* ---------------- grass / weed tufts (instanced) ---------------- */
  {
    const parts = [];
    for (let i = 0; i < 3; i++) {
      const g = new THREE.PlaneGeometry(0.42, 0.44, 1, 2);
      g.translate(0, 0.22, 0);
      g.rotateY((i * PI) / 3);
      parts.push(g.toNonIndexed());
    }
    const geo = mergeGeometries(parts, false);
    const pos = geo.attributes.position;
    const col = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) {
      const t = clamp(pos.getY(i) / 0.44, 0, 1);
      const k = 0.42 + 0.62 * t;
      col[i * 3] = k; col[i * 3 + 1] = k; col[i * 3 + 2] = k;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    worldUV(geo, 1);
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, metalness: 0.0, side: THREE.DoubleSide });
    const items = [];
    const palette = [0x587a34, 0x6c8a3e, 0x4a6a2e, 0x878a48, 0x9a8f55, 0x3f6030];
    // ballast edges
    for (let i = 0; i < 170; i++) {
      const x = rr(-62, 62), side = rng() > 0.5 ? 1 : -1;
      items.push([x, 3.09, side * (2.48 + rr(0, 0.34)), rr(0.6, 1.35), 0]);
    }
    // wall bases (in the gutters)
    for (let i = 0; i < 110; i++) {
      const z = rr(3.8, 46.5), side = rng() > 0.5 ? 1 : -1;
      items.push([side * 3.29, slopeY(z) + 0.02, z, rr(0.4, 0.85), 1]);
    }
    // terrace tops near walls
    for (let i = 0; i < 80; i++) {
      const z = rr(3.6, 46.8);
      if (i % 2) items.push([rr(-5.4, -4.05), padLAt(z) + 0.02, z, rr(0.7, 1.3), 0]);
      else items.push([rr(4.05, 5.2), padRAt(z) + 0.02, z, rr(0.7, 1.3), 0]);
    }
    // embankment strips either side of the track
    for (let i = 0; i < 80; i++) {
      const x = rr(-58, 58);
      if (Math.abs(x) < 3.9) continue;
      const z = rng() > 0.5 ? rr(-6.9, -2.9) : rr(2.9, 3.15);
      items.push([x, 3.10, z, rr(0.7, 1.3), 2]);
    }
    // around the beach stair foot and station
    for (let i = 0; i < 16; i++) items.push([rr(-58, -40), 3.96, rr(10.4, 12.2), rr(0.6, 1.1), 0]);

    const mesh = new THREE.InstancedMesh(geo, mat, items.length);
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), v = new THREE.Vector3(), s = new THREE.Vector3();
    const c = new THREE.Color();
    for (let i = 0; i < items.length; i++) {
      const [x, y, z, sc, pal] = items[i];
      e.set(0, rr(0, TAU), 0); q.setFromEuler(e);
      v.set(x, y, z); s.set(sc * rr(0.8, 1.2), sc, sc * rr(0.8, 1.2));
      m4.compose(v, q, s);
      mesh.setMatrixAt(i, m4);
      const hex = palette[(pal + Math.floor(rng() * 3)) % palette.length];
      c.set(hex).multiplyScalar(rr(0.8, 1.1));
      mesh.setColorAt(i, c);
    }
    mesh.instanceMatrix.needsUpdate = true; mesh.instanceColor.needsUpdate = true;
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.name = 'w_grass';
    group.add(mesh);
  }

  /* ---------------- palm trees ---------------- */
  addPalm(ctx, -6.1, padLAt(13.2), 13.2, 6.6, 0.5, -0.6, 11);
  addPalm(ctx, -6.7, padLAt(22.4), 22.4, 7.4, 0.6, 0.3, 23);
  addPalm(ctx, -5.9, padLAt(30.6), 30.6, 6.4, 0.45, -0.2, 37);
  addPalm(ctx, 5.35, padRAt(5.6), 5.6, 5.6, 0.5, PI + 0.3, 41);
  addPalm(ctx, 27.5, 3.10, -5.6, 5.8, 0.4, 1.2, 53);
  addPalm(ctx, -34.5, 3.10, -5.8, 5.2, 0.4, 0.6, 67);

  /* ---------------- coastal pines ---------------- */
  addPine(ctx, -23.2, padLAt(11.6), 11.6, 5.2, 101);
  addPine(ctx, -24.6, padLAt(29.6), 29.6, 6.0, 113);
  addPine(ctx, 19.6, padRAt(17.6), 17.6, 5.0, 127);
  addPine(ctx, 24.0, padRAt(31.2), 31.2, 5.6, 139);

  /* ---------------- ivy hanging over the left wall cap + on the right wall ---------------- */
  const greens = [new THREE.Color(0.07, 0.16, 0.045), new THREE.Color(0.1, 0.21, 0.06), new THREE.Color(0.13, 0.25, 0.07), new THREE.Color(0.16, 0.2, 0.05)];
  for (const s of segs) {
    const capTop = s.leftTop + 0.14;
    for (let z = s.z0 + 0.5; z < s.z1 - 0.3; z += 1.15) {
      const jz = z + rr(-0.3, 0.3);
      leafCluster(ctx, -3.27, capTop + 0.12, jz, 0.07, 0.16, 0.42, 4, greens, 500 + Math.round(jz * 10));
      if (rng() > 0.55) leafCluster(ctx, -3.37, capTop - 0.55, jz + 0.2, 0.06, 0.55, 0.32, 6, greens, 700 + Math.round(jz * 10));
    }
  }
  // right wall top creepers
  for (const s of segs) {
    for (let z = s.z0 + 0.8; z < s.z1 - 0.6; z += 2.3) {
      if (rng() > 0.6) continue;
      leafCluster(ctx, 3.42, s.rightTop + 0.05, z + rr(-0.4, 0.4), 0.06, 0.25, 0.4, 4, greens, 900 + Math.round(z * 10));
    }
  }
  // embankment wall creepers
  for (let x = -70; x < 72; x += 3.3) {
    if ((x > -30.6 && x < -21.8) || (x > 16.9 && x < 24.1) || Math.abs(x) < 4.2) continue;
    if (rng() > 0.5) continue;
    leafCluster(ctx, x + rr(-0.6, 0.6), 3.42, -7.1, 0.45, 0.12, 0.06, 4, greens, 1100 + Math.round(x * 10));
  }
  // bougainvillea patches (magenta) on the left wall (z ≈ 12.4–14.4 and 21.8–23.2) and right wall (z ≈ 18.4–20.2)
  const boug = [new THREE.Color(0.5, 0.06, 0.26), new THREE.Color(0.62, 0.1, 0.36), new THREE.Color(0.42, 0.05, 0.22), new THREE.Color(0.1, 0.2, 0.06), new THREE.Color(0.12, 0.24, 0.07)];
  for (let z = 12.3; z < 14.5; z += 0.42) {
    const s = segs[1], capTop = s.leftTop + 0.14;
    leafCluster(ctx, -3.2, capTop - 0.1 - rr(0, 0.7), z, 0.16, 0.55, 0.32, 8, boug, 1300 + Math.round(z * 100));
  }
  for (let z = 21.9; z < 23.3; z += 0.45) {
    const s = segs[3], capTop = s.leftTop + 0.14;
    leafCluster(ctx, -3.2, capTop - 0.15 - rr(0, 0.5), z, 0.16, 0.45, 0.3, 8, boug, 1500 + Math.round(z * 100));
  }
  for (let z = 18.5; z < 20.3; z += 0.42) {
    const s = segs[2];
    leafCluster(ctx, 3.36, s.rightTop + 0.15 - rr(0, 0.45), z, 0.14, 0.4, 0.3, 8, boug, 1700 + Math.round(z * 100));
  }

  /* ---------------- hedges + garden walls on the right terraces ---------------- */
  const hedgeCols = [new THREE.Color(0.075, 0.17, 0.055), new THREE.Color(0.095, 0.205, 0.062), new THREE.Color(0.06, 0.145, 0.048), new THREE.Color(0.11, 0.19, 0.06)];
  const rightHedges = [
    [0, 4.0, 12.6, 0.82], [2, 16.2, 20.9, 0.78], [3, 21.6, 25.1, 0.72],
    [4, 27.4, 32.8, 0.82], [5, 33.5, 38.8, 0.76], [6, 39.6, 45.0, 0.8]
  ];
  for (const [k, za, zb, h] of rightHedges) {
    const s = segs[k];
    addHedge(ctx, 4.12, 5.02, s.rightPad, za, zb, h, hedgeCols[k % hedgeCols.length]);
    // low garden wall behind the hedge
    B.concrete.add(spanBox(5.02, 5.16, s.rightPad - 0.1, s.rightPad + 0.95, za - 0.1, zb + 0.1), gray(0.9));
    B.concrete.add(spanBox(4.98, 5.2, s.rightPad + 0.95, s.rightPad + 1.02, za - 0.14, zb + 0.14), gray(0.98));
  }
  // left side hedges behind the wall cap
  const leftHedges = [
    [0, 4.0, 8.8, 0.8], [1, 9.8, 14.7, 0.85], [2, 15.7, 20.9, 0.8],
    [3, 21.5, 26.9, 0.8], [4, 27.5, 32.9, 0.78], [5, 33.5, 38.9, 0.8],
    [6, 39.6, 44.8, 0.85], [7, 45.5, 47.4, 0.7]
  ];
  for (const [k, za, zb, h] of leftHedges) {
    const s = segs[k];
    addHedge(ctx, -5.35, -4.42, s.leftPad, za, zb, h, hedgeCols[(k + 1) % hedgeCols.length]);
  }
  // a couple of low flowering shrubs (pink/white) in the right terraces
  const flowers = [new THREE.Color(0.62, 0.3, 0.36), new THREE.Color(0.66, 0.6, 0.52), new THREE.Color(0.55, 0.16, 0.22)];
  for (const [x, z, rad] of [[5.9, 9.8, 0.42], [6.0, 18.2, 0.45], [5.8, 28.6, 0.4], [6.1, 36.4, 0.46], [-6.2, 11.2, 0.4], [-6.0, 25.0, 0.42]]) {
    const y = x > 0 ? padRAt(z) : padLAt(z);
    const g = new THREE.IcosahedronGeometry(1, 1);
    g.scale(rad, rad * 0.8, rad);
    g.translate(x, y + rad * 0.7, z);
    jitterGeo(g, 0.05);
    B.foliage.add(g, hedgeCols[Math.floor(rr(0, 4))]);
    leafCluster(ctx, x, y + rad * 0.95, z, rad * 0.8, rad * 0.45, rad * 0.8, 6, flowers, 1900 + Math.round(z * 10));
  }

  /* ---------------- planters on the sea-side promenade ---------------- */
  for (const [px, pz] of [[-9.6, -20.27], [19.3, -20.27], [-31.0, -20.27]]) {
    B.concrete.add(spanBox(px - 0.55, px + 0.55, 2.40, 2.84, pz - 0.26, pz + 0.26), gray(0.88));
    addHedge(ctx, px - 0.45, px + 0.45, 2.84, pz - 0.18, pz + 0.18, 0.34, hedgeCols[1]);
    leafCluster(ctx, px, 3.2, pz, 0.4, 0.12, 0.15, 5, flowers, 2100 + Math.round(px * 10));
  }
}

