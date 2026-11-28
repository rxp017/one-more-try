// ONE MORE TRY — a one-tap stacking game running a live Flagsmith experiment.
// The game-over message is served by a multivariate Flagsmith flag; Flagsmith
// Experimentation measures which message makes players tap "Play again".

import flagsmith from './lib/flagsmith.mjs';

const CONFIG = {
  environmentID: 'DqFcT5P6Q8M7FMbKiXWpVs', // public client-side SDK key (safe to expose)
  experimentFlag: 'gameover_message',
  conversionEvent: 'play_again',
  retryWindowMs: 10000,
};

// ---------- identity ----------
function visitorId() {
  let id = localStorage.getItem('omt_visitor');
  if (!id) {
    id = (crypto.randomUUID ? crypto.randomUUID() : 'v_' + Math.random().toString(36).slice(2) + Date.now().toString(36));
    localStorage.setItem('omt_visitor', id);
  }
  return id;
}

// ---------- flagsmith ----------
let flagsReady = false;
async function initFlags() {
  try {
    await flagsmith.init({ environmentID: CONFIG.environmentID, enableEvents: true });
    await flagsmith.identify(visitorId());
    flagsReady = true;
  } catch (e) {
    console.warn('[flagsmith] init failed, game continues with control variant', e);
  }
  // Flush buffered events when the page hides or closes.
  const flush = () => { try { flagsmith.flushEvents(); } catch (_) {} };
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(); });
  window.addEventListener('pagehide', flush);
}

// Called exactly when the game-over screen is displayed: evaluating the
// experiment flag here records the exposure with Flagsmith.
function servedVariant() {
  if (!flagsReady) return { value: 'control', inExperiment: false };
  try {
    const flag = flagsmith.getExperimentFlag(CONFIG.experimentFlag);
    if (flag && flag.value) return { value: String(flag.value), inExperiment: true };
  } catch (e) { console.warn('[flagsmith] experiment flag error', e); }
  return { value: 'control', inExperiment: false };
}

function trackPlayAgain() {
  if (!flagsReady) return;
  try { flagsmith.trackEvent(CONFIG.conversionEvent); } catch (e) { console.warn('[flagsmith] track error', e); }
}

// ---------- procedural SFX (WebAudio, no assets) ----------
// Also mirrored offline by tools/sfx.py for the demo-video mix.
let AC = null;
function audio() {
  if (!AC) { try { AC = new (window.AudioContext || window.webkitAudioContext)(); } catch (_) {} }
  if (AC && AC.state === 'suspended') AC.resume();
  return AC;
}
function tone(freq, dur, type = 'sine', gain = 0.16, when = 0, slide = 0) {
  const ac = audio(); if (!ac) return;
  const t0 = ac.currentTime + when;
  const o = ac.createOscillator(), g = ac.createGain();
  o.type = type; o.frequency.setValueAtTime(freq, t0);
  if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(30, freq + slide), t0 + dur);
  g.gain.setValueAtTime(gain, t0);
  g.gain.exponentialRampToValueAtTime(0.0008, t0 + dur);
  o.connect(g).connect(ac.destination);
  o.start(t0); o.stop(t0 + dur + 0.02);
}
function noiseHit(dur = 0.08, gain = 0.1, cutoff = 900) {
  const ac = audio(); if (!ac) return;
  const n = Math.floor(ac.sampleRate * dur);
  const buf = ac.createBuffer(1, n, ac.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / n);
  const src = ac.createBufferSource(); src.buffer = buf;
  const f = ac.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = cutoff;
  const g = ac.createGain(); g.gain.value = gain;
  src.connect(f).connect(g).connect(ac.destination);
  src.start();
}
const SFX = {
  drop:    () => { tone(140, 0.11, 'triangle', 0.2, 0, -60); noiseHit(0.05, 0.07, 1400); },
  perfect: () => { tone(660, 0.09, 'sine', 0.14); tone(990, 0.16, 'sine', 0.12, 0.07); },
  cut:     () => { noiseHit(0.22, 0.09, 700); tone(90, 0.25, 'sine', 0.08, 0, -40); },
  over:    () => { tone(110, 0.5, 'sawtooth', 0.12, 0, -70); tone(55, 0.6, 'sine', 0.18, 0.05, -20); },
  tap:     () => { tone(440, 0.05, 'sine', 0.08); },
};
// event log used to sync the demo-video audio mix
window.__omtEvents = [];
function logEv(name) { if (AUTO) window.__omtEvents.push([name, Math.round(performance.now())]); }

// ---------- tiny utils ----------
const params = new URLSearchParams(location.search);
const AUTO = params.get('auto') === '1';
const AUTO_DIE_AFTER = parseInt(params.get('die_after') || '18', 10);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, t) => a + (b - a) * t;
const easeOutCubic = t => 1 - Math.pow(1 - t, 3);

// ---------- canvas ----------
const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
let W = 0, H = 0, DPR = 1;
function resize() {
  DPR = Math.min(window.devicePixelRatio || 1, 2);
  W = window.innerWidth; H = window.innerHeight;
  canvas.width = W * DPR; canvas.height = H * DPR;
  canvas.style.width = W + 'px'; canvas.style.height = H + 'px';
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
}
window.addEventListener('resize', resize);
resize();

// ---------- world projection ----------
// World: x (left-right), y (into screen), z (up).  Block i sits at z = i*BLOCK_H.
const BLOCK_H = 34;
// y axis drawn up-left; depth (d*ISO_Y) must stay below BLOCK_H so aligned
// blocks fully hide the top face of the block underneath
const ISO_X = 0.18, ISO_Y = 0.105;
const origin = { x: 0, y: 0 };          // set per-frame from camera
let camZ = 0, camZTarget = 0;

function project(x, y, z) {
  return {
    x: origin.x + (x - y * ISO_X) * 1,
    y: origin.y + (-z) - (y * ISO_Y),
  };
}

// ---------- game state ----------
const BASE_W = Math.min(200, W * 0.5);
const BASE_D = BASE_W;
const START_SPEED = 150;   // world units / s
const SPEED_RAMP = 9;
const MAX_SPEED = 460;
const PERFECT_TOL = 9;

let state = 'menu';        // menu | playing | dying | over
let tower = [];            // {x,y,w,d, hue, perfect}
let moving = null;         // {x,y,w,d, axis:'x'|'y', dir, pos, hue}
let cutPieces = [];        // falling debris
let particles = [];
let score = 0, best = parseInt(localStorage.getItem('omt_best') || '0', 10);
let combo = 0;
let shake = 0;
let flash = 0;             // white flash on perfect
let level = 0;
let gameOverAt = 0;
let currentVariant = 'control';

const hueFor = i => (188 + i * 7) % 360;

function resetTower() {
  tower = [{ x: 0, y: 0, w: BASE_W, d: BASE_D, hue: hueFor(0), perfect: false }];
  cutPieces = []; particles = [];
  score = 0; combo = 0; level = 0; shake = 0; flash = 0;
  camZ = 0; camZTarget = 0;
  spawnMoving();
  updateHud();
}

function top() { return tower[tower.length - 1]; }

function spawnMoving() {
  const t = top();
  const axis = (tower.length % 2 === 0) ? 'x' : 'y';
  const spawnOff = Math.max(W, H) * 0.6 + 200;
  moving = {
    x: t.x, y: t.y, w: t.w, d: t.d,
    axis, dir: 1,
    pos: -spawnOff / 2,
    hue: hueFor(tower.length),
    autoWin: 3 + Math.random() * 24, // autopilot aim jitter: some perfect, some shave
  };
  level = tower.length;
}

function speed() { return Math.min(START_SPEED + level * SPEED_RAMP, MAX_SPEED); }

function drop() {
  if (state !== 'playing' || !moving) return;
  const t = top();
  const m = moving;
  let off, size;
  if (m.axis === 'x') { off = (m.x + m.pos) - t.x; size = m.w; }
  else { off = (m.y + m.pos) - t.y; size = m.d; }

  if (Math.abs(off) <= PERFECT_TOL) {
    // perfect: snap, maybe regrow a little
    combo++;
    const regrow = Math.min(combo * 2, 12);
    if (m.axis === 'x') { m.x = t.x; m.w = Math.min(m.w + regrow, BASE_W); }
    else { m.y = t.y; m.d = Math.min(m.d + regrow, BASE_D); }
    placeBlock(m, true);
  } else if (Math.abs(off) >= size) {
    // total miss
    gameOver();
    return;
  } else {
    combo = 0;
    // split: keep overlap, cut the rest
    let keep, cut, cutOff;
    if (m.axis === 'x') {
      const newX = off > 0 ? t.x : m.x + m.pos;
      const newW = size - Math.abs(off);
      keep = { ...m, x: newX, w: newW };
      cut = { x: off > 0 ? newX + newW : t.x, y: m.y, w: size - newW, d: m.d, hue: m.hue };
      cutOff = off > 0 ? 1 : -1;
    } else {
      const newY = off > 0 ? t.y : m.y + m.pos;
      const newD = size - Math.abs(off);
      keep = { ...m, y: newY, d: newD };
      cut = { x: m.x, y: off > 0 ? newY + newD : t.y, w: m.w, d: size - newD, hue: m.hue };
      cutOff = off > 0 ? 1 : -1;
    }
    spawnCut(cut, m.axis, cutOff);
    placeBlock(keep, false);
  }
}

function placeBlock(m, perfect) {
  tower.push({ x: m.x, y: m.y, w: m.w, d: m.d, hue: m.hue, perfect });
  score++;
  if (score > best) { best = score; localStorage.setItem('omt_best', String(best)); }
  if (perfect) { flash = 1; burst(top()); showCombo(); SFX.perfect(); logEv('perfect'); }
  else { shake = Math.min(shake + 5, 9); SFX.drop(); logEv('drop'); }
  camZTarget = (tower.length - 1) * BLOCK_H;
  updateHud();
  if (AUTO && tower.length - 1 >= AUTO_DIE_AFTER) { gameOver(); return; }
  spawnMoving();
}

function spawnCut(c, axis, dirSign) {
  SFX.cut(); logEv('cut');
  cutPieces.push({
    ...c,
    vx: axis === 'x' ? dirSign * (60 + Math.random() * 60) : 0,
    vy: axis === 'y' ? dirSign * (60 + Math.random() * 60) : 0,
    vz: 30,
    rot: 0, rotV: dirSign * (1.5 + Math.random()),
    life: 1,
  });
  shake = Math.min(shake + 4, 8);
}

function burst(b) {
  const p = project(b.x + b.w / 2, b.y + b.d / 2, (tower.length) * BLOCK_H);
  for (let i = 0; i < 26; i++) {
    const a = Math.random() * Math.PI * 2, s = 60 + Math.random() * 220;
    particles.push({
      x: p.x, y: p.y,
      vx: Math.cos(a) * s, vy: Math.sin(a) * s - 60,
      life: 1, size: 2 + Math.random() * 3.5,
      hue: b.hue,
    });
  }
}

function gameOver() {
  state = 'over';
  SFX.over(); logEv('over');
  gameOverAt = performance.now();
  const served = servedVariant();           // <-- Flagsmith exposure recorded here
  currentVariant = served.value;
  showGameOver();
}

// ---------- UI ----------
const $ = id => document.getElementById(id);
function updateHud() {
  $('score').textContent = score;
  $('bestVal').textContent = best;
}
function showCombo() {
  if (combo < 2) return;
  const el = $('combo');
  el.textContent = combo === 2 ? 'PERFECT' : `PERFECT x${combo}`;
  el.classList.remove('pop'); void el.offsetWidth; el.classList.add('pop');
}

const VARIANT_COPY = {
  near_miss: (score, best) => {
    const gap = best - score;
    if (gap > 0 && best > 0) return { h: `You were ${gap} block${gap === 1 ? '' : 's'} from your best!`, s: 'So close. One more try?' };
    return { h: 'That was so close!', s: 'One more try?' };
  },
  social_proof: () => ({ h: 'Most players retry immediately.', s: 'Everyone is chasing their best right now. You too?' }),
  control: () => ({ h: 'Game over', s: '' }),
};

function showGameOver() {
  const copy = (VARIANT_COPY[currentVariant] || VARIANT_COPY.control)(score, best);
  $('goHeadline').textContent = copy.h;
  $('goSub').textContent = copy.s;
  $('goScore').textContent = score;
  $('goBest').textContent = best;
  $('gameover').classList.add('show');
}

function hideOverlays() {
  $('gameover').classList.remove('show');
  $('start').classList.remove('show');
}

function playAgain() {
  SFX.tap(); logEv('again');
  // Conversion: only counts inside the 10-second window after game over.
  if (state === 'over' && performance.now() - gameOverAt <= CONFIG.retryWindowMs) {
    trackPlayAgain();                        // <-- Flagsmith conversion event
  }
  hideOverlays();
  state = 'playing';
  resetTower();
}

// ---------- rendering ----------
function drawBlock(b, zIndex, alpha = 1, rot = 0, cover = null) {
  const h = BLOCK_H;
  const z = zIndex * h;
  const c1 = `hsl(${b.hue} 72% ${58 * alpha}%)`;  // front
  const c2 = `hsl(${b.hue} 72% ${74 * alpha}%)`;  // top
  const c3 = `hsl(${b.hue} 66% ${42 * alpha}%)`;  // side

  const p00 = project(b.x, b.y, z);
  const p10 = project(b.x + b.w, b.y, z);
  const p11 = project(b.x + b.w, b.y + b.d, z);
  const p01 = project(b.x, b.y + b.d, z);

  ctx.save();
  if (rot) {
    const cx = (p00.x + p11.x) / 2, cy = (p00.y + p11.y) / 2;
    ctx.translate(cx, cy); ctx.rotate(rot); ctx.translate(-cx, -cy);
  }
  // front face (x side)
  ctx.fillStyle = c1;
  ctx.beginPath();
  ctx.moveTo(p00.x, p00.y); ctx.lineTo(p10.x, p10.y);
  ctx.lineTo(p10.x, p10.y + h); ctx.lineTo(p00.x, p00.y + h);
  ctx.closePath(); ctx.fill();
  // side face (y side)
  ctx.fillStyle = c3;
  ctx.beginPath();
  ctx.moveTo(p10.x, p10.y); ctx.lineTo(p11.x, p11.y);
  ctx.lineTo(p11.x, p11.y + h); ctx.lineTo(p10.x, p10.y + h);
  ctx.closePath(); ctx.fill();
  // top face: only the part not covered by the block above. With a full
  // parallelogram here, every aligned layer shows a sliver of top face on
  // the left (staircase artifact) because the 3-face painter's draw has no
  // face covering that region. Subtract the covering block's footprint.
  const tops = exposedTopRects(b, cover);
  ctx.fillStyle = c2;
  for (const r of tops) {
    const q00 = project(r.x, r.y, z);
    const q10 = project(r.x + r.w, r.y, z);
    const q11 = project(r.x + r.w, r.y + r.d, z);
    const q01 = project(r.x, r.y + r.d, z);
    ctx.beginPath();
    ctx.moveTo(q00.x, q00.y); ctx.lineTo(q10.x, q10.y);
    ctx.lineTo(q11.x, q11.y); ctx.lineTo(q01.x, q01.y);
    ctx.closePath(); ctx.fill();
  }

  if (b.perfect && tops.length) {
    ctx.strokeStyle = 'rgba(255,255,255,.55)';
    ctx.lineWidth = 1.5;
    for (const r of tops) {
      const q00 = project(r.x, r.y, z);
      const q10 = project(r.x + r.w, r.y, z);
      const q11 = project(r.x + r.w, r.y + r.d, z);
      const q01 = project(r.x, r.y + r.d, z);
      ctx.beginPath();
      ctx.moveTo(q00.x, q00.y); ctx.lineTo(q10.x, q10.y);
      ctx.lineTo(q11.x, q11.y); ctx.lineTo(q01.x, q01.y);
      ctx.closePath(); ctx.stroke();
    }
  }
  ctx.restore();
}

// part of b's top footprint not covered by `cover` (the block above),
// decomposed into up to 4 axis-aligned rects in world space
function exposedTopRects(b, cover) {
  if (!cover) return [{ x: b.x, y: b.y, w: b.w, d: b.d }];
  const ix0 = Math.max(b.x, cover.x), iy0 = Math.max(b.y, cover.y);
  const ix1 = Math.min(b.x + b.w, cover.x + cover.w);
  const iy1 = Math.min(b.y + b.d, cover.y + cover.d);
  if (ix1 <= ix0 || iy1 <= iy0) return [{ x: b.x, y: b.y, w: b.w, d: b.d }];
  const out = [];
  if (ix0 > b.x) out.push({ x: b.x, y: b.y, w: ix0 - b.x, d: b.d });            // left strip
  if (ix1 < b.x + b.w) out.push({ x: ix1, y: b.y, w: b.x + b.w - ix1, d: b.d }); // right strip
  if (iy0 > b.y) out.push({ x: ix0, y: b.y, w: ix1 - ix0, d: iy0 - b.y });       // front strip
  if (iy1 < b.y + b.d) out.push({ x: ix0, y: iy1, w: ix1 - ix0, d: b.y + b.d - iy1 }); // back strip
  return out;
}

let bgStars = Array.from({ length: 70 }, () => ({
  x: Math.random(), y: Math.random(), r: Math.random() * 1.6 + .4, tw: Math.random() * Math.PI * 2,
}));

function drawBackground(t) {
  const hue = (222 + level * 3) % 360;
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, `hsl(${hue} 55% 12%)`);
  g.addColorStop(.6, `hsl(${(hue + 24) % 360} 60% 18%)`);
  g.addColorStop(1, `hsl(${(hue + 48) % 360} 65% 26%)`);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = 'rgba(255,255,255,.5)';
  for (const s of bgStars) {
    const a = .18 + .16 * Math.sin(t / 900 + s.tw);
    ctx.globalAlpha = a;
    ctx.beginPath();
    ctx.arc(s.x * W, (s.y * H + camZ * 0.12) % H, s.r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

// ---------- autopilot (demo/recordings) ----------
let autoTimer = 0;
function autopilot(dt) {
  if (!AUTO || state !== 'playing' || !moving) return;
  const t = top();
  const cur = moving.axis === 'x' ? moving.x + moving.pos : moving.y + moving.pos;
  const target = moving.axis === 'x' ? t.x : t.y;
  const err = Math.abs(cur - target);
  // drop on the first pass through the alignment window; window scales with
  // speed so fast blocks can't jump past it. Wide enough that some drops
  // land inside PERFECT_TOL and some shave the edge - human-ish.
  const win = Math.max(moving.autoWin || 12, speed() * dt * 1.1);
  if (err < win && Math.random() < 0.97) drop();
}

// ---------- main loop ----------
let last = performance.now();
function frame(now) {
  const dt = Math.min((now - last) / 1000, 0.05);
  last = now;

  // camera
  camZ = lerp(camZ, camZTarget, 1 - Math.pow(0.0015, dt));
  // center the tower: front face runs x..x+w, top face extends left by d*ISO_X
  origin.x = W / 2 - (top().w / 2) + (top().w * ISO_X) / 2 + top().w * 0.1;
  origin.y = H * 0.62 + camZ;

  // shake
  let shx = 0, shy = 0;
  if (shake > 0) {
    shake = Math.max(0, shake - dt * 14);
    shx = (Math.random() - .5) * shake; shy = (Math.random() - .5) * shake;
    ctx.setTransform(DPR, 0, 0, DPR, shx, shy);
  }

  drawBackground(now);

  // tower (draw bottom-up; skip far-below blocks)
  const startIdx = Math.max(0, tower.length - 40);
  for (let i = startIdx; i < tower.length; i++) {
    // the moving block (not yet dropped) never covers the tower top
    const cover = i + 1 < tower.length ? tower[i + 1] : null;
    drawBlock(tower[i], i, 1, 0, cover);
  }

  // moving block
  if (state === 'playing' && moving) {
    moving.pos += moving.dir * speed() * dt;
    const limit = Math.max(W, H) * 0.55;
    if (moving.pos > limit || moving.pos < -limit) moving.dir *= -1;
    const mb = { ...moving };
    if (moving.axis === 'x') mb.x = moving.x + moving.pos;
    else mb.y = moving.y + moving.pos;
    drawBlock(mb, tower.length);
    autopilot(dt);
  }

  // debris
  for (let i = cutPieces.length - 1; i >= 0; i--) {
    const c = cutPieces[i];
    c.x += c.vx * dt; c.y += c.vy * dt;
    c.vz -= 900 * dt;
    c.rot += c.rotV * dt; c.life -= dt * 0.9;
    if (c.life <= 0) { cutPieces.splice(i, 1); continue; }
    const zi = tower.length - 1;
    ctx.globalAlpha = Math.max(0, c.life);
    drawBlock(c, zi, 1, c.rot * 0.15);
    ctx.globalAlpha = 1;
  }

  // particles
  for (let i = particles.length - 1; i >= 0; i--) {
    const p = particles[i];
    p.x += p.vx * dt; p.y += p.vy * dt; p.vy += 500 * dt; p.life -= dt * 1.4;
    if (p.life <= 0) { particles.splice(i, 1); continue; }
    ctx.globalAlpha = Math.max(0, p.life);
    ctx.fillStyle = `hsl(${p.hue} 90% 75%)`;
    ctx.beginPath(); ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2); ctx.fill();
  }
  ctx.globalAlpha = 1;

  // perfect flash
  if (flash > 0) {
    ctx.fillStyle = `rgba(255,255,255,${flash * 0.16})`;
    ctx.fillRect(0, 0, W, H);
    flash = Math.max(0, flash - dt * 2.4);
  }

  // retry ring countdown
  if (state === 'over') {
    const left = 1 - clamp((now - gameOverAt) / CONFIG.retryWindowMs, 0, 1);
    document.getElementById('retryRing').style.setProperty('--p', left.toFixed(3));
  }

  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  requestAnimationFrame(frame);
}

// ---------- input ----------
function press() {
  if (state === 'playing') drop();
}
window.addEventListener('pointerdown', e => {
  if (e.target.closest('button') || e.target.closest('.overlay.show')) return;
  press();
});
window.addEventListener('keydown', e => {
  if (e.code === 'Space' || e.code === 'Enter') {
    e.preventDefault();
    if (state === 'menu') startGame();
    else if (state === 'over') playAgain();
    else press();
  }
});
document.getElementById('startBtn').addEventListener('click', startGame);
document.getElementById('playAgain').addEventListener('click', playAgain);

function startGame() {
  hideOverlays();
  state = 'playing';
  resetTower();
}

// ---------- boot ----------
initFlags();
updateHud();
resetTower();
state = 'menu';
requestAnimationFrame(frame);

// autopilot for recordings: start automatically
if (AUTO) setTimeout(startGame, 1200);
