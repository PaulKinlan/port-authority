import { Stage } from "/wire.js";
import { sites } from "/_sites.js";

const pageBox = (stage, title = "This page") => {
  const box = stage.box("page", { html: `<div class="here"><div class="box-title">${title}</div><ul class="log" role="log" aria-live="polite"></ul></div>` });
  const ul = box.node.querySelector("ul");
  return (text) => { const li = document.createElement("li"); li.textContent = text; ul.prepend(li); while (ul.children.length > 6) ul.lastChild.remove(); };
};

export const demos = [
  {
    id: "hello",
    title: "Open a channel and send a message through it",
    blurb: "<code>new MessageChannel()</code> gives you two entangled ports. Keep one and transfer the other to any frame, window or worker you already have a handle to. After that you've got a private channel: scripts listening for <code>window.postMessage</code> events won't see a single message that goes down it.",
    code: `const { port1, port2 } = new MessageChannel();
frame.contentWindow.postMessage("here", frameOrigin, [port2]); <span class="c">// port2 is moved, not copied</span>
port1.onmessage = (e) => console.log(e.data);
port1.postMessage("ping");`,
    async setup(stage, ui) {
      const say = pageBox(stage);
      await stage.frame("frame", {
        title: "A frame on another origin", color: "teal",
        script: () => {
          log("waiting — no channel yet");
          on("port", (_, [port]) => {
            log("a port arrived");
            port.onmessage = (e) => { log("heard " + e.data); send(port, "line", e.data.replace("ping", "pong"), [], { color: "teal", label: e.data.replace("ping", "pong"), duration: 550 }); };
          });
        },
      });
      let port = null, n = 0, alive = true;
      stage.cleanup(() => { alive = false; port?.close(); });
      let sendBtn;
      ui.button("Open a channel", async (btn) => {
        btn.disabled = true;
        const channel = new MessageChannel();
        port = channel.port1;
        port.onmessage = (e) => say("heard " + e.data);
        say("created channel, transferring port2 to the frame");
        await stage.transfer("page", "frame", { color: "yellow", label: "port2", duration: 680 });
        if (!alive) return;
        stage.post("frame", { cmd: "port" }, [channel.port2]);
        stage.cable("line", "page", "frame", "teal", "port1 ↔ port2");
        sendBtn.disabled = false;
      }, false, true);
      sendBtn = ui.button("Send a ping", () => {
        const msg = `ping ${++n}`;
        port.postMessage(msg);
        say(`sent ${msg}`);
        stage.pulse("line", "page", { color: "yellow", label: msg, duration: 550 });
      }, true);
    },
  },
  {
    id: "introduce",
    title: "Connect two sites to each other, then remove yourself",
    blurb: "A <code>MessagePort</code> can be sent down another <code>MessagePort</code>. Two unrelated browser windows can't just connect to an introducer out of thin air — a page only gets a handle to another window via <code>window.open()</code> (as in the chain below: Site A opens the Introducer, which opens Site B) or by embedding two <code>&lt;iframe&gt;</code> elements directly (see <a href=\"/patterns/introduce/#built-wire\">wiring two widgets on one page</a>). Once the Introducer holds a port to each side, it creates a fresh <code>MessageChannel</code>, transfers <code>port1</code> down its port to Site A and <code>port2</code> down its port to Site B, and closes. The direct line keeps working without it.",
    code: `<span class="c">// 1. Site A called window.open(introducerUrl) and sent it a port (toA).</span>
<span class="c">// 2. The Introducer called window.open(siteBUrl) and sent it a port (toB).</span>
<span class="c">// 3. Now the Introducer passes a brand-new channel's ports down those ports:</span>
const { port1, port2 } = new MessageChannel();
toA.postMessage({ meet: "Site B" }, [port1]);
toB.postMessage({ meet: "Site A" }, [port2]);
<span class="c">// The Introducer keeps neither end and can window.close().</span>`,
    setup: introduce,
  },
  {
    id: "reply",
    title: "Send a reply port with each request",
    blurb: "Instead of matching replies to requests with correlation IDs, mint a fresh channel for each request and transfer one end along with it. The reply comes back on a port that only this request ever held, so overlapping answers can't get mixed up even when they return out of order.",
    code: `function ask(service, question) {
  const { port1, port2 } = new MessageChannel();
  service.postMessage(question, [port2]);
  return new Promise((resolve) => (port1.onmessage = (e) => { resolve(e.data); port1.close(); }));
}`,
    async setup(stage, ui) {
      const client = () => function () {
        let service = null, n = 0;
        log("not connected yet");
        on("port", (_, [port]) => { service = port; log("connected to the service"); });
        on("ask", (data) => {
          if (!service) return log("not connected yet");
          const { port1, port2 } = new MessageChannel();
          const q = ++n;
          tell("replyline", { q });
          send(service, "to-" + data.me, { q }, [port2], { color: "yellow", label: `reply #${q} port`, duration: 700 });
          log(`asked #${q}, sent a fresh reply port`);
          port1.onmessage = (e) => { log(`answer to #${q}: ${e.data}`); port1.close(); tell("replydone", { q }); };
        });
      };
      await Promise.all([
        stage.frame("one", { title: "Client one", color: "red", script: client() }),
        stage.frame("service", {
          title: "Service", color: "yellow",
          script: () => {
            log("waiting for clients");
            on("port", (data, [port]) => {
              log(`connected to ${data.who === "one" ? "Client one" : "Client two"}`);
              port.onmessage = (e) => {
                const wait = 450 + Math.random() * 900;
                log(`question from ${data.who}, thinking ${Math.round(wait)}ms`);
                setTimeout(() => { e.ports[0].postMessage(`${e.data.q * 7} (for ${data.who})`); e.ports[0].close(); tell("pulse", { cable: `reply-${data.who}-${e.data.q}`, packet: { color: "teal", label: `ans #${e.data.q}`, duration: 600 } }); }, wait);
              };
            });
          },
        }),
        stage.frame("two", { title: "Client two", color: "teal", script: client() }),
      ]);
      const timers = [];
      let alive = true;
      stage.cleanup(() => { alive = false; timers.forEach(clearTimeout); });
      stage.on((name, data) => {
        if (data.wire === "replyline") timers.push(setTimeout(() => { if (alive) stage.cable(`reply-${name}-${data.q}`, "service", name, "ink", `reply #${data.q}`); }, 520));
        if (data.wire === "replydone") timers.push(setTimeout(() => { if (alive) stage.cut(`reply-${name}-${data.q}`); }, 1200));
      });
      let ask1, ask2;
      const connect = (who, color, getAsk) => async (btn) => {
        btn.disabled = true;
        await stage.transfer(who, "service", { color: "yellow", label: "req port", duration: 550 });
        if (!alive) return;
        const channel = new MessageChannel();
        stage.post(who, { cmd: "port" }, [channel.port1]);
        stage.post("service", { cmd: "port", who }, [channel.port2]);
        stage.cable("to-" + who, who, "service", color, "requests");
        getAsk().disabled = false;
      };
      ui.button("Connect Client one", connect("one", "red", () => ask1), false, true);
      ui.button("Connect Client two", connect("two", "teal", () => ask2));
      ask1 = ui.button("Client one asks", () => stage.post("one", { cmd: "ask", me: "one" }), true);
      ask2 = ui.button("Client two asks", () => stage.post("two", { cmd: "ask", me: "two" }), true);
    },
  },
  {
    id: "attenuate",
    title: "Give a frame limited access, then revoke it",
    blurb: "Holding a port is the permission to use it. Instead of exposing full write access, the owner creates a new channel, keeps one end, and only answers <code>read</code> on it. To revoke access, it closes its end — no tokens, no ACLs, no trusting the guest to clean up.",
    code: `function readOnly(counter) {
  const { port1, port2 } = new MessageChannel();
  port1.onmessage = (e) => port1.postMessage(e.data === "read" ? counter.value : "denied");
  return { port: port2, revoke: () => port1.close() };
}`,
    async setup(stage, ui) {
      await Promise.all([
        stage.frame("owner", {
          title: "Owner of a counter", color: "yellow",
          script: () => {
            let value = 41, mine = null;
            log("counter is 41");
            on("share", () => {
              mine?.close();
              const { port1, port2 } = new MessageChannel();
              mine = port1;
              port1.onmessage = (e) => {
                if (e.data === "read") { log("guest read the counter"); send(port1, "limited", value, [], { color: "teal", label: String(value), duration: 550 }); }
                else { log(`guest tried "${e.data}": denied`); send(port1, "limited", "denied", [], { color: "red", label: "denied", duration: 550 }); }
              };
              parent.postMessage({ wire: "handoff" }, "*", [port2]);
              log("shared a read-only port");
            });
            on("bump", () => log("counter is " + ++value));
            on("revoke", () => { mine?.close(); mine = null; log("closed my end"); });
          },
        }),
        stage.frame("guest", {
          title: "Guest", color: "red",
          script: () => {
            let line = null;
            log("no port yet");
            on("port", (_, [port]) => {
              line?.close();
              line = port;
              log("holding a read-only line");
              port.onmessage = (e) => { clearTimeout(waiting); log("answer: " + e.data); };
            });
            let waiting;
            on("try", (data) => {
              if (!line) return log("no line yet");
              line.postMessage(data.what); tell("pulse", { cable: "limited", packet: { color: "ink", label: data.what, duration: 500 } });
              log(`sent "${data.what}"`);
              waiting = setTimeout(() => log("no answer: the line is dead"), 500);
            });
          },
        }),
      ]);
      let alive = true;
      stage.cleanup(() => { alive = false; });
      ui.button("Share read-only", () => stage.post("owner", { cmd: "share" }), false, true);
      const readBtn = ui.button("Guest reads", () => stage.post("guest", { cmd: "try", what: "read" }), true);
      const addBtn = ui.button("Guest tries to add", () => stage.post("guest", { cmd: "try", what: "add" }), true);
      ui.button("Owner adds one", () => stage.post("owner", { cmd: "bump" }));
      const revokeBtn = ui.button("Revoke", (btn) => { stage.post("owner", { cmd: "revoke" }); stage.cut("limited"); btn.disabled = true; }, true);
      stage.on(async (name, data, ports) => {
        if (data.wire !== "handoff") return;
        await stage.transfer("owner", "guest", { color: "red", label: "read-only port", duration: 680 });
        if (!alive) return;
        stage.post("guest", { cmd: "port" }, ports);
        stage.cable("limited", "owner", "guest", "red", "read-only");
        readBtn.disabled = addBtn.disabled = revokeBtn.disabled = false;
      });
    },
  },
  {
    id: "stream",
    title: "Send a stream to another frame",
    blurb: "A <code>ReadableStream</code> is transferable too, so you can hand another origin a live stream and it reads with back-pressure as if the source were local. Chrome, Firefox and Safari (27+) support transferable streams.",
    code: `const stream = new ReadableStream({ pull(controller) { controller.enqueue(nextChunk()); } });
port.postMessage({ stream }, [stream]);

<span class="c">// other side</span>
port.onmessage = async ({ data }) => { for await (const chunk of data.stream) use(chunk); };`,
    async setup(stage, ui) {
      const say = pageBox(stage, "This page, the source");
      await stage.frame("reader", {
        title: "Reader on another origin", color: "teal",
        script: () => {
          log("waiting — no channel yet");
          on("port", (_, [port]) => {
            log("holding a port to the source");
            port.onmessage = async ({ data }) => {
              log("got a stream");
              const reader = data.stream.getReader();
              for (;;) { const { value, done } = await reader.read(); if (done) break; log("read " + value); }
              log("stream ended");
            };
          });
        },
      });
      let port = null, alive = true;
      stage.cleanup(() => { alive = false; port?.close(); });
      let sendBtn;
      ui.button("Open a channel", async (btn) => {
        btn.disabled = true;
        const channel = new MessageChannel();
        port = channel.port1;
        say("created channel, transferring port2 to the reader");
        await stage.transfer("page", "reader", { color: "yellow", label: "port2", duration: 640 });
        if (!alive) return;
        stage.post("reader", { cmd: "port" }, [channel.port2]);
        stage.cable("line", "page", "reader", "teal", "channel");
        sendBtn.disabled = false;
      }, false, true);
      sendBtn = ui.button("Send a stream", () => {
        let n = 0;
        const stream = new ReadableStream({
          async pull(controller) {
            await new Promise((r) => setTimeout(r, 350));
            if (!alive) return controller.close();
            if (++n > 6) return controller.close();
            controller.enqueue(`chunk ${n}`); say(`wrote chunk ${n}`); stage.pulse("line", "page");
          },
        }, { highWaterMark: 0 });
        try {
          port.postMessage({ stream }, [stream]);
          stage.pulse("line", "page", { color: "teal", label: "ReadableStream", duration: 850 });
          say("transferred the ReadableStream");
        } catch {
          say("This browser cannot transfer streams yet.");
        }
      }, true);
    },
  },
];

// Three real origins. For top-level windows, there is no way for two already-open
// sites to connect to an introducer on their own: the handles come from a
// window.open() chain (Site A → Introducer → Site B). Each window is rendered as
// a cross-origin iframe inside this page so you can watch all three origins at
// once; Introducer and Site B start closed and only open when the opener calls
// window.open(). What each origin does is in /actor.js.
export async function introduce(stage, ui) {
  const actorUrl = (site, role, title, color) =>
    `${sites[site]}/actor.html?role=${role}&title=${encodeURIComponent(title)}&color=${encodeURIComponent(color)}`;
  const pendingHtml = (title, color, note) =>
    `<div class="here pending-note"><div class="box-title"><span class="dot" style="background:${color}"></span>${title}</div><p class="small muted">${note}</p></div>`;

  const leftUrl = actorUrl("florist", "side", "Site A", "#e0364c");
  const introUrl = actorUrl("library", "introducer", "Introducer", "#f5b700");
  const rightUrl = actorUrl("planner", "side", "Site B", "#0e9f8e");

  const left = stage.box("left", { as: "window", title: "Site A", src: leftUrl });
  stage.box("intro", {
    kind: "window", as: "window", pending: true, url: introUrl,
    html: pendingHtml("Introducer", "#f5b700", "Not open yet. Waiting for Site A to call window.open()."),
  });
  stage.box("right", {
    kind: "window", as: "window", pending: true, url: rightUrl,
    html: pendingHtml("Site B", "#0e9f8e", "Not open yet. Waiting for Introducer to call window.open()."),
  });
  await left.whenReady;

  let alive = true, met = 0, directTimer = null;
  stage.cleanup(() => { alive = false; clearTimeout(directTimer); });

  let openBBtn, passPortsBtn, talkA, talkB, removeBtn;

  // Buttons are created in exact chronological order so manual controls match Next.
  ui.button("Site A opens Introducer", async (btn) => {
    btn.disabled = true;
    await stage.open("intro", { src: introUrl, title: "Introducer" });
    if (!alive) return;
    const ch = new MessageChannel();
    stage.post("left", { cmd: "port", note: "called window.open(Introducer), sent port via postMessage" }, [ch.port1]);
    stage.post("intro", { cmd: "port", side: "left", note: "opened by Site A, received port from opener" }, [ch.port2]);
    stage.cable("i-left", "left", "intro", "ink", "to A");
    stage.pulse("i-left", "left", { color: "ink", label: "port", duration: 600 });
    openBBtn.disabled = false;
  }, false, true);

  openBBtn = ui.button("Introducer opens Site B", async (btn) => {
    btn.disabled = true;
    await stage.open("right", { src: rightUrl, title: "Site B" });
    if (!alive) return;
    const ch = new MessageChannel();
    stage.post("intro", { cmd: "port", side: "right", note: "called window.open(Site B), sent port via postMessage" }, [ch.port1]);
    stage.post("right", { cmd: "port", note: "opened by Introducer, received port from opener" }, [ch.port2]);
    stage.cable("i-right", "intro", "right", "ink", "to B");
    stage.pulse("i-right", "intro", { color: "ink", label: "port", duration: 600 });
    passPortsBtn.disabled = false;
  }, true);

  passPortsBtn = ui.button("Pass port1 & port2 over those ports", (btn) => {
    btn.disabled = true;
    stage.post("intro", { cmd: "introduce" });
  }, true);

  talkA = ui.button("Site A says hello", () => stage.post("left", { cmd: "talk" }), true);
  talkB = ui.button("Site B says hello", () => stage.post("right", { cmd: "talk" }), true);
  removeBtn = ui.button("Close the introducer", (btn) => { stage.remove("intro"); btn.disabled = true; }, true);

  stage.on((name, data) => {
    if (data.wire === "met" && ++met === 2) {
      const reduced = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
      // Let the yellow port1 and port2 packets visibly finish riding down the
      // dark cables before snapping the direct yellow channel into place.
      directTimer = setTimeout(() => {
        if (!alive) return;
        stage.cable("direct", "left", "right", "yellow", "port1 ↔ port2");
        talkA.disabled = talkB.disabled = removeBtn.disabled = false;
      }, reduced ? 120 : 920);
    }
  });
}

// What each demo does when it plays itself: which button, and what to watch.
// A step is [start of the button's label, what happens, pause after in ms].
export const TOURS = {
  hello: { steps: [
    ["Open a channel", "Creates a MessageChannel and transfers port2 over to the frame, forming a private channel."],
    ["Send a ping", "Sends ping 1 down port1 and receives pong 1 right back on the same channel."],
  ] },
  introduce: { steps: [
    ["Site A opens Introducer", "Two unrelated tabs can't just connect to an introducer. Site A calls window.open() on the Introducer, makes a MessageChannel, and posts one end over that window handle.", 2200],
    ["Introducer opens Site B", "Now the Introducer calls window.open() on Site B and sends it a port of its own. The Introducer has a port to each side, while A and B still can't reach each other.", 2200],
    ["Pass port1 & port2 over those ports", "This is the key trick: the Introducer makes a fresh MessageChannel and transfers port1 down its port to Site A and port2 down its port to Site B. Watch the yellow ports ride over the existing cables, then snap into a direct channel.", 2800],
    ["Site A says hello", "Site A talks straight to Site B on port1 ↔ port2. Nothing goes through the Introducer."],
    ["Site B says hello", "Site B replies directly down port2 on the same yellow channel."],
    ["Close the introducer", "The Introducer closes and both of its dark cables vanish. The yellow direct channel stays alive."],
    ["Site A says hello", "Site A still reaches Site B. Once port1 and port2 were handed over, the Introducer was out of the loop."],
  ] },
  reply: { steps: [
    ["Connect Client one", "Transfers a request port between Client one and the Service."],
    ["Connect Client two", "Transfers a separate request port between Client two and the Service."],
    ["Client one asks", "Client one sends a question along with a fresh reply port. The answer returns on that reply port, then closes."],
    ["Client two asks", "Client two sends a question with its own reply port. Overlapping replies stay on separate ports so they never collide."],
  ] },
  attenuate: { steps: [
    ["Share read-only", "The owner creates a channel, keeps one end that only answers read, and transfers the read-only port to the guest."],
    ["Guest reads", "The guest reads the counter through its port and gets 41."],
    ["Guest tries to add", "The guest tries to increment the counter and gets denied by the owner's handler."],
    ["Owner adds one", "The owner increments its own counter to 42."],
    ["Revoke", "The owner closes its end of the guest's channel, cutting the cable immediately."],
    ["Guest reads", "The guest tries again and hears silence — closing a port doesn't fire an event on the far side."],
  ] },
  stream: { steps: [
    ["Open a channel", "Transfers port2 to the reader frame on another origin."],
    ["Send a stream", "Transfers a live ReadableStream down the port. The frame pulls chunks with back-pressure while this page is still producing them."],
  ] },
  functions: { steps: [
    ["Lend onTick()", "Wraps onTick() in a channel and transfers the callable port handle to the other origin."],
    ["Start the countdown", "The other origin invokes onTick() on each tick; every call executes back on this page.", 1800],
    ["Take the function back", "This page closes its end of the port, immediately revoking the callback."],
  ] },
  zerocopy: { steps: [
    ["Open a channel", "Transfers port2 to the frame on another origin."],
    ["Transfer 64 MB", "Moves 64 MB there and back without a JS copy. While it's in flight, this page holds 0 bytes."],
    ["Copy 64 MB", "Clones the same 64 MB instead of moving it so you can compare the round-trip time and memory held."],
  ] },
  tearoff: { steps: [
    ["Connect to the feed", "Transfers a feed port to the other origin and live ticks start arriving."],
  ], then: "Now press Tear it off. The widget moves into a popup window and keeps the live port. Browsers only open a popup for a real click." },
  tabserver: { steps: [
    ["Connect this tab to the Service Worker", "Registers the Service Worker and transfers a serve port so fetches under /patterns/served/ route back to this tab."],
    ["Load the served page", "The iframe navigates to a real URL. The Service Worker forwards the request up the port with a reply port, and this tab writes the HTML response."],
  ], then: "Edit the HTML on the left and press Load the served page again." },
  reload: { steps: [
    ["Connect the feed to the frame", "Transfers a live feed port into the frame and ticks start arriving.", 2200],
    ["Reload the frame", "On pagehide, the frame parks its port in the SharedWorker bank, reloads, and withdraws it with zero gaps."],
  ] },
  frozen: { steps: [
    ["Introduce the two workers", "Transfers port1 to Worker A and port2 to Worker B, snapping into a direct worker-to-worker channel."],
  ], then: "Now press Freeze this page for 3 seconds. The page locks up completely while both workers keep talking and painting." },
  halves: { steps: [
    ["Give the library the listening half", "Transfers a read-only ReadableStream to the library's origin while keeping the controller here.", 3200],
    ["Give the florist the writing half", "Transfers a write-only WritableStream to the florist's origin."],
    ["Florist: drop a note", "The florist writes a note into the box without being able to read what else is inside."],
    ["Close the feed", "Closes the ReadableStream cleanly so the library knows the feed ended."],
    ["Shut the drop box", "Errors the WritableStream controller."],
    ["Florist: drop a note", "The florist's next write rejects immediately."],
  ] },
  roundtrip: { steps: [
    ["Ask the library for its transform", "The library creates a redacting TransformStream and transfers both its writable and readable halves back to this page."],
    ["Send a line through it", "A line with an email address pipes through the library's origin and comes back redacted."],
    ["Send a line through it", "A card number goes through the same cross-origin pipe."],
  ] },
  lend: { steps: [
    ["Widget: try to connect by itself", "The widget tries opening a WebSocket directly — its CSP (default-src 'none') blocks all network access."],
    ["Open a connection to the server", "This page opens a WebSocket."],
    ["Lend the widget the connection", "Transfers the readable and writable streams of that connection straight into the locked-down widget."],
    ["Widget: say hello to the server", "The widget talks to the server through the lent streams without ever seeing the URL.", 2800],
    ["Close the connection", "This page closes the socket, cutting the widget off immediately."],
  ] },
  far: { steps: [
    ["Open a line for another device", "Creates a pairing code and QR link so a phone can meet this page over WebRTC."],
    ["Use a stand-in", "No phone handy, so a stand-in frame plays the other device. Once WebRTC connects, this page transfers the bridged port straight to the counter.", 4500],
    ["Other device: add one", "The other device posts down its port; the message lands in the sandboxed counter frame."],
    ["Other device: change the colour", "Another call down the bridged port; the reply comes right back."],
    ["Hang up", "Closes the WebRTC bridge and tears down the port."],
  ], then: "That is all of it. Start again and open the link on your phone to try it across two real devices." },
  audio: { steps: [], then: "Press Start the music, then Freeze this page for 3 seconds. Browsers require a real click to unlock audio." },
  signer: { steps: [
    ["Ask the vault", "Transfers a signing port from the vault origin — the non-extractable private key stays locked inside the vault."],
    ["Lend the shop", "Transfers a weaker port to the shop: orders only, max 3 uses."],
    ["Shop: sign an order", "The shop requests a signature; this page approves it, forwards to the vault, and verifies the returned signature."],
    ["Shop: try to sign a payment", "The shop tries signing a payment and this page refuses it before it ever reaches the vault."],
    ["Take the port back", "Closes the shop's attenuated port immediately."],
  ] },
};

// Mount one demo into a container: a stage, a step bar, and a row of buttons.
// Next does the next step for you and says what it did. Back returns to the
// step before, by starting over and redoing the steps up to it. The buttons
// underneath are the same actions, for doing it in your own order.
export function mount(container, demo, tours = TOURS, { autoplay = false } = {}) {
  container.innerHTML = `<div class="stage-el"></div><div class="stepper"><p class="caption" role="status" aria-live="polite" aria-atomic="true"></p><div class="steps" hidden><button class="tiny quiet back" type="button">‹ Back</button><button class="tiny accent fwd" type="button"></button><button class="tiny quiet pause" type="button" hidden>Pause</button></div></div><div class="controls"></div>`;
  const stage = new Stage(container.querySelector(".stage-el"));
  const controls = container.querySelector(".controls");
  const caption = container.querySelector(".caption");
  const stepsEl = container.querySelector(".steps");
  const back = container.querySelector(".back");
  const fwd = container.querySelector(".fwd");
  const pauseBtn = container.querySelector(".pause");
  const tour = demo.tour || tours[demo.id] || { steps: [] };
  const total = tour.steps.length;
  let playing = 0;       // changes whenever something new takes over, stopping prior runs
  let at = 0;            // how many steps have been done
  let busy = false;      // true while a step/back/reset transition is running
  let steppingFwd = false; // keeps Next focusable during a manual forward step
  let autoPlaying = false;
  let unsupportedReason = "";
  let playBtn = null;

  const say = (html) => { caption.innerHTML = html; };
  const esc = (t) => String(t).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
  const hints = new Map();
  for (const [label, text] of tour.steps) if (!hints.has(label)) hints.set(label, text);
  const hintFor = (label) => {
    if (at < total && label.startsWith(tour.steps[at][0])) return tour.steps[at][1];
    for (const [start, text] of hints) if (label.startsWith(start)) return text;
    return "";
  };
  const reducedMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

  const sync = () => {
    const usable = total > 0 && !unsupportedReason;
    stepsEl.hidden = !usable;
    back.disabled = busy || at === 0;
    fwd.disabled = busy && !steppingFwd;
    fwd.setAttribute("aria-disabled", String(busy));
    pauseBtn.hidden = !autoPlaying;
    if (playBtn) playBtn.textContent = autoPlaying ? "Stop" : "Play it for me";
    if (usable) {
      fwd.textContent = at < total ? `Next: ${tour.steps[at][0]} ›` : "Start again ↺";
    }
  };

  const stopPlayback = (note = "") => {
    playing++;
    autoPlaying = false;
    busy = false;
    controls.querySelector(".next")?.classList.remove("next");
    if (note) say(note);
    sync();
  };

  const ui = {
    button(label, fn, disabled = false, first = false) {
      const b = document.createElement("button");
      b.type = "button";
      // With a step bar, Next is the one bright button.
      b.className = "tiny" + (first && !total ? " accent" : " quiet");
      b.textContent = label; b.disabled = disabled;
      b.onclick = (event) => {
        // A real press takes over from the tour, and still says what it did.
        if (event.isTrusted) {
          if (autoPlaying) autoPlaying = false;
          playing++;
          controls.querySelector(".next")?.classList.remove("next");
          const hint = hintFor(b.textContent); if (hint) say(`<strong>${esc(b.textContent)}.</strong> ${esc(hint)}`);
          if (at < total && b.textContent.startsWith(tour.steps[at][0])) { at++; }
          sync();
        }
        fn(b);
      };
      first ? controls.prepend(b) : controls.append(b);
      return b;
    },
    link(label, href) {
      const a = document.createElement("a");
      a.textContent = label; a.href = href; a.target = "_blank"; a.rel = "noopener"; a.className = "small";
      controls.append(a);
      return a;
    },
    unsupported(reason) {
      unsupportedReason = reason || "This demo needs a browser feature that is not available here.";
    },
  };

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const find = (start) => [...controls.querySelectorAll("button")].find((b) => b.textContent.startsWith(start));
  // What the demo itself has said this browser cannot do, if anything. Demos write it into their own boxes
  // ("This browser cannot transfer streams yet."), where it is easy to miss while the step bar just says it stopped.
  const limit = () => [...container.querySelectorAll(".stage-el li, .stage-el p")].map((el) => el.textContent.trim()).find((text) => /^This browser (cannot|does not|lacks) /.test(text)) || "";

  // Do step i: wait for its button, show which one it is, press it, say what it did.
  // When lead is 0 and the button is already ready (as when a person presses Next),
  // run the click before any await so user activation carries through to audio or popups.
  async function step(i, mine, lead = 450) {
    const [start, text] = tour.steps[i];
    let button = find(start);
    if (!button || button.disabled) {
      for (let waited = 0; waited < 10000 && playing === mine; waited += 150) {
        button = find(start);
        if (button && !button.disabled) break;
        // If the button does not exist in DOM at all after 1.2s, stop early instead of hanging 10s.
        if (!button && waited >= 1200) break;
        // The demo has said what this browser cannot do, and the button is still shut: waiting longer will not open it.
        if (waited >= 1500 && limit()) break;
        await sleep(150);
      }
    }
    if (playing !== mine) return false;
    if (!button || button.disabled) {
      const why = limit();
      say(why ? `<span class="step">Stopped<span class="visually-hidden">.</span></span> ${esc(why)} So "${esc(start)}" cannot run here.` : `<span class="step">Stopped<span class="visually-hidden">.</span></span> Could not run "${esc(start)}" in this browser.`);
      return false;
    }
    say(`<span class="step">${i + 1} of ${total}<span class="visually-hidden">.</span></span> <strong>${esc(button.textContent)}.</strong> ${esc(text)}`);
    if (lead > 0) {
      button.classList.add("next");
      await sleep(reducedMotion() ? Math.min(lead, 120) : lead);
      button.classList.remove("next");
      if (playing !== mine) return false;
    }
    button.click();
    at = i + 1; sync();
    return true;
  }

  const ending = () => esc(tour.then || "That is all of it. Press any button to do it yourself, or Start again.");

  async function play() {
    if (unsupportedReason || !total) return;
    const mine = ++playing;
    autoPlaying = true;
    busy = false;
    sync();
    if (tour.before) { say("Starting in a moment."); await sleep(tour.before); if (playing !== mine) return; }
    for (let i = at; i < total; i++) {
      if (!(await step(i, mine, 950))) {
        if (playing === mine) { autoPlaying = false; sync(); }
        return;
      }
      await sleep(tour.steps[i][2] || 2200);
      if (playing !== mine) return;
    }
    autoPlaying = false;
    sync();
    say(ending());
  }

  const reset = async (auto, { restoreFocus = false } = {}) => {
    const mine = ++playing;
    autoPlaying = false;
    busy = true;
    at = 0;
    unsupportedReason = "";
    playBtn = null;
    sync();
    stage.reset(); controls.innerHTML = ""; say("");
    await demo.setup(stage, ui);
    if (playing !== mine) return;
    // If the demo declared steps but no matching first button exists, treat as unsupported
    // so Next never hangs silently for 10 seconds.
    if (!unsupportedReason && total > 0 && !find(tour.steps[0][0])) {
      unsupportedReason = "This demo needs a browser feature that is not available here.";
    }
    const usable = total > 0 && !unsupportedReason;
    if (usable) {
      const label = document.createElement("span");
      label.className = "small muted own";
      label.textContent = "Or press them yourself:";
      controls.prepend(label);
    }
    const again = ui.button("Start again", () => reset(false, { restoreFocus: true }));
    again.classList.add("reset");
    if (usable) {
      playBtn = ui.button("Play it for me", () => {
        if (autoPlaying) {
          stopPlayback(`<span class="step">${at} of ${total}<span class="visually-hidden">.</span></span> Paused. Press <strong>Next</strong> to continue, or <strong>Play it for me</strong> to resume.`);
          fwd.focus({ preventScroll: true });
        } else {
          at >= total ? reset(true) : play();
        }
      });
      playBtn.classList.add("reset");
      playBtn.style.marginLeft = "0";
    }
    busy = false;
    sync();
    if (unsupportedReason) {
      say(esc(unsupportedReason));
      return;
    }
    if (auto) {
      play();
    } else {
      say(total ? `<span class="step">${total} steps<span class="visually-hidden">.</span></span> Press <strong>Next</strong>. Each press does one step for you and says what happened.` : esc(tour.then || ""));
      if (restoreFocus) {
        if (usable) fwd.focus({ preventScroll: true });
        else controls.querySelector("button:not(:disabled)")?.focus({ preventScroll: true });
      }
    }
  };

  pauseBtn.onclick = () => {
    stopPlayback(`<span class="step">${at} of ${total}<span class="visually-hidden">.</span></span> Paused. Press <strong>Next</strong> to continue, or <strong>Play it for me</strong> to resume.`);
    fwd.focus({ preventScroll: true });
  };

  fwd.onclick = async () => {
    if (busy) return;
    if (at >= total) return reset(false, { restoreFocus: true });
    const hadFocus = document.activeElement === fwd;
    const mine = ++playing;
    autoPlaying = false;
    steppingFwd = true;
    busy = true;
    sync();
    const i = at;
    let ok = false;
    try {
      ok = await step(i, mine, 0);
    } finally {
      if (playing === mine) {
        steppingFwd = false;
        busy = false;
        sync();
        if (hadFocus && document.activeElement !== fwd && !fwd.disabled) fwd.focus({ preventScroll: true });
      }
    }
    if (ok && i + 1 === total) {
      await sleep(Math.min(tour.steps[i][2] || 2200, 2200));
      if (playing === mine && tour.then) say(`${caption.innerHTML} ${ending()}`);
    }
  };

  // There is no undo for a port that has been closed or a frame that has been
  // destroyed, so going back means starting over and redoing the earlier steps.
  back.onclick = async () => {
    if (busy || at === 0) return;
    const target = Math.max(0, at - 1);
    const mineStart = ++playing;
    autoPlaying = false;
    busy = true;
    sync();
    await reset(false);
    if (playing < mineStart) return;
    const mine = ++playing;
    busy = true;
    sync();
    try {
      for (let i = 0; i < target; i++) {
        if (!(await step(i, mine, 120))) break;
        const pause = tour.steps[i][2] || 0;
        await sleep(i === target - 1 ? 0 : pause > 2200 ? pause : 450);
        if (playing !== mine) return;
      }
    } finally {
      if (playing === mine) {
        busy = false;
        sync();
        (back.disabled ? fwd : back).focus();
      }
    }
  };

  // Set up now. A pattern's own page plays its demo when it comes into view, so
  // that it is seen working. ?play=1 forces that anywhere and ?play=0 stops it.
  // Never autoplay when prefers-reduced-motion is enabled or for heavy demos.
  const ready = reset(false);
  const wish = new URLSearchParams(location.search).get("play");
  const shouldAuto = total && wish !== "0" && (wish === "1" || (autoplay && !demo.noAutoplay && !reducedMotion() && !navigator.webdriver));
  let io = null;
  if (shouldAuto) {
    io = new IntersectionObserver((entries) => {
      if (!entries[0].isIntersecting) return;
      io.disconnect();
      const before = playing;
      ready.then(() => { if (playing === before && !unsupportedReason) play(); });
    }, { threshold: 0.6 });
    io.observe(container.querySelector(".stage-el"));
  }
  return { stage, destroy() { io?.disconnect(); playing++; stage.destroy(); } };
}
