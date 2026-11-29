// RULES LIVE — a 3D marble race where the laws of physics are Flagsmith flags.
//
// Flagsmith does four real jobs here:
//   1. LIVE RULES (remote config, read live): rules_gravity, rules_wind and
//      rules_friction are numeric flag values. The game re-pulls flags every
//      ~2.5s; when an operator flips them in the Flagsmith dashboard, every
//      marble in the race feels it within a heartbeat, and the LIVE RULES HUD
//      flips with it.
//   2. Experimentation: the results-screen message is the multivariate flag
//      gameover_message (control / near_miss / social_proof). Showing the
//      results board records the exposure; "Race again" tracks play_again.
//   3. Tuning (remote config): race_tuning JSON carries steering/AI values.
//   4. Kill switch: race_enabled pauses the game without a deploy.
//
// Rendering: three.js (vendored, no build step) + GSAP. City from js/city.js.

import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';

import flagsmith from '../lib/flagsmith.mjs';
import { buildCity, makeRooftop, burst, stepBursts, audio, tone, noiseHit, GLOW_TEX } from './city.js';

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------
const CONFIG = {
  environmentID: 'DqFcT5P6Q8M7FMbKiXWpVs', // public client-side SDK key (safe to expose)
  experimentFlag: 'gameover_message',
  tuningFlag: 'race_tuning',
  killSwitchFlag: 'race_enabled',
  conversionEvent: 'play_again',
  ruleFlags: { gravity: 'rules_gravity', wind: 'rules_wind', friction: 'rules_friction' },
};

const DEFAULT_TUNING = {
  marbleAccel: 10, steerForce: 9, hopImpulse: 4.6,
  aiSkill: 0.85, aiSpread: 0.35, rubberBand: 1.4, maxSpeed: 16,
};

const params = new URLSearchParams(location.search);
const DEMO = params.get('demo') === '1';            // capture mode: no metrics recorded
const FORCE_VARIANT = DEMO ? params.get('variant') : null;
const BOT = params.get('bot') === '1';              // autopilot for video capture
const LITE = params.get('lite') === '1';            // low-memory capture mode

// ---------------------------------------------------------------------------
// Live rules — the heart of the game
// ---------------------------------------------------------------------------
const rules = { gravity: 9.8, wind: 0, friction: 1 };
// URL overrides for captures only (demo mode; never recorded)
if (DEMO) {
  if (params.get('g')) rules.gravity = +params.get('g');
  if (params.get('w')) rules.wind = +params.get('w');
  if (params.get('f')) rules.friction = +params.get('f');
}

function clampRules() {
  rules.gravity = Math.min(25, Math.max(0.5, Number(rules.gravity) || 9.8));
  rules.wind = Math.min(8, Math.max(-8, Number(rules.wind) || 0));
  rules.friction = Math.min(4, Math.max(0.05, Number(rules.friction) || 1));
}

const RULE_META = {
  gravity: { label: 'GRAVITY', unit: 'm/s²', icon: '↓' },
  wind: { label: 'WIND', unit: 'm/s', icon: '→' },
  friction: { label: 'GRIP', unit: '×', icon: '◍' },
};

// ---------------------------------------------------------------------------
// Flagsmith
// ---------------------------------------------------------------------------
let flagsReady = false;
let tuning = { ...DEFAULT_TUNING };

function visitorId() {
  let id = localStorage.getItem('omt_visitor');
  if (!id) {
    id = (crypto.randomUUID ? crypto.randomUUID()
      : 'v_' + Math.random().toString(36).slice(2) + Date.now().toString(36));
    localStorage.setItem('omt_visitor', id);
  }
  return id;
}

async function initFlags() {
  if (DEMO) return;
  try {
    await flagsmith.init({ environmentID: CONFIG.environmentID, enableEvents: true });
    await flagsmith.identify(visitorId());
    flagsReady = true;
    try {
      flagsmith.setTrait('game', 'rules-live');
      flagsmith.setTrait('returning', localStorage.getItem('rl_played') ? 'true' : 'false');
    } catch (_) {}
    const tv = flagsmith.getValue(CONFIG.tuningFlag);
    if (tv) {
      try { tuning = { ...DEFAULT_TUNING, ...(typeof tv === 'string' ? JSON.parse(tv) : tv) }; } catch (_) {}
    }
    pullRules(true);
  } catch (e) {
    console.warn('[flagsmith] init failed, game continues with defaults', e);
  }
  const flush = () => { try { flagsmith.flushEvents(); } catch (_) {} };
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(); });
  window.addEventListener('pagehide', flush);
}

// Re-pull the flags from Flagsmith; any changed rule animates in the HUD and
// applies to the physics immediately. Called on a timer.
async function pullRules(silent = false) {
  if (DEMO || !flagsReady) return;
  try {
    await flagsmith.getFlags();
    const next = {
      gravity: flagsmith.getValue(CONFIG.ruleFlags.gravity),
      wind: flagsmith.getValue(CONFIG.ruleFlags.wind),
      friction: flagsmith.getValue(CONFIG.ruleFlags.friction),
    };
    for (const k of Object.keys(next)) {
      const nv = Number(next[k]);
      if (!Number.isFinite(nv)) continue;
      if (nv !== rules[k]) {
        const old = rules[k];
        rules[k] = nv;
        clampRules();
        onRuleChanged(k, old, rules[k], silent);
      }
    }
    // live tuning edits apply too
    const tv = flagsmith.getValue(CONFIG.tuningFlag);
    if (tv) {
      try { tuning = { ...DEFAULT_TUNING, ...(typeof tv === 'string' ? JSON.parse(tv) : tv) }; } catch (_) {}
    }
    if (!gameEnabled()) showMaintenance();
    else hideMaintenance();
  } catch (e) { /* keep racing on last known rules */ }
}

function gameEnabled() {
  if (DEMO || !flagsReady) return true;
  try { return flagsmith.hasFeature(CONFIG.killSwitchFlag) && flagsmith.getValue(CONFIG.killSwitchFlag) !== false; } catch (_) { return true; }
}

function servedVariant() {
  if (FORCE_VARIANT) return FORCE_VARIANT;
  if (!flagsReady) return 'control';
  try {
    const flag = flagsmith.getExperimentFlag(CONFIG.experimentFlag);
    if (flag && flag.value) return String(flag.value);
  } catch (e) { console.warn('[flagsmith] experiment flag error', e); }
  return 'control';
}

function trackRaceAgain() {
  if (!flagsReady) return;
  try { flagsmith.trackEvent(CONFIG.conversionEvent); } catch (e) { console.warn('[flagsmith] track error', e); }
}

const VARIANT_COPY = {
  control: () => ({ h: 'Race over', s: '' }),
  near_miss: (place) => place === 2
    ? { h: 'Second by a hair!', s: 'One rule flip cost you the win. Demand a rematch?' }
    : { h: 'That was so close!', s: 'The finish was right there. One more race?' },
  social_proof: () => ({ h: 'Most racers instantly run it back.', s: 'The rules are still warm. Everyone is racing again right now.' }),
};

// ---------------------------------------------------------------------------
// SFX
// ---------------------------------------------------------------------------
const SFX = {
  click() { tone(700, 0.05, 'sine', 0.12); },
  count() { tone(440, 0.09, 'square', 0.12); },
  go() { tone(660, 0.22, 'square', 0.16); tone(990, 0.3, 'sine', 0.12, 0.06); },
  wall() { noiseHit(0.08, 900, 0.22, 0, 2); tone(180, 0.08, 'triangle', 0.18); },
  hop() { tone(360, 0.14, 'sine', 0.22, 0, 220); },
  land() { noiseHit(0.1, 500, 0.2); tone(150, 0.1, 'sine', 0.22, 0, -50); },
  flip() { tone(520, 0.1, 'square', 0.12); tone(780, 0.14, 'square', 0.1, 0.06); },
  fall() { tone(500, 0.5, 'sawtooth', 0.14, 0, -380); },
  finish() { [523, 659, 784, 1047].forEach((f, i) => tone(f, 0.22, 'triangle', 0.16, i * 0.09)); },
};
// rolling marble loop: filtered noise whose pitch tracks player speed
let rollOsc = null, rollGain = null, rollFilter = null;
function rollStart() {
  const ac = audio(); if (!ac || rollOsc) return;
  const n = ac.sampleRate * 2;
  const buf = ac.createBuffer(1, n, ac.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1;
  rollOsc = ac.createBufferSource(); rollOsc.buffer = buf; rollOsc.loop = true;
  rollFilter = ac.createBiquadFilter(); rollFilter.type = 'lowpass'; rollFilter.frequency.value = 220;
  rollGain = ac.createGain(); rollGain.gain.value = 0.0;
  rollOsc.connect(rollFilter).connect(rollGain).connect(ac.destination);
  rollOsc.start();
}
function rollUpdate(v) {
  if (!rollGain) return;
  const g = Math.min(0.12, v * 0.008);
  rollGain.gain.setTargetAtTime(g, audio().currentTime, 0.08);
  rollFilter.frequency.setTargetAtTime(180 + v * 60, audio().currentTime, 0.1);
}
function rollStop() { if (rollGain) rollGain.gain.setTargetAtTime(0, audio().currentTime, 0.1); }

// ---------------------------------------------------------------------------
// Renderer / scene / post
// ---------------------------------------------------------------------------
const canvas = document.getElementById('scene');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: !LITE });
renderer.setPixelRatio(LITE ? 1 : Math.min(devicePixelRatio, 2));
renderer.shadowMap.enabled = !LITE;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.12;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(58, 1, 0.1, 400);

const city = buildCity(scene, LITE);

let composer = null, bloomPass = null;
try {
  composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  bloomPass = new UnrealBloomPass(new THREE.Vector2(LITE ? 360 : 720, LITE ? 560 : 1120), 0.7, 0.6, 0.75);
  composer.addPass(bloomPass);
} catch (e) { composer = null; }

// ---------------------------------------------------------------------------
// Track — an elevated neon channel descending through the city
// ---------------------------------------------------------------------------
const TRACK_W = 4.2;
const PTS = [
  [0, 30, 0], [0, 29.4, -14], [6, 27, -30], [10, 24, -48],
  [2, 21.5, -64], [-8, 19, -78], [-12, 16.5, -96], [-4, 14, -112],
  [7, 11.5, -126], [12, 9, -144], [4, 6.5, -160], [-5, 4.5, -176],
  [0, 3.5, -192], [0, 3.2, -208],
];
const curve = new THREE.CatmullRomCurve3(PTS.map((p) => new THREE.Vector3(...p)), false, 'catmullrom', 0.35);
const TRACK_LEN = curve.getLength();
// jump gaps as arc-length fractions (the track is missing; marbles fly)
const GAPS = [{ a: 0.34, b: 0.385 }, { a: 0.66, b: 0.71 }];
function gapAt(u) { return GAPS.find((g) => u > g.a && u < g.b) || null; }

const SAMPLES = 800;
const trackPts = [], trackTans = [], trackSides = [], trackUps = [];
{
  const up = new THREE.Vector3(0, 1, 0);
  for (let i = 0; i <= SAMPLES; i++) {
    const u = i / SAMPLES;
    const p = curve.getPointAt(u);
    const t = curve.getTangentAt(u).normalize();
    const side = new THREE.Vector3().crossVectors(t, up).normalize();
    if (side.lengthSq() < 0.01) side.set(1, 0, 0);
    const uvp = new THREE.Vector3().crossVectors(side, t).normalize();
    trackPts.push(p); trackTans.push(t); trackSides.push(side); trackUps.push(uvp);
  }
}
function uAt(s) { return Math.min(1, Math.max(0, s / TRACK_LEN)); }
function frameAt(s) {
  const u = uAt(s) * SAMPLES;
  const i = Math.min(SAMPLES - 1, Math.floor(u));
  const f = u - i;
  return {
    p: trackPts[i].clone().lerp(trackPts[i + 1], f),
    t: trackTans[i].clone().lerp(trackTans[i + 1], f).normalize(),
    side: trackSides[i],
    up: trackUps[i],
  };
}
function channelY(l) { return 0.42 * Math.pow(l / (TRACK_W / 2), 2); }
function trackPoint(s, l) {
  const f = frameAt(s);
  return f.p.clone().addScaledVector(f.side, l).addScaledVector(f.up, channelY(l));
}

// ribbon mesh with a U channel, skipping gap ranges
{
  const M = 9;
  const pos = [], norm = [], uv = [], idx = [];
  for (let i = 0; i <= SAMPLES; i++) {
    const u = i / SAMPLES;
    for (let j = 0; j <= M; j++) {
      const l = (j / M - 0.5) * TRACK_W;
      const v = trackPts[i].clone()
        .addScaledVector(trackSides[i], l)
        .addScaledVector(trackUps[i], channelY(l) - 0.12);
      pos.push(v.x, v.y, v.z);
      norm.push(trackUps[i].x, trackUps[i].y, trackUps[i].z);
      uv.push(j / M, u * 120);
    }
  }
  const row = M + 1;
  for (let i = 0; i < SAMPLES; i++) {
    if (gapAt(i / SAMPLES) || gapAt((i + 1) / SAMPLES)) continue;
    for (let j = 0; j < M; j++) {
      const a = i * row + j, b = a + 1, c = a + row, d = c + 1;
      idx.push(a, c, b, b, c, d);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  const mat = new THREE.MeshStandardMaterial({
    color: 0x2b3244, roughness: 0.4, metalness: 0.75,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  scene.add(mesh);
}

// neon edge rails (emissive tubes), broken at the gaps
{
  const edgePts = { left: [], right: [] };
  for (let i = 0; i <= SAMPLES; i += 2) {
    const u = i / SAMPLES;
    if (gapAt(u)) { edgePts.left.push(null); edgePts.right.push(null); continue; }
    edgePts.left.push(trackPts[i].clone().addScaledVector(trackSides[i], -TRACK_W / 2).addScaledVector(trackUps[i], channelY(TRACK_W / 2) + 0.02));
    edgePts.right.push(trackPts[i].clone().addScaledVector(trackSides[i], TRACK_W / 2).addScaledVector(trackUps[i], channelY(TRACK_W / 2) + 0.02));
  }
  const railMat = new THREE.MeshStandardMaterial({
    color: 0x0a2a33, emissive: 0x35d5ff, emissiveIntensity: 2.4, roughness: 0.4,
  });
  for (const key of ['left', 'right']) {
    let run = [];
    const flush = () => {
      if (run.length > 3) {
        const c = new THREE.CatmullRomCurve3(run);
        const tube = new THREE.Mesh(new THREE.TubeGeometry(c, run.length * 2, 0.055, 6, false), railMat);
        scene.add(tube);
      }
      run = [];
    };
    for (const p of edgePts[key]) { if (p) run.push(p); else flush(); }
    flush();
  }
  // gap warning chevrons: floating emissive markers at each gap edge
  const chevMat = new THREE.MeshStandardMaterial({ color: 0x331a0a, emissive: 0xffa03c, emissiveIntensity: 2.6 });
  for (const g of GAPS) {
    for (const uEdge of [g.a - 0.004, g.b + 0.004]) {
      const s = uEdge * TRACK_LEN;
      for (let k = -1; k <= 1; k++) {
        const m = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.09, 0.12), chevMat);
        const f = frameAt(s);
        m.position.copy(trackPoint(s, k * 1.1)).addScaledVector(f.up, 0.1);
        m.lookAt(m.position.clone().add(f.t));
        scene.add(m);
      }
    }
  }
}

// rooftops + support pillars under the course
{
  const tops = [
    { p: new THREE.Vector3(0, 30, 2), w: 16, d: 16, seed: 11 },   // start building
    { p: new THREE.Vector3(-11, 15.2, -88), w: 13, d: 13, seed: 23 },
    { p: new THREE.Vector3(11, 7.6, -136), w: 12, d: 12, seed: 37 },
    { p: new THREE.Vector3(0, 3.0, -200), w: 18, d: 18, seed: 51 }, // finish building
  ];
  for (const t of tops) {
    const h = t.p.y + 14;
    const b = makeRooftop(t.w, h, t.d, t.seed);
    b.position.set(t.p.x, t.p.y - h / 2 - 0.25, t.p.z);
    scene.add(b);
  }
  const pillarMat = new THREE.MeshStandardMaterial({ color: 0x1a2030, roughness: 0.8, metalness: 0.3 });
  for (let i = 1; i < 14; i++) {
    const s = (i / 14) * TRACK_LEN;
    if (gapAt(uAt(s))) continue;
    const p = frameAt(s).p;
    const h = p.y + 14;
    const pil = new THREE.Mesh(new THREE.BoxGeometry(0.5, h, 0.5), pillarMat);
    pil.position.set(p.x, p.y - h / 2 - 0.2, p.z);
    scene.add(pil);
  }
}

// start + finish gates (glowing arches)
function gate(s, color) {
  const f = frameAt(s);
  const g = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({ color: 0x111622, emissive: color, emissiveIntensity: 1.25 });
  const post = new THREE.BoxGeometry(0.1, 2.6, 0.1);
  for (const side of [-1, 1]) {
    const m = new THREE.Mesh(post, mat);
    m.position.copy(trackPoint(s, side * (TRACK_W / 2 + 0.2))).addScaledVector(f.up, 1.2);
    g.add(m);
  }
  const beam = new THREE.Mesh(new THREE.BoxGeometry(TRACK_W + 0.9, 0.14, 0.14), mat);
  beam.position.copy(f.p).addScaledVector(f.up, 2.5);
  const yaw = Math.atan2(f.t.x, f.t.z);
  g.rotation.y = yaw;
  const c = f.p; g.position.set(0, 0, 0);
  beam.position.sub(c).add(c); // keep world pos; group rotation only around gate center
  g.position.copy(c); g.children.forEach((ch) => ch.position.sub(c));
  g.rotation.y = yaw;
  scene.add(g);
  return g;
}
gate(2.5, 0xffb454);
gate(TRACK_LEN - 4, 0x51ff9e);

// ---------------------------------------------------------------------------
// Marbles
// ---------------------------------------------------------------------------
const MARBLE_R = 0.34;
const RACERS = [
  { name: 'YOU', color: 0x35d5ff, player: true },
  { name: 'AMBER', color: 0xffb454 },
  { name: 'MAGENTA', color: 0xff5ea8 },
  { name: 'LIME', color: 0xb6ff5e },
  { name: 'GHOST', color: 0xe8ecff },
  { name: 'VIOLET', color: 0xb48bff },
];
const marbles = [];
const marbleGeo = new THREE.SphereGeometry(MARBLE_R, 28, 22);
for (let i = 0; i < RACERS.length; i++) {
  const r = RACERS[i];
  const mat = new THREE.MeshStandardMaterial({
    color: r.color, metalness: 0.75, roughness: 0.18,
    emissive: r.color, emissiveIntensity: 0.22,
  });
  const mesh = new THREE.Mesh(marbleGeo, mat);
  mesh.castShadow = true;
  scene.add(mesh);
  // faint glow sprite so each marble reads at distance
  const glow = new THREE.Sprite(new THREE.SpriteMaterial({
    map: GLOW_TEX, color: r.color, transparent: true, opacity: 0.4,
    blending: THREE.AdditiveBlending, depthWrite: false,
  }));
  glow.scale.setScalar(1.15);
  mesh.add(glow);
  // trail
  const trailGeo = new THREE.BufferGeometry();
  const tp = new Float32Array(26 * 3);
  trailGeo.setAttribute('position', new THREE.BufferAttribute(tp, 3));
  const trail = new THREE.Line(trailGeo, new THREE.LineBasicMaterial({
    color: r.color, transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending,
  }));
  trail.frustumCulled = false;
  scene.add(trail);
  marbles.push({
    ...r, mesh, glow, trail, trailPts: [],
    s: 0, l: 0, v: 0, lv: 0,
    air: false, airPos: new THREE.Vector3(), airVel: new THREE.Vector3(),
    falls: 0, finished: false, finishTime: 0,
    steer: 0, hopCooldown: 0,
    skill: Math.min(1.15, Math.max(0.6, tuning.aiSkill + (Math.random() - 0.5) * tuning.aiSpread * 2)),
    spin: new THREE.Vector3(),
  });
}
const player = marbles[0];
const playerLight = new THREE.PointLight(0x35d5ff, 8, 10, 2);
scene.add(playerLight);

const CHECKPOINTS = [0.25, 0.5, 0.75].map((f) => f * TRACK_LEN);

function resetRace() {
  for (let i = 0; i < marbles.length; i++) {
    const m = marbles[i];
    m.s = 1.2 - (i % 3) * 1.1;         // staggered grid
    m.l = (i < 3 ? -1 : 1) * 0.9;
    m.v = 0; m.lv = 0; m.air = false;
    m.falls = 0; m.finished = false; m.finishTime = 0;
    m.hopCooldown = 0; m.steer = 0;
    m.trailPts = [];
    placeOnTrack(m);
  }
}

function placeOnTrack(m) {
  m.mesh.position.copy(trackPoint(m.s, m.l)).addScaledVector(frameAt(m.s).up, MARBLE_R);
}

// ---------------------------------------------------------------------------
// Physics
// ---------------------------------------------------------------------------
function stepMarble(m, dt, isPlayer) {
  if (m.finished) return;
  m.hopCooldown = Math.max(0, m.hopCooldown - dt);

  if (m.air) {
    // ballistic (gravity flag rules the arc)
    m.airVel.y -= rules.gravity * dt;
    m.airVel.addScaledVector(new THREE.Vector3(windVec.x, 0, windVec.z), dt * 0.4);
    m.airPos.addScaledVector(m.airVel, dt);
    m.s += m.airVel.clone().dot(frameAt(m.s).t) * dt;
    const f = frameAt(m.s);
    const groundY = trackPoint(m.s, m.l).y + MARBLE_R - 0.12;
    const inGap = !!gapAt(uAt(m.s));
    if (!inGap && m.airPos.y <= groundY && m.airVel.y <= 0) {
      // landed back in the channel
      m.air = false;
      m.v = Math.max(2, m.airVel.dot(f.t));
      if (isPlayer) SFX.land();
      burst(scene, m.airPos.clone(), new THREE.Color(m.color), 14, 1.6);
      placeOnTrack(m);
    } else {
      m.mesh.position.copy(m.airPos);
      if (m.airPos.y < f.p.y - 9) return fellOff(m, isPlayer);
    }
    return;
  }

  const f = frameAt(m.s);
  const u = uAt(m.s);
  const g = rules.gravity;
  // keep low-G fun: partial gravity coupling on the slope, full in the air
  const slopeAcc = -g * f.t.y * (0.55 + 0.45 * Math.min(1.4, g / 9.8));
  const fr = rules.friction;
  const a = slopeAcc * tuning.marbleAccel * 0.55 - (0.28 * fr) * m.v - 0.006 * m.v * m.v;
  m.v = Math.min(tuning.maxSpeed * 1.5, Math.max(0, m.v + a * dt));

  // banking: curvature pushes marbles outward on turns
  const u2 = Math.min(1, u + 0.004);
  const t2 = curve.getTangentAt(u2).normalize();
  const bank = t2.clone().sub(f.t).dot(f.side) / Math.max(0.001, (u2 - u) * TRACK_LEN) * m.v * m.v * 0.0022;

  const steer = isPlayer ? m.steer : aiSteer(m, f);
  m.lv += (steer * tuning.steerForce + rules.wind * 1.15 + bank) * dt;
  m.lv *= Math.max(0, 1 - (0.6 * fr + 0.35) * dt * 2.2);
  m.l += m.lv * dt;

  // channel walls
  const maxL = TRACK_W / 2 - MARBLE_R * 0.9;
  if (Math.abs(m.l) > maxL) {
    m.l = Math.sign(m.l) * maxL;
    if (Math.abs(m.lv) > 1.6) {
      burst(scene, m.mesh.position.clone(), new THREE.Color(0x9fd4ff), 8, 1.2);
      if (isPlayer) SFX.wall();
    }
    m.lv = -m.lv * 0.45;
  }

  m.s += m.v * dt;
  placeOnTrack(m);

  // into a gap? become airborne with current velocity
  if (gapAt(uAt(m.s))) {
    m.air = true;
    m.airPos.copy(m.mesh.position);
    m.airVel.copy(f.t).multiplyScalar(Math.max(3.5, m.v)).addScaledVector(f.side, m.lv);
    m.airVel.y += 0.6;
  }

  // rolling spin
  const w = m.v / MARBLE_R;
  m.spin.set(f.t.z, 0, -f.t.x).multiplyScalar(w * dt);
  m.mesh.rotation.x += m.spin.x; m.mesh.rotation.z += m.spin.z;

  if (m.s >= TRACK_LEN - 4 && !m.finished) {
    m.finished = true;
    m.finishTime = raceClock;
    if (isPlayer) onPlayerFinish();
  }
}

function fellOff(m, isPlayer) {
  m.falls++;
  if (isPlayer) { SFX.fall(); flashRed(); }
  // respawn at last checkpoint
  let cp = 0;
  for (const c of CHECKPOINTS) if (m.s > c) cp = c;
  m.s = cp + 0.5; m.l = 0; m.v = 3; m.lv = 0; m.air = false;
  placeOnTrack(m);
  burst(scene, m.mesh.position.clone(), new THREE.Color(m.color), 18, 2.2);
}

function aiSteer(m, f) {
  // ride the racing line: inside of the upcoming curve, center otherwise
  const u2 = Math.min(1, uAt(m.s) + 0.01);
  const t2 = curve.getTangentAt(u2).normalize();
  const curveSide = t2.clone().sub(f.t).dot(f.side);
  const lTarget = THREE.MathUtils.clamp(-curveSide * 14, -1.2, 1.2)
    + Math.sin(m.s * 0.05 + m.skill * 20) * 0.35;
  let steer = THREE.MathUtils.clamp((lTarget - m.l) * 2.4 - m.lv * 0.7, -1, 1) * m.skill;
  // rubber-band against the player
  const gap = player.s - m.s;
  if (gap > 10) m.v += tuning.rubberBand * 0.016;
  else if (gap < -14) m.v -= tuning.rubberBand * 0.012;
  return steer;
}

// marble-marble nudges
function collide() {
  for (let i = 0; i < marbles.length; i++) for (let j = i + 1; j < marbles.length; j++) {
    const a = marbles[i], b = marbles[j];
    if (a.air || b.air || a.finished || b.finished) continue;
    const ds = b.s - a.s, dl = b.l - a.l;
    if (Math.abs(ds) < 0.6 && Math.abs(dl) < 0.6) {
      const push = (0.6 - Math.abs(dl)) * 0.5 * Math.sign(dl || (Math.random() - 0.5));
      a.l -= push; b.l += push;
      const lvSwap = a.lv; a.lv = b.lv * 0.6; b.lv = lvSwap * 0.6;
      const vAvg = (a.v + b.v) / 2;
      a.v += (vAvg - a.v) * 0.2; b.v += (vAvg - b.v) * 0.2;
      if (a.player || b.player) SFX.wall();
    }
  }
}

// wind vector for airborne drift
const windVec = new THREE.Vector3();
function updateWindVec() {
  const f = frameAt(player.s);
  windVec.copy(f.side).multiplyScalar(rules.wind * 0.9);
}

// ---------------------------------------------------------------------------
// Trails
// ---------------------------------------------------------------------------
function stepTrail(m) {
  m.trailPts.push(m.mesh.position.clone());
  if (m.trailPts.length > 26) m.trailPts.shift();
  const arr = m.trail.geometry.attributes.position.array;
  for (let i = 0; i < 26; i++) {
    const p = m.trailPts[Math.min(i, m.trailPts.length - 1)] || m.mesh.position;
    arr[i * 3] = p.x; arr[i * 3 + 1] = p.y; arr[i * 3 + 2] = p.z;
  }
  m.trail.geometry.attributes.position.needsUpdate = true;
}

// ---------------------------------------------------------------------------
// HUD / panels
// ---------------------------------------------------------------------------
const $ = (id) => document.getElementById(id);

function ruleCardValue(k) {
  if (k === 'gravity') return rules.gravity.toFixed(1);
  if (k === 'wind') return (rules.wind > 0 ? '+' : '') + rules.wind.toFixed(1);
  return rules.friction.toFixed(2).replace(/0+$/, '').replace(/\.$/, '.0');
}
function paintRules() {
  for (const k of Object.keys(RULE_META)) {
    const el = $('rule-' + k);
    if (el) el.textContent = ruleCardValue(k);
  }
}
function onRuleChanged(key, oldV, newV, silent) {
  paintRules();
  const card = $('card-' + key);
  if (card) {
    card.classList.remove('flip'); void card.offsetWidth;
    card.classList.add('flip');
  }
  if (silent) return;
  SFX.flip();
  const meta = RULE_META[key];
  const fmtOld = key === 'wind' ? (oldV > 0 ? '+' : '') + Number(oldV).toFixed(1) : Number(oldV).toFixed(key === 'gravity' ? 1 : 2).replace(/0+$/, '').replace(/\.$/, '.0');
  toastRule(`${meta.label} ${fmtOld} → ${ruleCardValue(key)}`, key);
  burst(scene, player.mesh.position.clone(), new THREE.Color(0x8fd8ff), 26, 2.6);
}
function toastRule(text, key) {
  const el = $('ruletoast');
  el.textContent = text;
  el.dataset.t0 = String(elapsed); // sim-time stamp; DEMO capture drives opacity manually
  gsap.killTweensOf(el);
  gsap.fromTo(el, { opacity: 1, scale: 0.7, y: 10 }, { opacity: 0, scale: 1.05, y: 0, duration: 1.4, ease: 'power2.out' });
}
function flashRed() {
  gsap.fromTo('#flash', { opacity: 0.3, backgroundColor: '#ff5a4e' }, { opacity: 0, duration: 0.5,
    onComplete: () => $('flash').style.backgroundColor = '#ffe9c8' });
}

function standings() {
  return [...marbles].sort((a, b) => {
    if (a.finished && b.finished) return a.finishTime - b.finishTime;
    if (a.finished) return -1;
    if (b.finished) return 1;
    return b.s - a.s;
  });
}
function playerPlace() { return standings().findIndex((m) => m.player) + 1; }

function updateHUD() {
  $('place').textContent = playerPlace() + '/6';
  const prog = Math.min(1, player.s / (TRACK_LEN - 4));
  $('progressFill').style.width = (prog * 100).toFixed(1) + '%';
  $('speed').textContent = Math.round(player.v * 3.6) + ' km/h';
}

// ---------------------------------------------------------------------------
// Flow
// ---------------------------------------------------------------------------
let state = 'start';       // start | countdown | racing | results | maintenance
let resultsDelay = -1;     // sim-time delay before the results board shows
let raceClock = 0;
let countdownT = 0;
let camBlend = 0;          // 0 = cinematic orbit, 1 = chase

function startRace() {
  audio(); rollStart();
  $('start').classList.remove('show');
  $('results').classList.remove('show');
  $('hud').style.visibility = 'visible';
  syncVeil();
  $('count').style.opacity = 1;
  resetRace();
  state = 'countdown';
  countdownT = 3.2;
  camBlend = 0;
  gsap.to(this, {}); // noop keep gsap warm
  $('count').textContent = '3';
  SFX.count();
  localStorage.setItem('rl_played', '1');
}

let cdLast = 3;
function stepCountdown(dt) {
  countdownT -= dt;
  const c = Math.ceil(countdownT - 0.2);
  if (c !== cdLast && c > 0) { cdLast = c; $('count').textContent = String(c); SFX.count(); }
  camBlend = Math.min(1, camBlend + dt * 0.5);
  if (countdownT <= 0) {
    $('count').textContent = 'GO';
    SFX.go();
    gsap.to('#count', { opacity: 0, duration: 0.5, delay: 0.4, onComplete: () => { $('count').style.opacity = 1; $('count').textContent = ''; } });
    state = 'racing';
  }
}

function onPlayerFinish() {
  SFX.finish();
  rollStop();
  const place = playerPlace();
  burst(scene, player.mesh.position.clone(), new THREE.Color(0x51ff9e), 70, 4.2);
  resultsDelay = 1.4;
}

function showResults() {
  if (state === 'results') return;
  state = 'results';
  $('hud').style.visibility = 'hidden';
  $('count').textContent = '';
  rollStop();
  const variant = servedVariant(); // records the exposure (unless DEMO)
  const copyFn = VARIANT_COPY[variant] || VARIANT_COPY.control;
  const copy = copyFn(playerPlace());
  $('resHead').textContent = copy.h;
  $('resSub').textContent = copy.s;
  const rows = standings().map((m, i) => {
    const t = m.finished ? m.finishTime.toFixed(2) + 's' : 'DNF';
    return `<div class="row${m.player ? ' me' : ''}"><span>${i + 1}</span><span>${m.name}</span><span>${t}</span></div>`;
  }).join('');
  $('board').innerHTML = rows;
  $('results').classList.add('show');
  syncVeil();
}

function showMaintenance() {
  if (state === 'maintenance') return;
  state = 'maintenance';
  rollStop();
  $('maintenance').classList.add('show');
  $('start').classList.remove('show');
  $('hud').style.visibility = 'hidden';
  syncVeil();
}
function hideMaintenance() {
  if (state !== 'maintenance') return;
  state = 'start';
  $('maintenance').classList.remove('show');
  $('start').classList.add('show');
  syncVeil();
}
// Fade the rules stack while a full-screen panel covers it.
function syncVeil() {
  const covered = $('results').classList.contains('show') ||
    $('maintenance').classList.contains('show') ||
    $('about').classList.contains('show');
  document.body.classList.toggle('veil', covered);
}

// ---------------------------------------------------------------------------
// Camera
// ---------------------------------------------------------------------------
const camPos = new THREE.Vector3(0, 36, 14);
const camLook = new THREE.Vector3(0, 30, 0);
const pointer = { x: 0, y: 0 };
let elapsed = 0;

function stepCamera(dt) {
  const chase = state === 'racing' || state === 'results' || (state === 'countdown' && camBlend > 0.3);
  if (chase) {
    const f = frameAt(player.s);
    const back = trackPoint(Math.max(0.2, player.s - 6.4), player.l * 0.35).addScaledVector(f.up, 2.9);
    const look = trackPoint(Math.min(TRACK_LEN, player.s + 7), player.l * 0.5).addScaledVector(f.up, 0.7);
    const k = Math.min(1, dt * (state === 'countdown' ? 1.6 : 5.5));
    camPos.lerp(back, k);
    camLook.lerp(look, k);
    // speed feel: fov opens up with velocity
    const targetFov = (innerWidth < innerHeight ? 64 : 56) + player.v * 0.55;
    camera.fov += (Math.min(74, targetFov) - camera.fov) * Math.min(1, dt * 3);
    camera.updateProjectionMatrix();
  } else {
    // cinematic orbit around the start gate
    const a = elapsed * 0.14;
    const c = trackPoint(4, 0);
    const ahead = trackPoint(20, 0);
    camPos.lerp(new THREE.Vector3(c.x + Math.sin(a) * 15, c.y + 8.5 + Math.sin(elapsed * 0.4) * 1.5, c.z + Math.cos(a) * 15), Math.min(1, dt * 1.8));
    camLook.lerp(new THREE.Vector3(ahead.x, ahead.y + 1, ahead.z), Math.min(1, dt * 1.8));
    camera.fov += ((innerWidth < innerHeight ? 64 : 56) - camera.fov) * Math.min(1, dt * 2);
    camera.updateProjectionMatrix();
  }
  camera.position.set(
    camPos.x + pointer.x * 0.5,
    camPos.y + pointer.y * 0.3,
    camPos.z
  );
  camera.lookAt(camLook);
}

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------
addEventListener('pointermove', (e) => {
  pointer.x = (e.clientX / innerWidth) * 2 - 1;
  pointer.y = -((e.clientY / innerHeight) * 2 - 1);
  if (state === 'racing') player.steer = THREE.MathUtils.clamp(pointer.x * 1.4, -1, 1);
});
function tryHop() {
  if (state !== 'racing' || player.hopCooldown > 0 || player.air) return;
  player.hopCooldown = 0.9;
  player.air = true;
  const f = frameAt(player.s);
  player.airPos.copy(player.mesh.position);
  player.airVel.copy(f.t).multiplyScalar(Math.max(3.5, player.v)).addScaledVector(f.up, tuning.hopImpulse);
  SFX.hop();
}
// Touch: hold-and-drag steers, a quick tap hops. Mouse: move steers, click hops.
// A touch pointerdown must NOT hop (that's how steering starts), and lifting
// the finger must reset steer, otherwise the marble keeps turning on its own.
let touchId = null, touchStart = null;
addEventListener('pointerdown', (e) => {
  if (e.target.closest('button') || e.target.closest('a') || e.target.closest('#about')) return;
  if (e.pointerType === 'touch') {
    if (touchId === null) {
      touchId = e.pointerId;
      touchStart = { x: e.clientX, y: e.clientY, t: performance.now() };
    }
    return;
  }
  tryHop();
});
addEventListener('pointerup', (e) => {
  if (e.pointerType !== 'touch' || e.pointerId !== touchId) return;
  const dt = performance.now() - touchStart.t;
  const moved = Math.hypot(e.clientX - touchStart.x, e.clientY - touchStart.y);
  if (dt < 260 && moved < 14) tryHop();
  touchId = null; touchStart = null;
  player.steer = 0;
});
addEventListener('pointercancel', (e) => {
  if (e.pointerId === touchId) { touchId = null; touchStart = null; player.steer = 0; }
});
addEventListener('keydown', (e) => {
  if (e.code === 'Space' || e.code === 'Enter') {
    if ($('about').classList.contains('show')) return;
    if (state === 'start') startRace();
  }
  if (e.code === 'ArrowLeft' || e.code === 'KeyA') player.steer = -1;
  if (e.code === 'ArrowRight' || e.code === 'KeyD') player.steer = 1;
});
addEventListener('keyup', (e) => {
  if (['ArrowLeft', 'KeyA', 'ArrowRight', 'KeyD'].includes(e.code)) player.steer = 0;
});
$('startBtn').addEventListener('click', startRace);
$('againBtn').addEventListener('click', () => { trackRaceAgain(); startRace(); });
$('aboutLink').addEventListener('click', (e) => { e.preventDefault(); $('about').classList.add('show'); syncVeil(); });
$('aboutLink2').addEventListener('click', (e) => { e.preventDefault(); $('about').classList.add('show'); syncVeil(); });
$('aboutClose').addEventListener('click', () => { $('about').classList.remove('show'); syncVeil(); });

// ---------------------------------------------------------------------------
// Bot (capture): player marble uses the same AI steering
// ---------------------------------------------------------------------------
function botTick() {
  if (!BOT || state !== 'racing') return;
  const f = frameAt(player.s);
  player.steer = aiSteer(player, f);
}

// ---------------------------------------------------------------------------
// Main loop
// ---------------------------------------------------------------------------
const clock = new THREE.Clock();
// Demo/capture-only time scale (?ts=4): raises the dt clamp so headless
// capture environments (very low fps) still run the race at real-time pace.
// No effect outside ?demo=1.
const TS = DEMO ? Math.min(8, Math.max(1, Number(params.get('ts')) || 1)) : 1;
function advance(raw) {
  const dt = Math.min(0.05, raw);
  elapsed += dt;
  if (DEMO) {
    gsap.updateRoot(elapsed); // deterministic tweens for captures
    const te = $('ruletoast');
    if (te.dataset.t0) {
      const a = elapsed - parseFloat(te.dataset.t0);
      te.style.opacity = a < 0.45 ? 1 : Math.max(0, 1 - (a - 0.45) / 0.95);
    }
  }
  if (resultsDelay > 0) {
    resultsDelay -= dt;
    if (resultsDelay <= 0) showResults();
  }

  if (state === 'countdown') stepCountdown(Math.min(0.05 * TS, raw * TS));
  if (state === 'racing') {
    // demo time-scale: extra fixed sub-steps per rendered frame, stable physics
    for (let sub = 0; sub < TS; sub++) {
      raceClock += dt;
      botTick();
      for (let i = 0; i < marbles.length; i++) stepMarble(marbles[i], dt, marbles[i].player);
      collide();
    }
    updateHUD();
    rollUpdate(player.v);
  }

  updateWindVec();
  for (const m of marbles) stepTrail(m);
  playerLight.position.copy(player.mesh.position).y += 1.2;
  stepBursts(scene, dt);
  city.tick(elapsed, dt, camLook);
  stepCamera(dt);
}

function renderFrame() {
  if (composer) composer.render();
  else renderer.render(scene, camera);
}

function tick() {
  requestAnimationFrame(tick);
  advance(Math.min(0.25, clock.getDelta()));
  renderFrame();
}

// Deterministic capture hook: step the simulation N fixed frames and render
// once. Used by the headless screenshot/recording harness (?demo=1), where
// rAF is throttled; harmless in normal play.
window.__step = (frames = 60) => {
  for (let i = 0; i < frames; i++) advance(1 / 60);
  renderFrame();
};

function resize() {
  const w = innerWidth, h = innerHeight;
  renderer.setSize(w, h);
  composer && composer.setSize(w, h);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
addEventListener('resize', resize);

// capture/test hook (no gameplay effect)
window.__race = { marbles, player, get state() { return state; }, rules, get tuning() { return tuning; } };

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
(async function boot() {
  resize();
  resetRace();
  paintRules();
  tick();
  await initFlags();
  setInterval(() => pullRules(false), 2500);
  if (!gameEnabled()) {
    showMaintenance();
    return;
  }
  if (BOT) startRace();
  if (DEMO) gsap.ticker.sleep(); // capture mode drives gsap via updateRoot
  // Capture/demo mode: cycle rules locally so screenshots and recordings can
  // show the live-flip path (same onRuleChanged pipeline as real flag pulls).
  // Demo mode never records metrics, so this stays honest: it only runs with
  // ?demo=1, which is used for captures, and the real polling above still runs.
  // ?cycle=1 opts into the auto-cycler; scripted recordings use __flipRule.
  if (DEMO && params.get('cycle') === '1') {
    const seq = [
      ['gravity', 1.9], ['wind', 5.5], ['friction', 0.15],
      ['gravity', 9.8], ['wind', 0], ['friction', 1],
    ];
    let di = 0;
    setInterval(() => {
      if (state !== 'racing') return;
      const [k, v] = seq[di++ % seq.length];
      const old = rules[k];
      rules[k] = v; clampRules();
      onRuleChanged(k, old, rules[k], false);
    }, 8000);
  }
})();

// Capture hook: force a rule change through the real onRuleChanged pipeline.
window.__flipRule = (k, v) => {
  if (!(k in rules)) return;
  const old = rules[k];
  rules[k] = Number(v); clampRules();
  onRuleChanged(k, old, rules[k], false);
};

// ---------------------------------------------------------------------------
// DEMO capture compositor: draws the WebGL frame plus a faithful copy of the
// DOM HUD onto a 2D canvas and returns a JPEG data URL, all in one JS task.
// Headless recorders use this because compositor screenshots are ~10x slower.
// Only used in ?demo=1 captures; the real HUD is untouched.
// ---------------------------------------------------------------------------
let capC = null, capX = null;
function capRound(x, y, w, h, r) {
  capX.beginPath();
  capX.moveTo(x + r, y);
  capX.arcTo(x + w, y, x + w, y + h, r);
  capX.arcTo(x + w, y + h, x, y + h, r);
  capX.arcTo(x, y + h, x, y, r);
  capX.arcTo(x, y, x + w, y, r);
  capX.closePath();
}
function capText(txt, x, y, size, color, opts = {}) {
  const c = capX;
  c.font = `${opts.weight || 500} ${size}px 'Space Grotesk', sans-serif`;
  c.fillStyle = color;
  c.textAlign = opts.align || 'left';
  c.letterSpacing = (opts.ls || 0) + 'px';
  if (opts.glow) { c.fillStyle = opts.glow; c.fillText(txt, x + 1.5, y + 1.5); c.fillStyle = color; }
  c.fillText(txt, x, y);
  c.letterSpacing = '0px';
}
function capWrap(txt, x, y, maxW, size, color, lh) {
  const c = capX;
  c.font = `500 ${size}px 'Space Grotesk', sans-serif`;
  c.fillStyle = color;
  c.textAlign = 'center';
  const words = String(txt).split(' ');
  let line = '', yy = y;
  for (const w of words) {
    const t = line ? line + ' ' + w : w;
    if (c.measureText(t).width > maxW && line) { c.fillText(line, x, yy); yy += lh; line = w; }
    else line = t;
  }
  if (line) c.fillText(line, x, yy);
  return yy;
}
window.__capture = () => {
  const W = innerWidth, H = innerHeight;
  if (!capC || capC.width !== W || capC.height !== H) {
    capC = document.createElement('canvas'); capC.width = W; capC.height = H;
    capX = capC.getContext('2d');
  }
  const c = capX;
  c.drawImage(renderer.domElement, 0, 0, W, H);
  c.textBaseline = 'middle';

  const CYAN = '#35d5ff', AMBER = '#ffb454', INK = '#f2efe9', DIM = 'rgba(226,230,242,0.5)', FAINT = 'rgba(226,230,242,0.32)';

  // LIVE RULES cards
  const rx = Math.max(W * 0.04, 18), ry = Math.max(H * 0.045, 26);
  c.fillStyle = CYAN;
  c.beginPath(); c.arc(rx + 4, ry + 4, 3.5, 0, 7); c.fill();
  capText('LIVE RULES · FLAGSMITH', rx + 14, ry + 5, 10, CYAN, { ls: 4, weight: 700 });
  const keys = Object.keys(RULE_META);
  keys.forEach((k, i) => {
    const y = ry + 16 + i * 46;
    capRound(rx, y, 152, 38, 10);
    c.fillStyle = 'rgba(13,17,30,0.55)'; c.fill();
    c.strokeStyle = 'rgba(255,255,255,0.12)'; c.lineWidth = 1; c.stroke();
    capText(RULE_META[k].label, rx + 12, y + 20, 10, DIM, { ls: 2.8 });
    const v = ruleCardValue(k);
    capText(v, rx + 118, y + 20, 19, INK, { weight: 700, align: 'right' });
    capText(RULE_META[k].unit, rx + 124, y + 21, 9, FAINT);
  });

  // place / speed / progress (only while HUD is live)
  if ($('hud').style.visibility !== 'hidden' && (state === 'racing' || state === 'countdown')) {
    const ty = Math.max(H * 0.045, 26);
    capText(playerPlace() + '/6', W / 2, ty + 34, Math.min(92, Math.max(52, W * 0.1)), INK, { align: 'center', weight: 500, glow: 'rgba(53,213,255,0.25)' });
    capText(Math.round(player.v * 3.6) + ' KM/H', W / 2, ty + Math.min(96, Math.max(56, W * 0.105)) + 12, 12, DIM, { align: 'center', ls: 4 });
    const pw = Math.min(300, W * 0.52), px = W / 2 - pw / 2, py = ty + Math.min(128, Math.max(76, W * 0.14)) + 6;
    c.fillStyle = 'rgba(226,230,242,0.14)'; c.fillRect(px, py, pw, 2);
    const prog = Math.min(1, player.s / (TRACK_LEN - 4));
    c.fillStyle = CYAN;
    c.fillRect(px, py, pw * prog, 2);
  }

  // countdown number
  const cnt = $('count').textContent;
  if (cnt) capText(cnt, W / 2, H * 0.42, Math.min(170, Math.max(80, W * 0.18)), INK, { align: 'center', weight: 700, glow: 'rgba(53,213,255,0.4)' });

  // rule-change toast
  const toast = $('ruletoast');
  if (toast.textContent) {
    const op = parseFloat(getComputedStyle(toast).opacity);
    if (op > 0.02) {
      c.globalAlpha = op;
      capText(toast.textContent, W / 2, H * 0.30, Math.min(40, Math.max(22, W * 0.045)), CYAN, { align: 'center', weight: 700, ls: 6, glow: 'rgba(53,213,255,0.85)' });
      c.globalAlpha = 1;
    }
  }

  // results board
  if (state === 'results') {
    const bw = Math.min(440, W * 0.9), bh = Math.min(460, H * 0.86), bx = W / 2 - bw / 2, by = H / 2 - bh / 2;
    capRound(bx, by, bw, bh, 22);
    c.fillStyle = 'rgba(10,14,24,0.85)'; c.fill();
    c.strokeStyle = 'rgba(255,255,255,0.09)'; c.stroke();
    capText('R A C E   O V E R', W / 2, by + 30, 10, CYAN, { align: 'center', ls: 3, weight: 700 });
    capText($('resHead').textContent, W / 2, by + 66, 32, INK, { align: 'center', weight: 700 });
    capWrap($('resSub').textContent, W / 2, by + 96, bw - 60, 12, DIM, 16);
    const rows = standings();
    rows.forEach((m, i) => {
      const ry2 = by + 130 + i * 38;
      capRound(bx + 24, ry2, bw - 48, 30, 8);
      c.fillStyle = m.player ? 'rgba(53,213,255,0.14)' : 'rgba(255,255,255,0.05)'; c.fill();
      if (m.player) { c.strokeStyle = 'rgba(53,213,255,0.5)'; c.stroke(); }
      capText(String(i + 1), bx + 40, ry2 + 16, 13, m.player ? CYAN : DIM, { weight: 700 });
      capText(m.name, W / 2, ry2 + 16, 13, m.player ? INK : DIM, { align: 'center', ls: 2 });
      capText(m.finished ? m.finishTime.toFixed(2) + 's' : 'DNF', bx + bw - 40, ry2 + 16, 13, m.player ? INK : DIM, { align: 'right' });
    });
    const btnY = by + 130 + 6 * 38 + 16;
    capRound(W / 2 - 90, btnY, 180, 42, 21);
    c.strokeStyle = AMBER; c.lineWidth = 1.5; c.stroke();
    capText('RACE AGAIN', W / 2, btnY + 22, 13, AMBER, { align: 'center', ls: 3, weight: 700 });
    capText('Your results message was served by a Flagsmith flag', W / 2, by + bh - 18, 10, FAINT, { align: 'center' });
  }

  // vignette (cached)
  if (!capC._vg) {
    const g = c.createRadialGradient(W / 2, H / 2, H * 0.42, W / 2, H / 2, H * 0.95);
    g.addColorStop(0, 'rgba(2,4,10,0)');
    g.addColorStop(1, 'rgba(2,4,10,0.55)');
    capC._vg = g;
  }
  c.fillStyle = capC._vg;
  c.fillRect(0, 0, W, H);

  return capC.toDataURL('image/jpeg', 0.9);
};
window.__stepCap = (frames = 2) => {
  for (let i = 0; i < frames; i++) advance(1 / 60);
  renderFrame();
  return window.__capture();
};
// Fast path for recorders: step, render, draw HUD, POST raw RGBA to the
// local recording server (avoids the multi-second JPEG encode in-page).
window.__stepPost = async (frames, name) => {
  for (let i = 0; i < frames; i++) advance(1 / 60);
  renderFrame();
  window.__capture(); // draws onto capC (return value unused)
  const d = capX.getImageData(0, 0, capC.width, capC.height);
  const r = await fetch('/frame/' + name, { method: 'POST', body: d.data });
  return r.ok;
};
