/* Quitt: Weckdienst für Benachrichtigungen (Cloudflare Worker, Name: quitt-push)
   Speichert nur Geräte-Adressen und Uhrzeiten. Keine Namen, keine Beträge, keine Ärzte: Den Text setzt das Handy selbst ein.
   Einrichtung: KV-Speicher unter dem Namen SPEICHER verbinden, Cron-Trigger „0 * * * *“ (jede Stunde).
   Die Schlüssel für den Versand erzeugt der Dienst beim ersten Aufruf selbst und legt sie in SPEICHER ab. */
const ORIGIN = "https://katragolgun-cpu.github.io";
const HOSTS = /(^|\.)(fcm\.googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com|push\.apple\.com)$/;
const MAX_GERAETE = 10, MAX_ZEITEN = 200;

const b64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const text64 = s => b64u(new TextEncoder().encode(s));
const sha = async s => b64u(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
const antwort = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: {
  "Content-Type": "application/json", "Access-Control-Allow-Origin": ORIGIN, "Access-Control-Allow-Headers": "Content-Type, X-Quitt-Key",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Vary": "Origin" } });

async function schluessel(env) {
  const da = await env.SPEICHER.get("schluessel", "json");
  if (da) return da;
  const paar = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const neu = { privat: await crypto.subtle.exportKey("jwk", paar.privateKey), oeffentlich: b64u(await crypto.subtle.exportKey("raw", paar.publicKey)) };
  await env.SPEICHER.put("schluessel", JSON.stringify(neu));
  return neu;
}

// Leere Weck-Nachricht an ein Gerät. true = angekommen, null = Gerät gibt es nicht mehr, false = Fehler (später noch einmal)
async function wecken(env, endpoint) {
  const k = await schluessel(env);
  const key = await crypto.subtle.importKey("jwk", k.privat, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const teil = text64(JSON.stringify({ typ: "JWT", alg: "ES256" })) + "." +
    text64(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: ORIGIN + "/arztrechnungen/" }));
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, new TextEncoder().encode(teil));
  const r = await fetch(endpoint, { method: "POST", headers: { Authorization: `vapid t=${teil}.${b64u(sig)}, k=${k.oeffentlich}`, TTL: "86400", Urgency: "high" } });
  if (r.ok) return true;
  return r.status === 404 || r.status === 410 ? null : false;
}

// Der erste Schlüssel, der sich meldet, gehört dem Besitzer. Andere werden danach abgewiesen.
async function erlaubt(req, env) {
  const k = req.headers.get("X-Quitt-Key") || "";
  if (k.length < 20) return false;
  const h = await sha(k), da = await env.SPEICHER.get("besitzer");
  if (!da) { await env.SPEICHER.put("besitzer", h); return true; }
  return da === h;
}

function endpointOk(e) { try { const u = new URL(e); return u.protocol === "https:" && HOSTS.test(u.hostname); } catch { return false; } }

export default {
  async fetch(req, env) {
    if (req.method === "OPTIONS") return antwort({});
    if (!env.SPEICHER) return antwort({ fehler: "SPEICHER ist nicht verbunden" }, 503);
    const pfad = new URL(req.url).pathname;
    if (req.method === "GET") return pfad === "/key" ? antwort({ key: (await schluessel(env)).oeffentlich }) : antwort({ dienst: "quitt-push", ok: true });
    if (req.method !== "POST") return antwort({ fehler: "nicht erlaubt" }, 405);
    let d; try { d = await req.json(); } catch { return antwort({ fehler: "kein JSON" }, 400); }
    if (!endpointOk(d?.endpoint)) return antwort({ fehler: "Geräte-Adresse ungültig" }, 400);
    if (!(await erlaubt(req, env))) return antwort({ fehler: "Schlüssel falsch" }, 401);
    const id = "geraet:" + (await sha(d.endpoint));
    if (pfad === "/zeiten") {
      const zeiten = [...new Set((Array.isArray(d.zeiten) ? d.zeiten : []).map(Number).filter(t => t > Date.now() - 3600e3 && t < Date.now() + 400 * 864e5))].sort((a, b) => a - b).slice(0, MAX_ZEITEN);
      if (!(await env.SPEICHER.get(id)) && (await env.SPEICHER.list({ prefix: "geraet:" })).keys.length >= MAX_GERAETE) return antwort({ fehler: "zu viele Geräte" }, 429);
      await env.SPEICHER.put(id, JSON.stringify({ endpoint: d.endpoint, zeiten }));
      return antwort({ ok: true, anzahl: zeiten.length });
    }
    if (pfad === "/probe") { const ok = await wecken(env, d.endpoint); return antwort({ ok: ok === true }, ok === true ? 200 : 502); }
    if (pfad === "/aus") { await env.SPEICHER.delete(id); return antwort({ ok: true }); }
    return antwort({ fehler: "unbekannt" }, 404);
  },
  async scheduled(ev, env) {
    const jetzt = Date.now();
    for (const { name } of (await env.SPEICHER.list({ prefix: "geraet:" })).keys) {
      const g = await env.SPEICHER.get(name, "json");
      if (!g || !g.zeiten.some(t => t <= jetzt)) continue;
      const ok = await wecken(env, g.endpoint);
      if (ok === null) { await env.SPEICHER.delete(name); continue; }
      if (ok) await env.SPEICHER.put(name, JSON.stringify({ ...g, zeiten: g.zeiten.filter(t => t > jetzt) }));
    }
  }
};
