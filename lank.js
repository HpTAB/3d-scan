/* Delbar länk: modellen låses i telefonen, läggs i den öppna lagringsplatsen på GitHub och öppnas av visa/index.html.
   Nyckeln finns bara i länken (efter #), och den delen skickar webbläsaren aldrig till någon server. */
const REPO = document.querySelector('meta[name=lager]')?.content || '';      // finns bara på den egna hemsidan, inte i Claude
export const canLink = !!REPO, repo = REPO;
const hex = a => Array.from(a, b => b.toString(16).padStart(2, '0')).join(''), url = id => `m/${id}.bin`;
const b64 = blob => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result.slice(r.result.indexOf(',') + 1)); r.onerror = no; r.readAsDataURL(blob); });
export const token = { get: () => { try { return localStorage.getItem('gh') || ''; } catch { return ''; } }, set: t => { if (t) localStorage.setItem('gh', t); else localStorage.removeItem('gh'); } };

async function api(method, path, body, key = token.get()) {
  let r; try { r = await fetch(`https://api.github.com/repos/${REPO}${path}`, { method, cache: 'no-store', headers: { Authorization: 'Bearer ' + key, Accept: 'application/vnd.github+json' }, body: body && JSON.stringify(body) }); } catch { throw Error('Ingen kontakt med GitHub. Kontrollera nätet och försök igen.'); }
  if (r.ok) return r.json();
  const e = Error(r.status === 401 ? 'Koden gäller inte längre. Koppla om med en ny kod.' : r.status === 403 || r.status === 404 ? 'Koden får inte lägga upp filer här. Kontrollera att rätt lagringsplats och Contents: Read and write är valda.' : `GitHub svarade med fel ${r.status}. Försök igen.`); e.status = r.status; throw e;
}
// Annars skriver GitHub in ägarens namn och e-postadress i den öppna historiken
const who = { name: '3D Scan', email: 'noreply@example.com' }, by = { author: who, committer: who };
/** Provar att koden verkligen får skriva, genom att skapa ett löst objekt som inte syns någonstans. */
export async function connect(t) { await api('POST', '/git/blobs', { content: 'prov', encoding: 'utf-8' }, t); token.set(t); }

export async function upload(html) {
  const id = hex(crypto.getRandomValues(new Uint8Array(8))), raw = crypto.getRandomValues(new Uint8Array(32)), iv = crypto.getRandomValues(new Uint8Array(12)), key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt']);
  const small = await new Response(html.stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer(), data = new Blob([iv, await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, small)]);
  if (data.size > 45e6) throw Error('Modellen är för stor för en länk. Bygg den med grövre detaljnivå.');
  const body = { message: 'Ny delning', ...by, content: await b64(data) }; let r;
  for (let i = 0; ; i++) try { r = await api('PUT', '/contents/' + url(id), body); break; } catch (e) { if (e.status !== 409 || i > 2) throw e; await new Promise(f => setTimeout(f, 1500)); }
  return { id, key: hex(raw), sha: r.content.sha, size: data.size, at: Date.now() };
}
export const remove = s => api('DELETE', '/contents/' + url(s.id), { message: 'Delning borttagen', ...by, sha: s.sha }).catch(e => { if (e.status !== 404 && e.status !== 409 && e.status !== 422) throw e; if (e.status !== 404) throw Error('Länken kunde inte tas bort. Försök igen.'); });
export const link = s => new URL(`visa/#${s.id}${s.key}`, document.baseURI).href;
/** Väntar tills GitHub lagt ut filen på hemsidan. */
export async function live(s, go = () => true) {
  for (let i = 0; i < 75 && go(); i++) { try { if ((await fetch(`${url(s.id)}?t=${Date.now()}`, { method: 'HEAD', cache: 'no-store' })).ok) return true; } catch { /* försök igen */ } await new Promise(f => setTimeout(f, 4000)); }
  return false;
}
