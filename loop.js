/* Känner igen platser som kameran varit på förut och rättar hela vägen efter det. Laddas av engine.js.
   Vägen delas i korta bitar. Bitar som ser samma yta vid olika tillfällen passas mot varandra, och
   varje passning måste hålla för en motkontroll. Sedan söks de lägen som bäst förenar telefonens egen
   rörelse med alla godkända passningar. Passningar som inte går ihop med resten tappar sin vikt. */
'use strict';

const LOOP = { segs: 120, minGap: 6, perSeg: 5, overlap: .35, agree: .8, rounds: 5, shots: 8, neff: 20, sig: .035, odo: 2, kern: 30 };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const pose = (A, B) => { const q = app3(A.R, B.p); return { R: mul3(A.R, B.R), p: [q[0] + A.p[0], q[1] + A.p[1], q[2] + A.p[2]] }; };      // A * B
const inv = A => { const R = tr3(A.R); return { R, p: app3(R, A.p).map(v => -v) }; };

/** Passar punkter mot fältet. Punkter vars yta vetter åt fel håll räknas inte, så att en väggs två sidor inte blandas ihop. */
function fitLoop(F, C, T0, idx, its, soft) {
  let { R, p } = T0; const { pts, ray, n } = C, o = [0, 0, 0, 0], H = new Float64Array(36), g = new Float64Array(6), J = new Float64Array(6);
  const run = fill => {
    let hit = 0, seen = 0, W = 0; if (fill) { H.fill(0); g.fill(0); }
    for (let i = 0; i < n; i += idx) {
      const a = pts[3 * i], b = pts[3 * i + 1], c = pts[3 * i + 2], x = R[0] * a + R[1] * b + R[2] * c, y = R[3] * a + R[4] * b + R[5] * c, z = R[6] * a + R[7] * b + R[8] * c;
      seen++; if (!probe(F, x + p[0], y + p[1], z + p[2], o)) continue;
      const u = ray[3 * i], v = ray[3 * i + 1], w = ray[3 * i + 2];
      if (o[1] * (R[0] * u + R[1] * v + R[2] * w) + o[2] * (R[3] * u + R[4] * v + R[5] * w) + o[3] * (R[6] * u + R[7] * v + R[8] * w) > 0) continue;
      const r = o[0] / soft, k = 1 / (1 + r * r) ** 2; hit += 1 / (1 + r * r); if (!fill) continue;
      W += k; J[0] = o[1]; J[1] = o[2]; J[2] = o[3]; J[3] = y * o[3] - z * o[2]; J[4] = z * o[1] - x * o[3]; J[5] = x * o[2] - y * o[1];
      for (let q = 0; q < 6; q++) { g[q] -= k * J[q] * o[0]; for (let s = q; s < 6; s++) H[6 * q + s] += k * J[q] * J[s]; }
    }
    if (fill) for (let q = 0; q < 6; q++) for (let s = 0; s < q; s++) H[6 * q + s] = H[6 * s + q];
    return { fit: hit / seen, W };
  };
  for (let it = 0; it < its; it++) {
    const { W } = run(true); if (W < 20) return null;
    const E = eig6(H), d = [0, 0, 0, 0, 0, 0];
    for (let e = 0; e < 6; e++) { if (E.val[e] < .02 * W) continue; let t = 0; for (let q = 0; q < 6; q++) t += E.V[6 * q + e] * g[q]; t /= E.val[e]; for (let q = 0; q < 6; q++) d[q] += t * E.V[6 * q + e]; }
    R = mul3(rot3(d.slice(3)), R); p = [p[0] + d[0], p[1] + d[1], p[2] + d[2]];
    if (Math.hypot(...d) < 1e-4) break;
  }
  const s = run(true); return { R, p, H: Float64Array.from(H), W: s.W, fit: s.fit };
}

/** Motkontroll: syns punkterna i djupbilderna där de borde? En yta mitt i luft som redan setts tom talar emot. */
function agrees(C, T, seg, shots, W, H) {
  let yes = 0, no = 0;
  for (const s of shots) {
    const { w, h, data } = s.L.D, k = scaleK(s.k, W, H, w, h), M = pose(inv(pose(seg, s.rel)), T), { R, p } = M;
    for (let i = 0; i < C.n; i += 2) {
      const a = C.pts[3 * i], b = C.pts[3 * i + 1], c = C.pts[3 * i + 2], z = R[6] * a + R[7] * b + R[8] * c + p[2]; if (z < .3 || z > 4) continue;
      const u = Math.round((R[0] * a + R[1] * b + R[2] * c + p[0]) / z * k[0] + k[2]), v = Math.round((R[3] * a + R[4] * b + R[5] * c + p[1]) / z * k[1] + k[3]);
      if (u < 0 || v < 0 || u >= w || v >= h || !s.L.m[v * w + u]) continue;
      const e = data[v * w + u] / 1000 - z; if (Math.abs(e) < .05 + .01 * z) yes++; else if (e > .1 + .02 * z) no++;
    }
  }
  return { n: yes + no, share: yes / Math.max(1, yes + no) };
}

/** Löser A x = b för symmetrisk positiv matris (Cholesky). Skriver över båda. */
function solve(A, b, n) {
  for (let j = 0; j < n; j++) {
    const J = j * n; let f = 0; while (f < j && !A[J + f]) f++;
    for (let i = f; i <= j; i++) {
      const I = i * n; let s = A[J + i]; for (let q = f; q < i; q++) s -= A[J + q] * A[I + q];
      A[J + i] = i === j ? Math.sqrt(Math.max(s, 1e-9)) : s / A[I + i];
    }
  }
  for (let i = 0; i < n; i++) { let s = b[i]; for (let q = 0; q < i; q++) s -= A[i * n + q] * b[q]; b[i] = s / A[i * n + i]; }
  for (let i = n - 1; i >= 0; i--) { const v = b[i] /= A[i * n + i]; for (let q = 0; q < i; q++) b[q] -= A[i * n + q] * v; }
}

/** Söker de lägen som bäst förenar alla kanter. Kant: {a, b, Z, I (6x6 i a:s axlar), loop}. */
function relax(T, edges, up) {
  const n = T.length, N = 6 * n; let A = null, last = Infinity;
  for (let it = 0; it < 14; it++) {
    A = new Float64Array(N * N); const g = new Float64Array(N), scale = Math.max(1, 64 / 2 ** it); let move = 0;
    for (const e of edges) {
      const a = T[e.a], b = T[e.b], P = pose(a, e.Z), q = P.p.map((v, i) => v - a.p[i]), r = [...b.p.map((v, i) => v - P.p[i]), ...log3(mul3(b.R, tr3(P.R)))];
      const I = new Float64Array(36);                       // informationen vrids till rummets axlar
      for (let u = 0; u < 6; u++) for (let v = 0; v < 6; v++) { let s = 0; const U = u / 3 | 0, V = v / 3 | 0; for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) s += a.R[3 * (u % 3) + i] * e.I[6 * (3 * U + i) + 3 * V + j] * a.R[3 * (v % 3) + j]; I[6 * u + v] = s; }
      let c = 0; for (let u = 0; u < 6; u++) for (let v = 0; v < 6; v++) c += r[u] * I[6 * u + v] * r[v];
      e.c = c; e.w = e.loop ? (scale * LOOP.kern / (scale * LOOP.kern + c)) ** 2 : 1;
      // d r = db - da, och vridning av a flyttar b med w x q
      const Ja = new Float64Array(36); for (let i = 0; i < 6; i++) Ja[7 * i] = -1;
      Ja[4] = -q[2]; Ja[5] = q[1]; Ja[9] = q[2]; Ja[11] = -q[0]; Ja[15] = -q[1]; Ja[16] = q[0];
      const IJ = new Float64Array(36), JIJ = new Float64Array(36), Ir = new Float64Array(6);
      for (let u = 0; u < 6; u++) for (let v = 0; v < 6; v++) { let s = 0; for (let i = 0; i < 6; i++) s += I[6 * u + i] * Ja[6 * i + v]; IJ[6 * u + v] = s; Ir[u] += I[6 * u + v] * r[v]; }
      for (let u = 0; u < 6; u++) for (let v = 0; v < 6; v++) { let s = 0; for (let i = 0; i < 6; i++) s += Ja[6 * i + u] * IJ[6 * i + v]; JIJ[6 * u + v] = s; }
      const ia = 6 * e.a, ib = 6 * e.b, w = e.w;
      for (let u = 0; u < 6; u++) {
        let s = 0; for (let i = 0; i < 6; i++) s += Ja[6 * i + u] * Ir[i]; g[ia + u] -= w * s; g[ib + u] -= w * Ir[u];
        for (let v = 0; v < 6; v++) { A[(ia + u) * N + ia + v] += w * JIJ[6 * u + v]; A[(ib + u) * N + ib + v] += w * I[6 * u + v]; A[(ib + u) * N + ia + v] += w * IJ[6 * u + v]; A[(ia + v) * N + ib + u] += w * IJ[6 * u + v]; }
      }
    }
    // Telefonen vet var nedåt är, så lutningen hålls. Första biten ligger fast.
    for (let i = 0; i < n; i++) { const r = log3(mul3(T[i].R, tr3(up[i]))); for (const q of [0, 2]) { const o = 6 * i + 3 + q, w = 1 / .005 ** 2; A[o * N + o] += w; g[o] -= w * r[q]; } }
    for (let q = 0; q < 6; q++) A[q * N + q] += 1e8;
    solve(A, g, N);
    for (let i = 0; i < n; i++) { const d = g.subarray(6 * i, 6 * i + 6); T[i] = { R: mul3(rot3([d[3], d[4], d[5]]), T[i].R), p: T[i].p.map((v, q) => v + d[q]) }; move = Math.max(move, Math.hypot(d[0], d[1], d[2])); }
    if (scale === 1 && move < 5e-4) break;
  }
}

/** Rättar nyckelbilderna på plats. Ger antal igenkända platser, eller null när inget fanns att gå på. */
async function closeLoops(keys, load, W, H, say) {
  const n = Math.min(LOOP.segs, Math.floor(keys.length / 5)); if (n < 4) return null;
  const org = keys.map(f => ({ R: f.R, p: f.p })), at = Array.from({ length: n }, (_, s) => Math.floor((s + .5) * keys.length / n)), own = s => [Math.floor(s * keys.length / n), Math.floor((s + 1) * keys.length / n)];
  const step = keys.map((f, i) => i ? Math.hypot(...f.p.map((v, j) => v - keys[i - 1].p[j])) : 0), hop = keys.map((f, i) => i && step[i] / Math.max(f.t - keys[i - 1].t, 1e-3) > 3 ? step[i] : 0);
  const T = at.map(i => org[i]), rel = (s, i) => pose(inv(org[at[s]]), org[i]), clouds = [];
  for (let s = 0; s < n; s++) {
    const [a, b] = own(s), pts = [], ray = [];
    for (let i = a; i < b; i += Math.max(1, Math.floor((b - a) / 4))) {
      const L = await load(keys[i]); if (!L) continue;
      const { w, h, data } = L.D, k = scaleK(keys[i].k, W, H, w, h), M = rel(s, i), all = []; for (let q = 0; q < w * h; q += 7) if (L.m[q] && data[q] < 4000) all.push(q);
      for (let j = 0, st = Math.max(1, all.length / 600); j < all.length; j += st) { const q = all[Math.floor(j)], z = data[q] / 1000, d = app3(M.R, [(q % w - k[2]) / k[0] * z, (Math.floor(q / w) - k[3]) / k[1] * z, z]); ray.push(...d); pts.push(d[0] + M.p[0], d[1] + M.p[1], d[2] + M.p[2]); }
    }
    clouds.push({ pts: new Float32Array(pts), ray: new Float32Array(ray), n: pts.length / 3 }); say(.15 * s / n);
  }
  const odo = []; for (let s = 1; s < n; s++) {
    let L = 0, h = 0; for (let i = at[s - 1] + 1; i <= at[s]; i++) { L += step[i]; h += hop[i]; }
    const st = LOOP.odo * (.006 + .01 * L) + h, sr = LOOP.odo * (.002 + .0015 * L) + .3 * h, I = new Float64Array(36); for (let q = 0; q < 6; q++) I[7 * q] = 1 / (q < 3 ? st : sr) ** 2;
    odo.push({ a: s - 1, b: s, Z: pose(inv(T[s - 1]), T[s]), I });
  }
  const up = T.map(t => t.R), CELL = .4, tried = new Set(), loops = [];      // en godkänd passning är relativ och gäller även när lägena flyttats
  for (let round = 0; round < LOOP.rounds; round++) {
    // Vilka bitar ser samma ytor, med de lägen som gäller just nu?
    const cells = clouds.map((C, s) => { const S = new Set(); for (let i = 0; i < C.n; i += 3) { const q = app3(T[s].R, C.pts.subarray(3 * i, 3 * i + 3)); S.add(bkey(...q.map((v, j) => Math.floor((v + T[s].p[j]) / CELL)))); } return S; });
    const want = Array.from({ length: n }, () => []);
    for (let b = 1; b < n; b++) {
      const c = []; for (let a = 0; a < b; a++) {
        if (keys[at[b]].t - keys[at[a]].t < LOOP.minGap || !cells[b].size || !cells[a].size) continue;
        let m = 0; for (const q of cells[b]) if (cells[a].has(q)) m++;
        const share = m / Math.min(cells[a].size, cells[b].size); if (share > LOOP.overlap) c.push([share, a]);
      }
      c.sort((x, y) => y[0] - x[0]); const got = []; for (const [, a] of c) { if (got.length >= LOOP.perSeg) break; if (got.every(q => Math.abs(q - a) > 1)) got.push(a); }
      for (const a of got) if (!tried.has(a * n + b)) want[a].push(b);
    }
    let tries = 0; const had = loops.length;
    for (let a = 0; a < n; a++) {
      say(.15 + .85 * (round + a / n) / LOOP.rounds); if (!want[a].length) continue;
      const fine = new Tsdf(.05, 6000, .15), wide = new Tsdf(.12, 3000, .4), shots = [], lo = own(Math.max(0, a - 1))[0], hi = own(Math.min(n - 1, a + 1))[1];
      for (let i = lo, st = Math.max(1, Math.floor((hi - lo) / LOOP.shots)); i < hi; i += st) { const L = await load(keys[i]); if (!L) continue; const M = rel(a, i), G = pose(T[a], M), k = scaleK(keys[i].k, W, H, L.D.w, L.D.h); fine.integrate(L, k, G.R, G.p, i); if (!round) wide.integrate(L, k, G.R, G.p, i); shots.push({ L, k: keys[i].k, rel: M }); }
      for (const b of want[a]) {
        tries++; tried.add(a * n + b); let start = T[b];
        if (!round) { const r = fitLoop(wide, clouds[b], start, 4, 12, .15); if (r) start = r; }
        let r = fitLoop(fine, clouds[b], start, 2, 10, .06); if (r) r = fitLoop(fine, clouds[b], r, 1, 8, .02); if (!r || r.fit < .3) continue;
        const v = agrees(clouds[b], r, T[a], shots, W, H); if (v.n < 300 || v.share < LOOP.agree) continue;
        // Informationen gäller bara riktningar som ytan bestämmer. Punkterna är inte oberoende, därför dämpas den.
        const g = Math.min(LOOP.neff, r.W / 10) / r.W / LOOP.sig ** 2, I = new Float64Array(36), Ra = T[a].R;
        for (let u = 0; u < 6; u++) for (let w = 0; w < 6; w++) { let s = 0; const U = u / 3 | 0, V = w / 3 | 0; for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) s += Ra[3 * i + u % 3] * r.H[6 * (3 * U + i) + 3 * V + j] * Ra[3 * j + w % 3]; I[6 * u + w] = g * s; }
        loops.push({ a, b, Z: pose(inv(T[a]), r), I, loop: true, share: v.share });
      }
    }
    if (!loops.length) return null;
    if (loops.length - had < n / 10) break;
    relax(T, [...odo, ...loops], up);
  }
  // Rättelsen sprids mjukt mellan bitarnas mittbilder
  const C = T.map((t, s) => pose(t, inv(org[at[s]])));
  keys.forEach((f, i) => {
    let s = 0; while (s < n - 2 && i > at[s + 1]) s++; const t = Math.max(0, Math.min(1, (i - at[s]) / (at[s + 1] - at[s]))), A = C[s], B = C[s + 1], pa = pose(A, org[i]), pb = pose(B, org[i]);
    f.R = mul3(rot3(log3(mul3(B.R, tr3(A.R))).map(v => v * t)), pa.R); f.p = pa.p.map((v, q) => v + t * (pb.p[q] - v));
  });
  return { org, loops: loops.filter(e => e.w > .3).length, tried: loops.length };
}
