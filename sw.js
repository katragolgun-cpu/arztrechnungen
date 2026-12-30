// Offline-Unterstützung: App-Dateien und PDF-Anzeige werden zwischengespeichert.
const VERSION = "v136";
const SHELL = "shell-" + VERSION;
const RUNTIME = "runtime-" + VERSION;
const FILES = ["./", "index.html", "manifest.webmanifest", "icon-192.png", "icon-512.png", "icon-maskable-512.png", "apple-touch-icon.png", "fonts/nunito-800.woff2", "fonts/nunito-800-ext.woff2"];

self.addEventListener("install", e => {
  e.waitUntil(caches.open(SHELL).then(c => c.addAll(FILES.map(f => new Request(f, { cache: "reload" })))).then(() => self.skipWaiting()));
});

self.addEventListener("activate", e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== SHELL && k !== RUNTIME && k !== "share-inbox").map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", e => {
  const req = e.request;
  // Teilen-Menü: Datei zwischenlegen, dann App öffnen
  if (req.method === "POST" && new URL(req.url).pathname.endsWith("/share")) {
    e.respondWith((async () => {
      try {
        const fd = await req.formData(); const f = fd.get("file");
        if (f && f.size) {
          const c = await caches.open("share-inbox");
          await c.put(new URL("shared-file", self.registration.scope).href,
            new Response(f, { headers: { "content-type": f.type || "application/octet-stream", "x-name": encodeURIComponent(f.name || "Dokument") } }));
        }
      } catch (err) {}
      return Response.redirect(new URL("./?share=1", self.registration.scope).href, 303);
    })());
    return;
  }
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  // Versionsprüfung der App: immer aus dem Netz, nie zwischenspeichern
  if (url.origin === location.origin && url.pathname.endsWith("/sw.js")) return;
  // Testversionen unter /test/ und /v2/ nicht anfassen
  if (url.pathname.includes("/test/") || url.pathname.includes("/v2/")) return;

  // App-Seite: erst Netz (für Updates), sonst Zwischenspeicher
  if (req.mode === "navigate") {
    e.respondWith(
      fetch(req).then(res => {
        const copy = res.clone();
        caches.open(SHELL).then(c => c.put("index.html", copy));
        return res;
      }).catch(() => caches.match("index.html"))
    );
    return;
  }

  // Manifest: immer erst Netz, damit Chrome Änderungen (z. B. Teilen-Menü) sofort sieht
  if (url.origin === location.origin && url.pathname.endsWith("manifest.webmanifest")) {
    e.respondWith(fetch(req, { cache: "no-cache" }).then(res => {
      const copy = res.clone(); caches.open(SHELL).then(c => c.put(req, copy)); return res;
    }).catch(() => caches.match(req)));
    return;
  }

  // Eigene Dateien und Bibliotheken (jsDelivr): erst Zwischenspeicher
  if (url.origin === location.origin || url.hostname === "cdn.jsdelivr.net") {
    e.respondWith(
      caches.match(req).then(hit => hit || fetch(req).then(res => {
        if (res.ok) { const copy = res.clone(); caches.open(RUNTIME).then(c => c.put(req, copy)); }
        return res;
      }))
    );
  }
});

/* Benachrichtigungen: Der Weckdienst schickt eine leere Nachricht, der Text steht im Speicher des Geräts (meta „meldungen“). */
const DB = new URL(self.registration.scope).pathname.endsWith("/v2/") ? "quitt-test" : "pkv-beihilfe";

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
