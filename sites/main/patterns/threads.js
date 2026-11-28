// Across threads and frames: workers that keep talking while the page is frozen,
// and a non-extractable WebCrypto signing key kept behind an attenuated port.
const pageBox = (stage, title = "This page", extra = "") => {
  const box = stage.box("page", { html: `<div class="here"><div class="box-title">${title}</div>${extra}<ul class="log" role="log" aria-live="polite"></ul></div>` });
  const ul = box.node.querySelector("ul");
  const say = (text) => { const li = document.createElement("li"); li.textContent = text; ul.prepend(li); while (ul.children.length > 6) ul.lastChild.remove(); };
  return { say, node: box.node };
};

// Runs inside each worker of the "frozen" demo. It draws its own status into
// a canvas that sits in the page, so you can watch it keep running while the page freezes.
function talker() {
  let ctx = null, port = null, sent = 0, heard = 0, look = {};
  const draw = () => {
    if (!ctx) return;
    const { width: w, height: h } = ctx.canvas;
    const u = h / 11.5;
    ctx.fillStyle = look.panel; ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = look.color; ctx.beginPath(); ctx.arc(u * 1.2, u * 1.35, u * 0.42, 0, 7); ctx.fill();
    ctx.fillStyle = look.ink;
    ctx.font = `800 ${u}px system-ui, sans-serif`; ctx.fillText(look.title, u * 1.9, u * 1.7);
    ctx.font = `${u * 0.78}px ui-monospace, Menlo, monospace`;
    ctx.fillText(look.starts ? `sent ${sent}` : `heard ${heard}`, u * 0.8, u * 3.6);
    ctx.fillText(look.starts ? `heard back ${heard}` : `answered ${sent}`, u * 0.8, u * 4.9);
    ctx.fillStyle = look.color; ctx.fillRect(u * 0.8, u * 6.2, ((heard % 20) / 19) * (w - u * 1.6), u * 0.5);
  };
  onmessage = (event) => {
    const data = event.data;
    if (data.surface) { ctx = data.surface.getContext("2d"); look = data.look; draw(); }
    if (data.count) postMessage({ heard });
    if (event.ports[0]) {
      port = event.ports[0];
      port.onmessage = ({ data: n }) => { heard = n; if (!look.starts) port.postMessage(++sent); draw(); };
      if (look.starts) setInterval(() => { port.postMessage(++sent); draw(); }, 100);
    }
  };
}

export const threads = [
  {
    id: "frozen",
    title: "Two workers that keep talking while this page is frozen",
    blurb: "A port transferred into a Web Worker belongs to that worker's thread. Introduce two workers directly and their messages never touch the main thread again. Freeze this page for three seconds: its counter stops and every button locks up, while both workers keep exchanging messages and painting live into their own transferred <code>OffscreenCanvas</code> surfaces.",
    code: `const { port1, port2 } = new MessageChannel();
workerA.postMessage({}, [port1]);
workerB.postMessage({}, [port2]);
<span class="c">// this page is now out of the loop, and can stall without hurting them</span>
while (performance.now() < until) {}`,
    async setup(stage, ui) {
      const { say, node } = pageBox(stage, "This page", `<p class="small" style="margin:0 0 .4rem">Main thread ticks: <strong data-ticks>0</strong></p>`);
      const ticks = node.querySelector("[data-ticks]");
      if (!("OffscreenCanvas" in self) || typeof HTMLCanvasElement.prototype.transferControlToOffscreen !== "function") {
        say("This browser cannot transfer canvas control to a worker (transferControlToOffscreen is missing).");
        ui.unsupported("This browser does not support OffscreenCanvas transfer to workers.");
        return;
      }
      let n = 0, alive = true;
      const beat = setInterval(() => { if (!ticks.isConnected) return clearInterval(beat); ticks.textContent = ++n; }, 100);
      const css = getComputedStyle(document.documentElement);
      const url = URL.createObjectURL(new Blob([`(${talker})()`], { type: "text/javascript" }));
      const workers = [];
      const make = (name, title, color, starts) => {
        const box = stage.box(name, { kind: "worker", url: "blob:", html: `<canvas style="width:100%;height:100%;display:block" aria-label="${title}, painted by the worker itself"></canvas>` });
        const canvas = box.node.querySelector("canvas");
        const ratio = Math.min(2, devicePixelRatio || 1);
        canvas.width = Math.max(160, box.node.clientWidth) * ratio;
        canvas.height = Math.max(120, box.node.clientHeight) * ratio;
        const worker = new Worker(url);
        workers.push(worker);
        const surface = canvas.transferControlToOffscreen();
        const look = { title, starts, color, panel: getComputedStyle(box.node).backgroundColor, ink: getComputedStyle(box.node).color };
        worker.postMessage({ surface, look }, [surface]);
        return worker;
      };
      const a = make("a", "Worker A", css.getPropertyValue("--red").trim(), true);
      const b = make("b", "Worker B", css.getPropertyValue("--teal").trim(), false);
      stage.cleanup(() => {
        alive = false;
        clearInterval(beat);
        workers.forEach((w) => w.terminate());
        URL.revokeObjectURL(url);
      });
      const count = () => new Promise((resolve) => { b.onmessage = ({ data }) => resolve(data.heard); b.postMessage({ count: true }); });
      let freeze;
      ui.button("Introduce the two workers", async (btn) => {
        btn.disabled = true;
        say("transferring port1 to Worker A and port2 to Worker B");
        await Promise.all([
          stage.transfer("page", "a", { color: "yellow", label: "port1", duration: 680 }),
          stage.transfer("page", "b", { color: "yellow", label: "port2", duration: 680 }),
        ]);
        if (!alive) return;
        const { port1, port2 } = new MessageChannel();
        a.postMessage({}, [port1]);
        b.postMessage({}, [port2]);
        stage.cable("line", "a", "b", "teal", "port1 ↔ port2");
        say("introduced them, and kept no port");
        freeze.disabled = false;
      }, false, true);
      freeze = ui.button("Freeze this page for 3 seconds", async (btn) => {
        btn.disabled = true;
        try {
          const before = await count();
          const mine = n;
          say("frozen");
          await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 30)));
          const until = performance.now() + 3000;
          while (performance.now() < until) { /* the main thread is stuck here */ }
          const after = await count();
          say(`3 s frozen: I ticked ${n - mine} times, the workers exchanged ${after - before} messages`);
        } finally { if (alive) btn.disabled = false; }
      }, true);
    },
  },
  {
    id: "signer",
    title: "Let another origin sign with your key without giving it the key",
    blurb: "You can copy a non-extractable <code>CryptoKey</code> to another origin with <code>postMessage</code> — and if you do, they can stash it in IndexedDB and sign as you permanently. Instead, keep the key locked in your vault origin and hand out an attenuated signing port: here the shop only gets 3 signatures and only for <code>order:</code> payloads, and revoking its port ends access immediately.",
    code: `<span class="c">// the vault: privateKey never leaves this origin</span>
const { privateKey, publicKey } = await crypto.subtle.generateKey(ECDSA, false, ["sign", "verify"]);
port.onmessage = async ({ data }) => port.postMessage({ id: data.id, signature: await sign(privateKey, data.text) });

<span class="c">// this page: attenuate the signing port before lending it out</span>
lent.onmessage = ({ data }) => {
  if (data.text.startsWith("order:") && uses > 0) { uses--; vault.postMessage(data); }
  else refuse(data);
};`,
    async setup(stage, ui) {
      const ECDSA = { name: "ECDSA", namedCurve: "P-256" }, SIGN = { name: "ECDSA", hash: "SHA-256" };
      await stage.frame("vault", {
        title: "Vault, origin one", color: "yellow",
        script: () => {
          log("waiting — no signing port requested yet");
          on("port", async (_, [port]) => {
            try {
              const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
              let readable = "no";
              try { await crypto.subtle.exportKey("jwk", pair.privateKey); readable = "yes"; } catch {}
              log("made a key. can I read it myself? " + readable);
              const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
              let n = 0;
              port.onmessage = async ({ data }) => {
                const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, new TextEncoder().encode(data.text));
                log(`signed #${++n}: ${data.text}`);
                send(port, "vault", { id: data.id, signature }, [], { color: "yellow", label: `sig #${n}`, duration: 550 });
              };
              send(port, "vault", { publicKey: jwk }, [], { color: "teal", label: "publicKey", duration: 600 });
            } catch (err) { log("no WebCrypto here: " + err.message); }
          });
        },
      });
      const { say } = pageBox(stage, "This page holds the signing port");
      await stage.frame("shop", {
        title: "Shop, origin two", color: "teal",
        script: () => {
          let port = null, n = 0;
          log("no signing port yet");
          on("port", (_, [p]) => {
            port = p; log("lent a signing port");
            port.onmessage = ({ data }) => {
              if (data.refused) return log("refused: " + data.refused);
              log("got a signature, showing it to the page");
              tell("signed", { text: data.text, signature: data.signature });
            };
          });
          on("sign", (data) => {
            if (!port) return log("I have nothing to sign with");
            const text = data.text.replace("#", ++n);
            log("asking to sign: " + text);
            send(port, "lent", { id: n, text }, [], { color: "ink", label: text.startsWith("order:") ? "order" : "pay!", duration: 550 });
          });
        },
      });
      const vault = new MessageChannel();
      let publicKey = null, lent = null, uses = 0, alive = true;
      const texts = new Map();
      stage.cleanup(() => { alive = false; vault.port1.close(); lent?.close(); });
      let lendBtn, orderBtn, moneyBtn, backBtn;
      vault.port1.onmessage = async ({ data }) => {
        if (!alive) return;
        if (data.publicKey) {
          publicKey = await crypto.subtle.importKey("jwk", data.publicKey, ECDSA, true, ["verify"]);
          if (!alive) return;
          say("holding a port that signs, and the public key");
          lendBtn.disabled = false;
          return;
        }
        const text = texts.get(data.id); texts.delete(data.id);
        lent?.postMessage({ text, signature: data.signature });
        stage.pulse("lent", "page", { color: "yellow", label: "sig", duration: 550 });
      };
      stage.on(async (name, data) => {
        if (name !== "shop" || data.wire !== "signed" || !alive) return;
        const ok = await crypto.subtle.verify(SIGN, publicKey, data.signature, new TextEncoder().encode(data.text));
        if (alive) say(`${ok ? "verified" : "NOT valid"}: "${data.text}" was signed by the vault's key`);
      });
      ui.button("Ask the vault for a signing port", async (btn) => {
        btn.disabled = true;
        await stage.transfer("page", "vault", { color: "yellow", label: "sign port", duration: 640 });
        if (!alive) return;
        stage.post("vault", { cmd: "port" }, [vault.port2]);
        stage.cable("vault", "vault", "page", "yellow", "full sign");
      }, false, true);
      lendBtn = ui.button("Lend the shop a weaker port: orders only, 3 uses", async (btn) => {
        btn.disabled = true;
        await stage.transfer("page", "shop", { color: "teal", label: "orders port (3)", duration: 640 });
        if (!alive) return;
        const channel = new MessageChannel();
        lent = channel.port1; uses = 3;
        lent.onmessage = ({ data }) => {
          const why = !String(data.text).startsWith("order:") ? "this port only signs orders" : uses <= 0 ? "this port is used up" : "";
          if (why) { lent.postMessage({ refused: why }); stage.pulse("lent", "page", { color: "red", label: "refused", duration: 550 }); return say(`refused the shop: ${why}`); }
          uses--;
          const id = "s" + Math.random().toString(36).slice(2, 8);
          texts.set(id, data.text);
          vault.port1.postMessage({ id, text: data.text });
          stage.pulse("vault", "page", { color: "ink", label: "sign()", duration: 500 });
          say(`passed an order to the vault, ${uses} use${uses === 1 ? "" : "s"} left`);
        };
        stage.post("shop", { cmd: "port" }, [channel.port2]);
        stage.cable("lent", "page", "shop", "teal", "orders only");
        orderBtn.disabled = moneyBtn.disabled = backBtn.disabled = false;
      }, true);
      orderBtn = ui.button("Shop: sign an order", () => stage.post("shop", { cmd: "sign", text: "order: # dozen tulips" }), true);
      moneyBtn = ui.button("Shop: try to sign a payment", () => stage.post("shop", { cmd: "sign", text: "pay: 5000 to the shop (#)" }), true);
      backBtn = ui.button("Take the port back", (btn) => { lent?.close(); lent = null; stage.cut("lent"); btn.disabled = true; say("closed the shop's port. The vault never even knew the shop existed."); }, true);
    },
  },
];
