/* Lägger ut modeller i galleriet på den egna hemsidan (GitHub Pages) direkt från telefonen.
   Med lösenord låses modellen här innan den skickas. Lösenordet lämnar aldrig telefonen, så GitHub har bara en låst fil. */
const REPO = document.querySelector('meta[name=lager]')?.content || '';      // finns bara på den egna hemsidan, inte i Claude
export const canLink = !!REPO, repo = REPO;
const G = 'galleri/', ROUNDS = 600000, wait = ms => new Promise(f => setTimeout(f, ms));
const b64 = blob => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result.slice(r.result.indexOf(',') + 1)); r.onerror = no; r.readAsDataURL(blob); });
export const token = { get: () => { try { return localStorage.getItem('gh') || ''; } catch { return ''; } }, set: t => { if (t) localStorage.setItem('gh', t); else localStorage.removeItem('gh'); } };

async function api(method, path, body, key = token.get()) {
  let r; try { r = await fetch(`https://api.github.com/repos/${REPO}${path}`, { method, cache: 'no-store', headers: { Authorization: 'Bearer ' + key, Accept: 'application/vnd.github+json' }, body: body && JSON.stringify(body) }); } catch { throw Error('Ingen kontakt med GitHub. Kontrollera nätet och försök igen.'); }
  if (r.ok) return r.json();
  const e = Error(r.status === 401 ? 'Koden gäller inte. Koppla telefonen igen med en ny kod.' : r.status === 403 || r.status === 404 ? `Koden får inte lägga ut filer. Gör en ny och välj ${REPO.split('/')[1]} under Only select repositories.` : `GitHub svarade med fel ${r.status}. Försök igen.`); e.status = r.status; throw e;
}
/** Provar att koden verkligen får skriva, genom att skapa ett löst objekt som inte syns någonstans. */
export async function connect(t) { await api('POST', '/git/blobs', { content: 'prov', encoding: 'utf-8' }, t); token.set(t); }

// Annars skriver GitHub in ägarens namn och e-postadress i den öppna historiken
const who = { name: '3D Scan', email: 'noreply@example.com' };
/** Ändrar listan och filerna i ett enda steg. files: { namn: Blob, eller null för att ta bort }. */
async function change(message, files, edit) {
  const made = []; for (const [n, blob] of Object.entries(files)) made.push([n, blob && (await api('POST', '/git/blobs', { content: await b64(blob), encoding: 'base64' })).sha]);
  for (let i = 0; ; i++) {
    const head = (await api('GET', '/git/ref/heads/main')).object.sha, base = (await api('GET', '/git/commits/' + head)).tree.sha, all = (await api('GET', `/git/trees/${base}?recursive=1`)).tree.filter(f => f.path.startsWith(G));
    const at = all.find(f => f.path === G + 'modeller.json'), old = at ? JSON.parse(new TextDecoder().decode(Uint8Array.from(atob((await api('GET', '/git/blobs/' + at.sha)).content.replace(/\s/g, '')), c => c.charCodeAt(0)))) : [];
    const have = new Set(all.map(f => f.path)), row = (path, sha) => ({ path: G + path, mode: '100644', type: 'blob', sha });
    const tree = [...made.filter(([n, sha]) => sha || have.has(G + n)).map(([n, sha]) => row(n, sha)), { path: G + 'modeller.json', mode: '100644', type: 'blob', content: JSON.stringify(edit(old), null, 1) + '\n' }];
    const t = await api('POST', '/git/trees', { base_tree: base, tree }), c = await api('POST', '/git/commits', { message, tree: t.sha, parents: [head], author: who, committer: who });
    try { await api('PATCH', '/git/refs/heads/main', { sha: c.sha, force: false }); return; } catch (e) { if (![409, 422].includes(e.status) || i > 3) throw e; await wait(1500); }      // någon annan hann före: gör om på den nya versionen
  }
}
async function lock(html, password) {
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12)), raw = await crypto.subtle.importKey('raw', new TextEncoder().encode(password.normalize('NFC')), 'PBKDF2', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: ROUNDS }, raw, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  const small = await new Response(html.stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer(); return new Blob([salt, iv, await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, small)]);
}
/** Föreslår ett lösenord som är lätt att läsa upp men inte går att gissa. */
export const suggest = () => { const a = 'abcdefghjkmnpqrstuvwxyz23456789', r = crypto.getRandomValues(new Uint32Array(12)); return Array.from(r, (v, i) => (i && i % 4 === 0 ? '-' : '') + a[v % a.length]).join(''); };

/** old är den förra utläggningen av samma modell: då byts den ut och länken blir densamma. */
export async function publish({ title, info, html, thumb, password }, old) {
  const id = old?.id || (title.toLowerCase().replace(/[åä]/g, 'a').replace(/[öø]/g, 'o').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'modell') + '-' + suggest().slice(0, 4);
  const main = password ? await lock(html, password) : html; if (main.size > 45e6) throw Error('Modellen är för stor. Bygg den med grövre detaljnivå.');
  await change('Modell i galleriet', { [id + '.html']: password ? null : main, [id + '.jpg']: password ? null : thumb, [id + '.bin']: password ? main : null }, a => { const x = { id, titel: title, info, ...(password ? { last: true } : {}) }, i = a.findIndex(y => y.id === id); if (i < 0) return [x, ...a.filter(y => y.id !== 'exempel')]; a[i] = x; return a; });
  return { id, password: password || '', at: Date.now() };
}
export const unpublish = s => change('Modell borttagen', { [s.id + '.html']: null, [s.id + '.jpg']: null, [s.id + '.bin']: null }, a => a.filter(x => x.id !== s.id));
export const link = s => new URL(G + (s.password ? 'las.html#' + s.id : s.id + '.html'), document.baseURI).href;
export const gallery = () => new URL(G, document.baseURI).href;
/** Väntar tills GitHub lagt ut filen på hemsidan. */
export async function live(s, go = () => true) {
  for (let i = 0; i < 60 && go(); i++) { try { if ((await fetch(`${G}${s.id}.${s.password ? 'bin' : 'html'}?t=${Date.now()}`, { method: 'HEAD', cache: 'no-store' })).ok) return true; } catch { /* försök igen */ } await wait(5000); }
  return false;
}
