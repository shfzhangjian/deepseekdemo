// Shared spatial contract for the Kamakurakokomae No.1 crossing scene.
// Axes: +X = west (right when looking out to sea), -X = east, +Z = inland (uphill), -Z = Sagami Bay (south).
// Units are metres. Sea level is y = 0.

export const WORLD = {
  railTopY: 3.50,
  deckY: 3.42,
  ballastY: 3.22,
  trackZ: 0.0,
  gauge: 1.067,
  railHalfSpanX: 130,

  // Slope street (inland, uphill)
  slopeStartZ: 3.0,
  slopeEndZ: 48.0,
  slopeGradient: 0.13,
  roadHalfWidth: 3.1,
  crossingHalfWidth: 3.35,

  // Short ramp down from the crossing to Route 134
  rampEndZ: -8.6,

  // National Route 134
  routeY: 2.25,
  routeCenterZ: -13.8,
  routeNearZ: -8.6,
  routeFarZ: -19.0,
  routeHalfWidth: 5.2,
  inlandSidewalkZ: -7.45,

  // Sea-side sidewalk, parapet, beach
  sidewalkFarZ: -20.6,
  sidewalkY: 2.40,
  seawallZ: -21.0,
  beachStartZ: -21.4,
  beachY: 0.70,
  waterlineZ: -58.0,
  waterY: 0.0,

  detailMinX: -65,
  detailMaxX: 65,

  // Beach access stairs on the sea-side promenade (a gap in the guard rail)
  stairsMinX: 12.2,
  stairsMaxX: 16.0
};

export const SUN = (() => {
  const az = (24.0 * Math.PI) / 180;   // west of south
  const el = (9.5 * Math.PI) / 180;    // low golden-hour sun
  const x = Math.sin(az) * Math.cos(el);
  const z = -Math.cos(az) * Math.cos(el);
  const y = Math.sin(el);
  return { x, y, z, dir: [x, y, z], azimuthDeg: 24, elevationDeg: 9.5 };
})();

export const ENOSHIMA = { x: 335, z: -610, azimuthDeg: 28.8 };

export const LAYER = { STATIC: 0, DYNAMIC: 1, ENV: 2 };

export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
export const lerp = (a, b, t) => a + (b - a) * t;
export const smoothstep = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

/** Road surface height on the slope street at inland coordinate z. */
export function slopeY(z) {
  return WORLD.deckY + Math.max(0, z - WORLD.slopeStartZ) * WORLD.slopeGradient;
}

/** Ramp surface height between Route 134 and the crossing. */
export function rampY(z) {
  const t = clamp((z - WORLD.rampEndZ) / (-3.0 - WORLD.rampEndZ), 0, 1);
  return lerp(WORLD.routeY, WORLD.deckY, t);
}

/** Dry beach height (before animated swash). */
export function beachY(z) {
  const t = clamp((z - WORLD.waterlineZ) / (WORLD.beachStartZ - 4 - WORLD.waterlineZ), 0, 1);
  return lerp(0.03, WORLD.beachY, Math.pow(t, 0.85));
}

/** Ground height used by the first-person walker for a given x/z. */
export function groundHeightAt(x, z) {
  if (z >= WORLD.slopeStartZ) return slopeY(z);
  if (z >= -3.0) return WORLD.deckY;
  if (z >= WORLD.rampEndZ) return rampY(z);
  if (z >= WORLD.routeFarZ) return WORLD.routeY;
  if (z >= WORLD.sidewalkFarZ) {
    // 15 cm curb up onto the sea-side promenade
    const t = clamp((WORLD.routeFarZ - z) / 0.25, 0, 1);
    return lerp(WORLD.routeY, WORLD.sidewalkY, t);
  }
  if (x >= WORLD.stairsMinX && x <= WORLD.stairsMaxX) {
    const t = clamp((WORLD.sidewalkFarZ - z) / 2.6, 0, 1);
    return lerp(WORLD.sidewalkY, beachY(-23.6), t * t * (3 - 2 * t));
  }
  if (z <= WORLD.beachStartZ && z >= WORLD.waterlineZ - 2) return beachY(z);
  return WORLD.sidewalkY;
}

/** Whether the player may stand at x/z. Keeps the walk inside plausible walkable surfaces. */
export function isWalkable(x, z) {
  if (z > WORLD.slopeStartZ) return Math.abs(x) <= 2.95 && z <= 47.2;
  if (z > -3.0) return Math.abs(x) <= 3.2;
  if (z > WORLD.rampEndZ) return Math.abs(x) <= 2.95;
  if (z > WORLD.routeFarZ) return Math.abs(x) <= 58;
  if (z > WORLD.sidewalkFarZ) return Math.abs(x) <= 58;
  if (x >= WORLD.stairsMinX && x <= WORLD.stairsMaxX && z >= -23.8) return true;
  if (z <= -21.35 && z >= -54.5) return Math.abs(x) <= 43;
  return false;
}

/** Recursively assign a render layer. Layers do not inherit in three.js. */
export function setLayerRecursive(object, layer) {
  object.layers.set(layer);
  for (const child of object.children) setLayerRecursive(child, layer);
}

export function markShadows(object, cast = true, receive = true) {
  object.traverse((o) => {
    if (o.isMesh) {
      o.castShadow = cast;
      o.receiveShadow = receive;
    }
  });
  return object;
}

export const PALETTE = {
  enodenGreen: 0x1f6b4f,
  enodenDeepGreen: 0x164f3b,
  enodenCream: 0xf0e2bd,
  enodenStripe: 0xd9cba2,
  warningYellow: 0xf2b21b,
  warningBlack: 0x171614,
  signalRed: 0xff2410,
  skyZenith: 0x3b6ea8,
  fogWarm: 0xe7c4a1
};
