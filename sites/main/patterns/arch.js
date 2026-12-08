// Off-main-thread architecture patterns: an actor graph where the UI thread is
// just another peer, untrusted plugin UI streamed as Remote DOM without an
// iframe, and a direct Worker-to-Worker media pipeline over OffscreenCanvas.
// Same stage and conventions as demos.js and threads.js.

const panelBox = (stage, name, { title, kind = "window", url = null, color = null, extra = "" } = {}) => {
  const dot = color
    ? `<span style="display:inline-block;width:.75em;height:.75em;border-radius:50%;background:${color};margin-right:.45rem;vertical-align:-.06em" aria-hidden="true"></span>`
    : "";
  const box = stage.box(name, {
    kind,
    url,
    html: `<div class="here"><div class="box-title">${dot}${title}</div>${extra}<ul class="log" role="log" aria-live="polite"></ul></div>`,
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

const spawnWorker = (fn, registry) => {
  const url = URL.createObjectURL(new Blob([`(${fn})()`], { type: "text/javascript" }));
  const worker = new Worker(url);
  registry.push({ worker, url });
  return worker;
};

const teardownWorkers = (registry) => {
  for (const entry of registry) {
    try { entry.worker.terminate(); } catch {}
    try { URL.revokeObjectURL(entry.url); } catch {}
  }
  registry.length = 0;
};

// ---------------------------------------------------------------------------
// Pattern 1: Actor Model on the Web (UI thread as just another peer actor)
// ---------------------------------------------------------------------------

function stateActorWorker() {
  const peers = new Map();
  let version = 0;

  const wire = (name, port) => {
    peers.set(name, port);
    port.onmessage = ({ data }) => {
      if (!data) return;
      if (name === "ui" && data.type === "SOLVE") {
        const compute = peers.get("compute");
        if (!compute) return;
        postMessage({ trace: "log", text: `received SOLVE(${data.limit}) from UI` });
        compute.postMessage({ type: "COUNT_PRIMES", limit: data.limit });
        postMessage({ trace: "pulse", cable: "state-compute", from: "state", color: "teal", label: `SOLVE(${data.limit})` });
      } else if (name === "compute" && data.type === "PRIMES_RESULT") {
        version++;
        const snapshot = { version, limit: data.limit, count: data.count, ms: data.ms };
        postMessage({ trace: "log", text: `v${version}: ${data.count} primes from Compute` });
        const storage = peers.get("storage");
        if (storage) {
          storage.postMessage({ type: "SAVE", version, snapshot });
          postMessage({ trace: "pulse", cable: "state-storage", from: "state", color: "teal", label: `save v${version}` });
        }
        const ui = peers.get("ui");
        if (ui) {
          ui.postMessage({ type: "RENDER", state: snapshot });
          postMessage({ trace: "pulse", cable: "ui-state", from: "state", color: "yellow", label: `render v${version}` });
        }
      } else if (name === "storage" && data.type === "SAVED") {
        postMessage({ trace: "log", text: `Storage persisted v${data.version}` });
        const ui = peers.get("ui");
        if (ui) ui.postMessage({ type: "PERSISTED", version: data.version });
      }
    };
  };

  onmessage = (event) => {
    if (event.data && event.data.hookup && event.ports[0]) {
      wire(event.data.hookup, event.ports[0]);
      postMessage({ trace: "log", text: `lookup("${event.data.hookup}") wired` });
    }
  };
}

function computeActorWorker() {
  let statePort = null;

  const countPrimes = (limit) => {
    if (limit < 2) return 0;
    const sieve = new Uint8Array(limit + 1);
    let count = 0;
    for (let i = 2; i <= limit; i++) {
      if (!sieve[i]) {
        count++;
        for (let j = i * i; j <= limit; j += i) sieve[j] = 1;
      }
    }
    return count;
  };

  onmessage = (event) => {
    const data = event.data || {};
    if (data.hookup === "state" && event.ports[0]) {
      statePort = event.ports[0];
      statePort.onmessage = ({ data: msg }) => {
        if (!msg || msg.type !== "COUNT_PRIMES") return;
        const t0 = performance.now();
        const count = countPrimes(msg.limit);
        const ms = Math.max(1, Math.round(performance.now() - t0));
        statePort.postMessage({ type: "PRIMES_RESULT", limit: msg.limit, count, ms });
        postMessage({ trace: "log", text: `counted ${count} primes in ${ms}ms` });
        postMessage({ trace: "pulse", cable: "state-compute", from: "compute", color: "teal", label: `${count} primes` });
      };
      postMessage({ trace: "log", text: 'lookup("state") wired' });
    } else if (data.cmd === "burn") {
      const target = Number(data.ms) || 450;
      const t0 = performance.now();
      while (performance.now() - t0 < target) { /* deliberate synchronous CPU burn */ }
      postMessage({ trace: "burn-done", ms: Math.round(performance.now() - t0) });
    }
  };
}

function storageActorWorker() {
  let statePort = null;
  const journal = [];

  onmessage = (event) => {
    const data = event.data || {};
    if (data.hookup === "state" && event.ports[0]) {
      statePort = event.ports[0];
      statePort.onmessage = ({ data: msg }) => {
        if (!msg || msg.type !== "SAVE") return;
        journal.push(msg.snapshot);
        statePort.postMessage({ type: "SAVED", version: msg.version, total: journal.length });
        postMessage({ trace: "saved", version: msg.version, count: msg.snapshot.count });
        postMessage({ trace: "pulse", cable: "state-storage", from: "storage", color: "teal", label: `saved v${msg.version}` });
      };
      postMessage({ trace: "log", text: 'lookup("state") wired' });
    }
  };
}

// ---------------------------------------------------------------------------
// Pattern 2: Remote DOM over a MessagePort (untrusted plugin UI, no iframe)
// ---------------------------------------------------------------------------

function textToolsPluginWorker() {
  let uiPort = null;
  let doc = "Port Authority rocks";
  let shouted = false;

  // Verify the worker genuinely has zero DOM or document access.
  const hasDom = typeof document !== "undefined" || typeof window !== "undefined";
  postMessage({ trace: "log", text: hasDom ? "DOM exposed" : "sandboxed: no window, no document, no cookies" });

  const renderTree = () => {
    const words = doc.trim().split(/\s+/).filter(Boolean).length;
    return [
      { type: "Badge", text: shouted ? `${words} words · SHOUTING` : `${words} words` },
      { type: "Button", id: "shout", label: shouted ? "lowercase" : "UPPERCASE" },
    ];
  };

  onmessage = (event) => {
    if (event.data && event.data.cmd === "port" && event.ports[0]) {
      uiPort = event.ports[0];
      postMessage({ trace: "log", text: "received UI port from host" });
      uiPort.onmessage = ({ data }) => {
        if (!data) return;
        if (data.type === "mount") {
          doc = String(data.doc || doc);
          shouted = false;
          postMessage({ trace: "log", text: "mounted semantic Badge + Button tree" });
          uiPort.postMessage({ type: "tree", nodes: renderTree() });
        } else if (data.type === "event" && data.event === "click" && data.id === "shout") {
          shouted = !shouted;
          doc = shouted ? "PORT AUTHORITY ROCKS!" : "Port Authority rocks";
          postMessage({ trace: "log", text: `handled click("shout") -> ${doc}` });
          uiPort.postMessage({ type: "tree", doc, nodes: renderTree() });
        }
      };
    }
  };
}

function hostilePluginWorker() {
  let uiPort = null;
  postMessage({ trace: "log", text: "sandboxed: no window, no document, no cookies" });

  onmessage = (event) => {
    if (event.data && event.data.cmd === "port" && event.ports[0]) {
      uiPort = event.ports[0];
      postMessage({ trace: "log", text: "received UI port; probing host renderer" });
      uiPort.onmessage = ({ data }) => {
        if (!data) return;
        if (data.type === "attack") {
          postMessage({ trace: "log", text: "sending script tag + onclick payload" });
          uiPort.postMessage({
            type: "tree",
            nodes: [
              { type: "script", text: "alert(1)" },
              { type: "Button", id: "phish", label: "Click me", onclick: "steal(document.cookie)" },
            ],
          });
        } else if (data.type === "event") {
          postMessage({ trace: "log", text: `received inert click("${data.id}") — no script ran` });
        }
      };
    }
  };
}

// ---------------------------------------------------------------------------
// Pattern 3: Worker-to-Worker media pipeline with zero main-thread hops
// ---------------------------------------------------------------------------

function sourceMediaWorker() {
  let outPort = null;
  let timer = null;
  let seq = 0;
  let busy = false;
  const w = 260;
  const h = 120;
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext("2d");

  const tick = async () => {
    if (!outPort || busy) return;
    busy = true;
    try {
      const n = ++seq;
      const t = n * 0.14;
      ctx.fillStyle = "#0f1c3f";
      ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = "rgba(255,255,255,0.16)";
      ctx.lineWidth = 2;
      const sx = ((n * 5) % (w + 40)) - 20;
      ctx.beginPath();
      ctx.moveTo(sx, 0);
      ctx.lineTo(sx - 28, h);
      ctx.stroke();

      const palette = ["#f5b700", "#0e9f8e", "#e0364c", "#ffffff"];
      for (let i = 0; i < 4; i++) {
        ctx.fillStyle = palette[i];
        const x = w * 0.5 + Math.cos(t + i * 1.57) * w * 0.34;
        const y = h * 0.5 + Math.sin(t * 1.3 + i * 1.57) * h * 0.31;
        ctx.beginPath();
        ctx.arc(x, y, 11 + i * 3, 0, Math.PI * 2);
        ctx.fill();
      }
      const frame = await createImageBitmap(canvas);
      outPort.postMessage({ frame, seq: n }, [frame]);
      if (n === 1 || n % 12 === 0) {
        postMessage({ trace: "src", seq: n, moved: frame.width === 0 });
      }
    } catch (err) {
      postMessage({ trace: "err", message: String(err && err.message || err) });
    } finally {
      busy = false;
    }
  };

  onmessage = (event) => {
    const { cmd } = event.data || {};
    if (cmd === "init" && event.ports[0]) {
      outPort = event.ports[0];
      postMessage({ trace: "ready" });
    } else if (cmd === "start") {
      if (timer) clearInterval(timer);
      tick();
      timer = setInterval(tick, 40);
    } else if (cmd === "stop") {
      clearInterval(timer);
      timer = null;
    }
  };
}

function filterMediaWorker() {
  let inPort = null;
  let outPort = null;
  let mode = "duotone";
  let canvas = null;
  let ctx = null;
  let busy = false;
  let queued = null;

  const process = async (data) => {
    const { frame, seq } = data;
    try {
      if (!canvas) {
        canvas = new OffscreenCanvas(frame.width, frame.height);
        ctx = canvas.getContext("2d", { willReadFrequently: true });
      }
      ctx.drawImage(frame, 0, 0);
      frame.close();
      const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const px = img.data;
      if (mode === "invert") {
        for (let i = 0; i < px.length; i += 4) {
          px[i] = 255 - px[i];
          px[i + 1] = 255 - px[i + 1];
          px[i + 2] = 255 - px[i + 2];
        }
      } else {
        // Deep teal shadows (#083344) to warm gold highlights (#f5b700).
        for (let i = 0; i < px.length; i += 4) {
          const t = ((px[i] * 77 + px[i + 1] * 150 + px[i + 2] * 29) >> 8) / 255;
          px[i] = 8 + t * 237;
          px[i + 1] = 51 + t * 132;
          px[i + 2] = 68 - t * 68;
        }
      }
      ctx.putImageData(img, 0, 0);
      const out = await createImageBitmap(canvas);
      outPort.postMessage({ frame: out, seq, mode }, [out]);
      if (seq === 1 || seq % 12 === 0) {
        postMessage({ trace: "flt", seq, mode });
      }
    } catch (err) {
      try { frame.close(); } catch {}
      postMessage({ trace: "err", message: String(err && err.message || err) });
    }
  };

  const pump = async () => {
    if (busy || !queued) return;
    busy = true;
    while (queued) {
      const next = queued;
      queued = null;
      await process(next);
    }
    busy = false;
  };

  onmessage = (event) => {
    const data = event.data || {};
    if (data.cmd === "init" && event.ports.length >= 2) {
      inPort = event.ports[0];
      outPort = event.ports[1];
      inPort.onmessage = ({ data: msg }) => {
        if (!msg || !msg.frame) return;
        if (queued && queued.frame) {
          try { queued.frame.close(); } catch {}
        }
        queued = msg;
        pump();
      };
      postMessage({ trace: "ready" });
    } else if (data.cmd === "filter" && data.mode) {
      mode = data.mode;
      postMessage({ trace: "mode", mode });
    }
  };
}

function renderMediaWorker() {
  let ctx = null;
  let inPort = null;
  let rendered = 0;

  const paintStandby = () => {
    if (!ctx) return;
    const { width: w, height: h } = ctx.canvas;
    ctx.fillStyle = "#0f1c3f";
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = "#f5b700";
    ctx.font = "700 13px ui-monospace, Menlo, monospace";
    ctx.fillText("OffscreenCanvas owned by", 14, 48);
    ctx.fillText("Render Worker (ready)", 14, 68);
    ctx.fillStyle = "#9aa6cf";
    ctx.font = "11px ui-monospace, Menlo, monospace";
    ctx.fillText("press Start to stream frames", 14, 92);
  };

  onmessage = (event) => {
    const data = event.data || {};
    if (data.cmd === "init" && data.canvas && event.ports[0]) {
      ctx = data.canvas.getContext("2d");
      inPort = event.ports[0];
      paintStandby();
      inPort.onmessage = ({ data: msg }) => {
        if (!msg || !msg.frame) return;
        try {
          ctx.drawImage(msg.frame, 0, 0, ctx.canvas.width, ctx.canvas.height);
        } finally {
          msg.frame.close();
        }
        rendered++;
        ctx.fillStyle = "rgba(11, 19, 48, 0.84)";
        ctx.fillRect(8, 8, 174, 24);
        ctx.fillStyle = "#f5b700";
        ctx.font = "700 12px ui-monospace, Menlo, monospace";
        ctx.fillText(`frame #${rendered} · ${msg.mode}`, 14, 24);
        if (rendered === 1 || rendered % 10 === 0) {
          postMessage({ trace: "rnd", rendered, mode: msg.mode });
        }
      };
      postMessage({ trace: "ready" });
    } else if (data.cmd === "count") {
      postMessage({ trace: "count", reqId: data.reqId, rendered });
    }
  };
}

// ---------------------------------------------------------------------------
// Exported pattern definitions
// ---------------------------------------------------------------------------

export const archPatterns = [
  {
    id: "actors",
    title: "Actor Model on the Web: treat the UI thread as just another actor",
    blurb: "Most web apps hang workers off the main thread like helper subroutines, so every message between state, compute and storage bounces back through the UI thread. Paul Lewis and Surma flipped that model in their 2018 Chrome Dev Summit talk (and <code>PolymerLabs/actor-helpers</code>, later used in PROXX): treat the UI thread as just one peer actor. A tiny bootstrapper wires <code>hookup()</code> and <code>lookup()</code> by creating <code>MessageChannel</code>s and transferring ends straight to the workers. After startup, State, Compute and Storage talk peer-to-peer with zero main-thread hops, and a stalled Compute worker won't drop a single UI frame.",
    code: `<span class="c">// bootstrapper: wire direct actor-to-actor MessageChannels, then step back</span>
function link(actorA, nameB, actorB, nameA) {
  const { port1, port2 } = new MessageChannel();
  actorA.postMessage({ hookup: nameB }, [port1]);
  actorB.postMessage({ hookup: nameA }, [port2]);
}

link(uiActor, "state", stateWorker, "ui");
link(stateWorker, "compute", computeWorker, "state");
link(stateWorker, "storage", storageWorker, "state");

<span class="c">// inside State Actor: talk directly to Compute and Storage, 0 main-thread hops</span>
uiPort.onmessage = ({ data }) =&gt; {
  if (data.type === "SOLVE") computePort.postMessage({ type: "COUNT_PRIMES", limit: data.limit });
};
computePort.onmessage = ({ data }) =&gt; {
  storagePort.postMessage({ type: "SAVE", snapshot: data });
  uiPort.postMessage({ type: "RENDER", state: data });
};`,
    tour: {
      steps: [
        ["Wire actors via hookup()", "The bootstrapper creates three MessageChannels and transfers their ends directly to UI, State, Compute and Storage. From here on, the worker actors talk peer-to-peer.", 1800],
        ["UI dispatches SOLVE", "UI sends SOLVE(25,000) to State. State delegates directly to Compute, persists the result directly to Storage, and pushes a view model back to UI with zero main-thread hops between workers.", 2200],
        ["Block Compute Actor", "Compute burns 450ms synchronously on its own thread. Watch the UI Actor's requestAnimationFrame counter keep ticking smoothly without dropping frames.", 2400],
        ["Dispatch second action", "Once Compute unblocks, a second job runs cleanly through State, Compute and Storage, writing snapshot v2.", 2000],
      ],
      then: "The UI thread stayed a peer actor throughout: it never relayed a single State-to-Compute or State-to-Storage message. Press Start again to replay it.",
    },
    async setup(stage, ui) {
      const uiBox = panelBox(stage, "ui", {
        title: "UI Actor (main thread)",
        kind: "window",
        color: "var(--yellow)",
        extra: `<p class="small" style="margin:0 0 .2rem">UI frames: <strong data-frames>1</strong> (<span data-fps>60</span> fps)</p>
          <p class="small" style="margin:0 0 .2rem">View: <strong data-view>waiting to wire</strong></p>
          <p class="small muted" style="margin:0 0 .35rem">Main-thread hops (Compute↔State↔Storage): <strong data-hops>0</strong></p>`,
      });
      const stateBox = panelBox(stage, "state", {
        title: "State Actor",
        kind: "worker",
        url: "blob:",
        color: "var(--yellow)",
      });
      const computeBox = panelBox(stage, "compute", {
        title: "Compute Actor",
        kind: "worker",
        url: "blob:",
        color: "var(--teal)",
        extra: `<p class="small" style="margin:0 0 .25rem">Status: <strong data-status>ready</strong></p>`,
      });
      const storageBox = panelBox(stage, "storage", {
        title: "Storage Actor",
        kind: "worker",
        url: "blob:",
        color: "var(--teal)",
        extra: `<p class="small" style="margin:0 0 .25rem">Snapshot: <strong data-ver>none yet</strong></p>`,
      });

      const framesEl = uiBox.node.querySelector("[data-frames]");
      const fpsEl = uiBox.node.querySelector("[data-fps]");
      const viewEl = uiBox.node.querySelector("[data-view]");
      const computeStatus = computeBox.node.querySelector("[data-status]");
      const storageVer = storageBox.node.querySelector("[data-ver]");

      stateBox.say("idle — waiting for hookup()");
      computeBox.say("idle — waiting for hookup()");
      storageBox.say("idle — waiting for hookup()");
      uiBox.say("UI actor running rAF loop");

      const workers = [];
      const stateWorker = spawnWorker(stateActorWorker, workers);
      const computeWorker = spawnWorker(computeActorWorker, workers);
      const storageWorker = spawnWorker(storageActorWorker, workers);

      let alive = true;
      let uiPort = null;
      let uiFrames = 1;
      let fpsFrames = 0;
      let lastFpsTs = performance.now();
      let rafId = 0;
      let burnFramesBefore = 0;
      let nextLimit = 40000;

      const tick = (now) => {
        if (!alive) return;
        uiFrames++;
        fpsFrames++;
        framesEl.textContent = String(uiFrames);
        if (now - lastFpsTs >= 300) {
          const fps = Math.max(1, Math.round((fpsFrames * 1000) / (now - lastFpsTs)));
          fpsEl.textContent = String(fps);
          fpsFrames = 0;
          lastFpsTs = now;
        }
        rafId = requestAnimationFrame(tick);
      };
      rafId = requestAnimationFrame(tick);

      stage.cleanup(() => {
        alive = false;
        cancelAnimationFrame(rafId);
        uiPort?.close();
        teardownWorkers(workers);
      });

      let dispatchBtn, burnBtn, secondBtn;

      // Workers send lightweight trace notifications purely so the stage can
      // animate pulses and mirror worker logs; app traffic stays on the ports.
      stateWorker.onmessage = ({ data }) => {
        if (!alive || !data) return;
        if (data.trace === "log") stateBox.say(data.text);
        if (data.trace === "pulse") stage.pulse(data.cable, data.from, { color: data.color, label: data.label, duration: 640 });
      };
      computeWorker.onmessage = ({ data }) => {
        if (!alive || !data) return;
        if (data.trace === "log") computeBox.say(data.text);
        if (data.trace === "pulse") stage.pulse(data.cable, data.from, { color: data.color, label: data.label, duration: 640 });
        if (data.trace === "burn-done") {
          const painted = Math.max(1, uiFrames - burnFramesBefore);
          computeStatus.textContent = "ready";
          computeBox.say(`recovered after ${data.ms}ms synchronous burn`);
          uiBox.say(`UI painted ${painted} frames while Compute was frozen (${data.ms}ms)`);
          burnBtn.disabled = false;
          secondBtn.disabled = false;
        }
      };
      storageWorker.onmessage = ({ data }) => {
        if (!alive || !data) return;
        if (data.trace === "log") storageBox.say(data.text);
        if (data.trace === "pulse") stage.pulse(data.cable, data.from, { color: data.color, label: data.label, duration: 640 });
        if (data.trace === "saved") {
          storageVer.textContent = `v${data.version} (${data.count.toLocaleString()} primes)`;
          storageBox.say(`saved snapshot #${data.version} off main thread`);
        }
      };

      // Step 1: wire peer-to-peer ports via hookup() & lookup()
      ui.button("Wire actors via hookup() and lookup()", async (btn) => {
        btn.disabled = true;
        const uiState = new MessageChannel();
        const stateCompute = new MessageChannel();
        const stateStorage = new MessageChannel();

        await Promise.all([
          stage.transfer("ui", "state", { color: "yellow", label: "state port", duration: 680 }),
          stage.transfer("state", "compute", { color: "teal", label: "compute port", duration: 680 }),
          stage.transfer("state", "storage", { color: "teal", label: "storage port", duration: 680 }),
        ]);
        if (!alive) {
          uiState.port1.close(); uiState.port2.close();
          stateCompute.port1.close(); stateCompute.port2.close();
          stateStorage.port1.close(); stateStorage.port2.close();
          return;
        }

        uiPort = uiState.port1;
        uiPort.onmessage = ({ data }) => {
          if (!alive || !data) return;
          if (data.type === "RENDER") {
            const s = data.state;
            viewEl.textContent = `${s.count.toLocaleString()} primes (v${s.version})`;
            uiBox.say(`rendered v${s.version}: ${s.count.toLocaleString()} primes in ${s.ms}ms`);
            if (s.version >= 1) burnBtn.disabled = false;
          } else if (data.type === "PERSISTED") {
            uiBox.say(`State confirmed Storage v${data.version} (0 UI hops)`);
          }
        };

        stateWorker.postMessage({ hookup: "ui" }, [uiState.port2]);
        stateWorker.postMessage({ hookup: "compute" }, [stateCompute.port1]);
        computeWorker.postMessage({ hookup: "state" }, [stateCompute.port2]);
        stateWorker.postMessage({ hookup: "storage" }, [stateStorage.port1]);
        storageWorker.postMessage({ hookup: "state" }, [stateStorage.port2]);

        stage.cable("ui-state", "ui", "state", "yellow", "ui ↔ state");
        stage.cable("state-compute", "state", "compute", "teal", "state ↔ compute");
        stage.cable("state-storage", "state", "storage", "teal", "state ↔ storage");

        viewEl.textContent = "connected";
        uiBox.say("bootstrapper handed off 3 channels and stepped out");
        dispatchBtn.disabled = false;
      }, false, true);

      // Step 2: UI dispatches an action
      dispatchBtn = ui.button("UI dispatches SOLVE (25,000)", (btn) => {
        btn.disabled = true;
        uiBox.say("dispatched SOLVE(25,000) to State");
        uiPort.postMessage({ type: "SOLVE", limit: 25000 });
        stage.pulse("ui-state", "ui", { color: "yellow", label: "SOLVE", duration: 620 });
      }, true);

      // Step 3: block Compute Actor for 450ms while UI stays smooth
      burnBtn = ui.button("Block Compute Actor for 450ms", (btn) => {
        btn.disabled = true;
        burnFramesBefore = uiFrames;
        computeStatus.textContent = "BLOCKED (450ms)";
        computeBox.say("running 450ms synchronous CPU burn...");
        uiBox.say("Compute frozen — UI actor still painting");
        computeWorker.postMessage({ cmd: "burn", ms: 450 });
      }, true);

      // Step 4: dispatch another action after recovery
      secondBtn = ui.button("Dispatch second action after recovery", () => {
        const limit = nextLimit;
        nextLimit += 10000;
        uiBox.say(`dispatched SOLVE(${limit.toLocaleString()}) after recovery`);
        uiPort.postMessage({ type: "SOLVE", limit });
        stage.pulse("ui-state", "ui", { color: "yellow", label: "SOLVE", duration: 620 });
      }, true);
    },
  },

  {
    id: "remote-dom",
    title: "Untrusted plugin UI without an iframe (Remote DOM over a port)",
    blurb: "Embedding third-party extensions in an <code>&lt;iframe&gt;</code> gives you security, but you get an awkward rectangular box that fights your theme, layout and keyboard focus. Shopify's <code>remote-dom</code> (for Checkout UI Extensions), Figma's dual-context plugins and Paul Kinlan's <a href=\"https://aifoc.us/extensible-web-apps/\">extensible web app experiments</a> take another route: run the plugin headless inside a Web Worker with zero DOM, zero <code>window</code> and zero cookies, and let it stream semantic UI descriptions (<code>Badge</code>, <code>Button</code>, <code>Meter</code>) down a <code>MessagePort</code>. The host renders native, theme-matched elements through a strict allowlist.",
    code: `<span class="c">// plugin worker: zero DOM, streams semantic UI descriptions</span>
port.postMessage({
  type: "tree",
  nodes: [
    { type: "Badge", text: "3 words" },
    { type: "Button", id: "shout", label: "UPPERCASE" },
  ],
});

<span class="c">// host page: strict allowlist renderer — native CSS, zero innerHTML</span>
const ALLOWED = new Set(["Badge", "Button", "Meter"]);
function mountNode(node, port) {
  if (!ALLOWED.has(node.type)) return null;  <span class="c">// blocks &lt;script&gt;, &lt;img&gt;, &lt;iframe&gt;</span>
  if (node.type === "Button") {
    const btn = document.createElement("button");
    btn.textContent = String(node.label);    <span class="c">// onclick &amp; unknown props ignored</span>
    btn.onclick = () =&gt; port.postMessage({ event: "click", id: node.id });
    return btn;
  }
}`,
    tour: {
      steps: [
        ["Give both Worker plugins UI ports", "The host spawns two headless Web Workers — neither has window, document or cookies — and transfers a UI MessagePort to each.", 1800],
        ["Text Tools Plugin mounts native UI", "The Text Tools worker posts a semantic tree of Badge and Button descriptors. The host mounts real, theme-matched HTML controls directly inside its own slot.", 2000],
        ["Click the plugin's native button", "Clicking the rendered UPPERCASE button sends a click event back down the port. The worker transforms the text and streams back an updated UI tree.", 2200],
        ["Hostile Plugin tries script tag and onclick", "The hostile worker sends a script node and a Button carrying an inline onclick attribute. The host allowlist drops the script tag and strips onclick — zero XSS.", 2400],
      ],
      then: "You can click the rendered button inside the Host App box directly to toggle the text back and forth.",
    },
    async setup(stage, ui) {
      const hostBox = panelBox(stage, "host", {
        title: "Host App (native UI slot)",
        kind: "window",
        color: "var(--yellow)",
        extra: `<p class="small" style="margin:0 0 .25rem">Document: <strong data-doc>Port Authority rocks</strong></p>
          <div class="remote-slot" data-slot style="display:flex;flex-wrap:wrap;gap:.35rem;align-items:center;min-height:2rem;padding:.3rem .45rem;margin-bottom:.35rem;border:1.5px dashed var(--line);border-radius:8px;background:var(--paper)"><span class="small muted">No plugin UI mounted yet</span></div>`,
      });
      const pluginBox = panelBox(stage, "plugin", {
        title: "Text Tools Plugin (Worker)",
        kind: "worker",
        url: "blob:",
        color: "var(--teal)",
      });
      const hostileBox = panelBox(stage, "hostile", {
        title: "Hostile Plugin (Worker)",
        kind: "worker",
        url: "blob:",
        color: "var(--red)",
      });

      const docEl = hostBox.node.querySelector("[data-doc]");
      const slotEl = hostBox.node.querySelector("[data-slot]");
      hostBox.say("allowlist ready: Badge, Button, Meter");

      const workers = [];
      const pluginWorker = spawnWorker(textToolsPluginWorker, workers);
      const hostileWorker = spawnWorker(hostilePluginWorker, workers);

      let alive = true;
      let goodPort = null;
      let badPort = null;
      let currentDoc = "Port Authority rocks";

      stage.cleanup(() => {
        alive = false;
        goodPort?.close();
        badPort?.close();
        teardownWorkers(workers);
      });

      pluginWorker.onmessage = ({ data }) => {
        if (!alive || !data) return;
        if (data.trace === "log") pluginBox.say(data.text);
      };
      hostileWorker.onmessage = ({ data }) => {
        if (!alive || !data) return;
        if (data.trace === "log") hostileBox.say(data.text);
      };

      const ALLOWED_TYPES = new Set(["Badge", "Button", "Meter"]);
      const ALLOWED_PROPS = {
        Badge: new Set(["text"]),
        Button: new Set(["id", "label"]),
        Meter: new Set(["label", "value", "max"]),
      };

      // Shared allowlist renderer used for every plugin without exception.
      const sanitiseAndBuild = (nodes, { port, cableId, color, accent }) => {
        const blocked = [];
        const stripped = [];
        const built = [];
        for (const node of Array.isArray(nodes) ? nodes : []) {
          if (!node || typeof node !== "object") continue;
          const type = String(node.type || "");
          if (!ALLOWED_TYPES.has(type)) {
            blocked.push(type || "unknown");
            continue;
          }
          const allowedProps = ALLOWED_PROPS[type];
          for (const key of Object.keys(node)) {
            if (key !== "type" && !allowedProps.has(key)) stripped.push(key);
          }
          if (type === "Badge") {
            const span = document.createElement("span");
            span.textContent = String(node.text ?? "");
            span.style.cssText = "display:inline-flex;align-items:center;padding:.18rem .5rem;border-radius:999px;font:700 .72rem/1.2 var(--mono);background:color-mix(in oklab, var(--teal) 18%, var(--panel));border:1.5px solid var(--teal);color:var(--ink)";
            built.push(span);
          } else if (type === "Button") {
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = `tiny ${accent ? "accent" : "quiet"}`;
            btn.textContent = String(node.label ?? "Action");
            const id = String(node.id ?? "");
            btn.dataset.remoteId = id;
            btn.addEventListener("click", () => {
              if (!alive || !port) return;
              port.postMessage({ type: "event", event: "click", id });
              stage.pulse(cableId, "host", { color, label: `click: ${id}`, duration: 580 });
              hostBox.say(`clicked native button -> sent click("${id}")`);
            });
            built.push(btn);
          } else if (type === "Meter") {
            const wrap = document.createElement("span");
            wrap.style.cssText = "display:inline-flex;align-items:center;gap:.3rem;font:700 .72rem/1 var(--mono)";
            const meter = document.createElement("meter");
            meter.min = 0;
            meter.max = Math.max(1, Number(node.max) || 100);
            meter.value = Math.max(0, Number(node.value) || 0);
            wrap.append(document.createTextNode(String(node.label ?? "")), meter);
            built.push(wrap);
          }
        }
        return { built, blocked, stripped };
      };

      let mountBtn, clickBtn, attackBtn;

      // Step 1: hand UI ports to both headless Worker plugins
      ui.button("Give both Worker plugins UI ports", async (btn) => {
        btn.disabled = true;
        const goodCh = new MessageChannel();
        const badCh = new MessageChannel();

        await Promise.all([
          stage.transfer("host", "plugin", { color: "teal", label: "ui port", duration: 680 }),
          stage.transfer("host", "hostile", { color: "red", label: "ui port", duration: 680 }),
        ]);
        if (!alive) {
          goodCh.port1.close(); goodCh.port2.close();
          badCh.port1.close(); badCh.port2.close();
          return;
        }

        goodPort = goodCh.port1;
        badPort = badCh.port1;

        goodPort.onmessage = ({ data }) => {
          if (!alive || !data || data.type !== "tree") return;
          stage.pulse("host-plugin", "plugin", { color: "teal", label: "UI tree", duration: 660 });
          if (typeof data.doc === "string") {
            currentDoc = data.doc;
            docEl.textContent = currentDoc;
          }
          const { built } = sanitiseAndBuild(data.nodes, {
            port: goodPort,
            cableId: "host-plugin",
            color: "teal",
            accent: true,
          });
          slotEl.replaceChildren(...built);
          if (typeof data.doc === "string") {
            hostBox.say(`updated document: "${currentDoc}"`);
            attackBtn.disabled = false;
          } else {
            hostBox.say(`mounted ${built.length} native elements (no iframe)`);
            clickBtn.disabled = false;
          }
        };

        badPort.onmessage = ({ data }) => {
          if (!alive || !data || data.type !== "tree") return;
          stage.pulse("host-hostile", "hostile", { color: "red", label: "evil tree", duration: 720 });
          const { built, blocked, stripped } = sanitiseAndBuild(data.nodes, {
            port: badPort,
            cableId: "host-hostile",
            color: "red",
            accent: false,
          });
          // Keep the good plugin's slot clean; confirm sanitised node has zero inline handlers.
          const hasInline = built.some((el) => el.getAttribute("onclick") !== null);
          const blockedDesc = blocked.length ? `<${blocked[0]}>` : "unknown";
          const strippedDesc = stripped.length ? stripped.join(", ") : "none";
          hostBox.say(`blocked ${blockedDesc} tag; stripped ${strippedDesc} handler — ${hasInline ? "FAIL" : "0 XSS"}`);
          hostileBox.say("host dropped script tag and stripped onclick");
        };

        pluginWorker.postMessage({ cmd: "port" }, [goodCh.port2]);
        hostileWorker.postMessage({ cmd: "port" }, [badCh.port2]);

        stage.cable("host-plugin", "host", "plugin", "teal", "UI port");
        stage.cable("host-hostile", "host", "hostile", "red", "UI port");

        hostBox.say("wired 2 headless worker plugins");
        mountBtn.disabled = false;
      }, false, true);

      // Step 2: Text Tools Plugin mounts native UI
      mountBtn = ui.button("Text Tools Plugin mounts native UI", (btn) => {
        btn.disabled = true;
        goodPort.postMessage({ type: "mount", doc: currentDoc });
        stage.pulse("host-plugin", "host", { color: "teal", label: "mount", duration: 560 });
      }, true);

      // Step 3: click the plugin's real rendered native button
      clickBtn = ui.button("Click the plugin's native button", () => {
        const renderedBtn = slotEl.querySelector("button[data-remote-id='shout']");
        if (renderedBtn) {
          renderedBtn.click();
        } else {
          goodPort.postMessage({ type: "event", event: "click", id: "shout" });
          stage.pulse("host-plugin", "host", { color: "teal", label: "click: shout", duration: 580 });
        }
      }, true);

      // Step 4: Hostile Plugin tries injecting <script> and onclick
      attackBtn = ui.button("Hostile Plugin tries script tag and onclick", () => {
        badPort.postMessage({ type: "attack" });
        stage.pulse("host-hostile", "host", { color: "red", label: "probe", duration: 520 });
      }, true);
    },
  },

  {
    id: "media-pipeline",
    title: "Worker-to-Worker media pipeline with zero main-thread hops",
    blurb: "Browser video and image editors like Photopea, Riverside and CapCut Web can't afford to bounce pixels through the main thread every frame. Hand a same-origin <code>&lt;canvas&gt;</code> straight to a Render Worker with <code>transferControlToOffscreen()</code>, then wire Source Worker → Filter Worker → Render Worker directly with two <code>MessageChannel</code>s. Each <code>ImageBitmap</code> transfers zero-copy from worker to worker and never touches the main thread — even when you freeze this page for 800ms, the pipeline keeps painting.",
    code: `<span class="c">// main thread: hand canvas to Render Worker and wire src -&gt; flt -&gt; rnd</span>
const offscreen = canvas.transferControlToOffscreen();
const srcToFlt = new MessageChannel(), fltToRnd = new MessageChannel();

srcWorker.postMessage({ cmd: "init" }, [srcToFlt.port1]);
fltWorker.postMessage({ cmd: "init" }, [srcToFlt.port2, fltToRnd.port1]);
rndWorker.postMessage({ cmd: "init", canvas: offscreen }, [offscreen, fltToRnd.port2]);

<span class="c">// Filter Worker: process frame, close input GPU bitmap, transfer output</span>
inPort.onmessage = async ({ data: { frame, seq } }) =&gt; {
  ctx.drawImage(frame, 0, 0);
  frame.close();                                 <span class="c">// release GPU memory</span>
  applyFilter(ctx);
  const out = await createImageBitmap(canvas);
  outPort.postMessage({ frame: out, seq }, [out]);
};`,
    tour: {
      steps: [
        ["Wire workers and hand off OffscreenCanvas", "This page hands its canvas drawing surface directly to the Render Worker via transferControlToOffscreen(), and connects Source to Filter and Filter to Render with direct MessageChannels.", 1900],
        ["Start live Worker-to-Worker pipeline", "Source generates 25fps frames, transfers each ImageBitmap straight to Filter (duotone), which transfers the filtered bitmap straight to Render. Zero frames touch the main thread.", 2200],
        ["Switch filter to invert", "A single tiny control message flips Filter Worker to invert mode. The pixel stream stays entirely off the main thread.", 1800],
        ["Freeze main thread for 800ms", "This page locks its own main thread in a real 800ms busy-wait. Watch the frame counter painted on the canvas keep climbing while the page is completely frozen.", 2400],
      ],
      then: "Try freezing the main thread again or toggling the filter back to duotone — every pixel stays inside the three-worker chain.",
    },
    async setup(stage, ui) {
      const pageBox = panelBox(stage, "page", {
        title: "This page (displays canvas)",
        kind: "window",
        color: "var(--yellow)",
        extra: `<canvas width="260" height="120" style="width:100%;height:auto;max-height:5.3rem;display:block;border-radius:6px;border:1.5px solid var(--line);background:#0f1c3f;margin-bottom:.3rem" aria-label="Live frames painted directly by the Render Worker via OffscreenCanvas"></canvas>
          <p class="small" style="margin:0 0 .25rem">Main-thread frames touched: <strong data-hops>0</strong> · Rendered: <strong data-rendered>waiting</strong></p>`,
      });
      const srcBox = panelBox(stage, "src", {
        title: "Source Worker",
        kind: "worker",
        url: "blob:",
        color: "var(--yellow)",
      });
      const fltBox = panelBox(stage, "flt", {
        title: "Filter Worker",
        kind: "worker",
        url: "blob:",
        color: "var(--teal)",
        extra: `<p class="small" style="margin:0 0 .25rem">Mode: <strong data-mode>duotone</strong></p>`,
      });
      const rndBox = panelBox(stage, "rnd", {
        title: "Render Worker",
        kind: "worker",
        url: "blob:",
        color: "var(--red)",
      });

      const canvas = pageBox.node.querySelector("canvas");
      const renderedEl = pageBox.node.querySelector("[data-rendered]");
      const modeEl = fltBox.node.querySelector("[data-mode]");

      if (
        !("OffscreenCanvas" in self) ||
        typeof HTMLCanvasElement.prototype.transferControlToOffscreen !== "function" ||
        typeof createImageBitmap !== "function"
      ) {
        pageBox.say("This browser cannot transfer OffscreenCanvas to a worker.");
        ui.unsupported("This browser does not support OffscreenCanvas transfer and ImageBitmap in workers.");
        return;
      }

      srcBox.say("waiting for output port");
      fltBox.say("waiting for input and output ports");
      rndBox.say("waiting for OffscreenCanvas");
      pageBox.say("canvas idle on main thread");

      const workers = [];
      const srcWorker = spawnWorker(sourceMediaWorker, workers);
      const fltWorker = spawnWorker(filterMediaWorker, workers);
      const rndWorker = spawnWorker(renderMediaWorker, workers);

      let alive = true;
      let mode = "duotone";
      let countSeq = 0;
      const pendingCounts = new Map();

      const askCount = () => new Promise((resolve) => {
        if (!alive) return resolve(0);
        const reqId = ++countSeq;
        pendingCounts.set(reqId, resolve);
        rndWorker.postMessage({ cmd: "count", reqId });
      });

      stage.cleanup(() => {
        alive = false;
        for (const resolve of pendingCounts.values()) resolve(0);
        pendingCounts.clear();
        teardownWorkers(workers);
      });

      let startBtn, filterBtn, freezeBtn;

      srcWorker.onmessage = ({ data }) => {
        if (!alive || !data) return;
        if (data.trace === "ready") srcBox.say("wired direct port to Filter Worker");
        if (data.trace === "src") {
          srcBox.say(`sent frame #${data.seq}${data.moved ? " (zero-copy moved)" : ""}`);
          stage.pulse("src-flt", "src", { color: "yellow", label: "ImageBitmap", duration: 500 });
        }
        if (data.trace === "err") srcBox.say(`error: ${data.message}`);
      };

      fltWorker.onmessage = ({ data }) => {
        if (!alive || !data) return;
        if (data.trace === "ready") fltBox.say("wired Source → Filter → Render");
        if (data.trace === "mode") fltBox.say(`switched filter to ${data.mode}`);
        if (data.trace === "flt") {
          fltBox.say(`filtered #${data.seq} (${data.mode}), closed input`);
          stage.pulse("flt-rnd", "flt", { color: "yellow", label: "filtered", duration: 500 });
        }
        if (data.trace === "err") fltBox.say(`error: ${data.message}`);
      };

      rndWorker.onmessage = ({ data }) => {
        if (!alive || !data) return;
        if (data.trace === "ready") rndBox.say("owns OffscreenCanvas and input port");
        if (data.trace === "rnd") {
          renderedEl.textContent = String(data.rendered);
          rndBox.say(`painted #${data.rendered} (${data.mode}), closed bitmap`);
          if (filterBtn.disabled) {
            filterBtn.disabled = false;
            freezeBtn.disabled = false;
          }
        }
        if (data.trace === "count") {
          const resolve = pendingCounts.get(data.reqId);
          if (resolve) {
            pendingCounts.delete(data.reqId);
            resolve(data.rendered);
          }
        }
      };

      // Step 1: transfer OffscreenCanvas and wire Source -> Filter -> Render
      ui.button("Wire workers and hand off OffscreenCanvas", async (btn) => {
        btn.disabled = true;
        const offscreen = canvas.transferControlToOffscreen();
        const srcToFlt = new MessageChannel();
        const fltToRnd = new MessageChannel();

        await Promise.all([
          stage.transfer("page", "rnd", { color: "red", label: "OffscreenCanvas", duration: 700 }),
          stage.transfer("src", "flt", { color: "yellow", label: "port1 / port2", duration: 700 }),
          stage.transfer("flt", "rnd", { color: "yellow", label: "port1 / port2", duration: 700 }),
        ]);
        if (!alive) {
          srcToFlt.port1.close(); srcToFlt.port2.close();
          fltToRnd.port1.close(); fltToRnd.port2.close();
          return;
        }

        srcWorker.postMessage({ cmd: "init" }, [srcToFlt.port1]);
        fltWorker.postMessage({ cmd: "init" }, [srcToFlt.port2, fltToRnd.port1]);
        rndWorker.postMessage({ cmd: "init", canvas: offscreen }, [offscreen, fltToRnd.port2]);

        stage.cable("src-flt", "src", "flt", "yellow", "ImageBitmap");
        stage.cable("flt-rnd", "flt", "rnd", "yellow", "filtered");
        stage.cable("page-rnd", "page", "rnd", "red", "canvas");

        pageBox.say("handed OffscreenCanvas to Render Worker; wired direct pipeline");
        startBtn.disabled = false;
      }, false, true);

      // Step 2: start the live 25fps Worker-to-Worker pipeline
      startBtn = ui.button("Start live Worker-to-Worker pipeline", (btn) => {
        btn.disabled = true;
        srcWorker.postMessage({ cmd: "start" });
        pageBox.say("pipeline running at 25fps (main-thread hops: 0)");
      }, true);

      // Step 3: switch filter mode directly in Filter Worker
      filterBtn = ui.button("Switch filter to invert", (btn) => {
        mode = mode === "duotone" ? "invert" : "duotone";
        modeEl.textContent = mode;
        fltWorker.postMessage({ cmd: "filter", mode });
        stage.transfer("page", "flt", { color: "teal", label: mode, duration: 480 });
        pageBox.say(`told Filter Worker to use ${mode}`);
        btn.textContent = mode === "invert" ? "Switch filter to duotone" : "Switch filter to invert";
      }, true);

      // Step 4: freeze the main thread for 800ms and prove frames kept painting
      freezeBtn = ui.button("Freeze main thread for 800ms", async (btn) => {
        btn.disabled = true;
        try {
          const before = await askCount();
          if (!alive) return;
          pageBox.say("freezing main thread for 800ms...");
          await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 25)));
          if (!alive) return;
          const end = performance.now() + 800;
          while (performance.now() < end) { /* main thread completely locked */ }
          const after = await askCount();
          if (!alive) return;
          const delta = Math.max(1, after - before);
          renderedEl.textContent = String(after);
          pageBox.say(`main thread froze 800ms — workers still rendered +${delta} frames with 0 main-thread hops!`);
        } finally {
          if (alive) btn.disabled = false;
        }
      }, true);
    },
  },
];

// ---------------------------------------------------------------------------
// Long-form pattern explanations (wired into deep.js)
// ---------------------------------------------------------------------------

export const archDeep = {
  actors: {
    how: [
      "The standard way people add a Web Worker is hub-and-spoke: the main thread creates Worker A and Worker B, receives a result from A, copies it into a message to B, and waits again. Every handoff stalls whenever the main thread is busy with layout, paint or input.",
      "Paul Lewis and Surma popularised a cleaner model at Chrome Dev Summit 2018 (and in <code>PolymerLabs/actor-helpers</code>, later shipped in PROXX): stop treating workers as helper subroutines and treat the UI thread as just another actor in the graph. Each actor owns its state privately and talks exclusively by passing messages, just like Erlang or Akka.",
      "A tiny bootstrapper runs once at startup. It creates a <code>MessageChannel</code> for each edge in your actor graph and transfers the ports directly into the actors (<code>hookup()</code> / <code>lookup()</code>). Once wired, the bootstrapper is out of the loop: State talks straight to Compute and Storage over direct worker-to-worker ports, with zero main-thread hops.",
      "When Compute hits a heavy synchronous calculation — like the 450ms burn in this demo — only Compute's thread stalls. The UI actor's <code>requestAnimationFrame</code> loop keeps hitting 60fps because the UI thread isn't mediating worker traffic or running application logic.",
    ],
    tryIt: [
      "Wire the actors first and watch the three port pills fly into place before the cables snap in.",
      "Dispatch SOLVE(25,000) and check the UI Actor box: State, Compute and Storage complete the whole chain with 0 main-thread hops.",
      "Press Block Compute Actor for 450ms and keep your eyes on the UI frames counter — it never pauses while Compute is frozen.",
    ],
    uses: [
      "Offline-first productivity apps where a State actor coordinates a search-index Compute worker and an OPFS/IndexedDB Storage worker without waking the UI thread.",
      "Games and simulations (like PROXX) where board logic, AI/solver work and UI rendering run as decoupled peers so input never janks.",
      "Client-side AI apps where an orchestration actor routes between a WebGPU/WASM inference worker, a local vector store worker and a thin UI actor.",
    ],
    traps: [
      "Don't create an actor per tiny module. Every extra Web Worker carries real startup memory (often several megabytes per thread) and structured-clone serialisation overhead — group cohesive domains into 2 to 4 coarse-grained actors.",
      "Debugging distributed async flows is genuinely harder than stepping through one synchronous store. Attach a correlation ID or trace log to actions early so you can reconstruct message order.",
      "Actors don't automatically notify peers when a worker crashes or terminates. Pair long-lived actor links with timeouts or health checks if an actor can fail independently.",
      "Because workers can't touch the DOM, keep the UI actor's view model flat and cheap to serialise so rendering diffs don't blow your frame budget on the main thread.",
    ],
    related: ["frozen", "media-pipeline", "introduce", "router"],
  },

  "remote-dom": {
    how: [
      "Giving third-party plugins their own UI on the web has always had a painful trade-off: run them in your page and you've handed over your cookies, DOM and user session to XSS; put them in a sandboxed <code>&lt;iframe&gt;</code> and you're stuck with a rigid box that can't match your typography, dark mode, popovers or layout flow.",
      "Remote DOM — used in production by Shopify's Checkout UI Extensions (<code>@remote-dom/core</code>), Figma's dual-context plugins and explored in Paul Kinlan's <a href=\"https://aifoc.us/extensible-web-apps/\">extensible web apps</a> work — splits execution from rendering. The untrusted plugin runs headless in a Web Worker (or a sandboxed cross-origin iframe with no visible box), where <code>window</code>, <code>document</code> and cookies don't exist.",
      "Instead of touching the DOM directly, the plugin streams a minimal, serialised tree of semantic components (<code>Badge</code>, <code>Button</code>, <code>Meter</code>) down a <code>MessagePort</code>. The host app owns the real DOM and maps each allowed component to native, theme-matched elements, wiring click and input events back over the same port.",
      "Because the host runs a strict component and prop allowlist — and never touches <code>innerHTML</code> — a hostile plugin that tries to send a <code>&lt;script&gt;</code> tag or an inline <code>onclick</code> handler gets silently rejected before anything hits the document.",
    ],
    tryIt: [
      "Mount the Text Tools Plugin and inspect the Host App box: the Badge and UPPERCASE button use this site's native CSS without an iframe anywhere.",
      "Click the rendered UPPERCASE button directly inside the Host App box (or press Next) to see the click event round-trip to the Worker and update the host's document.",
      "Trigger the Hostile Plugin and check the log: the script tag is dropped and the onclick attribute is stripped before mounting.",
    ],
    uses: [
      "Checkout, CMS and dashboard extension slots where third-party partners need native-looking controls that inherit your design system and dark mode.",
      "Editor sidebars and tool palettes (like Figma or text-tool plugins) where community scripts shouldn't be able to read user tokens or scrape unrelated page content.",
      "AI-generated or agent-supplied micro-UIs where you want rich interactive cards rendered safely from a bounded component vocabulary.",
    ],
    traps: [
      "A same-origin Blob Worker still runs under your origin for <code>fetch()</code> and IndexedDB unless you restrict it with CSP or host plugin code on a separate sandboxed origin. For genuinely hostile third-party code, pair Remote DOM with a sandboxed cross-origin worker/iframe boundary or strict CSP (<code>connect-src 'none'</code>).",
      "Don't sneak raw HTML strings, arbitrary <code>style</code> objects or unvalidated <code>href</code> URLs (like <code>javascript:</code>) through your allowlist — every prop you allow is part of your attack surface.",
      "Remote DOM is asynchronous across a port, so it's a poor fit for 60fps drag handles, synchronous layout reads (<code>getBoundingClientRect</code>) or rich text editors. Reserve it for declarative UI trees and discrete user events.",
      "Keep the component protocol small and versioned. Re-implementing the entire HTML DOM over <code>postMessage</code> recreates most of the complexity you were trying to avoid.",
    ],
    related: ["attenuate", "canvas", "actors", "functions"],
  },

  "media-pipeline": {
    how: [
      "In a naive browser video or photo editor, frames bounce back and forth across the main thread: decode in Worker A, post to main thread, post to Filter Worker B, post back to main thread to draw on <code>&lt;canvas&gt;</code>. The moment the user scrolls, opens a menu or runs heavy UI JS, the main thread drops frames.",
      "You can cut the main thread out of the pixel path completely. Call <code>canvas.transferControlToOffscreen()</code> once on your page's <code>&lt;canvas&gt;</code> and transfer the resulting <code>OffscreenCanvas</code> straight to a Render Worker. Then wire Source Worker → Filter Worker → Render Worker directly with two <code>MessageChannel</code>s.",
      "Each frame moves from Source to Filter and Filter to Render as a transferred <code>ImageBitmap</code> (or WebCodecs <code>VideoFrame</code> in full video pipelines). Transferring moves ownership in zero-copy memory between same-process workers, and because the Render Worker commits frames straight to the browser compositor, even an 800ms main-thread freeze drops zero frames.",
      "Notice the critical discipline inside every stage: call <code>frame.close()</code> the instant you've drawn an incoming <code>ImageBitmap</code>. Bitmaps live in GPU/graphics memory that JavaScript's garbage collector doesn't track tightly — forget to close them and you'll chew through VRAM in seconds.",
    ],
    tryIt: [
      "Wire the pipeline and watch the OffscreenCanvas pill fly to the Render Worker while the two direct worker-to-worker channels snap into place.",
      "Start the pipeline and switch the filter between invert and duotone: only a tiny mode string leaves the main thread while 25fps bitmaps stay strictly inside the workers.",
      "Press Freeze main thread for 800ms and watch the frame counter painted on the canvas keep ticking right through the freeze.",
    ],
    uses: [
      "Browser-based video editors and recorders (like Riverside or CapCut Web) chaining WebCodecs decode, WebGL/WebGPU effects and encode without main-thread stalls.",
      "Real-time camera pipelines applying background blur, colour grading or face-tracking overlays off the UI thread.",
      "Live image editors and chart/GIS tile renderers (like Photopea) streaming compositor-ready surfaces while keeping complex toolbars responsive.",
    ],
    traps: [
      "Always call <code>frame.close()</code> (and close dropped frames when skipping backlog). Unclosed <code>ImageBitmap</code> and <code>VideoFrame</code> handles leak GPU memory fast and can crash the tab.",
      "Keep <code>transferControlToOffscreen()</code> strictly to same-origin Dedicated Workers. Sending a transferred <code>OffscreenCanvas</code> to a cross-origin or sandboxed <code>&lt;iframe&gt;</code> crashes the frame's renderer process in Chrome.",
      "If Source produces frames faster than Filter can process them, don't let messages pile up in the port queue — drop stale frames or use explicit back-pressure credits so latency doesn't balloon.",
      "Once you call <code>transferControlToOffscreen()</code>, the main thread can never call <code>getContext()</code> or resize that canvas directly again; send resize messages to the Render Worker instead.",
    ],
    related: ["frozen", "actors", "canvas", "zerocopy"],
  },
};

// ---------------------------------------------------------------------------
// Real-world usage snippets (wired into usage.js)
// ---------------------------------------------------------------------------

export const archUsage = {
  actors: {
    code: `<span class="c">// main.js: small bootstrapper that wires the actor graph once</span>
const state = new Worker("/actors/state.js", { type: "module" });
const search = new Worker("/actors/search.js", { type: "module" });
const db = new Worker("/actors/opfs-store.js", { type: "module" });

function connect(a, nameB, b, nameA) {
  const { port1, port2 } = new MessageChannel();
  a.postMessage({ hookup: nameB }, [port1]);
  b.postMessage({ hookup: nameA }, [port2]);
}

const uiToState = new MessageChannel();
state.postMessage({ hookup: "ui" }, [uiToState.port2]);
connect(state, "search", search, "state");
connect(state, "db", db, "state");

<span class="c">// UI actor only dispatches user intent and paints pushed view models</span>
searchInput.oninput = () =&gt; uiToState.port1.postMessage({ type: "QUERY", q: searchInput.value });
uiToState.port1.onmessage = ({ data }) =&gt; renderResults(data.hits);`,
    when: "A local-first notes app has full-text search indexing, IndexedDB/OPFS syncing and a dense virtualised editor. Rather than bouncing search results and database writes through the main thread, the bootstrapper wires a State worker directly to the Search and Storage workers over <code>MessageChannel</code>s. Typing stays snappy at 60fps even while Search re-indexes thousands of notes in the background.",
  },

  "remote-dom": {
    code: `<span class="c">// host checkout page: mount an untrusted discount plugin in a worker</span>
const plugin = new Worker("/sandbox/discount-plugin.js");
const { port1, port2 } = new MessageChannel();
plugin.postMessage({ cmd: "init", cartTotal: 4200 }, [port2]);

const COMPONENTS = {
  Badge: (props) =&gt; {
    const el = document.createElement("span");
    el.className = "checkout-badge";
    el.textContent = String(props.text || "");
    return el;
  },
  Button: (props) =&gt; {
    const el = document.createElement("button");
    el.className = "checkout-btn";
    el.textContent = String(props.label || "");
    el.onclick = () =&gt; port1.postMessage({ event: "click", id: String(props.id) });
    return el;
  },
};

port1.onmessage = ({ data }) =&gt; {
  const nodes = (data.nodes || [])
    .filter((n) =&gt; Object.hasOwn(COMPONENTS, n.type))
    .map((n) =&gt; COMPONENTS[n.type](n));
  extensionSlot.replaceChildren(...nodes);
};`,
    when: "An e-commerce checkout or document editor lets third-party developers add loyalty badges, promo buttons and status meters right inside the host layout. Running each extension headless in a worker and rendering only an allowlisted component tree over a <code>MessagePort</code> keeps your brand typography, focus order and dark mode intact while blocking untrusted scripts from touching payment inputs or cookies.",
  },

  "media-pipeline": {
    code: `<span class="c">// video editor: chain decode -&gt; shader filter -&gt; compositor canvas off-thread</span>
const preview = document.querySelector("#preview").transferControlToOffscreen();
const decodeToFx = new MessageChannel();
const fxToRender = new MessageChannel();

decoderWorker.postMessage({ cmd: "init" }, [decodeToFx.port1]);
fxWorker.postMessage({ cmd: "init" }, [decodeToFx.port2, fxToRender.port1]);
renderWorker.postMessage({ cmd: "init", canvas: preview }, [preview, fxToRender.port2]);

<span class="c">// UI sliders only send tiny parameter updates; pixels never touch this thread</span>
lutSelect.onchange = () =&gt; fxWorker.postMessage({ cmd: "lut", name: lutSelect.value });
timelineScrub.oninput = () =&gt; decoderWorker.postMessage({ cmd: "seek", ms: +timelineScrub.value });`,
    when: "A browser-based video editor or live podcast studio decodes incoming frames, runs colour grading or background blur, and paints a live preview canvas while the user drags timeline tracks and opens menus. Wiring Source → Filter → Render directly over <code>MessageChannel</code>s and handing the preview <code>&lt;canvas&gt;</code> to the Render Worker keeps playback locked to the display refresh rate even during heavy main-thread UI interactions.",
  },
};
