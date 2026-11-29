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
// Art direction: a night-city build site. Floors are lit storeys with
// procedural window facades, stacked over a wet reflective street, ringed by
// a foggy skyline, streetlamps and a crane with a blinking warning light.
// Rendering: three.js (vendored, no build step) + GSAP for motion.

import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { Reflector } from 'three/addons/objects/Reflector.js';

import flagsmith from '../../lib/flagsmith.mjs';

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
// Procedural textures — window facades, asphalt, glows
// ---------------------------------------------------------------------------
function canvasTex(w, h, draw) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

// A facade = a color map (dark concrete + window frames) and an emissive map
// (only the lit windows). warmRatio shifts lit windows from amber to cool.
function makeFacade(seed, warmRatio = 0.72) {
  let s = seed;
  const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  const COLS = 7, ROWS = 3;
  const color = canvasTex(512, 216, (g, W, H) => {
    const base = 26 + Math.floor(rnd() * 14);
    g.fillStyle = `rgb(${base},${base + 3},${base + 9})`;
    g.fillRect(0, 0, W, H);
    // faint floor slabs
    g.fillStyle = 'rgba(255,255,255,0.05)';
    for (let r = 0; r <= ROWS; r++) g.fillRect(0, Math.round(r * H / ROWS) - 1, W, 2);
    const cw = W / COLS, ch = H / ROWS;
    for (let cx = 0; cx < COLS; cx++) for (let ry = 0; ry < ROWS; ry++) {
      const x = cx * cw + cw * 0.18, y = ry * ch + ch * 0.16, w = cw * 0.64, h = ch * 0.68;
      g.fillStyle = 'rgba(6,8,14,0.9)';
      g.fillRect(x, y, w, h);
      if (rnd() < 0.12) { // dim ambient interior, barely on
        g.fillStyle = 'rgba(140,120,90,0.16)';
        g.fillRect(x, y, w, h);
      }
    }
  });
  const emissive = canvasTex(512, 216, (g, W, H) => {
    g.fillStyle = '#000'; g.fillRect(0, 0, W, H);
    const cw = W / COLS, ch = H / ROWS;
    for (let cx = 0; cx < COLS; cx++) for (let ry = 0; ry < ROWS; ry++) {
      const r = rnd();
      if (r > 0.42) continue; // most windows dark
      const warm = rnd() < warmRatio;
      const b = 0.35 + rnd() * 0.65;
      const x = cx * cw + cw * 0.18, y = ry * ch + ch * 0.16, w = cw * 0.64, h = ch * 0.68;
      g.fillStyle = warm
        ? `rgba(${Math.round(255 * b)},${Math.round(178 * b)},${Math.round(96 * b)},1)`
        : `rgba(${Math.round(150 * b)},${Math.round(196 * b)},${Math.round(255 * b)},1)`;
      g.fillRect(x, y, w, h);
      if (rnd() < 0.3) { // half-curtained window
        g.fillStyle = 'rgba(0,0,0,0.55)';
        g.fillRect(x, y, w, h * (0.3 + rnd() * 0.4));
      }
    }
  });
  return { color, emissive };
}

const FACADES = [];
for (let i = 0; i < 8; i++) FACADES.push(makeFacade(97 + i * 131, 0.72 - i * 0.03));
const FACADE_TINTS = [0xcfd4dd, 0xbfc7d6, 0xd8cfc0, 0xb2bccb, 0xc9c2b4, 0xbcc4d2, 0xd2c9bd, 0xc4ccd8];

const SKYLINE_TEX = (() => {
  const f = makeFacade(1234, 0.66);
  return f;
})();

const ASPHALT_TEX = canvasTex(256, 256, (g, W, H) => {
  g.fillStyle = '#070910'; g.fillRect(0, 0, W, H);
  for (let i = 0; i < 900; i++) {
    const a = Math.random() * 0.05;
    g.fillStyle = `rgba(200,210,230,${a})`;
    g.fillRect(Math.random() * W, Math.random() * H, 1.4, 1.4);
  }
});
ASPHALT_TEX.wrapS = ASPHALT_TEX.wrapT = THREE.RepeatWrapping;
ASPHALT_TEX.repeat.set(9, 9);

const GLOW_TEX = (() => {
  const t = canvasTex(128, 128, (g) => {
    const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(0.35, 'rgba(255,255,255,0.5)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grad; g.fillRect(0, 0, 128, 128);
  });
  return t;
})();

const CONE_TEX = canvasTex(64, 256, (g, W, H) => {
  const grad = g.createLinearGradient(0, 0, 0, H);
  grad.addColorStop(0, 'rgba(255,255,255,0.85)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad; g.fillRect(0, 0, W, H);
});

// ---------------------------------------------------------------------------
// three.js scene — night build site
// ---------------------------------------------------------------------------
const canvas = document.getElementById('scene');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: !LITE });
renderer.setPixelRatio(LITE ? 1 : Math.min(devicePixelRatio, 2));
renderer.shadowMap.enabled = !LITE;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.12;

const scene = new THREE.Scene();
scene.fog = new THREE.FogExp2(0x0a1020, 0.019);

const camera = new THREE.PerspectiveCamera(38, 1, 0.1, 240);
const CAM_OFF = new THREE.Vector3(9.5, 9.0, 9.5);

// lighting: cool moon key + warm site lights
const hemi = new THREE.HemisphereLight(0x44598c, 0x10121c, 0.95);
scene.add(hemi);
const moonLight = new THREE.DirectionalLight(0x9db8ff, 1.5);
moonLight.position.set(-14, 22, -10);
moonLight.castShadow = !LITE;
moonLight.shadow.mapSize.set(LITE ? 512 : 2048, LITE ? 512 : 2048);
moonLight.shadow.camera.left = -12; moonLight.shadow.camera.right = 12;
moonLight.shadow.camera.top = 18; moonLight.shadow.camera.bottom = -4;
moonLight.shadow.bias = -0.0004;
scene.add(moonLight);
const rim = new THREE.DirectionalLight(0x6fb7ff, 0.55);
rim.position.set(10, 7, -12);
scene.add(rim);
// warm uplight from the site itself
const siteGlow = new THREE.PointLight(0xffa95c, 44, 26, 2);
siteGlow.position.set(0, 1.4, 0);
scene.add(siteGlow);
// perfect-drop flash light (reused)
const flashLight = new THREE.PointLight(0xffd9a0, 0, 16, 2);
scene.add(flashLight);

// wet street: real planar reflection under a dimming asphalt overlay
if (!LITE) {
  const reflector = new Reflector(new THREE.CircleGeometry(34, 48), {
    textureWidth: 512, textureHeight: 512,
    color: 0x8b96ad, clipBias: 0.003,
  });
  reflector.rotation.x = -Math.PI / 2;
  reflector.position.y = 0.0;
  scene.add(reflector);
}
const asphalt = new THREE.Mesh(
  new THREE.CircleGeometry(34, 48),
  new THREE.MeshStandardMaterial({
    map: ASPHALT_TEX, color: 0x6a7387, roughness: 0.55, metalness: 0.35,
    transparent: true, opacity: LITE ? 1 : 0.55,
  })
);
asphalt.rotation.x = -Math.PI / 2;
asphalt.position.y = 0.012;
asphalt.receiveShadow = true;
scene.add(asphalt);
const outerGround = new THREE.Mesh(
  new THREE.CircleGeometry(120, 32),
  new THREE.MeshBasicMaterial({ color: 0x05070d })
);
outerGround.rotation.x = -Math.PI / 2;
outerGround.position.y = -0.02;
scene.add(outerGround);

// night sky dome
const skyMat = new THREE.ShaderMaterial({
  side: THREE.BackSide, depthWrite: false, fog: false,
  uniforms: {
    top: { value: new THREE.Color(0x030510) },
    bottom: { value: new THREE.Color(0x16213c) },
    warm: { value: new THREE.Color(0x2a1a2e) },  // horizon city-glow
  },
  vertexShader: 'varying vec3 vP; void main(){ vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader: `uniform vec3 top; uniform vec3 bottom; uniform vec3 warm; varying vec3 vP;
    void main(){
      float h = normalize(vP).y * 0.5 + 0.5;
      vec3 base = mix(bottom, top, pow(clamp(h * 1.35, 0.0, 1.0), 0.72));
      float horizon = pow(1.0 - abs(normalize(vP).y), 6.0);
      gl_FragColor = vec4(base + warm * horizon, 1.0);
    }`,
});
const skyDome = new THREE.Mesh(new THREE.SphereGeometry(110, 24, 16), skyMat);
scene.add(skyDome);
// game-over dawn shift targets
const skyTargets = { bottom: new THREE.Color(0x16213c), warm: new THREE.Color(0x2a1a2e) };

// stars
{
  const N = LITE ? 250 : 600;
  const p = new Float32Array(N * 3);
  for (let i = 0; i < N; i++) {
    const a = Math.random() * Math.PI * 2, e = Math.random() * Math.PI * 0.42 + 0.08;
    const r = 100;
    p[i * 3] = Math.cos(a) * Math.cos(e) * r;
    p[i * 3 + 1] = Math.sin(e) * r;
    p[i * 3 + 2] = Math.sin(a) * Math.cos(e) * r;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(p, 3));
  const m = new THREE.PointsMaterial({
    size: 0.7, map: GLOW_TEX, transparent: true, opacity: 0.9,
    blending: THREE.AdditiveBlending, depthWrite: false, color: 0xcfd9ff, fog: false, sizeAttenuation: true,
  });
  scene.add(new THREE.Points(g, m));
}

// moon: glowing disc + halo (bloom does the rest)
{
  const moon = new THREE.Mesh(
    new THREE.CircleGeometry(3.4, 32),
    new THREE.MeshBasicMaterial({ color: 0xffffff, fog: false })
  );
  moon.position.set(-42, 52, -68);
  moon.lookAt(0, 10, 0);
  scene.add(moon);
  const halo = new THREE.Sprite(new THREE.SpriteMaterial({
    map: GLOW_TEX, color: 0xaec4ff, transparent: true, opacity: 0.65,
    blending: THREE.AdditiveBlending, depthWrite: false, fog: false,
  }));
  halo.scale.setScalar(26);
  halo.position.copy(moon.position);
  scene.add(halo);
}

// skyline ring: instanced dark towers with lit windows in the fog
{
  const N = LITE ? 46 : 96;
  const geo = new THREE.BoxGeometry(1, 1, 1);
  const mat = new THREE.MeshStandardMaterial({
    color: 0x46506a, roughness: 0.9,
    emissiveMap: SKYLINE_TEX.emissive, emissive: 0xffffff, emissiveIntensity: 1.15,
  });
  const roofMat = new THREE.MeshStandardMaterial({ color: 0x1c2230, roughness: 0.95 });
  const mats = [mat, mat, roofMat, roofMat, mat, mat];
  const inst = new THREE.InstancedMesh(geo, mats, N);
  const M = new THREE.Matrix4(), P = new THREE.Vector3(), Q = new THREE.Quaternion(), S = new THREE.Vector3();
  for (let i = 0; i < N; i++) {
    const a = (i / N) * Math.PI * 2 + Math.random() * 0.06;
    const r = 46 + Math.random() * 40;
    const w = 4 + Math.random() * 7, h = 5 + Math.random() * 13, d = 4 + Math.random() * 7;
    P.set(Math.cos(a) * r, h / 2 - 0.1, Math.sin(a) * r);
    Q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.random() * Math.PI);
    S.set(w, h, d);
    M.compose(P, Q, S);
    inst.setMatrixAt(i, M);
  }
  inst.instanceMatrix.needsUpdate = true;
  scene.add(inst);
}

// streetlamps: pole + warm head + visible cone + point light
const lampCones = [];
function streetlamp(x, z) {
  const g = new THREE.Group();
  const poleMat = new THREE.MeshStandardMaterial({ color: 0x2a2f3c, roughness: 0.6, metalness: 0.6 });
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.09, 5.4, 8), poleMat);
  pole.position.y = 2.7;
  g.add(pole);
  const arm = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.07, 0.07), poleMat);
  arm.position.set(0.4 * -Math.sign(x || 1), 5.35, 0);
  g.add(arm);
  const headMat = new THREE.MeshStandardMaterial({
    color: 0x1a1d26, emissive: 0xffb15e, emissiveIntensity: 3.4, roughness: 0.4,
  });
  const head = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.12, 0.16), headMat);
  head.position.set(0.8 * -Math.sign(x || 1), 5.3, 0);
  g.add(head);
  const cone = new THREE.Mesh(
    new THREE.ConeGeometry(1.7, 5.3, 20, 1, true),
    new THREE.MeshBasicMaterial({
      color: 0xffb15e, alphaMap: CONE_TEX, transparent: true, opacity: 0.16,
      blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
    })
  );
  cone.position.set(head.position.x, 2.65, 0);
  g.add(cone);
  lampCones.push(cone);
  if (!LITE) {
    const pl = new THREE.PointLight(0xffa95c, 34, 22, 2);
    pl.position.copy(head.position);
    g.add(pl);
  }
  g.position.set(x, 0, z);
  g.rotation.y = Math.atan2(x, z); // arm leans toward the site
  scene.add(g);
}
streetlamp(6.4, 3.2);
streetlamp(-5.4, 5.4);
streetlamp(2.2, -6.8);

// construction crane behind the tower, red warning light blinking
let craneBeacon;
{
  const g = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({ color: 0x232833, roughness: 0.7, metalness: 0.4 });
  const mast = new THREE.Mesh(new THREE.BoxGeometry(0.55, 15, 0.55), mat);
  mast.position.y = 7.5;
  g.add(mast);
  const jib = new THREE.Mesh(new THREE.BoxGeometry(9.5, 0.4, 0.4), mat);
  jib.position.set(3.4, 14.6, 0);
  g.add(jib);
  const counter = new THREE.Mesh(new THREE.BoxGeometry(2.8, 0.5, 0.5), mat);
  counter.position.set(-1.9, 14.6, 0);
  g.add(counter);
  const apex = new THREE.Mesh(new THREE.BoxGeometry(0.3, 1.8, 0.3), mat);
  apex.position.y = 15.6;
  g.add(apex);
  const tie1 = new THREE.Mesh(new THREE.BoxGeometry(0.06, 6.4, 0.06), mat);
  tie1.position.set(3.9, 15.0, 0); tie1.rotation.z = -1.12;
  g.add(tie1);
  const tie2 = new THREE.Mesh(new THREE.BoxGeometry(0.06, 3.6, 0.06), mat);
  tie2.position.set(-1.5, 15.2, 0); tie2.rotation.z = 0.94;
  g.add(tie2);
  const hookCable = new THREE.Mesh(new THREE.BoxGeometry(0.03, 3.2, 0.03), mat);
  hookCable.position.set(6.6, 12.9, 0);
  g.add(hookCable);
  const hook = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.3, 0.3), mat);
  hook.position.set(6.6, 11.2, 0);
  g.add(hook);
  craneBeacon = new THREE.Mesh(
    new THREE.SphereGeometry(0.14, 10, 10),
    new THREE.MeshStandardMaterial({ color: 0x1a0505, emissive: 0xff2a22, emissiveIntensity: 4 })
  );
  craneBeacon.position.set(8.1, 14.85, 0);
  g.add(craneBeacon);
  g.position.set(-8.5, 0, -10.5);
  g.rotation.y = 0.5;
  scene.add(g);
}

// drifting dust / bokeh in the lamplight
let dust, dustVel;
{
  const N = LITE ? 60 : 150;
  const p = new Float32Array(N * 3);
  dustVel = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    p[i * 3] = (Math.random() - 0.5) * 26;
    p[i * 3 + 1] = Math.random() * 16;
    p[i * 3 + 2] = (Math.random() - 0.5) * 26;
    dustVel[i] = 0.12 + Math.random() * 0.3;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(p, 3));
  const m = new THREE.PointsMaterial({
    size: 0.07, map: GLOW_TEX, transparent: true, opacity: 0.55,
    blending: THREE.AdditiveBlending, depthWrite: false, color: 0xffd9a8,
  });
  dust = new THREE.Points(g, m);
  scene.add(dust);
}

// bloom (soft glow on windows and bursts); falls back to plain rendering
let composer = null, bloomPass = null;
try {
  composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  bloomPass = new UnrealBloomPass(new THREE.Vector2(LITE ? 360 : 720, LITE ? 560 : 1120), 0.72, 0.62, 0.74);
  composer.addPass(bloomPass);
} catch (e) { composer = null; }

// ---------------------------------------------------------------------------
// Particles (custom burst pool)
// ---------------------------------------------------------------------------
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
    size: 0.16, map: GLOW_TEX, transparent: true, depthWrite: false,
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
const pointer = { x: 0, y: 0 };          // normalized -1..1 for parallax
const par = { x: 0, y: 0 };              // smoothed parallax offset

const blockGeo = new THREE.BoxGeometry(1, 1, 1);
const ROOF_MAT = new THREE.MeshStandardMaterial({ color: 0x141821, roughness: 0.95, metalness: 0.05 });
const UNDER_MAT = new THREE.MeshStandardMaterial({ color: 0x0d1017, roughness: 1 });

let facadeIdx = 0;
function makeBlock(sx, sz) {
  const f = FACADES[facadeIdx % FACADES.length];
  const tint = FACADE_TINTS[facadeIdx % FACADE_TINTS.length];
  facadeIdx++;
  const side = new THREE.MeshStandardMaterial({
    map: f.color, emissiveMap: f.emissive,
    emissive: 0xffffff, emissiveIntensity: 1.35,
    color: tint, roughness: 0.85, metalness: 0.08,
  });
  const mats = [side, side, ROOF_MAT, UNDER_MAT, side, side];
  const m = new THREE.Mesh(blockGeo, mats);
  m.scale.set(sx, BLOCK.h, sz);
  m.castShadow = m.receiveShadow = true;
  return m;
}
function pulseFacade(mesh, peak = 2.8, dur = 0.55) {
  for (const mat of mesh.material) {
    if (!mat.emissiveMap) continue;
    gsap.fromTo(mat, { emissiveIntensity: peak }, { emissiveIntensity: 1.35, duration: dur, ease: 'power2.out' });
  }
}

function towerTopY() { return tower.length * BLOCK.h; }

function spawnMoving() {
  const prev = tower[tower.length - 1];
  const axis = tower.length % 2 === 0 ? 'x' : 'z';
  const m = makeBlock(prev.size.x, prev.size.z);
  const y = towerTopY() + BLOCK.h / 2;
  if (axis === 'x') { m.position.set(prev.center.x - RANGE, y + 5.5, prev.center.z); }
  else { m.position.set(prev.center.x, y + 5.5, prev.center.z - RANGE); }
  scene.add(m);
  // crane-style entry: the floor lowers into its swing height
  gsap.to(m.position, { y, duration: 0.85, ease: 'power2.out' });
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
  facadeIdx = 0;
  const base = makeBlock(BLOCK.w, BLOCK.d);
  base.position.set(0, BLOCK.h / 2, 0);
  scene.add(base);
  tower.push({ mesh: base, size: { x: BLOCK.w, z: BLOCK.d }, center: { x: 0, z: 0 } });
  score = 0; combo = 0;
  camY = 0;
  // reset sky to night
  skyTargets.bottom.set(0x16213c);
  skyTargets.warm.set(0x2a1a2e);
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
  gsap.fromTo(el, { opacity: 1, scale: 0.6, y: 14 }, { opacity: 0, scale: 1.08, y: 0, duration: 0.9, ease: 'power2.out' });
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
      mesh: makeBlock(1, 1),
      vel: new THREE.Vector3(axis === 'x' ? cur.dir * 2.2 : 0, 1.5, axis === 'z' ? cur.dir * 2.2 : 0),
      spin: new THREE.Vector3(Math.random(), Math.random(), Math.random()).multiplyScalar(3),
      life: 3.2, bounced: false,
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

  if (absDelta <= perfectAt) {
    // PERFECT: snap, combo, burst
    m.position[axis] = prevCenter;
    combo++;
    SFX.perfect(combo);
    toast(combo >= 3 ? `PERFECT ×${combo}` : 'PERFECT');
    const hit = new THREE.Vector3(m.position.x, towerTopY() + BLOCK.h, m.position.z);
    burst(hit, new THREE.Color(0xffc879), 52 + combo * 6, 3.4 + combo * 0.25);
    flash(0.1);
    // warm light flare at the impact point
    flashLight.position.copy(hit);
    gsap.killTweensOf(flashLight);
    gsap.fromTo(flashLight, { intensity: 95 }, { intensity: 0, duration: 0.55, ease: 'power2.out' });
    pulseFacade(m, 2.9);
    gsap.fromTo(m.scale, { y: BLOCK.h * 1.25 }, { y: BLOCK.h, duration: 0.3, ease: 'elastic.out(1.2, 0.5)' });
    if (combo > 0 && combo % tuning.growEvery === 0) {
      const g = tuning.growAmount;
      const growAxis = axis;
      const newSize = Math.min(BLOCK[axis === 'x' ? 'w' : 'd'], prevSize + g);
      m.scale[growAxis] = newSize;
      toast('FLOOR REGROWN');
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
    const cut = makeBlock(1, 1);
    cut.scale.set(axis === 'x' ? cutSize : m.scale.x, BLOCK.h, axis === 'x' ? m.scale.z : cutSize);
    cut.position.copy(m.position);
    cut.position[axis] = cutCenter;
    scene.add(cut);
    falling.push({
      mesh: cut,
      vel: new THREE.Vector3(axis === 'x' ? Math.sign(delta) * 1.7 : 0, 0.6, axis === 'z' ? Math.sign(delta) * 1.7 : 0),
      spin: new THREE.Vector3(Math.random() * 2.4, Math.random() * 2.4, Math.random() * 2.4),
      life: 3.2, bounced: false,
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
  // the night lets up a little: pre-dawn glow creeps onto the horizon
  skyTargets.bottom.set(0x2c2140);
  skyTargets.warm.set(0x7a3f2e);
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
    const halfH = BLOCK.h / 2;
    if (!f.bounced && f.mesh.position.y - halfH <= 0.02 && f.vel.y < 0) {
      // bounce off the street with a spark burst
      f.bounced = true;
      f.mesh.position.y = halfH + 0.02;
      f.vel.y = Math.abs(f.vel.y) * 0.32;
      f.vel.x *= 0.55; f.vel.z *= 0.55;
      f.spin.multiplyScalar(0.45);
      burst(f.mesh.position.clone(), new THREE.Color(0xffb15e), 18, 1.6);
    } else if (f.bounced && f.mesh.position.y - halfH <= 0.02 && f.vel.y < 0) {
      f.vel.y = 0; f.spin.multiplyScalar(0.8);
    }
    if (f.life < 0.9) {
      for (const mat of f.mesh.material) { mat.transparent = true; mat.opacity = Math.max(0, f.life / 0.9); }
    }
    if (f.life <= 0) { scene.remove(f.mesh); falling.splice(i, 1); }
  }
}

const clock = new THREE.Clock();
let elapsed = 0;
function tick() {
  requestAnimationFrame(tick);
  const dt = Math.min(0.05, clock.getDelta());
  elapsed += dt;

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

  // crane beacon blink + lamp cone shimmer + dust drift
  if (craneBeacon) {
    const on = (Math.sin(elapsed * 2.2) > 0.2);
    craneBeacon.material.emissiveIntensity = on ? 4.5 : 0.25;
  }
  for (let i = 0; i < lampCones.length; i++) {
    lampCones[i].material.opacity = 0.15 + Math.sin(elapsed * 1.3 + i * 2.1) * 0.02;
  }
  if (dust) {
    const arr = dust.geometry.attributes.position.array;
    for (let i = 0; i < dustVel.length; i++) {
      arr[i * 3 + 1] += dustVel[i] * dt;
      arr[i * 3] += Math.sin(elapsed * 0.6 + i) * 0.02 * dt * 8;
      if (arr[i * 3 + 1] > 17) arr[i * 3 + 1] = 0.2;
    }
    dust.geometry.attributes.position.needsUpdate = true;
  }

  // sky eases toward its targets (night -> pre-dawn on game over)
  skyMat.uniforms.bottom.value.lerp(skyTargets.bottom, dt * 0.8);
  skyMat.uniforms.warm.value.lerp(skyTargets.warm, dt * 0.8);
  skyDome.position.y = camY;

  // camera: dolly with height, pointer parallax, idle sway, impact shake
  const targetY = towerTopY();
  camY += (targetY - camY) * Math.min(1, dt * 3.2);
  shake = Math.max(0, shake - dt * 1.8);
  par.x += (pointer.x - par.x) * Math.min(1, dt * 3.5);
  par.y += (pointer.y - par.y) * Math.min(1, dt * 3.5);
  const sx = shake ? (Math.random() - 0.5) * shake * 0.3 : 0;
  const sz = shake ? (Math.random() - 0.5) * shake * 0.3 : 0;
  const dolly = 1 + Math.min(0.45, tower.length * 0.012);
  const swayA = elapsed * 0.11;
  const swayX = Math.sin(swayA) * 0.35, swayZ = Math.cos(swayA * 0.8) * 0.35;
  camera.position.set(
    CAM_OFF.x * dolly + par.x * 1.5 + swayX + sx,
    camY + CAM_OFF.y * dolly + par.y * 0.9,
    CAM_OFF.z * dolly + swayZ + sz
  );
  camera.lookAt(par.x * 0.6, camY + 1.2 + par.y * 0.4, 0);
  moonLight.position.set(-14, camY + 22, -10);
  moonLight.target.position.set(0, camY, 0);
  moonLight.target.updateMatrixWorld();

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
addEventListener('pointermove', (e) => {
  pointer.x = (e.clientX / innerWidth) * 2 - 1;
  pointer.y = -((e.clientY / innerHeight) * 2 - 1);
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
    const m = makeBlock(prev.size.x, prev.size.z);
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
