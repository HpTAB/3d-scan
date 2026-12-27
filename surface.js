/* Yta med fototextur. Laddas av engine.js i samma worker.
   Djupbilder -> avståndsfält (TSDF) -> yta (surface nets) -> varje triangel får det bästa fotot. */
'use strict';

const BS = 8, TEX = { w: 1440, h: 1080, max: 48 };
const bkey = (x, y, z) => (x + 65536) * 17179869184 + (y + 65536) * 131072 + (z + 65536);

class Tsdf {
  constructor(size, maxBlocks, trunc = Math.max(4 * size, 0.04)) { this.size = size; this.trunc = trunc; this.max = maxBlocks; this.map = new Map(); this.blocks = []; }
  block(x, y, z) {
    const k = bkey(x, y, z); let b = this.map.get(k);
    if (!b) {
      if (this.blocks.length >= this.max) return null;
      b = { x, y, z, d: new Float32Array(512), w: new Float32Array(512), n: new Uint8Array(512), seen: -1, v: null };
      this.map.set(k, b); this.blocks.push(b);
    }
    return b;
  }
  integrate(L, k, R, p, id) {
    const { w, h, data } = L.D, m = L.weak ? L.m.map((v, i) => v || 2 * L.weak[i]) : L.m, s = this.size, T = this.trunc, B = s * BS, hit = [];
    let lk = -1;
    for (let v = 0; v < h; v += 2) for (let u = 0; u < w; u += 2) {
      const i = v * w + u; if (!m[i]) continue;
      const z0 = data[i] / 1000, a = (u - k[2]) / k[0], b = (v - k[3]) / k[1];
      const dx = R[0] * a + R[1] * b + R[2], dy = R[3] * a + R[4] * b + R[5], dz = R[6] * a + R[7] * b + R[8];
      for (const z of [z0 - T, z0, z0 + T]) {
        const x = Math.floor((p[0] + dx * z) / B), y = Math.floor((p[1] + dy * z) / B), q = Math.floor((p[2] + dz * z) / B), key = bkey(x, y, q);
        if (key === lk) continue; lk = key;
        const c = this.block(x, y, q); if (c && c.seen !== id) { c.seen = id; hit.push(c); }
      }
    }
    for (const c of hit) {
      const ox = c.x * B - p[0], oy = c.y * B - p[1], oz = c.z * B - p[2];
      for (let i = 0, z = 0; z < BS; z++) for (let y = 0; y < BS; y++) for (let x = 0; x < BS; x++, i++) {
        const X = ox + x * s, Y = oy + y * s, Z = oz + z * s, cz = R[2] * X + R[5] * Y + R[8] * Z; if (cz < 0.15) continue;
        const u = Math.round((R[0] * X + R[3] * Y + R[6] * Z) / cz * k[0] + k[2]), v = Math.round((R[1] * X + R[4] * Y + R[7] * Z) / cz * k[1] + k[3]);
        if (u < 0 || v < 0 || u >= w || v >= h) continue;
        const q = v * w + u; if (!m[q]) continue;
        const e = data[q] / 1000 - cz; if (e < -T) continue;
        const g = (m[q] === 2 ? .04 : 1) / (cz * cz), W = c.w[i] + g;
        c.d[i] += (Math.min(1, e / T) - c.d[i]) * g / W; c.w[i] = W; c.n[i] = Math.min(255, c.n[i] + (m[q] === 2 ? 1 : 4));      // åtta osäkra bilder väger som två säkra
      }
    }
  }
  /** Naive surface nets: en hörnpunkt per cell där ytan passerar, sedan fyrhörningar mellan dem. */
  mesh(minViews) {
    minViews *= 4;
    const S = 9, D = new Float32Array(S * S * S), ok = new Uint8Array(S * S * S), pos = [], s = this.size, at = (x, y, z) => x + S * (y + S * z);
    const load = b => {
      for (let q = 0; q < 8; q++) {
        const n = q ? this.map.get(bkey(b.x + (q & 1), b.y + (q >> 1 & 1), b.z + (q >> 2))) : b;
        const [x0, x1] = q & 1 ? [8, 9] : [0, 8], [y0, y1] = q & 2 ? [8, 9] : [0, 8], [z0, z1] = q & 4 ? [8, 9] : [0, 8];
        for (let z = z0; z < z1; z++) for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const o = at(x, y, z), i = (x & 7) + 8 * ((y & 7) + 8 * (z & 7)); ok[o] = n && n.n[i] >= minViews ? 1 : 0; D[o] = n ? n.d[i] : 0; }
      }
    };
    const E = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]], co = Array.from({ length: 8 }, (_, q) => at(q & 1, q >> 1 & 1, q >> 2));
    for (const b of this.blocks) {
      load(b); b.v = new Int32Array(512).fill(-1);
      for (let i = 0, z = 0; z < 8; z++) for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++, i++) {
        const o = at(x, y, z); let neg = 0, all = 1; for (let q = 0; q < 8; q++) { all &= ok[o + co[q]]; if (D[o + co[q]] < 0) neg++; }
        if (!all || !neg || neg === 8) continue;
        let n = 0, X = 0, Y = 0, Z = 0;
        for (const [a, c] of E) { const da = D[o + co[a]], dc = D[o + co[c]]; if (da < 0 === dc < 0) continue; const t = da / (da - dc); n++; X += (a & 1) + t * ((c & 1) - (a & 1)); Y += (a >> 1 & 1) + t * ((c >> 1 & 1) - (a >> 1 & 1)); Z += (a >> 2) + t * ((c >> 2) - (a >> 2)); }
        b.v[i] = pos.length / 3; pos.push((b.x * 8 + x + X / n) * s, (b.y * 8 + y + Y / n) * s, (b.z * 8 + z + Z / n) * s);
      }
    }
    const tri = [], vert = (b, x, y, z) => { if (x < 0 || y < 0 || z < 0) b = this.map.get(bkey(b.x - (x < 0), b.y - (y < 0), b.z - (z < 0))); return b ? b.v[(x & 7) + 8 * ((y & 7) + 8 * (z & 7))] : -1; };
    const quad = (a, b, c, d, f) => { if (a < 0 || b < 0 || c < 0 || d < 0) return; if (f) tri.push(a, b, c, a, c, d); else tri.push(a, c, b, a, d, c); };
    for (const b of this.blocks) {
      load(b);
      for (let z = 0; z < 8; z++) for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
        const o = at(x, y, z); if (!ok[o]) continue; const n = D[o] < 0;
        if (ok[o + 1] && D[o + 1] < 0 !== n) quad(vert(b, x, y - 1, z - 1), vert(b, x, y, z - 1), vert(b, x, y, z), vert(b, x, y - 1, z), n);
        if (ok[o + S] && D[o + S] < 0 !== n) quad(vert(b, x - 1, y, z - 1), vert(b, x - 1, y, z), vert(b, x, y, z), vert(b, x, y, z - 1), n);
        if (ok[o + S * S] && D[o + S * S] < 0 !== n) quad(vert(b, x - 1, y - 1, z), vert(b, x, y - 1, z), vert(b, x, y, z), vert(b, x - 1, y, z), n);
      }
    }
    return clean(new Float32Array(pos), Uint32Array.from(tri), this.size);
  }
}

/** Motstående halvkant för varje triangelkant, -1 längs ytans kanter. */
function twins(tri, V) {
  const n = tri.length; let cap = 1024; while (cap < 2 * n) cap *= 2;
  const key = new Float64Array(cap).fill(-1), val = new Int32Array(cap), tw = new Int32Array(n).fill(-1);
  for (let i = 0; i < n; i++) {
    const a = tri[i], b = tri[i % 3 === 2 ? i - 2 : i + 1], lo = Math.min(a, b), hi = Math.max(a, b), k = lo * V + hi;
    let h = Math.imul(lo, 73856093) ^ Math.imul(hi, 19349663); h = (h ^ h >>> 15) & cap - 1;
    while (key[h] !== -1 && key[h] !== k) h = h + 1 & cap - 1;
    if (key[h] === -1 || val[h] < 0) { key[h] = k; val[h] = i; } else { tw[i] = val[h]; tw[val[h]] = i; val[h] = -1; }
  }
  return tw;
}

/** Tar bort trianglar som sticker ut som flikar längs kanten. */
function trim(pos, T) {
  for (let k = 0; k < 2; k++) { const tw = twins(T, pos.length / 3); T = T.filter((_, i) => { const f = i - i % 3; return (tw[f] < 0) + (tw[f + 1] < 0) + (tw[f + 2] < 0) < 2; }); }
  return T;
}

/** Fyller små hål med trianglar runt hålets mitt. */
function fill(pos, T, gap) {
  const V = pos.length / 3, P = Array.from(pos);
  const tw = twins(T, V), next = new Int32Array(V).fill(-1), out = [], seen = new Uint8Array(V); let filled = 0;
  for (let i = 0; i < T.length; i++) if (tw[i] < 0) { const a = T[i], b = T[i % 3 === 2 ? i - 2 : i + 1]; next[a] = next[a] === -1 ? b : -2; }
  for (let v = 0; v < V; v++) {
    if (next[v] < 0 || seen[v]) continue;
    const loop = []; let u = v, len = 0;
    while (u >= 0 && !seen[u] && next[u] >= 0) { seen[u] = 1; loop.push(u); const w = next[u]; len += Math.hypot(P[3 * u] - P[3 * w], P[3 * u + 1] - P[3 * w + 1], P[3 * u + 2] - P[3 * w + 2]); u = w; }
    if (u !== v || loop.length < 3 || len > gap) continue;
    const c = P.length / 3; for (let q = 0; q < 3; q++) P.push(loop.reduce((t, a) => t + P[3 * a + q], 0) / loop.length);
    loop.forEach((a, i) => out.push(loop[(i + 1) % loop.length], a, c)); filled++;
  }
  const all = new Uint32Array(T.length + out.length); all.set(T); all.set(out, T.length);
  return { pos: new Float32Array(P), tri: all, filled };
}

/** Rundar taggiga kanter genom att jämna ut kantlinjen, i ytans kant och inte inne i den. */
function soften(p, tri) {
  const V = p.length / 3, tw = twins(tri, V), next = new Int32Array(V).fill(-1), prev = new Int32Array(V).fill(-1);
  for (let i = 0; i < tri.length; i++) if (tw[i] < 0) { const a = tri[i], b = tri[i % 3 === 2 ? i - 2 : i + 1]; next[a] = next[a] === -1 ? b : -2; prev[b] = prev[b] === -1 ? a : -2; }
  const rim = []; for (let v = 0; v < V; v++) if (next[v] >= 0 && prev[v] >= 0) rim.push(v);
  const d = new Float32Array(rim.length * 3);
  for (let it = 0; it < 30; it++) {
    const f = it & 1 ? -.52 : .5;
    rim.forEach((v, i) => { for (let q = 0; q < 3; q++) d[3 * i + q] = f * ((p[3 * next[v] + q] + p[3 * prev[v] + q]) / 2 - p[3 * v + q]); });
    rim.forEach((v, i) => { for (let q = 0; q < 3; q++) p[3 * v + q] += d[3 * i + q]; });
  }
}

/** Tar bort lösa smådelar och jämnar ut mätbruset utan att modellen krymper (Taubin). */
function clean(pos, tri, size) {
  // Fyll före putsningen, annars hinner små hål växa. Omkrets under 25 cm, eller 16 rutor när ytan är grov
  const gap = Math.max(.25, 16 * size), a = fill(pos, tri, gap), t0 = fill(a.pos, trim(a.pos, a.tri), gap); pos = t0.pos; tri = t0.tri; t0.filled += a.filled;
  const fine = Math.max(1, (.02 / size) ** 2);
  const n = pos.length / 3, par = new Int32Array(n).map((_, i) => i), find = i => { while (par[i] !== i) i = par[i] = par[par[i]]; return i; };
  for (let i = 0; i < tri.length; i += 3) { const a = find(tri[i]); par[find(tri[i + 1])] = a; par[find(tri[i + 2])] = a; }
  const cnt = new Uint32Array(n); for (let i = 0; i < tri.length; i += 3) cnt[find(tri[i])]++;
  const keep = tri.filter((_, i) => cnt[find(tri[i])] >= 150 * fine), map = new Int32Array(n).fill(-1), P = []; let m = 0;
  for (let i = 0; i < keep.length; i++) { const v = keep[i]; if (map[v] < 0) { map[v] = m++; P.push(pos[3 * v], pos[3 * v + 1], pos[3 * v + 2]); } keep[i] = map[v]; }
  const p = new Float32Array(P), sum = new Float32Array(p.length), k = new Uint16Array(m);
  for (let it = 0, n = 2 * Math.min(12, Math.round(3 * fine)); it < n; it++) {
    const f = it & 1 ? -.53 : .5;
    sum.fill(0); k.fill(0);
    for (let i = 0; i < keep.length; i += 3) for (let e = 0; e < 3; e++) { const a = keep[i + e], b = keep[i + (e + 1) % 3]; for (let c = 0; c < 3; c++) { sum[3 * a + c] += p[3 * b + c]; sum[3 * b + c] += p[3 * a + c]; } k[a]++; k[b]++; }
    for (let i = 0; i < m; i++) if (k[i]) for (let c = 0; c < 3; c++) p[3 * i + c] += f * (sum[3 * i + c] / k[i] - p[3 * i + c]);
  }
  soften(p, keep);
  // Brus kan vika enstaka trianglar bakåt. De vänds, annars syns hål rakt genom ytan.
  const nrm = i => { const [a, b, c] = [3 * keep[i], 3 * keep[i + 1], 3 * keep[i + 2]], u = [0, 1, 2].map(q => p[b + q] - p[a + q]), v = [0, 1, 2].map(q => p[c + q] - p[a + q]); return [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]; };
  let vn = new Float32Array(p.length); for (let i = 0; i < keep.length; i += 3) { const n = nrm(i); for (let e = 0; e < 3; e++) for (let c = 0; c < 3; c++) vn[3 * keep[i + e] + c] += n[c]; }
  for (let it = 0; it < 2; it++) { const q = vn.slice(); for (let i = 0; i < keep.length; i += 3) for (let e = 0; e < 3; e++) for (let c = 0; c < 3; c++) q[3 * keep[i + e] + c] += vn[3 * keep[i + (e + 1) % 3] + c]; vn = q; }
  for (let i = 0; i < keep.length; i += 3) { const n = nrm(i); let t = 0; for (let e = 0; e < 3; e++) for (let c = 0; c < 3; c++) t += n[c] * vn[3 * keep[i + e] + c]; if (t < 0) { const x = keep[i + 1]; keep[i + 1] = keep[i + 2]; keep[i + 2] = x; } }
  return { pos: p, tri: keep, filled: t0.filled };
}

/** Väljer foton: få, stillastående och tillsammans täckande så mycket yta som möjligt. */
async function chooseViews(keys, frames, load, W, H, max) {
  const idx = new Map(frames.map((f, i) => [f, i])), speed = f => { const i = idx.get(f), a = frames[Math.max(0, i - 1)], b = frames[Math.min(frames.length - 1, i + 1)]; let t = 0; for (let q = 0; q < 9; q++) t += a.R[q] * b.R[q]; return (Math.acos(Math.max(-1, Math.min(1, (t - 1) / 2))) + .4 * Math.hypot(a.p[0] - b.p[0], a.p[1] - b.p[1], a.p[2] - b.p[2])) / Math.max(b.t - a.t, 1e-3); };
  const groups = Math.min(260, keys.length), cand = [];
  for (let g = 0; g < groups; g++) { const s = keys.slice(Math.floor(g * keys.length / groups), Math.floor((g + 1) * keys.length / groups)); if (s.length) cand.push(s.reduce((a, b) => speed(b) < speed(a) ? b : a)); }
  const sets = [];
  for (const f of cand) {
    const L = await load(f); if (!L) continue;
    const { w, h } = L.D, k = scaleK(f.k, W, H, w, h), c = new Map(), blur = 1 / (1 + 2 * speed(f));
    for (let v = 6; v < h - 6; v += 5) for (let u = 6; u < w - 6; u += 5) {
      const i = v * w + u; if (!L.m[i]) continue;
      const z = L.D.data[i] / 1000, x = (u - k[2]) / k[0] * z, y = (v - k[3]) / k[1] * z, R = f.R, q = r => Math.floor((R[3 * r] * x + R[3 * r + 1] * y + R[3 * r + 2] * z + f.p[r]) / .12);
      const key = bkey(q(0), q(1), q(2)), g = blur / Math.max(z, .7); if (!(c.get(key) >= g)) c.set(key, g);
    }
    sets.push({ f, c });
  }
  const best = new Map(), out = [];
  while (out.length < max && sets.length) {
    let bi = -1, bg = 0;
    sets.forEach((s, i) => { let g = 0; for (const [k, v] of s.c) g += Math.max(0, v - (best.get(k) || 0)); if (g > bg) { bg = g; bi = i; } });
    if (bi < 0 || bg < 1.5) break;
    const s = sets.splice(bi, 1)[0]; for (const [k, v] of s.c) if (v > (best.get(k) || 0)) best.set(k, v);
    out.push(s.f);
  }
  return out;
}

/** Hur mycket fotot ska ljusas upp eller mörkas i varje hörn för att möta alla bilders medelfärg.
    Kvoten jämnas ut längs ytan, så att bara exponeringen ändras och inte detaljerna. */
function level(ratio, ix) {
  const n = ratio.length / 3, k = new Uint16Array(n); for (const i of ix) k[i] += 2;
  let a = ratio;
  for (let it = 0; it < 60; it++) {
    const b = new Float32Array(a.length);
    for (let f = 0; f < ix.length; f += 3) for (let e = 0; e < 3; e++) { const u = 3 * ix[f + e], v = 3 * ix[f + (e + 1) % 3]; for (let c = 0; c < 3; c++) { b[u + c] += a[v + c]; b[v + c] += a[u + c]; } }
    for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) b[3 * i + c] = .4 * a[3 * i + c] + .6 * b[3 * i + c] / k[i];
    a = b;
  }
  return Uint8Array.from(a, x => Math.round(127.5 * Math.exp(x)));
}

/** Ger varje triangel ett foto och delar upp ytan i en del per foto. */
async function texture(mesh, views, load, W, H, colorAt) {
  const { pos, tri } = mesh, F = tri.length / 3, V = pos.length / 3, K = 5, lab = new Int16Array(F * K).fill(-1), sc = new Float32Array(F * K), N = new Float32Array(F * 3), C = new Float32Array(F * 3), col = new Uint8Array(V * 3);
  for (let v = 0; v < V; v++) col.set(colorAt(pos[3 * v], pos[3 * v + 1], pos[3 * v + 2]), 3 * v);
  for (let f = 0; f < F; f++) {
    const [a, b, c] = [tri[3 * f] * 3, tri[3 * f + 1] * 3, tri[3 * f + 2] * 3], u = [0, 1, 2].map(i => pos[b + i] - pos[a + i]), w = [0, 1, 2].map(i => pos[c + i] - pos[a + i]);
    const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]], l = Math.hypot(...n) || 1;
    for (let i = 0; i < 3; i++) { N[3 * f + i] = n[i] / l; C[3 * f + i] = (pos[a + i] + pos[b + i] + pos[c + i]) / 3; }
  }
  const proj = (f, k, x, y, z) => { const R = f.R, X = x - f.p[0], Y = y - f.p[1], Z = z - f.p[2], c = R[2] * X + R[5] * Y + R[8] * Z; return [((R[0] * X + R[3] * Y + R[6] * Z) / c * k[0] + k[2] + .5) / k[4], ((R[1] * X + R[4] * Y + R[7] * Z) / c * k[1] + k[3] + .5) / k[5], c]; };
  const ks = views.map(v => [...v.f.k, W, H]);
  for (let j = 0; j < views.length; j++) {
    const v = views[j], L = await load(v.f), { w, h, data } = L.D;
    for (let f = 0; f < F; f++) {
      const x = C[3 * f], y = C[3 * f + 1], z = C[3 * f + 2], dx = v.f.p[0] - x, dy = v.f.p[1] - y, dz = v.f.p[2] - z, d = Math.hypot(dx, dy, dz), cos = (N[3 * f] * dx + N[3 * f + 1] * dy + N[3 * f + 2] * dz) / d;
      if (cos < .2 || d > 5.5) continue;
      const [a, b, c] = proj(v.f, ks[j], x, y, z); if (c < .2 || a < .02 || a > .98 || b < .02 || b > .98) continue;
      const q = Math.floor(b * h) * w + Math.floor(a * w), D = data[q] / 1000; if (!D || Math.abs(D - c) > .02 + .03 * c) continue;     // skymd
      const s = cos / Math.max(c, .6) * Math.min(1, 12 * Math.min(a, 1 - a, b, 1 - b));
      for (let i = 0; i < K; i++) if (s > sc[f * K + i]) { for (let m = K - 1; m > i; m--) { sc[f * K + m] = sc[f * K + m - 1]; lab[f * K + m] = lab[f * K + m - 1]; } sc[f * K + i] = s; lab[f * K + i] = j; break; }
    }
  }
  // Grannar bör ha samma foto, annars syns skarvar överallt
  const pick = new Int16Array(F); for (let f = 0; f < F; f++) pick[f] = lab[f * K];
  const nb = twins(tri, V).map(i => i < 0 ? -1 : Math.floor(i / 3));
  for (let it = 0; it < 14; it++) for (let q = 0; q < F; q++) {
    const f = it & 1 ? F - 1 - q : q; if (lab[f * K] < 0) continue;
    let bs = -1, bl = pick[f];
    for (let i = 0; i < K; i++) { const l = lab[f * K + i]; if (l < 0) break; let s = sc[f * K + i] / sc[f * K]; for (let e = 0; e < 3; e++) { const m = nb[3 * f + e]; if (m >= 0 && pick[m] === l) s += .55; } if (s > bs) { bs = s; bl = l; } }
    pick[f] = bl;
  }
  const parts = [], byView = Array.from({ length: views.length + 1 }, () => []);
  for (let f = 0; f < F; f++) byView[pick[f] < 0 ? views.length : pick[f]].push(f);
  // Mjuka skarvar: varje foto fortsätter genomskinligt ett par centimeter in över grannfotot
  const start = new Uint32Array(V + 1), inc = new Uint32Array(tri.length); for (const v of tri) start[v + 1]++; for (let v = 0; v < V; v++) start[v + 1] += start[v];
  { const at = start.slice(); for (let i = 0; i < tri.length; i++) inc[at[tri[i]]++] = Math.floor(i / 3); }
  const rings = Math.max(3, Math.min(9, Math.round(.06 / mesh.size))), sees = (f, j) => { for (let i = 0; i < K; i++) if (lab[f * K + i] === j) return true; return false; };
  const feather = (fs, j) => {
    const dist = new Map(), over = new Set(); let edge = [];
    for (const f of fs) for (let e = 0; e < 3; e++) { const m = nb[3 * f + e]; if (m >= 0 && pick[m] !== j) for (const v of [tri[3 * f + e], tri[3 * f + (e + 1) % 3]]) if (!dist.has(v)) { dist.set(v, 0); edge.push(v); } }
    for (let r = 1; r <= rings && edge.length; r++) {
      const more = [];
      for (const v of edge) for (let i = start[v]; i < start[v + 1]; i++) { const f = inc[i]; if (pick[f] === j || over.has(f) || !sees(f, j)) continue; over.add(f); for (let e = 0; e < 3; e++) { const u = tri[3 * f + e]; if (!dist.has(u)) { dist.set(u, r); more.push(u); } } }
      edge = more;
    }
    return { over: [...over], alpha: v => { const t = 1 - (dist.get(v) ?? 0) / rings; return Math.round(127.5 * t * t * (3 - 2 * t)); } };      // 50 % i skarven, 0 längst ut
  };
  let shot = 0;
  byView.forEach((fs, j) => {
    if (!fs.length) return;
    const soft = j < views.length ? feather(fs, j) : null, base = fs.length; if (soft) fs = fs.concat(soft.over);
    const re = new Map(), p = [], uv = [], c = [], ix = new Uint32Array(fs.length * 3); let o = 0;
    for (const f of fs) for (let e = 0; e < 3; e++) { const v = tri[3 * f + e]; let i = re.get(v); if (i === undefined) { i = re.size; re.set(v, i); p.push(pos[3 * v], pos[3 * v + 1], pos[3 * v + 2]); if (j < views.length) { const q = proj(views[j].f, ks[j], pos[3 * v], pos[3 * v + 1], pos[3 * v + 2]); uv.push(q[0], q[1]); const w = views[j].w, h = views[j].h, o = 4 * (Math.max(0, Math.min(h - 1, Math.floor(q[1] * h))) * w + Math.max(0, Math.min(w - 1, Math.floor(q[0] * w)))); for (let k = 0; k < 3; k++) c.push(Math.max(-.5, Math.min(.6, Math.log((col[3 * v + k] + 12) / (views[j].small[o + k] + 12))))); } else c.push(col[3 * v], col[3 * v + 1], col[3 * v + 2]); } ix[o++] = i; }
    if (j < views.length) shot += base;
    let tint = null;
    if (soft) { const l = level(new Float32Array(c), ix); tint = new Uint8Array(re.size * 4); for (const [v, i] of re) { tint[4 * i] = l[3 * i]; tint[4 * i + 1] = l[3 * i + 1]; tint[4 * i + 2] = l[3 * i + 2]; tint[4 * i + 3] = soft.alpha(v); } }
    parts.push({ base: base * 3, pos: new Float32Array(p), uv: j < views.length ? new Float32Array(uv) : null, col: tint || new Uint8Array(c), index: ix, image: j < views.length ? views[j].jpeg : null });
  });
  return { parts, triangles: F, textured: F ? shot / F : 0, photos: parts.filter(p => p.image).length };
}
