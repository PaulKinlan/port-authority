// Across threads and frames: workers that talk without the page, video that
// passes through a stranger, and a key that is used but never seen.
// Same stage as demos.js.

const pageBox = (stage, title = "This page", extra = "") => {
  const box = stage.box("page", { html: `<div class="here"><div class="box-title">${title}</div>${extra}<ul class="log" role="log" aria-live="polite"></ul></div>` });
  const ul = box.node.querySelector("ul");
  const say = (text) => { const li = document.createElement("li"); li.textContent = text; ul.prepend(li); while (ul.children.length > 6) ul.lastChild.remove(); };
  return { say, node: box.node };
};

// Runs inside each worker of the "frozen" demo. It draws its own status into
// a canvas that sits in the page, so it can be seen while the page is stuck.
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
    // A bar that moves with every message, so motion is visible at a glance.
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
    blurb: "A port given to a worker belongs to that worker's thread. Introduce two workers to each other and their messages never touch the page again. Freeze this page for three seconds: its own counter stops, the buttons go dead, and the two workers carry on. You can watch them do it, because each one paints its numbers into a canvas whose drawing surface it was handed, and a transferred canvas does not wait for the page either.",
    code: `const { port1, port2 } = new MessageChannel();
workerA.postMessage({}, [port1]);
workerB.postMessage({}, [port2]);
<span class="c">// this page is now out of the conversation, and can stall without harm</span>
while (performance.now() < until) {}`,
    async setup(stage, ui) {
      const { say, node } = pageBox(stage, "This page", `<p class="small" style="margin:0 0 .4rem">Main thread ticks: <strong data-ticks>0</strong></p>`);
      const ticks = node.querySelector("[data-ticks]");
      if (!("OffscreenCanvas" in self) || typeof HTMLCanvasElement.prototype.transferControlToOffscreen !== "function") {
        say("This browser cannot transfer canvas control to a worker (transferControlToOffscreen is missing).");
        ui.unsupported("This browser does not support OffscreenCanvas transfer to workers.");
        return;
      }
      let n = 0;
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
        clearInterval(beat);
        workers.forEach((w) => w.terminate());
        URL.revokeObjectURL(url);
      });
      const count = () => new Promise((resolve) => { b.onmessage = ({ data }) => resolve(data.heard); b.postMessage({ count: true }); });
      const freeze = ui.button("Freeze this page for 3 seconds", async (btn) => {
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
        } finally { btn.disabled = false; }
      }, true);
      ui.button("Introduce the two workers", (btn) => {
        const { port1, port2 } = new MessageChannel();
        a.postMessage({}, [port1]);
        b.postMessage({}, [port2]);
        stage.cable("line", "a", "b", "teal", "direct");
        say("introduced them, and kept no port");
        btn.disabled = true; freeze.disabled = false;
      }, false, true);
    },
  },
  {
    id: "filter",
    title: "Run live video through a filter on another origin",
    blurb: "Video can leave your page one frame at a time and come back changed. The picture on the left is drawn by this page, and it is your camera if you turn that on. The filter lives on another origin, in a sandbox. It has no camera, cannot see this page, and holds each frame only until it sends it on. Frames are moved, not copied: after sending, this page's own handle to the frame is empty. A <code>VideoFrame</code> is the natural thing to move. A browser hands one to a worker, or to a frame of your own site. Chrome will not hand one to another process, and a sandboxed frame or a frame from another site now runs in one. So the page tries a <code>VideoFrame</code>, and if the filter cannot rebuild it, it moves an <code>ImageBitmap</code> from then on, which does cross. The note under the right-hand picture says which was used. It is a way to build video plug-ins that get pixels and nothing else.",
    code: `const frame = new VideoFrame(source, { timestamp });
port.postMessage({ frame }, [frame]);          <span class="c">// frame is now closed here</span>

<span class="c">// the filter, on its own origin</span>
port.onmessage = ({ data }) => {
  const { timestamp } = data.frame;
  ctx.filter = "invert(1)"; ctx.drawImage(data.frame, 0, 0); data.frame.close();
  const out = new VideoFrame(canvas, { timestamp });
  port.postMessage({ frame: out }, [out]);
};
<span class="c">// a frame the browser could not rebuild here arrives as this, with nothing in it</span>
port.onmessageerror = () => port.postMessage({ unreadable: true });

<span class="c">// the page again: an ImageBitmap crosses where a VideoFrame does not</span>
const bitmap = await createImageBitmap(source);
port.postMessage({ bitmap }, [bitmap]);`,
    async setup(stage, ui) {
      const src = stage.box("page", { html: `<canvas width="320" height="180" style="width:100%;height:100%;display:block" aria-label="The source video: drawn by this page, or your camera"></canvas><p class="small" data-source style="position:absolute;inset:auto 0 0 0;margin:0;padding:.35rem .6rem;background:var(--panel)">A picture this page draws. It is not a video file.</p>` });
      await stage.frame("filter", {
        title: "Filter on another origin", color: "yellow",
        script: () => {
          log("waiting — not connected yet");
          on("port", (_, [port]) => {
            const effects = ["invert(1) hue-rotate(40deg)", "mosaic", "grayscale(1) contrast(2.2)", "blur(3px) saturate(3)"];
            let effect = 0, canvas = null, ctx = null, small = null, done = 0;
            log("connected, waiting for frames");
            // The browser could not rebuild what was sent. It says so with this event, and gives no reason. Tell the page.
            port.onmessageerror = () => { log("a frame arrived that could not be rebuilt here"); send(port, "there", { unreadable: true }); };
            port.onmessage = ({ data }) => {
              if (data.next) { effect = (effect + 1) % effects.length; return log("effect: " + effects[effect]); }
              // The picture comes as a VideoFrame, or as an ImageBitmap where a VideoFrame cannot cross. Both draw the same way.
              const frame = data.frame || data.bitmap;
              if (!canvas) { canvas = new OffscreenCanvas(frame.displayWidth || frame.width, frame.displayHeight || frame.height); ctx = canvas.getContext("2d"); small = new OffscreenCanvas(40, 22); }
              if (effects[effect] === "mosaic") {
                small.getContext("2d").drawImage(frame, 0, 0, small.width, small.height);
                ctx.filter = "none"; ctx.imageSmoothingEnabled = false;
                ctx.drawImage(small, 0, 0, canvas.width, canvas.height);
              } else { ctx.filter = effects[effect]; ctx.drawImage(frame, 0, 0); }
              const timestamp = frame.timestamp;
              frame.close();
              // It goes back as what it came as.
              const pulse = done % 6 === 0;
              if (data.frame) { const out = new VideoFrame(canvas, { timestamp }); port.postMessage({ frame: out }, [out]); }
              else { const out = canvas.transferToImageBitmap(); port.postMessage({ bitmap: out }, [out]); }
              if (pulse) tell("pulse", { cable: "there" });
              if (++done % 30 === 0) log(`filtered ${done} frames, kept none`);
            };
          });
        },
      });
      const out = stage.box("out", { html: `<canvas width="320" height="180" style="width:100%;height:100%;display:block" aria-label="The video after the filter"></canvas><p class="small" data-note style="position:absolute;inset:auto 0 0 0;margin:0;padding:.35rem .6rem;background:var(--panel)">Nothing has come back yet.</p>` });
      const source = src.node.querySelector("canvas"), sctx = source.getContext("2d");
      const octx = out.node.querySelector("canvas").getContext("2d");
      const note = out.node.querySelector("[data-note]");
      if (!("VideoFrame" in self) && !("createImageBitmap" in self)) {
        note.textContent = "This browser does not support VideoFrame or ImageBitmap.";
        ui.unsupported("This browser does not support WebCodecs VideoFrame or ImageBitmap.");
        return;
      }
      // The picture is this page's own drawing, or the person's camera. Either way each frame is made from the canvas on the left.
      const says = src.node.querySelector("[data-source]");
      let camera = null;      // { video, stream } while the camera is on
      const stopCamera = () => { if (!camera) return; for (const track of camera.stream.getTracks()) track.stop(); camera = null; };
      const paint = (t) => {
        const { width: w, height: h } = source;
        if (camera && camera.video.readyState >= 2 && camera.video.videoWidth) {
          // Fill the canvas with the camera's picture, cropped to fit.
          const vw = camera.video.videoWidth, vh = camera.video.videoHeight, scale = Math.max(w / vw, h / vh);
          sctx.drawImage(camera.video, (w - vw * scale) / 2, (h - vh * scale) / 2, vw * scale, vh * scale);
          return;
        }
        sctx.fillStyle = "#0f1c3f"; sctx.fillRect(0, 0, w, h);
        for (let i = 0; i < 6; i++) {
          sctx.fillStyle = ["#f5b700", "#e0364c", "#0e9f8e"][i % 3];
          sctx.beginPath(); sctx.arc(w / 2 + Math.cos(t / 600 + i) * w * 0.34, h / 2 + Math.sin(t / 450 + i * 2) * h * 0.3, 14 + i * 4, 0, 7); sctx.fill();
        }
        sctx.fillStyle = "#fff"; sctx.font = "700 20px system-ui"; sctx.fillText((t / 1000).toFixed(1) + " s", 12, 28);
      };
      let alive = true, running = false, waiting = false, shown = 0, closedHere = null, port = null, rafId = 0, removeTimer = null;
      const loop = (t) => { if (!alive || !source.isConnected) return; paint(t); if (running && !waiting && port) sendFrame(t); rafId = requestAnimationFrame(loop); };
      rafId = requestAnimationFrame(loop);
      stage.cleanup(() => { alive = false; running = false; clearTimeout(removeTimer); cancelAnimationFrame(rafId); port?.close(); stopCamera(); });
      // What each picture is sent as. A VideoFrame first where available; if the filter cannot rebuild one, ImageBitmap from then on.
      let carry = "VideoFrame" in self ? "VideoFrame" : "ImageBitmap";
      // One frame in flight at a time: the next leaves when the last comes back.
      const sendFrame = async (t) => {
        waiting = true;
        try {
          if (carry === "VideoFrame") {
            const frame = new VideoFrame(source, { timestamp: Math.round(t * 1000) });
            port.postMessage({ frame }, [frame]);
            closedHere = frame.codedWidth === 0;
            frame.close();   // already empty after the transfer, and harmless to say so
          } else {
            const bitmap = await createImageBitmap(source);
            if (!port || !alive) return bitmap.close();
            port.postMessage({ bitmap }, [bitmap]);
            closedHere = bitmap.width === 0;
          }
          if (shown % 6 === 0) stage.pulse("there", "page");
        } catch (err) { waiting = false; running = false; note.textContent = `This browser cannot do it: ${err.message}`; }
      };
      const next = ui.button("Ask for another effect", () => { port?.postMessage({ next: true }); stage.pulse("there", "page"); }, true);
      // Stop sending first, and let the frame that is out there come home, so none is lost inside a dead context.
      let removing = false, cameraBtn = null;
      const remove = () => {
        clearTimeout(removeTimer);
        stage.remove("filter");
        if (camera) { stopCamera(); if (cameraBtn) cameraBtn.textContent = "Use my camera"; says.textContent = "A picture this page draws. It is not a video file."; }
        note.textContent += " The filter is gone and the video stops with it.";
      };
      const kill = ui.button("Remove the filter", (btn) => {
        alive = false; running = false; btn.disabled = next.disabled = true;
        if (waiting) {
          removing = true;
          removeTimer = setTimeout(() => { if (removing) { removing = false; remove(); } }, 500);
        } else remove();
      }, true);
      const startBtn = ui.button("Start the video", (btn) => { running = true; btn.disabled = true; next.disabled = kill.disabled = false; }, true);
      // The camera is the person's to turn on. Its picture is drawn on the left, and from there it is a frame like any other.
      if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
        cameraBtn = ui.button("Use my camera", async (btn) => {
          if (camera) { stopCamera(); btn.textContent = "Use my camera"; says.textContent = "A picture this page draws. It is not a video file."; return; }
          btn.disabled = true;
          try {
            const stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 640 }, height: { ideal: 360 } }, audio: false });
            const video = document.createElement("video");
            video.muted = true; video.playsInline = true; video.srcObject = stream;
            await video.play();
            if (!source.isConnected) { for (const track of stream.getTracks()) track.stop(); return; }
            camera = { video, stream };
            btn.textContent = "Stop my camera";
            says.textContent = "Your camera. Its frames are sent to the filter frame.";
          } catch (err) {
            says.textContent = (err && err.name === "NotAllowedError" ? "The camera was not allowed." : "The camera could not be used.") + " This is still the picture the page draws.";
          }
          btn.disabled = false;
        });
      }
      ui.button("Connect the filter", (btn) => {
        btn.disabled = true;
        const channel = new MessageChannel();
        port = channel.port1;
        port.onmessage = ({ data }) => {
          if (data.unreadable) {
            // The filter is in another process, and this browser will not hand a VideoFrame to one. An ImageBitmap does cross.
            carry = "ImageBitmap";
            waiting = false;
            return;
          }
          const picture = data.frame || data.bitmap;
          octx.drawImage(picture, 0, 0); picture.close();
          waiting = false;
          if (removing) { removing = false; setTimeout(remove); }
          note.textContent = carry === "VideoFrame"
            ? `${++shown} frames back from the filter${closedHere ? ". Each one left this page empty-handed." : "."}`
            : `${++shown} frames back from the filter, sent as ImageBitmaps. A VideoFrame could not cross to it.`;
        };
        stage.post("filter", { cmd: "port" }, [channel.port2]);
        stage.cable("there", "page", "filter", "yellow");
        note.textContent = "Connected. Press Start the video to begin sending frames.";
        startBtn.disabled = false;
      }, false, true);
    },
  },
  {
    id: "signer",
    title: "Let another origin sign with your key without giving it the key",
    blurb: "The vault makes a signing key the browser will not let anyone read, itself included. It gives this page a port that signs. This page lends the shop a weaker port: orders only, three uses. The shop gets real signatures that anyone can check against the public key, and at no point does the key, or the full port, move.",
    code: `<span class="c">// the vault</span>
const { privateKey, publicKey } = await crypto.subtle.generateKey(ECDSA, false, ["sign", "verify"]);
port.onmessage = async ({ data }) => port.postMessage({ id: data.id, signature: await sign(privateKey, data.text) });

<span class="c">// this page, lending less than it has</span>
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
                send(port, "vault", { id: data.id, signature });
              };
              send(port, "vault", { publicKey: jwk });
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
            send(port, "lent", { id: n, text });
          });
        },
      });
      const vault = new MessageChannel();
      let publicKey = null, lent = null, uses = 0;
      const texts = new Map();
      stage.cleanup(() => { vault.port1.close(); lent?.close(); });
      vault.port1.onmessage = async ({ data }) => {
        if (data.publicKey) {
          publicKey = await crypto.subtle.importKey("jwk", data.publicKey, ECDSA, true, ["verify"]);
          say("holding a port that signs, and the public key");
          lendBtn.disabled = false;
          return;
        }
        // An answer for the shop: pass it down the weaker port.
        const text = texts.get(data.id); texts.delete(data.id);
        lent?.postMessage({ text, signature: data.signature });
        stage.pulse("lent", "page");
      };
      stage.on(async (name, data) => {
        if (name !== "shop" || data.wire !== "signed") return;
        const ok = await crypto.subtle.verify(SIGN, publicKey, data.signature, new TextEncoder().encode(data.text));
        say(`${ok ? "verified" : "NOT valid"}: "${data.text}" was signed by the vault's key`);
      });
      const lendBtn = ui.button("Lend the shop a weaker port: orders only, 3 uses", (btn) => {
        const channel = new MessageChannel();
        lent = channel.port1; uses = 3;
        lent.onmessage = ({ data }) => {
          const why = !String(data.text).startsWith("order:") ? "this port only signs orders" : uses <= 0 ? "this port is used up" : "";
          if (why) { lent.postMessage({ refused: why }); stage.pulse("lent", "page"); return say(`refused the shop: ${why}`); }
          uses--;
          const id = "s" + Math.random().toString(36).slice(2, 8);
          texts.set(id, data.text);
          vault.port1.postMessage({ id, text: data.text });
          stage.pulse("vault", "page");
          say(`passed an order to the vault, ${uses} use${uses === 1 ? "" : "s"} left`);
        };
        stage.post("shop", { cmd: "port" }, [channel.port2]);
        stage.cable("lent", "page", "shop", "teal", "orders only");
        btn.disabled = true; orderBtn.disabled = moneyBtn.disabled = backBtn.disabled = false;
      }, true);
      const orderBtn = ui.button("Shop: sign an order", () => stage.post("shop", { cmd: "sign", text: "order: # dozen tulips" }), true);
      const moneyBtn = ui.button("Shop: try to sign a payment", () => stage.post("shop", { cmd: "sign", text: "pay: 5000 to the shop (#)" }), true);
      const backBtn = ui.button("Take the port back", (btn) => { lent?.close(); lent = null; stage.cut("lent"); btn.disabled = true; say("closed the shop's port. The vault never knew the shop existed."); }, true);
      ui.button("Ask the vault for a signing port", (btn) => {
        stage.post("vault", { cmd: "port" }, [vault.port2]);
        stage.cable("vault", "vault", "page", "yellow", "full sign");
        btn.disabled = true;
      }, false, true);
    },
  },
];
