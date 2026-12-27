/* Gå omkring i modellen. Används både av mobilsidan och av den exporterade webbsidan. */
import * as THREE from './vendor/three.module.min.js';

/** Styrspak för tummen, dra för att se dig om, piltangenter eller WASD på dator. */
export class Walker {
  constructor(cam, canvas, stick, moved = () => {}) {
    Object.assign(this, { cam, stick, moved, on: false, yaw: 0, pitch: 0, x: 0, y: 0, vx: 0, vz: 0, keys: new Set(), trip: null, look: null, last: 0 });
    const knob = stick.firstElementChild; let id = null;
    const move = e => {
      const r = stick.getBoundingClientRect(), R = r.width / 2; let x = (e.clientX - r.left - R) / (R * .75), y = (e.clientY - r.top - R) / (R * .75); const l = Math.hypot(x, y);
      if (l > 1) { x /= l; y /= l; }
      this.x = x; this.y = y; this.trip = null; knob.style.transform = `translate(${x * R * .55}px,${y * R * .55}px)`; if (l > .15) this.moved();
    };
    stick.addEventListener('pointerdown', e => { e.preventDefault(); id = e.pointerId; stick.setPointerCapture(id); move(e); });
    stick.addEventListener('pointermove', e => { if (e.pointerId === id) move(e); });
    this.rest = () => { id = null; this.x = this.y = 0; knob.style.transform = ''; };
    for (const t of ['pointerup', 'pointercancel', 'lostpointercapture']) stick.addEventListener(t, e => { if (e.pointerId === id) this.rest(); });
    canvas.addEventListener('pointerdown', e => { if (this.on && !this.look) { this.look = { id: e.pointerId, x: e.clientX, y: e.clientY }; canvas.setPointerCapture(e.pointerId); } });
    canvas.addEventListener('pointermove', e => {
      const l = this.look; if (!l || l.id !== e.pointerId) return;
      const k = this.cam.fov * Math.PI / 180 / canvas.clientHeight * 1.3;      // bilden följer fingret
      this.yaw += (e.clientX - l.x) * k; this.pitch = Math.max(-1.4, Math.min(1.4, this.pitch + (e.clientY - l.y) * k)); l.x = e.clientX; l.y = e.clientY;
    });
    for (const t of ['pointerup', 'pointercancel']) canvas.addEventListener(t, e => { if (this.look?.id === e.pointerId) this.look = null; });
    const used = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'KeyW', 'KeyA', 'KeyS', 'KeyD']);
    addEventListener('keydown', e => { if (!this.on || !used.has(e.code) || e.ctrlKey || e.metaKey || e.altKey || /INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) return; e.preventDefault(); this.keys.add(e.code); this.trip = null; this.moved(); });
    addEventListener('keyup', e => this.keys.delete(e.code)); addEventListener('blur', () => { this.keys.clear(); this.rest(); });
  }
  start(eye, lo, hi) {
    this.on = true; this.stick.hidden = false; this.trip = null; this.vx = this.vz = 0; this.lo = lo; this.hi = hi;
    const [x, y, z] = eye.d; this.yaw = Math.atan2(-x, -z); this.pitch = Math.max(-.4, Math.min(.2, Math.asin(Math.max(-1, Math.min(1, y)))));
    this.speed = Math.max(.5, Math.min(1.7, .3 * Math.hypot(hi[0] - lo[0], hi[2] - lo[2])));      // lugnare i små utrymmen
    this.cam.position.set(...eye.p); this.cam.rotation.order = 'YXZ'; this.cam.fov = this.cam.aspect > 1 ? 58 : 72; this.cam.updateProjectionMatrix();
  }
  stop() { this.on = false; this.stick.hidden = true; this.rest(); this.keys.clear(); this.look = null; }
  /** Går mjukt till en punkt på en yta och stannar en bit före. */
  goto(p, now) {
    const a = this.cam.position.clone(), v = new THREE.Vector3(p[0] - a.x, 0, p[2] - a.z), l = v.length();
    this.trip = { a, b: a.clone().addScaledVector(v, Math.max(0, l - 1) / (l || 1)), t: now }; this.moved();
  }
  update(now, still) {
    const dt = Math.min(.05, (now - this.last) / 1000), k = this.keys, c = this.cam; this.last = now; if (!this.on) return;
    const has = (a, b) => k.has(a) || k.has(b) ? 1 : 0;
    let x = this.x + has('ArrowRight', 'KeyD') - has('ArrowLeft', 'KeyA'), z = this.y + has('ArrowDown', 'KeyS') - has('ArrowUp', 'KeyW'); const l = Math.hypot(x, z); if (l > 1) { x /= l; z /= l; }
    const f = still ? 1 : 1 - Math.exp(-dt * 10); this.vx += (x * this.speed - this.vx) * f; this.vz += (z * this.speed - this.vz) * f;
    if (this.trip) { const t = this.trip, q = still ? 1 : Math.min(1, (now - t.t) / 900); c.position.lerpVectors(t.a, t.b, q * q * (3 - 2 * q)); if (q === 1) this.trip = null; }
    else { const s = Math.sin(this.yaw), o = Math.cos(this.yaw); c.position.x += (this.vx * o + this.vz * s) * dt; c.position.z += (this.vz * o - this.vx * s) * dt; }
    for (const [a, i] of [['x', 0], ['z', 2]]) c.position[a] = Math.max(this.lo[i] - 1, Math.min(this.hi[i] + 1, c.position[a]));      // går inte vilse utanför modellen
    c.rotation.set(this.pitch, this.yaw, 0);
  }
}

/** Mörka inspelningar ljusas upp vid visning. */
export const glow = { value: 1 };
export const lit = m => { m.onBeforeCompile = s => { s.uniforms.glow = glow; s.fragmentShader = s.fragmentShader.replace('void main() {', 'uniform float glow;\nvoid main() {').replace('#include <opaque_fragment>', 'outgoingLight = pow(max(outgoingLight, 0.0), vec3(glow));\n#include <opaque_fragment>'); }; return m; };

/** En del av ytan som 3D-objekt: { pos, uv, col, index, base }. image är den beskurna fotobilden. */
export function meshes(p, image, clippingPlanes = null) {
  const g = new THREE.BufferGeometry(), mat = lit(new THREE.MeshBasicMaterial({ clippingPlanes, vertexColors: true }));
  g.setAttribute('position', new THREE.BufferAttribute(p.pos, 3)); g.setAttribute('color', new THREE.BufferAttribute(p.col, p.col.length / p.pos.length * 3, true)); g.setIndex(new THREE.BufferAttribute(p.index, 1));
  if (!image) return [new THREE.Mesh(g, mat)];
  const t = new THREE.Texture(image); t.flipY = false; t.colorSpace = THREE.NoColorSpace; t.anisotropy = 8; t.needsUpdate = true;
  g.setAttribute('uv', new THREE.BufferAttribute(p.uv, 2)); mat.map = t; mat.color.setRGB(2, 2, 2, THREE.LinearSRGBColorSpace);      // hörnfärgen är en korrigering 0-2
  if (!(p.base < p.index.length)) return [new THREE.Mesh(g, mat)];
  const o = new THREE.BufferGeometry(); for (const k of ['position', 'uv', 'color']) o.setAttribute(k, g.getAttribute(k));      // fotots genomskinliga kant ovanpå grannfotot
  o.setIndex(new THREE.BufferAttribute(p.index.subarray(p.base), 1)); g.setIndex(new THREE.BufferAttribute(p.index.subarray(0, p.base), 1));
  const s = lit(new THREE.MeshBasicMaterial({ clippingPlanes, transparent: true, depthWrite: false, vertexColors: true, map: t })); s.color.copy(mat.color);
  return [new THREE.Mesh(g, mat), new THREE.Mesh(o, s)];
}
