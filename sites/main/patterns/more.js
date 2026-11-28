// Further out: patterns for functions, zero-copy transfers, tear-off windows,
// tab-backed Service Worker previews, and surviving reloads.
import { waitActive } from "/wire.js";

const pageBox = (stage, title = "This page", extra = "") => {
  const box = stage.box("page", { html: `<div class="here"><div class="box-title">${title}</div>${extra}<ul class="log" role="log" aria-live="polite"></ul></div>` });
  const ul = box.node.querySelector("ul");
  const say = (text) => { const li = document.createElement("li"); li.textContent = text; ul.prepend(li); while (ul.children.length > 6) ul.lastChild.remove(); };
  return { say, node: box.node };
};

export const more = [
  {
    id: "functions",
    title: "Pass a function to another origin",
    blurb: "You can't structured-clone a function, but a <code>MessagePort</code> can stand in for one. Wrap the function in a channel, transfer the other end, and the receiver gets something it can call — and you can pass callback arguments the same way. Close your end and the function stops working for them. This is how <a href=\"/comlink/\">Comlink</a> works underneath.",
    code: `const lend = (fn) => {
  const { port1, port2 } = new MessageChannel();
  port1.onmessage = (e) => { if (Array.isArray(e.data)) fn(...e.data); };
  return { port: port2, revoke: () => port1.close() };   <span class="c">// send port, keep revoke</span>
};
const borrow = (port) => (...args) => port.postMessage(args);`,
    async setup(stage, ui) {
      const { say } = pageBox(stage, "This page owns onTick()");
      await stage.frame("worker", {
        title: "Countdown on another origin", color: "teal",
        script: () => {
          let onTick = null, timer = null;
          log("waiting for a function handle");
          on("lend", (_, [port]) => {
            onTick = (...args) => { port.postMessage(args); tell("pulse", { cable: "fn", packet: { color: "teal", label: `tick(${args[0]})`, duration: 480 } }); };
            log("I was lent a function");
          });
          on("start", (data) => {
            if (!onTick) return log("no function lent yet");
            clearInterval(timer);
            let n = data.from;
            const step = () => {
              log(`calling onTick(${n})`);
              onTick(n, n === 0 ? "lift off" : "counting");
              if (n-- === 0) clearInterval(timer);
            };
            step();
            timer = setInterval(step, 700);
          });
        },
      });
      let lent = null, alive = true;
      stage.cleanup(() => { alive = false; lent?.close(); });
      let startBtn, takeBtn;
      ui.button("Lend onTick()", async (btn) => {
        btn.disabled = true;
        const onTick = (n, word) => say(`onTick(${n}, "${word}") ran here`);
        const { port1, port2 } = new MessageChannel();
        port1.onmessage = (e) => { if (Array.isArray(e.data)) onTick(...e.data); };
        lent = port1;
        say("wrapped onTick() in a channel and transferred its port");
        await stage.transfer("page", "worker", { color: "teal", label: "fn port", duration: 640 });
        if (!alive) return;
        stage.post("worker", { cmd: "lend" }, [port2]);
        stage.cable("fn", "page", "worker", "teal", "onTick()");
        startBtn.disabled = takeBtn.disabled = false;
      }, false, true);
      startBtn = ui.button("Start the countdown", (btn) => {
        btn.disabled = true;
        stage.post("worker", { cmd: "start", from: 6 });
        say("told the other origin to begin counting down");
      }, true);
      takeBtn = ui.button("Take the function back", (btn) => {
        lent?.close(); lent = null;
        stage.cut("fn");
        btn.disabled = true;
        say("closed the port — their calls now go nowhere");
      }, true);
    },
  },
  {
    id: "zerocopy",
    noAutoplay: true,
    title: "Move 64 MB between origins without copying it",
    blurb: "Post an <code>ArrayBuffer</code> and it gets structured-cloned. Put it in the transfer list and ownership changes hands: the sender's buffer drops to zero bytes, avoiding the JavaScript copy (moving bytes between two separate site processes still involves an IPC copy under the hood, whereas between a page and its own worker it's a true pointer move). Each button sends 64 MB to another origin and back and times the round trip.",
    code: `port.postMessage(buffer);            <span class="c">// structured clone: a copy each way</span>
port.postMessage(buffer, [buffer]);  <span class="c">// transfer: buffer.byteLength is now 0</span>`,
    async setup(stage, ui) {
      const { say } = pageBox(stage);
      await stage.frame("far", {
        title: "Another origin", color: "yellow",
        script: () => {
          log("waiting — no channel yet");
          on("port", (_, [port]) => {
            log("holding a channel to this page");
            port.onmessage = ({ data }) => {
              log(`received ${data.buffer.byteLength / 2 ** 20} MB, sending it back`);
              send(port, "line", { buffer: data.buffer }, data.transfer ? [data.buffer] : [], { color: data.transfer ? "yellow" : "red", label: data.transfer ? "64 MB (move)" : "64 MB (copy)", duration: 650 });
            };
          });
        },
      });
      let port = null, busy = false, alive = true;
      stage.cleanup(() => { alive = false; port?.close(); });
      let transferBtn, copyBtn;
      const run = (transfer) => new Promise((resolve) => {
        if (busy) return resolve(0);
        busy = true;
        transferBtn.disabled = copyBtn.disabled = true;
        const buffer = new ArrayBuffer(64 * 2 ** 20);
        new Uint8Array(buffer).fill(7);
        const start = performance.now();
        port.onmessage = () => {
          const ms = performance.now() - start;
          busy = false;
          if (alive) transferBtn.disabled = copyBtn.disabled = false;
          say(`${transfer ? "transfer" : "copy"}: ${ms.toFixed(1)} ms round trip, sender held ${held === 0 ? "0 bytes" : `${held / 2 ** 20} MB`} meanwhile`);
          resolve(ms);
        };
        port.postMessage({ buffer, transfer }, transfer ? [buffer] : []);
        const held = buffer.byteLength;
        stage.pulse("line", "page", { color: transfer ? "yellow" : "red", label: transfer ? "64 MB (move)" : "64 MB (copy)", duration: 650 });
      });
      ui.button("Open a channel", async (btn) => {
        btn.disabled = true;
        const channel = new MessageChannel();
        port = channel.port1;
        say("transferring port2 to the other origin");
        await stage.transfer("page", "far", { color: "yellow", label: "port2", duration: 620 });
        if (!alive) return;
        stage.post("far", { cmd: "port" }, [channel.port2]);
        stage.cable("line", "page", "far", "yellow", "channel");
        transferBtn.disabled = copyBtn.disabled = false;
      }, false, true);
      transferBtn = ui.button("Transfer 64 MB there and back", () => run(true), true);
      copyBtn = ui.button("Copy 64 MB there and back", () => run(false), true);
    },
  },
  {
    id: "tearoff",
    title: "Tear a live widget off into its own window",
    blurb: "A <code>MessagePort</code> keeps working no matter which window holds it. The meter below is driven by a feed on another origin. Tear it off and the port transfers straight into a new popup window, which picks up on the very next tick without reconnecting. Dock it back and the popup returns the port.",
    code: `const win = window.open("/meter.html", "", "popup");
<span class="c">// once it says it is ready</span>
win.postMessage({ feed: port }, location.origin, [port]);`,
    async setup(stage, ui) {
      const { say, node } = pageBox(stage, "Meter", `<p class="meter" style="font:800 2.6rem/1 var(--display);margin:.2rem 0 .4rem">0</p>`);
      const meter = node.querySelector(".meter");
      await stage.frame("feed", {
        title: "Feed on another origin", color: "teal",
        script: () => {
          log("waiting — no channel yet");
          on("port", (_, [port]) => {
            let n = 0;
            log("ticking into one port, wherever it is");
            setInterval(() => send(port, "line", ++n), 900);
          });
        },
      });
      let port = null, activeListener = null, closedCheck = null, popup = null, alive = true;
      const clearPopupWatch = () => {
        if (activeListener) { removeEventListener("message", activeListener); activeListener = null; }
        if (closedCheck) { clearInterval(closedCheck); closedCheck = null; }
      };
      stage.cleanup(() => { alive = false; clearPopupWatch(); port?.close(); try { popup?.close(); } catch {} });
      const listen = () => { port.onmessage = (e) => { meter.textContent = e.data; }; };
      let tearBtn;
      ui.button("Connect to the feed", async (btn) => {
        btn.disabled = true;
        const channel = new MessageChannel();
        port = channel.port1;
        listen();
        say("transferring feed port to the other origin");
        await stage.transfer("page", "feed", { color: "teal", label: "feed port", duration: 640 });
        if (!alive) return;
        stage.post("feed", { cmd: "port" }, [channel.port2]);
        stage.cable("line", "page", "feed", "teal", "feed");
        say("connected to the feed — ticks are arriving");
        tearBtn.disabled = false;
      }, false, true);
      tearBtn = ui.button("Tear it off", (btn) => {
        const win = window.open("/patterns/meter.html", "pa_meter", "popup,width=320,height=260");
        if (!win) {
          say("Your browser blocked the popup window. Allow popups for this site and press Tear it off again.");
          return;
        }
        popup = win;
        let handedOff = false;
        clearPopupWatch();
        activeListener = (event) => {
          if (event.source !== win || event.origin !== location.origin) return;
          if (event.data === "ready" && port) {
            handedOff = true;
            port.onmessage = null;
            win.postMessage({ feed: port }, location.origin, [port]);
            port = null;
            meter.textContent = "away";
            say("the port moved into the popup window");
            stage.cut("line");
            btn.disabled = true;
          } else if (event.data?.back) {
            clearPopupWatch();
            port = event.ports[0];
            listen();
            say("the port came back from the popup");
            stage.cable("line", "page", "feed", "teal", "feed");
            btn.disabled = false;
            popup = null;
          }
        };
        addEventListener("message", activeListener);
        closedCheck = setInterval(() => {
          if (!win.closed) return;
          clearPopupWatch();
          popup = null;
          if (handedOff && !port) {
            meter.textContent = "closed";
            say("the popup closed without returning the port. Press Start again to reconnect.");
          }
        }, 400);
      }, true);
    },
  },
  {
    id: "tabserver",
    title: "Serve live preview URLs from a tab via a Service Worker",
    blurb: "This is the core trick behind <strong>StackBlitz WebContainers</strong> and <strong>vscode.dev</strong> webviews: a Service Worker intercepts real navigations under a preview scope and forwards each request over a <code>MessagePort</code> to your app tab (or worker), which streams HTML, JS or CSS straight back — zero backend server needed. Always isolate untrusted previews on a dedicated preview subdomain in production.",
    code: `<span class="c">// Service Worker</span>
onfetch = (event) => event.respondWith(new Promise((resolve) => {
  const { port1, port2 } = new MessageChannel();
  port1.onmessage = (e) => resolve(new Response(e.data.body, { headers: e.data.headers }));
  tabPort.postMessage({ url: event.request.url }, [port2]);
}));`,
    async setup(stage, ui) {
      const box = stage.box("page", { html: `<div class="here" style="height:100%;display:grid;grid-template-rows:auto 1fr"><div class="box-title">This tab is the server</div><textarea aria-label="HTML to serve" style="font:12px/1.4 var(--mono);resize:none;border-width:1px;padding:.4rem">&lt;h1&gt;Hello from another tab&lt;/h1&gt;\n&lt;p&gt;Edit me, then reload.&lt;/p&gt;</textarea></div>` });
      const source = box.node.querySelector("textarea");
      const swBox = stage.box("sw", { kind: "service", url: "/patterns/tabserver-sw.js", scope: "/patterns/served/", html: `<div class="here"><div class="box-title">Service Worker</div><ul class="log" role="log" aria-live="polite"><li>not connected yet</li></ul></div>` });
      const swLog = (text) => { const ul = swBox.node.querySelector("ul"); const li = document.createElement("li"); li.textContent = text; ul.prepend(li); while (ul.children.length > 5) ul.lastChild.remove(); };
      const served = stage.box("served", { kind: "iframe", html: `<div class="here"><div class="box-title">/patterns/served/</div><p class="small muted">Nothing loaded yet.</p></div>` });
      if (!("serviceWorker" in navigator)) {
        swLog("no Service Worker support here");
        ui.unsupported("This browser does not support Service Workers.");
        return;
      }

      let hits = 0, registration = null, onSwMessage = null, servePort = null, downTimer = null, alive = true;
      const offer = (worker) => {
        servePort?.close();
        const channel = new MessageChannel();
        servePort = channel.port1;
        channel.port1.onmessage = (event) => {
          const path = new URL(event.data.url).pathname;
          swLog(`asked this tab for ${path.replace("/patterns/served", "") || "/"}`);
          stage.pulse("up", "sw", { color: "yellow", label: "reply port", duration: 550 });
          event.ports[0].postMessage({
            body: `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>body{font:15px system-ui;margin:.8rem;color-scheme:light dark}h1{font-size:1.2rem}</style>${source.value}<p><small>Response ${++hits}, written by another tab for ${path}</small></p>`,
            headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
          });
          event.ports[0].close();
          stage.pulse("up", "page", { color: "teal", label: "HTML", duration: 500 });
          clearTimeout(downTimer);
          downTimer = setTimeout(() => { if (alive) stage.pulse("down", "sw"); }, 180);
        };
        worker.postMessage({ serve: true }, [channel.port2]);
      };
      stage.cleanup(() => {
        alive = false;
        clearTimeout(downTimer);
        servePort?.close();
        if (onSwMessage) navigator.serviceWorker.removeEventListener("message", onSwMessage);
      });

      let loadBtn;
      ui.button("Connect this tab to the Service Worker", async (btn) => {
        btn.disabled = true;
        try {
          registration = await navigator.serviceWorker.register("/patterns/tabserver-sw.js", { scope: "/patterns/served/" });
          const active = await waitActive(registration);
          if (!alive) return;
          await stage.transfer("page", "sw", { color: "yellow", label: "serve port", duration: 640 });
          if (!alive) return;
          offer(active);
          onSwMessage = (event) => { if (event.data === "need-port" && registration.active && swBox.node.isConnected) offer(registration.active); };
          navigator.serviceWorker.addEventListener("message", onSwMessage);
          swLog("holding a port to this tab");
          stage.cable("up", "page", "sw", "yellow", "serve port");
          loadBtn.disabled = false;
        } catch (err) {
          swLog("could not start Service Worker: " + err.message);
          btn.disabled = false;
        }
      }, false, true);
      loadBtn = ui.button("Load the served page", () => {
        served.node.innerHTML = `<iframe title="A page served by this tab" src="/patterns/served/index.html?${Date.now()}"></iframe>`;
        stage.cable("down", "served", "sw", "teal", "fetch");
        stage.pulse("down", "served");
      }, true);
      ui.link("Open the served page in a new tab", "/patterns/served/anything-you-like");
    },
  },
  {
    id: "reload",
    title: "Keep a port across a page reload",
    blurb: "You can't save a <code>MessagePort</code> in IndexedDB, sessionStorage or history state — ports can only be moved, never copied. Instead, park it with a <code>SharedWorker</code> on <code>pagehide</code> and withdraw it when the page loads again. With <code>extendedLifetime: true</code> (Chromium 148+), the worker survives even when the reloading page was its only client. The feed never notices, and ticks sent mid-reload buffer inside the port with zero gaps.",
    code: `const bank = new SharedWorker("/bank.js", { extendedLifetime: true });
addEventListener("pagehide", () => bank.port.postMessage({ deposit: key }, [port]));

<span class="c">// next load</span>
bank.port.postMessage({ withdraw: key });
bank.port.onmessage = ({ data, ports }) => data.found ? resume(ports[0]) : connectAgain();`,
    async setup(stage, ui) {
      const key = "k" + Math.random().toString(36).slice(2, 8);
      await stage.frame("feed", {
        title: "Feed on another origin", color: "teal",
        script: () => {
          let timer = null, active = null;
          log("waiting — no channel yet");
          on("port", (_, [port]) => {
            clearInterval(timer); active?.close(); active = port;
            let n = 0; log("ticking into one port");
            timer = setInterval(() => send(port, "line", ++n), 400);
          });
        },
      });
      const bankBox = stage.box("bank", { kind: "shared", url: "/patterns/bank.js", html: `<div class="here"><div class="box-title">Port bank, a SharedWorker</div><ul class="log" role="log" aria-live="polite"><li>empty</li></ul></div>` });
      const keeper = stage.box("keeper", { src: `/patterns/keeper.html?key=${key}&manual=1`, title: "A page that reloads" });
      if (!("SharedWorker" in self)) {
        bankBox.node.querySelector("ul").innerHTML = `<li>This browser does not support SharedWorker.</li>`;
        ui.unsupported("This browser does not support SharedWorker, so the port bank cannot run here.");
        return;
      }
      await keeper.whenReady;
      stage.cable("bank", "keeper", "bank", "ink");
      let refusal = "", reloads = 0, restoreTimer = null, alive = true;
      stage.cleanup(() => { alive = false; clearTimeout(restoreTimer); });
      const note = (text) => { bankBox.node.querySelector("ul").innerHTML = `<li>${text}</li>${refusal}`; };
      const connectFeed = async () => {
        await stage.transfer("feed", "keeper", { color: "teal", label: "feed port", duration: 600 });
        if (!alive) return;
        const channel = new MessageChannel();
        stage.post("feed", { cmd: "port" }, [channel.port1]);
        keeper.frame.contentWindow.postMessage({ cmd: "port" }, location.origin, [channel.port2]);
        stage.cable("line", "feed", "keeper", "teal", "feed");
      };
      stage.on((name, data) => {
        if (name !== "keeper") return;
        if (data.wire === "need-port") {
          connectFeed();
          if (reloads) refusal = "<li>The bank did not survive the reload. This browser may not support extendedLifetime.</li>";
        }
        if (data.wire === "deposited") stage.pulse("bank", "keeper", { color: "yellow", label: "park port", duration: 650 });
        if (data.wire === "withdrew") {
          stage.pulse("bank", "bank", { color: "yellow", label: "return port", duration: 700 });
          clearTimeout(restoreTimer);
          restoreTimer = setTimeout(() => { if (alive) stage.cable("bank", "keeper", "bank", "ink"); }, 900);
        }
        if (data.wire === "tick") note(`${reloads} reload${reloads === 1 ? "" : "s"}, at ${data.n}, ${data.gaps} gap${data.gaps === 1 ? "" : "s"} in the count`);
      });
      let reloadBtn;
      ui.button("Connect the feed to the frame", async (btn) => {
        btn.disabled = true;
        await connectFeed();
        if (!alive) return;
        note("connected feed directly to the frame");
        reloadBtn.disabled = false;
      }, false, true);
      reloadBtn = ui.button("Reload the frame", () => {
        reloads++;
        clearTimeout(restoreTimer);
        stage.cable("bank", "keeper", "bank", "yellow", "banked");
        stage.pulse("bank", "keeper", { color: "yellow", label: "park port", duration: 650 });
        note("holding the port while the page reloads");
        keeper.frame.contentWindow.location.reload();
      }, true);
      ui.button("Try to store a port in IndexedDB", () => {
        try {
          const open = indexedDB.open("pa-refusal", 1);
          open.onupgradeneeded = () => open.result.createObjectStore("s");
          open.onerror = () => { refusal = `<li>IndexedDB could not open here.</li>`; note("asked IndexedDB"); };
          open.onsuccess = () => {
            const db = open.result;
            const channel = new MessageChannel();
            try { db.transaction("s", "readwrite").objectStore("s").put(channel.port1, "k"); note("stored, which is a surprise"); }
            catch (err) { refusal = `<li>IndexedDB refused the port: ${err.name}</li>`; note("asked IndexedDB"); }
            finally { channel.port1.close(); channel.port2.close(); db.close(); }
          };
        } catch (err) {
          refusal = `<li>IndexedDB unavailable: ${err.name}</li>`;
          note("asked IndexedDB");
        }
      });
    },
  },
];
