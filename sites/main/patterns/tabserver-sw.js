// Answers every request in its scope by asking a tab, over a port.
// A tab can offer to serve everything, or only the paths under a prefix.
const tabs = new Map();   // prefix -> port
let waiting = [];

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("message", (event) => {
  if (event.data && event.data.serve && event.ports[0]) {
    const prefix = event.data.prefix || "";
    tabs.get(prefix)?.close();
    tabs.set(prefix, event.ports[0]);
    waiting = waiting.filter((wake) => !wake());
  }
});

// The longest prefix that matches wins.
function prefixFor(path) {
  let best = null;
  for (const prefix of tabs.keys()) if (path.startsWith(prefix) && (best === null || prefix.length > best.length)) best = prefix;
  return best;
}

// A Service Worker that was stopped has lost its ports. Ask the tabs for them.
async function needPort(path) {
  if (prefixFor(path) !== null) return true;
  const all = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  for (const client of all) client.postMessage("need-port");
  return new Promise((resolve) => {
    const wake = () => {
      if (prefixFor(path) === null) return false;
      clearTimeout(timer);
      resolve(true);
      return true;
    };
    const timer = setTimeout(() => {
      const i = waiting.indexOf(wake);
      if (i >= 0) waiting.splice(i, 1);
      resolve(prefixFor(path) !== null);
    }, 1500);
    waiting.push(wake);
  });
}

function ask(url, path) {
  const prefix = prefixFor(path);
  const port = prefix === null ? null : tabs.get(prefix);
  if (!port) return Promise.resolve(null);
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    const finish = (value) => { clearTimeout(timer); port1.close(); resolve(value); };
    const timer = setTimeout(() => { if (tabs.get(prefix) === port) { port.close(); tabs.delete(prefix); } finish(null); }, 2000);
    port1.onmessage = (event) => finish(event.data);
    port1.onmessageerror = () => finish(null);
    try { port.postMessage({ url }, [port2]); } catch { tabs.delete(prefix); finish(null); }
  });
}

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== location.origin) return;
  event.respondWith((async () => {
    const path = url.pathname;
    let answer = (await needPort(path)) && (await ask(event.request.url, path));
    if (!answer && (await needPort(path))) answer = await ask(event.request.url, path);
    if (!answer) {
      return new Response("<!doctype html><meta charset=utf-8><body style='font:15px system-ui;margin:1rem'><h1>No tab is serving this right now</h1><p>Open the patterns page and start the tab server.</p>", { status: 503, headers: { "content-type": "text/html; charset=utf-8" } });
    }
    return new Response(answer.body, { status: answer.status || 200, headers: answer.headers });
  })());
});
