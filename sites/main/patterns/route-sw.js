// The same router as router-worker.js, as a service worker. It has no ports:
// it reaches each window through the Clients API. A service worker is stopped
// when it is idle and wakes with an empty table, so when it cannot place a
// name it asks every open window to say who it is, and tries again.
const table = new Map();        // name -> client id
const watchers = new Set();     // client ids observing state
let routed = 0, undelivered = 0, rollcalls = 0;
let rolling = null;

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

const everyone = () => self.clients.matchAll({ type: "window", includeUncontrolled: true });
const report = async (last) => {
  const payload = { state: { table: [...table.keys()], routed, undelivered, rollcalls, last } };
  if (!watchers.size) {
    for (const client of await everyone()) client.postMessage(payload);
    return;
  }
  for (const id of [...watchers]) {
    const client = await self.clients.get(id);
    if (!client) watchers.delete(id);
    else client.postMessage(payload);
  }
};
const nameOf = (id) => { for (const [name, client] of table) if (client === id) return name; return null; };
const find = async (name) => { const id = table.get(name); const client = id && (await self.clients.get(id)); if (id && !client) table.delete(name); return client || null; };

function rollCall() {
  if (rolling) return rolling;
  rolling = (async () => {
    rollcalls++;
    for (const client of await everyone()) client.postMessage({ rollcall: true });
    await new Promise((resolve) => setTimeout(resolve, 300));
  })().finally(() => { rolling = null; });
  return rolling;
}

self.addEventListener("message", (event) => {
  const data = event.data || {}, source = event.source;
  if (data.iam) {
    const prev = nameOf(source.id);
    if (prev && prev !== data.iam) table.delete(prev);
    table.set(data.iam, source.id);
    return void event.waitUntil(report());
  }
  if (data.watch) { watchers.add(source.id); return void event.waitUntil(report()); }
  if (data.unwatch) { watchers.delete(source.id); return; }
  // Stands in for what happens when the browser stops an idle service worker.
  if (data.forget) { table.clear(); return void event.waitUntil(report()); }
  if (data.to) event.waitUntil((async () => {
    let target = await find(data.to);
    if (!target || !nameOf(source.id)) { await rollCall(); target = await find(data.to); }
    const from = nameOf(source.id);
    if (!target) { undelivered++; source.postMessage({ undelivered: data.to }); return report({ from, to: data.to, ok: false }); }
    routed++;
    target.postMessage({ from, text: data.text });
    return report({ from, to: data.to, ok: true });
  })());
});
