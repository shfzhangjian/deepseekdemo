// Kamakurakokomae No.1 Crossing — first-person golden-hour walk.
// Lead integration: loading, player controller (GoPro-like head bob), HUD, audio, debug API.
import * as THREE from 'three';
import {
  WORLD, SUN, LAYER, slopeY, rampY, beachY, groundHeightAt, isWalkable, clamp, lerp, smoothstep
} from './config.js';
import { createTextureLibrary } from './textures.js';
import { createEnvironment } from './environment.js';
import { createWorld } from './world.js';
import { createProps } from './props.js';
import { createRenderEngine } from './render.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const IS_TOUCH = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;

const canvas = $('scene');
const curtain = $('curtain');
const curtainLead = $('curtainLead');
const curtainEnter = $('curtainEnter');
const curtainProgress = $('curtainProgress');
const progressBar = $('progressBar');
const progressSteps = Array.from(document.querySelectorAll('#progressSteps li'));
const startBtn = $('startBtn');
const hud = $('hud');
const toastEl = $('toast');
const fatalEl = $('fatal');
const hudCrossing = $('hudCrossing');
const hudTrain = $('hudTrain');
const hudExposure = $('hudExposure');
const hudRender = $('hudRender');
const compassNeedle = $('compassNeedle');
const pausedHint = $('pausedHint');

const tick = () => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));

function setProgress(step, pct, lead) {
  if (progressBar) progressBar.style.width = `${pct}%`;
  progressSteps.forEach((li, i) => {
    li.classList.toggle('is-active', i === step);
    li.classList.toggle('is-done', i < step);
  });
  if (lead && curtainLead) curtainLead.textContent = lead;
}

// ---------------------------------------------------------------------------
// View presets — real eye-level positions on the walkable surfaces
// ---------------------------------------------------------------------------
const VIEW_ORDER = ['classic', 'crossing', 'signal', 'seaside', 'beach', 'overview'];
const VIEWS = {
  classic: { x: 0.32, z: 24.4, eye: 1.66, look: [2.0, 3.65, -28.0], label: '坂上 · 经典机位' },
  crossing: { x: 0.72, z: 8.15, eye: 1.64, look: [0.15, 3.8, -6.5], label: '道口近景' },
  signal: { x: 2.2, z: 6.55, eye: 1.64, look: [4.35, 4.72, 3.15], label: '警报机与栏杆' },
  seaside: { x: 4.7, z: -19.55, eye: 1.64, look: [0.1, 4.15, 2.2], label: '海侧回望道口' },
  beach: { x: 13.5, z: -34.5, eye: 1.64, look: [26.0, 1.4, -200.0], label: '七里滨沙滩 · 远眺江之岛' },
  overview: { x: 2.0, z: 39.5, eye: 1.66, look: [1.1, 3.9, -30.0], label: '坡顶远眺' }
};

function poseFromLook(x, z, eye, look) {
  const gy = groundHeightAt(x, z);
  const camY = gy + eye;
  const dx = look[0] - x;
  const dy = look[1] - camY;
  const dz = look[2] - z;
  return {
    x, z, camY,
    yaw: Math.atan2(-dx, -dz),
    pitch: clamp(Math.atan2(dy, Math.hypot(dx, dz)), -1.1, 1.05)
  };
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
let rendererEngine = null;
let scene = null;
let camera = null;
let env = null;
let world = null;
let props = null;
let textures = null;
let started = false;
let ready = false;
let timeScale = 1.0;
let simTime = 0;
let lastFrame = performance.now();
let frames = 0;
let fpsAccum = 0;
let fps = 0;
let frameMs = 16.7;
let audio = null;

const player = {
  x: 0, z: 0, camY: 0, yaw: 0, pitch: 0,
  vx: 0, vz: 0, baseY: 0, eye: 1.66, eyeNow: 1.66,
  bobPhase: 0, bobAmp: 0, turnRoll: 0, prevYaw: 0, lookDx: 0, lookDy: 0,
  crouch: false, walkSpeed: 2.35, runSpeed: 4.65, sensitivity: 0.00215,
  fov: 67, baseFov: 67, speedNow: 0, moving: 0, stepCount: 0,
  touchMove: { active: false, id: -1, sx: 0, sy: 0, x: 0, y: 0 },
  touchLook: { active: false, id: -1, px: 0, py: 0 }
};

const keys = new Set();

function applyPose(pose) {
  player.x = pose.x;
  player.z = pose.z;
  player.yaw = pose.yaw;
  player.pitch = pose.pitch;
  player.prevYaw = pose.yaw;
  player.vx = 0; player.vz = 0;
  player.baseY = groundHeightAt(pose.x, pose.z) + player.eye;
  player.camY = player.baseY;
  player.bobPhase = 0; player.bobAmp = 0; player.turnRoll = 0;
  player.eyeNow = player.eye;
  updateCamera(0, 0, true);
}

function setView(name, announce = true) {
  const v = VIEWS[name];
  if (!v) return false;
  applyPose(poseFromLook(v.x, v.z, v.eye, v.look));
  if (announce) toast(v.label);
  return true;
}

// ---------------------------------------------------------------------------
// Toast
// ---------------------------------------------------------------------------
let toastTimer = 0;
function toast(text, ms = 1900) {
  if (!toastEl) return;
  toastEl.textContent = text;
  toastEl.classList.add('is-show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('is-show'), ms);
}

// ---------------------------------------------------------------------------
// Adaptive quality — keep the walk playable on integrated GPUs by stepping
// VXGI resolution / cone count, shadow resolution and render scale down.
// ---------------------------------------------------------------------------
const QUALITY_TIERS = [
  { name: 'high', vxgiRes: 176, cones: 4, shadow: 4096, pr: 1.5 },
  { name: 'medium', vxgiRes: 128, cones: 3, shadow: 2048, pr: 1.25 },
  { name: 'low', vxgiRes: 96, cones: 2, shadow: 1024, pr: 1.0 },
  { name: 'minimal', vxgiRes: 80, cones: 1, shadow: 1024, pr: 0.8 }
];
let qualityTier = 0;
let qualityLocked = false;
let slowFor = 0;
let fastFor = 0;

function applyQualityTier(i) {
  if (!rendererEngine) return;
  qualityTier = clamp(i, 0, QUALITY_TIERS.length - 1);
  const q = QUALITY_TIERS[qualityTier];
  if (rendererEngine.vxgiEnabled) rendererEngine.setVXGIQuality(q.vxgiRes, q.cones);
  const sun = env && env.sunLight;
  if (sun && sun.shadow && sun.shadow.mapSize.x !== q.shadow) {
    sun.shadow.mapSize.set(q.shadow, q.shadow);
    if (sun.shadow.map) { sun.shadow.map.dispose(); sun.shadow.map = null; }
    sun.shadow.needsUpdate = true;
  }
  const basePr = Math.min(window.devicePixelRatio || 1, 1.5);
  rendererEngine.renderer.setPixelRatio(Math.min(basePr, q.pr));
  rendererEngine.setSize(window.innerWidth, window.innerHeight);
}

function updateAdaptiveQuality(realDt) {
  if (qualityLocked || !rendererEngine || !started || !rendererEngine.vxgiEnabled) return;
  if (realDt <= 0) return;
  if (fps > 0 && fps < 26) { slowFor += realDt; fastFor = 0; }
  else { slowFor = Math.max(0, slowFor - realDt * 0.5); if (fps > 50) fastFor += realDt; else fastFor = 0; }
  if (slowFor > 2.2 && qualityTier < QUALITY_TIERS.length - 1) {
    applyQualityTier(qualityTier + 1);
    slowFor = 0; fastFor = 0;
  }
}

// ---------------------------------------------------------------------------
// Audio — synthesized surf + crossing bell (lazy, gated by user gesture)
// ---------------------------------------------------------------------------
function initAudio() {
  if (audio || IS_TOUCH) return;
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = new AC();
    const master = ctx.createGain();
    master.gain.value = 0.0;
    master.connect(ctx.destination);

    // Surf: filtered noise with slow swell
    const len = ctx.sampleRate * 3;
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1;
      last = last * 0.985 + white * 0.015;
      data[i] = last * 3.2 + white * 0.12;
    }
    const surf = ctx.createBufferSource();
    surf.buffer = buf; surf.loop = true;
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 620; lp.Q.value = 0.4;
    const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 90;
    const surfGain = ctx.createGain(); surfGain.gain.value = 0.22;
    const lfo = ctx.createOscillator(); lfo.frequency.value = 0.12;
    const lfoGain = ctx.createGain(); lfoGain.gain.value = 0.12;
    lfo.connect(lfoGain); lfoGain.connect(surfGain.gain);
    surf.connect(hp); hp.connect(lp); lp.connect(surfGain); surfGain.connect(master);
    surf.start(); lfo.start();

    // Crossing bell: metallic two-tone clapper
    const bellGain = ctx.createGain(); bellGain.gain.value = 0.0;
    const bellBP = ctx.createBiquadFilter(); bellBP.type = 'bandpass'; bellBP.frequency.value = 1150; bellBP.Q.value = 2.2;
    bellBP.connect(bellGain); bellGain.connect(master);
    const o1 = ctx.createOscillator(); o1.type = 'square'; o1.frequency.value = 740;
    const o2 = ctx.createOscillator(); o2.type = 'sine'; o2.frequency.value = 1480;
    const g1 = ctx.createGain(); g1.gain.value = 0.3;
    const g2 = ctx.createGain(); g2.gain.value = 0.35;
    o1.connect(g1); g1.connect(bellBP); o2.connect(g2); g2.connect(bellBP);
    o1.start(); o2.start();

    audio = { ctx, master, bellGain, bellBP, enabled: true, started: false };
  } catch (e) {
    audio = null;
  }
}

function updateAudio(t, dt) {
  if (!audio) return;
  const active = !!(props && props.crossing && props.crossing.isActive && props.crossing.isActive());
  const target = audio.enabled && started ? 0.5 : 0.0;
  audio.master.gain.setTargetAtTime(target, audio.ctx.currentTime, 0.4);
  if (!audio.started && started) {
    audio.started = true;
    if (audio.ctx.state === 'suspended') audio.ctx.resume().catch(() => {});
  }
  if (audio.enabled) {
    // kan-kan-kan: 2.1 clacks per second, alternating timbre
    const phase = (t * 2.15) % 1;
    const hit = phase < 0.42 ? Math.pow(1 - phase / 0.42, 2.6) : 0;
    const targetBell = active ? hit * 0.16 : 0;
    audio.bellGain.gain.setTargetAtTime(targetBell, audio.ctx.currentTime, 0.012);
    audio.bellBP.frequency.setTargetAtTime(1050 + 220 * (1 - hit), audio.ctx.currentTime, 0.02);
  } else {
    audio.bellGain.gain.setTargetAtTime(0, audio.ctx.currentTime, 0.03);
  }
}

// ---------------------------------------------------------------------------
// Camera / player update
// ---------------------------------------------------------------------------
const _lookTarget = new THREE.Vector3();

function updateCamera(dt, t, immediate = false) {
  const cosY = Math.cos(player.yaw), sinY = Math.sin(player.yaw);
  const rightX = cosY, rightZ = -sinY;

  const lateral = Math.sin(player.bobPhase) * 0.026 * player.bobAmp;
  const forward = Math.cos(player.bobPhase * 2) * 0.008 * player.bobAmp;
  const bobY = Math.sin(player.bobPhase * 2 + 0.35) * 0.034 * player.bobAmp + Math.sin(t * 1.25) * 0.0045;
  const pitchBob = Math.sin(player.bobPhase * 2 + 0.8) * 0.0038 * player.bobAmp;
  const yawBob = Math.sin(player.bobPhase) * 0.0045 * player.bobAmp;

  camera.position.set(
    player.x + rightX * lateral + (-sinY) * forward,
    player.camY + bobY,
    player.z + rightZ * lateral + (-cosY) * forward
  );
  camera.rotation.order = 'YXZ';
  camera.rotation.set(player.pitch + pitchBob, player.yaw + yawBob, player.turnRoll + Math.sin(player.bobPhase) * 0.006 * player.bobAmp);

  const targetFov = player.baseFov + (player.moving > 0.4 && player.speedNow > 3.3 ? 3.2 : 0) + player.bobAmp * 0.35;
  player.fov = immediate ? targetFov : lerp(player.fov, targetFov, 1 - Math.exp(-dt * 4.5));
  if (Math.abs(camera.fov - player.fov) > 0.01) {
    camera.fov = player.fov;
    camera.updateProjectionMatrix();
  }
  camera.updateMatrixWorld();
}

function updatePlayer(dt, t) {
  if (dt <= 0) {
    updateCamera(0, t, true);
    return;
  }
  // Input
  let f = 0, s = 0;
  if (keys.has('KeyW') || keys.has('ArrowUp')) f += 1;
  if (keys.has('KeyS') || keys.has('ArrowDown')) f -= 1;
  if (keys.has('KeyD') || keys.has('ArrowRight')) s += 1;
  if (keys.has('KeyA') || keys.has('ArrowLeft')) s -= 1;
  if (player.touchMove.active) {
    f += -player.touchMove.y;
    s += player.touchMove.x;
  }
  const mag = Math.hypot(f, s);
  if (mag > 1) { f /= mag; s /= mag; }

  const running = (keys.has('ShiftLeft') || keys.has('ShiftRight')) && !player.crouch;
  const maxSpeed = player.crouch ? 1.25 : running ? player.runSpeed : player.walkSpeed;

  const sinY = Math.sin(player.yaw), cosY = Math.cos(player.yaw);
  const fwdX = -sinY, fwdZ = -cosY;
  const rightX = cosY, rightZ = -sinY;
  const desiredVx = (fwdX * f + rightX * s) * maxSpeed;
  const desiredVz = (fwdZ * f + rightZ * s) * maxSpeed;

  const accel = 1 - Math.exp(-dt * (mag > 0.01 ? 9.0 : 11.0));
  player.vx += (desiredVx - player.vx) * accel;
  player.vz += (desiredVz - player.vz) * accel;
  if (Math.abs(player.vx) < 0.002) player.vx = 0;
  if (Math.abs(player.vz) < 0.002) player.vz = 0;

  // Slide along walkable boundaries.
  const nx = player.x + player.vx * dt;
  const nz = player.z + player.vz * dt;
  if (isWalkable(nx, nz)) {
    player.x = nx; player.z = nz;
  } else if (isWalkable(nx, player.z)) {
    player.x = nx; player.vz *= 0.2;
  } else if (isWalkable(player.x, nz)) {
    player.z = nz; player.vx *= 0.2;
  } else {
    player.vx *= 0.2; player.vz *= 0.2;
  }

  // Eye height / ground follow
  const targetEye = player.crouch ? 1.08 : 1.66;
  player.eye = lerp(player.eye, targetEye, 1 - Math.exp(-dt * 8));
  const targetY = groundHeightAt(player.x, player.z) + player.eye;
  const follow = 1 - Math.exp(-dt * 13);
  player.camY += (targetY - player.camY) * follow;
  // tiny footstep dip on stairs handled by smoothing

  // Head bob
  player.speedNow = Math.hypot(player.vx, player.vz);
  const movingTarget = clamp(player.speedNow / 1.6, 0, 1);
  player.moving = lerp(player.moving, movingTarget, 1 - Math.exp(-dt * 7));
  player.bobAmp = lerp(player.bobAmp, movingTarget * (running ? 1.28 : 1.0), 1 - Math.exp(-dt * 6));
  if (player.speedNow > 0.08) {
    const prev = Math.floor(player.bobPhase / Math.PI);
    player.bobPhase += dt * (player.speedNow * 2.55 + 0.35);
    const nowStep = Math.floor(player.bobPhase / Math.PI);
    if (nowStep !== prev) player.stepCount++;
  } else {
    // settle phase gently toward neutral
    player.bobPhase += dt * 0.0;
  }

  // Subtle roll into turns (from mouse / touch yaw change)
  const dYaw = player.yaw - player.prevYaw;
  player.prevYaw = player.yaw;
  const yawRate = dt > 0 ? dYaw / dt : 0;
  const targetRoll = clamp(-yawRate * 0.012, -0.035, 0.035);
  player.turnRoll = lerp(player.turnRoll, targetRoll, 1 - Math.exp(-dt * 6));

  updateCamera(dt, t);
}

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------
function look(dx, dy, scale = 1) {
  if (!started) return;
  const s = player.sensitivity * scale;
  player.yaw -= dx * s;
  player.pitch = clamp(player.pitch - dy * s, -1.15, 1.05);
  // keep yaw bounded to avoid float drift
  if (player.yaw > Math.PI * 4) player.yaw -= Math.PI * 4;
  if (player.yaw < -Math.PI * 4) player.yaw += Math.PI * 4;
}

function requestLock() {
  if (IS_TOUCH) return;
  try {
    const p = canvas.requestPointerLock && canvas.requestPointerLock();
    if (p && p.catch) p.catch(() => {});
  } catch (e) { /* ignore */ }
}

function startExperience(viewName) {
  if (!ready) return;
  started = true;
  curtain.classList.add('is-leaving');
  setTimeout(() => { curtain.hidden = true; }, 850);
  hud.hidden = false;
  document.body.classList.add('is-started');
  initAudio();
  if (viewName) setView(viewName, false);
  if (params.get('ui') === '0') hud.classList.add('is-hidden');
  requestLock();
}

canvas.addEventListener('click', () => {
  if (!started) return;
  if (!IS_TOUCH && document.pointerLockElement !== canvas) requestLock();
});
startBtn && startBtn.addEventListener('click', () => startExperience(null));
document.querySelectorAll('#quickviews button').forEach((btn) => {
  btn.addEventListener('click', () => startExperience(btn.dataset.view));
});

document.addEventListener('pointerlockchange', () => {
  const locked = document.pointerLockElement === canvas;
  document.body.classList.toggle('is-locked', locked);
});
document.addEventListener('pointerlockerror', () => {
  document.body.classList.remove('is-locked');
});

document.addEventListener('mousemove', (e) => {
  if (document.pointerLockElement === canvas) {
    look(e.movementX || 0, e.movementY || 0, 1);
  }
});

// Drag-look fallback (when pointer lock is unavailable) + touch controls.
let dragLook = { active: false, id: -1, px: 0, py: 0 };
canvas.addEventListener('pointerdown', (e) => {
  if (!started) return;
  if (e.pointerType === 'touch') {
    if (e.clientX < window.innerWidth * 0.42 && !player.touchMove.active) {
      player.touchMove = { active: true, id: e.pointerId, sx: e.clientX, sy: e.clientY, x: 0, y: 0 };
    } else if (!player.touchLook.active) {
      player.touchLook = { active: true, id: e.pointerId, px: e.clientX, py: e.clientY };
    }
  } else if (document.pointerLockElement !== canvas) {
    dragLook = { active: true, id: e.pointerId, px: e.clientX, py: e.clientY };
    canvas.setPointerCapture && canvas.setPointerCapture(e.pointerId);
  }
});
canvas.addEventListener('pointermove', (e) => {
  if (e.pointerType === 'touch') {
    if (player.touchMove.active && e.pointerId === player.touchMove.id) {
      const r = 58;
      player.touchMove.x = clamp((e.clientX - player.touchMove.sx) / r, -1, 1);
      player.touchMove.y = clamp((e.clientY - player.touchMove.sy) / r, -1, 1);
    } else if (player.touchLook.active && e.pointerId === player.touchLook.id) {
      look(e.clientX - player.touchLook.px, e.clientY - player.touchLook.py, 1.65);
      player.touchLook.px = e.clientX; player.touchLook.py = e.clientY;
    }
  } else if (dragLook.active && e.pointerId === dragLook.id) {
    look(e.clientX - dragLook.px, e.clientY - dragLook.py, 1.0);
    dragLook.px = e.clientX; dragLook.py = e.clientY;
  }
});
function endPointer(e) {
  if (e.pointerType === 'touch') {
    if (player.touchMove.active && e.pointerId === player.touchMove.id) player.touchMove = { active: false, id: -1, sx: 0, sy: 0, x: 0, y: 0 };
    if (player.touchLook.active && e.pointerId === player.touchLook.id) player.touchLook = { active: false, id: -1, px: 0, py: 0 };
  } else if (dragLook.active && e.pointerId === dragLook.id) {
    dragLook.active = false;
  }
}
canvas.addEventListener('pointerup', endPointer);
canvas.addEventListener('pointercancel', endPointer);

window.addEventListener('keydown', (e) => {
  if (e.repeat) {
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) e.preventDefault();
    return;
  }
  keys.add(e.code);
  if (!started) {
    if (e.code === 'Enter' || e.code === 'Space') {
      if (ready) { e.preventDefault(); startExperience(null); }
    }
    return;
  }
  switch (e.code) {
    case 'KeyT':
      if (props && props.crossing && props.crossing.trigger) {
        props.crossing.trigger();
        toast('江之电接近 · 道口警报启动');
      }
      break;
    case 'KeyE':
      if (rendererEngine) {
        rendererEngine.setAutoExposure(!rendererEngine.exposure.enabled);
        toast(rendererEngine.exposure.enabled ? '自动曝光 · 开启' : '自动曝光 · 关闭');
      }
      break;
    case 'KeyH':
      hud.classList.toggle('is-hidden');
      break;
    case 'KeyR':
      setView('classic');
      break;
    case 'KeyC':
      player.crouch = !player.crouch;
      toast(player.crouch ? '蹲下' : '站立');
      break;
    case 'KeyM':
      if (audio) {
        audio.enabled = !audio.enabled;
        toast(audio.enabled ? '环境音 · 开启' : '环境音 · 关闭');
      }
      break;
    case 'Digit1': setView(VIEW_ORDER[0]); break;
    case 'Digit2': setView(VIEW_ORDER[1]); break;
    case 'Digit3': setView(VIEW_ORDER[2]); break;
    case 'Digit4': setView(VIEW_ORDER[3]); break;
    case 'Digit5': setView(VIEW_ORDER[4]); break;
    case 'Digit6': setView(VIEW_ORDER[5]); break;
    default: break;
  }
});
window.addEventListener('keyup', (e) => keys.delete(e.code));
window.addEventListener('blur', () => keys.clear());

window.addEventListener('resize', () => {
  if (!rendererEngine) return;
  rendererEngine.setSize(window.innerWidth, window.innerHeight);
});

// ---------------------------------------------------------------------------
// HUD
// ---------------------------------------------------------------------------
const COMPASS_DIRS = ['S', 'SW', 'W', 'NW', 'N', 'NE', 'E', 'SE'];
let hudTimer = 0;
function updateHud(dt) {
  hudTimer += dt;
  if (hudTimer < 0.12) return;
  hudTimer = 0;

  // Compass
  const angle = ((-player.yaw % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
  compassNeedle.textContent = COMPASS_DIRS[Math.round(angle / (Math.PI / 4)) % 8];

  if (!rendererEngine) return;
  const exp = rendererEngine.exposure;
  hudExposure.textContent = `${(exp.value * exp.bias).toFixed(2)} EV · ${exp.enabled ? 'AUTO' : 'MANUAL'}`;
  hudRender.textContent = `${fps} FPS · ${rendererEngine.backendName}${rendererEngine.vxgiEnabled ? ' · VXGI' : ''}`;

  // Crossing + train status
  if (props) {
    const cs = props.crossing;
    let st = '待机';
    let cls = 'v';
    if (cs) {
      const raw = String(cs.state || '').toLowerCase();
      if (raw.includes('warn') || raw.includes('lower') || raw.includes('clos') || raw.includes('active')) {
        st = '警报中 · 禁止通行'; cls = 'v is-alert';
      } else if (raw.includes('rais') || raw.includes('open')) {
        st = '栏杆升起中'; cls = 'v is-warn';
      } else {
        st = '待机 · 栏杆升起';
      }
      if (cs.isActive && cs.isActive() && cls === 'v') { st = '警报中 · 禁止通行'; cls = 'v is-alert'; }
    }
    hudCrossing.textContent = st;
    hudCrossing.className = cls;

    let ts = '—';
    if (props.train) {
      const x = props.train.position.x;
      if (Math.abs(x) < 6.2) ts = '通过道口';
      else if (x > 6.2) ts = `接近中 · ${Math.max(0, x).toFixed(0)} m`;
      else ts = '已通过 · 驶向镰仓';
    }
    if (props.getTrainStatus) {
      const custom = props.getTrainStatus();
      if (custom) ts = custom;
    }
    hudTrain.textContent = ts;
  }
}

// ---------------------------------------------------------------------------
// Main loop
// ---------------------------------------------------------------------------
function frame(now) {
  requestAnimationFrame(frame);
  if (!rendererEngine) return;
  const realDt = Math.min(0.05, Math.max(0.0001, (now - lastFrame) / 1000));
  lastFrame = now;
  frameMs = lerp(frameMs, realDt * 1000, 0.08);
  frames++;
  fpsAccum += realDt;
  if (fpsAccum >= 0.5) {
    fps = Math.round(frames / fpsAccum);
    frames = 0; fpsAccum = 0;
    rendererEngine.stats.fps = fps;
    rendererEngine.stats.frameMs = frameMs;
  }
  updateAdaptiveQuality(realDt);

  const dt = realDt * timeScale;
  simTime += dt;

  if (started) updatePlayer(dt, simTime);
  else updateCamera(0, simTime, true);

  if (env && env.update) env.update(simTime, dt, camera);
  if (world && world.update) world.update(simTime, dt, camera);
  if (props && props.update) props.update(simTime, dt, camera);
  updateAudio(simTime, realDt);
  updateHud(realDt);

  rendererEngine.render(simTime, realDt);
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
async function boot() {
  try {
    setProgress(0, 4, '正在生成潮风侵蚀的材质纹理……');
    await tick();
    textures = createTextureLibrary();

    setProgress(1, 22, '正在构建黄金时刻的天空、相模湾与江之岛……');
    await tick();
    scene = new THREE.Scene();
    camera = new THREE.PerspectiveCamera(67, window.innerWidth / window.innerHeight, 0.08, 7000);
    camera.rotation.order = 'YXZ';
    camera.layers.enable(LAYER.STATIC);
    camera.layers.enable(LAYER.DYNAMIC);
    camera.layers.enable(LAYER.ENV);
    env = await createEnvironment(scene);

    setProgress(2, 45, '正在铺设坡道、铁轨、国道134号与七里滨海岸……');
    await tick();
    world = createWorld(scene, textures);

    setProgress(3, 68, '正在安装道口警报机、江之电2001F与接触网……');
    await tick();
    props = createProps(scene, textures);

    setProgress(4, 88, '正在点亮 VXGI 间接光与 HDR 后处理管线……');
    await tick();

    // Dynamic objects should cast real-time shadows, but are excluded from VXGI voxelisation.
    if (env && env.sunLight && env.sunLight.shadow && env.sunLight.shadow.camera) {
      env.sunLight.shadow.camera.layers.enable(LAYER.DYNAMIC);
      env.sunLight.shadow.needsUpdate = true;
    }

    rendererEngine = await createRenderEngine({ canvas, scene, camera, quality: params.get('q') || 'high' });
    if (env && typeof env.exposureBias === 'number') rendererEngine.exposure.bias = env.exposureBias;
    const qParam = params.get('q');
    if (qParam === 'ultra' || qParam === 'high' || qParam === 'medium' || qParam === 'low') {
      qualityLocked = true;
      if (qParam !== 'ultra' && qParam !== 'high') applyQualityTier(QUALITY_TIERS.findIndex((t) => t.name === qParam));
    }
    window.addEventListener('resize', () => rendererEngine && rendererEngine.setSize(window.innerWidth, window.innerHeight));
    rendererEngine.setSize(window.innerWidth, window.innerHeight);

    // Start pose
    applyPose(poseFromLook(VIEWS.classic.x, VIEWS.classic.z, VIEWS.classic.eye, VIEWS.classic.look));

    ready = true;
    setProgress(5, 100, '准备就绪。沿着坡道走向相模湾的黄金时刻。');
    progressSteps.forEach((li) => li.classList.add('is-done'));
    curtainEnter.hidden = false;
    curtainProgress.style.opacity = '0.55';
    $('curtainTech').textContent = `Three.js r${THREE.REVISION} · ${rendererEngine.backendName}${rendererEngine.vxgiEnabled ? ' · VXGI 1-bounce HDR GI' : ' · WebGL2 fallback'} · TSL Post`;

    // Debug / automation API
    window.__app = {
      THREE, scene, camera, player, env, world, props, textures,
      get engine() { return rendererEngine; },
      get ready() { return ready; },
      views: VIEWS,
      setView(name) { setView(name, false); },
      teleport(x, z, lookAt, eye = 1.66) {
        if (lookAt) applyPose(poseFromLook(x, z, eye, lookAt));
        else applyPose({ ...poseFromLook(x, z, eye, [x, groundHeightAt(x, z) + 3, z - 10]) });
      },
      lookAt(x, y, z) {
        const dx = x - player.x, dy = y - player.camY, dz = z - player.z;
        player.yaw = Math.atan2(-dx, -dz);
        player.pitch = clamp(Math.atan2(dy, Math.hypot(dx, dz)), -1.1, 1.05);
        player.prevYaw = player.yaw;
        updateCamera(0, simTime, true);
      },
      setTimeScale(v) { timeScale = Number(v); },
      freeze(v = true) { timeScale = v ? 0 : 1; },
      setTrainPhase(p) { props && props.setTrainPhase && props.setTrainPhase(p); },
      setCrossing(v) { props && props.crossing && props.crossing.setActive && props.crossing.setActive(v); },
      triggerTrain() { props && props.crossing && props.crossing.trigger && props.crossing.trigger(); },
      setAutoExposure(v) { rendererEngine.setAutoExposure(v); },
      setExposure(v) { rendererEngine.setManualExposure(v); },
      setExposureBias(v) { rendererEngine.setExposureBias(v); },
      setQuality(i) { qualityLocked = true; applyQualityTier(typeof i === 'string' ? QUALITY_TIERS.findIndex((t) => t.name === i) : i); },
      getQuality() { return QUALITY_TIERS[qualityTier].name; },
      hideUI() { curtain.hidden = true; hud.hidden = true; document.body.classList.add('is-started'); started = true; },
      info() {
        return {
          ready, fps, frameMs, backend: rendererEngine.backendName, vxgi: rendererEngine.vxgiEnabled,
          exposure: { value: rendererEngine.exposure.value, bias: rendererEngine.exposure.bias, avgLum: rendererEngine.exposure.avgLum, target: rendererEngine.exposure.target, enabled: rendererEngine.exposure.enabled },
          player: { x: player.x, z: player.z, yaw: player.yaw, pitch: player.pitch },
          crossing: props && props.crossing ? props.crossing.state : null,
          trainX: props && props.train ? props.train.position.x : null
        };
      }
    };

    lastFrame = performance.now();
    requestAnimationFrame(frame);

    // URL automation for visual QA
    if (params.get('autostart') === '1') {
      started = true;
      curtain.hidden = true;
      hud.hidden = params.get('ui') === '0';
      if (params.get('ui') === '0') hud.classList.add('is-hidden');
      document.body.classList.add('is-started');
      const v = params.get('view');
      if (v && VIEWS[v]) setView(v, false);
      if (params.get('freeze') === '1') timeScale = 0;
      if (params.get('train') !== null) {
        // wait one frame so props has initialised, then set phase
        requestAnimationFrame(() => {
          props && props.setTrainPhase && props.setTrainPhase(parseFloat(params.get('train')));
          if (params.get('crossing') === '1') props && props.crossing && props.crossing.setActive(true);
        });
      }
      if (params.get('ev')) rendererEngine.setManualExposure(parseFloat(params.get('ev')));
    }
  } catch (err) {
    console.error(err);
    if (fatalEl) {
      fatalEl.hidden = false;
      fatalEl.textContent = `场景初始化失败\n\n${err && err.message ? err.message : err}\n\n请使用支持 WebGPU 的最新版 Chrome / Edge 打开，并确认已启用硬件加速。\n\n${err && err.stack ? err.stack.split('\n').slice(0, 6).join('\n') : ''}`;
    }
    curtainLead.textContent = '初始化失败，详见错误信息。';
  }
}

boot();
