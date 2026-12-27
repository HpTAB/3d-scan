/* Sidan runt engine.js: filval, sparade modeller och 3D-vy. Inget lämnar telefonen. */
import * as THREE from './vendor/three.module.min.js';
import { OrbitControls } from './vendor/OrbitControls.js';
import { Walker, glow, lit, meshes } from './walk.js';
import { zip } from './pack.js';
import { page } from './export.js';
import { canLink, repo, token, connect, prepare, upload, unpublish, suggest, link, gallery, live } from './lank.js';

const $ = id => document.getElementById(id);
const h = (t, p = {}, ...k) => { const e = Object.assign(document.createElement(t), p); e.append(...k.filter(x => x !== null && x !== false)); return e; };
const fmt = (v, d = 0) => v.toLocaleString('sv-SE', { minimumFractionDigits: d, maximumFractionDigits: d });

/* ---------- 3D ---------- */
const raw = c => new THREE.Color().setHex(c, THREE.LinearSRGBColorSpace);   // färgerna är redan sRGB
const gl = new THREE.WebGLRenderer({ canvas: $('scene'), antialias: true });
gl.outputColorSpace = THREE.LinearSRGBColorSpace; gl.localClippingEnabled = true; gl.setPixelRatio(Math.min(devicePixelRatio, 2));
const scene = new THREE.Scene(), cam = new THREE.PerspectiveCamera(55, 1, 0.03, 400), orbit = new OrbitControls(cam, gl.domElement);
orbit.enableDamping = true; orbit.zoomToCursor = true;
const clip = new THREE.Plane(new THREE.Vector3(0, -1, 0), 1e6), marks = new THREE.Group(); scene.add(marks);
const walker = new Walker(cam, gl.domElement, $('stick'), () => { if (!measuring) $('hint').textContent = ''; });
let packing = false, worker = null, lock = null, cloud = null, cur = null, W = 0, H = 0, labels = [];

function setCloud(pos, col, size) {
  if (cloud) { cloud.geometry.dispose(); cloud.material.dispose(); scene.remove(cloud); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.BufferAttribute(col, 3, true));
  cloud = new THREE.Points(g, lit(new THREE.PointsMaterial({ vertexColors: true, size, clippingPlanes: [clip] }))); cloud.frustumCulled = false; scene.add(cloud);
}
/** Ytan: en del per foto. Baksidor ritas inte, så man ser in i rummet utifrån. */
const skin = new THREE.Group(); scene.add(skin);
function dropSkin() { for (const m of skin.children) { m.geometry.dispose(); m.material.map?.image?.close?.(); m.material.map?.dispose(); m.material.dispose(); } skin.clear(); }
/** Skär ut den del av varje foto som används, så att varken grafikminnet eller exporten blir större än nödvändigt. */
function cropper(parts) {
  const cv = document.createElement('canvas'), pen = cv.getContext('2d', { alpha: false }), box = p => { let a = 1, b = 1, c = 0, d = 0; for (let i = 0; i < p.uv.length; i += 2) { a = Math.min(a, p.uv[i]); c = Math.max(c, p.uv[i]); b = Math.min(b, p.uv[i + 1]); d = Math.max(d, p.uv[i + 1]); } return [Math.max(0, a - .004), Math.max(0, b - .004), Math.min(1, c + .004), Math.min(1, d + .004)]; };
  const boxes = new Map(parts.filter(p => p.uv).map(p => [p, box(p)])); let area = 0; for (const b of boxes.values()) area += (b[2] - b[0]) * (b[3] - b[1]) * 1440 * 1080;
  const zoom = Math.min(1, Math.sqrt(40e6 / area));
  return async p => {
    const img = await createImageBitmap(new Blob([p.image], { type: 'image/jpeg' })), [a, b, c, d] = boxes.get(p);
    cv.width = Math.max(1, Math.round((c - a) * img.width * zoom)); cv.height = Math.max(1, Math.round((d - b) * img.height * zoom)); pen.imageSmoothingQuality = 'high';
    pen.drawImage(img, a * img.width, b * img.height, (c - a) * img.width, (d - b) * img.height, 0, 0, cv.width, cv.height); img.close();
    return { canvas: cv, uv: p.uv.map((x, i) => i & 1 ? (x - b) / (d - b) : (x - a) / (c - a)) };
  };
}
async function setSkin(m) {
  dropSkin(); const made = [];
  if (m.parts?.length) $('hint').textContent = 'Laddar foton';
  const crop = cropper(m.parts || []);
  for (const p of m.parts || []) {
    if (!p.uv) { made.push(...meshes(p, null, [clip])); continue; }
    const c = await crop(p), img = await createImageBitmap(c.canvas); if (cur !== m) { img.close(); return; }
    made.push(...meshes({ ...p, uv: c.uv }, img, [clip]));
  }
  skin.add(...made);
  if (!measuring) $('hint').textContent = !m.parts?.length ? (m.report.surface === undefined ? 'Äldre modell med bara punkter. Gå tillbaka och välj ZIP-filen igen för att få foton.' : 'Ytan kunde inte byggas. Se Kvalitet.') : m.report.warnings.length ? 'Modellen kan ha brister. Se Kvalitet.' : '';
}
function kind(points) { const any = !!cur?.parts?.length; points ||= !any; $('kind').hidden = !any; $('kind').setAttribute('aria-pressed', points); $('dotl').hidden = !points; cloud.visible = points; skin.visible = !points; }

function fit() {
  const w = innerWidth, hh = $('scene').clientHeight || innerHeight;
  if (w !== W || hh !== H) { W = w; H = hh; gl.setSize(w, hh, false); cam.aspect = w / hh; cam.updateProjectionMatrix(); return true; }
}
const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
gl.setAnimationLoop(t => {
  if (document.hidden || packing || (worker && !fit())) return;   // all kraft till beräkningen
  fit();
  walker.update(t, still);
  if (walker.on) { /* styrs av walk.js */ }
  else if (cur) orbit.update();
  else { const a = still ? .7 : .7 + Math.sin(t / 6000) * .5, r = Math.max(10, 7.7 / cam.aspect); cam.position.set(Math.sin(a) * r, r * .28, Math.cos(a) * r); cam.lookAt(0, r * -.15, 0); }
  gl.render(scene, cam);
  for (const l of labels) { const p = l.at.clone().project(cam); l.el.hidden = p.z > 1; l.el.style.left = (p.x + 1) / 2 * W + 'px'; l.el.style.top = (1 - p.y) / 2 * H + 'px'; }
});

/** Startbilden: en liten stuga byggd av punkter, som ett exempel på hur en modell ser ut. */
function cottage() {
  const p = [], c = []; let s = 7; const R = () => (s = s * 16807 % 2147483647) / 2147483647;
  const put = (x, y, z, k, n = .1) => { p.push(x, y, z); const f = 1 - n / 2 + R() * n; c.push(...k.map(v => Math.min(255, v * f))); };
  const red = [150, 38, 26], white = [250, 246, 238], glass = [70, 96, 112], roof = [66, 58, 56], grass = [104, 146, 62];
  const wall = (n, w, hh, at, win) => { for (let i = 0; i < n; i++) {
    const u = R() * w - w / 2, y = R() * hh, hit = win.find(b => Math.abs(u - b[0]) < b[2] && Math.abs(y - b[1]) < b[3]), edge = hit && (Math.abs(u - hit[0]) > hit[2] - .09 || Math.abs(y - hit[1]) > hit[3] - .09 || Math.abs(u - hit[0]) < .035);
    put(...at(u, y), hit ? edge ? white : hit[4] || glass : Math.abs(u) > w / 2 - .13 ? white : Math.floor(u * 7) % 2 ? red : red.map(v => v * .86));
  } };
  const front = [[-1.35, 1.15, .42, .45], [1.35, 1.15, .42, .45], [0, .95, .42, .95, [46, 92, 84]]], side = [[0, 1.2, .5, .45]];
  for (const q of [1, -1]) { wall(26000, 5, 2.2, (u, y) => [u, y, q * 1.75], q > 0 ? front : [front[0], front[1]]); wall(17000, 3.5, 2.2, (u, y) => [q * 2.5, y, u], side); }
  for (let i = 0; i < 14000; i++) { const z = R() * 3.5 - 1.75, y = R() * 1.35; if (y < 1.35 * (1 - Math.abs(z) / 1.75)) put((R() < .5 ? -1 : 1) * 2.5, 2.2 + y, z, red); }
  for (let i = 0; i < 46000; i++) { const z = R() * 4.1 - 2.05; put(R() * 5.5 - 2.75, 3.58 - Math.abs(z) * .77, z, Math.abs(Math.abs(z) - 2.05) < .06 ? white : roof, .3); }
  for (let i = 0; i < 9000; i++) { const f = R() * 4 | 0, u = R() * .5 - .25; put(1.2 + (f < 2 ? u : f === 2 ? -.25 : .25), 3 + R() * 1.1, .4 + (f < 2 ? (f ? .25 : -.25) : u), [176, 92, 70], .3); }
  for (let i = 0; i < 90000; i++) { const a = R() * 6.283, r = Math.sqrt(R()) * 6.4, x = Math.cos(a) * r, z = Math.sin(a) * r; if (Math.abs(x) > 2.5 || Math.abs(z) > 1.75) put(x, R() * .07, z, Math.abs(x) < .45 && z > 0 ? [196, 178, 140] : grass, .45); }
  for (const [x, z, q] of [[-4.3, -1.2, 1], [4.2, -2.2, 1.2], [-3.6, -3.7, 1.3]]) {
    for (let i = 0; i < 1600; i++) { const a = R() * 6.283; put(x + Math.cos(a) * .09, R() * 1.7 * q, z + Math.sin(a) * .09, R() < .2 ? [50, 46, 44] : [236, 232, 222]); }
    for (let i = 0; i < 15000; i++) { const a = R() * 6.283, b = Math.acos(2 * R() - 1), r = (.75 + R() * .3) * q; put(x + r * Math.sin(b) * Math.cos(a), 2.45 * q + r * 1.25 * Math.cos(b), z + r * Math.sin(b) * Math.sin(a), [92, 140, 58], .6); }
  }
  gl.setClearColor(raw(0xc9e2ec)); clip.constant = 1e6; setCloud(new Float32Array(p), new Uint8Array(c), .05);
}

/* ---------- Sparade modeller, bara i den här webbläsaren ---------- */
const db = new Promise((ok, no) => { const r = indexedDB.open('scan3d', 1); r.onupgradeneeded = () => { r.result.createObjectStore('meta', { keyPath: 'id' }); r.result.createObjectStore('cloud'); }; r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
db.catch(() => {});
const tx = async (mode, f) => { const t = (await db).transaction(['meta', 'cloud'], mode), r = f(t.objectStore('meta'), t.objectStore('cloud')); return new Promise((ok, no) => { t.oncomplete = () => ok(r?.result); t.onerror = t.onabort = () => no(t.error); }); };

/** Läser allt på nytt, eftersom modellen kan ha lagts ut sedan listan ritades. */
const open = async m => { const c = await tx('readonly', (x, y) => y.get(m.id)), now = await tx('readonly', x => x.get(m.id)); show({ ...now, ...c }); };
async function list() {
  let a = [];
  try { a = await tx('readonly', m => m.getAll()); } catch { /* privat läge: visa bara filvalet */ }
  a.sort((x, y) => y.id - x.id);
  $('saved').replaceChildren(...(a.length ? [h('h2', {}, 'Modeller i telefonen')] : []), ...a.map(m => {
    const del = h('button', { textContent: 'Ta bort', onclick: async () => {
      if (!del.dataset.sure) { del.dataset.sure = 1; del.textContent = 'Säker? Tryck igen'; setTimeout(() => { delete del.dataset.sure; del.textContent = 'Ta bort'; }, 4000); return; }
      await quit(m.id); await tx('readwrite', (x, y) => { x.delete(m.id); y.delete(m.id); }); list();
    } });
    return h('div', { className: 'item' }, h('div', {}, m.name, h('small', {}, `${new Date(m.id).toLocaleDateString('sv-SE')}, ${fmt(m.report.points)} punkter`)),
      h('button', { className: 'main', textContent: 'Visa', onclick: () => open(m) }), h('button', { textContent: 'Dela', onclick: async () => { await open(m); exporting(); } }), del);
  }));
}

/* ---------- Bearbetning ---------- */
const screen = n => { for (const s of ['home', 'work', 'view']) $(s).hidden = s !== n; document.body.classList.toggle('viewing', n === 'view'); if (n !== 'view') { cur = null; marks.clear(); labels = []; $('labels').replaceChildren(); orbit.enabled = false; } else orbit.enabled = true; };
const fail = t => { screen('home'); $('err').textContent = t; $('err').hidden = false; $('err').scrollIntoView({ block: 'center' }); };
const stop = () => { worker?.terminate(); worker = null; awake(); };
/** Håller skärmen tänd så länge något räknas eller skickas. Telefonen släpper låset själv när appen göms. */
async function awake() {
  const need = () => !document.hidden && (worker || packing || [...ups.values()].some(u => u.on));
  if (!need()) { lock?.release().catch(() => {}); lock = null; return; }
  if (lock) return;
  try { const l = await navigator.wakeLock.request('screen'); if (lock || !need()) { l.release().catch(() => {}); return; } lock = l; l.addEventListener('release', () => { if (lock === l) lock = null; }); } catch { /* äldre telefon */ }
}

/* ---------- Uppladdning. Varje skickad bit sparas, så att den kan fortsätta efter att appen stängts ---------- */
const ups = new Map();      // modellens id: { mid, job, parts, on, msg, error }
const share = u => u.job.done.filter(Boolean).length / u.parts.length;
function tell(u) {
  const live = [...ups.values()]; $('upp').hidden = !live.length;
  $('upp').replaceChildren(...live.map(x => h('div', { className: 'item' }, h('div', {}, x.job.title, h('small', {}, x.error || `${x.msg || 'Laddar upp'}, ${fmt(100 * share(x))} %`), h('progress', { value: share(x), max: 1, ariaLabel: 'Uppladdning' })), x.error && h('button', { className: 'main', textContent: 'Fortsätt', onclick: async () => { const m = await tx('readonly', a => a.get(x.mid)); if (m) { await open(m); exporting(); } } }))));
  u.show?.();
}
async function ship(u) {
  if (u.on) return; u.on = true; u.error = ''; awake(); tell(u);
  const note = () => tx('readwrite', (a, b) => { b.put({ mid: u.mid, job: u.job }, 'lage:' + u.mid); }).catch(() => {}), alive = () => ups.get(u.mid) === u;
  try {
    const pub = await upload(u.job, u.parts, async () => { u.msg = ''; await note(); tell(u); }, t => { u.msg = t; tell(u); }, alive);
    if (cur?.id === u.mid) cur.pub = pub;
    await tx('readwrite', (a, b) => { b.delete('upp:' + u.mid); b.delete('lage:' + u.mid); const g = a.get(u.mid); g.onsuccess = () => { if (g.result) a.put({ ...g.result, pub }); }; }).catch(() => {});
    ups.delete(u.mid); u.done = pub;
  } catch (e) { if (!e.stopped) { console.error(e); u.error = e.message; } }
  u.on = false; awake(); if (u.done || alive()) tell(u);
}
const quit = async mid => { ups.delete(mid); $('upp').hidden = !ups.size; await tx('readwrite', (a, b) => { b.delete('upp:' + mid); b.delete('lage:' + mid); }).catch(() => {}); };
async function resume() {
  let a = []; try { a = await tx('readonly', (x, y) => y.getAll(IDBKeyRange.bound('lage:', 'lage:~'))); } catch { return; }
  for (const { mid, job } of a) { if (ups.has(mid)) continue; const parts = await tx('readonly', (x, y) => y.get('upp:' + mid)); if (!parts) { quit(mid); continue; } const u = { mid, job, parts }; ups.set(mid, u); ship(u); }
}

$('file').onchange = async () => {
  const f = $('file').files[0]; $('file').value = '';
  if (!f) return;
  $('err').hidden = true; screen('work'); scrollTo(0, 0); $('w-bar').value = 0; $('w-msg').textContent = 'Öppnar inspelningen';
  worker = new Worker(new URL('engine.js', import.meta.url)); awake();
  worker.onerror = e => { stop(); fail(`Beräkningen kunde inte startas. ${e.message || ''}`); };
  worker.onmessage = async ({ data: d }) => {
    if (d.progress !== undefined) { $('w-bar').value = d.progress; $('w-msg').textContent = d.message; return; }
    stop();
    if (d.error) return fail(d.error);
    const m = { id: Date.now(), name: f.name.replace(/\.zip$/i, ''), report: d.report, items: [] };
    try { await tx('readwrite', (a, b) => { a.put(m); b.put({ pos: d.pos, col: d.col, parts: d.parts }, m.id); }); m.stored = true; } catch { m.stored = false; }
    show({ ...m, pos: d.pos, col: d.col, parts: d.parts }); list();
  };
  worker.postMessage({ file: f, voxel: Number($('detail').value), maxFrames: 900 });
};
$('w-stop').onclick = () => { stop(); screen('home'); };

/* ---------- Visning ---------- */
function show(m) {
  screen('view'); cur = m; const r = m.report;
  gl.setClearColor(raw(0x1d2a30)); glow.value = r.light ? Math.max(.45, Math.min(1, Math.log(.3) / Math.log(Math.min(.95, r.light)))) : 1; setCloud(m.pos, m.col, r.voxel); kind(false); $('v-name').textContent = m.name; $('cut').value = 100; $('sheet').hidden = true; mode(false);
  fit(); size(); home(false); draw(); setSkin(m).catch(() => { dropSkin(); kind(true); $('hint').textContent = 'Fotona kunde inte visas. Du ser punkterna i stället.'; });
  if (m.stored === false) quality();
}
function home(top) {
  inside(false);
  const lo = new THREE.Vector3(...cur.report.lo), hi = new THREE.Vector3(...cur.report.hi), c = lo.clone().add(hi).multiplyScalar(.5), s = hi.clone().sub(lo), r = Math.max(s.x, s.z, 1) * Math.max(1, .92 / cam.aspect);
  orbit.target.copy(c); cam.position.copy(c).add(top ? new THREE.Vector3(0, r * 1.3 + s.y / 2, .001) : new THREE.Vector3(r * .8, r * .9, r * .8)); $('cut').value = 88; cut(); orbit.update();
}
const cut = () => { const f = $('cut').value / 100, { lo, hi } = cur.report; clip.constant = f >= 1 ? 1e6 : lo[1] + (hi[1] - lo[1]) * f; };
const size = () => { cloud.material.size = cur.report.voxel * $('dot').value * .75; };
$('cut').oninput = () => cur && cut(); $('dot').oninput = () => cur && size();
/** Inne i modellen styr walk.js, utanför styr OrbitControls. */
function inside(on) {
  $('view').classList.toggle('walking', on); $('walk').textContent = on ? 'Gå ut' : 'Gå in'; $('walk').setAttribute('aria-pressed', on); orbit.enabled = !on;
  if (!on) { walker.stop(); cam.fov = 55; cam.updateProjectionMatrix(); return; }
  const { lo, hi, eye } = cur.report; $('sheet').hidden = true; $('cut').value = 100; cut();
  walker.start(eye || { p: lo.map((v, i) => (v + hi[i]) / 2), d: [0, 0, -1] }, lo, hi);
  if (!measuring) $('hint').textContent = 'Gå med spaken. Dra i bilden för att se dig om.';
}
$('walk').onclick = () => walker.on ? home(false) : inside(true); $('again').onclick = () => inside(true);
$('top').onclick = () => home(true); $('reset').onclick = () => home(false);
$('kind').onclick = () => cur && kind(!cloud.visible);
$('back').onclick = () => { inside(false); screen('home'); dropSkin(); cottage(); list(); };
let measuring = false, first = null;
function mode(on) { measuring = on; first = null; $('measure').setAttribute('aria-pressed', on); $('hint').textContent = on ? 'Tryck på den första punkten.' : ''; }
$('measure').onclick = () => { mode(!measuring); if (measuring && cur.items.length) measures(); else $('sheet').hidden = true; draw(); };

const ray = new THREE.Raycaster();
/** Lägger punkten på ytans medelläge, så att enstaka brus inte påverkar måttet. */
function settle(q) {
  const p = cur.pos, R = Math.max(.03, 3 * cur.report.voxel) ** 2;
  for (let k = 0; k < 4; k++) { let n = 0; const s = [0, 0, 0]; for (let i = 0; i < p.length; i += 3) { const x = p[i] - q[0], y = p[i + 1] - q[1], z = p[i + 2] - q[2]; if (x * x + y * y + z * z < R) { n++; s[0] += x; s[1] += y; s[2] += z; } } if (!n) break; q = q.map((v, i) => v + s[i] / n); }
  return q;
}
function pick(x, y) {
  if (skin.visible && skin.children.length) {
    ray.setFromCamera(new THREE.Vector2(x / W * 2 - 1, 1 - y / H * 2), cam);
    const hit = ray.intersectObjects(skin.children, false).find(a => a.point.y <= clip.constant);
    return hit ? settle(hit.point.toArray()) : null;
  }
  const m = new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse).elements, p = cur.pos, px = x / W * 2 - 1, py = 1 - y / H * 2;
  for (const rad of [6, 16]) {
    const rx = rad * 2 / W, ry = rad * 2 / H; let best = -1, bw = Infinity;
    for (let i = 0; i < p.length; i += 3) {
      const a = p[i], b = p[i + 1], c = p[i + 2]; if (b > clip.constant) continue;
      const q = m[3] * a + m[7] * b + m[11] * c + m[15]; if (q < .03 || q >= bw) continue;
      const dx = ((m[0] * a + m[4] * b + m[8] * c + m[12]) / q - px) / rx, dy = ((m[1] * a + m[5] * b + m[9] * c + m[13]) / q - py) / ry;
      if (dx * dx + dy * dy < 1) { bw = q; best = i; }
    }
    if (best < 0) continue;
    return settle([p[best], p[best + 1], p[best + 2]]);
  }
  return null;
}
let down = null;
$('scene').addEventListener('pointerdown', e => { down = e.isPrimary ? e : null; });
$('scene').addEventListener('pointerup', e => {
  if (!cur || !(measuring || walker.on) || !down || Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) > 10 || e.timeStamp - down.timeStamp > 800) return;
  const p = pick(e.clientX, e.clientY);
  if (!measuring) {
    if (!p) return;
    walker.goto(p, performance.now()); return;
  }
  if (!p) { $('hint').textContent = 'Ingen yta där. Tryck på en vägg eller ett golv.'; return; }
  if (!first) { first = p; $('sheet').hidden = true; $('hint').textContent = 'Tryck på den andra punkten.'; draw(); }
  else { cur.items.push({ a: first, b: p, real: null }); mode(true); draw(); measures(); save(); }
});
const dist = c => Math.hypot(...c.a.map((v, i) => v - c.b[i]));
function draw() {
  marks.traverse(o => { o.geometry?.dispose(); o.material?.dispose(); }); marks.clear(); $('labels').replaceChildren(); labels = [];
  const V = p => new THREE.Vector3(...p), add = o => { o.renderOrder = 2; marks.add(o); };
  const dots = a => add(new THREE.Points(new THREE.BufferGeometry().setFromPoints(a.map(V)), new THREE.PointsMaterial({ size: 13, sizeAttenuation: false, color: raw(0xf3b93c), depthTest: false })));
  if (first) dots([first]);
  for (const c of cur.items) { dots([c.a, c.b]); add(new THREE.Line(new THREE.BufferGeometry().setFromPoints([V(c.a), V(c.b)]), new THREE.LineBasicMaterial({ color: raw(0xf3b93c), depthTest: false }))); const el = h('span', {}, fmt(dist(c), 2) + ' m'); $('labels').append(el); labels.push({ el, at: V(c.a).add(V(c.b)).multiplyScalar(.5) }); }
}
const save = () => { const { pos, col, parts, stored, ...m } = cur; tx('readwrite', a => { a.put(m); }).catch(() => {}); };
function measures() {
  $('sheet').hidden = false; $('sheet').dataset.k = 'm';
  $('sheet').replaceChildren(h('h2', {}, 'Mått'), ...cur.items.map((c, i) => {
    const out = h('p', {}), say = () => { out.textContent = c.real ? `Modellen skiljer ${fmt((dist(c) - c.real) * 100, 1)} cm från verkligheten.` : ''; };
    const inp = h('input', { id: 'real' + i, inputMode: 'decimal', value: c.real ? String(c.real).replace('.', ',') : '', onchange() { const v = parseFloat(inp.value.replace(',', '.')); c.real = v > 0 && v < 1000 ? v : null; say(); save(); } });
    say(); return h('div', { className: 'm' }, h('strong', {}, `${i + 1}. ${fmt(dist(c), 3)} m`), h('label', { htmlFor: 'real' + i }, h('br'), 'Mått med måttband, i meter'), inp, out, h('button', { textContent: 'Ta bort', onclick: () => { cur.items.splice(i, 1); draw(); save(); if (cur.items.length) measures(); else $('sheet').hidden = true; } }));
  }).reverse());
}
$('about').onclick = () => { if ($('sheet').hidden || $('sheet').dataset.k !== 'q') quality(); else $('sheet').hidden = true; };
function quality() {
  const r = cur.report, m = cur, row = (a, b) => [h('dt', {}, a), h('dd', {}, b)]; mode(false); $('sheet').hidden = false; $('sheet').dataset.k = 'q';
  $('sheet').replaceChildren(h('h2', {}, r.synthetic ? 'Syntetisk testdata' : 'Kvalitet'), ...r.warnings.map(w => h('p', { className: 'warn' }, w)), ...(m.stored === false ? [h('p', { className: 'warn' }, 'Modellen kunde inte sparas i telefonen och försvinner när du stänger sidan.')] : []),
    h('dl', {}, ...row('Storlek', r.hi.map((v, i) => fmt(v - r.lo[i], 2)).join(' × ') + ' m'), ...row('Punkter', `${fmt(r.points)}, ${fmt(r.voxel * 100)} cm`), ...(r.surface ? row('Yta', `${fmt(r.surface.triangles)} trianglar, ${fmt(r.surface.textured * 100)} % med foto${r.surface.filled ? `, ${fmt(r.surface.filled)} små hål ifyllda` : ''}`) : []), ...row('Bilder', `${fmt(r.keyframes)} använda av ${fmt(r.frames)}`), ...(r.loops ? row('Återbesök', `${fmt(r.loops)} platser kändes igen och användes för att rätta vägen`) : []), ...row('Passning', r.near ? `${fmt(r.near.median / 10, 1)} cm mellan bilder` : 'Kunde inte mätas'), ...row('Kameraläge', r.aligned ? 'Rättat av appen' : 'Från telefonen'), ...row('Drift', r.back ? `omkring ${fmt(r.back.p90 / 10)} cm` : 'Kunde inte mätas')),
    h('p', {}, (r.surface ? 'Ytan är rekonstruerad ur mätningarna, punkterna är uppmätta. ' : r.surface === null ? 'Punkterna är uppmätta. ' : 'Välj inspelningen igen för att få en yta med foton. Punkterna är uppmätta. ') + 'Kontrollera skalan genom att mäta en vägg med måttband.'));
}
/** Export: webbsida att gå omkring i, eller punkter för andra 3D-program. */
$('share').onclick = () => { if ($('sheet').hidden || $('sheet').dataset.k !== 'e') exporting(); else $('sheet').hidden = true; };
/** Sparar en fil: via Claude när sidan körs där, annars som vanlig nedladdning. */
const saver = async () => window.claude ? await (window.claude.use?.('downloads') ?? null) : { async save({ filename, data }) { const a = h('a', { href: URL.createObjectURL(data), download: filename }); document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); } };
async function exporting() {
  const m = cur, r = m.report, file = t => (t.trim() || 'modell').replace(/[^\wåäöÅÄÖ -]/g, '_'); mode(false); $('sheet').hidden = false; $('sheet').dataset.k = 'e';
  const P = (...k) => h('p', {}, ...k), LI = (...k) => h('li', {}, ...k), B = t => h('strong', {}, t), big = t => h('button', { className: 'main big', textContent: t }), small = t => h('button', { className: 'link', textContent: t });
  const name = h('input', { id: 'x-name', value: m.name, maxLength: 80 }), note = h('p', { role: 'status' }), box = h('div'), err = e => { console.error(e); note.textContent = e?.code === 'declined' ? 'Filen sparades inte.' : e?.message || `Det gick inte (${e?.code || e}).`; };
  const field = [h('label', { htmlFor: 'x-name' }, 'Rubrik som besökaren ser'), name], warn = h('p', { className: 'warn' }, 'Alla som får länken eller filen ser hela modellen och fotona. Kontrollera att inget privat syns.');
  const make = back => page({ back, title: name.value.trim() || m.name, parts: m.parts, eye: r.eye || { p: r.lo.map((v, i) => (v + r.hi[i]) / 2), d: [0, 0, -1] }, lo: r.lo, hi: r.hi, glow: glow.value }, cropper(m.parts), t => { note.textContent = t; });
  const run = async f => { const all = [...$('sheet').querySelectorAll('button')]; all.forEach(b => { b.disabled = true; }); packing = true; awake(); try { await f(); } catch (e) { err(e); } packing = false; awake(); all.forEach(b => { b.disabled = false; }); };
  const store = (what, done) => run(async () => {
    const dl = await saver(); if (!dl) throw Error('Filer kan inte sparas i den här visningen.');
    const f = await what(); packing = false; note.textContent = `Filen är klar, ${fmt(f.data.size / 1e6, 1)} MB.`; await dl.save(f); note.textContent = 'Filen är sparad.'; done?.();
  });
  const html = async () => ({ filename: file(name.value) + '.html', data: await make() });
  const pts = small('Spara mätpunkter för CAD (PLY)'); pts.onclick = () => store(async () => ({ filename: file(name.value) + '.zip', data: zip(file(name.value) + '.ply', new Uint8Array(await ply(m).arrayBuffer())) }));
  const keep = small('Spara som fil i stället'); keep.onclick = () => store(html);

  function asFile() {
    const web = big('Spara filen'), next = h('div', { hidden: true }, P(B('Filen är sparad. Skicka den till Claude i chatten.')), P('Skriv ', B('lägg ut i galleriet'), ' om alla ska få se den, eller ', B('gör en privat länk'), ' om bara några ska det.'));
    web.onclick = () => store(html, () => { note.textContent = ''; next.hidden = false; next.scrollIntoView({ block: 'nearest' }); });
    box.replaceChildren(P('Andra kan gå omkring i modellen i sin webbläsare. Spara den som en fil, så hjälper Claude dig att lägga ut den.'), ...field, web, note, next, warn, pts);
  }
  /** Engångskopplingen. Fortsätter med det man höll på med när den är klar. */
  function setup(then) {
    const inp = h('input', { id: 'x-kod', type: 'password', autocomplete: 'off', placeholder: 'github_pat_' }), go = big('Klistra in koden'), to = `https://github.com/settings/personal-access-tokens/new?name=3D-Scan-${Date.now().toString(36).slice(-5)}&target_name=${repo.split('/')[0]}&expires_in=366&contents=write`;
    const use = () => run(async () => { const t = inp.value.trim(); if (!t.startsWith('github_pat_')) throw Error('Det där är inte koden. Den börjar med github_pat_'); note.textContent = 'Kontrollerar koden'; await connect(t); inp.value = ''; note.textContent = ''; setTimeout(then); });
    go.onclick = async () => { if (!inp.value) try { inp.value = await navigator.clipboard.readText(); } catch { /* klistra in för hand */ } if (inp.value) use(); else { note.textContent = 'Håll fingret i rutan och välj Klistra in.'; inp.focus(); } };
    inp.oninput = () => { go.textContent = 'Koppla'; };
    box.replaceChildren(P(B('Koppla telefonen. Görs bara en gång.')), h('ol', {}, LI(h('a', { href: to, target: '_blank', rel: 'noopener' }, 'Öppna GitHub'), '. Måste du logga in, kom tillbaka och tryck här igen.'), LI('Bläddra till ', B('Repository access'), '. Välj ', B('Only select repositories'), '.'), LI('Tryck på ', B('Select repositories'), ', välj ', B(repo.split('/')[1]), ' och tryck utanför listan.'), LI('Rör inget annat. Tryck på ', B('Generate token'), ' längst ner, och en gång till om en ruta kommer upp.'), LI('Kopiera koden som börjar med ', B('github_pat_'), '. Den visas bara en gång.'), LI('Kom tillbaka hit och tryck på knappen.')),
      go, h('label', { htmlFor: 'x-kod' }, 'Kod'), inp, note, P('Koden sparas bara i telefonen. Skicka den aldrig till någon.'));
  }
  function form() {
    const old = m.pub, go = big(old ? 'Uppdatera' : 'Lägg ut'), pw = h('input', { id: 'x-pw', value: old?.password || '', autocomplete: 'off', autocapitalize: 'none', spellcheck: false, placeholder: 'Tomt: öppen för alla', maxLength: 60 }), idea = small('Föreslå ett lösenord'), off = small('Koppla från telefonen');
    if (old) name.value = old.title;
    idea.onclick = () => { pw.value = suggest(); }; off.onclick = () => { token.set(''); note.textContent = 'Telefonen är frånkopplad.'; off.remove(); };
    const send = () => run(async () => {
      const title = name.value.trim() || m.name, password = pw.value.trim(); if (password && password.length < 8) throw Error('Lösenordet behöver minst 8 tecken. Låsta filer går att hämta, så korta lösenord kan knäckas.');
      const f = await make(true), thumb = password ? null : await photo(m); note.textContent = password ? 'Låser modellen' : 'Gör klart modellen'; await new Promise(ok => setTimeout(ok, 50));
      const { job, parts } = await prepare({ title, info: new Date(m.id).toLocaleDateString('sv-SE'), html: f, thumb, password }, old), u = { mid: m.id, job, parts };
      ups.set(m.id, u); await tx('readwrite', (x, y) => { y.put(parts, 'upp:' + m.id); y.put({ mid: m.id, job }, 'lage:' + m.id); }).catch(() => {}); note.textContent = '';
      ship(u); if (cur === m) going(u);
    });
    go.onclick = () => { if (token.get()) send(); else { const t = name.value; setup(() => { form(); name.value = t; $('x-pw').value = pw.value; box.querySelector('.big').click(); }); } };
    box.replaceChildren(P('Modellen läggs i galleriet på din hemsida.'), ...field, h('label', { htmlFor: 'x-pw' }, 'Lösenord för den här modellen'), pw, idea, go, note, h('p', { className: 'warn' }, 'Utan lösenord kan alla se modellen och fotona. Rubriken syns alltid.'), keep, h('br'), pts, ...(token.get() ? [h('br'), off] : []));
  }
  /** Medan modellen laddas upp. Den fortsätter även om panelen stängs. */
  function going(u) {
    const old = !!m.pub, bar = h('progress', { max: 1, ariaLabel: 'Uppladdning' }), t = h('p', { role: 'status' }), on = big('Fortsätt'), no = small('Avbryt uppladdningen');
    on.onclick = () => { if (token.get()) ship(u); else setup(() => { going(u); ship(u); }); }; no.onclick = async () => { await quit(m.id); if (m.pub) out(true); else form(); };
    const again = small('Koppla telefonen med en ny kod'); again.onclick = () => setup(() => { going(u); ship(u); });
    u.show = () => { if (u.done) { if (t.isConnected) { m.pub = u.done; out(old); } return; } bar.value = share(u); t.textContent = u.error || `${u.msg || 'Laddar upp'}, ${fmt(100 * share(u))} % av ${fmt(u.job.size / 1e6, 1)} MB`; on.hidden = again.hidden = !u.error; };
    box.replaceChildren(P(B(u.job.title)), bar, t, on, again, P('Skärmen hålls tänd. Du kan använda appen under tiden. Byter du app eller låser telefonen pausas uppladdningen och fortsätter när du öppnar appen igen.'), no); u.show();
  }
  function out(again) {
    const s = m.pub, u = link(s), url = h('input', { id: 'x-lank', value: u, readOnly: true, onfocus: () => url.select() }), send = big('Skicka länken'), copy = h('button', { textContent: 'Kopiera länken' }), edit = h('button', { textContent: 'Ändra' }), see = h('a', { href: gallery(), target: '_blank', rel: 'noopener' }, 'Se galleriet'), del = small('Ta bort från hemsidan');
    const clip = async () => { try { await navigator.clipboard.writeText(u); } catch { url.focus(); url.select(); document.execCommand('copy'); } copy.textContent = 'Kopierad'; };
    copy.onclick = clip; edit.onclick = form; send.onclick = async () => { if (!navigator.share) return clip(); try { await navigator.share({ title: s.title, url: u }); } catch (e) { if (e.name !== 'AbortError') clip(); } };
    del.onclick = () => { if (!del.dataset.sure) { del.dataset.sure = 1; del.textContent = 'Säker? Den försvinner för alla. Tryck igen'; return; } if (!token.get()) { setup(() => out(true)); return; } run(async () => { note.textContent = 'Tar bort'; await unpublish(s); delete m.pub; if (cur === m) save(); form(); note.textContent = 'Borttagen. Det tar någon minut innan den försvinner.'; }); };
    const state = h('p', { role: 'status' }, again ? 'Utlagd. Ändringar syns efter någon minut.' : 'Utlagd. Den syns om någon minut.');
    box.replaceChildren(state, ...(s.password ? [P('Lösenord: ', B(s.password)), P('Skicka helst lösenordet separat från länken.')] : [P('Öppen för alla.')]), h('label', { htmlFor: 'x-lank' }, 'Länk'), url, send, h('div', { className: 'pair' }, copy, edit, see), note, del, h('br'), keep, h('br'), pts);
    if (!again) live(s, () => state.isConnected).then(ok => { state.textContent = ok ? 'Klart! Modellen finns på hemsidan.' : 'Modellen syns inte än. Prova länken om en stund.'; });
  }
  $('sheet').replaceChildren(h('h2', {}, 'Dela modellen'), box);
  if (!m.parts?.length) box.replaceChildren(P('Den här modellen är sparad med en äldre version. Gå tillbaka och välj inspelningens ZIP-fil igen, så går den att dela.'), note, pts);
  else if (!canLink) asFile(); else if (ups.has(m.id)) going(ups.get(m.id)); else if (m.pub) out(true); else form();
}
/** Bild till galleriet: startvyn, utan mått och knappar. */
async function photo(m) {
  const r = m.report, e = r.eye || { p: r.lo.map((v, i) => (v + r.hi[i]) / 2), d: [0, 0, -1] }, c = new THREE.PerspectiveCamera(62, 4 / 3, .03, 400), cv = Object.assign(document.createElement('canvas'), { width: 880, height: 660 }), k = clip.constant, dpr = gl.getPixelRatio();
  c.position.set(...e.p); c.lookAt(e.p[0] + e.d[0], e.p[1] + Math.max(-.4, Math.min(.2, e.d[1])), e.p[2] + e.d[2]);
  gl.setPixelRatio(1); gl.setSize(880, 660, false); clip.constant = 1e6; marks.visible = false; gl.render(scene, c); cv.getContext('2d').drawImage(gl.domElement, 0, 0);
  marks.visible = true; clip.constant = k; gl.setPixelRatio(dpr); W = 0;
  return new Promise(ok => cv.toBlob(ok, 'image/jpeg', .82));
}
function ply(m) {
  const n = m.pos.length / 3, head = new TextEncoder().encode(['ply', 'format binary_little_endian 1.0', 'comment HP Trading 3D Scan', 'comment units metres, Y up', 'comment geometry_class measured', ...(m.report.synthetic ? ['comment SYNTHETIC TEST DATA'] : []), `element vertex ${n}`, ...['x', 'y', 'z'].map(k => 'property float ' + k), ...['red', 'green', 'blue'].map(k => 'property uchar ' + k), 'end_header', ''].join('\n'));
  const b = new Uint8Array(n * 15), d = new DataView(b.buffer);
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) { d.setFloat32(15 * i + 4 * k, m.pos[3 * i + k], true); b[15 * i + 12 + k] = m.col[3 * i + k]; }
  return new Blob([head, b], { type: 'application/octet-stream' });
}
document.addEventListener('visibilitychange', awake);
if (canLink) navigator.storage?.persist?.().catch(() => {});
orbit.enabled = false; cottage(); list(); if (canLink) resume();
