/* Rättar kamerapositionerna. Laddas av engine.js i samma worker.
   Varje djupbild passas mot den modell som byggts hittills (punkt mot avståndsfält). Telefonens egen
   position är startvärde och svag bindning, så att riktningar utan stöd i ytan inte glider iväg. */
'use strict';

/** Avstånd (m) och riktning i avståndsfältet, eller false utanför uppmätt yta. */
function probe(F, x, y, z, out) {
  const s = F.size, X = x / s, Y = y / s, Z = z / s, ix = Math.floor(X), iy = Math.floor(Y), iz = Math.floor(Z), a = X - ix, b = Y - iy, c = Z - iz, v = probe.v;
  let B = null, bx, by, bz;
  for (let q = 0; q < 8; q++) {
    const px = ix + (q & 1), py = iy + (q >> 1 & 1), pz = iz + (q >> 2), gx = px >> 3, gy = py >> 3, gz = pz >> 3;
    if (!B || gx !== bx || gy !== by || gz !== bz) { B = F.map.get(bkey(gx, gy, gz)); if (!B) return false; bx = gx; by = gy; bz = gz; }
    const i = (px & 7) + 8 * ((py & 7) + 8 * (pz & 7)); if (!B.n[i]) return false;
    v[q] = B.d[i]; if (v[q] >= 1) return false;
  }
  const x00 = v[0] + a * (v[1] - v[0]), x10 = v[2] + a * (v[3] - v[2]), x01 = v[4] + a * (v[5] - v[4]), x11 = v[6] + a * (v[7] - v[6]), y0 = x00 + b * (x10 - x00), y1 = x01 + b * (x11 - x01), k = F.trunc / s;
  out[0] = (y0 + c * (y1 - y0)) * F.trunc;
  out[1] = k * ((1 - c) * ((1 - b) * (v[1] - v[0]) + b * (v[3] - v[2])) + c * ((1 - b) * (v[5] - v[4]) + b * (v[7] - v[6])));
  out[2] = k * ((1 - c) * (x10 - x00) + c * (x11 - x01)); out[3] = k * (y1 - y0);
  return true;
}
probe.v = new Float64Array(8);

const mul3 = (A, B) => { const o = new Array(9); for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) o[3 * i + j] = A[3 * i] * B[j] + A[3 * i + 1] * B[3 + j] + A[3 * i + 2] * B[6 + j]; return o; };
const tr3 = A => [A[0], A[3], A[6], A[1], A[4], A[7], A[2], A[5], A[8]];
const app3 = (A, p) => [0, 3, 6].map(i => A[i] * p[0] + A[i + 1] * p[1] + A[i + 2] * p[2]);
function rot3(w) {
  const t = Math.hypot(...w); if (t < 1e-12) return [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const [x, y, z] = w.map(v => v / t), c = Math.cos(t), s = Math.sin(t), C = 1 - c;
  return [c + x * x * C, x * y * C - z * s, x * z * C + y * s, y * x * C + z * s, c + y * y * C, y * z * C - x * s, z * x * C - y * s, z * y * C + x * s, c + z * z * C];
}
const log3 = R => { const t = Math.acos(Math.max(-1, Math.min(1, (R[0] + R[4] + R[8] - 1) / 2))), k = t < 1e-6 ? .5 : t / (2 * Math.sin(t)); return [k * (R[7] - R[5]), k * (R[2] - R[6]), k * (R[3] - R[1])]; };
const WEAK = .1;

/** Egenvektorer till symmetrisk 6x6 (Jacobi). */
function eig6(M) {
  const A = Float64Array.from(M), V = new Float64Array(36); for (let i = 0; i < 6; i++) V[7 * i] = 1;
  for (let sweep = 0; sweep < 12; sweep++) for (let p = 0; p < 5; p++) for (let q = p + 1; q < 6; q++) {
    if (Math.abs(A[6 * p + q]) < 1e-14) continue;
    const th = (A[7 * q] - A[7 * p]) / (2 * A[6 * p + q]), t = Math.sign(th || 1) / (Math.abs(th) + Math.sqrt(th * th + 1)), c = 1 / Math.sqrt(t * t + 1), s = t * c;
    for (let k = 0; k < 6; k++) { const a = A[6 * k + p], b = A[6 * k + q]; A[6 * k + p] = c * a - s * b; A[6 * k + q] = s * a + c * b; }
    for (let k = 0; k < 6; k++) { const a = A[6 * p + k], b = A[6 * q + k]; A[6 * p + k] = c * a - s * b; A[6 * q + k] = s * a + c * b; }
    for (let k = 0; k < 6; k++) { const a = V[6 * k + p], b = V[6 * k + q]; V[6 * k + p] = c * a - s * b; V[6 * k + q] = s * a + c * b; }
  }
  return { val: [0, 1, 2, 3, 4, 5].map(i => A[7 * i]), V };
}

/** Passar en djupbild mot fältet. Ger ny position, eller null när stödet är för svagt. */
function fit6(F, pts, R0, p0, hold, Ra, pa, anchor) {
  let R = R0, p = p0; const o = [0, 0, 0, 0], N = pts.length / 4, H = new Float64Array(36), g = new Float64Array(6), J = [0, 0, 0, 0, 0, 0];
  const cost = (R, p, fill) => {
    let n = 0, e = 0, W = 0, S = 0; if (fill) { H.fill(0); g.fill(0); }
    for (let i = 0; i < pts.length; i += 4) {
      const a = pts[i], b = pts[i + 1], c = pts[i + 2], x = R[0] * a + R[1] * b + R[2] * c, y = R[3] * a + R[4] * b + R[5] * c, z = R[6] * a + R[7] * b + R[8] * c;
      if (!probe(F, x + p[0], y + p[1], z + p[2], o)) { continue; }
      const r = Math.abs(o[0]), w = pts[i + 3] * (r < .01 ? 1 : .01 / r); n++; e += pts[i + 3] * Math.min(r, .03); W += pts[i + 3];
      S += w; if (!fill) continue;
      J[0] = o[1]; J[1] = o[2]; J[2] = o[3]; J[3] = y * o[3] - z * o[2]; J[4] = z * o[1] - x * o[3]; J[5] = x * o[2] - y * o[1];
      for (let q = 0; q < 6; q++) { g[q] -= w * J[q] * o[0]; for (let s = q; s < 6; s++) H[6 * q + s] += w * J[q] * J[s]; }
    }
    return { n, e: W ? e / W : 1, W, S };
  };
  const start = cost(R, p, false); if (start.n < .3 * N || start.n < 150) return null;
  for (let it = 0; it < 8; it++) {
    const c = cost(R, p, true); if (c.n < .25 * N) return null;
    for (let q = 0; q < 6; q++) for (let s = 0; s < q; s++) H[6 * q + s] = H[6 * s + q];
    const dt = [0, 1, 2].map(i => p0[i] - p[i]), dr = log3(mul3(R0, tr3(R))), at = [0, 1, 2].map(i => pa[i] - p[i]), ar = log3(mul3(Ra, tr3(R)));
    for (let q = 0; q < 3; q++) { H[7 * q] += (hold + anchor) * c.W; g[q] += c.W * (hold * dt[q] + anchor * at[q]); H[7 * (q + 3)] += (hold + anchor) * c.W; g[q + 3] += c.W * (hold * dr[q] + anchor * ar[q]); }
    // Bara riktningar som ytan verkligen bestämmer rättas. Längs en slät vägg gäller telefonens rörelse.
    const u = [1, 1, 1, 1 / 1.5, 1 / 1.5, 1 / 1.5], E = eig6(H.map((v, i) => v * u[i / 6 | 0] * u[i % 6])), d = [0, 0, 0, 0, 0, 0];
    for (let e = 0; e < 6; e++) { if (E.val[e] < WEAK * c.S) continue; let t = 0; for (let q = 0; q < 6; q++) t += E.V[6 * q + e] * u[q] * g[q]; t /= E.val[e]; for (let q = 0; q < 6; q++) d[q] += t * E.V[6 * q + e] * u[q]; }
    R = mul3(rot3(d.slice(3)), R); p = [p[0] + d[0], p[1] + d[1], p[2] + d[2]];
    if (Math.hypot(...d) < 2e-5) break;
  }
  const end = cost(R, p, false), mv = Math.hypot(p[0] - p0[0], p[1] - p0[1], p[2] - p0[2]), an = Math.hypot(...log3(mul3(R, tr3(R0))));
  if (end.e > start.e * 1.03 + 2e-4 || end.n < .9 * start.n || mv > .12 || an > .09) return null;
  return { R, p, before: start.e, after: end.e };
}

/** Rättar alla nyckelbilder. Första varvet bygger modellen, det andra passar varje bild mot hela modellen.
    polish: lägena är redan rättade av closeLoops, så första varvet hoppas över och bilderna får bara flyttas lite. */
async function align(keys, load, W, H, say, polish) {
  const org = keys.map(f => ({ R: f.R, p: f.p })), stat = { moved: [], failed: 0 }, HOLD = .05, ANCHOR = polish ? .05 : .004;
  let round = polish ? 1 : 0;
  const sample = L => { const { w, h, data } = L.D, all = []; for (let q = 0, step = 11; q < w * h; q += step) if (L.m[q] && data[q] < 4000) all.push(q); const st = Math.max(1, all.length / (round ? 1800 : 1200)), o = []; for (let i = 0; i < all.length; i += st) o.push(all[Math.floor(i)]); return o; };
  const cloud = (L, k) => { const { w, data } = L.D, q = sample(L), o = new Float32Array(q.length * 4); q.forEach((i, n) => { const z = data[i] / 1000; o[4 * n] = (i % w - k[2]) / k[0] * z; o[4 * n + 1] = (Math.floor(i / w) - k[3]) / k[1] * z; o[4 * n + 2] = z; o[4 * n + 3] = 1 / Math.max(z, .5) ** 2; }); return o; };
  // Stora hem får grövre fält. Annars tar det slut på plats, och resten av bilderna har inget att passas mot.
  let size = .025; const some = []; for (let i = 0, st = Math.max(1, keys.length / 90); i < keys.length; i += st) { const f = keys[Math.floor(i)], L = await load(f); if (!L) continue; const k = scaleK(f.k, W, H, L.D.w, L.D.h); for (let q = 0; q < L.m.length; q += 23) if (L.m[q]) { const z = L.D.data[q] / 1000, g = app3(f.R, [(q % L.D.w - k[2]) / k[0] * z, (Math.floor(q / L.D.w) - k[3]) / k[1] * z, z]); some.push(g[0] + f.p[0], g[1] + f.p[1], g[2] + f.p[2]); } }
  const room = s => { const S = new Set(), B = 8 * s; for (let i = 0; i < some.length; i += 3) S.add(bkey(Math.floor(some[i] / B), Math.floor(some[i + 1] / B), Math.floor(some[i + 2] / B))); return S.size; };
  while (room(size) > 5000 && size < .06) size *= 1.2;
  for (; round < 2; round++) {
    const F = new Tsdf(size, 14000, .1);
    if (round) for (let i = 0; i < keys.length; i += 2) { const L = await load(keys[i]); if (L) F.integrate(L, scaleK(keys[i].k, W, H, L.D.w, L.D.h), keys[i].R, keys[i].p, i); say((1 + .5 * i / keys.length) / 2); }
    let C = [1, 0, 0, 0, 1, 0, 0, 0, 1], c = [0, 0, 0];
    for (let i = 0; i < keys.length; i++) {
      const f = keys[i], L = await load(f); if (!L) continue;
      const k = scaleK(f.k, W, H, L.D.w, L.D.h);
      if (!round) {
        // Startläge: telefonens rörelse sedan förra bilden, ovanpå den rättelse som redan gjorts
        f.R = mul3(C, org[i].R); const q = app3(C, org[i].p); f.p = [q[0] + c[0], q[1] + c[1], q[2] + c[2]];
      }
      const r = i || round ? fit6(F, cloud(L, k), f.R, f.p, HOLD, org[i].R, org[i].p, ANCHOR) : null;
      if (r) { f.R = r.R; f.p = r.p; } else if (polish) stat.failed++; else if (i) {
        // Inget stöd i ytan: gå sakta tillbaka mot telefonens egen position
        stat.failed++; const d = log3(mul3(org[i].R, tr3(f.R)));
        f.R = mul3(rot3(d.map(v => v * .05)), f.R); f.p = f.p.map((v, q) => v + .05 * (org[i].p[q] - v));
      }
      if (!round) { C = mul3(f.R, tr3(org[i].R)); const q = app3(C, org[i].p); c = [f.p[0] - q[0], f.p[1] - q[1], f.p[2] - q[2]]; if (i < 4 || i % 2 === 0) F.integrate(L, k, f.R, f.p, i); }
      say(round ? .75 + .25 * i / keys.length : .5 * i / keys.length);
    }
    F.map.clear(); F.blocks.length = 0;
  }
  stat.moved = keys.map((f, i) => Math.hypot(f.p[0] - org[i].p[0], f.p[1] - org[i].p[1], f.p[2] - org[i].p[2]) * 1000).sort((a, b) => a - b);
  return { org, ...stat };
}
