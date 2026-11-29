// city.js — night-city environment builders shared by RULES LIVE.
// Procedural: no textures on disk, everything is generated in canvas or code.

import * as THREE from 'three';

export function canvasTex(w, h, draw) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

export const GLOW_TEX = (() => {
  return canvasTex(128, 128, (g) => {
    const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(0.35, 'rgba(255,255,255,0.5)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grad; g.fillRect(0, 0, 128, 128);
  });
})();

export const CONE_TEX = canvasTex(64, 256, (g, W, H) => {
  const grad = g.createLinearGradient(0, 0, 0, H);
  grad.addColorStop(0, 'rgba(255,255,255,0.85)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad; g.fillRect(0, 0, W, H);
});

// facade = color map + emissive map of lit windows (seeded)
export function makeFacade(seed, warmRatio = 0.72, cols = 7, rows = 3) {
  let s = seed;
  const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  const color = canvasTex(512, 216, (g, W, H) => {
    const base = 26 + Math.floor(rnd() * 14);
    g.fillStyle = `rgb(${base},${base + 3},${base + 9})`;
    g.fillRect(0, 0, W, H);
    g.fillStyle = 'rgba(255,255,255,0.05)';
    for (let r = 0; r <= rows; r++) g.fillRect(0, Math.round(r * H / rows) - 1, W, 2);
    const cw = W / cols, ch = H / rows;
    for (let cx = 0; cx < cols; cx++) for (let ry = 0; ry < rows; ry++) {
      const x = cx * cw + cw * 0.18, y = ry * ch + ch * 0.16, w = cw * 0.64, h = ch * 0.68;
      g.fillStyle = 'rgba(6,8,14,0.9)';
      g.fillRect(x, y, w, h);
      if (rnd() < 0.12) {
        g.fillStyle = 'rgba(140,120,90,0.16)';
        g.fillRect(x, y, w, h);
      }
    }
  });
  const emissive = canvasTex(512, 216, (g, W, H) => {
    g.fillStyle = '#000'; g.fillRect(0, 0, W, H);
    const cw = W / cols, ch = H / rows;
    for (let cx = 0; cx < cols; cx++) for (let ry = 0; ry < rows; ry++) {
      const r = rnd();
      if (r > 0.42) continue;
      const warm = rnd() < warmRatio;
      const b = 0.35 + rnd() * 0.65;
      const x = cx * cw + cw * 0.18, y = ry * ch + ch * 0.16, w = cw * 0.64, h = ch * 0.68;
      g.fillStyle = warm
        ? `rgba(${Math.round(255 * b)},${Math.round(178 * b)},${Math.round(96 * b)},1)`
        : `rgba(${Math.round(150 * b)},${Math.round(196 * b)},${Math.round(255 * b)},1)`;
      g.fillRect(x, y, w, h);
      if (rnd() < 0.3) {
        g.fillStyle = 'rgba(0,0,0,0.55)';
        g.fillRect(x, y, w, h * (0.3 + rnd() * 0.4));
      }
    }
  });
  return { color, emissive };
}

export const ASPHALT_TEX = canvasTex(256, 256, (g, W, H) => {
  g.fillStyle = '#070910'; g.fillRect(0, 0, W, H);
  for (let i = 0; i < 900; i++) {
    const a = Math.random() * 0.05;
    g.fillStyle = `rgba(200,210,230,${a})`;
    g.fillRect(Math.random() * W, Math.random() * H, 1.4, 1.4);
  }
});
ASPHALT_TEX.wrapS = ASPHALT_TEX.wrapT = THREE.RepeatWrapping;
ASPHALT_TEX.repeat.set(9, 9);

// The whole night city: sky dome + stars + moon + skyline ring + dust.
// Returns handles the game loop animates.
export function buildCity(scene, LITE) {
  scene.fog = new THREE.FogExp2(0x0a1020, 0.016);

  const hemi = new THREE.HemisphereLight(0x44598c, 0x10121c, 0.95);
  scene.add(hemi);
  const moonLight = new THREE.DirectionalLight(0x9db8ff, 1.5);
  moonLight.position.set(-14, 22, -10);
  moonLight.castShadow = !LITE;
  moonLight.shadow.mapSize.set(LITE ? 512 : 2048, LITE ? 512 : 2048);
  moonLight.shadow.camera.left = -14; moonLight.shadow.camera.right = 14;
  moonLight.shadow.camera.top = 18; moonLight.shadow.camera.bottom = -18;
  moonLight.shadow.camera.far = 80;
  moonLight.shadow.bias = -0.0004;
  scene.add(moonLight);
  const rim = new THREE.DirectionalLight(0x6fb7ff, 0.55);
  rim.position.set(10, 7, -12);
  scene.add(rim);

  // night sky dome with a warm city-glow horizon
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false,
    uniforms: {
      top: { value: new THREE.Color(0x030510) },
      bottom: { value: new THREE.Color(0x16213c) },
      warm: { value: new THREE.Color(0x2a1a2e) },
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
  const skyDome = new THREE.Mesh(new THREE.SphereGeometry(160, 24, 16), skyMat);
  scene.add(skyDome);
  const skyTargets = { bottom: new THREE.Color(0x16213c), warm: new THREE.Color(0x2a1a2e) };

  // stars
  {
    const N = LITE ? 250 : 600;
    const p = new Float32Array(N * 3);
    for (let i = 0; i < N; i++) {
      const a = Math.random() * Math.PI * 2, e = Math.random() * Math.PI * 0.42 + 0.08;
      p[i * 3] = Math.cos(a) * Math.cos(e) * 140;
      p[i * 3 + 1] = Math.sin(e) * 140;
      p[i * 3 + 2] = Math.sin(a) * Math.cos(e) * 140;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(p, 3));
    const m = new THREE.PointsMaterial({
      size: 0.85, map: GLOW_TEX, transparent: true, opacity: 0.9,
      blending: THREE.AdditiveBlending, depthWrite: false, color: 0xcfd9ff, fog: false,
    });
    scene.add(new THREE.Points(g, m));
  }

  // moon + halo
  {
    const moon = new THREE.Mesh(
      new THREE.CircleGeometry(4.6, 32),
      new THREE.MeshBasicMaterial({ color: 0xffffff, fog: false })
    );
    moon.position.set(-58, 62, -95);
    moon.lookAt(0, 10, 0);
    scene.add(moon);
    const halo = new THREE.Sprite(new THREE.SpriteMaterial({
      map: GLOW_TEX, color: 0xaec4ff, transparent: true, opacity: 0.65,
      blending: THREE.AdditiveBlending, depthWrite: false, fog: false,
    }));
    halo.scale.setScalar(34);
    halo.position.copy(moon.position);
    scene.add(halo);
  }

  // skyline ring
  {
    const SKY = makeFacade(1234, 0.66);
    const N = LITE ? 46 : 110;
    const geo = new THREE.BoxGeometry(1, 1, 1);
    const mat = new THREE.MeshStandardMaterial({
      color: 0x46506a, roughness: 0.9,
      emissiveMap: SKY.emissive, emissive: 0xffffff, emissiveIntensity: 1.15,
    });
    const roofMat = new THREE.MeshStandardMaterial({ color: 0x1c2230, roughness: 0.95 });
    const mats = [mat, mat, roofMat, roofMat, mat, mat];
    const inst = new THREE.InstancedMesh(geo, mats, N);
    const M = new THREE.Matrix4(), P = new THREE.Vector3(), Q = new THREE.Quaternion(), S = new THREE.Vector3();
    for (let i = 0; i < N; i++) {
      const a = (i / N) * Math.PI * 2 + Math.random() * 0.06;
      const r = 46 + Math.random() * 55;
      const w = 4 + Math.random() * 7, h = 5 + Math.random() * 16, d = 4 + Math.random() * 7;
      P.set(Math.cos(a) * r, h / 2 - 0.1, Math.sin(a) * r);
      Q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.random() * Math.PI);
      S.set(w, h, d);
      M.compose(P, Q, S);
      inst.setMatrixAt(i, M);
    }
    inst.instanceMatrix.needsUpdate = true;
    scene.add(inst);
  }

  // drifting dust / bokeh
  let dust, dustVel;
  {
    const N = LITE ? 60 : 150;
    const p = new Float32Array(N * 3);
    dustVel = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      p[i * 3] = (Math.random() - 0.5) * 34;
      p[i * 3 + 1] = Math.random() * 22;
      p[i * 3 + 2] = (Math.random() - 0.5) * 34;
      dustVel[i] = 0.12 + Math.random() * 0.3;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(p, 3));
    const m = new THREE.PointsMaterial({
      size: 0.08, map: GLOW_TEX, transparent: true, opacity: 0.55,
      blending: THREE.AdditiveBlending, depthWrite: false, color: 0xffd9a8,
    });
    dust = new THREE.Points(g, m);
    scene.add(dust);
  }

  // street-level base so the city has a floor far below the track
  {
    const outerGround = new THREE.Mesh(
      new THREE.CircleGeometry(150, 32),
      new THREE.MeshBasicMaterial({ color: 0x05070d })
    );
    outerGround.rotation.x = -Math.PI / 2;
    outerGround.position.y = -14;
    scene.add(outerGround);
  }

  return {
    skyMat, skyTargets, skyDome, dust, dustVel, moonLight, hemi,
    tick(elapsed, dt, center) {
      skyMat.uniforms.bottom.value.lerp(skyTargets.bottom, dt * 0.8);
      skyMat.uniforms.warm.value.lerp(skyTargets.warm, dt * 0.8);
      if (center) {
        skyDome.position.set(center.x, center.y, center.z);
        dust.position.set(center.x, 0, center.z);
        moonLight.position.set(center.x - 14, center.y + 22, center.z - 10);
        moonLight.target.position.copy(center);
        moonLight.target.updateMatrixWorld();
      }
      if (dust) {
        const arr = dust.geometry.attributes.position.array;
        for (let i = 0; i < dustVel.length; i++) {
          arr[i * 3 + 1] += dustVel[i] * dt;
          arr[i * 3] += Math.sin(elapsed * 0.6 + i) * 0.16 * dt;
          if (arr[i * 3 + 1] > 24) arr[i * 3 + 1] = 0.2;
        }
        dust.geometry.attributes.position.needsUpdate = true;
      }
    },
  };
}

// rooftop building that holds up the track: dark tower + lit windows + rim
export function makeRooftop(w, h, d, seed) {
  const f = makeFacade(seed, 0.7, 9, 12);
  const mat = new THREE.MeshStandardMaterial({
    map: f.color, emissiveMap: f.emissive, emissive: 0xffffff, emissiveIntensity: 1.2,
    color: 0x9aa2b4, roughness: 0.9,
  });
  const roofMat = new THREE.MeshStandardMaterial({ color: 0x171c28, roughness: 0.95 });
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), [mat, mat, roofMat, roofMat, mat, mat]);
  m.castShadow = m.receiveShadow = true;
  return m;
}

// particle burst pool (shared)
export const bursts = [];
export function burst(scene, pos, color, count = 46, power = 3.4) {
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
export function stepBursts(scene, dt) {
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

// procedural WebAudio helpers (shared)
let AC = null;
export function audio() {
  if (!AC) { try { AC = new (window.AudioContext || window.webkitAudioContext)(); } catch (_) {} }
  if (AC && AC.state === 'suspended') AC.resume();
  return AC;
}
export function tone(freq, dur, type = 'sine', gain = 0.2, when = 0, slide = 0) {
  const ac = audio(); if (!ac) return;
  const t = ac.currentTime + when;
  const o = ac.createOscillator(), g = ac.createGain();
  o.type = type; o.frequency.setValueAtTime(freq, t);
  if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(20, freq + slide), t + dur);
  g.gain.setValueAtTime(gain, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(ac.destination); o.start(t); o.stop(t + dur + 0.02);
}
export function noiseHit(dur, freq, gain = 0.25, when = 0, q = 1) {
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
