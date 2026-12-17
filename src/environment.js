// Environment module: TSL golden-hour sky dome, TSL ocean, distant scenery (Enoshima, Izu/Oshima hills,
// ships, buoys, breakwater), sea mist billboards, HDR equirect environment map, sun + hemisphere lights.
//
// Axes (see config.js): +X west (right when looking out to sea), -X east, +Z inland, -Z Sagami Bay / south.
// Sun: low golden-hour sun toward (+X, -Z), azimuth 24 deg west of south, elevation 9.5 deg.
//
// Everything visual here lives on LAYER.ENV so VXGI ignores it. The only layer-0 contribution is lighting
// (DirectionalLight sun + HemisphereLight) and scene.environment / scene.fog.

import * as THREE from 'three';
import {
	Fn, vec2, vec3, float, uniform, uv,
	positionWorld, cameraPosition,
	normalize, dot, pow, mix, smoothstep, clamp, max, abs, sin, cos, exp,
	length, reflect, fract, floor
} from 'three/tsl';
import { SUN, ENOSHIMA, LAYER, setLayerRecursive } from './config.js';

// ---------------------------------------------------------------------------------------------
// Tunables
// ---------------------------------------------------------------------------------------------

const SUN_DIR = new THREE.Vector3(SUN.x, SUN.y, SUN.z).normalize();

const SUN_COLOR_HEX = 0xffbe82;
const SUN_INTENSITY = 6.2;
const HEMI_SKY_HEX = 0x9dc2f5;
const HEMI_GROUND_HEX = 0x8a6a52;
const HEMI_INTENSITY = 0.42;

const FOG_COLOR_HEX = 0xe9c6a2;
const FOG_DENSITY = 0.00145;
const ENV_INTENSITY = 0.78;
const EXPOSURE = 0.95;

const SUN_AZ = Math.atan2(SUN_DIR.x, -SUN_DIR.z); // radians west of south

// Linear-light palette shared by the TSL sky and the JS equirect generator.
const SKY = {
	zen: [0.022, 0.085, 0.330],
	mid: [0.085, 0.240, 0.600],
	horCool: [0.300, 0.360, 0.560],
	horWarm: [1.420, 0.860, 0.460],
	horGlow: [1.000, 0.450, 0.150],
	scatter: [1.000, 0.560, 0.240],
	corona: [1.000, 0.600, 0.280],
	disk: [1.000, 0.660, 0.340],
	cloudCool: [0.400, 0.390, 0.560],
	cloudWarm: [1.600, 0.880, 0.480],
	// weights
	zenExp: 4.2,
	horExp: 17.0,
	horWarmPow: 5.5,
	horGlowPow: 24.0,
	horGlowAmt: 0.70,
	scatterW: [0.07, 0.17, 0.40, 0.80], // pow 3, 12, 48, 260
	coronaPow: 2600.0,
	coronaAmt: 5.0,
	midHaloPow: 320.0,
	midHaloAmt: 0.75,
	diskInner: 0.99984, // ~1.02 deg
	diskOuter: 0.99970, // ~1.40 deg
	diskAmt: 72.0
};

const SEA_JS = {
	deep: [0.016, 0.045, 0.070],
	shallow: [0.030, 0.075, 0.095]
};

// ---------------------------------------------------------------------------------------------
// Small JS math helpers + JS mirror of the TSL sky (used to bake the HDR equirect environment)
// ---------------------------------------------------------------------------------------------

const clamp01 = (x) => Math.min(1, Math.max(0, x));
const lerp = (a, b, t) => a + (b - a) * t;
function sstep(a, b, x) {
	const t = clamp01((x - a) / (b - a));
	return t * t * (3 - 2 * t);
}

// Value noise, mirrored 1:1 in TSL below.
function hash21(x, y) {
	const qx = x * 127.1 + y * 311.7;
	const qy = x * 269.5 + y * 183.3;
	const a = Math.sin(qx) * 43758.5453123;
	const b = Math.sin(qy) * 43758.5453123;
	return [a - Math.floor(a), b - Math.floor(b)];
}
function noise2(x, y) {
	const ix = Math.floor(x), iy = Math.floor(y);
	const fx = x - ix, fy = y - iy;
	const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
	const a = hash21(ix, iy)[0], b = hash21(ix + 1, iy)[0];
	const c = hash21(ix, iy + 1)[0], d = hash21(ix + 1, iy + 1)[0];
	return lerp(lerp(a, b, ux), lerp(c, d, ux), uy);
}
function fbm4(x, y) {
	let s = noise2(x, y) * 0.5;
	s += noise2(x * 2.03 + 17.3, y * 2.03 + 9.1) * 0.25;
	s += noise2(x * 4.01 + 3.7, y * 4.01 + 21.9) * 0.125;
	s += noise2(x * 8.05 + 11.1, y * 8.05 + 5.3) * 0.0625;
	return s / 0.9375;
}
function fbm2(x, y) {
	return (noise2(x, y) * 0.62 + noise2(x * 2.07 + 5.2, y * 2.07 + 1.3) * 0.38);
}

const _sAz = Math.hypot(SUN_DIR.x, SUN_DIR.z);
const SAZ_X = SUN_DIR.x / _sAz, SAZ_Z = SUN_DIR.z / _sAz;

function skyGradJS(dx, dy, dz) {
	const up = clamp01(dy);
	const sc = Math.max(0, dx * SUN_DIR.x + dy * SUN_DIR.y + dz * SUN_DIR.z);
	const hl = Math.max(Math.hypot(dx, dz), 1e-4);
	const azc = clamp01((dx * SAZ_X + dz * SAZ_Z) / hl);
	const aw = Math.pow(azc, SKY.horWarmPow);
	const ag = Math.pow(azc, SKY.horGlowPow) * SKY.horGlowAmt;
	const tMid = Math.exp(-SKY.zenExp * up);
	const tHor = Math.exp(-SKY.horExp * up);
	const s = SKY.scatterW[0] * Math.pow(sc, 3) + SKY.scatterW[1] * Math.pow(sc, 12) +
		SKY.scatterW[2] * Math.pow(sc, 48) + SKY.scatterW[3] * Math.pow(sc, 260);
	const cor = SKY.coronaAmt * Math.pow(sc, SKY.coronaPow);
	const midH = SKY.midHaloAmt * Math.pow(sc, SKY.midHaloPow);
	const out = [0, 0, 0];
	for (let i = 0; i < 3; i++) {
		const hor = lerp(SKY.horCool[i], SKY.horWarm[i], aw) + SKY.horGlow[i] * ag;
		const g = lerp(lerp(SKY.zen[i], SKY.mid[i], tMid), hor, tHor);
		out[i] = g + SKY.scatter[i] * s + SKY.corona[i] * (cor + midH);
	}
	return out;
}

function skyJS(dx, dy, dz, cloudAmt = 1.0) {
	const col = skyGradJS(dx, dy, dz);
	const up = clamp01(dy);
	const sc = Math.max(0, dx * SUN_DIR.x + dy * SUN_DIR.y + dz * SUN_DIR.z);
	const fade = sstep(0.012, 0.10, dy);
	if (fade > 0.001 && cloudAmt > 0.0) {
		const den = dy + 0.17;
		const qx = dx / den, qz = dz / den;
		const px = qx * 0.17 + qz * 0.05;
		const py = qz * 0.84 - qx * 0.30;
		const w1 = noise2(px * 0.6 + 4.2, py * 0.6 + 1.7);
		const x = px + w1 * 0.44, y = py + w1 * 0.20;
		const f = fbm4(x, y);
		const f2 = fbm2(x * 2.6 + 7.3, y * 1.4 + 2.1);
		const a = sstep(0.53, 0.69, f) * (0.50 + 0.50 * sstep(0.40, 0.70, f2)) * fade * cloudAmt;
		const dens = sstep(0.52, 0.86, f);
		const sunNear = clamp01(Math.pow(sc, 2.2) + 0.35 * Math.exp(-5.0 * up));
		const shade = 1.0 - 0.36 * dens;
		for (let i = 0; i < 3; i++) {
			const cc = lerp(SKY.cloudCool[i], SKY.cloudWarm[i], sunNear) * shade;
			col[i] = lerp(col[i], cc, clamp01(a) * 0.72);
		}
	}
	const disk = sstep(SKY.diskOuter, SKY.diskInner, sc);
	for (let i = 0; i < 3; i++) col[i] += SKY.disk[i] * disk * SKY.diskAmt;
	return col;
}

/** Bake the HDR equirectangular environment (sky + sun + plausible sea lower hemisphere). */
function buildEnvTexture(W = 1024, H = 512) {
	const data = new Uint16Array(W * H * 4);
	const toHalf = THREE.DataUtils.toHalfFloat;
	const sd = [SUN_DIR.x, SUN_DIR.y, SUN_DIR.z];
	const mirrorDir = [SUN_DIR.x, -SUN_DIR.y, SUN_DIR.z]; // where the sun's mirror image sits on the sea

	for (let j = 0; j < H; j++) {
		const v = (j + 0.5) / H;
		const el = (v - 0.5) * Math.PI;
		const ce = Math.cos(el), se = Math.sin(el);
		for (let i = 0; i < W; i++) {
			const u = (i + 0.5) / W;
			const az = (u - 0.5) * Math.PI * 2;
			const dx = ce * Math.cos(az), dy = se, dz = ce * Math.sin(az);
			let r, g, b;
			if (dy >= 0) {
				const c = skyJS(dx, dy, dz, 1.0);
				r = c[0]; g = c[1]; b = c[2];
			} else {
				// Sea: horizon sky reflection at grazing angle, deep sea below, warm sun glitter blob.
				const hl = Math.max(Math.hypot(dx, dz), 1e-4);
				const hx = dx / hl, hz = dz / hl;
				const hc = skyGradJS(hx, 0.0, hz);
				const dep = -dy;
				const t = sstep(0.0, 0.22, dep);
				const deepMix = 0.55 + 0.45 * t;
				r = lerp(hc[0], SEA_JS.deep[0], deepMix);
				g = lerp(hc[1], SEA_JS.deep[1], deepMix);
				b = lerp(hc[2], SEA_JS.deep[2], deepMix);
				// shallow warm tint just below the horizon
				r += 0.05 * (1 - t); g += 0.035 * (1 - t); b += 0.02 * (1 - t);
				// mirror sun blob + elongated glitter streak
				const md = Math.max(0, dx * mirrorDir[0] + dy * mirrorDir[1] + dz * mirrorDir[2]);
				const blob = Math.pow(md, 160.0) * 14.0 + Math.pow(md, 18.0) * 0.9;
				const azOff = (dx * SAZ_X + dz * SAZ_Z) / hl;
				const streak = Math.exp(-Math.pow((1 - azOff) / 0.0022, 1.0)) * Math.exp(-Math.pow((dep - SUN_DIR.y) / 0.085, 2.0));
				const glit = blob + streak * 2.6;
				r += SKY.disk[0] * glit; g += SKY.disk[1] * glit; b += SKY.disk[2] * glit;
			}
			const o = (j * W + i) * 4;
			data[o] = toHalf(Math.min(r, 60000));
			data[o + 1] = toHalf(Math.min(g, 60000));
			data[o + 2] = toHalf(Math.min(b, 60000));
			data[o + 3] = toHalf(1.0);
		}
	}

	const tex = new THREE.DataTexture(data, W, H, THREE.RGBAFormat, THREE.HalfFloatType);
	tex.name = 'EnvironmentHDR';
	tex.mapping = THREE.EquirectangularReflectionMapping;
	tex.colorSpace = THREE.LinearSRGBColorSpace;
	tex.minFilter = THREE.LinearFilter;
	tex.magFilter = THREE.LinearFilter;
	tex.wrapS = THREE.RepeatWrapping;
	tex.wrapT = THREE.ClampToEdgeWrapping;
	tex.generateMipmaps = false;
	tex.needsUpdate = true;
	return tex;
}

// ---------------------------------------------------------------------------------------------
// TSL noise helpers (mirror the JS ones above)
// ---------------------------------------------------------------------------------------------

const tslHash21 = Fn(([p]) => {
	return fract(sin(dot(p, vec2(127.1, 311.7))).mul(43758.5453123));
});

const tslNoise2 = Fn(([p]) => {
	const i = floor(p);
	const f = fract(p);
	const u = f.mul(f).mul(f.mul(-2.0).add(3.0));
	const a = tslHash21(i);
	const b = tslHash21(i.add(vec2(1.0, 0.0)));
	const c = tslHash21(i.add(vec2(0.0, 1.0)));
	const d = tslHash21(i.add(vec2(1.0, 1.0)));
	return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
});

const tslFbm4 = Fn(([p]) => {
	const s0 = tslNoise2(p).mul(0.5);
	const s1 = tslNoise2(p.mul(2.03).add(vec2(17.3, 9.1))).mul(0.25);
	const s2 = tslNoise2(p.mul(4.01).add(vec2(3.7, 21.9))).mul(0.125);
	const s3 = tslNoise2(p.mul(8.05).add(vec2(11.1, 5.3))).mul(0.0625);
	return s0.add(s1).add(s2).add(s3).div(0.9375);
});

const tslFbm2 = Fn(([p]) => {
	return tslNoise2(p).mul(0.62).add(tslNoise2(p.mul(2.07).add(vec2(5.2, 1.3))).mul(0.38));
});

// ---------------------------------------------------------------------------------------------
// Ocean wave set: direction toward shore (+z component), wavelength (m), amplitude (m), phase
// ---------------------------------------------------------------------------------------------
const WAVES = [
	[0.30, 0.954, 31.0, 0.42, 0.0, 0],
	[-0.42, 0.907, 17.0, 0.24, 1.3, 0],
	[0.72, 0.694, 10.5, 0.13, 2.1, 0],
	[-0.15, 0.989, 6.3, 0.075, 4.0, 0],
	[0.52, 0.854, 3.6, 0.042, 0.7, 0],
	[-0.66, 0.751, 2.1, 0.026, 5.1, 0],
	[0.20, 0.980, 1.25, 0.012, 2.9, 1],   // micro (noise phase modulated)
	[0.84, 0.543, 0.78, 0.0085, 1.1, 1],
	[-0.35, 0.937, 0.49, 0.006, 3.6, 1]
];

// ---------------------------------------------------------------------------------------------
// Scenery geometry helpers (plain unlit vertex-coloured meshes, baked atmospheric colours)
// ---------------------------------------------------------------------------------------------

function makeBasicVertexMat() {
	return new THREE.MeshBasicMaterial({ vertexColors: true, fog: false, toneMapped: true });
}

function pushTri(pos, col, a, b, c) {
	pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
	col.push(a[3], a[4], a[5], b[3], b[4], b[5], c[3], c[4], c[5]);
}

/** Long low ridge strip standing on the sea at radius R, spanning azimuths [az0, az1] (rad, + = west). */
function buildRidgeStrip({ az0, az1, R, heightFn, topColor, warmColor, hazeColor, segs = 110 }) {
	const pos = [], col = [];
	const step = (az1 - az0) / segs;
	const pt = (az, y, c) => {
		const d = new THREE.Vector3(Math.sin(az), 0, -Math.cos(az)).multiplyScalar(R);
		return [d.x, y, d.z, c[0], c[1], c[2]];
	};
	const sunW = (az) => Math.pow(Math.max(0, Math.cos((az - SUN_AZ) * 1.0)), 3.0);
	for (let i = 0; i < segs; i++) {
		const a0 = az0 + i * step, a1 = a0 + step;
		const h0 = heightFn(a0), h1 = heightFn(a1);
		const c0 = [0, 0, 0], c1 = [0, 0, 0], b0 = [0, 0, 0], b1 = [0, 0, 0];
		for (let k = 0; k < 3; k++) {
			const w0 = sunW(a0), w1 = sunW(a1);
			const t0 = Math.min(1, 0.28 + 0.34 * w0), t1 = Math.min(1, 0.28 + 0.34 * w1);
			c0[k] = lerp(lerp(topColor[k], warmColor[k], w0 * 0.55), hazeColor[k], t0);
			c1[k] = lerp(lerp(topColor[k], warmColor[k], w1 * 0.55), hazeColor[k], t1);
			b0[k] = lerp(hazeColor[k], warmColor[k], w0 * 0.35);
			b1[k] = lerp(hazeColor[k], warmColor[k], w1 * 0.35);
		}
		const P00 = pt(a0, -3, b0), P01 = pt(a0, h0, c0), P10 = pt(a1, -3, b1), P11 = pt(a1, h1, c1);
		pushTri(pos, col, P00, P10, P11);
		pushTri(pos, col, P00, P11, P01);
	}
	const g = new THREE.BufferGeometry();
	g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
	g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
	return g;
}

// --- Enoshima -------------------------------------------------------------------------------

const ENOSHIMA_RIDGE = [
	[-98, 0], [-92, 3.5], [-80, 8], [-66, 13.5], [-52, 19], [-40, 26], [-30, 31], [-20, 35.5],
	[-12, 37.5], [-2, 35], [8, 29.5], [16, 26.5], [24, 27.5], [34, 30], [44, 27.5], [56, 21.5],
	[68, 14.5], [80, 8], [90, 3.5], [98, 0]
];

function enoshimaRidge(x) {
	const R = ENOSHIMA_RIDGE;
	if (x <= R[0][0] || x >= R[R.length - 1][0]) return 0;
	for (let i = 0; i < R.length - 1; i++) {
		if (x <= R[i + 1][0]) {
			const t = (x - R[i][0]) / (R[i + 1][0] - R[i][0]);
			const s = t * t * (3 - 2 * t);
			return lerp(R[i][1], R[i + 1][1], s);
		}
	}
	return 0;
}

const ENOSHIMA_HALF_DEPTH = 23;
function enoshimaHalfDepth(x) {
	return ENOSHIMA_HALF_DEPTH * Math.pow(clamp01(enoshimaRidge(x) / 14), 0.55);
}
function enoshimaHeight(x, z) {
	const r = enoshimaRidge(x);
	if (r <= 0) return 0;
	const hd = enoshimaHalfDepth(x);
	if (hd <= 0.01 || Math.abs(z) >= hd) return 0;
	const f = Math.pow(Math.cos((z / hd) * Math.PI * 0.5), 1.35);
	let h = r * f;
	// lumpy tree canopy / ridge irregularity
	const n = noise2(x * 0.13 + 4.1, z * 0.11 + 2.3);
	const n2 = noise2(x * 0.31 + 9.2, z * 0.29 + 5.5);
	h += (n * 2.2 + n2 * 1.1 - 1.0) * Math.min(1, f * 1.6) * Math.min(1, r / 10);
	return Math.max(0, h);
}

function buildEnoshima() {
	const group = new THREE.Group();
	group.name = 'Enoshima';
	group.position.set(ENOSHIMA.x, 0, ENOSHIMA.z);
	group.rotation.y = -Math.atan2(ENOSHIMA.x, -ENOSHIMA.z); // local +X = view-right (west), +Z = toward camera

	const hazeCool = [0.52, 0.50, 0.62];
	const hazeWarm = [0.86, 0.64, 0.48];

	// --- terrain heightfield with baked vertex colours ---
	const NX = 150, NZ = 28;
	const X0 = -100, X1 = 100, Z0 = -ENOSHIMA_HALF_DEPTH - 1, Z1 = ENOSHIMA_HALF_DEPTH + 1;
	const pos = [], col = [], idx = [];
	const heights = new Float32Array((NX + 1) * (NZ + 1));
	for (let iz = 0; iz <= NZ; iz++) {
		for (let ix = 0; ix <= NX; ix++) {
			const x = lerp(X0, X1, ix / NX);
			const z = lerp(Z0, Z1, iz / NZ);
			heights[iz * (NX + 1) + ix] = enoshimaHeight(x, z);
		}
	}
	const H = (ix, iz) => heights[Math.min(NZ, Math.max(0, iz)) * (NX + 1) + Math.min(NX, Math.max(0, ix))];
	for (let iz = 0; iz <= NZ; iz++) {
		for (let ix = 0; ix <= NX; ix++) {
			const x = lerp(X0, X1, ix / NX);
			const z = lerp(Z0, Z1, iz / NZ);
			const h = H(ix, iz);
			pos.push(x, h, z);
			const dx = (X1 - X0) / NX, dz = (Z1 - Z0) / NZ;
			const gx = (H(ix + 1, iz) - H(ix - 1, iz)) / (2 * dx);
			const gz = (H(ix, iz + 1) - H(ix, iz - 1)) / (2 * dz);
			const inv = 1 / Math.hypot(gx, 1, gz);
			const nx = -gx * inv, ny = inv, nz = -gz * inv;

			const elev = clamp01(h / 37.5);
			const c1 = noise2(x * 0.16 + 3.1, z * 0.16 + 1.7);
			const c2 = noise2(x * 0.45 + 9.4, z * 0.45 + 4.2);
			const clump = clamp01(0.55 * c1 + 0.45 * c2);
			let r = lerp(0.014, 0.042, clump), g = lerp(0.060, 0.135, clump), b = lerp(0.040, 0.066, clump);

			// warm sunlit flank (sun is left-behind: local -X, -Z) and top rim
			const sunFace = clamp01(-nx * 0.80 + ny * 0.35 + 0.12);
			const warm = Math.pow(sunFace, 1.5) * (0.30 + 0.70 * elev);
			r = lerp(r, 0.26, warm * 0.66); g = lerp(g, 0.25, warm * 0.56); b = lerp(b, 0.10, warm * 0.50);
			const rim = sstep(0.72, 1.0, elev) * sstep(0.12, 0.72, sunFace);
			r += 0.34 * rim; g += 0.21 * rim; b += 0.08 * rim;

			// pale rocky cliff / shore band at the waterline on the camera-facing side
			const front = clamp01(nz);
			const rock = (1 - sstep(0.8, 5.2, h)) * sstep(0.04, 0.35, front);
			const rn = noise2(x * 0.3 + 1.1, z * 0.5 + 7.7);
			r = lerp(r, lerp(0.30, 0.47, rn), rock);
			g = lerp(g, lerp(0.27, 0.42, rn), rock);
			b = lerp(b, lerp(0.24, 0.36, rn), rock);

			// atmospheric haze (heavier near the water, warmer toward the sun side)
			const hz = 0.20 - 0.07 * elev;
			const hwMix = clamp01(0.28 + 0.42 * sstep(10, -80, x));
			const hr = lerp(hazeCool[0], hazeWarm[0], hwMix);
			const hg = lerp(hazeCool[1], hazeWarm[1], hwMix);
			const hb = lerp(hazeCool[2], hazeWarm[2], hwMix);
			r = lerp(r, hr, hz); g = lerp(g, hg, hz); b = lerp(b, hb, hz);
			col.push(r, g, b);
		}
	}
	for (let iz = 0; iz < NZ; iz++) {
		for (let ix = 0; ix < NX; ix++) {
			const a = iz * (NX + 1) + ix, b = a + 1, c = a + (NX + 1), d = c + 1;
			idx.push(a, c, b, b, c, d);
		}
	}
	const terrainGeo = new THREE.BufferGeometry();
	terrainGeo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
	terrainGeo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
	terrainGeo.setIndex(idx);
	terrainGeo.computeVertexNormals();
	const terrain = new THREE.Mesh(terrainGeo, makeBasicVertexMat());
	group.add(terrain);

	// --- instanced buildings (pale hazy boxes clustered on the lower slopes, denser toward the town side) ---
	const boxGeo = new THREE.BoxGeometry(1, 1, 1);
	boxGeo.translate(0, 0.5, 0);
	const bMat = new THREE.MeshBasicMaterial({ color: 0xffffff, fog: false, toneMapped: true });
	const BCOUNT = 230;
	const buildings = new THREE.InstancedMesh(boxGeo, bMat, BCOUNT);
	const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), s3 = new THREE.Vector3(), p3 = new THREE.Vector3();
	const eul = new THREE.Euler();
	const palette = [
		[0.66, 0.62, 0.56], [0.54, 0.52, 0.49], [0.44, 0.43, 0.42], [0.72, 0.66, 0.56],
		[0.50, 0.48, 0.46], [0.60, 0.55, 0.48], [0.38, 0.39, 0.42]
	];
	let seed = 1337;
	const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
	const hazeMix = (c, amt) => [lerp(c[0], 0.84, amt), lerp(c[1], 0.68, amt), lerp(c[2], 0.58, amt)];
	let nB = 0, guard = 0;
	while (nB < BCOUNT && guard++ < 20000) {
		// town on the right half + lower shore; a smaller cluster on the left foot
		const right = rnd() < 0.74;
		const x = right ? lerp(4, 92, Math.pow(rnd(), 0.85)) : lerp(-88, -8, rnd());
		const hd = enoshimaHalfDepth(x);
		if (hd < 6) continue;
		const z = lerp(0.18 * hd, 0.92 * hd, rnd());
		const h = enoshimaHeight(x, z);
		const elev = h / 37.5;
		const maxElev = right ? 0.58 : 0.40;
		if (elev > maxElev || rnd() > (right ? 1.0 : 0.5)) continue;
		const w = lerp(3.4, 7.8, rnd());
		const bh = lerp(2.8, 6.2, rnd()) * (right ? 1 : 0.8);
		const d = lerp(3.0, 5.0, rnd());
		p3.set(x, Math.max(0.3, h - 0.8), z);
		eul.set(0, (rnd() - 0.5) * 0.5, 0);
		q.setFromEuler(eul);
		s3.set(w, bh, d);
		m4.compose(p3, q, s3);
		buildings.setMatrixAt(nB, m4);
		const base = palette[Math.floor(rnd() * palette.length)];
		const v = 0.88 + rnd() * 0.24;
		const hz = hazeMix([base[0] * v, base[1] * v, base[2] * v], 0.26 + 0.08 * rnd());
		buildings.setColorAt(nB, new THREE.Color(hz[0], hz[1], hz[2]));
		nB++;
	}
	buildings.count = nB;
	buildings.instanceMatrix.needsUpdate = true;
	if (buildings.instanceColor) buildings.instanceColor.needsUpdate = true;
	buildings.frustumCulled = false;
	group.add(buildings);

	// --- instanced tree clumps to break up the ridge silhouette ---
	const blobGeo = new THREE.IcosahedronGeometry(1, 1);
	const blobMat = new THREE.MeshBasicMaterial({ color: 0xffffff, fog: false, toneMapped: true });
	const TCOUNT = 110;
	const trees = new THREE.InstancedMesh(blobGeo, blobMat, TCOUNT);
	let nT = 0; guard = 0;
	while (nT < TCOUNT && guard++ < 8000) {
		const x = lerp(-92, 92, rnd());
		const hd = enoshimaHalfDepth(x);
		if (hd < 8) continue;
		const z = lerp(-0.7 * hd, 0.35 * hd, rnd());
		const h = enoshimaHeight(x, z);
		if (h < 14) continue;
		const rad = lerp(1.7, 3.2, rnd());
		p3.set(x, h + rad * 0.15, z);
		eul.set(rnd() * 3, rnd() * 6, rnd() * 3);
		q.setFromEuler(eul);
		s3.set(rad * lerp(1.0, 1.5, rnd()), rad * lerp(0.7, 1.0, rnd()), rad);
		m4.compose(p3, q, s3);
		trees.setMatrixAt(nT, m4);
		const elev = h / 37.5;
		const sunSide = clamp01(0.5 - x / 140);
		const lit = 0.018 + 0.046 * sunSide * (0.4 + elev) + 0.014 * rnd();
		const c = [lit * 0.70 + 0.10 * sunSide * elev, lit * 1.30 + 0.08 * sunSide * elev, lit * 0.95 + 0.03 * sunSide * elev];
		const hz = hazeMix(c, 0.28);
		trees.setColorAt(nT, new THREE.Color(hz[0], hz[1], hz[2]));
		nT++;
	}
	trees.count = nT;
	trees.instanceMatrix.needsUpdate = true;
	if (trees.instanceColor) trees.instanceColor.needsUpdate = true;
	trees.frustumCulled = false;
	group.add(trees);

	// --- Sea Candle lighthouse tower on the main summit ---
	const tower = new THREE.Group();
	tower.name = 'SeaCandle';
	const summitX = -12;
	const baseY = enoshimaHeight(summitX, 0.5) - 1.5;
	tower.position.set(summitX, baseY, 0.5);
	const towerMat = (r, g, b) => new THREE.MeshBasicMaterial({ color: new THREE.Color(r, g, b), fog: false, toneMapped: true });
	const shaft = new THREE.Mesh(new THREE.CylinderGeometry(1.0, 2.0, 10.5, 10, 1, true), towerMat(0.62, 0.58, 0.57));
	shaft.position.y = 5.25;
	const deck = new THREE.Mesh(new THREE.CylinderGeometry(3.3, 2.5, 2.5, 14), towerMat(0.78, 0.71, 0.62));
	deck.position.y = 11.6;
	const lantern = new THREE.Mesh(new THREE.CylinderGeometry(1.7, 1.7, 2.0, 12), towerMat(0.88, 0.78, 0.62));
	lantern.position.y = 13.85;
	const roof = new THREE.Mesh(new THREE.CylinderGeometry(0.9, 2.1, 1.0, 12), towerMat(0.70, 0.64, 0.58));
	roof.position.y = 15.35;
	const spire = new THREE.Mesh(new THREE.ConeGeometry(0.32, 5.2, 6), towerMat(0.66, 0.60, 0.58));
	spire.position.y = 18.4;
	tower.add(shaft, deck, lantern, roof, spire);
	// warm sun-side sliver on the tower's left flank
	const sliver = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.95, 10.3, 6, 1, true), towerMat(1.15, 0.86, 0.58));
	sliver.position.set(-1.35, 5.25, 0.6);
	tower.add(sliver);
	group.add(tower);

	// --- pale rocky shore skirt hugging the waterline ---
	const skirt = new THREE.Mesh(new THREE.CylinderGeometry(1, 1.25, 1, 28, 1, true), makeBasicVertexMat());
	// simple vertex colours for the skirt
	{
		const g = skirt.geometry;
		const p = g.attributes.position;
		const cols = new Float32Array(p.count * 3);
		for (let i = 0; i < p.count; i++) {
			const ang = Math.atan2(p.getZ(i), p.getX(i));
			const n = noise2(Math.cos(ang) * 3.1 + 1.0, Math.sin(ang) * 3.1 + 2.0);
			const c = [lerp(0.26, 0.40, n), lerp(0.23, 0.35, n), lerp(0.21, 0.30, n)];
			const h = hazeMix(c, 0.30);
			cols[i * 3] = h[0]; cols[i * 3 + 1] = h[1]; cols[i * 3 + 2] = h[2];
		}
		g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
	}
	skirt.scale.set(84, 1.55, 17.5);
	skirt.position.set(2, 0.1, 2);
	group.add(skirt);

	return group;
}

// --- distant hills, ships, buoys, breakwater --------------------------------------------------

function buildHills() {
	const g = new THREE.Group();
	g.name = 'DistantHills';
	const haze = [0.74, 0.63, 0.68];
	const warm = [1.25, 0.88, 0.60];
	const mat = makeBasicVertexMat();

	// Oshima-like volcanic island, south-south-west (center-right of the classic view)
	{
		const azC = 38.5 * Math.PI / 180, half = 4.6 * Math.PI / 180, R = 3720;
		const hf = (az) => {
			const t = (az - azC) / half;
			if (Math.abs(t) >= 1) return 0;
			const bump = Math.pow(Math.cos(t * Math.PI * 0.5), 1.6);
			const cone = Math.exp(-Math.pow(t / 0.42, 2)) * 46;
			const n = noise2(az * 90 + 1.0, 3.3) * 16 + noise2(az * 240 + 5.0, 8.1) * 6;
			return Math.max(0, (52 + n) * bump + cone * bump);
		};
		const m = new THREE.Mesh(buildRidgeStrip({ az0: azC - half, az1: azC + half, R, heightFn: hf, topColor: [0.20, 0.21, 0.34], warmColor: warm, hazeColor: haze, segs: 64 }), mat);
		g.add(m);
	}
	// Izu Peninsula: long layered ridge to the west / south-west (right side, extends off-frame)
	{
		const az0 = 43.5 * Math.PI / 180, az1 = 92 * Math.PI / 180, R = 3860;
		const hf = (az) => {
			const deg = az * 180 / Math.PI;
			const base = 46 + 70 * sstep(44, 70, deg) + 38 * Math.exp(-Math.pow((deg - 62) / 6.5, 2));
			const n = noise2(deg * 0.55 + 2.0, 1.7) * 34 + noise2(deg * 1.9 + 7.0, 4.4) * 14 + noise2(deg * 5.1, 9.2) * 5;
			const ends = sstep(43.5, 47.5, deg) * (1 - sstep(88, 92, deg));
			return Math.max(0, (base + n) * ends);
		};
		g.add(new THREE.Mesh(buildRidgeStrip({ az0, az1, R, heightFn: hf, topColor: [0.24, 0.23, 0.36], warmColor: warm, hazeColor: haze, segs: 140 }), mat));
	}
	// nearer low Izu foot layer for depth
	{
		const az0 = 46 * Math.PI / 180, az1 = 90 * Math.PI / 180, R = 3560;
		const hf = (az) => {
			const deg = az * 180 / Math.PI;
			const base = 22 + 34 * sstep(46, 60, deg);
			const n = noise2(deg * 0.9 + 11.0, 6.1) * 20 + noise2(deg * 3.3 + 2.0, 0.4) * 7;
			return Math.max(0, (base + n) * sstep(46, 50, deg) * (1 - sstep(86, 90, deg)));
		};
		g.add(new THREE.Mesh(buildRidgeStrip({ az0, az1, R, heightFn: hf, topColor: [0.22, 0.25, 0.36], warmColor: warm, hazeColor: haze, segs: 100 }), mat));
	}
	// East coastline (Zushi / Miura side): low blue hills on the left of the classic view
	{
		const az0 = -82 * Math.PI / 180, az1 = -11 * Math.PI / 180, R = 3800;
		const hf = (az) => {
			const deg = -az * 180 / Math.PI;
			const base = 30 + 48 * sstep(14, 42, deg) + 22 * Math.exp(-Math.pow((deg - 28) / 7, 2));
			const n = noise2(deg * 0.5 + 21.0, 2.2) * 24 + noise2(deg * 1.7 + 3.0, 6.6) * 10 + noise2(deg * 4.6, 1.1) * 4;
			const ends = sstep(11, 16, deg) * (1 - sstep(76, 82, deg));
			return Math.max(0, (base + n) * ends);
		};
		g.add(new THREE.Mesh(buildRidgeStrip({ az0, az1, R, heightFn: hf, topColor: [0.21, 0.25, 0.39], warmColor: [0.62, 0.62, 0.68], hazeColor: [0.72, 0.64, 0.70], segs: 120 }), mat));
	}
	g.traverse((o) => { if (o.isMesh) o.frustumCulled = false; });
	return g;
}

function buildShipsAndBuoys() {
	const g = new THREE.Group();
	g.name = 'ShipsBuoys';
	const hullMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.15, 0.17, 0.22), fog: false, toneMapped: true });
	const cabinMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.42, 0.42, 0.46), fog: false, toneMapped: true });
	const warmMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.58, 0.44, 0.34), fog: false, toneMapped: true });

	// az (deg, + = west), range (m), length (m), hull height (m), cabin
	const ships = [
		[12.5, 2350, 46, 5.5, 1], [-9.0, 1900, 34, 4.5, 1], [31.0, 2700, 52, 6.0, 1],
		[19.0, 1250, 26, 4.0, 1], [-20.0, 980, 17, 3.0, 0], [44.0, 2950, 44, 5.5, 1],
		[-31.0, 1650, 22, 3.6, 0], [8.0, 760, 11, 2.2, 0]
	];
	for (const [azDeg, R, L, hh, hasCabin] of ships) {
		const az = azDeg * Math.PI / 180;
		const x = Math.sin(az) * R, z = -Math.cos(az) * R;
		const s = new THREE.Group();
		s.position.set(x, 0, z);
		s.rotation.y = az + (azDeg % 2 === 0 ? 0.25 : -0.35);
		const hull = new THREE.Mesh(new THREE.BoxGeometry(L, hh, L * 0.16), hullMat);
		hull.position.y = hh * 0.5 - 0.4;
		s.add(hull);
		// bow wedge
		const bow = new THREE.Mesh(new THREE.ConeGeometry(hh * 0.55, L * 0.14, 4), hullMat);
		bow.rotation.z = -Math.PI / 2;
		bow.position.set(L * 0.55, hh * 0.5 - 0.4, 0);
		s.add(bow);
		if (hasCabin) {
			const cab = new THREE.Mesh(new THREE.BoxGeometry(L * 0.26, hh * 0.62, L * 0.11), cabinMat);
			cab.position.set(-L * 0.14, hh * 1.0, 0);
			s.add(cab);
			const mast = new THREE.Mesh(new THREE.BoxGeometry(L * 0.02, hh * 0.7, L * 0.02), warmMat);
			mast.position.set(L * 0.06, hh * 1.15, 0);
			s.add(mast);
		}
		g.add(s);
	}

	// buoys: small dark floats scattered between z -110 and -300
	const buoyGeo = new THREE.SphereGeometry(1, 8, 6);
	buoyGeo.scale(1, 0.85, 1);
	const buoyMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.30, 0.17, 0.13), fog: false, toneMapped: true });
	const buoys = [[-38, -135, 0.9], [-22, -168, 0.8], [8, -148, 0.85], [30, -182, 1.0], [58, -158, 0.9], [-66, -205, 1.0], [76, -240, 1.1], [-12, -255, 1.0]];
	const bm = new THREE.InstancedMesh(buoyGeo, buoyMat, buoys.length);
	const m4 = new THREE.Matrix4();
	buoys.forEach(([x, z, r], i) => {
		m4.makeScale(r, r, r).setPosition(x, 0.35 * r, z);
		bm.setMatrixAt(i, m4);
	});
	bm.instanceMatrix.needsUpdate = true;
	bm.frustumCulled = false;
	g.add(bm);

	return g;
}

function buildBreakwater() {
	const g = new THREE.Group();
	g.name = 'Breakwater';
	const bwMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.070, 0.080, 0.100), fog: false, toneMapped: true });
	const topMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.110, 0.115, 0.135), fog: false, toneMapped: true });

	const addSeg = (x0, x1, z, w, h) => {
		const len = x1 - x0;
		const base = new THREE.Mesh(new THREE.BoxGeometry(len, h + 2, w), bwMat);
		base.position.set((x0 + x1) / 2, (h - 2) / 2, z);
		g.add(base);
		const cap = new THREE.Mesh(new THREE.BoxGeometry(len * 0.98, 0.35, w * 0.7), topMat);
		cap.position.set((x0 + x1) / 2, h + 0.12, z);
		g.add(cap);
	};
	// long detached breakwater to the east (left) and a shorter one to the west (right)
	addSeg(-260, -64, -218, 4.6, 1.05);
	addSeg(96, 214, -232, 4.2, 1.0);
	// low groyne running toward the beach near x = 44 (not in the sun path)
	addSeg(30, 62, -96, 2.4, 0.75);

	// tetrapods piled around the ends and along the groyne
	const tetraGeo = new THREE.DodecahedronGeometry(1.0, 0);
	const tetraMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.095, 0.105, 0.125), fog: false, toneMapped: true });
	const spots = [];
	let seed = 4242;
	const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
	const cluster = (cx, cz, rx, rz, n) => {
		for (let i = 0; i < n; i++) spots.push([cx + (rnd() - 0.5) * 2 * rx, cz + (rnd() - 0.5) * 2 * rz, 0.6 + rnd() * 0.45, rnd() * 6, rnd() * 6, rnd() * 6]);
	};
	cluster(-264, -216, 8, 7, 16);
	cluster(-60, -217, 8, 7, 16);
	cluster(94, -230, 7, 6, 12);
	cluster(216, -230, 7, 6, 12);
	cluster(46, -99, 16, 4, 22);
	const tetras = new THREE.InstancedMesh(tetraGeo, tetraMat, spots.length);
	const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), p = new THREE.Vector3(), s = new THREE.Vector3();
	spots.forEach((sp, i) => {
		p.set(sp[0], 0.35 * sp[2], sp[1]);
		e.set(sp[3], sp[4], sp[5]);
		q.setFromEuler(e);
		s.set(sp[2], sp[2] * 0.8, sp[2]);
		m4.compose(p, q, s);
		tetras.setMatrixAt(i, m4);
	});
	tetras.instanceMatrix.needsUpdate = true;
	tetras.frustumCulled = false;
	g.add(tetras);
	return g;
}

// ---------------------------------------------------------------------------------------------
// createEnvironment
// ---------------------------------------------------------------------------------------------

export async function createEnvironment(scene) {
	const group = new THREE.Group();
	group.name = 'environment';

	const uTime = uniform(0);
	const uCloudAmt = uniform(1.0);
	const uChop = uniform(0.82);
	const uSunDir = uniform(SUN_DIR.clone());

	// ------------------------------------------------------------------ TSL sky -----------------

	const skyGradFn = Fn(([dIn]) => {
		const d = normalize(dIn);
		const up = clamp(d.y, 0.0, 1.0);
		const sc = max(dot(d, uSunDir), 0.0);
		const sAz = normalize(vec2(uSunDir.x, uSunDir.z));
		const azc = clamp(dot(d.xz, sAz).div(max(length(d.xz), 0.0001)), 0.0, 1.0);

		const aw = pow(azc, SKY.horWarmPow);
		const ag = pow(azc, SKY.horGlowPow).mul(SKY.horGlowAmt);
		const hor = mix(vec3(...SKY.horCool), vec3(...SKY.horWarm), aw).add(vec3(...SKY.horGlow).mul(ag));

		const tMid = exp(up.mul(-SKY.zenExp));
		const tHor = exp(up.mul(-SKY.horExp));
		const grad = mix(mix(vec3(...SKY.zen), vec3(...SKY.mid), tMid), hor, tHor);

		const s = pow(sc, 3.0).mul(SKY.scatterW[0])
			.add(pow(sc, 12.0).mul(SKY.scatterW[1]))
			.add(pow(sc, 48.0).mul(SKY.scatterW[2]))
			.add(pow(sc, 260.0).mul(SKY.scatterW[3]));
		const cor = pow(sc, SKY.coronaPow).mul(SKY.coronaAmt).add(pow(sc, SKY.midHaloPow).mul(SKY.midHaloAmt));
		return grad.add(vec3(...SKY.scatter).mul(s)).add(vec3(...SKY.corona).mul(cor));
	});

	const skyColorFn = Fn(([dIn]) => {
		const d = normalize(dIn);
		const up = clamp(d.y, 0.0, 1.0);
		const sc = max(dot(d, uSunDir), 0.0);
		const base = skyGradFn(d);

		// cirrus / altocumulus streaks: stretched fbm on a high plane, domain-warped
		const den = d.y.add(0.17);
		const qx = d.x.div(den);
		const qz = d.z.div(den);
		const px = qx.mul(0.17).add(qz.mul(0.05)).add(uTime.mul(0.0035));
		const py = qz.mul(0.84).sub(qx.mul(0.30));
		const w1 = tslNoise2(vec2(px.mul(0.6).add(4.2), py.mul(0.6).add(1.7)));
		const cx = px.add(w1.mul(0.44));
		const cy = py.add(w1.mul(0.20));
		const f = tslFbm4(vec2(cx, cy));
		const f2 = tslFbm2(vec2(cx.mul(2.6).add(7.3), cy.mul(1.4).add(2.1)));
		const fade = smoothstep(0.012, 0.10, d.y);
		const alpha = smoothstep(0.53, 0.69, f)
			.mul(smoothstep(0.40, 0.70, f2).mul(0.50).add(0.50))
			.mul(fade).mul(uCloudAmt);
		const dens = smoothstep(0.52, 0.86, f);
		const sunNear = clamp(pow(sc, 2.2).add(exp(up.mul(-5.0)).mul(0.35)), 0.0, 1.0);
		const shade = float(1.0).sub(dens.mul(0.36));
		const ccol = mix(vec3(...SKY.cloudCool), vec3(...SKY.cloudWarm), sunNear).mul(shade);
		const withClouds = mix(base, ccol, clamp(alpha, 0.0, 1.0).mul(0.72));

		// HDR sun disk (soft-edged, slightly larger than reality so bloom catches it)
		const disk = smoothstep(SKY.diskOuter, SKY.diskInner, sc);
		return withClouds.add(vec3(...SKY.disk).mul(disk).mul(SKY.diskAmt));
	});

	// ------------------------------------------------------------------ sky dome -----------------

	const skyGeo = new THREE.SphereGeometry(4500, 48, 32);
	const skyMat = new THREE.MeshBasicNodeMaterial();
	skyMat.name = 'SkyDome';
	skyMat.side = THREE.BackSide;
	skyMat.depthWrite = false;
	skyMat.depthTest = true;
	skyMat.fog = false;
	skyMat.colorNode = skyColorFn(normalize(positionWorld.sub(cameraPosition)));
	const sky = new THREE.Mesh(skyGeo, skyMat);
	sky.name = 'Sky';
	sky.isSkyMesh = true;
	sky.frustumCulled = false;
	sky.renderOrder = -1000;
	sky.matrixAutoUpdate = true;
	group.add(sky);

	// ------------------------------------------------------------------ ocean --------------------

	const oceanColorFn = Fn(([wp]) => {
		const t = uTime;
		const toCam = cameraPosition.sub(wp);
		const dist = length(toCam);
		const V = toCam.div(dist);
		const x = wp.x;
		const z = wp.z;

		// shared low-frequency noise that breaks up the micro-wave phase (irregular sparkles)
		const microN = tslNoise2(vec2(x.mul(0.31).add(t.mul(0.07)), z.mul(0.31).sub(t.mul(0.05)))).sub(0.5).mul(2.0);

		let gx = float(0.0), gz = float(0.0), h = float(0.0);
		for (let i = 0; i < WAVES.length; i++) {
			const [dx, dz, lam, amp, ph0, micro] = WAVES[i];
			const k = (Math.PI * 2) / lam;
			const om = Math.sqrt(9.81 * k) * 0.92;
			const fade = float(1.0).sub(smoothstep(lam * 85, lam * 420, dist));
			let ph = x.mul(k * dx).add(z.mul(k * dz)).sub(t.mul(om)).add(ph0);
			if (micro) ph = ph.add(microN.mul(2.4));
			const a = fade.mul(amp);
			const c = cos(ph).mul(a.mul(k));
			gx = gx.add(c.mul(dx));
			gz = gz.add(c.mul(dz));
			h = h.add(sin(ph).mul(a));
		}

		const N = normalize(vec3(gx.negate().mul(uChop), float(1.0), gz.negate().mul(uChop)));
		const nv = max(dot(N, V), 0.0);
		const F = float(0.02).add(float(0.80).mul(pow(float(1.0).sub(nv), 5.0)));

		// sky reflection
		const R = reflect(V.negate(), N);
		const Rdir = normalize(vec3(R.x, max(R.y, 0.03), R.z));
		const refl = skyGradFn(Rdir).mul(0.88);

		// water body
		const sd = z.negate().sub(58.0); // metres seaward of the waterline (z = -58)
		const bodyMix = clamp(h.mul(0.9).add(0.42), 0.0, 1.0);
		let body = mix(vec3(0.004, 0.028, 0.064), vec3(0.010, 0.082, 0.116), bodyMix.mul(0.7));
		const nearShore = float(1.0).sub(smoothstep(0.0, 26.0, sd));
		body = mix(body, vec3(0.028, 0.112, 0.104), nearShore.mul(0.50));
		// a little warm forward scatter in the wave faces toward the sun
		const scH = max(dot(normalize(vec3(V.x.negate(), 0.0, V.z.negate())), normalize(vec3(uSunDir.x, 0.0, uSunDir.z))), 0.0);
		body = body.add(vec3(0.030, 0.040, 0.030).mul(pow(scH, 3.0)).mul(clamp(h.mul(1.2).add(0.5), 0.0, 1.0)));

		let col = mix(body, refl, F);

		// sun specular: tight sparkle core + medium glow + wide path glow
		const Hh = normalize(V.add(uSunDir));
		const nh = max(dot(N, Hh), 0.0);
		const farF = smoothstep(40.0, 600.0, dist);
		const p1 = float(5600.0).sub(farF.mul(5380.0));
		const sparkle = pow(nh, p1).mul(float(74.0).sub(farF.mul(62.0)));
		const glow = pow(nh, 180.0).mul(0.62);
		const wide = pow(nh, 36.0).mul(0.11);
		const specCol = vec3(1.0, 0.66, 0.34);
		col = col.add(specCol.mul(sparkle.add(glow).add(wide)).mul(F.mul(0.85).add(0.15)));

		// ---- shore swash / foam ----
		const n1 = tslNoise2(vec2(x.mul(0.05).add(t.mul(0.03)), t.mul(0.16)));
		const n2 = tslNoise2(vec2(x.mul(0.23), z.mul(0.23).add(t.mul(0.2))));
		const n3 = tslFbm4(vec2(x.mul(0.42), z.mul(0.42).add(t.mul(0.12))));
		const runup = float(2.1)
			.add(sin(t.mul(0.62).add(x.mul(0.021)).add(n1.mul(2.4))).mul(1.25))
			.add(sin(t.mul(0.27).add(x.mul(0.008)).add(1.9)).mul(0.65));
		const edgeDist = runup.sub(sd); // > 0 inside the swash zone (landward of the run-up line)
		const leading = smoothstep(0.0, 0.30, edgeDist).mul(float(1.0).sub(smoothstep(0.30, 1.15, edgeDist)));
		const sheet = smoothstep(0.0, 2.3, edgeDist);
		const lace = smoothstep(0.36, 0.68, n3);
		const outerBand = sin(sd.mul(0.55).add(t.mul(0.9)).add(n2.mul(3.0)));
		const outerFoam = smoothstep(0.84, 0.99, outerBand).mul(lace)
			.mul(smoothstep(6.0, 12.0, sd)).mul(float(1.0).sub(smoothstep(14.0, 28.0, sd))).mul(0.5);
		const foam = clamp(leading.mul(0.92).add(sheet.mul(lace).mul(0.85)).add(outerFoam), 0.0, 1.0);
		const foamCol = vec3(0.86, 0.82, 0.76).mul(1.05);
		col = mix(col, foamCol, foam);

		// ---- distance haze: blend into the horizon sky colour so the sea meets the dome seamlessly ----
		const hd = normalize(vec3(wp.x.sub(cameraPosition.x), 0.0, wp.z.sub(cameraPosition.z)));
		const hzCol = skyGradFn(hd);
		const hz = float(1.0).sub(exp(dist.mul(0.00046).pow(1.6).negate()));
		col = mix(col, hzCol, hz);

		return col;
	});

	const oceanW = 8000, oceanNear = -56.5, oceanFar = -4000;
	const oceanLen = oceanNear - oceanFar;
	const oceanGeo = new THREE.PlaneGeometry(oceanW, oceanLen, 128, 128);
	oceanGeo.rotateX(-Math.PI / 2);
	const oceanMat = new THREE.MeshBasicNodeMaterial();
	oceanMat.name = 'Ocean';
	oceanMat.fog = false;
	oceanMat.side = THREE.DoubleSide;
	oceanMat.colorNode = oceanColorFn(positionWorld);
	const ocean = new THREE.Mesh(oceanGeo, oceanMat);
	ocean.name = 'Ocean';
	ocean.position.set(0, 0, (oceanNear + oceanFar) / 2);
	ocean.frustumCulled = false;
	group.add(ocean);

	// ------------------------------------------------------------------ distant scenery ---------

	const scenery = new THREE.Group();
	scenery.name = 'Scenery';
	scenery.add(buildHills());
	scenery.add(buildEnoshima());
	scenery.add(buildShipsAndBuoys());
	scenery.add(buildBreakwater());
	group.add(scenery);

	// ------------------------------------------------------------------ sea mist / haze ---------

	const mistGroup = new THREE.Group();
	mistGroup.name = 'SeaMist';

	function makeMistMat(color, opacity, additive, noiseScale, drift) {
		const mat = new THREE.MeshBasicNodeMaterial();
		mat.transparent = true;
		mat.depthWrite = false;
		mat.depthTest = true;
		mat.fog = false;
		mat.toneMapped = true;
		mat.blending = additive ? THREE.AdditiveBlending : THREE.NormalBlending;
		mat.side = THREE.DoubleSide;
		const p = uv().sub(0.5).mul(2.0);
		const fall = float(1.0).sub(smoothstep(0.30, 1.0, abs(p.x))).mul(float(1.0).sub(smoothstep(0.15, 1.0, abs(p.y))));
		const n = tslFbm2(vec2(p.x.mul(noiseScale).add(uTime.mul(drift)), p.y.mul(1.3).add(3.7)));
		const wisps = smoothstep(0.30, 0.72, n).mul(0.75).add(0.25);
		mat.colorNode = vec3(color[0], color[1], color[2]);
		mat.opacityNode = float(opacity).mul(fall).mul(wisps);
		return mat;
	}

	const mistPlanes = [];
	function addMist({ w, h, x, y, z, color, opacity, additive = false, noiseScale = 5.0, drift = 0.02, speed = 0.0, wrap = 0 }) {
		const mat = makeMistMat(color, opacity, additive, noiseScale, drift);
		const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
		m.scale.set(w, h, 1);
		m.position.set(x, y, z);
		m.renderOrder = 5;
		m.userData = { baseX: x, speed, wrap };
		mistGroup.add(m);
		mistPlanes.push(m);
		return m;
	}

	// high warm haze bands just above the horizon (additive, subtle)
	addMist({ w: 5200, h: 190, x: 60, y: 38, z: -3450, color: [0.85, 0.56, 0.36], opacity: 0.16, additive: true, noiseScale: 3.0, drift: 0.004 });
	addMist({ w: 4200, h: 120, x: 240, y: 26, z: -2900, color: [0.80, 0.50, 0.30], opacity: 0.12, additive: true, noiseScale: 3.5, drift: 0.006 });
	addMist({ w: 3600, h: 70, x: -420, y: 18, z: -2700, color: [0.55, 0.52, 0.62], opacity: 0.14, additive: false, noiseScale: 3.0, drift: 0.006 });
	// low mist banks hovering over the water (normal blending, drifting sideways)
	addMist({ w: 760, h: 22, x: -420, y: 6, z: -560, color: [0.82, 0.66, 0.60], opacity: 0.11, additive: false, noiseScale: 4.0, drift: 0.03, speed: 1.6, wrap: 900 });
	addMist({ w: 620, h: 17, x: 360, y: 5, z: -470, color: [0.92, 0.70, 0.52], opacity: 0.10, additive: false, noiseScale: 4.5, drift: 0.03, speed: -1.2, wrap: 800 });
	addMist({ w: 900, h: 26, x: -120, y: 8, z: -980, color: [0.84, 0.68, 0.62], opacity: 0.12, additive: false, noiseScale: 3.5, drift: 0.02, speed: 1.0, wrap: 1100 });
	addMist({ w: 540, h: 14, x: -210, y: 4, z: -330, color: [0.80, 0.68, 0.66], opacity: 0.09, additive: false, noiseScale: 5.0, drift: 0.04, speed: 0.9, wrap: 620 });
	group.add(mistGroup);

	// all environment visuals on LAYER.ENV (VXGI ignores them)
	setLayerRecursive(group, LAYER.ENV);
	sky.isSkyMesh = true;

	// ------------------------------------------------------------------ fog + HDR env -----------

	const fogColor = new THREE.Color(FOG_COLOR_HEX);
	scene.fog = new THREE.FogExp2(fogColor.getHex(), FOG_DENSITY);

	const envTex = buildEnvTexture(1024, 512);
	scene.environment = envTex;
	scene.environmentIntensity = ENV_INTENSITY;

	// ------------------------------------------------------------------ lights -------------------

	const sunColor = new THREE.Color(SUN_COLOR_HEX);
	const sunIntensity = SUN_INTENSITY;
	const sunLight = new THREE.DirectionalLight(sunColor.getHex(), sunIntensity);
	sunLight.name = 'SunLight';
	const sunTarget = new THREE.Vector3(0, 2, -6);
	sunLight.position.copy(SUN_DIR).multiplyScalar(160).add(sunTarget);
	sunLight.target.position.copy(sunTarget);
	sunLight.castShadow = true;
	sunLight.shadow.mapSize.set(4096, 4096);
	sunLight.shadow.bias = -0.0004;
	sunLight.shadow.normalBias = 0.035;
	sunLight.shadow.camera.near = 20;
	sunLight.shadow.camera.far = 320;

	// Fit the orthographic shadow frustum around the contract region x in [-45,45], z in [-28,52], y in [0,24]
	// expressed in light space, so the full detail area receives shadows.
	{
		const fwd = SUN_DIR.clone().negate(); // light view direction
		const right = new THREE.Vector3().crossVectors(fwd, new THREE.Vector3(0, 1, 0)).normalize();
		const up = new THREE.Vector3().crossVectors(right, fwd).normalize();
		let minR = Infinity, maxR = -Infinity, minU = Infinity, maxU = -Infinity;
		const p = new THREE.Vector3();
		for (const x of [-45, 45]) for (const y of [0, 24]) for (const z of [-28, 52]) {
			p.set(x, y, z).sub(sunTarget);
			const r = p.dot(right), u = p.dot(up);
			minR = Math.min(minR, r); maxR = Math.max(maxR, r);
			minU = Math.min(minU, u); maxU = Math.max(maxU, u);
		}
		const pad = 2;
		sunLight.shadow.camera.left = Math.floor(minR - pad);
		sunLight.shadow.camera.right = Math.ceil(maxR + pad);
		sunLight.shadow.camera.top = Math.ceil(maxU + pad);
		sunLight.shadow.camera.bottom = Math.floor(minU - pad);
		sunLight.shadow.camera.updateProjectionMatrix();
	}
	scene.add(sunLight);
	scene.add(sunLight.target);

	const hemiLight = new THREE.HemisphereLight(HEMI_SKY_HEX, HEMI_GROUND_HEX, HEMI_INTENSITY);
	hemiLight.name = 'SkyFill';
	hemiLight.position.set(0, 30, 0);
	scene.add(hemiLight);

	scene.add(group);

	// ------------------------------------------------------------------ update / quality ---------

	const _camPos = new THREE.Vector3();
	const _camQuat = new THREE.Quaternion();

	function update(t, dt, camera) {
		uTime.value = t;
		if (camera) {
			camera.getWorldPosition(_camPos);
			camera.getWorldQuaternion(_camQuat);
		} else {
			_camPos.set(0, 7.6, 24);
		}
		sky.position.copy(_camPos);
		// billboard mist planes and drift the low banks
		for (let i = 0; i < mistPlanes.length; i++) {
			const m = mistPlanes[i];
			const d = m.userData;
			if (d.speed !== 0 && dt > 0) {
				d.baseX += d.speed * dt;
				if (d.wrap > 0) {
					if (d.baseX > d.wrap) d.baseX = -d.wrap;
					if (d.baseX < -d.wrap) d.baseX = d.wrap;
				}
			}
			m.position.x = d.baseX;
			m.quaternion.copy(_camQuat);
		}
	}

	function setQuality(q) {
		const lvl = typeof q === 'number' ? Math.round(q) : (q === 'high' ? 2 : q === 'medium' ? 1 : q === 'low' ? 0 : 2);
		uCloudAmt.value = lvl >= 2 ? 1.0 : (lvl === 1 ? 0.8 : 0.0);
		mistGroup.visible = lvl >= 1;
		scenery.visible = true;
	}

	return {
		update,
		sunDir: SUN_DIR.clone(),
		sunLight,
		sunColor,
		sunIntensity,
		fogColor,
		fogDensity: FOG_DENSITY,
		exposureBias: EXPOSURE,
		sky,
		ocean,
		group,
		setQuality,
		// extras (not required by the contract, handy for tuning)
		hemiLight,
		environment: envTex,
		scenery,
		mistGroup,
		uniforms: { uTime, uCloudAmt, uChop, uSunDir }
	};
}
