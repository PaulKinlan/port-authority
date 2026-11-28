// Other places a port can reach: another device, a path on your own origin,
// every tab at once, and the audio thread. Same stage as demos.js.
import { sites } from "/_sites.js";
import { far } from "/farport.js";
import { qrSvg } from "/qr.js";
import { waitActive } from "/wire.js";

const logBox = (stage, name, title, extra = "", what = {}) => {
  const box = stage.box(name, { html: `<div class="here"><div class="box-title">${title}</div>${extra}<ul class="log" role="log" aria-live="polite"></ul></div>`, ...what });
  const ul = box.node.querySelector("ul");
  const say = (text) => { const li = document.createElement("li"); li.textContent = text; ul.prepend(li); while (ul.children.length > 6) ul.lastChild.remove(); };
  return { say, node: box.node, box };
};
const embed = (box, src, title) => {
  box.node.innerHTML = `<iframe title="${title}" src="${src}"></iframe>`;
  box.frame = box.node.querySelector("iframe");
  return new Promise((resolve) => (box.frame.onload = resolve));
};

// Runs in the composer worker of the "audio" demo. It writes the tune, sends
// each note straight to the audio thread, and paints what it is doing.
function composer() {
  const tune = [262, 330, 392, 523, 392, 330, 294, 349, 440, 587, 440, 349];
  let ctx = null, port = null, sent = 0, played = 0, look = {}, timer = null;
  const recent = [];
  const draw = () => {
    if (!ctx) return;
    const { width: w, height: h } = ctx.canvas;
    const u = h / 11.5;
    ctx.fillStyle = look.panel; ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = look.color; ctx.beginPath(); ctx.arc(u * 1.2, u * 1.35, u * 0.42, 0, 7); ctx.fill();
    ctx.fillStyle = look.ink;
    ctx.font = `800 ${u}px system-ui, sans-serif`; ctx.fillText("Composer, a worker", u * 1.9, u * 1.7);
    ctx.font = `${u * 0.78}px ui-monospace, Menlo, monospace`;
    ctx.fillText(`notes sent ${sent}`, u * 0.8, u * 3.6);
    ctx.fillText(`audio thread played ${played}`, u * 0.8, u * 4.9);
    // The last few notes as bars, so the tune can be seen moving.
    const bar = (w - u * 1.6) / 16;
    recent.forEach((freq, i) => {
      const tall = ((freq - 240) / 360) * u * 4;
      ctx.fillStyle = i === recent.length - 1 ? look.color : look.ink;
      ctx.fillRect(u * 0.8 + i * bar, h - u * 0.8 - tall, bar * 0.7, tall);
    });
  };
  onmessage = (event) => {
    const data = event.data;
    if (data.surface) { ctx = data.surface.getContext("2d"); look = data.look; draw(); }
    if (data.count) postMessage({ sent, played });
    if (data.stop) { clearInterval(timer); if (port) port.close(); }
    if (event.ports[0]) {
      port = event.ports[0];
      // The audio thread says when it has started each note.
      port.onmessage = ({ data: heard }) => { played = heard.played; draw(); };
      timer = setInterval(() => {
        const freq = tune[sent % tune.length];
        port.postMessage({ freq });
        sent++; recent.push(freq); if (recent.length > 16) recent.shift();
        draw();
      }, 230);
    }
  };
}

// Runs on the audio thread. No DOM, no timers, no network. It has a port.
const BELL = `class Bell extends AudioWorkletProcessor {
  constructor() {
    super();
    this.freq = 0; this.phase = 0; this.level = 0; this.played = 0;
    this.port.onmessage = (event) => {
      const far = event.ports[0];
      if (!far) return;
      far.onmessage = ({ data }) => { this.freq = data.freq; this.level = 0.3; far.postMessage({ played: ++this.played }); };
    };
  }
  process(inputs, outputs) {
    const out = outputs[0];
    if (!out[0]) return true;
    for (let i = 0; i < out[0].length; i++) {
      const sample = Math.sin(this.phase) * this.level;
      this.phase += (2 * Math.PI * this.freq) / sampleRate;
      this.level *= 0.9997;
      for (const channel of out) channel[i] = sample;
    }
    return true;
  }
}
registerProcessor("bell", Bell);`;

export const places = [
  {
    id: "far",
    title: "A port whose other end is on another device",
    blurb: "This page meets another device through a pairing code, the two connect directly with WebRTC, and each side wraps its end of that connection in a <code>MessagePort</code>. Then this page hands its port on. The counter at the end of the yellow cable is a sandboxed frame that was given a port and knows nothing more. Your phone is now pressing its buttons. The server carried a few messages so the two could find each other, and nothing since (this demo uses STUN only; production apps behind strict NATs also need a TURN relay). The port carries more than text: bytes, other ports and streams can be posted into it, and each is rebuilt on the other device. See <a href=\"/patterns/far/#built-farfile\">sending a photo as a stream</a> and <a href=\"/patterns/far/#built-farports\">lending a port to another device</a>.",
    code: `<span class="c">// this page shows a pairing code. onPort is given a real MessagePort</span>
far({ code, host: true, onPort(port) {
  counterFrame.postMessage({ cmd: "port" }, counterOrigin, [port]); <span class="c">// give it away like any other port</span>
} });

<span class="c">// the other device, with the same code: ordinary port code</span>
far({ code, onPort(port) {
  port.postMessage({ do: "add" });
  port.onmessage = ({ data }) => show(data.count);
} });`,
    async setup(stage, ui) {
      const farBox = stage.box("far", { html: `<div class="here"><div class="box-title">Another device</div><p class="small muted">Nobody yet. Open the link on a phone, or let a stand-in play the part.</p></div>` });
      const me = logBox(stage, "page", "This page, in the middle", `<p class="small" data-code style="margin:0 0 .4rem" hidden></p>`);
      await stage.frame("tool", {
        title: "Counter, a sandboxed frame", color: "yellow",
        script: () => {
          const colours = ["#f5b700", "#e0364c", "#0e9f8e", "#7a5cff"];
          let count = 0, c = 0;
          const big = document.createElement("p");
          big.style.cssText = "font:800 2rem/1 system-ui;margin:0 0 .4rem;display:flex;align-items:center;gap:.5rem";
          big.innerHTML = '<span style="width:.6em;height:.6em;border-radius:50%;display:inline-block"></span><span>0</span>';
          document.getElementById("log").before(big);
          const show = () => { big.firstChild.style.background = colours[c]; big.lastChild.textContent = count; };
          show();
          on("port", (data, ports) => {
            const port = ports[0];
            log("given a port. I do not know where it goes.");
            port.onmessage = ({ data: msg }) => {
              tell("asked");
              if (msg.do === "add") { count++; log("asked to add one"); }
              if (msg.do === "colour") { c = (c + 1) % colours.length; log("asked for another colour"); }
              show();
              port.postMessage({ count, colour: colours[c] });
              tell("replied");
            };
          });
        },
      });
      if (!("RTCPeerConnection" in self)) {
        me.say("no WebRTC in this browser");
        ui.unsupported("This browser does not support WebRTC (RTCPeerConnection).");
        return;
      }
      const codeEl = me.node.querySelector("[data-code]");
      let line = null, code = null, watch = null, replyTimer = null, alive = true;
      stage.cleanup(() => { alive = false; clearInterval(watch); clearTimeout(replyTimer); line?.close(); });
      stage.on((name, data) => {
        if (name !== "tool") return;
        if (data.wire === "asked") { stage.pulse("air", "far"); stage.pulse("port", "page"); }
        if (data.wire === "replied") { stage.pulse("port", "tool"); clearTimeout(replyTimer); replyTimer = setTimeout(() => { if (alive) stage.pulse("air", "page"); }, 180); }
      });
      const WORDS = { waiting: "waiting for the other device", found: "the other device is here, connecting directly", direct: "connected directly — the server is out of it", gone: "the other device hung up", failed: "could not connect" };
      let standIn, add, colour, hang;
      ui.button("Open a line for another device", (btn) => {
        btn.disabled = true;
        code = [...crypto.getRandomValues(new Uint8Array(6))].map((b) => "abcdefghjkmnpqrstuvwxyz23456789"[b % 31]).join("");
        const url = `${location.origin}/far/#${code}`;
        codeEl.hidden = false;
        codeEl.innerHTML = `Code <strong>${code}</strong>. On a phone: <a href="${url}" target="_blank" rel="noopener">${location.host}/far/#${code}</a>`;
        farBox.node.innerHTML = `<div class="here" style="display:flex;gap:.6rem;align-items:flex-start"><a href="${url}" target="_blank" rel="noopener" data-qr style="flex:none;width:6.6rem;line-height:0;border-radius:6px;overflow:hidden">${qrSvg(url, { label: "QR code for " + url })}</a><div><div class="box-title">Another device</div><p class="small muted" style="margin:0">Scan this with a phone, or let a stand-in play the part.</p></div></div>`;
        standIn.disabled = false;
        line = far({
          code, host: true,
          onState(state) {
            me.say(WORDS[state] || state);
            if (state === "gone") { stage.cut("air"); stage.cut("port"); add.disabled = colour.disabled = true; }
          },
          async onPort(port) {
            if (!farBox.frame) { farBox.node.dataset.link = "up"; farBox.node.innerHTML = `<div class="here"><div class="box-title">Another device</div><p class="small">Connected. It's a real device, so its screen isn't shown here.</p></div>`; }
            stage.cable("air", "far", "page", "teal", "rtc");
            await stage.transfer("page", "tool", { color: "yellow", label: "bridge port", duration: 640 });
            if (!alive) return port.close();
            stage.post("tool", { cmd: "port" }, [port]);
            stage.cable("port", "page", "tool", "yellow", "port");
            me.say("transferred the far port to the counter");
            standIn.disabled = true; hang.disabled = false;
            if (farBox.frame) add.disabled = colour.disabled = false;
          },
        });
        watch = setInterval(() => { if (!me.node.isConnected) { clearInterval(watch); line?.close(); } }, 1000);
      }, false, true);
      standIn = ui.button("Use a stand-in for the other device", async (btn) => {
        btn.disabled = true;
        await embed(farBox, `/far/?embed=1#${code}`, "A stand-in for another device");
      }, true);
      add = ui.button("Other device: add one", () => stage.post("far", { cmd: "add" }), true);
      colour = ui.button("Other device: change the colour", () => stage.post("far", { cmd: "colour" }), true);
      hang = ui.button("Hang up", (btn) => { line?.close(); line = null; stage.cut("air"); stage.cut("port"); btn.disabled = add.disabled = colour.disabled = true; me.say("closed the connection"); }, true);
    },
  },
  {
    id: "socket",
    title: "One connection to the server, shared by every tab",
    blurb: "Ten tabs of the same site usually means ten connections to the server. Here no tab has one. A SharedWorker holds the only WebSocket, and each tab holds a port to the worker. A tab speaks by posting to its port. The worker numbers each question, and the answer with that number goes back down the port of the tab that asked, so replies are never mixed up. Close a tab and the worker notices and carries on. Drop the connection and the worker opens another and asks again anything that was not answered. The tabs have no code for any of that. The two boxes on the outside are real pages of this site, and the link opens a third in a real tab that joins the same socket.",
    tour: { steps: [
      ["Connect both tabs to the SharedWorker", "Each tab opens a port to the SharedWorker. Neither tab opens a WebSocket; the worker holds the only one."],
      ["Tab one: say hello", "Tab one posts to its port. The worker sends it on the only socket, and the server's answer comes back to tab one alone."],
      ["Tab two: say hello", "Tab two does the same, on the same socket."],
      ["Close tab one", "Tab one is destroyed. The worker notices, and the socket stays open for the other."],
      ["Drop the connection", "The worker's socket is closed, as a failed network would close it. The worker opens another. Tab two did nothing and was told nothing.", 2600],
      ["Tab two: say hello", "Tab two posts to the same port as before, and the answer arrives over the new socket."],
    ] },
    code: `<span class="c">// every tab</span>
const { port } = new SharedWorker("/socket-worker.js");
port.postMessage({ say: "hello" });
port.onmessage = ({ data }) => show(data.answer);

<span class="c">// the worker: one socket, and a note of who asked what</span>
port.onmessage = ({ data }) => {
  const id = ++ids;
  pending.set(id, { port, text: data.say });
  if (socket?.readyState === 1) socket.send(JSON.stringify({ id, text: data.say }));
};
socket.onmessage = ({ data }) => {
  const { id, text } = JSON.parse(data);
  const waiter = pending.get(id); if (!waiter) return;
  pending.delete(id);
  waiter.port.postMessage({ answer: text });
};
<span class="c">// a dropped connection: open another and ask again what is still waiting</span>
socket.onclose = () => setTimeout(connect, 300);`,
    async setup(stage, ui) {
      const one = stage.box("tab1", { kind: "iframe" });
      const hub = stage.box("worker", { kind: "shared", url: "/patterns/socket-worker.js", html: `<div class="here"><div class="box-title">SharedWorker</div><p class="small" style="margin:0 0 .3rem">Sockets it has opened: <strong data-opened>0</strong></p><p class="small" style="margin:0 0 .3rem">Open now: <strong data-open>0</strong></p><p class="small" style="margin:0">Tabs on it: <strong data-tabs>none</strong></p></div>` });
      const two = stage.box("tab2", { kind: "iframe" });
      if (!("SharedWorker" in self)) {
        hub.node.querySelector(".here").insertAdjacentHTML("beforeend", `<p class="small muted">This browser has no SharedWorker.</p>`);
        ui.unsupported("This browser does not support SharedWorker.");
        return;
      }
      // This page only watches. It is not one of the tabs.
      const watch = new SharedWorker("/patterns/socket-worker.js").port;
      watch.onmessage = ({ data }) => {
        if (!hub.node.isConnected) return watch.close();
        const { state } = data; if (!state) return;
        hub.node.querySelector("[data-opened]").textContent = state.opened;
        hub.node.querySelector("[data-open]").textContent = state.open ? 1 : 0;
        hub.node.querySelector("[data-tabs]").textContent = state.tabs.join(", ") || "none";
      };
      watch.postMessage({ watch: true });
      stage.cleanup(() => { watch.postMessage({ unwatch: true }); watch.close(); });
      await Promise.all([embed(one, "/patterns/tab.html?cable=c1&manual=1", "A tab of this site"), embed(two, "/patterns/tab.html?cable=c2&manual=1", "Another tab of this site")]);
      let joined = 0, alive = true;
      stage.cleanup(() => { alive = false; });
      let b1, b2, close1, dropBtn;
      ui.button("Connect both tabs to the SharedWorker", async (btn) => {
        btn.disabled = true;
        await Promise.all([
          stage.transfer("tab1", "worker", { color: "red", label: "tab1 port", duration: 580 }),
          stage.transfer("tab2", "worker", { color: "teal", label: "tab2 port", duration: 580 }),
        ]);
        if (!alive) return;
        stage.post("tab1", { cmd: "connect" });
        stage.post("tab2", { cmd: "connect" });
      }, false, true);
      b1 = ui.button("Tab one: say hello", () => stage.post("tab1", { cmd: "say" }), true);
      b2 = ui.button("Tab two: say hello", () => stage.post("tab2", { cmd: "say" }), true);
      close1 = ui.button("Close tab one", (btn) => { stage.remove("tab1"); btn.disabled = b1.disabled = true; }, true);
      dropBtn = ui.button("Drop the connection", () => watch.postMessage({ drop: true }), true);
      stage.on((name, data) => {
        if (data.wire === "answer" && data.cable) return stage.pulse(data.cable, "worker");
        if (data.wire !== "joined") return;
        stage.cable(name === "tab1" ? "c1" : "c2", name, "worker", name === "tab1" ? "red" : "teal");
        if (++joined >= 2) b1.disabled = b2.disabled = close1.disabled = dropBtn.disabled = false;
      });
      ui.link("Open a third tab for real", "/patterns/tab.html");
    },
  },
  {
    id: "audio",
    title: "A worker that plays music while this page is frozen",
    blurb: "Sound is made on a thread of its own, and that thread accepts a port. This page starts an audio processor and a worker, gives each one end of a channel, and steps away. The worker writes the tune and sends each note straight to the audio thread, which plays it and says so. Freeze this page for three seconds: the buttons stop working and its counter stops, but the music keeps time because none of it passes through here. The audio thread has no DOM, no timers and no network. A port is the only way to reach it, and anything that holds the other end can.",
    code: `const node = new AudioWorkletNode(audio, "bell");
const { port1, port2 } = new MessageChannel();
composerWorker.postMessage({}, [port1]);
node.port.postMessage({}, [port2]);        <span class="c">// the audio thread now holds a port</span>

<span class="c">// the worker, every beat. The page is not involved.</span>
port.postMessage({ freq: 440 });`,
    async setup(stage, ui) {
      const me = logBox(stage, "page", "This page", `<p class="small" style="margin:0 0 .4rem">Main thread ticks: <strong data-ticks>0</strong></p>`);
      const box = stage.box("composer", { kind: "worker", url: "blob:", html: `<canvas style="width:100%;height:100%;display:block" aria-label="The composer worker, painted by the worker itself"></canvas>` });
      stage.box("audio", { kind: "worklet", url: "blob:", html: `<div class="here"><div class="box-title">The audio thread</div><p class="small muted" style="margin:0">No DOM, no timers, no network. It turns numbers into sound 48,000 times a second, and it has one port.</p></div>` });
      const ticks = me.node.querySelector("[data-ticks]");
      let n = 0, audio = null, bellUrl = null;
      if (!("AudioWorkletNode" in self) || !("OffscreenCanvas" in self) || typeof HTMLCanvasElement.prototype.transferControlToOffscreen !== "function") {
        me.say("this browser lacks an AudioWorklet or OffscreenCanvas transfer");
        ui.unsupported("This browser lacks AudioWorklet or OffscreenCanvas transfer.");
        return;
      }
      const canvas = box.node.querySelector("canvas");
      const ratio = Math.min(2, devicePixelRatio || 1);
      canvas.width = Math.max(160, box.node.clientWidth) * ratio;
      canvas.height = Math.max(120, box.node.clientHeight) * ratio;
      const workerUrl = URL.createObjectURL(new Blob([`(${composer})()`], { type: "text/javascript" }));
      const worker = new Worker(workerUrl);
      const surface = canvas.transferControlToOffscreen();
      const look = { color: getComputedStyle(document.documentElement).getPropertyValue("--teal").trim(), panel: getComputedStyle(box.node).backgroundColor, ink: getComputedStyle(box.node).color };
      worker.postMessage({ surface, look }, [surface]);
      let pendingPort = null, alive = true;
      const stop = () => { pendingPort?.close(); pendingPort = null; worker.postMessage({ stop: true }); audio?.close(); audio = null; if (bellUrl) { URL.revokeObjectURL(bellUrl); bellUrl = null; } };
      const beat = setInterval(() => { if (!ticks.isConnected) { clearInterval(beat); stop(); worker.terminate(); return; } ticks.textContent = ++n; }, 100);
      stage.cleanup(() => { alive = false; clearInterval(beat); stop(); worker.terminate(); URL.revokeObjectURL(workerUrl); });
      const count = () => new Promise((resolve) => { worker.onmessage = ({ data }) => resolve(data.played); worker.postMessage({ count: true }); });
      let freeze, resumeBtn, quiet;
      ui.button("Start the music", async (btn) => {
        btn.disabled = true;
        try {
          audio = new AudioContext();
          const resuming = audio.resume();
          bellUrl = URL.createObjectURL(new Blob([BELL], { type: "text/javascript" }));
          await audio.audioWorklet.addModule(bellUrl);
          if (!alive) return;
          const node = new AudioWorkletNode(audio, "bell", { outputChannelCount: [2] });
          const volume = audio.createGain(); volume.gain.value = 0.5;
          node.connect(volume).connect(audio.destination);
          await Promise.all([
            stage.transfer("page", "composer", { color: "yellow", label: "port1", duration: 640 }),
            stage.transfer("page", "audio", { color: "yellow", label: "port2", duration: 640 }),
          ]);
          if (!alive) return;
          const { port1, port2 } = new MessageChannel();
          node.port.postMessage({}, [port2]);
          await Promise.race([resuming, new Promise((r) => setTimeout(r, 250))]);
          if (audio.state === "running") worker.postMessage({}, [port1]);
          else pendingPort = port1;
        } catch (err) { btn.disabled = false; return me.say("could not start: " + err.message); }
        stage.cable("notes", "composer", "audio", "teal", "port1 ↔ port2");
        quiet.disabled = false;
        if (audio.state === "running") {
          freeze.disabled = false;
          me.say("introduced the worker directly to the audio thread");
        } else {
          resumeBtn.hidden = false;
          me.say("the browser paused audio until a real tap — press Tap to resume audio");
        }
      }, false, true);
      freeze = ui.button("Freeze this page for 3 seconds", async (btn) => {
        btn.disabled = true;
        try {
          const before = await count();
          const mine = n;
          me.say("frozen");
          await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 30)));
          const until = performance.now() + 3000;
          while (performance.now() < until) { /* the main thread is stuck here */ }
          const after = await count();
          me.say(`3 s frozen: I ticked ${n - mine} times, the audio thread played ${after - before} notes`);
        } finally { if (alive && audio && audio.state === "running") btn.disabled = false; }
      }, true);
      resumeBtn = ui.button("Tap to resume audio", async (btn) => {
        if (!audio) return;
        try {
          await audio.resume();
          if (audio.state === "running") {
            if (pendingPort) { worker.postMessage({}, [pendingPort]); pendingPort = null; }
            btn.hidden = true; freeze.disabled = false; me.say("audio resumed — notes are playing directly from the worker");
          }
        } catch (err) { me.say("could not resume audio: " + err.message); }
      }, false);
      resumeBtn.hidden = true;
      quiet = ui.button("Stop the music", (btn) => { stop(); stage.cut("notes"); btn.disabled = freeze.disabled = true; resumeBtn.hidden = true; me.say("stopped"); }, true);
    },
  },
];
