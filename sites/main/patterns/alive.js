// Knowing whether the other side of a port is still there. A port says nothing
// when its other end is destroyed, so each demo here adds a second port that
// carries health checks only, wired a different way each time.
import { sites } from "/_sites.js";
import { watch, listen, beat, whenReleased, hasCloseEvent } from "/alive.js";

const far = (stage, site, wiring, title, extra = "") =>
  stage.box("far", { src: `${sites[site]}/alive-far.html?wiring=${wiring}&title=${encodeURIComponent(title)}&color=${encodeURIComponent("#e0364c")}${extra}`, title });

const WORDS = {
  waiting: "Not connected",
  alive: "Alive",
  late: "Late",
  silent: "Silent: treat it as gone",
  paused: "Paused by the browser",
  closed: "Gone",
};

// The page's box: what it believes about the far side, and a short log.
function pageBox(stage, title, label = "The far side is") {
  const box = stage.box("page", { html: `<div class="here"><div class="box-title">${title}</div>
    <p class="small" style="margin:0 0 .2rem">${label}: <strong data-state>${WORDS.waiting}</strong></p>
    <p class="small muted" data-why style="margin:0 0 .4rem;min-height:1.3em"></p>
    <ul class="log" role="log" aria-live="polite"></ul></div>` });
  const ul = box.node.querySelector("ul");
  return {
    box,
    say(text) { const li = document.createElement("li"); li.textContent = text; ul.prepend(li); while (ul.children.length > 4) ul.lastChild.remove(); },
    show(state, why = "") { box.node.querySelector("[data-state]").textContent = WORDS[state] || state; box.node.querySelector("[data-why]").textContent = why; box.node.dataset.state = state; },
  };
}

// The buttons that make the far side go wrong, shared by the three wiring demos.
function troubles(stage, ui, me) {
  const ask = ui.button("Ask the price of tulips", () => { me.data.postMessage("tulips"); stage.pulse("data", "page"); }, true);
  const busy = ui.button("Far side: busy for 5 seconds", () => stage.post("far", { cmd: "stuck", ms: 5000 }), true);
  const close = ui.button("Far side: close its ports", () => stage.post("far", { cmd: "close" }), true);
  const gone = ui.button("Remove the far side", (b) => { stage.remove("far"); for (const x of [ask, busy, close, b]) x.disabled = true; }, true);
  return () => { for (const x of [ask, busy, close, gone]) x.disabled = false; };
}

function dataPort(stage, view) {
  const data = new MessageChannel();
  data.port1.onmessage = (e) => { view.say("answer: " + e.data); };
  return data;
}

export const aliveSignalsDemo = {
  id: "alive-signals",
  noAutoplay: true,
  title: "Which signal notices which ending, and how quickly",
  blurb: "Every way of detecting a dead far side, measured live in your browser. Each row creates a fresh same-origin context and wires all four signals at once — <code>pagehide</code> goodbye, 0.5 s pings, 0.5 s beats, and a Web Lock — then ends it in one way and times each detector. The last column checks the port <code>close</code> event, which was removed from the HTML spec in October 2026 and never shipped on by default.",
  code: `<span class="c">// the far side acquires a Web Lock before sharing its name</span>
const name = "alive-" + crypto.randomUUID();
navigator.locks.request(name, () => {
  parent.postMessage({ lock: name }, location.origin);
  return new Promise(() => {});  <span class="c">// held until this context dies</span>
});

<span class="c">// this page queues for the same lock — granted immediately when the holder dies</span>
await navigator.locks.request(name, () => {});
farSideIsGone();`,
  tour: { steps: [
    ["Run every row", "Each ending runs on a fresh far side and times every signal.", 30000],
  ], then: "Run any row again with its own button. These timings are from your browser right now." },
  async setup(stage, ui) {
    const ENDINGS = [
      ["remove", "The frame is removed from the page"],
      ["leave", "The frame navigates to another page"],
      ["close", "The far side calls close() on its ports"],
      ["worker", "A worker is terminated"],
      ["stuck", "A worker is busy for 4 seconds, then fine"],
    ];
    const COLS = ["goodbye", "pings", "beats", "lock", "close"];
    const table = stage.box("page", { wide: true, html: `<div class="here"><div class="box-title">This page, timing each signal</div>
      <div style="overflow-x:auto" tabindex="0"><table class="census" style="min-width:40rem"><thead><tr><th scope="col">How it ends</th><th scope="col">Goodbye on pagehide</th><th scope="col">Pings, 0.5 s, 3 misses</th><th scope="col">Beats, 0.5 s</th><th scope="col">Web Lock released</th><th scope="col">Port close event</th></tr></thead>
      <tbody>${ENDINGS.map(([id, label]) => `<tr data-row="${id}"><th scope="row">${label}</th>${COLS.map((c) => `<td data-col="${c}" class="no">not run</td>`).join("")}</tr>`).join("")}</tbody></table></div></div>` });
    const slot = stage.box("far", { kind: "iframe", html: `<div class="here"><div class="box-title">Nothing yet</div><p class="small">Each row creates a new far side here, then ends it.</p></div>` });
    const cell = (row, col, text, good) => { const td = table.node.querySelector(`[data-row="${row}"] [data-col="${col}"]`); if (td) { td.textContent = text; td.className = good ? "" : "no"; } };
    const secs = (ms) => ms < 1000 ? `${Math.max(0, Math.round(ms))} ms` : `${(ms / 1000).toFixed(1)} s`;
    let running = false, cancelled = false;
    const activeCleanups = new Set();
    stage.cleanup(() => { cancelled = true; for (const fn of activeCleanups) { try { fn(); } catch {} } activeCleanups.clear(); });

    async function run(ending) {
      if (cancelled) return;
      for (const c of COLS) cell(ending, c, "…", false);
      const seen = {};
      let t0 = 0, worker = null, frame = null, workerUrl = null;
      const mark = (col, text) => { if (t0 && !(col in seen) && !cancelled) { seen[col] = text ?? secs(performance.now() - t0); cell(ending, col, seen[col], true); } };
      const chans = [0, 1, 2, 3].map(() => new MessageChannel());
      let lockName;
      const inWorker = ending === "worker" || ending === "stuck";
      const abort = new AbortController();
      let pings = null, beats = null;
      const teardown = () => {
        pings?.stop(); beats?.stop(); abort.abort();
        for (const c of chans) { c.port1.close(); c.port2.close(); }
        if (worker) { worker.terminate(); worker = null; }
        if (workerUrl) { URL.revokeObjectURL(workerUrl); workerUrl = null; }
        frame?.remove(); frame = null;
      };
      activeCleanups.add(teardown);
      try {
        if (inWorker) {
          slot.node.innerHTML = `<div class="here"><div class="box-title">A worker</div><p class="small">Answering pings, sending beats, holding a lock.</p></div>`;
          slot.kind = "worker"; slot.url = "blob:"; stage.describe(slot);
          const src = `import { answer, beat, holdLock } from "${location.origin}/alive.js";
            let kept = [];
            onmessage = async ({ data, ports }) => {
              if (data && data.stuck) { const end = Date.now() + data.stuck; while (Date.now() < end); return; }
              kept = ports;
              answer(ports[1], { announce: false }); beat(ports[2], { every: 500, announce: false }); postMessage(await holdLock());
            };`;
          workerUrl = URL.createObjectURL(new Blob([src], { type: "text/javascript" }));
          worker = new Worker(workerUrl, { type: "module" });
          const got = new Promise((r) => (worker.onmessage = (e) => r(e.data)));
          worker.postMessage(0, chans.map((c) => c.port2));
          lockName = await got;
        } else {
          slot.kind = "iframe";
          slot.node.innerHTML = "";
          frame = document.createElement("iframe");
          frame.title = "The far side";
          frame.src = `/alive-far.html?wiring=all&every=500&title=${encodeURIComponent("The far side, this origin")}`;
          slot.node.append(frame);
          await new Promise((resolve) => { const off = stage.on((name, data) => { if (name === "far" && data.wire === "ready") { off(); resolve(); } }); });
          if (cancelled) return;
          const got = new Promise((resolve) => { const off = stage.on((name, data) => { if (name === "far" && data.wire === "lock") { off(); resolve(data.name); } }); });
          frame.contentWindow.postMessage({ cmd: "port" }, location.origin, chans.map((c) => c.port2));
          lockName = await got;
        }
        if (cancelled) return;
        chans[3].port1.onmessage = ({ data }) => { if (data.bye) mark("goodbye"); };
        if (inWorker) cell(ending, "goodbye", "none: a worker has no pagehide", false), (seen.goodbye = 1);
        const back = (col) => (state) => {
          if (!t0 || cancelled) return;
          if (state === "silent" || state === "closed") mark(col);
          if (state === "alive" && seen[col] && ending === "stuck" && !seen[col + "+"]) { seen[col + "+"] = 1; cell(ending, col, `${seen[col]}, then alive again`, true); }
        };
        pings = watch(chans[1].port1, { every: 500, misses: 3, closeEvent: false, onState: back("pings") });
        beats = listen(chans[2].port1, { closeEvent: false, onState: back("beats") });
        if (lockName && navigator.locks) whenReleased(lockName, { signal: abort.signal }).then(() => mark("lock"), () => {});
        else { cell(ending, "lock", "not in this browser", false); seen.lock = 1; }
        if (hasCloseEvent) chans[0].port1.addEventListener("close", () => mark("close"));
        chans[0].port1.start();
        await new Promise((r) => setTimeout(r, 1200));
        if (cancelled) return;
        t0 = performance.now();
        if (ending === "remove") { frame.remove(); slot.node.innerHTML = ""; }
        else if (ending === "leave") frame.contentWindow.postMessage({ cmd: "leave" }, location.origin);
        else if (ending === "close") frame.contentWindow.postMessage({ cmd: "close" }, location.origin);
        else if (ending === "stuck") worker.postMessage({ stuck: 4000 });
        else if (ending === "worker") worker.terminate();
        await new Promise((r) => setTimeout(r, ending === "stuck" ? 6500 : 4000));
        if (cancelled) return;
        t0 = 0;
        for (const col of COLS) if (!(col in seen)) cell(ending, col, col === "close" && !hasCloseEvent ? "not in this browser" : "nothing", false);
        slot.node.innerHTML = `<div class="here"><div class="box-title">Ended</div><p class="small">Each row creates a new far side here, then ends it.</p></div>`;
      } finally {
        teardown();
        activeCleanups.delete(teardown);
      }
    }

    ui.button("Run every row", async () => {
      if (running) return; running = true; for (const b of buttons) b.disabled = true;
      try { for (const [id] of ENDINGS) { if (cancelled) break; await run(id); } } finally { running = false; for (const b of buttons) b.disabled = false; }
    }, false, true);
    const buttons = ENDINGS.map(([id, label]) => ui.button("Run: " + label.toLowerCase(), async () => {
      if (running) return; running = true; for (const b of buttons) b.disabled = true;
      try { await run(id); } finally { running = false; for (const b of buttons) b.disabled = false; }
    }));
  },
};

export const alive = [
  {
    id: "health-pair",
    title: "Pair a work port with a health port to detect silence",
    blurb: "A <code>MessagePort</code> won't fire an event when its other end dies — posting into it silently queues into thin air. Send a second port alongside your work port solely for health checks (either request/reply pings or one-way heartbeats, plus a <code>pagehide</code> goodbye or a same-origin Web Lock). Your work protocol stays clean, and three missed pings let you treat the far side as gone.",
    code: `import { watch, answer } from "/alive.js";

<span class="c">// this page: work port + dedicated health port</span>
const data = new MessageChannel(), health = new MessageChannel();
frame.contentWindow.postMessage("ports", origin, [data.port2, health.port2]);
const watcher = watch(health.port1, { every: 1000, misses: 3,
  onState: (state) => state === "silent" || state === "closed" ? giveUp() : null });

<span class="c">// the far side</span>
onmessage = (e) => {
  if (e.origin !== expectedOrigin) return;
  const [data, health] = e.ports;
  data.onmessage = (m) => data.postMessage(price(m.data)); <span class="c">// zero health logic here</span>
  answer(health);  <span class="c">// answers pings, and says goodbye on pagehide</span>
};`,
    tour: { steps: [
      ["Connect", "This page creates two channels and transfers both a work port and a health port to the florist's origin. Pings start immediately on the health port."],
      ["Ask the price of tulips", "The work message and reply travel on the teal work port — the health port isn't touched."],
      ["Far side: busy for 5 seconds", "The far side blocks in a loop. One missed ping marks it late, three mark it silent; once the loop finishes it recovers to alive.", 7500],
      ["Remove the far side", "The frame unloads and sends a goodbye on the health port as it goes, so this page detects it straight away."],
    ] },
    async setup(stage, ui) {
      const box = far(stage, "florist", "pair", "Price list, on the florist's site");
      const view = pageBox(stage, "This page");
      await box.whenReady;
      const me = {};
      let watcher = null, alive = true;
      stage.cleanup(() => { alive = false; watcher?.stop(); me.health?.close(); me.data?.close(); });
      let enable;
      ui.button("Connect", async (b) => {
        b.disabled = true;
        await stage.transfer("page", "far", { color: "yellow", label: "work + health ports", duration: 680 });
        if (!alive) return;
        const data = dataPort(stage, view), health = new MessageChannel();
        me.data = data.port1; me.health = health.port1;
        stage.post("far", { cmd: "port" }, [data.port2, health.port2]);
        stage.cable("data", "page", "far", "teal", "work");
        stage.cable("health", "page", "far", "ink", "health");
        watcher = watch(health.port1, { every: 1000, misses: 3, onState: (state, why) => { view.show(state, why); view.say(state + (why ? ": " + why : "")); }, onPing: () => stage.pulse("health", "page") });
        view.say("transferred a work port and a health port");
        enable();
      }, false, true);
      enable = troubles(stage, ui, me);
    },
  },
  {
    id: "alive-restart",
    title: "Restart a hung worker and replay its pending work",
    blurb: "Give a worker a work port and a health port. If it locks up in an infinite loop or calls <code>close()</code>, three missed pings trigger a clean recovery: terminate the dead worker, spawn a fresh one, transfer new ports, and replay every unanswered request. Callers just get their answer slightly later.",
    code: `function start() {
  const worker = new Worker("/patterns/alive-worker.js", { type: "module" });
  const work = new MessageChannel(), health = new MessageChannel();
  worker.postMessage({ ports: true }, [work.port2, health.port2]);
  current = work.port1;                            <span class="c">// route work to the newest worker</span>
  work.port1.onmessage = ({ data }) => {
    const job = pending.get(data.id); if (!job) return;
    pending.delete(data.id); job.resolve(data.count);
  };
  const watcher = watch(health.port1, { every: 500, misses: 3, onState(state) {
    if (state !== "silent") return;
    watcher.stop(); health.port1.close(); work.port1.close(); worker.terminate();
    start();                                       <span class="c">// boot replacement worker</span>
    for (const [id, ask] of pending) {
      if (++ask.tries > 2) { pending.delete(id); ask.reject(new Error("worker keeps hanging")); }
      else current.postMessage({ id, n: ask.n });  <span class="c">// replay unanswered work</span>
    }
  } });
}`,
    tour: { steps: [
      ["Start the worker", "Starts worker #1 and transfers a work port and a health port to it."],
      ["Ask: primes below 5 million", "Sends a job on the work port and gets the prime count back."],
      ["Make the worker hang", "Puts worker #1 into an infinite loop so it stops answering both work and health pings.", 250],
      ["Ask: primes below 5 million", "This request queues in pending. After three missed pings, the page terminates worker #1, spawns worker #2, and replays the job.", 4500],
      ["Make the worker close itself", "The worker calls close() silently — three missed pings catch it and boot worker #3.", 3500],
    ] },
    async setup(stage, ui) {
      const view = pageBox(stage, "This page", "The worker is");
      const wbox = stage.box("worker", { kind: "worker", url: "/patterns/alive-worker.js", html: `<div class="here"><div class="box-title">Worker</div><p class="small" style="margin:0">Generation: <strong data-gen>not started</strong></p><p class="small" style="margin:0">Questions answered: <strong data-done>0</strong></p></div>` });
      const pending = new Map();
      let worker = null, work = null, health = null, healthPort = null, gen = 0, next = 0, done = 0, restartTimer = null, alive = true;
      stage.cleanup(() => {
        alive = false;
        clearTimeout(restartTimer);
        health?.stop();
        healthPort?.close();
        work?.close();
        worker?.terminate();
      });
      async function start() {
        if (!alive) return;
        gen++;
        wbox.node.querySelector("[data-gen]").textContent = gen;
        wbox.node.classList.remove("gone"); wbox.wrap.classList.remove("gone");
        await stage.transfer("page", "worker", { color: "yellow", label: "work + health ports", duration: 540 });
        if (!alive) return;
        worker = new Worker("/patterns/alive-worker.js", { type: "module" });
        const w = new MessageChannel(), h = new MessageChannel();
        worker.postMessage({ ports: true }, [w.port2, h.port2]);
        work = w.port1; healthPort = h.port1;
        work.onmessage = ({ data }) => {
          if (!pending.has(data.id)) return;
          pending.delete(data.id);
          wbox.node.querySelector("[data-done]").textContent = ++done;
          stage.pulse("work", "worker", { color: "teal", label: `ans #${data.id}`, duration: 480 });
          view.say(`answer #${data.id}: ${data.count.toLocaleString("en-GB")} primes below ${data.n.toLocaleString("en-GB")}`);
        };
        stage.cable("work", "page", "worker", "teal", "work");
        stage.cable("health", "page", "worker", "ink", "health");
        const mine = gen;
        health = watch(h.port1, { every: 500, misses: 3, onPing: () => stage.pulse("health", "page"), onPong: () => stage.pulse("health", "worker"), onState(state, why) {
          if (!alive || mine !== gen) return;
          view.show(state, why);
          if (state !== "silent") return;
          view.say(`worker ${mine} went silent — terminating and booting worker ${mine + 1}`);
          health.stop(); healthPort.close(); work.close(); worker.terminate();
          stage.cut("work"); stage.cut("health");
          restartTimer = setTimeout(async () => {
            if (!alive) return;
            await start();
            if (!alive) return;
            for (const [id, ask] of pending) { work.postMessage({ id, n: ask.n }); stage.pulse("work", "page", { color: "yellow", label: `replay #${id}`, duration: 520 }); view.say(`replayed #${id}`); }
          }, 350);
        } });
      }
      let askBtn, hangBtn, quitBtn;
      ui.button("Start the worker", async (btn) => {
        btn.disabled = true;
        await start();
        if (!alive) return;
        view.say("started worker 1 with a work port and a health port");
        askBtn.disabled = hangBtn.disabled = quitBtn.disabled = false;
      }, false, true);
      askBtn = ui.button("Ask: primes below 5 million", () => {
        const id = ++next, n = 5_000_000;
        pending.set(id, { n });
        work.postMessage({ id, n });
        stage.pulse("work", "page", { color: "ink", label: `job #${id}`, duration: 480 });
        view.say(`asked #${id}`);
      }, true);
      hangBtn = ui.button("Make the worker hang", () => { worker.postMessage({ hang: true }); view.say("sent worker into an infinite loop"); }, true);
      quitBtn = ui.button("Make the worker close itself", () => { worker.postMessage({ quit: true }); view.say("told worker to call close()"); }, true);
    },
  },
];
