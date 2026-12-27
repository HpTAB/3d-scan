/* Beräkningsmotor för mobilvarianten. Körs i en Web Worker, helt i telefonen.
   Samma metod och konventioner som scan3d/reconstruct.py, se docs/DATAFORMAT.md.
   In: {file, voxel, maxFrames}. Ut: {progress}, {error} eller {pos, col, report}. */
'use strict';
if (typeof importScripts === 'function') importScripts('surface.js', 'align.js', 'loop.js');

class UserError extends Error {}
const P = { minDepth: 0.2, maxDepth: 4.5, edge: 0.04, minConf: 2, minViews: 2, keyDist: 0.05, keyCos: Math.cos(5 * Math.PI / 180), maxVoxels: 2_500_000 };

/* ---------- ZIP, läses med slice så att filen aldrig ligger i minnet ---------- */
const bytes = async (blob, a, b) => new Uint8Array(await blob.slice(a, b).arrayBuffer());
const view = u => new DataView(u.buffer, u.byteOffset, u.byteLength);

async function openZip(file) {
  const bad = () => new UserError('Filen är inte en hel ZIP-fil. Exportera den från Stray Scanner igen.');
  const from = Math.max(0, file.size - 66000), tail = await bytes(file, from, file.size), t = view(tail);
  let e = tail.length - 22;
  while (e >= 0 && t.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw bad();
  let count = t.getUint16(e + 10, true), size = t.getUint32(e + 12, true), at = t.getUint32(e + 16, true);
  if (at === 0xffffffff || count === 0xffff || size === 0xffffffff) {              // ZIP64
    if (e < 20 || t.getUint32(e - 20, true) !== 0x07064b50) throw bad();
    const o = Number(t.getBigUint64(e - 12, true)), z = view(await bytes(file, o, o + 56));
    count = Number(z.getBigUint64(32, true)); size = Number(z.getBigUint64(40, true)); at = Number(z.getBigUint64(48, true));
  }
  const dir = await bytes(file, at, at + size), d = view(dir), dec = new TextDecoder(), all = new Map();
  for (let i = 0, o = 0; i < count; i++) {
    if (o + 46 > dir.length || d.getUint32(o, true) !== 0x02014b50) throw bad();
    const n = d.getUint16(o + 28, true), x = d.getUint16(o + 30, true), c = d.getUint16(o + 32, true);
    const f = { method: d.getUint16(o + 10, true), size: d.getUint32(o + 20, true), full: d.getUint32(o + 24, true), at: d.getUint32(o + 42, true) };
    for (let q = o + 46 + n; q + 4 <= o + 46 + n + x;) {                             // ZIP64-fält
      const id = d.getUint16(q, true), len = d.getUint16(q + 2, true);
      if (id === 1) { let r = q + 4; for (const k of ['full', 'size', 'at']) if (f[k] === 0xffffffff) { f[k] = Number(d.getBigUint64(r, true)); r += 8; } }
      q += 4 + len;
    }
    const name = dec.decode(dir.subarray(o + 46, o + 46 + n));
    if (!name.includes('__MACOSX')) all.set(name, f);
    o += 46 + n + x + c;
  }
  const roots = [...all.keys()].filter(k => /(^|\/)odometry\.csv$/.test(k)).map(k => k.slice(0, -12));
  if (!roots.length) throw new UserError('Det här är ingen inspelning från Stray Scanner. Filen odometry.csv saknas.');
  if (roots.length > 1) throw new UserError(`ZIP-filen innehåller ${roots.length} inspelningar. Välj en i taget.`);
  const get = n => all.get(roots[0] + n);
  const blob = async n => {
    const f = get(n);
    if (!f) return null;
    const h = view(await bytes(file, f.at, f.at + 30)), s = f.at + 30 + h.getUint16(26, true) + h.getUint16(28, true), raw = file.slice(s, s + f.size);
    if (f.method === 0) return raw;
    if (f.method !== 8) throw new UserError('ZIP-filen använder en komprimering som inte stöds.');
    return new Response(raw.stream().pipeThrough(new DecompressionStream('deflate-raw'))).blob();
  };
  return { has: n => !!get(n), blob };
}

/* ---------- PNG, gråskala 8 eller 16 bitar. Canvas klarar inte 16 bitar. ---------- */
async function readPng(blob) {
  if (!blob) return null;
  const b = new Uint8Array(await blob.arrayBuffer()), d = view(b), idat = [];
  let w = 0, h = 0, bits = 0, type = 0;
  for (let o = 8; o + 8 <= b.length;) {
    const n = d.getUint32(o), id = d.getUint32(o + 4);
    if (id === 0x49484452) { w = d.getUint32(o + 8); h = d.getUint32(o + 12); bits = b[o + 16]; type = b[o + 17]; if (b[o + 20]) return null; }
    else if (id === 0x49444154) idat.push(b.subarray(o + 8, o + 8 + n));
    o += 12 + n;
  }
  const ch = { 0: 1, 4: 2 }[type];
  if (!ch || (bits !== 8 && bits !== 16)) return null;
  const z = new Uint8Array(await new Response(new Blob(idat).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer());
  const bpp = ch * bits / 8, row = w * bpp, out = bits === 16 ? new Uint16Array(w * h) : new Uint8Array(w * h);
  let prev = new Uint8Array(row), cur = new Uint8Array(row);
  for (let y = 0; y < h; y++) {
    const s = y * (row + 1), f = z[s];
    for (let x = 0; x < row; x++) {
      const a = x >= bpp ? cur[x - bpp] : 0, u = prev[x], c = x >= bpp ? prev[x - bpp] : 0;
      let p = 0;
      if (f === 1) p = a; else if (f === 2) p = u; else if (f === 3) p = (a + u) >> 1;
      else if (f === 4) { const q = a + u - c, pa = Math.abs(q - a), pb = Math.abs(q - u), pc = Math.abs(q - c); p = pa <= pb && pa <= pc ? a : pb <= pc ? u : c; }
      cur[x] = z[s + 1 + x] + p;
    }
    for (let x = 0; x < w; x++) out[y * w + x] = bits === 16 ? cur[x * bpp] << 8 | cur[x * bpp + 1] : cur[x * bpp];
    [prev, cur] = [cur, prev];
  }
  return { w, h, bits, data: out };
}

/* ---------- Kamerapositioner ---------- */
function readOdometry(text, matrix) {
  const rows = text.replace(/^\uFEFF/, '').trim().split(/\r?\n/).map(l => l.split(',').map(s => s.trim()));
  const col = Object.fromEntries(rows[0].map((n, i) => [n, i])), need = ['timestamp', 'frame', 'x', 'y', 'z', 'qx', 'qy', 'qz', 'qw'];
  if (need.some(n => !(n in col))) throw new UserError('odometry.csv har ett okänt format. Appen kan ha ändrats.');
  const own = 'fx' in col && 'cy' in col, m = matrix?.split(/[\s,]+/).filter(Boolean).map(Number);
  if (!own && !(m?.length === 9 && m[0] > 0)) throw new UserError('Kamerakalibrering saknas i inspelningen.');
  const out = [];
  for (const r of rows.slice(1)) {
    const v = need.map(n => r[col[n]] === undefined || r[col[n]] === '' ? NaN : Number(r[col[n]]));
    const k = own ? ['fx', 'fy', 'cx', 'cy'].map(n => parseFloat(r[col[n]])) : [m[0], m[4], m[2], m[5]];
    const [t, frame, px, py, pz, x, y, z, w] = v, n = Math.hypot(x, y, z, w);
    if (![...v, ...k].every(Number.isFinite) || Math.abs(n - 1) > 0.05) continue;
    const X = x / n, Y = y / n, Z = z / n, W = w / n;
    out.push({ t, frame, k, R: [1 - 2 * (Y * Y + Z * Z), 2 * (X * Y - Z * W), 2 * (X * Z + Y * W), 2 * (X * Y + Z * W), 1 - 2 * (X * X + Z * Z), 2 * (Y * Z - X * W), 2 * (X * Z - Y * W), 2 * (Y * Z + X * W), 1 - 2 * (X * X + Y * Y)], p: [px, py, pz] });
  }
  if (!out.length) throw new UserError('Inspelningen innehåller inga kamerapositioner.');
  return out;
}

function keyframes(f, zip, max, step = 1) {
  const keep = []; let last = null, had = 0;
  for (const a of f) {
    if (!zip.has(`depth/${String(a.frame).padStart(6, '0')}.png`)) continue;
    had++;
    if (last) {
      const moved = Math.hypot(a.p[0] - last.p[0], a.p[1] - last.p[1], a.p[2] - last.p[2]);
      let tr = 0; for (let i = 0; i < 9; i++) tr += a.R[i] * last.R[i];
      if (moved < P.keyDist * step && (tr - 1) / 2 > Math.cos(Math.acos(P.keyCos) * step)) continue;
    }
    keep.push(a); last = a;
  }
  if (keep.length < Math.min(250, had) && step > .1) return keyframes(f, zip, max, step / 2);      // korta filmer: ta vara på fler bilder
  if (keep.length <= max) return keep;
  return Array.from({ length: max }, (_, i) => keep[Math.round(i * (keep.length - 1) / (max - 1))]);
}

/* ---------- MP4: hittar bildrutorna. Edit list ignoreras med flit, se docs/DATAFORMAT.md ---------- */
async function readMp4(blob) {
  const bad = () => new UserError('Videon i inspelningen är skadad. Den avslutades troligen inte korrekt.');
  let moov = null;
  for (let o = 0; o + 8 <= blob.size;) {
    const h = view(await bytes(blob, o, o + 16)); let n = h.getUint32(0), hd = 8;
    if (n === 1) { n = Number(h.getBigUint64(8)); hd = 16; } else if (n === 0) n = blob.size - o;
    if (n < hd) throw bad();
    if (h.getUint32(4) === 0x6d6f6f76) { moov = await bytes(blob, o + hd, o + n); break; }
    o += n;
  }
  if (!moov) throw bad();
  const D = view(moov), str = o => String.fromCharCode(...moov.subarray(o, o + 4));
  const kids = (a, b) => { const r = {}; while (a + 8 <= b) { const n = D.getUint32(a); if (n < 8) break; (r[str(a + 4)] ||= []).push([a + 8, Math.min(a + n, b)]); a += n; } return r; };
  for (const tr of kids(0, moov.length).trak || []) {
    const mdia = kids(...kids(...tr).mdia[0]);
    if (str(mdia.hdlr[0][0] + 8) !== 'vide') continue;
    const s = kids(...kids(...mdia.minf[0]).stbl[0]), at = n => s[n]?.[0][0];
    const e = at('stsd') + 8, fourcc = str(e + 4), width = D.getUint16(e + 32), height = D.getUint16(e + 34), conf = kids(e + 86, e + D.getUint32(e));
    let codec, description;
    if (conf.hvcC) {
      const [a, b] = conf.hvcC[0]; description = moov.slice(a, b);
      let c = D.getUint32(a + 2), rev = 0; for (let i = 0; i < 32; i++) { rev = rev * 2 + (c & 1); c >>>= 1; }
      const cons = [...moov.subarray(a + 6, a + 12)]; while (cons.length && !cons.at(-1)) cons.pop();
      const p = moov[a + 1];
      codec = [fourcc === 'hev1' ? 'hev1' : 'hvc1', ['', 'A', 'B', 'C'][p >> 6] + (p & 31), rev.toString(16).toUpperCase(), (p & 32 ? 'H' : 'L') + moov[a + 12], ...cons.map(x => x.toString(16).toUpperCase())].join('.');
    } else if (conf.avcC) {
      const [a, b] = conf.avcC[0]; description = moov.slice(a, b);
      codec = 'avc1.' + [1, 2, 3].map(i => moov[a + i].toString(16).padStart(2, '0')).join('');
    } else throw new UserError(`Videoformatet ${fourcc} stöds inte.`);
    const z = at('stsz'), fixed = D.getUint32(z + 4), n = D.getUint32(z + 8), size = new Uint32Array(n), off = new Float64Array(n), cts = new Float64Array(n);
    for (let i = 0; i < n; i++) size[i] = fixed || D.getUint32(z + 12 + 4 * i);
    const c = at('stco') ?? at('co64'), wide = !s.stco, nc = D.getUint32(c + 4), sc = at('stsc'), ns = D.getUint32(sc + 4);
    for (let ch = 0, i = 0, r = 0; ch < nc && i < n; ch++) {
      while (r + 1 < ns && D.getUint32(sc + 8 + 12 * (r + 1)) <= ch + 1) r++;
      let o = wide ? Number(D.getBigUint64(c + 8 + 8 * ch)) : D.getUint32(c + 8 + 4 * ch);
      for (let k = D.getUint32(sc + 12 + 12 * r); k-- && i < n; i++) { off[i] = o; o += size[i]; }
    }
    const tt = at('stts');
    for (let r = 0, i = 0, t = 0; r < D.getUint32(tt + 4); r++) for (let k = D.getUint32(tt + 8 + 8 * r); k-- && i < n; i++) { cts[i] = t; t += D.getUint32(tt + 12 + 8 * r); }
    const ct = at('ctts');
    if (ct !== undefined) for (let r = 0, i = 0; r < D.getUint32(ct + 4); r++) for (let k = D.getUint32(ct + 8 + 8 * r); k-- && i < n; i++) cts[i] += D.getInt32(ct + 12 + 8 * r);
    const sync = new Uint8Array(n), ss = at('stss');
    if (ss === undefined) sync.fill(1); else for (let i = 0; i < D.getUint32(ss + 4); i++) sync[D.getUint32(ss + 8 + 4 * i) - 1] = 1;
    // Visningsordning = radnummer i odometrin
    const rank = new Uint32Array(n); Array.from(cts.keys()).sort((a, b) => cts[a] - cts[b]).forEach((i, r) => { rank[i] = r; });
    return { codec, description, width, height, n, size, off, sync, rank };
  }
  throw bad();
}

/** Hur mycket fina detaljer bilden har (Laplace), för att välja den minst rörelseoskarpa. */
function sharpness(px, w = 480, h = 360) { let t = 0; for (let y = 2; y < h - 2; y += 2) for (let x = 2; x < w - 2; x += 2) { const i = 4 * (y * w + x) + 1, d = 4 * px[i] - px[i - 4] - px[i + 4] - px[i - 4 * w] - px[i + 4 * w]; t += d * d; } return t; }

/** Avkodar i ordning och ger färg i djupbildens storlek för önskade bilder. */
async function decodeColors(blob, v, want, w, h, use, photo) {
  if (typeof VideoDecoder === 'undefined') return 'Webbläsaren saknar stöd för att läsa videon.';
  const cfg = { codec: v.codec, codedWidth: v.width, codedHeight: v.height, description: v.description };
  if (!(await VideoDecoder.isConfigSupported(cfg).catch(() => ({}))).supported) return `Enheten kan inte läsa videoformatet (${v.codec}).`;
  const ctx = new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  const big = new OffscreenCanvas(TEX.w, TEX.h), bctx = big.getContext('2d', { alpha: false });
  bctx.imageSmoothingQuality = 'high';
  const gctx = new OffscreenCanvas(480, 360).getContext('2d', { willReadFrequently: true });
  const ready = []; let fail = null, wake = () => {};
  const dec = new VideoDecoder({
    output(f) {
      const r = Math.round(f.timestamp / 1000);
      if (want.has(r)) {
        ctx.drawImage(f, 0, 0, w, h);
        let shot = null;
        if (photo.has(r)) { gctx.drawImage(f, 0, 0, 480, 360); bctx.drawImage(f, 0, 0, TEX.w, TEX.h); shot = { sharp: sharpness(gctx.getImageData(0, 0, 480, 360).data), image: createImageBitmap(big) }; }
        ready.push([r, ctx.getImageData(0, 0, w, h).data, shot]);
      }
      f.close(); wake();
    },
    error(e) { fail = e; wake(); },
  });
  dec.configure(cfg);
  const pause = () => new Promise(r => { wake = r; setTimeout(r, 50); });
  const drain = async () => { while (ready.length) await use(...ready.shift()); };
  const last = Math.max(...want);
  let from = 0, buf = null;
  for (let i = 0; i < v.n && !fail; i++) {
    if (v.rank[i] > last + 32) continue;                       // resten av videon behövs inte
    if (!buf || v.off[i] < from || v.off[i] + v.size[i] > from + buf.length) { from = v.off[i]; buf = await bytes(blob, from, Math.min(blob.size, from + Math.max(4 << 20, v.size[i]))); }
    const a = v.off[i] - from;
    dec.decode(new EncodedVideoChunk({ type: v.sync[i] ? 'key' : 'delta', timestamp: v.rank[i] * 1000, data: buf.subarray(a, a + v.size[i]) }));
    await drain();
    while (dec.decodeQueueSize > 8 && !fail) { await pause(); await drain(); }
  }
  if (!fail) { let done = false; const fl = dec.flush().catch(e => { fail ||= e; }).then(() => { done = true; }); while (!done) { await pause(); await drain(); } await fl; }
  await drain();
  if (dec.state !== 'closed') dec.close();
  return fail ? `Videon kunde inte läsas helt (${fail.message}).` : null;
}

/* ---------- Djup till punkter ---------- */
const scaleK = (k, W, H, w, h) => { const a = w / W, b = h / H; return [k[0] * a, k[1] * b, (k[2] + .5) * a - .5, (k[3] + .5) * b - .5]; };

/** weak: osäkra värden på nära håll. Används bara för att fylla hål i ytan, aldrig som uppmätta punkter. */
function maskDepth(D, C, weak) {
  const { w, h, data: d } = D, m = new Uint8Array(w * h);
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) {
    const z = d[i];
    if (z <= P.minDepth * 1000 || z >= P.maxDepth * 1000 || (weak ? C.data[i] !== 1 || z > 1500 : C && C.data[i] < P.minConf)) continue;
    // Andraderivata: hittar djupkanter men behåller plana ytor i snäv vinkel
    if (y > 0 && y < h - 1 && Math.abs(d[i + w] - 2 * z + d[i - w]) > P.edge * z) continue;
    if (x > 0 && x < w - 1 && Math.abs(d[i + 1] - 2 * z + d[i - 1]) > P.edge * z) continue;
    m[i] = 1;
  }
  return m;
}

class Voxels {
  constructor(size, cap = 1 << 18) { this.size = size; this.alloc(cap); }
  alloc(cap) {
    this.cap = cap; this.n = 0; this.slot = new Int32Array(cap).fill(-1);
    const m = this.max = Math.floor(cap * 0.6);
    this.key = new Int32Array(m * 3); this.a = new Float32Array(m * 7); this.views = new Uint16Array(m); this.last = new Int32Array(m).fill(-1);
  }
  find(x, y, z) {
    let h = (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)); h = (h ^ h >>> 15) & this.cap - 1;
    for (;;) {
      const s = this.slot[h];
      if (s < 0) return -h - 1;
      if (this.key[3 * s] === x && this.key[3 * s + 1] === y && this.key[3 * s + 2] === z) return s;
      h = h + 1 & this.cap - 1;
    }
  }
  /** Lägger till vikt w. Läget sparas relativt voxelns hörn för att hålla precisionen. */
  add(px, py, pz, w, r, g, b, frame, views = 1) {
    const s = this.size, x = Math.floor(px / s), y = Math.floor(py / s), z = Math.floor(pz / s);
    let i = this.find(x, y, z);
    if (i < 0) {
      if (this.n >= this.max) { this.grow(); i = this.find(x, y, z); }
      this.slot[-i - 1] = this.n; i = this.n++; this.key[3 * i] = x; this.key[3 * i + 1] = y; this.key[3 * i + 2] = z;
    }
    const a = this.a, o = 7 * i;
    a[o] += w; a[o + 1] += w * (px - x * s); a[o + 2] += w * (py - y * s); a[o + 3] += w * (pz - z * s); a[o + 4] += w * r; a[o + 5] += w * g; a[o + 6] += w * b;
    if (this.last[i] !== frame) { this.last[i] = frame; this.views[i] = Math.min(65535, this.views[i] + views); }
  }
  grow() {
    const { key, a, views, last, n } = this; this.alloc(this.cap * 2);
    this.n = n; this.key.set(key); this.a.set(a); this.views.set(views); this.last.set(last);
    for (let i = 0; i < n; i++) this.slot[-this.find(key[3 * i], key[3 * i + 1], key[3 * i + 2]) - 1] = i;
  }
  /** Dubblar voxelstorleken när minnet annars skulle ta slut. */
  coarser() {
    const v = new Voxels(this.size * 2, this.cap), s = this.size, a = this.a;
    for (let i = 0; i < this.n; i++) {
      const o = 7 * i, w = a[o];
      v.add(this.key[3 * i] * s + a[o + 1] / w, this.key[3 * i + 1] * s + a[o + 2] / w, this.key[3 * i + 2] * s + a[o + 3] / w, w, a[o + 4] / w, a[o + 5] / w, a[o + 6] / w, this.last[i], this.views[i]);
    }
    return v;
  }
  result(minViews) {
    const { key, a, size: s } = this, ok = i => this.views[i] >= minViews, pick = [];
    let noise = 0;
    for (let i = 0; i < this.n; i++) {
      if (!ok(i)) continue;
      let c = 0;                                               // ensamma voxlar är brus
      for (let x = -1; x < 2 && c < 3; x++) for (let y = -1; y < 2 && c < 3; y++) for (let z = -1; z < 2 && c < 3; z++) {
        if (!x && !y && !z) continue;
        const j = this.find(key[3 * i] + x, key[3 * i + 1] + y, key[3 * i + 2] + z);
        if (j >= 0 && ok(j)) c++;
      }
      if (c < 3) noise++; else pick.push(i);
    }
    // Slumpad ordning: visaren kan då rita en jämnt glesad del när kameran rör sig
    let seed = 1; const rnd = () => (seed = Math.imul(seed, 48271) & 0x7fffffff) / 0x7fffffff;
    for (let i = pick.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [pick[i], pick[j]] = [pick[j], pick[i]]; }
    const pos = new Float32Array(pick.length * 3), col = new Uint8Array(pick.length * 3);
    pick.forEach((i, n) => { const o = 7 * i, w = a[o]; for (let k = 0; k < 3; k++) { pos[3 * n + k] = key[3 * i + k] * s + a[o + 1 + k] / w; col[3 * n + k] = Math.round(a[o + 4 + k] / w); } });
    return { pos, col, noise };
  }
}

/* ---------- Kvalitet: stämmer bilderna med varandra, och när kameran kommer tillbaka? ---------- */
async function consistency(keys, load, W, H) {
  const N = keys.length, starts = [...new Set(Array.from({ length: 40 }, (_, i) => Math.floor(i * Math.max(N - 2, 0) / 39)))], near = [], back = [];
  for (const s of starts) {
    for (const st of [3, 12]) if (s + st < N) near.push([s, s + st]);
    const a = keys[s]; let best = -1, bd = 1;
    keys.forEach((b, j) => {
      if (b.t - a.t < 5) return;
      const d = Math.hypot(a.p[0] - b.p[0], a.p[1] - b.p[1], a.p[2] - b.p[2]);
      if (d < bd && a.R[2] * b.R[2] + a.R[5] * b.R[5] + a.R[8] * b.R[8] > 0.819) { bd = d; best = j; }
    });
    if (best >= 0) back.push([s, best]);
  }
  const run = async pairs => {
    const e = [];
    for (const [i, j] of pairs) {
      const A = await load(keys[i]), B = await load(keys[j]);
      if (!A || !B) continue;
      const { w, h } = A.D, ka = scaleK(keys[i].k, W, H, w, h), kb = scaleK(keys[j].k, W, H, w, h), a = keys[i], b = keys[j];
      for (let q = 0; q < w * h; q += 17) {
        if (!A.m[q]) continue;
        const z = A.D.data[q] / 1000, x = (q % w - ka[2]) / ka[0] * z, y = (Math.floor(q / w) - ka[3]) / ka[1] * z, R = a.R, S = b.R;
        const g = [0, 1, 2].map(r => R[3 * r] * x + R[3 * r + 1] * y + R[3 * r + 2] * z + a.p[r] - b.p[r]);
        const c = [0, 1, 2].map(r => S[r] * g[0] + S[3 + r] * g[1] + S[6 + r] * g[2]);
        if (c[2] < P.minDepth) continue;
        const u = Math.round(c[0] / c[2] * kb[0] + kb[2]), v = Math.round(c[1] / c[2] * kb[1] + kb[3]);
        if (u >= 0 && u < w && v >= 0 && v < h && B.m[v * w + u]) { const r = Math.abs(B.D.data[v * w + u] / 1000 - c[2]) * 1000; if (r < 300) e.push(r); }      // större än så är något som skymmer
      }
    }
    if (e.length < 500) return null;
    e.sort((p, q) => p - q);
    return { median: e[e.length >> 1], p90: e[Math.floor(e.length * 0.9)] };
  };
  return { near: await run(near), back: await run(back) };
}

async function surface(vox, keys, views, load, v, w, h, say, voxel) {      // ytan görs så fin som platsens storlek och minnet tillåter
  // Uppskatta minnet innan: varje ytblock om 8x8x8 får omkring två grannblock
  const count = s => { const a = new Set(), q = vox.size / (8 * s); for (let i = 0; i < vox.n; i++) if (vox.views[i] > 1) a.add(bkey(Math.floor(vox.key[3 * i] * q), Math.floor(vox.key[3 * i + 1] * q), Math.floor(vox.key[3 * i + 2] * q))); return a.size; };
  let s = voxel >= .03 ? .015 : .008; while (count(s) > 9000) s *= 1.25;
  let eye = keys[0], far = -1;
  const field = new Tsdf(s, 28000), n = Math.min(500, keys.length);
  for (let i = 0; i < n; i++) {
    const f = keys[Math.floor(i * keys.length / n)], L = await load(f, true);
    if (L && L.D.w === w && L.D.h === h) {
      let t = 0; for (let q = 0; q < w * h; q += 13) if (L.m[q]) t += L.D.data[q];
      if ((t *= 1 - Math.abs(f.R[5])) > far) { far = t; eye = f; }      // bäst utsikt blir startplats för Gå in
      field.integrate(L, scaleK(f.k, v.width, v.height, w, h), f.R, f.p, i);
    }
    say(0.68 + 0.2 * i / n, 'Bygger ytan');
  }
  say(0.88, 'Bygger ytan');
  const mesh = field.mesh(Math.min(2, n)); mesh.size = s; field.map.clear(); field.blocks.length = 0;
  if (mesh.tri.length < 300) return null;
  const colorAt = (x, y, z) => {
    const S = vox.size, a = [x, y, z].map(q => Math.floor(q / S)); let r = 0, g = 0, b = 0, W = 0;
    for (const ring of [0, 1, 2]) {
      for (let i = -ring; i <= ring; i++) for (let j = -ring; j <= ring; j++) for (let k = -ring; k <= ring; k++) { const q = vox.find(a[0] + i, a[1] + j, a[2] + k); if (q >= 0) { const o = 7 * q; W += vox.a[o]; r += vox.a[o + 4]; g += vox.a[o + 5]; b += vox.a[o + 6]; } }
      if (W) return [r / W, g / W, b / W];
    }
    return [128, 128, 128];
  };
  say(0.9, 'Lägger på foton');
  return { ...await texture(mesh, views, load, v.width, v.height, colorAt), voxel: s, eye, filled: mesh.filled };
}

/* ---------- Hela flödet ---------- */
async function reconstruct({ file, voxel, maxFrames }, say) {
  say(0, 'Öppnar inspelningen');
  const zip = await openZip(file), text = async n => (await zip.blob(n))?.text(), warn = [], num = f => String(f).padStart(6, '0');
  const frames = readOdometry(await text('odometry.csv'), await text('camera_matrix.csv')), keys = keyframes(frames, zip, maxFrames);
  if (!keys.length) throw new UserError('Inga djupbilder hittades. Spelades filmen in med en iPhone Pro med LiDAR?');
  const film = await zip.blob('rgb.mp4');
  if (!film) throw new UserError('Videon rgb.mp4 saknas i inspelningen.');
  const v = await readMp4(film), rows = Math.max(...frames.map(f => f.frame)) + 1;
  // Fattas bilder har appen tappat dem i början av filmen, räkna därför bakifrån
  const shift = rows - v.n;
  if (shift) warn.push(`Filmen har ${v.n} bilder men det finns ${rows} kamerapositioner. Färgerna kan hamna fel.`);
  const load = async (f, fill) => {
    const D = await readPng(await zip.blob(`depth/${num(f.frame)}.png`));
    if (!D || D.bits !== 16) return null;
    const C = await readPng(await zip.blob(`confidence/${num(f.frame)}.png`));
    const c = C && C.w === D.w && C.h === D.h ? C : null;
    return { D, m: maskDepth(D, c), weak: fill && c ? maskDepth(D, c, true) : null };
  };
  if (!zip.has(`confidence/${num(keys[0].frame)}.png`)) warn.push('Uppgifter om mätsäkerhet saknas, så mer brus kan finnas kvar.');
  let first = null; for (const k of keys) if ((first = await load(k))) break;
  if (!first) throw new UserError('Djupbilderna kunde inte läsas.');
  const { w, h } = first.D;
  if (Math.abs(v.width / v.height - w / h) > 0.02) throw new UserError('Film och djupbild har olika bildformat.');
  let hops = 0;
  for (let i = 1; i < frames.length; i++) { const a = frames[i - 1], b = frames[i]; if (Math.hypot(a.p[0] - b.p[0], a.p[1] - b.p[1], a.p[2] - b.p[2]) / Math.max(b.t - a.t, 1e-3) > 5) hops++; }
  say(0.03, 'Kontrollerar kvaliteten');
  const orig = new Map(keys.map(f => [f, { R: f.R, p: f.p }]));
  let q = await consistency(keys, load, v.width, v.height), aligned = false, loops = 0;
  const undo = org => keys.forEach((f, i) => Object.assign(f, org[i])), sum = c => c.near.median + (c.back?.median || 0);
  // Går kameran samma väg igen rättas först hela vägen efter de platser den känner igen, sedan varje bild lite grann
  const seen = keys.length > 40 ? await closeLoops(keys, load, v.width, v.height, x => say(0.04 + 0.13 * x, 'Känner igen platser')) : null;
  if (seen) {
    await align(keys, load, v.width, v.height, x => say(0.17 + 0.07 * x, 'Rättar kamerans läge'), true);
    const r = await consistency(keys, load, v.width, v.height);
    aligned = !!(q.near && r.near && r.back) && (!q.back || sum(r) <= sum(q) && r.back.p90 <= 1.1 * q.back.p90) && r.near.median <= 1.05 * q.near.median && r.near.p90 <= 1.1 * q.near.p90;
    if (aligned) { q = r; loops = seen.loops; } else undo(seen.org);
  }
  if (!aligned && keys.length > 5) {
    let path = 0; for (let i = 1; i < keys.length; i++) path += Math.hypot(...keys[i].p.map((x, j) => x - keys[i - 1].p[j]));
    const back = await align(keys, load, v.width, v.height, x => say(0.04 + 0.2 * x, 'Rättar kamerans läge')), r = await consistency(keys, load, v.width, v.height);
    // Används bara när den bevisligen hjälper. I långa korridorer kan den annars böja modellen.
    aligned = !!(q.near && r.near) && back.moved.at(-1) < 1000 * Math.min(.25, .05 + .03 * path) && !q.back === !r.back && sum(r) <= 1.02 * sum(q) && r.near.p90 <= 1.1 * q.near.p90;
    if (aligned) q = r; else undo(back.org);
  }
  if (hops) warn.push(`Telefonen tappade bort sin position ${hops} ${hops === 1 ? 'gång' : 'gånger'}.${loops ? ' Vägen är rättad efteråt.' : ' Dubbla väggar kan förekomma.'}`);
  if (q.near?.median > 50) warn.push('Bilderna stämmer dåligt överens med varandra.');
  if (q.back && q.back.p90 > 50 && q.back.p90 > 2 * (q.near?.p90 || 0)) warn.push(`Positionen har drivit omkring ${Math.round(q.back.p90 / 10)} cm mellan gångerna samma plats skannades. Dubbla väggar kan förekomma. Gå långsammare, och avsluta där du började.`);

  say(0.25, 'Väljer foton');
  // Bilderna strax före och efter varje valt foto får tävla, den skarpaste vinner
  const chosen = await chooseViews(keys, frames, load, v.width, v.height, TEX.max), views = [], rivals = new Map(), raw = new Map(frames.map((f, i) => [f.frame, i]));
  for (const f of chosen) {
    const i = raw.get(f.frame), o = orig.get(f), C = mul3(f.R, tr3(o.R)), group = { best: null, left: 0 };
    for (let j = Math.max(0, i - 2); j <= Math.min(frames.length - 1, i + 2); j++) {
      const g = frames[j]; if (j !== i && (Math.abs(g.t - f.t) > .25 || !zip.has(`depth/${num(g.frame)}.png`))) continue;
      const a = orig.get(g) || g, d = app3(C, a.p.map((x, n) => x - o.p[n])), r = g.frame - shift;
      group.left++; if (!rivals.has(r)) rivals.set(r, []); rivals.get(r).push({ group, f: j === i ? f : { ...g, R: mul3(C, a.R), p: d.map((x, n) => x + f.p[n]) } });
    }
  }
  let vox = new Voxels(voxel), used = 0;
  const fuse = async (f, rgb) => {
    used++;
    const L = await load(f);
    if (!L || L.D.w !== w || L.D.h !== h) return;
    const k = scaleK(f.k, v.width, v.height, w, h), R = f.R, p = f.p, d = L.D.data;
    for (let i = 0; i < w * h; i++) {
      if (!L.m[i]) continue;
      const z = d[i] / 1000, x = (i % w - k[2]) / k[0] * z, y = ((i / w | 0) - k[3]) / k[1] * z, Y = R[3] * x + R[4] * y + R[5] * z + p[1];
      const t = rgb ? 0 : Math.max(0, Math.min(1, (Y - p[1] + 1.6) / 3));      // utan film: färg efter höjd
      vox.add(R[0] * x + R[1] * y + R[2] * z + p[0], Y, R[6] * x + R[7] * y + R[8] * z + p[2], 1 / (z * z),
        rgb ? rgb[4 * i] : 60 + 180 * t, rgb ? rgb[4 * i + 1] : 110 + 80 * t, rgb ? rgb[4 * i + 2] : 190 - 120 * t, f.frame);
    }
    if (vox.n > P.maxVoxels) vox = vox.coarser();
    say(0.28 + 0.37 * used / keys.length, `Bild ${used} av ${keys.length}`);
  };
  const byRank = new Map(keys.map(k => [k.frame - shift, k]));
  const paper = new OffscreenCanvas(TEX.w, TEX.h), pen = paper.getContext('2d', { alpha: false });
  const noColor = await decodeColors(film, v, new Set([...byRank.keys(), ...rivals.keys()]), w, h, async (r, rgb, big) => {
    const f = byRank.get(r);
    if (big) {
      const mine = { b: await big.image, uses: 1 }, free = x => { if (!--x.uses) x.b.close(); };      // bilden kan delas av flera grupper
      for (const { group, f: g } of rivals.get(r)) {
        if (!group.best || big.sharp > group.best.sharp) { if (group.best) free(group.best.image); group.best = { f: g, small: rgb, sharp: big.sharp, image: mine }; mine.uses++; }
        if (--group.left) continue;
        const b = group.best; pen.drawImage(b.image.b, 0, 0); free(b.image);
        views.push({ f: b.f, w, h, small: b.small, jpeg: await (await paper.convertToBlob({ type: 'image/jpeg', quality: 0.88 })).arrayBuffer() });
      }
      free(mine);
    }
    if (f) await fuse(f, rgb);
  }, new Set(rivals.keys()));
  const coloured = used > 0;
  if (noColor) {
    warn.push(`${noColor} ${used ? 'En del av rummet kan saknas.' : 'Modellen är färgad efter höjd i stället.'}`);
    if (!used) for (const k of keys) await fuse(k, null);
  }
  const took = frames.at(-1).t - frames[0].t;
  if (took < 20) warn.push(`Inspelningen är bara ${Math.round(took)} sekunder lång, så mycket saknas. Filma i 1–2 minuter.`);
  say(0.66, 'Filtrerar brus');
  const r = vox.result(Math.min(P.minViews, used));
  if (!r.pos.length) throw new UserError('Inga säkra mätpunkter hittades. Skanna närmare ytorna, 0,5 till 4 meter, och gå lugnt.');
  if (vox.size > voxel * 1.5) warn.push(`Inspelningen var stor. Upplösningen sänktes till ${Math.round(vox.size * 100)} cm.`);
  const lo = [], hi = [];
  for (let k = 0; k < 3; k++) { const a = new Float32Array(Math.min(60000, r.pos.length / 3)); for (let i = 0; i < a.length; i++) a[i] = r.pos[3 * i + k]; a.sort(); lo.push(a[Math.floor(a.length * .005)]); hi.push(a[Math.floor((a.length - 1) * .995)]); }
  // Medianljus, 0-1. Mörka filmer visas ljusare, men färgerna sparas som de är
  const lum = []; for (let i = 0; i < r.col.length; i += 3 * Math.max(1, Math.floor(r.col.length / 60000))) lum.push((.3 * r.col[i] + .59 * r.col[i + 1] + .11 * r.col[i + 2]) / 255);
  const light = lum.sort((a, b) => a - b)[lum.length >> 1] || .02;
  if (coloured && light < .15) warn.push('Filmen är mycket mörk. Modellen visas ljusare, men detaljer saknas. Tänd fler lampor eller filma i dagsljus.');
  let surf = null, why = 'för lite sammanhängande yta'; try { surf = await surface(vox, keys, views, load, v, w, h, say, voxel); } catch (e) { console.error(e); why = e?.message || String(e); }
  if (!surf) warn.push(`Ytan kunde inte byggas, så modellen visas som punkter. Orsak: ${why}`);
  const eye = surf?.eye || keys[0];
  return { pos: r.pos, col: r.col, parts: surf?.parts, report: { surface: surf && { triangles: surf.triangles, textured: surf.textured, photos: surf.photos, voxel: surf.voxel, filled: surf.filled }, aligned, loops, light, geometry_class: 'measured', synthetic: zip.has('SYNTHETIC'), color: coloured, points: r.pos.length / 3, keyframes: used, frames: frames.length,
    seconds: frames.at(-1).t - frames[0].t, voxel: vox.size, lo, hi, eye: { p: eye.p, d: [eye.R[2], eye.R[5], eye.R[8]] }, near: q.near, back: q.back, codec: v.codec, video_frames: v.n, warnings: warn } };
}

onmessage = async e => {
  let last = 0;
  try {
    const r = await reconstruct(e.data, (f, m) => { const t = Date.now(); if (t - last > 120) { last = t; postMessage({ progress: f, message: m }); } });
    postMessage(r, [r.pos.buffer, r.col.buffer, ...(r.parts || []).flatMap(p => [p.pos, p.uv, p.col, p.index].filter(Boolean).map(a => a.buffer).concat(p.image || []))]);
  } catch (x) {
    console.error(x);
    postMessage({ error: x instanceof UserError ? x.message : x instanceof RangeError ? 'Telefonens minne räckte inte. Välj Grov och försök igen.' : `Något gick fel (${x.message}).` });
  }
};
