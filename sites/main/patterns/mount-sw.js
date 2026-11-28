// Mounts another origin at a path on this one. This script is registered once
// for each mounted site, with that site's path as its scope, for example
// /patterns/mounted/florist/. Every request under the scope is answered by
// asking a port whose other end is on that site. The body comes back as a stream.
const BASE = new URL(self.registration.scope).pathname;
const NAME = BASE.split("/").filter(Boolean).pop();
let origin = null;      // the port to the other site
let unmounted = false;
let waiting = [];

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("message", (event) => {
  if (!event.data) return;
  if (event.data.mount && event.ports[0]) {
    origin?.close();
    origin = event.ports[0]; unmounted = false;
    for (const go of waiting.splice(0)) go();
  }
  if (event.data.unmount) { origin?.close(); origin = null; unmounted = true; }
});

const pages = () => self.clients.matchAll({ type: "window", includeUncontrolled: true });

// A service worker that was stopped has lost its port. Ask the pages for one.
async function needPort() {
  if (origin) return true;
  if (unmounted) return false;
  for (const client of await pages()) client.postMessage({ needMount: NAME });
  return new Promise((resolve) => {
    const go = () => { clearTimeout(timer); resolve(true); };
    const timer = setTimeout(() => {
      const i = waiting.indexOf(go);
      if (i >= 0) waiting.splice(i, 1);
      resolve(!!origin);
    }, 1500);
    waiting.push(go);
  });
}

function ask(path) {
  if (!origin) return Promise.resolve(null);
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    const finish = (value) => { clearTimeout(timer); port1.close(); resolve(value); };
    const timer = setTimeout(() => { origin?.close(); origin = null; finish(null); }, 2500);
    port1.onmessage = (event) => finish(event.data);
    port1.onmessageerror = () => finish({ status: 502, headers: { "content-type": "text/plain" }, body: "The answer arrived and could not be read." });
    try { origin.postMessage({ path }, [port2]); } catch { origin = null; finish(null); }
  });
}

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== location.origin || !url.pathname.startsWith(BASE)) return;
  event.respondWith((async () => {
    const path = url.pathname.slice(BASE.length) || "index.html";
    const ready = await needPort();
    if (ready) for (const client of await pages()) client.postMessage({ fetching: path, site: NAME });
    const answer = ready && (await ask(path));
    for (const client of await pages()) client.postMessage({ mounted: path, site: NAME, status: answer ? answer.status : 503 });
    if (!answer) return new Response("Nothing is mounted here right now.", { status: 503, headers: { "content-type": "text/plain; charset=utf-8" } });
    return new Response(answer.body, { status: answer.status, headers: answer.headers });
  })());
});
