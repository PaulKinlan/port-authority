// Operational and multi-tab patterns: OPFS database leader election with
// automatic failover, zero-downtime live worker hot-swap, and a transparent
// IPC wiretap with chaos injection and deterministic replay.

const pendingHtml = (title, color, note) =>
  `<div class="here pending-note"><div class="box-title"><span class="dot" style="background:${color}"></span>${title}</div><p class="small muted">${note}</p></div>`;

const logBox = (stage, name, title, extra = "", what = {}) => {
  const box = stage.box(name, {
    html: `<div class="here"><div class="box-title">${title}</div>${extra}<ul class="log" role="log" aria-live="polite"></ul></div>`,
    ...what,
  });
  const ul = box.node.querySelector("ul");
  const say = (text, style = "") => {
    const li = document.createElement("li");
    li.textContent = text;
    if (style) li.setAttribute("style", style);
    ul.prepend(li);
    while (ul.children.length > 6) ul.lastChild.remove();
  };
  return { say, node: box.node, box };
};

function makeWaiter(stage) {
  const pending = new Set();
  stage.cleanup(() => {
    for (const cancel of pending) cancel();
    pending.clear();
  });
  return (predicate) => new Promise((resolve) => {
    let off = null;
    const cancel = () => {
      off?.();
      pending.delete(cancel);
      resolve(null);
    };
    pending.add(cancel);
    off = stage.on((name, data, ports) => {
      if (predicate(name, data, ports)) {
        off();
        pending.delete(cancel);
        resolve({ name, data, ports });
      }
    });
  });
}

function makePause(stage) {
  const timers = new Set();
  stage.cleanup(() => {
    for (const id of timers) clearTimeout(id);
    timers.clear();
  });
  return (ms) => new Promise((resolve) => {
    const reduced = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    const id = setTimeout(() => { timers.delete(id); resolve(); }, reduced ? Math.min(ms, 80) : ms);
    timers.add(id);
  });
}

// Worker v1 for the hotswap demo: holds live running state { count, sum }
// and can quiesce its feed port and transfer it directly to Worker v2.
function hotswapWorkerV1() {
  let feedPort = null;
  let count = 0;
  let sum = 0;
  let lastSeq = 0;
  onmessage = ({ data, ports }) => {
    if (!data) return;
    if (data.cmd === "attach-feed" && ports[0]) {
      feedPort = ports[0];
      feedPort.onmessage = ({ data: ev }) => {
        count++;
        sum += ev.value;
        lastSeq = ev.seq;
        postMessage({
          type: "processed",
          seq: ev.seq,
          count,
          sum,
          text: `[v1] #${ev.seq} → count=${count}, sum=${sum}`,
        });
      };
      postMessage({ type: "attached" });
    } else if (data.cmd === "handoff" && ports[0]) {
      const migPort = ports[0];
      const state = { count, sum, lastSeq };
      // Transfer feedPort atomically in the same turn; on the receiving side,
      // the browser pauses delivery until Worker v2 assigns onmessage or calls start().
      migPort.postMessage({ type: "migrate", state }, [feedPort]);
      feedPort = null;
      migPort.close();
      postMessage({ type: "handed-off", state });
    }
  };
}

// Worker v2 for the hotswap demo: receives the live feed port plus state
// snapshot straight from Worker v1, then drains any events buffered mid-swap.
function hotswapWorkerV2() {
  let feedPort = null;
  let count = 0;
  let sum = 0;
  let lastSeq = 0;
  let dropped = 0;
  let firstAfterSwap = true;

  const listen = () => {
    if (!feedPort) return;
    feedPort.onmessage = ({ data: ev }) => {
      if (lastSeq && ev.seq !== lastSeq + 1) dropped += ev.seq - lastSeq - 1;
      count++;
      sum += ev.value;
      lastSeq = ev.seq;
      const avg = (sum / count).toFixed(2);
      const tag = firstAfterSwap ? " (buffered!)" : "";
      firstAfterSwap = false;
      postMessage({
        type: "processed",
        seq: ev.seq,
        count,
        sum,
        avg,
        dropped,
        text: `[v2] #${ev.seq}${tag} → sum=${sum}, avg=${avg} (${dropped} dropped)`,
      });
    };
  };

  onmessage = ({ data, ports }) => {
    if (!data) return;
    if (data.cmd === "accept-migration" && ports[0]) {
      const migPort = ports[0];
      migPort.onmessage = ({ data: msg, ports: migPorts }) => {
        if (msg?.type === "migrate" && migPorts[0]) {
          feedPort = migPorts[0];
          count = msg.state.count;
          sum = msg.state.sum;
          lastSeq = msg.state.lastSeq;
          migPort.close();
          postMessage({ type: "migrated", state: { count, sum, lastSeq } });
        }
      };
    } else if (data.cmd === "resume") {
      listen();
    }
  };
}

// Stateful calculator worker used for both the live service and the fresh
// replay target in the wiretap demo. It has no idea a wiretap sits in front.
function wiretapCalcWorker() {
  let total = 0;
  onmessage = ({ data, ports }) => {
    if (!data || data.cmd !== "port" || !ports[0]) return;
    const port = ports[0];
    port.onmessage = ({ data: req }) => {
      if (!req) return;
      if (req.op === "add") total += req.value;
      else if (req.op === "mul") total *= req.value;
      else if (req.op === "sub") total -= req.value;
      postMessage({ type: "ran", id: req.id, op: req.op, value: req.value, total });
      port.postMessage({ id: req.id, total });
    };
    postMessage({ type: "ready", total });
  };
}

export const opsPatterns = [
  {
    id: "opfs-leader",
    title: "Multi-tab OPFS database leader with automatic failover",
    blurb: "Fast local SQLite engines in the browser — <code>wa-sqlite</code>, <code>PGlite</code>, PowerSync, ElectricSQL, Evolu, LiveStore and Rocicorp Zero — rely on OPFS <code>FileSystemSyncAccessHandle</code>, which only works inside a Dedicated Worker and allows just one exclusive writer per file. Every tab here connects to a small <code>SharedWorker</code> coordinator and queues for a Web Lock. Whoever wins spawns the Dedicated DB Worker, opens OPFS, and mints a direct <code>MessagePort</code> for each follower tab so writes never bounce through the <code>SharedWorker</code>. Close Tab 1 and the browser drops its lock straight away: Tab 2 wins election, reopens the same OPFS file with every row intact, and hands Tab 3 a fresh direct port.",
    code: `<span class="c">// Every tab queues for the exclusive leader lock (FIFO order)</span>
navigator.locks.request("db-leader", async () =&gt; {
  const db = new Worker("/opfs-db-worker.js");
  const ctrl = new MessageChannel();
  db.postMessage({ type: "attach-coord" }, [ctrl.port1]);
  coord.port.postMessage({ type: "announce-leader" }, [ctrl.port2]);
  return new Promise(() =&gt; {});                <span class="c">// held until this tab closes</span>
});

<span class="c">// Inside the leader's Dedicated DB Worker (OPFS SyncAccessHandle)</span>
const handle = await fileHandle.createSyncAccessHandle();
coordPort.onmessage = ({ data: { forTab } }) =&gt; {
  const { port1, port2 } = new MessageChannel();
  attachClient(port1);                         <span class="c">// follower writes hit this worker directly</span>
  coordPort.postMessage({ minted: forTab }, [port2]);
};`,
    tour: {
      steps: [
        ["Tab 1 elects itself leader", "Tab 1 connects to the SharedWorker, wins the Web Lock, boots a Dedicated Worker holding OPFS SyncAccessHandle, and writes row #1.", 2600],
        ["Tab 2 & Tab 3 join", "Tab 2 and Tab 3 open, queue behind Tab 1 on the Web Lock, and receive direct db ports straight to Tab 1's Dedicated DB Worker.", 3000],
        ["Tab 2 & Tab 3 write rows", "Both followers write straight over their yellow direct ports. The SharedWorker carries zero database writes, and all tabs sync to 3 rows.", 2600],
        ["Close Tab 1", "Tab 1 is destroyed. The browser releases its Web Lock immediately, Tab 2 wins failover, reopens the same OPFS file with all 3 rows, and hands Tab 3 a fresh db port.", 3400],
        ["Tab 3 writes after failover", "Tab 3 writes row #4 down its new port to Tab 2's DB Worker. All 4 rows are committed with zero lost.", 2400],
      ],
      then: "All 4 rows survived a live leader crash on the same OPFS file. Press Start again to watch the failover cleanly from scratch.",
    },
    async setup(stage, ui) {
      const run = Math.random().toString(36).slice(2, 8);
      const tabUrl = (tabId, name, color, manual) =>
        `/patterns/opfs-tab.html?tabId=${encodeURIComponent(tabId)}&name=${encodeURIComponent(name)}&run=${encodeURIComponent(run)}&color=${encodeURIComponent(color)}&manual=${manual ? "1" : "0"}`;

      const tab1Url = tabUrl("tab1", "Tab 1", "#e0364c", true);
      const tab2Url = tabUrl("tab2", "Tab 2", "#0e9f8e", false);
      const tab3Url = tabUrl("tab3", "Tab 3", "#f5b700", false);

      const tab1 = stage.box("tab1", { as: "window", title: "Tab 1", src: tab1Url });
      stage.box("tab2", {
        kind: "window", as: "window", pending: true, url: tab2Url,
        html: pendingHtml("Tab 2", "#0e9f8e", "Not open yet. Opens in step 2 and queues behind Tab 1 on the Web Lock."),
      });
      stage.box("tab3", {
        kind: "window", as: "window", pending: true, url: tab3Url,
        html: pendingHtml("Tab 3", "#f5b700", "Not open yet. Opens in step 2 and receives a direct db port."),
      });
      const coord = logBox(
        stage,
        "coord",
        "SharedWorker + Leader DB",
        `<p class="small" style="margin:0 0 .35rem" data-meta>leader: none · elections: 0 · direct ports handed out: 0 · DB writes relayed: 0</p>`,
        { kind: "shared", url: "/patterns/opfs-coord.js", wide: true },
      );

      if (typeof SharedWorker === "undefined") {
        coord.say("This browser does not support SharedWorker.");
        ui.unsupported("This browser does not support SharedWorker.");
        return;
      }
      if (!navigator.locks) {
        coord.say("This browser does not support the Web Locks API.");
        ui.unsupported("This browser does not support the Web Locks API.");
        return;
      }

      const metaEl = coord.node.querySelector("[data-meta]");
      const waitFor = makeWaiter(stage);
      const pause = makePause(stage);

      let alive = true;
      let reqSeq = 0;

      const observer = new SharedWorker("/patterns/opfs-coord.js", { name: "pa-opfs-coord" });
      observer.port.onmessage = ({ data }) => {
        if (!alive || !data || data.type !== "state") return;
        const leaderText = data.leaderName ? `${data.leaderName} (${data.backend || "OPFS"})` : "none";
        metaEl.textContent = `leader: ${leaderText} · elections: ${data.elections} · direct ports handed out: ${data.handoffs} · DB writes relayed: 0`;
        if (data.event) coord.say(data.event);
      };
      observer.port.postMessage({ type: "observe", run });

      stage.cleanup(() => {
        alive = false;
        for (const id of ["tab1", "tab2", "tab3"]) {
          try { stage.post(id, { cmd: "shutdown" }); } catch {}
        }
        try { observer.port.postMessage({ type: "unobserve", run }); } catch {}
        try { observer.port.postMessage({ type: "dispose", run }); } catch {}
        try { observer.port.close(); } catch {}
        // Remove the temporary OPFS WAL file for this run after workers tear down.
        setTimeout(async () => {
          try {
            const root = await navigator.storage?.getDirectory?.();
            await root?.removeEntry(`pa-opfs-${run}.wal`);
          } catch {}
        }, 250);
      });

      await tab1.whenReady;
      if (!alive) return;

      let joinFollowersBtn, writeFollowersBtn, killLeaderBtn, postFailoverBtn;

      // Step 1
      ui.button("Tab 1 elects itself leader & opens OPFS DB", async (btn) => {
        btn.disabled = true;
        const elected = waitFor((name, data) => name === "tab1" && data.wire === "elected");
        stage.post("tab1", { cmd: "join" });
        stage.cable("c-tab1", "tab1", "coord", "ink", "coord");
        const res = await elected;
        if (!alive || !res) return;

        const reqId = ++reqSeq;
        const committed = waitFor((name, data) => name === "tab1" && data.wire === "committed" && data.reqId === reqId);
        stage.post("tab1", { cmd: "write", text: "hello from Tab 1", reqId });
        await committed;
        if (!alive) return;
        joinFollowersBtn.disabled = false;
      }, false, true);

      // Step 2
      joinFollowersBtn = ui.button("Tab 2 & Tab 3 join and get direct DB ports", async (btn) => {
        btn.disabled = true;

        // Open Tab 2 first and wait until it has queued its Web Lock and
        // received its db port so FIFO order guarantees Tab 2 wins failover.
        const got2 = waitFor((name, data) => name === "tab2" && data.wire === "db-port");
        await stage.open("tab2", { src: tab2Url, title: "Tab 2" });
        if (!alive) return;
        stage.cable("c-tab2", "tab2", "coord", "ink");
        const p2 = await got2;
        if (!alive || !p2) return;
        await stage.transfer("tab1", "tab2", { color: "yellow", label: "db port", duration: 680 });
        if (!alive) return;
        stage.cable("db-tab2", "tab2", "tab1", "yellow", "db port");

        const got3 = waitFor((name, data) => name === "tab3" && data.wire === "db-port");
        await stage.open("tab3", { src: tab3Url, title: "Tab 3" });
        if (!alive) return;
        stage.cable("c-tab3", "tab3", "coord", "ink");
        const p3 = await got3;
        if (!alive || !p3) return;
        await stage.transfer("tab1", "tab3", { color: "yellow", label: "db port", duration: 680 });
        if (!alive) return;
        stage.cable("db-tab3", "tab3", "tab1", "yellow", "db port");

        writeFollowersBtn.disabled = false;
      }, true);

      // Step 3
      writeFollowersBtn = ui.button("Tab 2 & Tab 3 write rows through the leader", async (btn) => {
        btn.disabled = true;

        const r2 = ++reqSeq;
        const ack2 = waitFor((name, data) => name === "tab2" && data.wire === "write-ack" && data.reqId === r2);
        stage.post("tab2", { cmd: "write", text: "note from Tab 2", reqId: r2 });
        stage.pulse("db-tab2", "tab2", { color: "yellow", label: "row #2", duration: 620 });
        await ack2;
        if (!alive) return;
        stage.pulse("db-tab2", "tab1");

        await pause(360);
        if (!alive) return;

        const r3 = ++reqSeq;
        const ack3 = waitFor((name, data) => name === "tab3" && data.wire === "write-ack" && data.reqId === r3);
        stage.post("tab3", { cmd: "write", text: "note from Tab 3", reqId: r3 });
        stage.pulse("db-tab3", "tab3", { color: "yellow", label: "row #3", duration: 620 });
        await ack3;
        if (!alive) return;
        stage.pulse("db-tab3", "tab1");

        killLeaderBtn.disabled = false;
      }, true);

      // Step 4
      killLeaderBtn = ui.button("Close Tab 1 (kill the leader!)", async (btn) => {
        btn.disabled = true;
        const elected2 = waitFor((name, data) => name === "tab2" && data.wire === "elected");
        const rewired3 = waitFor((name, data) => name === "tab3" && data.wire === "db-port" && data.leaderTabId === "tab2");

        // Destroying Tab 1's frame drops its Web Lock and terminates its DB Worker.
        stage.remove("tab1");

        const [e2, r3] = await Promise.all([elected2, rewired3]);
        if (!alive || !e2 || !r3) return;

        await stage.transfer("tab2", "tab3", { color: "yellow", label: "db port", duration: 720 });
        if (!alive) return;
        stage.cable("db-tab3", "tab3", "tab2", "yellow", "db port");

        postFailoverBtn.disabled = false;
      }, true);

      // Step 5
      postFailoverBtn = ui.button("Tab 3 writes after failover", async (btn) => {
        btn.disabled = true;
        const r4 = ++reqSeq;
        const ack4 = waitFor((name, data) => name === "tab3" && data.wire === "write-ack" && data.reqId === r4);
        stage.post("tab3", { cmd: "write", text: "after failover from Tab 3", reqId: r4 });
        stage.pulse("db-tab3", "tab3", { color: "yellow", label: "row #4", duration: 650 });
        await ack4;
        if (!alive) return;
        stage.pulse("db-tab3", "tab2");
      }, true);
    },
  },

  {
    id: "hotswap",
    title: "Zero-downtime live worker hot-swap (live port migration)",
    blurb: "Like Erlang/OTP hot upgrades or Nginx worker handoffs, you can replace a running Dedicated Worker without disconnecting whoever talks to it. Upstream Feed sends numbered events down a single <code>MessagePort</code> into Worker v1, which tracks running state (<code>count</code> and <code>sum</code>). When Worker v2 deploys, v1 transfers its live <code>feed port</code> plus state snapshot straight to v2 and terminates. Because a newly transferred <code>MessagePort</code> buffers incoming messages until the receiver starts listening, event <code>#4</code> arriving mid-swap waits safely in the queue. Worker v2 attaches <code>onmessage</code>, immediately drains the buffered <code>#4</code>, and handles <code>#5</code> and <code>#6</code> with zero drops. Upstream Feed never notices the swap.",
    code: `<span class="c">// Inside Worker v1: transfer the live port + state atomically to Worker v2</span>
<span class="c">// Any messages arriving during handover wait in the transferred port's queue</span>
migrationPort.postMessage({ state: { count, sum, lastSeq } }, [feedPort]);

<span class="c">// Inside Worker v2: restore state and start draining buffered messages</span>
migrationPort.onmessage = ({ data, ports: [liveFeed] }) =&gt; {
  ({ count, sum, lastSeq } = data.state);
  liveFeed.onmessage = (e) =&gt; handleEvent(e.data); <span class="c">// delivers buffered #4 first</span>
};`,
    tour: {
      steps: [
        ["Connect Upstream Feed to Worker v1", "A feed port is transferred to Worker v1 and events #1, #2 and #3 flow straight across (sum = 6).", 2600],
        ["Deploy Worker v2", "Worker v2 boots and v1 transfers its live port + state straight across. Event #4 fires mid-swap into the paused port queue, v1 terminates, and v2 drains the buffered #4 immediately.", 3200],
        ["Send events #5 & #6", "Upstream Feed posts #5 and #6 into the exact same MessagePort it has held from the start. Worker v2 processes both (sum = 21, 0 dropped).", 2400],
      ],
      then: "Upstream Feed kept one MessagePort the entire time, Worker v1 is gone, and Worker v2 finished with 0 dropped events.",
    },
    async setup(stage, ui) {
      await stage.frame("feed", {
        title: "Upstream Feed",
        color: "teal",
        script: () => {
          let port = null;
          let seq = 0;
          log("waiting — no downstream worker yet");
          on("port", (_, [p]) => {
            port?.close();
            port = p;
            log("connected on one feed port");
          });
          on("emit", (data) => {
            if (!port) return;
            const total = data.count || 1;
            const gap = data.gap ?? 260;
            const note = data.note || "";
            let sent = 0;
            const fire = () => {
              if (!port) return;
              const n = ++seq;
              port.postMessage({ seq: n, value: n });
              log(note ? `sent #${n} (${note})` : `sent #${n}`);
              tell("emitted", { seq: n, note });
              if (++sent < total) setTimeout(fire, gap);
            };
            fire();
          });
        },
      });

      const v1Box = logBox(
        stage,
        "v1",
        "Worker v1 (formatter v1)",
        `<p class="small" style="margin:0 0 .35rem" data-stats>state: idle</p>`,
        { kind: "worker", url: "blob:" },
      );
      const v2Box = stage.box("v2", {
        kind: "worker",
        url: "blob:",
        pending: true,
        html: pendingHtml("Worker v2 (formatter v2)", "#f5b700", "Not deployed yet."),
      });

      const v1Url = URL.createObjectURL(new Blob([`(${hotswapWorkerV1})()`], { type: "text/javascript" }));
      const v2Url = URL.createObjectURL(new Blob([`(${hotswapWorkerV2})()`], { type: "text/javascript" }));
      const v1Worker = new Worker(v1Url);
      let v2Worker = null;
      let alive = true;
      let activeCable = "feed-v1";

      const v1Stats = v1Box.node.querySelector("[data-stats]");
      const waitFor = makeWaiter(stage);
      const pendingWorkerWaits = new Set();

      stage.cleanup(() => {
        alive = false;
        for (const cancel of pendingWorkerWaits) cancel();
        pendingWorkerWaits.clear();
        try { v1Worker.terminate(); } catch {}
        try { v2Worker?.terminate(); } catch {}
        URL.revokeObjectURL(v1Url);
        URL.revokeObjectURL(v2Url);
      });

      const waitWorker = (worker, predicate) => new Promise((resolve) => {
        const cancel = () => {
          worker.removeEventListener("message", onMsg);
          pendingWorkerWaits.delete(cancel);
          resolve(null);
        };
        const onMsg = ({ data }) => {
          if (!alive) return cancel();
          if (predicate(data)) {
            worker.removeEventListener("message", onMsg);
            pendingWorkerWaits.delete(cancel);
            resolve(data);
          }
        };
        pendingWorkerWaits.add(cancel);
        worker.addEventListener("message", onMsg);
      });

      stage.on((name, data) => {
        if (!alive || name !== "feed" || data.wire !== "emitted") return;
        if (activeCable && stage.cables.has(activeCable)) {
          stage.pulse(activeCable, "feed", data.seq === 4 ? { color: "yellow", label: "#4 queued", duration: 520 } : {});
        }
      });

      v1Worker.addEventListener("message", ({ data }) => {
        if (!alive || !data) return;
        if (data.type === "processed") {
          v1Stats.textContent = `count: ${data.count} · sum: ${data.sum}`;
          v1Box.say(data.text);
        }
      });

      let deployBtn, sendMoreBtn;

      // Step 1
      ui.button("Connect Upstream Feed to Worker v1", async (btn) => {
        btn.disabled = true;
        const ch = new MessageChannel();
        stage.post("feed", { cmd: "port" }, [ch.port1]);
        await stage.transfer("feed", "v1", { color: "teal", label: "feed port", duration: 680 });
        if (!alive) { ch.port2.close(); return; }

        const attached = waitWorker(v1Worker, (d) => d?.type === "attached");
        v1Worker.postMessage({ cmd: "attach-feed" }, [ch.port2]);
        await attached;
        if (!alive) return;

        activeCable = "feed-v1";
        stage.cable("feed-v1", "feed", "v1", "teal", "feed port");
        v1Box.say("holding live feed port");

        const done3 = waitWorker(v1Worker, (d) => d?.type === "processed" && d.seq === 3);
        stage.post("feed", { cmd: "emit", count: 3, gap: 260 });
        await done3;
        if (!alive) return;

        deployBtn.disabled = false;
      }, false, true);

      // Step 2
      deployBtn = ui.button("Deploy Worker v2 & migrate live port + state", async (btn) => {
        btn.disabled = true;

        v2Box.wrap.classList.remove("pending");
        v2Box.node.innerHTML = `<div class="here"><div class="box-title">Worker v2 (formatter v2)</div><p class="small" style="margin:0 0 .35rem" data-stats>state: booting…</p><ul class="log" role="log" aria-live="polite"></ul></div>`;
        const v2Stats = v2Box.node.querySelector("[data-stats]");
        const v2Ul = v2Box.node.querySelector("ul");
        const v2Say = (text) => {
          const li = document.createElement("li");
          li.textContent = text;
          v2Ul.prepend(li);
          while (v2Ul.children.length > 6) v2Ul.lastChild.remove();
        };

        v2Worker = new Worker(v2Url);
        v2Worker.addEventListener("message", ({ data }) => {
          if (!alive || !data) return;
          if (data.type === "processed") {
            v2Stats.textContent = `count: ${data.count} · sum: ${data.sum} · avg: ${data.avg} · ${data.dropped} dropped`;
            v2Say(data.text);
          }
        });
        v2Say("booted — ready to accept live port");

        // 1. Hand the live feedPort + state snapshot atomically from v1 to v2.
        // Worker v2 receives the port without assigning onmessage yet, so the
        // browser holds the port's queue paused while event #4 arrives mid-swap.
        v1Box.say("transferring live port + state → Worker v2");
        const mig = new MessageChannel();
        const migrated = waitWorker(v2Worker, (d) => d?.type === "migrated");
        v2Worker.postMessage({ cmd: "accept-migration" }, [mig.port2]);
        v1Worker.postMessage({ cmd: "handoff" }, [mig.port1]);
        const transferAnim = stage.transfer("v1", "v2", { color: "yellow", label: "feed port + state", duration: 760 });
        await migrated;
        if (!alive) return;

        // 2. Fire event #4 mid-swap while v1 no longer owns the port and v2
        // hasn't started listening yet: the browser buffers #4 in the port!
        const emitted4 = waitFor((name, data) => name === "feed" && data.wire === "emitted" && data.seq === 4);
        stage.post("feed", { cmd: "emit", count: 1, note: "mid-swap!" });
        await Promise.all([emitted4, transferAnim]);
        if (!alive) return;

        // 3. Terminate v1, rewire the visual cable to v2, then let v2 drain the buffer.
        v1Worker.terminate();
        stage.remove("v1");
        activeCable = "feed-v2";
        stage.cable("feed-v2", "feed", "v2", "yellow", "migrated port");
        v2Say("took over live port (state: count=3, sum=6)");

        const got4 = waitWorker(v2Worker, (d) => d?.type === "processed" && d.seq === 4);
        v2Worker.postMessage({ cmd: "resume" });
        await got4;
        if (!alive) return;
        stage.pulse("feed-v2", "feed", { color: "yellow", label: "#4 buffered", duration: 640 });

        sendMoreBtn.disabled = false;
      }, true);

      // Step 3
      sendMoreBtn = ui.button("Send events #5 & #6 to the same feed port", async (btn) => {
        btn.disabled = true;
        const done6 = waitWorker(v2Worker, (d) => d?.type === "processed" && d.seq === 6);
        stage.post("feed", { cmd: "emit", count: 2, gap: 360, note: "same port" });
        await done6;
        if (!alive) return;
      }, true);
    },
  },

  {
    id: "wiretap",
    title: "Transparent IPC wiretap & flight recorder",
    blurb: "Whoever creates or introduces a <code>MessageChannel</code> controls the topology. Instead of wiring Client straight to a Worker, splice a proxy in the middle (<code>Client ↔ Tap ↔ Worker</code>) without changing a single line in either endpoint. Every message crosses with timestamps onto a flight recorder tape; flip on chaos mode to drop a message and verify the client's timeout path, then replay the exact recorded tape into a brand-new Worker to reproduce state deterministically — like <code>strace</code> or <code>mitmproxy</code> for browser IPC.",
    code: `function wiretap(toClient, toService) {
  const tape = [];
  let dropNext = false;
  toClient.onmessage = ({ data }) =&gt; {
    const entry = { at: performance.now(), req: data, dropped: dropNext };
    tape.push(entry);
    if (dropNext) { dropNext = false; return; }    <span class="c">// chaos: swallow this message</span>
    toService.postMessage(data);
  };
  toService.onmessage = ({ data }) =&gt; toClient.postMessage(data);
  return { tape, dropNextMessage: () =&gt; (dropNext = true) };
}`,
    tour: {
      steps: [
        ["Splice Wiretap", "Two MessageChannels are wired through the Tap. Client and Worker each receive one plain port and never know a proxy sits between them.", 2200],
        ["Send normal traffic", "Client sends add(10) and mul(3). Both round-trip cleanly to Worker v1 (total = 30) while the Tap records each request and reply with timestamps.", 2600],
        ["Enable Chaos", "Tap arms dropNext = true and swallows add(5) in red. Worker v1 never sees it, and Client's 400ms timeout triggers cleanly.", 2600],
        ["Replay recorded tape", "A brand-new Worker boots and receives only the recorded non-dropped messages (#1 add(10), #2 mul(3)), reproducing total = 30 deterministically.", 2800],
      ],
      then: "Fresh Worker reproduced total = 30 from the flight recorder tape without touching Client or Worker v1.",
    },
    async setup(stage, ui) {
      await stage.frame("client", {
        title: "Client",
        color: "teal",
        script: () => {
          let port = null;
          let nextId = 0;
          const pending = new Map();
          log("waiting — no port yet");
          on("port", (_, [p]) => {
            port?.close();
            port = p;
            log("got one plain port (unaware of wiretap)");
            port.onmessage = ({ data }) => {
              const req = pending.get(data.id);
              if (!req) return;
              clearTimeout(req.timer);
              pending.delete(data.id);
              log(`${req.label} → total = ${data.total}`);
              tell("reply", { id: data.id, total: data.total, label: req.label });
            };
          });
          on("call", (data) => {
            if (!port) return log("no port yet");
            const id = ++nextId;
            const label = `${data.op}(${data.value})`;
            const timer = setTimeout(() => {
              pending.delete(id);
              log(`timeout: no reply to ${label}`);
              tell("timed-out", { id, label });
            }, 400);
            pending.set(id, { label, timer });
            log(`sent ${label}`);
            port.postMessage({ id, op: data.op, value: data.value });
          });
        },
      });

      const tapBox = logBox(
        stage,
        "tap",
        "Wiretap & Flight Recorder",
        `<p class="small" style="margin:0 0 .35rem" data-status>mode: idle · recorded: 0</p>`,
        { kind: "part" },
      );
      const svcBox = logBox(
        stage,
        "svc",
        "Worker v1 (original)",
        `<p class="small" style="margin:0 0 .35rem" data-total>total: 0</p>`,
        { kind: "worker", url: "blob:" },
      );
      const replayBox = stage.box("replay", {
        kind: "worker",
        url: "blob:",
        pending: true,
        html: pendingHtml("Fresh Worker (replay target)", "#f5b700", "Waiting for Replay."),
      });

      const tapStatus = tapBox.node.querySelector("[data-status]");
      const svcTotal = svcBox.node.querySelector("[data-total]");
      const waitFor = makeWaiter(stage);
      const pause = makePause(stage);

      const calcUrl = URL.createObjectURL(new Blob([`(${wiretapCalcWorker})()`], { type: "text/javascript" }));
      let svcWorker = null;
      let replayWorker = null;
      let clientCh = null;
      let svcCh = null;
      let replayCh = null;
      let alive = true;
      let dropNext = false;
      let t0 = 0;
      let seq = 0;
      const tape = [];
      const inFlight = new Map();

      stage.cleanup(() => {
        alive = false;
        try { clientCh?.port1.close(); } catch {}
        try { clientCh?.port2.close(); } catch {}
        try { svcCh?.port1.close(); } catch {}
        try { svcCh?.port2.close(); } catch {}
        try { replayCh?.port1.close(); } catch {}
        try { replayCh?.port2.close(); } catch {}
        try { svcWorker?.terminate(); } catch {}
        try { replayWorker?.terminate(); } catch {}
        URL.revokeObjectURL(calcUrl);
      });

      let sendNormalBtn, chaosBtn, replayBtn;

      // Step 1
      ui.button("Splice Wiretap between Client and Worker", async (btn) => {
        btn.disabled = true;

        svcWorker = new Worker(calcUrl);
        svcWorker.addEventListener("message", ({ data }) => {
          if (!alive || !data) return;
          if (data.type === "ready") {
            svcTotal.textContent = `total: ${data.total}`;
            svcBox.say("got one plain port (unaware of wiretap)");
          } else if (data.type === "ran") {
            svcTotal.textContent = `total: ${data.total}`;
            svcBox.say(`${data.op}(${data.value}) → total = ${data.total}`);
          }
        });

        clientCh = new MessageChannel();
        svcCh = new MessageChannel();

        await Promise.all([
          stage.transfer("tap", "client", { color: "teal", label: "port", duration: 660 }),
          stage.transfer("tap", "svc", { color: "teal", label: "port", duration: 660 }),
        ]);
        if (!alive) return;

        stage.post("client", { cmd: "port" }, [clientCh.port2]);
        svcWorker.postMessage({ cmd: "port" }, [svcCh.port2]);

        clientCh.port1.onmessage = ({ data: req }) => {
          if (!alive || !req) return;
          if (!t0) t0 = performance.now();
          const atMs = Math.round(performance.now() - t0);
          const n = ++seq;
          const label = `${req.op}(${req.value})`;

          if (dropNext) {
            dropNext = false;
            tape.push({ seq: n, atMs, req, res: null, dropped: true });
            stage.pulse("client-tap", "client", { color: "red", label: "DROPPED", duration: 720 });
            tapBox.say(`DROPPED #${n} ${label} (+${atMs}ms)`, "color:var(--red);font-weight:700");
            const okCount = tape.filter((e) => !e.dropped).length;
            const dropCount = tape.filter((e) => e.dropped).length;
            tapStatus.textContent = `recorded: ${okCount} ok, ${dropCount} dropped`;
            return;
          }

          const rec = { seq: n, atMs, req, res: null, dropped: false };
          tape.push(rec);
          inFlight.set(req.id, rec);
          stage.pulse("client-tap", "client");
          svcCh.port1.postMessage(req);
          stage.pulse("tap-svc", "tap");
        };

        svcCh.port1.onmessage = ({ data: res }) => {
          if (!alive || !res) return;
          const rec = inFlight.get(res.id);
          if (rec) {
            rec.res = res;
            inFlight.delete(res.id);
            tapBox.say(`+${rec.atMs}ms #${rec.seq} ${rec.req.op}(${rec.req.value}) → ${res.total}`);
          }
          const okCount = tape.filter((e) => !e.dropped).length;
          tapStatus.textContent = `mode: pass-through · recorded: ${okCount}`;
          stage.pulse("tap-svc", "svc");
          clientCh.port1.postMessage(res);
          stage.pulse("client-tap", "tap");
        };

        stage.cable("client-tap", "client", "tap", "teal", "port");
        stage.cable("tap-svc", "tap", "svc", "teal", "port");
        tapStatus.textContent = "mode: pass-through · recorded: 0";
        tapBox.say("spliced Client ↔ Tap ↔ Worker v1");

        sendNormalBtn.disabled = false;
      }, false, true);

      // Step 2
      sendNormalBtn = ui.button("Send normal traffic (recorded transparently)", async (btn) => {
        btn.disabled = true;

        const r1 = waitFor((name, data) => name === "client" && data.wire === "reply" && data.id === 1);
        stage.post("client", { cmd: "call", op: "add", value: 10 });
        await r1;
        if (!alive) return;

        await pause(400);
        if (!alive) return;

        const r2 = waitFor((name, data) => name === "client" && data.wire === "reply" && data.id === 2);
        stage.post("client", { cmd: "call", op: "mul", value: 3 });
        await r2;
        if (!alive) return;

        chaosBtn.disabled = false;
      }, true);

      // Step 3
      chaosBtn = ui.button("Enable Chaos: drop next message & test timeout", async (btn) => {
        btn.disabled = true;
        dropNext = true;
        tapStatus.textContent = "chaos: drop next message";
        tapBox.say("chaos armed: dropNext = true", "color:var(--red)");

        const timedOut = waitFor((name, data) => name === "client" && data.wire === "timed-out");
        stage.post("client", { cmd: "call", op: "add", value: 5 });
        await timedOut;
        if (!alive) return;

        replayBtn.disabled = false;
      }, true);

      // Step 4
      replayBtn = ui.button("Replay recorded tape into a fresh Worker", async (btn) => {
        btn.disabled = true;

        replayBox.wrap.classList.remove("pending");
        replayBox.node.innerHTML = `<div class="here"><div class="box-title">Fresh Worker (replay target)</div><p class="small" style="margin:0 0 .35rem" data-total>total: 0</p><ul class="log" role="log" aria-live="polite"></ul></div>`;
        const replayTotal = replayBox.node.querySelector("[data-total]");
        const replayUl = replayBox.node.querySelector("ul");
        const replaySay = (text) => {
          const li = document.createElement("li");
          li.textContent = text;
          replayUl.prepend(li);
          while (replayUl.children.length > 6) replayUl.lastChild.remove();
        };

        replayWorker = new Worker(calcUrl);
        replayCh = new MessageChannel();

        await stage.transfer("tap", "replay", { color: "yellow", label: "replay port", duration: 680 });
        if (!alive) return;

        const workerReady = new Promise((resolve) => {
          const onMsg = ({ data }) => {
            if (data?.type === "ready") {
              replayWorker.removeEventListener("message", onMsg);
              resolve();
            }
          };
          replayWorker.addEventListener("message", onMsg);
        });
        replayWorker.postMessage({ cmd: "port" }, [replayCh.port2]);
        await workerReady;
        if (!alive) return;

        stage.cable("tap-replay", "tap", "replay", "yellow", "replay");
        replaySay("booted fresh worker (total = 0)");

        const toReplay = tape.filter((e) => !e.dropped);
        let finalTotal = 0;
        for (const entry of toReplay) {
          if (!alive) return;
          const reply = await new Promise((resolve) => {
            replayCh.port1.onmessage = ({ data }) => resolve(data);
            replayCh.port1.postMessage(entry.req);
            stage.pulse("tap-replay", "tap", { color: "yellow", label: `replay #${entry.seq}`, duration: 680 });
          });
          if (!alive) return;
          finalTotal = reply.total;
          replayTotal.textContent = `total: ${finalTotal}`;
          replaySay(`replay #${entry.seq}: ${entry.req.op}(${entry.req.value}) → ${finalTotal}`);
          stage.pulse("tap-replay", "replay");
          await pause(520);
        }
        if (!alive) return;

        replayTotal.textContent = `total = ${finalTotal} — reproduced!`;
        replaySay(`total = ${finalTotal} — reproduced!`);
        tapStatus.textContent = `replayed ${toReplay.length}/${toReplay.length} · matched (${finalTotal})`;
        tapBox.say(`replayed ${toReplay.length} messages → fresh worker matched total = ${finalTotal}`);
      }, true);
    },
  },
];

export const opsDeep = {
  "opfs-leader": {
    how: [
      "The Origin Private File System gives browsers fast synchronous file I/O through <code>FileSystemSyncAccessHandle</code>, which is what lets WASM SQLite builds like <code>wa-sqlite</code> and <code>PGlite</code> approach native disk speed. The catch is a strict platform rule: <code>createSyncAccessHandle()</code> is only exposed inside a Dedicated Worker, never in a window or a <code>SharedWorker</code>, and only one worker can hold an exclusive sync handle on a given file at once.",
      "Putting a <code>SharedWorker</code> in front as a tiny coordinator solves the multi-tab topology without proxying database traffic. Every open tab connects to the <code>SharedWorker</code> and immediately queues for the same exclusive Web Lock (<code>navigator.locks.request(\"db-leader\", ...)</code>). Whichever tab gets the lock spawns the Dedicated DB Worker, opens OPFS, and hands the <code>SharedWorker</code> a control port to that DB Worker.",
      "Whenever a follower tab joins, the <code>SharedWorker</code> asks the leader's DB Worker to create a fresh <code>MessageChannel</code> and transfers one end back to the follower. From that point on, every query and write travels straight from the follower tab to the leader's Dedicated Worker. Neither the <code>SharedWorker</code> nor the leader tab's main thread touches the SQL payload.",
      "When the leader tab closes or crashes, the browser releases its Web Lock automatically. The next tab waiting in the lock queue wins election, boots a fresh Dedicated DB Worker against the exact same OPFS file, reads back every flushed record, announces itself to the <code>SharedWorker</code>, and mints fresh direct ports to every surviving follower.",
    ],
    tryIt: [
      "Step through all five buttons and watch the SharedWorker's meta line stay at <code>DB writes relayed: 0</code> while Tab 2 and Tab 3 write rows #2 and #3.",
      "Check the backend label in Tab 1 and Tab 2 after failover: in desktop Chromium both report <code>OPFS SyncAccessHandle</code>, proving Tab 2 reopened the real file after Tab 1 died.",
      "Press <strong>Back</strong> after failover or <strong>Start again</strong> to verify that each run uses a fresh lock and OPFS file with no leftover state.",
    ],
    uses: [
      "Local-first SQLite or Postgres in multi-tab web apps (the exact architecture used by <code>wa-sqlite</code>, <code>PGlite</code>, PowerSync, ElectricSQL, Evolu, LiveStore and Rocicorp Zero).",
      "A single write-ahead log or local search index (such as Tantivy or DuckDB-WASM) shared across every open tab without corrupting OPFS handles.",
      "Leader-elected background sync engines where one tab owns the sync socket and local DB while every other tab reads and writes over direct ports.",
    ],
    traps: [
      "When a leader tab closes, the browser releases its Web Lock almost instantly, but the OS file lock on the terminating worker's <code>FileSystemSyncAccessHandle</code> can lag by a few tens of milliseconds. Always retry <code>createSyncAccessHandle()</code> with a short backoff on <code>NoModificationAllowedError</code> before giving up or falling back.",
      "Holding a Web Lock for a tab's lifetime can prevent the back/forward cache (bfcache) from freezing that tab in some browsers. If bfcache matters, release the lock on <code>pagehide</code> and re-acquire it on <code>pageshow</code>.",
      "<code>SharedWorker</code> isn't available everywhere — Safari on iOS added it in 16 and Chrome on Android only shipped it in 148. Production libraries often fall back to a <code>BroadcastChannel</code> plus Web Locks relay when <code>SharedWorker</code> is missing, even though <code>BroadcastChannel</code> can't transfer ports or buffers.",
      "Never store transient state only in the leader's memory if you expect clean failover: flush writes to OPFS (or IndexedDB) before acknowledging commits to follower tabs, and make follower clients retry in-flight queries when a new <code>db port</code> arrives.",
    ],
    related: ["exchange", "socket", "alive-restart", "hotswap"],
  },

  hotswap: {
    how: [
      "A <code>MessagePort</code> isn't bound to the worker that originally received it. It's a movable capability whose queue lives inside the browser's messaging layer. As long as one end stays open in the upstream producer, the other end can move from Worker v1 to Worker v2 without closing the channel.",
      "The handover works atomically in two turns. First, Worker v1 keeps processing messages right up until the synchronous turn where it packages its in-memory state snapshot (here <code>{ count, sum, lastSeq }</code>) and posts it to Worker v2 with <code>[feedPort]</code> in the transfer list. The instant <code>postMessage</code> transfers <code>feedPort</code>, v1's handle is neutered and the newly transferred port on v2's side starts in a disabled (buffering) state, so anything Upstream Feed sends mid-swap queues safely inside the browser. Second, Worker v2 restores the state and assigns <code>feedPort.onmessage</code>, which enables the queue and immediately drains every buffered event before continuing with live traffic.",
      "Once the transfer completes, you can call <code>v1.terminate()</code> straight away. Upstream Feed never sees an error, never reconnects, and doesn't need any protocol versioning or reconnect logic.",
    ],
    tryIt: [
      "Watch Step 2 closely: Upstream Feed emits <code>#4</code> right after v1 transfers the port and before Worker v2 starts listening, yet Worker v2 still prints <code>[v2] #4 (buffered!)</code> with zero gaps.",
      "Notice Upstream Feed's log in Step 3: it posts <code>#5</code> and <code>#6</code> into the exact same port it was handed in Step 1, with no knowledge that Worker v1 was terminated.",
    ],
    uses: [
      "Hot-swapping a compute, parser or CRDT worker (Yjs, Automerge) after downloading a newer script bundle without dropping active tab or WebRTC ports.",
      "Recycling a long-lived worker whose WASM linear memory has fragmented or grown large, migrating its active client ports and compact state to a fresh worker.",
      "Splitting or rebalancing load across a worker pool by handing busy client ports from an overloaded worker to a quiet one.",
    ],
    traps: [
      "Don't set <code>port.onmessage = null</code> and then wait asynchronously before transferring the port. Once a <code>MessagePort</code> has been started (which assigning <code>onmessage</code> does implicitly), clearing <code>onmessage</code> doesn't re-pause its queue — messages delivered in the gap dispatch to zero listeners and vanish. Keep handling messages right up until the synchronous <code>postMessage(..., [port])</code> call that transfers it, because the browser automatically starts the transferred port paused on the receiving end.",
      "Only serialisable state (or transferable objects like <code>ArrayBuffer</code>s and other ports) can cross in the handover message. Non-transferable handles such as open WebSockets, live WebGPU devices or closures have to be rebuilt in Worker v2.",
      "If Worker v1 is in the middle of an async operation (say an IndexedDB transaction or an awaited fetch) when you ask it to hand off, wait for in-flight work to finish before transferring the port so you don't duplicate side effects or lose uncommitted state.",
      "Never call <code>port.close()</code> on a port you're about to transfer: <code>close()</code> permanently disentangles the channel, whereas transferring moves the live end intact.",
      "If the producer fires messages at high frequency while Worker v2 is slow to boot (for example compiling a large WASM module), boot and warm up Worker v2 first, and only trigger the handoff once v2 reports ready.",
    ],
    related: ["reload", "tearoff", "alive-restart", "opfs-leader"],
  },

  wiretap: {
    how: [
      "Because a <code>MessagePort</code> is an unforgeable capability handed out at setup time, whoever wires two endpoints together controls the entire communication path. Normally you create one <code>MessageChannel</code> and hand <code>port1</code> to the client and <code>port2</code> to the service. To insert a wiretap, you create two channels instead, hand one end of each to Client and Worker, and forward messages between the two inner ends.",
      "Neither endpoint changes a line of code. Client still posts requests into one plain port and runs its normal timeout logic; Worker still reads from one plain port and replies. Everything crossing the boundary passes through the Tap, which stamps each message with <code>performance.now()</code> and appends it to an in-memory flight recorder tape.",
      "Once the Tap sits on the wire, you get two powerful debugging tools for free. First, fault injection: drop a single request, add 400 ms of latency or reorder replies to test whether your client's timeouts and retries actually hold up. Second, deterministic replay: spin up a brand-new Worker and feed it the recorded sequence of non-dropped requests from the tape to reproduce a bug without re-running the UI.",
    ],
    tryIt: [
      "Compare the logs in Client and Worker v1 after Step 1: both only ever see a single plain port, with zero wiretap code in either context.",
      "In Step 3, watch the red <code>DROPPED</code> pill stop at the Tap: Worker v1's total stays at <code>30</code> while Client's 400 ms timeout triggers cleanly.",
      "In Step 4, watch the yellow <code>replay #1</code> and <code>replay #2</code> pills drive a completely fresh Worker to <code>total = 30 — reproduced!</code>.",
    ],
    uses: [
      "DevTools-style IPC inspectors that record every message between a page, its workers and embedded iframes with latency histograms and payload diffs.",
      "Automated chaos testing in CI: wrap worker or iframe channels in a fault-injecting proxy that drops messages, injects jitter or closes ports mid-flight to verify timeout handling.",
      "Bug reproduction bundles: attach the last 200 recorded IPC messages to a crash report and replay them against a fresh worker locally.",
    ],
    traps: [
      "Every message forwarded through a wiretap crosses an extra structured-clone hop. That's negligible for control RPCs, but if a channel moves large <code>ArrayBuffer</code>s or streams, make sure the proxy forwards transferables (and avoids cloning huge payloads into its log) or you'll tank throughput.",
      "Replaying a tape only reproduces bugs deterministically if the worker is pure with respect to its port inputs. If the worker reads <code>Date.now()</code>, <code>Math.random()</code>, network responses or shared OPFS files, you'll also need to record or stub those inputs.",
      "Don't leave a flight recorder unbounded in production: keep a fixed-size ring buffer (for example the last 100 messages) and strip sensitive tokens or user data before exporting a trace.",
      "If an endpoint passes reply ports inside messages (the reply-port pattern), a naïve proxy that only forwards <code>event.data</code> will lose <code>event.ports</code> — you have to forward <code>event.ports</code> too, or recursively wrap them if you want to record replies.",
    ],
    related: ["attenuate", "introduce", "reply", "hotswap"],
  },
};

export const opsUsage = {
  "opfs-leader": {
    code: `<span class="c">// In every tab of a local-first notes or email app</span>
const coord = new SharedWorker("/opfs-coord.js");
let dbPort = null;

coord.port.onmessage = ({ data, ports }) =&gt; {
  if (data.type === "db-port") {
    dbPort?.close();
    dbPort = ports[0];                          <span class="c">// straight to the leader's OPFS worker</span>
    dbPort.onmessage = ({ data: msg }) =&gt; renderRows(msg.rows);
  }
};

<span class="c">// Every tab queues for leadership; only one holds the OPFS SyncAccessHandle</span>
navigator.locks.request("app-sqlite-leader", async () =&gt; {
  const worker = new Worker("/sqlite-opfs-worker.js");
  const ctrl = new MessageChannel();
  worker.postMessage({ type: "attach-coord" }, [ctrl.port1]);
  coord.port.postMessage({ type: "announce-leader" }, [ctrl.port2]);
  return new Promise(() =&gt; {});                <span class="c">// released automatically when the tab closes</span>
});`,
    when: "A local-first web app backed by SQLite in OPFS — like a mail client, issue tracker or notes tool — is open in three tabs at once. Because <code>FileSystemSyncAccessHandle</code> only works in a Dedicated Worker and permits a single writer, only one tab can own the database file. Every tab queues for a Web Lock and connects to a tiny <code>SharedWorker</code>. The winning tab opens OPFS in its Dedicated Worker and hands every other tab a direct <code>MessagePort</code> straight to that worker. When the user closes the leader tab, the browser drops its Web Lock immediately, the next tab takes over the same OPFS file with zero lost writes, and the coordinator hands surviving tabs fresh direct ports.",
  },

  hotswap: {
    code: `<span class="c">// Upgrading a live CRDT or indexing worker after a background bundle update</span>
async function hotSwap(oldWorker, nextScriptUrl) {
  const nextWorker = new Worker(nextScriptUrl, { type: "module" });
  await once(nextWorker, "ready");

  const mig = new MessageChannel();
  nextWorker.postMessage({ cmd: "accept-migration" }, [mig.port2]);
  oldWorker.postMessage({ cmd: "handoff" }, [mig.port1]);

  await once(nextWorker, "migrated");          <span class="c">// live ports + state now belong to nextWorker</span>
  oldWorker.terminate();                       <span class="c">// upstream feeds never saw a disconnect</span>
  return nextWorker;
}`,
    when: "A collaborative editor runs a CRDT sync worker that holds live <code>MessagePort</code>s from open UI panels and a WebRTC peer bridge. When a new version of the worker script ships — or when the worker's WASM heap needs a clean restart — you don't want to tear down every channel and force panels to re-sync. Boot Worker v2 in the background, ask v1 to transfer its live ports plus a compact state snapshot straight into v2, and terminate v1. Any edits posted during the swap sit safely in the transferred port's queue and arrive in order as soon as v2 starts listening.",
  },

  wiretap: {
    code: `<span class="c">// Drop-in wrapper around any MessageChannel introduction in dev or CI</span>
function connectWithWiretap(clientFrame, worker, { enableTap = false } = {}) {
  if (!enableTap) {
    const ch = new MessageChannel();
    clientFrame.postMessage({ cmd: "port" }, origin, [ch.port1]);
    worker.postMessage({ cmd: "port" }, [ch.port2]);
    return null;
  }
  const toClient = new MessageChannel(), toWorker = new MessageChannel();
  const tap = wiretap(toClient.port1, toWorker.port1);
  clientFrame.postMessage({ cmd: "port" }, origin, [toClient.port2]);
  worker.postMessage({ cmd: "port" }, [toWorker.port2]);
  return tap;                                  <span class="c">// inspect tap.tape or call tap.dropNextMessage()</span>
}`,
    when: "You're debugging a subtle race between a checkout UI and a pricing worker, or writing end-to-end tests to prove your client survives dropped IPC calls. Because the host page hands out the initial <code>MessageChannel</code>, you can flip a flag to splice a wiretap between them without modifying either side. The tap logs every request and reply with timestamps, lets your test harness drop or delay a specific message to verify timeout recovery, and exports a clean tape you can replay into a fresh worker to reproduce the exact state in isolation.",
  },
};
