/* Gör en enda HTML-fil av modellen, som kan läggas på vilken hemsida som helst. Inget laddas upp härifrån. */
import { pack } from './pack.js';

const b64 = blob => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result.slice(r.result.indexOf(',') + 1)); r.onerror = no; r.readAsDataURL(blob); });
const esc = s => s.replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`), json = o => JSON.stringify(o).replace(/</g, '\\u003c');

/** crop(part) ger { canvas, uv } för delar med foto. */
export async function page({ title, parts, eye, lo, hi, glow, back }, crop, say) {
  const viewer = await (await fetch(new URL('visare.js', import.meta.url))).text(), photos = [], list = [];
  for (const [i, p] of parts.entries()) {
    say(`Packar foto ${i + 1} av ${parts.length}`);
    if (!p.uv) { list.push(p); continue; }
    const c = await crop(p), jpeg = await new Promise(r => c.canvas.toBlob(r, 'image/jpeg', .84));
    list.push({ ...p, uv: c.uv }); photos.push(`<script type="text/plain" id="f${i}">`, await b64(jpeg), '</script>\n');
  }
  say('Packar ytan'); const { head, data } = await pack(list);
  return new Blob([`<!DOCTYPE html>
<html lang="sv"><head><meta charset="utf-8"><title>${esc(title)}</title><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<style>*{box-sizing:border-box}[hidden]{display:none!important}html,body{height:100%}body{margin:0;overflow:hidden;background:#1d2a30;color:#fff;font:17px/1.4 system-ui,-apple-system,"Segoe UI",sans-serif;-webkit-user-select:none;user-select:none}
#scene{position:fixed;inset:0;width:100%;height:100%;display:block;touch-action:none}h1{position:fixed;top:0;left:0;margin:0;padding:12px 16px;max-width:calc(100% - 130px);font-size:20px;text-shadow:0 0 6px #000,0 0 2px #000;pointer-events:none}
#home{position:fixed;top:10px;right:12px;font:inherit;font-weight:600;min-height:44px;padding:8px 14px;border:0;border-radius:9px;background:#3a4b53;color:#fff}
#msg{position:fixed;top:66px;left:50%;transform:translateX(-50%);margin:0;background:#fff;color:#241310;padding:8px 14px;border-radius:9px;width:max-content;max-width:90vw}#msg:empty{display:none}
#stick{position:fixed;left:22px;bottom:max(26px,env(safe-area-inset-bottom));width:124px;height:124px;border-radius:50%;background:#fff5;border:2px solid #fffb;touch-action:none}#stick i{position:absolute;inset:32%;border-radius:50%;background:#f3b93c}</style></head>
<body><canvas id="scene" aria-label="3D-modell att gå omkring i"></canvas><h1>${esc(title)}</h1>${back ? '<a href="./" style="position:fixed;right:12px;bottom:max(26px,env(safe-area-inset-bottom));background:#3a4b53;color:#fff;font-weight:600;text-decoration:none;padding:10px 14px;border-radius:9px">Alla modeller</a>' : ''}<button id="home" hidden>Börja om</button><p id="msg" role="status">Laddar modellen</p><div id="stick" hidden><i></i></div>
<script type="application/json" id="info">${json({ head, eye, lo, hi, glow })}</script>
<script type="text/plain" id="geo">`, await b64(data), '</script>\n', ...photos, '<script>', viewer, '</script></body></html>\n'], { type: 'text/html' });
}
