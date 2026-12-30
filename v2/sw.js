/* Quitt (Test): nur Benachrichtigungen. Kein Zwischenspeicher, damit die Testversion immer aktuell ist.
   Der Weckdienst schickt eine leere Nachricht. Was drinsteht, liest das Handy aus dem eigenen Speicher (meta „meldungen“, geschrieben von der App). */
const DB = new URL(self.registration.scope).pathname.endsWith("/v2/") ? "quitt-test" : "pkv-beihilfe";
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", e => e.waitUntil(self.clients.claim()));

function meta(mode, fn) {
  return new Promise((ok, no) => {
    const r = indexedDB.open(DB);
    r.onupgradeneeded = () => { r.transaction.abort(); };
    r.onerror = () => no(r.error);
    r.onsuccess = () => {
      const db = r.result; let out;
      try { const t = db.transaction("meta", mode), q = fn(t.objectStore("meta")); q.onsuccess = () => { out = q.result; }; t.oncomplete = () => { db.close(); ok(out); }; t.onerror = () => { db.close(); no(t.error); }; }
      catch (e) { db.close(); no(e); }
    };
  });
}
// Mehrere auf einmal: nur zählen, z. B. „1 bezahlen, 3 nachhaken“
function kurz(L) {
  const W = { pay: "bezahlen", sub: "einreichen", ask: "nachhaken", b: "Geldeingang prüfen", p: "Behandlungsplan" }, n = {};
  for (const m of L) { const w = W[String(m.k).split(":")[0]] || "ansehen"; n[w] = (n[w] || 0) + 1; }
  return Object.entries(n).map(([w, z]) => z + " " + w).join(", ");
}
async function melden() {
  let rec = null; try { rec = await meta("readonly", s => s.get("meldungen")); } catch {}
  const now = Date.now(), list = rec?.items || [], due = list.filter(m => m.at <= now && m.at > now - 3 * 864e5 && !m.gezeigt);
  const seen = new Map(); for (const m of due) seen.set(m.id, m); const L = [...seen.values()];
  if (L.length) { for (const m of due) m.gezeigt = true; try { await meta("readwrite", s => s.put({ ...rec, items: list })); } catch {} }
  const o = { icon: "icon-192.png", tag: "quitt", renotify: true, lang: "de" };
  if (!L.length) { const probe = rec?.probe && now - rec.probe < 120000;
    return self.registration.showNotification("Quitt", { ...o, body: probe ? "Die Benachrichtigungen funktionieren." : "Schau kurz rein, ob etwas ansteht.", data: {} }); }
  if (L.length === 1) return self.registration.showNotification(L[0].t, { ...o, body: L[0].b, data: { karte: L[0].k } });
  return self.registration.showNotification(`${L.length} Dinge stehen an`, { ...o, body: kurz(L), data: {} });
}
self.addEventListener("push", e => e.waitUntil(melden()));
self.addEventListener("notificationclick", e => {
  e.notification.close(); const karte = e.notification.data?.karte || "";
  e.waitUntil((async () => {
    const w = (await self.clients.matchAll({ type: "window", includeUncontrolled: true })).find(c => c.url.startsWith(self.registration.scope));
    if (w) { w.postMessage({ karte }); try { return await w.focus(); } catch {} }
    return self.clients.openWindow(self.registration.scope + (karte ? "?karte=" + encodeURIComponent(karte) : ""));
  })());
});
