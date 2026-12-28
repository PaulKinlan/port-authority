// Port Authority worker.
//
// 1. Serves a different folder of /sites depending on the hostname, so one
//    script can stand in for several unrelated origins (the hub, and the demo
//    sites that talk through it).
// 2. Runs the hub: one Durable Object per person. It is the part that is
//    always on, so nobody has to keep a tab open. Sites, the hub window and
//    the agent bridge each hold a WebSocket to it.

const LABELS = {
  portauthority: "main", hub: "main", localhost: "main",
  "pa-florist": "florist", florist: "florist",
  "pa-library": "library", library: "library",
  "pa-planner": "planner", planner: "planner",
  "pa-router": "router", router: "router",
};
const PROD = { main: "portauthority", florist: "pa-florist", library: "pa-library", planner: "pa-planner", router: "pa-router" };
const LOCAL = { main: "hub", florist: "florist", library: "library", planner: "planner", router: "router" };

const TYPES = {
  html: "text/html; charset=utf-8", js: "text/javascript; charset=utf-8", mjs: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8", json: "application/json", svg: "image/svg+xml", txt: "text/plain; charset=utf-8",
  png: "image/png", ico: "image/x-icon", md: "text/markdown; charset=utf-8",
};

// The one address the router calls at each model provider. Keep this the same
// as endpointOf() in sites/router/providers.js. A unit test checks that it is.
const ROUTER_ENDPOINTS = {
  anthropic: "https://api.anthropic.com/v1/messages",
  openai: "https://api.openai.com/v1/chat/completions",
  openrouter: "https://openrouter.ai/api/v1/chat/completions",
  deepseek: "https://api.deepseek.com/chat/completions",
  gemini: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
  ollama: "http://localhost:11434/v1/chat/completions",
};
// The page that calls a model provider is at /call/<provider>, as in
// /call/anthropic. Returns the provider named, "" for a call page that names
// none, and null for any other page.
function callPageFor(path) {
  if (path === "/call.html" || path === "/call") return "";
  // Anything under /call/ counts as a call page. A name with a slash in it is
  // not a provider, so it is sent with a policy that allows nothing.
  return path.startsWith("/call/") ? path.slice(6) : null;
}
// The Content-Security-Policy for a router page.
//
// The call page is the only place an API key is ever in the clear, so it gets
// the least. It may run the router's own script files and nothing else: no
// inline script, no eval, no script from another address. It may connect to
// one address: the chat endpoint of the provider named in its own address.
// Not the rest of that provider, and not the router. It may load nothing
// else at all: no image, style, font or frame, and no form may be sent. So a
// key and a prompt can only leave for the provider the person chose, and
// nothing a site or a provider says can become code in that page.
//
// The frame has nothing to look at either. It may run the router's scripts,
// start its worker and hold the call page. It may connect to nothing.
//
// Every other page, and the worker, may connect to nothing either. The router
// has no server to talk to: a grant is kept in the browser. The service worker
// may fetch the router's own files, to keep a copy of them, and nothing else.
// /frame.html is put inside other sites, and the call page inside /frame.html,
// so those two cannot say which pages may frame them. The rest cannot be framed.
// The router's scripts that a site's own page loads: router.js, and hawser.js which it imports.
const SITE_LOADED = ["/router.js", "/hawser.js"];
function routerCsp(path) {
  // The call worker, /call-worker/<provider>.js. A worker is held to the policy on
  // its own script. It needs the router's scripts and that one address, and it
  // has no document, so there is nothing else to allow or forbid. The worker
  // checks that it is held to exactly these words before it takes a key
  // (callWorkerPolicy() in sites/router/providers.js).
  const worker = /^\/call-worker\/([^/]+)\.js$/.exec(path);
  if (worker) return ["default-src 'none'", "script-src 'self'", "connect-src " + (Object.hasOwn(ROUTER_ENDPOINTS, worker[1]) ? ROUTER_ENDPOINTS[worker[1]] : "'none'")].join("; ");
  const provider = callPageFor(path);
  if (provider !== null) {
    const connect = Object.hasOwn(ROUTER_ENDPOINTS, provider) ? ROUTER_ENDPOINTS[provider] : "'none'";
    return ["default-src 'none'", "script-src 'self'", "connect-src " + connect, "base-uri 'none'", "form-action 'none'"].join("; ");
  }
  if (path === "/frame.html") {
    return ["default-src 'none'", "script-src 'self'", "worker-src 'self'", "frame-src 'self'", "connect-src 'none'", "base-uri 'none'", "form-action 'none'"].join("; ");
  }
  // The service worker keeps a copy of the router's own files, so it has to be
  // able to ask for them. It may connect to the router's address and nowhere
  // else: not to a provider, and not to any other site.
  if (path === "/sw.js") return ["default-src 'none'", "connect-src 'self'"].join("; ");
  // The service worker that does nothing, which the call worker is put under. It may do nothing.
  if (path === "/quiet.js") return "default-src 'none'";
  return [
    "default-src 'none'", "script-src 'self'", "worker-src 'self'", "frame-src 'self'", "style-src 'self' https://fonts.googleapis.com", "font-src https://fonts.gstatic.com",
    "img-src 'self' data:", "connect-src 'none'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
  ].join("; ");
}

// Companion WICG Connection-Allowlist header for router contexts.
// Unlike CSP (which focuses on fetch/XHR/subresources), Connection-Allowlist
// explicitly constrains navigations, preloads, DNS prefetch, WebRTC, and
// WebTransport in browsers implementing the proposal.
function routerConnectionAllowlist(path) {
  const worker = /^\/call-worker\/([^/]+)\.js$/.exec(path);
  if (worker) {
    const endpoint = Object.hasOwn(ROUTER_ENDPOINTS, worker[1]) ? ` "${ROUTER_ENDPOINTS[worker[1]]}"` : "";
    return `(response-origin${endpoint})`;
  }
  const provider = callPageFor(path);
  if (provider !== null) {
    const endpoint = Object.hasOwn(ROUTER_ENDPOINTS, provider) ? ` "${ROUTER_ENDPOINTS[provider]}"` : "";
    return `(response-origin${endpoint})`;
  }
  if (path === "/quiet.js") return "()";
  if (path === "/pick.html") return '(response-origin "https://fonts.googleapis.com" "https://fonts.gstatic.com")';
  if (path === "/frame.html" || path === "/frame-worker.js" || path === "/sw.js") return "(response-origin)";
  return null;
}

function label(host) { return host.split(":")[0].split(".")[0]; }
// The AI router can have a domain of its own (ROUTER_HOST). Its name says
// nothing about which site it is, so it is matched whole.
function siteFor(host, env = {}) {
  if (env.ROUTER_HOST && host.split(":")[0] === env.ROUTER_HOST) return "router";
  return LABELS[label(host)] || "main";
}

// Where each site lives. Locally and on plain workers.dev the names follow the
// host that was asked. When the main site has a domain of its own (MAIN_HOST),
// the demo sites do not: they stay at their workers.dev addresses (DEMO_SUFFIX).
function siteOrigins(url, env) {
  const host = url.host;
  const first = host.split(".")[0];
  const local = host.includes("localhost") || host.startsWith("127.");
  const out = {};
  if (!local && env.MAIN_HOST && env.DEMO_SUFFIX) {
    for (const [site, name] of Object.entries(PROD)) out[site] = site === "main" ? "https://" + env.MAIN_HOST : "https://" + name + env.DEMO_SUFFIX;
    if (env.ROUTER_HOST) out.router = "https://" + env.ROUTER_HOST;
    return out;
  }
  const rest = host.includes(".") ? host.slice(first.length) : "." + host; // ".kinlan-test.workers.dev"
  const names = local ? LOCAL : PROD;
  for (const [site, name] of Object.entries(names)) out[site] = url.protocol + "//" + name + rest;
  return out;
}

async function readAsset(env, key) {
  const res = await env.ASSETS.fetch(new Request("https://assets.local/" + key));
  return res.ok ? res.body : null;
}

const EMBED_FRAME_ANCESTORS = "frame-ancestors 'self' https://aifoc.us https://*.aifocus.pages.dev http://localhost:* http://127.0.0.1:*";

async function serve(env, site, pathname) {
  let path = decodeURIComponent(pathname);
  if (path.includes("..")) return null;
  if (path.endsWith("/")) path += "index.html";
  let candidates = [site + path, "shared" + path];
  // Every /call/<provider> on the router is the same page. What differs is the
  // policy it is sent with, which is made from the address below.
  if (site === "router" && /^\/call\/[^/]+$/.test(path)) candidates = ["router/call.html"];
  // And every /call-worker/<provider>.js is the same worker script, sent with the policy for that provider.
  // It is at an address of its own so that it can be put under a service worker of its own (quiet.js).
  if (site === "router" && /^\/call-worker\/[^/]+\.js$/.test(path)) candidates = ["router/call-worker.js"];
  if (!/\.[a-z0-9]+$/i.test(path)) candidates.push(site + path + "/index.html");
  // Dedicated in-memory embed routes for the blog post: keep top-level /chat/
  // and /pi/ unframeable while allowing aifoc.us to frame /chat/embed/ and /pi/embed/.
  const isChatEmbed = site === "main" && (path === "/chat/embed" || path === "/chat/embed/index.html");
  const isPiEmbed = site === "main" && (path === "/pi/embed" || path === "/pi/embed/index.html");
  const isEmbedPage = isChatEmbed || isPiEmbed;
  if (isChatEmbed) candidates = ["main/chat/index.html"];
  else if (isPiEmbed) candidates = ["main/pi/index.html"];
  // Each pattern has a page of its own, written out by scripts/patterns.mjs.
  // An address under /patterns/ with no page gets one that says so, as a 404.
  const NO_PATTERN = "main/patterns/_page.html";
  if (site === "main" && /^\/patterns\/[a-z0-9-]+\/index\.html$/.test(path) && !path.startsWith("/patterns/served/")) candidates.push(NO_PATTERN);
  // The lab also runs inside the isolated room, from the same files.
  if (path.startsWith("/isolated/lab/")) candidates.push(site + path.slice(9), "shared" + path.slice(9));
  for (const key of candidates) {
    const body = await readAsset(env, key);
    if (body) {
      const ext = key.split(".").pop().toLowerCase();
      const headers = {
        "content-type": TYPES[ext] || "application/octet-stream",
        "cache-control": "no-cache",
        "x-content-type-options": "nosniff",
        // The hub library and bridge are loaded by other origins on purpose.
        "access-control-allow-origin": "*",
      };
      // One room of the site is cross-origin isolated, so that it can use
      // shared memory. It cannot open or be opened by the rest.
      if (path.startsWith("/isolated/")) {
        headers["cross-origin-opener-policy"] = "same-origin";
        headers["cross-origin-embedder-policy"] = "credentialless";
        headers["cross-origin-resource-policy"] = "cross-origin";
      }
      // Ask the browser itself to say when a page crashes, or when it steps in
      // or warns about something. A crashed page cannot report its own crash.
      if (ext === "html") {
        headers["reporting-endpoints"] = 'default="/lab/reports"';
        headers["document-policy"] = "include-js-call-stacks-in-crash-reports";
        // Deny hardware sensors everywhere except the camera effects demo on /missing/.
        headers["permissions-policy"] = site === "main" && (path === "/missing" || path.startsWith("/missing/"))
          ? "camera=(self), microphone=(), geolocation=()"
          : "camera=(), microphone=(), geolocation=()";
        if (site !== "router") {
          headers["referrer-policy"] = "strict-origin-when-cross-origin";
        }
        // Protect top-level hub/chat/pi UIs from clickjacking while keeping dedicated
        // in-memory /chat/embed/ and /pi/embed/ routes (plus pattern demos/cards) frameable.
        if (isEmbedPage) {
          headers["content-security-policy"] = EMBED_FRAME_ANCESTORS;
        } else if (site === "main" && (path === "/hub" || path.startsWith("/hub/") || path === "/chat" || path.startsWith("/chat/") || path === "/pi" || path.startsWith("/pi/"))) {
          headers["x-frame-options"] = "DENY";
          headers["content-security-policy"] = "frame-ancestors 'none'";
        }
      }
      // The router's pages handle API keys. They may run only their own
      // scripts and may connect only to the router and the listed providers.
      if (site === "router") {
        headers["content-security-policy"] = routerCsp(path);
        const allowlist = routerConnectionAllowlist(path);
        if (allowlist) headers["connection-allowlist"] = allowlist;
        headers["referrer-policy"] = "no-referrer";
        // A site's page loads these two from the router's address, and the
        // router's service worker cannot answer for a site's page. So the
        // browser is told it may go on using its copy for a week, while it asks
        // for a new one in the background. A site visited in the last week
        // still connects when the router's address cannot be reached. The cost
        // is that after a change, a site runs the old script one more time.
        if (SITE_LOADED.includes(path)) headers["cache-control"] = "max-age=60, stale-while-revalidate=604800";
      }
      return new Response(body, { status: key === NO_PATTERN ? 404 : 200, headers });
    }
  }
  return null;
}

const PRICING_PROVIDERS = { anthropic: "anthropic", openai: "openai", gemini: "google", openrouter: "openrouter", deepseek: "deepseek" };
const PRICING_CACHE_URL = "https://pricing-cache.internal/models-dev-v2.js";
const positiveNum = (v) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);

export function compactModelsDevPricing(raw) {
  const out = { anthropic: {}, openai: {}, gemini: {}, openrouter: {}, deepseek: {} };
  if (!raw || typeof raw !== "object") return out;
  for (const [ours, theirs] of Object.entries(PRICING_PROVIDERS)) {
    const models = raw[theirs] && typeof raw[theirs] === "object" ? raw[theirs].models : null;
    if (!models || typeof models !== "object") continue;
    for (const [id, m] of Object.entries(models)) {
      if (typeof id !== "string" || !id || id.length > 120) continue;
      const c = m && typeof m === "object" ? m.cost : null;
      if (!c || typeof c !== "object") continue;
      const i = positiveNum(c.input), o = positiveNum(c.output);
      if (i === null || o === null) continue;
      const cr = positiveNum(c.cache_read), cw = positiveNum(c.cache_write);
      const entry = { i, o };
      if (cr !== null) entry.cr = cr;
      if (cw !== null) entry.cw = cw;
      if (Array.isArray(c.tiers) && c.tiers.length) {
        const tiers = [];
        for (const tier of c.tiers) {
          if (!tier || typeof tier !== "object" || tier.tier?.type !== "context") continue;
          const at = positiveNum(tier.tier.size), ti = positiveNum(tier.input), to = positiveNum(tier.output);
          if (at === null || ti === null || to === null) continue;
          const tcr = positiveNum(tier.cache_read), tcw = positiveNum(tier.cache_write);
          tiers.push({ at, i: ti, o: to, ...(tcr !== null ? { cr: tcr } : {}), ...(tcw !== null ? { cw: tcw } : {}) });
        }
        tiers.sort((a, b) => a.at - b.at);
        if (tiers.length) entry.t = tiers;
      }
      out[ours][id] = entry;
    }
  }
  return out;
}

export function renderPricingModule(compact, updatedIso = new Date().toISOString()) {
  return [
    "// Model pricing (USD per 1M tokens) compacted from https://models.dev/api.json",
    'export const PRICING_SOURCE = "models.dev";',
    `export const PRICING_UPDATED = ${JSON.stringify(String(updatedIso))};`,
    `export const PRICING = ${JSON.stringify(compact)};`,
    "",
  ].join("\n");
}

async function serveLivePricing(request, env, ctx) {
  if (typeof caches !== "undefined" && caches.default && env.DISABLE_LIVE_PRICING !== "1") {
    try {
      const cacheKey = new Request(PRICING_CACHE_URL);
      let cached = await caches.default.match(cacheKey);
      if (!cached) {
        const upstream = await fetch("https://models.dev/api.json", {
          headers: { accept: "application/json" },
          signal: AbortSignal.timeout(3500),
        });
        if (upstream.ok) {
          const compact = compactModelsDevPricing(await upstream.json());
          if (Object.keys(compact.anthropic).length > 0 && Object.keys(compact.openai).length > 0) {
            const headers = {
              "content-type": TYPES.js,
              "cache-control": "public, max-age=43200",
              "x-content-type-options": "nosniff",
              "access-control-allow-origin": "*",
              "content-security-policy": routerCsp("/pricing-data.js"),
              "referrer-policy": "no-referrer",
            };
            const toCache = new Response(renderPricingModule(compact), { status: 200, headers });
            if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(caches.default.put(cacheKey, toCache.clone()));
            else await caches.default.put(cacheKey, toCache.clone());
            cached = toCache;
          }
        }
      }
      if (cached) {
        const headers = new Headers(cached.headers);
        headers.set("cache-control", "no-cache");
        headers.set("content-security-policy", routerCsp("/pricing-data.js"));
        headers.set("x-content-type-options", "nosniff");
        headers.set("access-control-allow-origin", "*");
        headers.set("referrer-policy", "no-referrer");
        return new Response(request.method === "HEAD" ? null : cached.body, { status: 200, headers });
      }
    } catch { /* fall back to bundled pricing-data.js */ }
  }
  return (await serve(env, "router", "/pricing-data.js")) || new Response("Not found", { status: 404, headers: { "content-type": TYPES.txt } });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const site = siteFor(url.host, env);

    // The main site has one address. Its old workers.dev address sends people on,
    // so that the demo sites and the hub all agree on which origin is the hub.
    if (env.MAIN_HOST && env.DEMO_SUFFIX && url.host === PROD.main + env.DEMO_SUFFIX && (request.method === "GET" || request.method === "HEAD") && !request.headers.get("upgrade")) {
      return Response.redirect("https://" + env.MAIN_HOST + url.pathname + url.search, 302);
    }

    // /h/<hub id>: a WebSocket into one person's hub.
    if (url.pathname.startsWith("/h/")) {
      const id = url.pathname.slice(3);
      if (!/^[A-Za-z0-9_-]{16,64}$/.test(id)) return new Response("bad hub id", { status: 400 });
      if (request.headers.get("upgrade") !== "websocket") return new Response("expected websocket", { status: 426 });
      return env.HUB.get(env.HUB.idFromName(id)).fetch(request);
    }

    // A WebSocket that says back what it hears, for experiments that lend a
    // live connection to someone else.
    if (url.pathname === "/echo") {
      if (request.headers.get("upgrade") !== "websocket") return new Response("expected websocket", { status: 426 });
      const pair = new WebSocketPair();
      const server = pair[1];
      server.accept();
      let heard = 0;
      server.addEventListener("message", (event) => {
        if (++heard > 200) return server.close(1008, "that is enough");
        server.send(typeof event.data === "string" ? "the server heard: " + event.data.slice(0, 200) : event.data);
      });
      return new Response(null, { status: 101, webSocket: pair[0] });
    }

    // A WebSocket that sends a price every second, for experiments where one
    // subscription feeds many tabs. Send it "drop" and it hangs up, so the
    // other end can show how it reconnects. It hangs up by itself after a while.
    if (url.pathname === "/ticker") {
      if (request.headers.get("upgrade") !== "websocket") return new Response("expected websocket", { status: 426 });
      const pair = new WebSocketPair();
      const server = pair[1];
      server.accept();
      let n = 0;
      const stop = () => clearInterval(timer);
      const send = () => {
        const price = (4 + Math.sin(Date.now() / 9000) * 0.6 + Math.random() * 0.1).toFixed(2);
        try { server.send(JSON.stringify({ n: ++n, price })); } catch (err) { stop(); }
        if (n >= 90) { stop(); server.close(1000, "that is enough"); }
      };
      const timer = setInterval(send, 1000);
      send();
      server.addEventListener("message", (event) => { if (event.data === "drop") { stop(); server.close(1012, "dropped on request"); } });
      server.addEventListener("close", stop);
      return new Response(null, { status: 101, webSocket: pair[0] });
    }

    // /meet/<code>: two devices find each other here, swap the few messages
    // WebRTC needs, and then talk directly. Nothing else passes through.
    if (url.pathname.startsWith("/meet/")) {
      if (!env.MEET) return new Response("meeting is off", { status: 404 });
      const code = url.pathname.slice(6);
      if (!/^[a-z0-9]{6,12}$/.test(code)) return new Response("bad code", { status: 400 });
      if (request.headers.get("upgrade") !== "websocket") return new Response("expected websocket", { status: 426 });
      return env.MEET.get(env.MEET.idFromName(code)).fetch(request);
    }

    // /r/ was the AI router's list of grants, kept on this server in a Durable
    // Object. The router no longer has a server: a grant is kept in the
    // person's browser (sites/router/grants.js), and nothing is asked here.
    // The class that kept the list has been deleted, with everything it
    // stored. The address answers that it has gone.
    if (url.pathname.startsWith("/r/") && site === "router") {
      return new Response("The AI router keeps nothing on a server. What was kept here has been deleted.", { status: 410, headers: { "content-type": TYPES.txt, "cache-control": "no-store", "x-content-type-options": "nosniff" } });
    }

    // Probe endpoint for call-worker.js's CSP self-check. A browser enforcing
    // worker CSP blocks the fetch before it reaches the network; one that does
    // not gets a clean 204 so the worker immediately detects no CSP and falls back.
    if (site === "router" && url.pathname === "/csp-self-check-expected-to-be-blocked") {
      return new Response(null, { status: 204, headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" } });
    }

    // The lab's results: every browser that runs the lab reports what it saw.
    if (url.pathname === "/lab/report" || url.pathname === "/lab/reports" || url.pathname === "/lab/error" || url.pathname.startsWith("/lab/data/")) {
      if (!env.LAB) return new Response("the lab store is off", { status: 404 });
      return env.LAB.get(env.LAB.idFromName("lab")).fetch(request);
    }

    if (url.pathname === "/_sites.js") {
      const body = "export const sites = " + JSON.stringify(siteOrigins(url, env)) + ";\nexport const site = " + JSON.stringify(site) + ";\n";
      return new Response(body, { headers: { "content-type": TYPES.js, "access-control-allow-origin": "*", "cache-control": "no-cache", "x-content-type-options": "nosniff" } });
    }

    if (request.method !== "GET" && request.method !== "HEAD") return new Response("method not allowed", { status: 405 });
    // Pattern pages live at /patterns/<slug>/; redirect bare /patterns/<slug> so links without a trailing slash work.
    if (site === "main" && /^\/patterns\/[a-z0-9-]+$/.test(url.pathname) && url.pathname !== "/patterns/served") {
      return Response.redirect(url.origin + url.pathname + "/" + url.search, 301);
    }
    if (site === "router" && url.pathname === "/pricing-data.js") {
      return serveLivePricing(request, env, ctx);
    }
    return (await serve(env, site, url.pathname)) || new Response("Not found", { status: 404, headers: { "content-type": TYPES.txt } });
  },
};

// ------------------------------------------------------------------ the hub

const enc = new TextEncoder();
async function sha(text) {
  const digest = await crypto.subtle.digest("SHA-256", enc.encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function rand(bytes = 24) {
  const raw = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...raw)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
const hostOf = (origin) => { try { return new URL(origin).host; } catch { return String(origin); } };
const slug = (text) => text.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 24) || "site";
const textResult = (text, isError = false) => ({ content: [{ type: "text", text }], isError });
const STOP = new Set("a an the to of for and or me my i is it on in at with please can you some any that this want need would like".split(" "));
function tokens(text) {
  return new Set(String(text).toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1 && !STOP.has(w)).map((w) => w.replace(/(ing|s)$/, "")));
}
function guessArgs(schema, text) {
  const args = {};
  const quoted = text.match(/"([^"]+)"|'([^']+)'/);
  for (const [key, prop] of Object.entries((schema && schema.properties) || {})) {
    if (prop.enum) {
      const hit = prop.enum.find((v) => text.toLowerCase().includes(String(v).toLowerCase()));
      if (hit !== undefined) args[key] = hit;
    } else if (prop.type === "number" || prop.type === "integer") {
      const n = text.match(/\d+(\.\d+)?/);
      if (n) args[key] = Number(n[0]);
    } else if (prop.type === "string") {
      args[key] = quoted ? quoted[1] || quoted[2] : text;
    }
  }
  return args;
}
function cleanTools(tools) {
  if (!Array.isArray(tools)) return [];
  return tools.slice(0, 50).filter((t) => t && /^[A-Za-z0-9_-]{1,48}$/.test(t.name)).map((t) => ({
    name: t.name,
    description: String(t.description || "").slice(0, 500),
    inputSchema: t.inputSchema && typeof t.inputSchema === "object" ? t.inputSchema : { type: "object", properties: {} },
  }));
}

// Three kinds of socket connect here:
//   owner  the hub window or dashboard, on the hub's own origin, holding the owner key
//   site   a website, holding a token that only works from that website's origin
//   agent  the bridge beside the person's own agent
export class Hub {
  constructor(state) {
    this.state = state;
    this.storage = state.storage;
    this.pending = new Map();
    this.agentRequests = new Map(); // opaque id -> { grantId, agentId }
    this.permissions = new Map();   // perm id -> pending owner approval for session/request_permission
    this.data = null;
  }

  async load() {
    if (this.data) return this.data;
    const keys = ["known", "grants", "sessions", "log", "agent", "agentInit", "agentHello", "lines"];
    const got = await this.storage.get(keys);
    this.data = {
      known: got.get("known") || {}, grants: got.get("grants") || {}, sessions: got.get("sessions") || {},
      log: got.get("log") || [], agent: got.get("agent") || { mode: "builtin", token: null },
      agentInit: got.get("agentInit") || null, agentHello: got.get("agentHello") || null,
      lines: got.get("lines") || {},
    };
    return this.data;
  }
  save(key) { return this.storage.put(key, this.data[key]); }
  note(text) {
    this.data.log.unshift({ at: Date.now(), text });
    this.data.log.length = Math.min(this.data.log.length, 60);
    this.save("log");
  }

  async fetch(request) {
    const url = new URL(request.url);
    const role = url.searchParams.get("role");
    const token = url.searchParams.get("token") || "";
    const origin = request.headers.get("origin") || "";
    const d = await this.load();
    const meta = { role, id: rand(6) };
    const refuse = (why) => new Response(why, { status: 403 });
    if (role === "owner") {
      // Only pages on the hub's own origin can be the owner. The first key
      // presented claims the hub; after that only that key opens it.
      if (origin !== url.origin) return refuse("wrong origin");
      const have = await this.storage.get("owner");
      const mine = await sha(token);
      if (!have) { if (token.length < 20) return refuse("weak key"); await this.storage.put("owner", mine); }
      else if (have !== mine) return refuse("wrong key");
    } else if (role === "site") {
      // The browser sets Origin on the handshake. A page cannot fake it, so a
      // token stolen from one site is no use on another.
      const bound = await this.storage.get("site:" + (await sha(token)));
      if (!bound || bound !== origin) return refuse("unknown site");
      meta.origin = origin;
    } else if (role === "agent") {
      if (!d.agent.token || d.agent.token !== token) return refuse("unknown agent");
      for (const old of this.state.getWebSockets("agent")) old.close(4000, "replaced by a newer bridge");
    } else {
      return new Response("bad role", { status: 400 });
    }
    const pair = new WebSocketPair();
    this.state.acceptWebSocket(pair[1], [role, meta.id]);
    pair[1].serializeAttachment(meta);
    if (role === "agent") pair[1].send(JSON.stringify({ ch: "ctl", peer: "hub", present: true }));
    if (role === "owner") pair[1].send(JSON.stringify(this.snapshot()));
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  // ---- who is here

  siteSockets(origin) {
    return this.state.getWebSockets("site").filter((ws) => { const m = ws.deserializeAttachment(); return m && m.origin === origin; });
  }
  serviceSocket(origin) {
    return this.state.getWebSockets("site").find((ws) => { const m = ws.deserializeAttachment(); return ws !== this.leaving && m && m.origin === origin && m.registered; });
  }
  agentSocket() { return this.state.getWebSockets("agent").find((s) => s.readyState === 1 && s !== this.leaving) || null; }
  liveServices() {
    const out = [];
    for (const [origin, k] of Object.entries(this.data.known)) if (this.serviceSocket(origin)) out.push({ origin, ...k });
    return out;
  }
  allTools() {
    const out = [];
    for (const service of this.liveServices()) for (const tool of service.tools) out.push({ service, tool, name: (slug(service.name) + "__" + tool.name).slice(0, 64) });
    return out;
  }

  snapshot() {
    const d = this.data;
    return {
      t: "state",
      services: Object.entries(d.known).map(([origin, k]) => ({ origin, ...k, live: !!this.serviceSocket(origin) })).sort((a, b) => Number(b.live) - Number(a.live)),
      grants: Object.values(d.grants),
      agent: { mode: d.agent.mode, room: d.agent.token, present: !!this.agentSocket(), info: d.agentInit, cwd: d.agentHello ? d.agentHello.cwd : null },
      permissions: [...this.permissions.values()].map(({ id, client, toolCall, options, at }) => ({ id, client, toolCall, options, at })),
      log: d.log,
    };
  }
  cancelPendingFor(match) {
    const agent = this.agentSocket();
    for (const [id, p] of [...this.permissions]) {
      if (!match(p)) continue;
      this.permissions.delete(id);
      if (agent) try { agent.send(JSON.stringify({ ch: "acp", msg: { jsonrpc: "2.0", id: p.agentId, result: { outcome: { outcome: "cancelled" } } } })); } catch {}
    }
    for (const [id, r] of [...this.agentRequests]) {
      if (!match(r)) continue;
      this.agentRequests.delete(id);
      if (agent) try { agent.send(JSON.stringify({ ch: "acp", msg: { jsonrpc: "2.0", id: r.agentId, error: { code: -32001, message: "Access revoked" } } })); } catch {}
    }
  }
  broadcast() {
    const state = JSON.stringify(this.snapshot());
    for (const ws of this.state.getWebSockets("owner")) ws.send(state);
  }
  toolsChanged() {
    for (const grant of Object.values(this.data.grants)) {
      if (grant.kind !== "registry") continue;
      for (const ws of this.siteSockets(grant.client)) ws.send(JSON.stringify({ t: "rpc", grant: grant.id, msg: { jsonrpc: "2.0", method: "notifications/tools/list_changed" } }));
    }
    this.broadcast();
  }

  // ---- messages

  async webSocketMessage(ws, raw) {
    await this.load();
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    const meta = ws.deserializeAttachment();
    if (meta.role === "owner") return this.fromOwner(ws, msg);
    if (meta.role === "site") return this.fromSite(ws, meta, msg);
    if (meta.role === "agent") return this.fromAgent(ws, msg);
  }

  async webSocketClose(ws) {
    await this.load();
    const meta = ws.deserializeAttachment() || {};
    this.leaving = ws;
    try {
      try { ws.close(); } catch {}
      if (meta.role === "site" && meta.registered) {
        const still = this.state.getWebSockets("site").some((s) => s !== ws && (s.deserializeAttachment() || {}).origin === meta.origin && (s.deserializeAttachment() || {}).registered);
        if (!still) { this.note((this.data.known[meta.origin] || {}).name + " disconnected"); this.toolsChanged(); }
      }
      if (meta.role === "agent" && !this.state.getWebSockets("agent").some((s) => s !== ws)) {
        this.data.agentInit = null; this.data.agentHello = null;
        this.permissions.clear(); this.agentRequests.clear();
        this.save("agentInit"); this.save("agentHello");
        this.note("Your agent disconnected");
        this.broadcast();
      }
    } finally {
      if (this.leaving === ws) this.leaving = null;
    }
  }
  webSocketError(ws) { return this.webSocketClose(ws); }

  async fromOwner(ws, msg) {
    const d = this.data;
    const reply = (extra) => ws.send(JSON.stringify({ t: "granted", reqId: msg.reqId, ...extra }));
    const grant = (g) => { g.id = rand(9); g.at = Date.now(); d.grants[g.id] = g; this.save("grants"); return g; };
    switch (msg.t) {
      case "mint": {
        // A token for one site. It only works when the browser says the
        // connection really comes from that origin.
        const token = rand(24);
        await this.storage.put("site:" + (await sha(token)), msg.origin);
        return reply({ ok: true, token });
      }
      case "intro":
        // The tool's site is already open in a tab. Introduce the two tabs
        // so they can open a WebRTC channel between themselves: we carry the
        // handshake, and after that the calls do not come here.
        if (msg.rtc) {
          if (!this.serviceSocket(msg.service)) return reply({ ok: false });
          const now = Date.now();
          for (const [id, l] of Object.entries(d.lines)) if (now - l.at > 120000) delete d.lines[id];
          const line = rand(12);
          d.lines[line] = { client: msg.client, service: msg.service, tool: String(msg.tool), at: now };
          this.save("lines");
          this.serviceSocket(msg.service).send(JSON.stringify({ t: "line", line, tool: String(msg.tool), peer: msg.client }));
          this.note(hostOf(msg.client) + " was introduced to " + msg.tool + " in the open " + ((d.known[msg.service] || {}).name || hostOf(msg.service)) + " tab");
          reply({ ok: true, line });
          return this.broadcast();
        }
        // The picker made an introduction on the person's machine. The call
        // itself never comes here. We only write down that it happened.
        this.note(hostOf(msg.client) + " was introduced to " + msg.tool + " on " + ((d.known[msg.service] || {}).name || hostOf(msg.service)));
        return this.broadcast();
      case "grant-registry": {
        const g = grant({ kind: "registry", client: msg.client });
        this.note(hostOf(msg.client) + " was given the tool registry");
        reply({ ok: true, grantId: g.id });
        return this.broadcast();
      }
      case "grant-agent": {
        const g = grant({ kind: "agent", client: msg.client });
        this.note(hostOf(msg.client) + " was connected to your agent");
        reply({ ok: true, grantId: g.id });
        return this.broadcast();
      }
      case "revoke": {
        const g = d.grants[msg.grantId];
        if (!g) return;
        delete d.grants[msg.grantId];
        this.save("grants");
        this.cancelPendingFor((p) => p.grantId === g.id);
        for (const site of this.siteSockets(g.client)) site.send(JSON.stringify({ t: "revoked", grant: g.id }));
        this.note("Access for " + hostOf(g.client) + " was revoked");
        return this.broadcast();
      }
      case "forget": {
        const name = (d.known[msg.origin] || {}).name || hostOf(msg.origin);
        delete d.known[msg.origin];
        this.save("known");
        // Forgetting means the site cannot come back by itself. Its tokens stop
        // working, anything it was given is taken away, and it is told so,
        // rather than left to find out by being refused.
        const tokens = await this.storage.list({ prefix: "site:" });
        const dead = [...tokens].filter((entry) => entry[1] === msg.origin).map((entry) => entry[0]);
        if (dead.length) await this.storage.delete(dead);
        const deadGrants = new Set();
        for (const g of Object.values(d.grants)) if (g.client === msg.origin) { deadGrants.add(g.id); delete d.grants[g.id]; }
        this.save("grants");
        if (deadGrants.size) this.cancelPendingFor((p) => deadGrants.has(p.grantId));
        for (const id of Object.keys(d.lines)) if (d.lines[id].client === msg.origin || d.lines[id].service === msg.origin) delete d.lines[id];
        this.save("lines");
        for (const site of this.siteSockets(msg.origin)) {
          try { site.send(JSON.stringify({ t: "forgotten" })); } catch (err) {}
          site.close(4001, "forgotten");
        }
        this.note(name + " was forgotten. It has to be added again to come back.");
        return this.toolsChanged();
      }
      case "permission": {
        const p = this.permissions.get(msg.id);
        if (!p) return;
        this.permissions.delete(msg.id);
        const agent = this.agentSocket();
        const chosen = typeof msg.optionId === "string" ? p.options.find((o) => o.optionId === msg.optionId) : null;
        const outcome = chosen ? { outcome: "selected", optionId: chosen.optionId } : { outcome: "cancelled" };
        if (agent) agent.send(JSON.stringify({ ch: "acp", msg: { jsonrpc: "2.0", id: p.agentId, result: { outcome } } }));
        this.note((chosen ? `Allowed (${chosen.name || chosen.optionId})` : "Denied") + " agent action for " + hostOf(p.client));
        return this.broadcast();
      }
      case "agent-config": {
        d.agent = { mode: msg.mode, token: msg.fresh || !d.agent.token ? rand(24) : d.agent.token };
        this.save("agent");
        if (msg.fresh || msg.mode !== "relay") for (const a of this.state.getWebSockets("agent")) a.close(4002, "agent setting changed");
        this.note(msg.mode === "relay" ? "Agent set to your own agent" : "Agent set to the built-in demo agent");
        return this.broadcast();
      }
    }
  }

  async fromSite(ws, meta, msg) {
    const d = this.data;
    if (msg.t === "register") {
      d.known[meta.origin] = {
        name: String(msg.name || meta.origin).slice(0, 80),
        description: String(msg.description || "").slice(0, 300),
        url: String(msg.url || "").startsWith(meta.origin + "/") ? msg.url : meta.origin + "/",
        tools: cleanTools(msg.tools),
        lastSeen: Date.now(),
      };
      this.save("known");
      meta.registered = true;
      ws.serializeAttachment(meta);
      this.note(d.known[meta.origin].name + " connected with " + d.known[meta.origin].tools.length + " tools");
      ws.send(JSON.stringify({ t: "registered" }));
      return this.toolsChanged();
    }
    if (msg.t === "result") {
      const done = this.pending.get(msg.id);
      if (done) { this.pending.delete(msg.id); done(msg.result); }
      return;
    }
    if (msg.t === "signal") {
      // WebRTC handshake for a line the person made in the picker. Only the
      // two origins on that line can use it, and only to reach each other.
      const l = d.lines[msg.line];
      if (!l || Date.now() - l.at > 120000) return;
      const frame = JSON.stringify({ t: "signal", line: msg.line, data: msg.data });
      if (meta.origin === l.client) { const to = this.serviceSocket(l.service); if (to) to.send(frame); }
      else if (meta.origin === l.service) for (const to of this.siteSockets(l.client)) to.send(frame);
      return;
    }
    if (msg.t !== "rpc") return;
    const grant = d.grants[msg.grant];
    const send = (out) => ws.send(JSON.stringify({ t: "rpc", grant: msg.grant, msg: { jsonrpc: "2.0", ...out } }));
    const m = msg.msg || {};
    if (!grant || grant.client !== meta.origin) {
      if (m.id !== undefined && m.method) send({ id: m.id, error: { code: -32001, message: "This access was revoked." } });
      return ws.send(JSON.stringify({ t: "revoked", grant: msg.grant }));
    }
    if (grant.kind === "registry") {
      const out = await this.mcp(m, meta.origin);
      return out && send(out);
    }
    if (grant.kind === "agent") return this.acp(ws, meta, grant, m, send);
  }

  callService(origin, name, args, peer) {
    const ws = this.serviceSocket(origin);
    if (!ws) return Promise.resolve(textResult("That site is not open right now.", true));
    return new Promise((resolve) => {
      const id = rand(9);
      const timer = setTimeout(() => { this.pending.delete(id); resolve(textResult("The site did not answer in time.", true)); }, 30000);
      this.pending.set(id, (result) => { clearTimeout(timer); resolve(result); });
      ws.send(JSON.stringify({ t: "call", id, name, args, peer }));
    });
  }

  // The registry, as MCP. Used by sites that were granted it, and by the agent.
  async mcp(msg, peer) {
    if (!msg || !msg.method || msg.id === undefined) return null;
    const ok = (result) => ({ jsonrpc: "2.0", id: msg.id, result });
    if (msg.method === "initialize") {
      return ok({
        protocolVersion: (msg.params && msg.params.protocolVersion) || "2025-06-18",
        capabilities: { tools: { listChanged: true } },
        serverInfo: { name: "port-authority", version: "0.2.0" },
        instructions: "Tools offered by the websites this person has connected to their hub. Each call runs inside that website's open tab.",
      });
    }
    if (msg.method === "ping") return ok({});
    if (msg.method === "tools/list") {
      return ok({ tools: this.allTools().map(({ name, tool, service }) => ({ name, description: tool.description + " (from " + service.name + ", " + hostOf(service.origin) + ")", inputSchema: tool.inputSchema })) });
    }
    if (msg.method === "tools/call") {
      const match = this.allTools().find((t) => t.name === (msg.params && msg.params.name));
      if (!match) return ok(textResult("No tool called " + (msg.params && msg.params.name), true));
      this.note((peer === "agent" ? "Your agent" : hostOf(peer)) + " called " + match.tool.name + " on " + match.service.name);
      this.broadcast();
      return ok(await this.callService(match.service.origin, match.tool.name, msg.params.arguments || {}, peer));
    }
    return { jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "Method not found" } };
  }

  // ---- the agent, as ACP. The hub stays in the middle on purpose: a website
  // must not choose the agent's folder or hand it servers, and one site must
  // not see another site's session.
  async acp(ws, meta, grant, m, send) {
    const d = this.data;
    const own = (sessionId) => d.sessions[sessionId] === grant.id;
    if (d.agent.mode !== "relay") return this.builtin(grant, m, send, own);
    const agent = this.agentSocket();
    const toAgent = (out) => agent.send(JSON.stringify({ ch: "acp", msg: { jsonrpc: "2.0", ...out } }));
    if (m.method === undefined) {
      // The site is answering something the agent asked, bound to this exact grant.
      const req = typeof m.id === "string" ? this.agentRequests.get(m.id) : null;
      if (agent && req && req.grantId === grant.id) {
        this.agentRequests.delete(m.id);
        toAgent({ ...m, id: req.agentId });
      }
      return;
    }
    const fail = (message) => m.id !== undefined && send({ id: m.id, error: { code: -32000, message } });
    if (!agent || !d.agentInit) return fail("Your agent is not connected. Start the bridge on your machine.");
    const tag = (kind) => [kind, meta.id, grant.id, JSON.stringify(m.id)].join("|");
    if (m.method === "initialize") return send({ id: m.id, result: d.agentInit });
    if (m.method === "session/new") {
      const hello = d.agentHello || {};
      const caps = (d.agentInit.agentCapabilities || {}).mcpCapabilities || {};
      const server = hello.mcp ? (caps.http && hello.mcp.http ? hello.mcp.http : hello.mcp.stdio) : null;
      return toAgent({ id: tag("n"), method: "session/new", params: { cwd: hello.cwd || "/", mcpServers: server ? [server] : [] } });
    }
    if (m.method === "session/prompt") {
      if (!own(m.params && m.params.sessionId)) return fail("Unknown session");
      return toAgent({ id: tag("p"), method: "session/prompt", params: { sessionId: m.params.sessionId, prompt: m.params.prompt } });
    }
    if (m.method === "session/cancel") {
      if (own(m.params && m.params.sessionId)) toAgent({ method: "session/cancel", params: { sessionId: m.params.sessionId } });
      return;
    }
    return fail("Method not found");
  }

  async fromAgent(ws, frame) {
    const d = this.data;
    if (frame.ch === "ctl" && frame.hello) {
      d.agentHello = frame.hello;
      this.save("agentHello");
      this.note("Your agent bridge connected (" + (frame.hello.agent || "agent") + ")");
      ws.send(JSON.stringify({ ch: "acp", msg: { jsonrpc: "2.0", id: "init", method: "initialize", params: {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: { name: "port-authority", title: "Port Authority hub", version: "0.2.0" },
      } } }));
      return this.broadcast();
    }
    if (frame.ch === "mcp") {
      const out = await this.mcp(frame.msg, "agent");
      if (out) ws.send(JSON.stringify({ ch: "mcp", msg: out }));
      return;
    }
    const m = frame.msg;
    if (frame.ch !== "acp" || !m) return;
    const toSite = (grantId, id, out) => {
      const target = id ? this.state.getWebSockets(id) : this.siteSockets((d.grants[grantId] || {}).client);
      for (const site of target) site.send(JSON.stringify({ t: "rpc", grant: grantId, msg: { jsonrpc: "2.0", ...out } }));
    };
    if (m.method === undefined) {
      if (m.id === "init") {
        if (m.result) { d.agentInit = m.result; this.save("agentInit"); this.broadcast(); }
        return;
      }
      const parts = String(m.id).split("|");
      const kind = parts[0], socketId = parts[1], grantId = parts[2];
      let original;
      try { original = JSON.parse(parts.slice(3).join("|") || "null"); } catch { return; }
      if (kind === "n" && m.result && m.result.sessionId && d.grants[grantId]) { d.sessions[m.result.sessionId] = grantId; this.save("sessions"); }
      return toSite(grantId, socketId, m.error ? { id: original, error: m.error } : { id: original, result: m.result });
    }
    // An update, or a question, from the agent about one session.
    const grantId = d.sessions[m.params && m.params.sessionId];
    if (!grantId || !d.grants[grantId]) {
      if (m.id !== undefined) ws.send(JSON.stringify({ ch: "acp", msg: { jsonrpc: "2.0", id: m.id, error: { code: -32602, message: "Unknown session" } } }));
      return;
    }
    // Permission prompts for the local agent are decided by the person in their
    // hub, never by the website that sent the prompt.
    if (m.method === "session/request_permission" && m.id !== undefined) {
      const owners = this.state.getWebSockets("owner").filter((s) => s.readyState === 1 && s !== this.leaving);
      if (!owners.length) {
        this.note("Denied an agent permission request for " + hostOf(d.grants[grantId].client) + " (open your hub to approve agent actions)");
        ws.send(JSON.stringify({ ch: "acp", msg: { jsonrpc: "2.0", id: m.id, result: { outcome: { outcome: "cancelled" } } } }));
        return;
      }
      const id = rand(9);
      const options = Array.isArray(m.params && m.params.options) ? m.params.options.slice(0, 12).map((o) => ({
        optionId: String((o && o.optionId) || ""), name: String((o && (o.name || o.optionId)) || "").slice(0, 80), kind: String((o && o.kind) || "").slice(0, 32),
      })).filter((o) => o.optionId) : [];
      const tc = m.params && m.params.toolCall && typeof m.params.toolCall === "object" ? {
        title: String(m.params.toolCall.title || "").slice(0, 200), kind: String(m.params.toolCall.kind || "").slice(0, 40),
      } : null;
      this.permissions.set(id, { id, agentId: m.id, grantId, client: d.grants[grantId].client, sessionId: m.params && m.params.sessionId, toolCall: tc, options, at: Date.now() });
      this.note("Your agent asked permission" + (tc && tc.title ? ` (${tc.title})` : "") + " while answering " + hostOf(d.grants[grantId].client));
      return this.broadcast();
    }
    if (m.id === undefined) return toSite(grantId, null, m);
    const reqId = "a|" + rand(12);
    this.agentRequests.set(reqId, { grantId, agentId: m.id });
    toSite(grantId, null, { ...m, id: reqId });
  }

  // The built-in agent has no language model. It matches words in the prompt
  // against the registry and calls the best tool, so the whole path can be
  // seen working before a real agent is connected.
  async builtin(grant, m, send, own) {
    const d = this.data;
    if (m.method === "initialize") {
      return send({ id: m.id, result: {
        protocolVersion: 1,
        agentCapabilities: { loadSession: false, promptCapabilities: { image: false, audio: false, embeddedContext: false } },
        agentInfo: { name: "port-authority-demo", title: "Built-in demo agent", version: "0.2.0" },
        authMethods: [],
      } });
    }
    if (m.method === "session/new") {
      const sessionId = "demo-" + rand(9);
      d.sessions[sessionId] = grant.id;
      this.save("sessions");
      return send({ id: m.id, result: { sessionId } });
    }
    if (m.method !== "session/prompt") return m.id !== undefined && send({ id: m.id, error: { code: -32601, message: "Method not found" } });
    const sessionId = m.params && m.params.sessionId;
    if (!own(sessionId)) return send({ id: m.id, error: { code: -32602, message: "Unknown session" } });
    const text = ((m.params && m.params.prompt) || []).filter((p) => p.type === "text").map((p) => p.text).join(" ");
    const update = (u) => send({ method: "session/update", params: { sessionId, update: u } });
    const say = (t) => update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: t } });
    const done = () => send({ id: m.id, result: { stopReason: "end_turn" } });
    const tools = this.allTools();
    if (!tools.length) { say("I am the built-in demo agent, and no site is offering tools to your hub right now. Open the florist or the library, then ask again."); return done(); }
    const words = tokens(text);
    const scored = tools.map((t) => {
      const have = tokens(t.tool.name + " " + t.tool.description + " " + t.service.name);
      let score = 0; for (const w of words) if (have.has(w)) score++;
      return { ...t, score };
    }).sort((a, b) => b.score - a.score);
    const best = scored[0];
    if (!best.score) { say("I am the built-in demo agent. I match words, I do not think. Nothing in the registry matched that. I can reach: " + tools.map((t) => t.tool.name).join(", ") + "."); return done(); }
    const args = guessArgs(best.tool.inputSchema, text);
    const toolCallId = "call-" + rand(6);
    say("That sounds like " + best.tool.name + " on " + best.service.name + ". Calling it in their tab.\n\n");
    update({ sessionUpdate: "tool_call", toolCallId, title: best.service.name + ": " + best.tool.name, kind: "other", status: "in_progress", rawInput: args });
    this.note("The demo agent called " + best.tool.name + " on " + best.service.name + " for " + hostOf(grant.client));
    this.broadcast();
    const result = await this.callService(best.service.origin, best.tool.name, args, "agent");
    const out = (result.content || []).filter((c) => c.type === "text").map((c) => c.text).join("\n");
    update({ sessionUpdate: "tool_call_update", toolCallId, status: result.isError ? "failed" : "completed", content: [{ type: "content", content: { type: "text", text: out } }] });
    say(result.isError ? "It failed: " + out : "Done. " + best.service.name + " answered:\n" + out);
    return done();
  }
}

// ------------------------------------------------------------------ the lab

const OUTCOMES = ["works", "arrives-broken", "unreadable", "refused", "no-answer", "cannot-make", "no-destination"];
const str = (value, max) => String(value === undefined || value === null ? "" : value).slice(0, max);
const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { "content-type": TYPES.json, "cache-control": "no-store", "access-control-allow-origin": "*", "x-content-type-options": "nosniff" } });

// One store for every report. A report is what one browser saw when it ran
// the lab: its name and version, the outcome of every test, and any errors.
// No address and no identifier is kept.
export class Lab {
  constructor(state) {
    this.sql = state.storage.sql;
    this.sql.exec("CREATE TABLE IF NOT EXISTS errors (at INTEGER, page TEXT, place TEXT, message TEXT, browser TEXT, version TEXT, ua TEXT)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS reports (id TEXT PRIMARY KEY, at INTEGER, browser TEXT, version TEXT, major TEXT, platform TEXT, mobile INTEGER, isolated INTEGER, ua TEXT, lab INTEGER, errors TEXT, died TEXT, cells TEXT)");
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/lab/report" && request.method === "POST") return this.add(request);
    if (url.pathname === "/lab/error" && request.method === "POST") {
      const text = await request.text();
      if (text.length > 4000) return json({ error: "too large" }, 413);
      let e; try { e = JSON.parse(text); } catch { return json({ error: "not JSON" }, 400); }
      this.sql.exec("INSERT INTO errors (at, page, place, message, browser, version, ua) VALUES (?, ?, ?, ?, ?, ?, ?)", Date.now(), str(e.page, 120), str(e.where, 60), str(e.message, 300), str(e.browser, 40), str(e.version, 40), str(e.ua, 300));
      this.sql.exec("DELETE FROM errors WHERE at NOT IN (SELECT at FROM errors ORDER BY at DESC LIMIT 1000)");
      return json({ ok: true });
    }
    // What the browser's Reporting API sends: crashes, interventions and
    // deprecations. Kept with the errors, with the same few fields.
    if (url.pathname === "/lab/reports" && request.method === "POST") {
      const text = await request.text();
      if (text.length > 40000) return json({ error: "too large" }, 413);
      let list; try { list = JSON.parse(text); } catch { return json({ error: "not JSON" }, 400); }
      for (const r of (Array.isArray(list) ? list : [list]).slice(0, 10)) {
        if (!r || typeof r !== "object") continue;
        const b = r.body && typeof r.body === "object" ? r.body : {};
        let page = ""; try { const u = new URL(r.url); page = u.host === url.host ? u.pathname : u.host + u.pathname; } catch {}
        const where = b.sourceFile ? " at " + String(b.sourceFile).split("/").pop() + ":" + (b.lineNumber || 0) : "";
        const stack = b.stack ? " | " + String(b.stack).replace(/\s+/g, " ") : "";
        const message = r.type === "crash" ? "the page crashed" + (b.reason ? " (" + b.reason + ")" : "") + stack : (b.message || b.id || b.reason || JSON.stringify(b)) + where;
        const ua = str(r.user_agent, 300);
        const m = ua.match(/(Edg|OPR|Firefox|Chrome|Version)\/([\d.]+)/) || [];
        const browser = { Edg: "Microsoft Edge", OPR: "Opera", Firefox: "Firefox", Chrome: "Chrome", Version: "Safari" }[m[1]] || "";
        this.sql.exec("INSERT INTO errors (at, page, place, message, browser, version, ua) VALUES (?, ?, ?, ?, ?, ?, ?)", Date.now(), str(page, 120), str("browser report: " + r.type, 60), str(message, 300), browser, str(m[2], 40), ua);
      }
      this.sql.exec("DELETE FROM errors WHERE at NOT IN (SELECT at FROM errors ORDER BY at DESC LIMIT 1000)");
      return json({ ok: true });
    }
    if (request.method !== "GET") return json({ error: "method not allowed" }, 405);
    if (url.pathname === "/lab/data/errors") return json(this.sql.exec("SELECT at, page, place, message, browser, version, ua FROM errors ORDER BY at DESC LIMIT 200").toArray());
    if (url.pathname === "/lab/data/summary") return json(this.summary());
    if (url.pathname === "/lab/data/reports") {
      const rows = this.sql.exec("SELECT id, at, browser, version, platform, mobile, isolated, lab, errors, died FROM reports ORDER BY at DESC LIMIT 200").toArray();
      return json(rows.map((r) => ({ ...r, errors: JSON.parse(r.errors).length, died: JSON.parse(r.died) })));
    }
    if (url.pathname.startsWith("/lab/data/report/")) {
      const row = this.sql.exec("SELECT * FROM reports WHERE id = ?", url.pathname.slice(17)).toArray()[0];
      if (!row) return json({ error: "no such report" }, 404);
      return json({ ...row, errors: JSON.parse(row.errors), died: JSON.parse(row.died), cells: JSON.parse(row.cells) });
    }
    return json({ error: "not found" }, 404);
  }

  async add(request) {
    const text = await request.text();
    if (text.length > 400000) return json({ error: "too large" }, 413);
    let body;
    try { body = JSON.parse(text); } catch { return json({ error: "not JSON" }, 400); }
    const env = body.env || {};
    if (!Array.isArray(body.cells) || body.cells.length > 4000) return json({ error: "bad cells" }, 400);
    const cells = [];
    for (const cell of body.cells) {
      if (!Array.isArray(cell) || !OUTCOMES.includes(cell[2])) return json({ error: "bad cell" }, 400);
      cells.push([str(cell[0], 60), str(cell[1], 40), cell[2], str(cell[3], 160)]);
    }
    const errors = (Array.isArray(body.errors) ? body.errors : []).slice(0, 40).map((e) => ({ where: str(e && e.where, 40), message: str(e && e.message, 300) }));
    const died = body.died && typeof body.died === "object" ? { kind: str(body.died.kind, 60), dest: str(body.died.dest, 40) } : null;
    const id = rand(9);
    const version = str(env.version, 40);
    this.sql.exec(
      "INSERT INTO reports (id, at, browser, version, major, platform, mobile, isolated, ua, lab, errors, died, cells) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      id, Date.now(), str(env.browser, 40) || "Unknown", version, version.split(".")[0], str(env.platform, 40), env.mobile ? 1 : 0, env.isolated ? 1 : 0,
      str(env.ua, 300), Number(env.lab) || 0, JSON.stringify(errors), JSON.stringify(died), JSON.stringify(cells)
    );
    // Keep the newest two thousand.
    this.sql.exec("DELETE FROM reports WHERE id NOT IN (SELECT id FROM reports ORDER BY at DESC LIMIT 2000)");
    return json({ id });
  }

  // For each browser and major version: how many reports, and for every test,
  // how many of them saw each outcome.
  summary() {
    const groups = new Map();
    const rows = this.sql.exec("SELECT at, browser, major, platform, isolated, errors, died, cells FROM reports ORDER BY at DESC LIMIT 600").toArray();
    for (const row of rows) {
      const key = [row.browser, row.major, row.platform, row.isolated ? "isolated" : "plain"].join("|");
      let g = groups.get(key);
      if (!g) groups.set(key, g = { key, browser: row.browser, major: row.major, platform: row.platform, isolated: !!row.isolated, reports: 0, last: row.at, errors: 0, died: 0, cells: {} });
      g.reports++;
      g.errors += JSON.parse(row.errors).length;
      if (JSON.parse(row.died)) g.died++;
      for (const [kind, dest, outcome] of JSON.parse(row.cells)) {
        const k = g.cells[kind] || (g.cells[kind] = {});
        const d = k[dest] || (k[dest] = {});
        d[outcome] = (d[outcome] || 0) + 1;
      }
    }
    return { total: rows.length, groups: [...groups.values()].sort((a, b) => b.last - a.last) };
  }
}

// ------------------------------------------------------------------ meeting

// One per pairing code. It holds at most a host and a guest, tells them when
// both are present, and passes each one's messages to the other. It keeps
// nothing, and once the two are connected directly it carries nothing.
export class Meet {
  constructor(state) { this.state = state; }

  async fetch(request) {
    const role = new URL(request.url).searchParams.get("role") === "host" ? "host" : "guest";
    const other = role === "host" ? "guest" : "host";
    for (const old of this.state.getWebSockets(role)) { try { old.close(1000, "replaced"); } catch (err) {} }
    const pair = new WebSocketPair();
    this.state.acceptWebSocket(pair[1], [role]);
    pair[1].serializeAttachment({ role, n: 0 });
    const others = this.state.getWebSockets(other).filter((ws) => ws.readyState === 1);
    if (others.length) for (const ws of [pair[1], ...others]) ws.send(JSON.stringify({ t: "both" }));
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  webSocketMessage(ws, text) {
    if (typeof text !== "string" || text.length > 8000) return;
    const mine = ws.deserializeAttachment();
    if (++mine.n > 300) return ws.close(1008, "that is enough");
    ws.serializeAttachment(mine);
    for (const peer of this.state.getWebSockets(mine.role === "host" ? "guest" : "host")) if (peer.readyState === 1) peer.send(text);
  }

  webSocketClose(ws) { try { ws.close(1000); } catch (err) {} }
}
