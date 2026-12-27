/* Packar ytan litet för den exporterade webbsidan. pack körs i mobilsidan, unpack i webbsidan. */
// Skillnad mot föregående värde och sedan byte för byte var för sig: då komprimeras det mycket bättre
const split = (a, step) => { const n = a.length, B = a.BYTES_PER_ELEMENT, bits = 8 * B, o = new Uint8Array(n * B); for (let i = 0; i < n; i++) { let d = a[i] - (i >= step ? a[i - step] : 0) << 32 - bits >> 32 - bits; d = (d << 1 ^ d >> 31) >>> 0; for (let b = 0; b < B; b++) o[b * n + i] = d >>> 8 * b & 255; } return o; };
const join = (u, T, n, step) => { const a = new T(n), B = T.BYTES_PER_ELEMENT; for (let i = 0; i < n; i++) { let d = 0; for (let b = 0; b < B; b++) d |= u[b * n + i] << 8 * b; d = d >>> 1 ^ -(d & 1); a[i] = (i >= step ? a[i - step] : 0) + d; } return a; };
const pipe = async (blob, s) => new Response(blob.stream().pipeThrough(s)).blob();

/** parts: { pos, uv, col, index, base }. Lägen lagras med 16 bitar, under en millimeter fel i ett hus. */
export async function pack(parts) {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const p of parts) for (let i = 0; i < p.pos.length; i++) { const v = p.pos[i], k = i % 3; if (v < lo[k]) lo[k] = v; if (v > hi[k]) hi[k] = v; }
  const size = Math.max(...hi.map((v, k) => v - lo[k])) || 1, bytes = [], list = parts.map(p => {
    const n = p.pos.length / 3, c = p.col.length / n;
    bytes.push(split(Uint16Array.from(p.pos, (v, i) => Math.round((v - lo[i % 3]) / size * 65535)), 3)); if (p.uv) bytes.push(split(Uint16Array.from(p.uv, v => Math.round(Math.max(0, Math.min(1, v)) * 65535)), 2));
    bytes.push(split(p.col, c), split(p.index, 1)); return { n, c, uv: !!p.uv, i: p.index.length, base: p.base ?? p.index.length };
  });
  return { head: { lo, size, list }, data: await pipe(new Blob(bytes), new CompressionStream('deflate')) };
}
export async function unpack({ lo, size, list }, blob) {
  const u = new Uint8Array(await (await pipe(blob, new DecompressionStream('deflate'))).arrayBuffer()); let o = 0;
  const take = (T, n, step) => { const b = n * T.BYTES_PER_ELEMENT, a = join(u.subarray(o, o + b), T, n, step); o += b; return a; };
  return list.map(({ n, c, uv, i, base }) => ({ pos: Float32Array.from(take(Uint16Array, 3 * n, 3), (v, k) => v / 65535 * size + lo[k % 3]), uv: uv ? Float32Array.from(take(Uint16Array, 2 * n, 2), v => v / 65535) : null, col: take(Uint8Array, c * n, c), index: take(Uint32Array, i, 1), base }));
}

/** ZIP med en okomprimerad fil. Behövs eftersom .ply inte får sparas direkt från sidan. */
export function zip(name, data) {
  const t = Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ n >>> 1 : n >>> 1; return n; }); let c = -1; for (const b of data) c = t[(c ^ b) & 255] ^ c >>> 8; c = ~c >>> 0;
  const f = new TextEncoder().encode(name), L = data.length, block = (sig, n, put) => { const b = new Uint8Array(n), v = new DataView(b.buffer); v.setUint32(0, sig, true); put(v); return b; };
  const info = (v, o) => { v.setUint16(o, 20, true); v.setUint16(o + 2, 0x800, true); v.setUint16(o + 8, 33, true); v.setUint32(o + 10, c, true); v.setUint32(o + 14, L, true); v.setUint32(o + 18, L, true); v.setUint16(o + 22, f.length, true); };
  const a = block(0x04034b50, 30, v => info(v, 4)), d = block(0x02014b50, 46, v => { v.setUint16(4, 20, true); info(v, 6); });
  const e = block(0x06054b50, 22, v => { v.setUint16(8, 1, true); v.setUint16(10, 1, true); v.setUint32(12, 46 + f.length, true); v.setUint32(16, 30 + f.length + L, true); });
  return new Blob([a, f, data, d, f, e], { type: 'application/zip' });
}
