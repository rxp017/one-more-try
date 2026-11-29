// ONE MORE TRY v2 — a 3D one-tap stacker running a live Flagsmith experiment.
//
// Flagsmith does three real jobs here:
//   1. Experimentation: the game-over message is a multivariate flag
//      (gameover_message: control / near_miss / social_proof). Evaluating it
//      when the game-over screen shows records the exposure; tapping
//      "Play again" tracks a play_again conversion event.
//   2. Remote config: game tuning (speed, perfect window, combo growth) comes
//      from the game_tuning flag value (JSON), live-editable without a deploy.
//   3. Kill switch: the boolean game_enabled flag can pause the game.
//
// Rendering: three.js (vendored, no build step) + GSAP for UI motion.

import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';

import flagsmith from '../lib/flagsmith.mjs';

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------
const CONFIG = {
  environmentID: 'DqFcT5P6Q8M7FMbKiXWpVs', // public client-side SDK key (safe to expose)
  experimentFlag: 'gameover_message',
  tuningFlag: 'game_tuning',
  killSwitchFlag: 'game_enabled',
  conversionEvent: 'play_again',
};

const DEFAULT_TUNING = {
  startSpeed: 0.55,      // blocks per second at height 0
  speedRamp: 0.022,      // added speed per block
  maxSpeed: 2.4,
  perfectWindow: 0.09,   // fraction of block width that still counts as perfect
  growEvery: 6,          // perfects in a row to regrow the block a little
  growAmount: 0.12,
};

const BLOCK = { w: 2.2, h: 0.9, d: 2.2 };
const RANGE = 3.6;       // oscillation half-range

const params = new URLSearchParams(location.search);
const DEMO = params.get('demo') === '1';            // capture mode: no metrics recorded
const FORCE_VARIANT = DEMO ? params.get('variant') : null;
const BOT = params.get('bot') === '1';              // auto-play for video capture
const LITE = params.get('lite') === '1';            // low-memory capture mode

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
  if (DEMO) return; // capture mode never touches metrics
  try {
    await flagsmith.init({ environmentID: CONFIG.environmentID, enableEvents: true });
    await flagsmith.identify(visitorId());
    flagsReady = true;
    try {
      const best = Number(localStorage.getItem('omt_best') || 0);
      flagsmith.setTrait('best_score', best);
      flagsmith.setTrait('returning', best > 0 ? 'true' : 'false');
    } catch (_) {}
    const tv = flagsmith.getValue(CONFIG.tuningFlag);
    if (tv) {
      try { tuning = { ...DEFAULT_TUNING, ...(typeof tv === 'string' ? JSON.parse(tv) : tv) }; } catch (_) {}
    }
  } catch (e) {
    console.warn('[flagsmith] init failed, game continues with defaults', e);
  }
  const flush = () => { try { flagsmith.flushEvents(); } catch (_) {} };
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(); });
  window.addEventListener('pagehide', flush);
}

function gameEnabled() {
  if (DEMO || !flagsReady) return true;
  try { return flagsmith.hasFeature(CONFIG.killSwitchFlag); } catch (_) { return true; }
}

// Called exactly when the game-over screen is displayed: evaluating the
// experiment flag here records the exposure with Flagsmith.
function servedVariant() {
  if (FORCE_VARIANT) return FORCE_VARIANT;
  if (!flagsReady) return 'control';
  try {
    const flag = flagsmith.getExperimentFlag(CONFIG.experimentFlag);
    if (flag && flag.value) return String(flag.value);
  } catch (e) { console.warn('[flagsmith] experiment flag error', e); }
  return 'control';
}

function trackPlayAgain() {
  if (!flagsReady) return;
  try { flagsmith.trackEvent(CONFIG.conversionEvent); } catch (e) { console.warn('[flagsmith] track error', e); }
}

const VARIANT_COPY = {
  control: () => ({ h: 'Game over', s: '' }),
  near_miss: (score, best) => score >= Math.max(3, best - 3)
    ? { h: 'That was so close!', s: `Only ${Math.max(1, best - score + 1)} block${best - score + 1 === 2 ? '' : 's'} from your best. One more try?` }
    : { h: 'That was so close!', s: 'The next block would have landed. One more try?' },
  social_proof: () => ({ h: 'Most players retry immediately.', s: 'Everyone is chasing their best right now. You too?' }),
};

// ---------------------------------------------------------------------------
// Audio — procedural WebAudio, no assets
// ---------------------------------------------------------------------------
let AC = null;
function audio() {
  if (!AC) { try { AC = new (window.AudioContext || window.webkitAudioContext)(); } catch (_) {} }
  if (AC && AC.state === 'suspended') AC.resume();
  return AC;
}
function tone(freq, dur, type = 'sine', gain = 0.2, when = 0, slide = 0) {
  const ac = audio(); if (!ac) return;
  const t = ac.currentTime + when;
  const o = ac.createOscillator(), g = ac.createGain();
  o.type = type; o.frequency.setValueAtTime(freq, t);
  if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(20, freq + slide), t + dur);
  g.gain.setValueAtTime(gain, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(ac.destination); o.start(t); o.stop(t + dur + 0.02);
}
function noise(dur, freq, gain = 0.25, when = 0, q = 1) {
  const ac = audio(); if (!ac) return;
  const t = ac.currentTime + when;
  const n = Math.floor(ac.sampleRate * dur);
  const buf = ac.createBuffer(1, n, ac.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / n);
  const src = ac.createBufferSource(); src.buffer = buf;
  const f = ac.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = freq; f.Q.value = q;
  const g = ac.createGain(); g.gain.value = gain;
  src.connect(f).connect(g).connect(ac.destination); src.start(t);
}
const SFX = {
  drop()   { tone(140, 0.12, 'sine', 0.5, 0, -60); noise(0.08, 300, 0.2); },
  slice()  { noise(0.22, 2400, 0.3, 0, 2.5); },
  perfect(c) { const base = 520 * Math.pow(1.059, Math.min(c, 12));
    tone(base, 0.16, 'sine', 0.3); tone(base * 1.5, 0.22, 'sine', 0.22, 0.05); },
  over()   { tone(320, 0.5, 'sawtooth', 0.16, 0, -240); tone(160, 0.7, 'sine', 0.25, 0.1, -110); },
  tap()    { tone(700, 0.05, 'sine', 0.12); },
};

// ---------------------------------------------------------------------------
// three.js scene
// ---------------------------------------------------------------------------
const canvas = document.getElementById('scene');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: !LITE });
renderer.setPixelRatio(LITE ? 1 : Math.min(devicePixelRatio, 2));
renderer.shadowMap.enabled = !LITE;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

const scene = new THREE.Scene();
scene.fog = new THREE.Fog(0x0b0e1a, 17, 44);

const camera = new THREE.PerspectiveCamera(38, 1, 0.1, 200);
const CAM_OFF = new THREE.Vector3(9, 9.5, 9);

const hemi = new THREE.HemisphereLight(0xbfd4ff, 0x30231d, 0.85);
scene.add(hemi);
const sun = new THREE.DirectionalLight(0xfff1dd, 2.2);
sun.position.set(6, 14, 4);
sun.castShadow = !LITE;
sun.shadow.mapSize.set(LITE ? 512 : 2048, LITE ? 512 : 2048);
sun.shadow.camera.left = -10; sun.shadow.camera.right = 10;
sun.shadow.camera.top = 16; sun.shadow.camera.bottom = -4;
sun.shadow.bias = -0.0004;
scene.add(sun);
const rim = new THREE.DirectionalLight(0x7fd4ff, 0.5);
rim.position.set(-8, 6, -6);
scene.add(rim);

// ground
const ground = new THREE.Mesh(
  new THREE.CylinderGeometry(30, 30, 0.5, 48),
  new THREE.MeshLambertMaterial({ color: 0x0d1024 })
);
ground.position.y = -0.75;
ground.receiveShadow = true;
scene.add(ground);

// bloom (soft glow on emissive bursts); falls back to plain rendering
let composer = null, bloomPass = null;
try {
  composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  bloomPass = new UnrealBloomPass(new THREE.Vector2(LITE ? 360 : 720, LITE ? 560 : 1120), 0.55, 0.7, 0.82);
  composer.addPass(bloomPass);
} catch (e) { composer = null; }

// gradient sky dome (two-color shader, lerped per frame)
const skyMat = new THREE.ShaderMaterial({
  side: THREE.BackSide, depthWrite: false, fog: false,
  uniforms: { top: { value: new THREE.Color(0x05060f) }, bottom: { value: new THREE.Color(0x1a2040) } },
  vertexShader: 'varying vec3 vP; void main(){ vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader: 'uniform vec3 top; uniform vec3 bottom; varying vec3 vP; void main(){ float h = normalize(vP).y * 0.5 + 0.5; gl_FragColor = vec4(mix(bottom, top, pow(h, 0.75)), 1.0); }',
});
const skyDome = new THREE.Mesh(new THREE.SphereGeometry(90, 24, 16), skyMat);
scene.add(skyDome);

// palette: hue drifts as the tower climbs (dawn -> noon -> dusk -> night)
function paletteFor(height) {
  const h = (0.62 + height * 0.012) % 1;         // block hue
  const skyH = (0.66 + height * 0.006) % 1;      // sky hue drifts slower
  const nightness = Math.min(1, height / 60);    // sky darkens with height
  return {
    block: new THREE.Color().setHSL(h, 0.72, 0.56),
    blockTop: new THREE.Color().setHSL(h, 0.85, 0.66),
    skyTop: new THREE.Color().setHSL(skyH, 0.6, 0.045 + (1 - nightness) * 0.02),
    skyBottom: new THREE.Color().setHSL((skyH + 0.06) % 1, 0.55, 0.13 - nightness * 0.05),
    fog: new THREE.Color().setHSL((skyH + 0.06) % 1, 0.5, 0.10 - nightness * 0.045),
  };
}

// ---------------------------------------------------------------------------
// Particles (custom burst pool)
// ---------------------------------------------------------------------------
const PARTICLE_TEX = (() => {
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.4, 'rgba(255,255,255,0.6)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad; g.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(c);
})();

const bursts = [];
function burst(pos, color, count = 46, power = 3.4) {
  const geo = new THREE.BufferGeometry();
  const p = new Float32Array(count * 3), v = [];
  for (let i = 0; i < count; i++) {
    p[i * 3] = pos.x; p[i * 3 + 1] = pos.y; p[i * 3 + 2] = pos.z;
    const a = Math.random() * Math.PI * 2, e = Math.random() * Math.PI - Math.PI / 2;
    const s = power * (0.4 + Math.random() * 0.8);
    v.push(new THREE.Vector3(Math.cos(a) * Math.cos(e) * s, Math.abs(Math.sin(e)) * s + 1.4, Math.sin(a) * Math.cos(e) * s));
  }
  geo.setAttribute('position', new THREE.BufferAttribute(p, 3));
  const mat = new THREE.PointsMaterial({
    size: 0.16, map: PARTICLE_TEX, transparent: true, depthWrite: false,
    blending: THREE.AdditiveBlending, color,
  });
  const pts = new THREE.Points(geo, mat);
  scene.add(pts);
  bursts.push({ pts, v, life: 1 });
}
function stepBursts(dt) {
  for (let i = bursts.length - 1; i >= 0; i--) {
    const b = bursts[i];
    b.life -= dt * 1.4;
    const arr = b.pts.geometry.attributes.position.array;
    for (let j = 0; j < b.v.length; j++) {
      b.v[j].y -= 9.8 * dt * 0.6;
      arr[j * 3] += b.v[j].x * dt; arr[j * 3 + 1] += b.v[j].y * dt; arr[j * 3 + 2] += b.v[j].z * dt;
    }
    b.pts.geometry.attributes.position.needsUpdate = true;
    b.pts.material.opacity = Math.max(0, b.life);
    if (b.life <= 0) {
      scene.remove(b.pts); b.pts.geometry.dispose(); b.pts.material.dispose();
      bursts.splice(i, 1);
    }
  }
}

// ---------------------------------------------------------------------------
// Game state
// ---------------------------------------------------------------------------
const tower = [];          // landed blocks {mesh, size:{x,z}, center:{x,z}}
const falling = [];        // sliced-off pieces {mesh, vel, spin, life}
let cur = null;            // moving block {mesh, axis, dir, t, speed}
let state = 'start';       // start | playing | over | maintenance
let score = 0, best = Number(localStorage.getItem('omt_best') || 0);
let combo = 0;
let camY = 0, shake = 0;
let servedCopy = null;

const blockGeo = new THREE.BoxGeometry(1, 1, 1);
function makeBlock(sx, sz, color) {
  const mat = new THREE.MeshLambertMaterial({ color });
  const m = new THREE.Mesh(blockGeo, mat);
  m.scale.set(sx, BLOCK.h, sz);
  m.castShadow = m.receiveShadow = true;
  return m;
}

function towerTopY() { return tower.length * BLOCK.h; }

function spawnMoving() {
  const prev = tower[tower.length - 1];
  const pal = paletteFor(tower.length);
  const axis = tower.length % 2 === 0 ? 'x' : 'z';
  const m = makeBlock(prev.size.x, prev.size.z, pal.block);
  m.material.color.copy(pal.block);
  const y = towerTopY() + BLOCK.h / 2;
  if (axis === 'x') { m.position.set(prev.center.x - RANGE, y, prev.center.z); }
  else { m.position.set(prev.center.x, y, prev.center.z - RANGE); }
  scene.add(m);
  cur = {
    mesh: m, axis, t: 0,
    speed: Math.min(tuning.maxSpeed, tuning.startSpeed + tower.length * tuning.speedRamp),
    dir: 1,
  };
}

function resetTower() {
  for (const b of tower) scene.remove(b.mesh);
  for (const f of falling) scene.remove(f.mesh);
  tower.length = 0; falling.length = 0;
  if (cur) { scene.remove(cur.mesh); cur = null; }
  const pal = paletteFor(0);
  const base = makeBlock(BLOCK.w, BLOCK.d, pal.block);
  base.position.set(0, BLOCK.h / 2, 0);
  scene.add(base);
  tower.push({ mesh: base, size: { x: BLOCK.w, z: BLOCK.d }, center: { x: 0, z: 0 } });
  score = 0; combo = 0;
  camY = 0;
  if (DEMO) {
    const n = parseInt(params.get('stack') || '0');
    if (n > 0) prestack(n);
  }
  updateHUD();
}

// ---------------------------------------------------------------------------
// HUD / UI
// ---------------------------------------------------------------------------
const $ = (id) => document.getElementById(id);
function updateHUD() {
  $('score').textContent = score;
  $('best').textContent = 'best ' + Math.max(best, score);
  if (combo >= 2) { $('combo').textContent = 'combo ×' + combo; }
}
function popCombo() {
  if (combo < 2) return;
  gsap.killTweensOf('#combo');
  gsap.fromTo('#combo', { opacity: 1, scale: 1.25 }, { opacity: 0.9, scale: 1, duration: 0.25 });
}
function toast(text) {
  const el = $('toast');
  el.textContent = text;
  gsap.killTweensOf(el);
  gsap.fromTo(el, { opacity: 1, scale: 0.6 }, { opacity: 0, scale: 1.15, duration: 0.8, ease: 'power2.out' });
}
function flash(alpha = 0.25) {
  gsap.fromTo('#flash', { opacity: alpha }, { opacity: 0, duration: 0.3 });
}

// ---------------------------------------------------------------------------
// Drop logic
// ---------------------------------------------------------------------------
function drop() {
  if (state !== 'playing' || !cur) return;
  const prev = tower[tower.length - 1];
  const axis = cur.axis;
  const m = cur.mesh;
  const prevSize = prev.size[axis], prevCenter = prev.center[axis];
  const pos = m.position[axis];
  const delta = pos - prevCenter;
  const absDelta = Math.abs(delta);
  const perfectAt = tuning.perfectWindow * prevSize;

  if (absDelta >= prevSize) {
    // full miss: the moving block falls, game over
    scene.remove(m);
    const f = {
      mesh: makeBlock(1, 1, m.material.color),
      vel: new THREE.Vector3(axis === 'x' ? cur.dir * 2.2 : 0, 1.5, axis === 'z' ? cur.dir * 2.2 : 0),
      spin: new THREE.Vector3(Math.random(), Math.random(), Math.random()).multiplyScalar(3),
      life: 2.2,
    };
    f.mesh.scale.copy(m.scale);
    f.mesh.position.copy(m.position);
    scene.add(f.mesh);
    falling.push(f);
    cur = null;
    SFX.over();
    gameOver();
    return;
  }

  const pal = paletteFor(tower.length);
  if (absDelta <= perfectAt) {
    // PERFECT: snap, combo, burst
    m.position[axis] = prevCenter;
    combo++;
    SFX.perfect(combo);
    toast(combo >= 3 ? `PERFECT ×${combo}` : 'PERFECT');
    burst(new THREE.Vector3(prevCenter, towerTopY() + BLOCK.h, prev.center[axis === 'x' ? 'z' : 'x']),
      pal.blockTop, 46 + combo * 6, 3.2 + combo * 0.25);
    flash(0.12);
    gsap.fromTo(m.scale, { y: BLOCK.h * 1.25 }, { y: BLOCK.h, duration: 0.28, ease: 'elastic.out(1.2, 0.5)' });
    m.material.emissive = pal.blockTop.clone().multiplyScalar(0.55);
    gsap.to(m.material.emissive, { r: 0, g: 0, b: 0, duration: 0.6 });
    if (combo > 0 && combo % tuning.growEvery === 0) {
      const g = tuning.growAmount;
      const growAxis = axis;
      const newSize = Math.min(BLOCK[axis === 'x' ? 'w' : 'd'], prevSize + g);
      m.scale[growAxis] = newSize;
      toast('BLOCK REGROWN');
    }
  } else {
    // slice the overhang
    combo = 0;
    const overlap = prevSize - absDelta;
    const cutSize = absDelta;
    const newCenter = prevCenter + delta / 2;
    const cutCenter = prevCenter + (delta > 0 ? prevSize / 2 + cutSize / 2 : -prevSize / 2 - cutSize / 2);

    // shrink landed block
    m.scale[axis] = overlap;
    m.position[axis] = newCenter;

    // the cut piece falls away
    const cut = makeBlock(1, 1, m.material.color);
    cut.scale.set(axis === 'x' ? cutSize : m.scale.x, BLOCK.h, axis === 'x' ? m.scale.z : cutSize);
    cut.position.copy(m.position);
    cut.position[axis] = cutCenter;
    scene.add(cut);
    falling.push({
      mesh: cut,
      vel: new THREE.Vector3(axis === 'x' ? Math.sign(delta) * 1.6 : 0, 0.6, axis === 'z' ? Math.sign(delta) * 1.6 : 0),
      spin: new THREE.Vector3(Math.random() * 2, Math.random() * 2, Math.random() * 2),
      life: 2.0,
    });
    SFX.drop(); SFX.slice();
    shake = Math.min(0.5, shake + 0.22);
  }

  const size = { x: m.scale.x, z: m.scale.z };
  const center = { x: m.position.x, z: m.position.z };
  tower.push({ mesh: m, size, center });
  cur = null;
  score++;
  if (score > best) { best = score; localStorage.setItem('omt_best', String(best)); }
  updateHUD(); popCombo();
  spawnMoving();
}

function gameOver() {
  state = 'over';
  const variant = servedVariant(); // records the exposure (unless DEMO)
  const copyFn = VARIANT_COPY[variant] || VARIANT_COPY.control;
  servedCopy = copyFn(score, best);
  $('goHead').textContent = servedCopy.h;
  $('goSub').textContent = servedCopy.s;
  $('goScore').textContent = score;
  setTimeout(() => $('gameover').classList.add('show'), 650);
  if (BOT) setTimeout(botPressAgain, 1600);
}

function startGame() {
  audio();
  $('start').classList.remove('show');
  $('gameover').classList.remove('show');
  $('hud').style.visibility = 'visible';
  resetTower();
  spawnMoving();
  state = 'playing';
  SFX.tap();
}

// ---------------------------------------------------------------------------
// Falling pieces + main loop
// ---------------------------------------------------------------------------
function stepFalling(dt) {
  for (let i = falling.length - 1; i >= 0; i--) {
    const f = falling[i];
    f.vel.y -= 9.8 * dt;
    f.mesh.position.addScaledVector(f.vel, dt);
    f.mesh.rotation.x += f.spin.x * dt;
    f.mesh.rotation.y += f.spin.y * dt;
    f.mesh.rotation.z += f.spin.z * dt;
    f.life -= dt;
    if (f.life < 0.8) {
      f.mesh.material.transparent = true;
      f.mesh.material.opacity = Math.max(0, f.life / 0.8);
    }
    if (f.life <= 0) { scene.remove(f.mesh); falling.splice(i, 1); }
  }
}

const clock = new THREE.Clock();
function tick() {
  requestAnimationFrame(tick);
  const dt = Math.min(0.05, clock.getDelta());

  if (state === 'playing' && cur) {
    cur.t += dt * cur.speed;
    const prev = tower[tower.length - 1];
    // triangle wave for constant-speed ping-pong
    const tri = Math.abs(((cur.t * 2 * cur.dir) % 4 + 4) % 4 - 2) - 1; // -1..1
    const offset = tri * RANGE;
    if (cur.axis === 'x') cur.mesh.position.x = prev.center.x + offset;
    else cur.mesh.position.z = prev.center.z + offset;
  }

  stepFalling(dt);
  stepBursts(dt);

  // sky + camera follow tower top
  const pal = paletteFor(tower.length);
  skyMat.uniforms.top.value.lerp(pal.skyTop, dt * 2);
  skyMat.uniforms.bottom.value.lerp(pal.skyBottom, dt * 2);
  skyDome.position.y = camY;
  scene.fog.color.lerp(pal.fog, dt * 2);
  const targetY = towerTopY();
  camY += (targetY - camY) * Math.min(1, dt * 3.2);
  shake = Math.max(0, shake - dt * 1.8);
  const sx = shake ? (Math.random() - 0.5) * shake * 0.3 : 0;
  const sz = shake ? (Math.random() - 0.5) * shake * 0.3 : 0;
  const dolly = 1 + Math.min(0.45, tower.length * 0.012); // pull back as the tower grows
  camera.position.set(CAM_OFF.x * dolly + sx, camY + CAM_OFF.y * dolly, CAM_OFF.z * dolly + sz);
  camera.lookAt(0, camY + 1.2, 0);
  sun.position.y = camY + 14;
  sun.target.position.set(0, camY, 0);
  sun.target.updateMatrixWorld();

  if (composer) composer.render();
  else renderer.render(scene, camera);
}

function resize() {
  const w = innerWidth, h = innerHeight;
  renderer.setSize(w, h);
  composer && composer.setSize(w, h);
  camera.aspect = w / h;
  // widen view on narrow screens
  camera.fov = w < h ? 52 : 38;
  camera.updateProjectionMatrix();
}
addEventListener('resize', resize);

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------
function press() {
  if (state === 'playing') drop();
}
addEventListener('pointerdown', (e) => {
  if (e.target.closest('button') || e.target.closest('a') || e.target.closest('#about')) return;
  press();
});
addEventListener('keydown', (e) => {
  if (e.code === 'Space' || e.code === 'Enter') {
    if ($('about').classList.contains('show')) return;
    if (state === 'start') startGame();
    else if (state === 'playing') press();
  }
});
$('startBtn').addEventListener('click', startGame);
$('againBtn').addEventListener('click', () => { trackPlayAgain(); startGame(); });
$('aboutLink').addEventListener('click', (e) => { e.preventDefault(); $('about').classList.add('show'); });
$('aboutLink2').addEventListener('click', (e) => { e.preventDefault(); $('about').classList.add('show'); });
$('aboutClose').addEventListener('click', () => $('about').classList.remove('show'));

// capture/test hook (no gameplay effect)
window.__game = { get cur() { return cur; }, tower, drop, get state() { return state; } };

// ---------------------------------------------------------------------------
// Bot mode (video capture): auto-start, play with human-ish timing, retry once
// ---------------------------------------------------------------------------
let botDrops = 0;
function botPressAgain() { $('againBtn').click(); }
function botLoop() {
  if (!BOT || state !== 'playing' || !cur) return;
  const prev = tower[tower.length - 1];
  const pos = cur.mesh.position[cur.axis];
  const target = prev.center[cur.axis];
  const err = Math.abs(pos - target);
  // deliberately imperfect: miss completely after ~14 blocks to reach game over
  const sabotage = botDrops >= 14;
  if ((!sabotage && err < 0.06) || (sabotage && err > prev.size[cur.axis] * 0.8)) {
    botDrops++;
    drop();
  }
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
function prestack(n) {
  // capture helper: silently build N blocks with slight offsets, no animation
  for (let i = 0; i < n - 1; i++) {
    const prev = tower[tower.length - 1];
    const pal = paletteFor(tower.length);
    const m = makeBlock(prev.size.x, prev.size.z, pal.block);
    const off = (Math.random() - 0.5) * 0.3;
    const axis = tower.length % 2 === 0 ? 'x' : 'z';
    m.position.set(prev.center.x + (axis === 'x' ? off : 0), towerTopY() + BLOCK.h / 2, prev.center.z + (axis === 'z' ? off : 0));
    scene.add(m);
    tower.push({ mesh: m, size: { x: m.scale.x, z: m.scale.z }, center: { x: m.position.x, z: m.position.z } });
    score++;
  }
  updateHUD();
}

(async function boot() {
  resize();
  resetTower();
  tick();
  await initFlags();
  if (!gameEnabled()) {
    state = 'maintenance';
    $('start').classList.remove('show');
    $('maintenance').classList.add('show');
    return;
  }
  if (BOT) {
    setTimeout(() => { startGame(); setInterval(botLoop, 16); }, 800);
  }
})();
