// HDR rendering pipeline: WebGPURenderer + VXGI (voxel cone traced indirect diffuse + AO)
// + HDR bloom + lens distortion / chromatic aberration + ACES + film grain + auto exposure.
import * as THREE from 'three';
import {
  pass, mrt, normalView, velocity, vec2, vec3, vec4, float, uniform, screenUV, screenCoordinate,
  builtinGIContext, renderOutput, packNormalToRGB, unpackRGBToNormal, sample, hash, floor,
  smoothstep, mix, dot, length, saturate
} from 'three/tsl';
import { vxgi } from 'three/addons/lighting/vxgi/VXGINode.js';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';

const METER_POINTS = [
  // [u, v, weight] — centre weighted, roughly matching the classic composition
  [0.50, 0.42, 3.0], [0.50, 0.62, 2.0],
  [0.30, 0.35, 2.0], [0.70, 0.35, 2.0], [0.30, 0.62, 1.5], [0.70, 0.62, 1.5],
  [0.14, 0.22, 1.0], [0.86, 0.22, 0.55], [0.14, 0.78, 1.0], [0.86, 0.78, 1.0],
  [0.50, 0.16, 0.45], [0.50, 0.86, 1.0]
];

function halfToFloat(h) {
  const s = (h & 0x8000) >> 15;
  const e = (h & 0x7c00) >> 10;
  const f = h & 0x03ff;
  if (e === 0) return (s ? -1 : 1) * Math.pow(2, -14) * (f / 1024);
  if (e === 0x1f) return f ? NaN : (s ? -Infinity : Infinity);
  return (s ? -1 : 1) * Math.pow(2, e - 15) * (1 + f / 1024);
}

export async function createRenderEngine({ canvas, scene, camera, quality = 'high' }) {
  const renderer = new THREE.WebGPURenderer({
    canvas,
    antialias: false,
    alpha: false,
    powerPreference: 'high-performance',
    forceWebGL: false
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, quality === 'ultra' ? 2 : 1.5));
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.setClearColor(0x0b1420, 1);

  await renderer.init();

  const backendName = renderer.backend && renderer.backend.isWebGPUBackend ? 'WebGPU' : 'WebGL2';
  const isWebGPU = backendName === 'WebGPU';

  // ---------------------------------------------------------------------------
  // Pipeline
  // ---------------------------------------------------------------------------
  const renderPipeline = new THREE.RenderPipeline(renderer);

  let giPass = null;
  let prePass = null;
  let scenePass = null;
  let vxgiEnabled = false;

  const config = {
    samples: 4,
    storeMultisampledColorBuffer: false,
    storeMultisampledDepthBuffer: false,
    storeMultisampledStencilBuffer: false,
    resolveColorBuffer: true,
    resolveDepthBuffer: false,
    resolveStencilBuffer: false
  };

  if (isWebGPU) {
    // VXGI pre-pass: view-space normals + velocity for temporal filtering.
    prePass = pass(scene, camera);
    prePass.name = 'VXGI.PrePass';
    prePass.transparent = false;
    prePass.setMRT(mrt({
      output: packNormalToRGB(normalView),
      velocity: velocity
    }));

    const prePassNormal = sample((uv) => unpackRGBToNormal(prePass.getTextureNode().sample(uv)));
    const prePassDepth = prePass.getTextureNode('depth');
    const prePassVelocity = prePass.getTextureNode('velocity');

    const resolution = quality === 'ultra' ? 224 : quality === 'high' ? 176 : 128;
    giPass = vxgi(prePassDepth, prePassNormal, scene, camera, resolution);
    // Only static geometry (layer 0) is voxelised. Dynamic objects and sky/sea are excluded.
    giPass.volume.layers.set(0);
    giPass.volume.bounds.set(new THREE.Vector3(-33, 0.4, -26), new THREE.Vector3(33, 19, 53));
    giPass.volume.bounces = 1;
    giPass.volume.maxDistance.value = 34;
    giPass.volume.stepScale.value = 0.55;
    giPass.volume.shadowConeAngle.value = 10;
    giPass.volume.bounceConeAngle.value = 58;
    giPass.coneCount.value = quality === 'low' ? 2 : 4;
    giPass.coneAngle.value = 34;
    giPass.giIntensity.value = 1.05;
    giPass.aoIntensity.value = 1.0;
    giPass.aoMinVisibility.value = 0.14;
    giPass.aoDistance.value = 1.6;
    giPass.normalOffset.value = 1.6;
    giPass.useTemporalFiltering = true;

    scenePass = pass(scene, camera, config);
    scenePass.name = 'Beauty';
    const ao = giPass.getAONode();
    const gi = giPass.getGINode();
    scenePass.contextNode = builtinGIContext(ao.sample(screenUV).r, gi.sample(screenUV).rgb);
    vxgiEnabled = true;
  } else {
    scenePass = pass(scene, camera, config);
    scenePass.name = 'Beauty';
  }

  const sceneColor = scenePass.getTextureNode('output');

  // ---------------------------------------------------------------------------
  // Post-processing chain (TSL)
  // ---------------------------------------------------------------------------
  const uTime = uniform(0);
  const uAspect = uniform(camera.aspect || 16 / 9);
  const uDistortK1 = uniform(0.052);
  const uDistortK2 = uniform(0.016);
  const uChroma = uniform(0.0026);
  const uGrain = uniform(0.032);
  const uVignette = uniform(0.42);
  const uSaturation = uniform(1.07);
  const uBloomStrength = uniform(0.30);
  const uLensZoom = uniform(1.012);

  const bloomPass = bloom(sceneColor, 0.3, 0.62, 1.05);
  bloomPass.strength = uBloomStrength;

  // Barrel distortion + lateral chromatic aberration in linear HDR before tonemapping.
  const centered = screenUV.sub(0.5);
  const centeredAspect = vec2(centered.x.mul(uAspect), centered.y);
  const r2 = dot(centeredAspect, centeredAspect);
  const rMax = uAspect.mul(uAspect).add(1.0).mul(0.25);
  const rMax2 = rMax.mul(rMax);
  const warpFactor = float(1.0).add(r2.mul(uDistortK1)).add(r2.mul(r2).mul(uDistortK2))
    .div(float(1.0).add(rMax.mul(uDistortK1)).add(rMax2.mul(uDistortK2)));
  const uvWarped = centered.mul(warpFactor).div(uLensZoom).add(0.5);
  const radial = centered.mul(r2).mul(uChroma);
  const uvR = uvWarped.add(radial);
  const uvB = uvWarped.sub(radial);

  const sR = sceneColor.sample(uvR);
  const sG = sceneColor.sample(uvWarped);
  const sB = sceneColor.sample(uvB);
  const hdrScene = vec3(sR.r, sG.g, sB.b);
  const hdrWithBloom = hdrScene.add(bloomPass.rgb.mul(uBloomStrength));

  // ACES filmic tone mapping + sRGB encoding via Three's output transform.
  const display = renderOutput(vec4(hdrWithBloom, 1.0));
  const dispRgb = display.rgb;

  // Display-space finishing: gentle saturation, warm highlights / cool shadows, vignette, film grain.
  const luma = dot(dispRgb, vec3(0.2126, 0.7152, 0.0722));
  const graded = mix(vec3(luma, luma, luma), dispRgb, uSaturation);
  const warm = vec3(1.025, 1.0, 0.965);
  const cool = vec3(0.965, 0.995, 1.035);
  const tint = mix(cool, warm, smoothstep(0.15, 0.85, luma));
  const tinted = graded.mul(tint);

  const vigR = length(centered.mul(vec2(1.0, 0.86))).mul(1.45);
  const vigMask = mix(float(1.0).sub(uVignette), float(1.0), smoothstep(0.18, 0.72, vigR).oneMinus());

  // 24 fps grain pattern so it reads like film, not per-frame white noise.
  const grainFrame = floor(uTime.mul(24.0));
  const grainSeed = screenCoordinate.x.add(screenCoordinate.y.mul(4096.0)).add(grainFrame.mul(71.37));
  const grainNoise = hash(grainSeed).sub(0.5).mul(2.0);
  const grainAmp = uGrain.mul(mix(float(1.0), float(0.45), smoothstep(0.2, 0.9, luma)));
  const finalRgb = tinted.mul(vigMask).add(vec3(grainNoise.mul(grainAmp)));

  renderPipeline.outputNode = vec4(saturate(finalRgb), 1.0);
  renderPipeline.outputColorTransform = false;

  // ---------------------------------------------------------------------------
  // Auto exposure (HDR metering read back from the beauty pass)
  // ---------------------------------------------------------------------------
  let realClock = 0;
  const exposure = {
    enabled: true,
    bias: 1.0,
    key: 0.185,
    value: 1.0,
    target: 1.0,
    avgLum: 0.2,
    min: 0.45,
    max: 2.0,
    lastMeter: -1,
    interval: 0.18,
    inFlight: false,
    manual: 1.0,
    tauUp: 1.15,
    tauDown: 0.55,
    metered: false
  };

  function decodeLum(data) {
    // RGBA16F little-endian half floats returned by WebGPU readback.
    const r = halfToFloat(data[0]);
    const g = halfToFloat(data[1]);
    const b = halfToFloat(data[2]);
    if (!Number.isFinite(r + g + b)) return null;
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }

  async function runMeter() {
    if (!exposure.enabled || exposure.inFlight || !scenePass) return;
    const rt = scenePass.renderTarget;
    if (!rt || !rt.textures || !rt.textures.length) return;
    exposure.inFlight = true;
    try {
      const w = rt.width;
      const h = rt.height;
      const jobs = METER_POINTS.map(([u, v]) => {
        const x = Math.min(w - 1, Math.max(0, Math.floor(u * w)));
        const y = Math.min(h - 1, Math.max(0, Math.floor(v * h)));
        return renderer.readRenderTargetPixelsAsync(rt, x, y, 1, 1, 0).catch(() => null);
      });
      const results = await Promise.all(jobs);
      let wsum = 0;
      let lsum = 0;
      for (let i = 0; i < results.length; i++) {
        const px = results[i];
        if (!px || px.length < 4) continue;
        const lum = decodeLum(px);
        if (lum === null) continue;
        // Clamp extremes: sun disc / specular glints shouldn't drive the whole exposure.
        const clamped = Math.min(24, Math.max(0.008, lum));
        lsum += Math.log(clamped + 1e-4) * METER_POINTS[i][2];
        wsum += METER_POINTS[i][2];
      }
      if (wsum > 0) {
        const avg = Math.exp(lsum / wsum);
        exposure.avgLum = avg;
        exposure.metered = true;
        const target = Math.min(exposure.max, Math.max(exposure.min, exposure.key / Math.max(0.01, avg)));
        exposure.target = target;
        exposure.value += (target - exposure.value) * 0.55;
      }
    } catch (err) {
      // Metering is non-critical; fail silently to manual exposure.
      exposure.metered = false;
    } finally {
      exposure.inFlight = false;
    }
  }

  function applyExposure(dt) {
    if (exposure.enabled) {
      const goingUp = exposure.target > exposure.value;
      const tau = goingUp ? exposure.tauUp : exposure.tauDown;
      const k = 1 - Math.exp(-Math.max(0, dt) / tau);
      exposure.value += (exposure.target - exposure.value) * k;
    } else {
      exposure.value = exposure.manual;
    }
    renderer.toneMappingExposure = Math.max(0.02, exposure.value * exposure.bias);
  }

  // ---------------------------------------------------------------------------
  // Public API
  // ---------------------------------------------------------------------------
  const engine = {
    renderer,
    renderPipeline,
    backendName,
    isWebGPU,
    vxgiEnabled,
    scenePass,
    prePass,
    giPass,
    bloomPass,
    exposure,
    uniforms: {
      time: uTime, aspect: uAspect, distortionK1: uDistortK1, distortionK2: uDistortK2,
      chroma: uChroma, grain: uGrain, vignette: uVignette, saturation: uSaturation,
      bloom: uBloomStrength, lensZoom: uLensZoom
    },
    stats: { fps: 60, frameMs: 16.7, frames: 0 },

    setSize(width, height) {
      renderer.setSize(width, height, false);
      if (camera.isPerspectiveCamera) {
        camera.aspect = width / height;
        camera.updateProjectionMatrix();
      }
      uAspect.value = width / height;
    },

    setVXGI(enabled) {
      if (!giPass) return false;
      giPass.debug.value = enabled ? 0 : 3; // 3 = direct lighting only debug mode (see VXGINode)
      return true;
    },

    setVXGIQuality(resolution, cones = 4) {
      if (!giPass) return;
      giPass.volume.resolution = Math.min(256, Math.max(64, resolution));
      giPass.volume.needsUpdate = true;
      giPass.coneCount.value = cones;
    },

    setAutoExposure(enabled) {
      exposure.enabled = !!enabled;
      if (enabled) exposure.target = exposure.value;
    },

    setExposureBias(v) {
      exposure.bias = v;
    },

    setManualExposure(v) {
      exposure.enabled = false;
      exposure.manual = v;
      exposure.value = v;
    },

    setMeteringKey(v) {
      exposure.key = v;
    },

    resetExposure(v = 1.0) {
      exposure.value = v;
      exposure.target = v;
      exposure.bias = 1.0;
    },

    render(t, dt) {
      realClock += Math.min(0.1, Math.max(0, dt || 0.016));
      uTime.value = t;
      applyExposure(dt);
      renderPipeline.render();

      // Schedule metering after the beauty pass has rendered this frame.
      // Uses a wall-clock accumulator so exposure still settles while simulation time is frozen.
      if (exposure.enabled && (exposure.lastMeter < 0 || realClock - exposure.lastMeter > exposure.interval)) {
        exposure.lastMeter = realClock;
        runMeter();
      }
    },

    dispose() {
      renderPipeline.dispose?.();
      renderer.dispose?.();
    }
  };

  return engine;
}
