/* Lägger ut modeller i galleriet på den egna hemsidan (GitHub Pages) direkt från telefonen.
   Med lösenord låses modellen här innan den skickas. Lösenordet lämnar aldrig telefonen, så GitHub har bara en låst fil. */
const REPO = document.querySelector('meta[name=lager]')?.content || '';      // finns bara på den egna hemsidan, inte i Claude
export const canLink = !!REPO, repo = REPO;
const G = 'galleri/', ROUNDS = 600000, wait = ms => new Promise(f => setTimeout(f, ms));
const b64 = blob => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result.slice(r.result.indexOf(',') + 1)); r.onerror = no; r.readAsDataURL(blob); });
export const token = { get: () => { try { return localStorage.getItem('gh') || ''; } catch { return ''; } }, set: t => { if (t) localStorage.setItem('gh', t); else localStorage.removeItem('gh'); } };

const flights = new Set();      // pågående anrop, så att de som dött medan telefonen sov kan göras om
async function api(method, path, body, key = token.get()) {
  const c = new AbortController(), late = setTimeout(() => c.abort(), 180000); flights.add(c);
  const soft = (m, after) => Object.assign(Error(m), { soft: true, after });
  try {
    let r; try { r = await fetch(`https://api.github.com/repos/${REPO}${path}`, { method, cache: 'no-store', signal: c.signal, headers: { Authorization: 'Bearer ' + key, Accept: 'application/vnd.github+json' }, body: body && JSON.stringify(body) }); if (r.ok) return await r.json(); } catch { throw soft('Ingen kontakt med GitHub. Kontrollera nätet och försök igen.'); }
    const pause = Number(r.headers.get('retry-after')); if (r.status >= 500 || r.status === 429 || pause) throw soft('GitHub är upptaget. Försök igen om en stund.', pause || 20);
    if (r.status === 403 && /rate limit/i.test(await r.text().catch(() => ''))) throw soft('GitHub är upptaget. Försök igen om en stund.', 60);
    const e = Error(r.status === 401 ? 'Koden gäller inte. Koppla telefonen igen med en ny kod.' : r.status === 403 || r.status === 404 ? `Koden får inte lägga ut filer. Gör en ny och välj ${REPO.split('/')[1]} under Only select repositories.` : `GitHub svarade med fel ${r.status}. Försök igen.`); e.status = r.status; throw e;
  } finally { clearTimeout(late); flights.delete(c); }
}
let slept = 0; document.addEventListener('visibilitychange', () => { if (document.hidden) slept = Date.now(); else if (Date.now() - slept > 10000) for (const c of flights) c.abort(); });
/** Provar att koden verkligen får skriva, genom att skapa ett löst objekt som inte syns någonstans. */
export async function connect(t) { await api('POST', '/git/blobs', { content: 'prov', encoding: 'utf-8' }, t); token.set(t); }

// Annars skriver GitHub in ägarens namn och e-postadress i den öppna historiken
const who = { name: '3D Scan', email: 'noreply@example.com' };
/** Byter ut modellens alla filer och ändrar listan i ett enda steg. files: { namn: { sha } eller { content } }. */
async function change(message, id, files, edit) {
  for (let i = 0; ; i++) {
    const head = (await api('GET', '/git/ref/heads/main')).object.sha, base = (await api('GET', '/git/commits/' + head)).tree.sha, all = (await api('GET', `/git/trees/${base}?recursive=1`)).tree.filter(f => f.path.startsWith(G));
    const at = all.find(f => f.path === G + 'modeller.json'), old = at ? JSON.parse(new TextDecoder().decode(Uint8Array.from(atob((await api('GET', '/git/blobs/' + at.sha)).content.replace(/\s/g, '')), c => c.charCodeAt(0)))) : [];
    const row = (path, x) => ({ path: G + path, mode: '100644', type: 'blob', ...x }), gone = all.map(f => f.path.slice(G.length)).filter(n => n.startsWith(id + '.') && !files[n]);
    const tree = [...Object.entries(files).map(([n, x]) => row(n, x)), ...gone.map(n => row(n, { sha: null })), row('modeller.json', { content: JSON.stringify(edit(old), null, 1) + '\n' })];
    const t = await api('POST', '/git/trees', { base_tree: base, tree }), c = await api('POST', '/git/commits', { message, tree: t.sha, parents: [head], author: who, committer: who });
    try { await api('PATCH', '/git/refs/heads/main', { sha: c.sha, force: false }); return; } catch (e) { if (![409, 422].includes(e.status) || i > 3) throw e; await wait(1500); }      // någon annan hann före: gör om på den nya versionen
  }
}
const squeeze = blob => new Response(blob.stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
async function lock(html, password) {
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12)), raw = await crypto.subtle.importKey('raw', new TextEncoder().encode(password.normalize('NFC')), 'PBKDF2', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: ROUNDS }, raw, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  return new Blob([salt, iv, await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, await squeeze(html))]);
}
/** Föreslår ett lösenord som är lätt att läsa upp men inte går att gissa. */
export const suggest = () => { const a = 'abcdefghjkmnpqrstuvwxyz23456789', r = crypto.getRandomValues(new Uint32Array(12)); return Array.from(r, (v, i) => (i && i % 4 === 0 ? '-' : '') + a[v % a.length]).join(''); };

const PART = 1 << 20, esc = t => t.replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`);
/** Gör modellen klar att skicka, i bitar om 1 MB. old är den förra utläggningen av samma modell: då byts den ut och länken blir densamma.
    Filer i galleriet: <id>.json (lista över bitarna), <id>.<stämpel>-<nr>.bin, och för öppna modeller även <id>.jpg och <id>.html som leder till las.html. */
export async function prepare({ title, info, html, thumb, password }, old) {
  const id = old?.id || (title.toLowerCase().replace(/[åä]/g, 'a').replace(/[öø]/g, 'o').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'modell') + '-' + suggest().slice(0, 4);
  const main = password ? await lock(html, password) : new Blob([await squeeze(html)]); if (main.size > 90e6) throw Error('Modellen är för stor. Bygg den med grövre detaljnivå.');
  const all = await main.arrayBuffer(), parts = []; for (let i = 0; i < all.byteLength; i += PART) parts.push(all.slice(i, i + PART));
  if (thumb) parts.push(await thumb.arrayBuffer());
  return { job: { id, stamp: Date.now().toString(36), title, info, password: password || '', size: all.byteLength, n: parts.length - (thumb ? 1 : 0), thumb: !!thumb, done: [] }, parts };
}
/** Skickar det som återstår. step anropas efter varje bit, så att läget kan sparas. Tillfälliga fel görs om tills det går. */
export async function upload(job, parts, step, state, going) {
  const must = async f => { for (let t = 2; ; t = Math.min(30, t * 1.6)) { if (!going()) throw Object.assign(Error('Avbruten.'), { stopped: true }); try { return await f(); } catch (e) { if (!e.soft) throw e; state(navigator.onLine === false ? 'Väntar på nätet' : 'Försöker igen'); await wait(1000 * (e.after || t)); } } };
  const left = parts.map((_, i) => i).filter(i => !job.done[i]);
  const work = async () => { while (left.length) { const i = left.shift(), content = await b64(new Blob([parts[i]])), r = await must(() => api('POST', '/git/blobs', { content, encoding: 'base64' })); job.done[i] = r.sha; await step(); } };
  await Promise.all([work(), work()]); state('Lägger in modellen i galleriet');
  const names = Array.from({ length: job.n }, (_, i) => `${job.id}.${job.stamp}-${i}.bin`), files = Object.fromEntries(names.map((n, i) => [n, { sha: job.done[i] }])), t = esc(job.title);
  files[job.id + '.json'] = { content: JSON.stringify({ stamp: job.stamp, size: job.size, parts: names, ...(job.password ? { last: true } : {}) }) + '\n' };
  if (job.thumb) files[job.id + '.jpg'] = { sha: job.done[job.n] };
  if (!job.password) files[job.id + '.html'] = { content: `<!DOCTYPE html><html lang="sv"><meta charset="utf-8"><title>${t}</title><meta name="robots" content="noindex"><meta property="og:title" content="${t}"><meta property="og:image" content="${gallery()}${job.id}.jpg"><script>location.replace('las.html#${job.id}')</script><p><a href="las.html#${job.id}">${t}</a></p></html>\n` };
  const x = { id: job.id, titel: job.title, info: job.info, ...(job.password ? { last: true } : {}) };
  await must(() => change('Modell i galleriet', job.id, files, a => { const i = a.findIndex(y => y.id === job.id); if (i < 0) return [x, ...a.filter(y => y.id !== 'exempel')]; a[i] = x; return a; }));
  return { id: job.id, title: job.title, password: job.password, at: Date.now(), stamp: job.stamp };
}
export const unpublish = s => change('Modell borttagen', s.id, {}, a => a.filter(x => x.id !== s.id));
export const link = s => new URL(G + (s.password ? 'las.html#' + s.id : s.id + '.html'), document.baseURI).href;
export const gallery = () => new URL(G, document.baseURI).href;
/** Väntar tills GitHub lagt ut filen på hemsidan. */
export async function live(s, go = () => true) {
  for (let i = 0; i < 60 && go(); i++) { try { const r = await fetch(`${G}${s.id}.json?t=${Date.now()}`, { cache: 'no-store' }); if (r.ok && (await r.json()).stamp === s.stamp) return true; } catch { /* försök igen */ } await wait(5000); }
  return false;
}
