// Between real origins. The outer boxes here aren't sandboxes — they load real
// cross-origin pages with their own storage.
import { sites } from "/_sites.js";

const COLOR = { yellow: "#f5b700", red: "#e0364c", teal: "#0e9f8e" };
const actor = (stage, name, site, role, title, color, extra = "") => {
  const box = stage.box(name, { src: `${sites[site]}/actor.html?role=${role}&title=${encodeURIComponent(title)}&color=${encodeURIComponent(COLOR[color])}${extra}`, title });
  return box;
};
const pageBox = (stage, title, extra = "") => {
  const box = stage.box("page", { html: `<div class="here"><div class="box-title">${title}</div>${extra}<ul class="log" role="log" aria-live="polite"></ul></div>` });
  const ul = box.node.querySelector("ul");
  const say = (text) => { const li = document.createElement("li"); li.textContent = text; ul.prepend(li); while (ul.children.length > 6) ul.lastChild.remove(); };
  return { say, node: box.node };
};

export const origins = [
  {
    id: "halves",
    title: "Send only the readable side of a stream",
    blurb: "A stream is directional, so you can hand one origin read-only access and another write-only access. The library site gets a <code>ReadableStream</code> it can only listen to; the florist site gets a <code>WritableStream</code> it can only post into. Close the feed or error the drop box and the other origin is cut off cleanly.",
    code: `<span class="c">// listen only</span>
library.postMessage({ readable }, origin, [readable]);

<span class="c">// write only</span>
const writable = new WritableStream({ start(c) { box = c; }, write: keep });
florist.postMessage({ writable }, origin, [writable]);
box.error(new Error("shut"));               <span class="c">// later: their next write fails</span>`,
    async setup(stage, ui) {
      const listener = actor(stage, "listener", "library", "listener", "Library, a real site", "teal");
      const { say } = pageBox(stage, "This page owns both");
      const dropper = actor(stage, "dropper", "florist", "dropper", "Florist, a real site", "red");
      await Promise.all([listener.whenReady, dropper.whenReady]);
      let feed = null, timer = null, shut = null, n = 0, alive = true;
      stage.cleanup(() => { alive = false; clearInterval(timer); try { feed?.close(); } catch {} });
      let give, drop, close, shutBtn;
      ui.button("Give the library the listening half", async (btn) => {
        btn.disabled = true;
        const readable = new ReadableStream({
          start(controller) { feed = controller; },
          cancel() { clearInterval(timer); },
        });
        await stage.transfer("page", "listener", { color: "teal", label: "ReadableStream", duration: 680 });
        if (!alive) return;
        try {
          stage.post("listener", { cmd: "feed", readable }, [readable]);
          timer = setInterval(() => {
            if (!alive || !listener.frame?.isConnected) return clearInterval(timer);
            try { feed.enqueue(`tick ${++n}`); stage.pulse("feed", "page"); }
            catch { clearInterval(timer); }
          }, 900);
          stage.cable("feed", "page", "listener", "teal", "stream");
          say("transferred the ReadableStream, kept the controller");
          give.disabled = close.disabled = false;
        } catch {
          say("This browser cannot transfer streams yet.");
        }
      }, false, true);
      give = ui.button("Give the florist the writing half", async (btn) => {
        btn.disabled = true;
        const writable = new WritableStream({ start(controller) { shut = controller; }, write(note) { say("found in the box: " + note); } });
        await stage.transfer("page", "dropper", { color: "red", label: "WritableStream", duration: 680 });
        if (!alive) return;
        try {
          stage.post("dropper", { cmd: "box", writable }, [writable]);
          stage.cable("box", "dropper", "page", "red", "stream");
          drop.disabled = shutBtn.disabled = false;
        } catch {
          say("This browser cannot transfer streams yet.");
        }
      }, true);
      drop = ui.button("Florist: drop a note", () => stage.post("dropper", { cmd: "drop" }), true);
      close = ui.button("Close the feed", (btn) => { clearInterval(timer); try { feed.close(); } catch {} btn.disabled = true; say("closed the feed"); stage.cut("feed"); }, true);
      shutBtn = ui.button("Shut the drop box", (btn) => { shut.error(new Error("the owner shut it")); btn.disabled = true; stage.cut("box"); say("shut the box — the next note will bounce"); }, true);
    },
  },
  {
    id: "roundtrip",
    title: "Pipe your data through another site, and get it back",
    blurb: "A <code>TransformStream</code> has two ends, and both are transferable. The library site creates one that redacts email addresses and card numbers and transfers both its writable and readable sides back to this page. From here it's a normal <code>pipeThrough</code>: your lines cross origins, get transformed by code this page never loads, and come back with real back-pressure.",
    code: `<span class="c">// the library, on its own origin</span>
const { readable, writable } = new TransformStream({ transform: redact });
parent.postMessage({ readable, writable }, callerOrigin, [readable, writable]);

<span class="c">// this page</span>
myLines.pipeThrough({ readable, writable }).pipeTo(screen);`,
    async setup(stage, ui) {
      const { say } = pageBox(stage, "This page has private lines");
      const redactor = actor(stage, "redactor", "library", "redactor", "Library, a real site", "teal");
      const out = stage.box("out", { html: `<div class="here"><div class="box-title">What came back</div><ul class="log" role="log" aria-live="polite"><li class="muted">nothing yet</li></ul></div>` });
      await redactor.whenReady;
      const lines = ["Write to ada@example.com about the order", "Card 4929 1234 5678 9012, expires soon", "Call 020 7946 0991 after six", "Nothing secret in this one"];
      let writer = null, i = 0, alive = true;
      stage.cleanup(() => { alive = false; try { writer?.close(); } catch {} });
      let send;
      stage.on(async (name, data) => {
        if (name !== "redactor" || !alive) return;
        if (data.wire === "error") { say("This browser cannot transfer streams yet."); return; }
        if (data.wire !== "transform") return;
        await stage.transfer("redactor", "page", { color: "teal", label: "Transform streams", duration: 680 });
        if (!alive) return;
        try {
          writer = data.writable.getWriter();
          const list = out.node.querySelector("ul"); list.innerHTML = "";
          data.readable.pipeTo(new WritableStream({ write(line) { const li = document.createElement("li"); li.textContent = line; list.prepend(li); while (list.children.length > 6) list.lastChild.remove(); stage.pulse("back", "redactor", { color: "teal", label: "redacted", duration: 500 }); } })).catch(() => {});
          stage.cable("there", "page", "redactor", "teal", "stream");
          stage.cable("back", "redactor", "out", "teal", "stream");
          say("holding both ends of the library's transform");
          send.disabled = false;
        } catch {
          say("This browser cannot transfer streams yet.");
        }
      });
      ui.button("Ask the library for its transform", (btn) => { stage.post("redactor", { cmd: "offer" }); btn.disabled = true; }, false, true);
      send = ui.button("Send a line through it", () => { const line = lines[i++ % lines.length]; writer.write(line).catch(() => {}); say("sent: " + line); stage.pulse("there", "page", { color: "yellow", label: "raw line", duration: 500 }); }, true);
    },
  },
  {
    id: "lend",
    title: "Lend someone a network connection you opened",
    blurb: "The widget on the right is locked down with <code>default-src 'none'</code> so it can't touch the network at all. This page opens a WebSocket and transfers the readable and writable streams straight into the widget (using <code>WebSocketStream</code> on Chromium, or a standard <code>WebSocket</code> wrapped in streams elsewhere). The widget can talk to that one socket without ever learning the URL or opening another, and closing the socket cuts it off instantly.",
    code: `const socket = new WebSocketStream(url);        <span class="c">// Chromium only; keep it so close() ends the loan</span>
const { readable, writable } = await socket.opened;
widget.postMessage({ readable, writable }, widgetOrigin, [readable, writable]);

<span class="c">// the widget, which has no network access of its own</span>
await writable.getWriter().write("hello");
const { value } = await readable.getReader().read();   <span class="c">// the server's answer</span>`,
    async setup(stage, ui) {
      const echo = `${location.origin.replace(/^http/, "ws")}/echo`;
      const { say } = pageBox(stage, "This page opens the connection");
      await stage.frame("widget", {
        title: "Widget with no network", color: "red",
        csp: "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'",
        script: () => {
          let writer = null, n = 0;
          log("sandboxed with default-src 'none'");
          on("own", (data) => {
            try {
              const ws = new WebSocket(data.url);
              ws.onopen = () => { log("I opened my own connection"); ws.close(); };
              ws.onerror = () => log("I tried to connect by myself and was blocked");
            } catch { log("I tried to connect by myself and was blocked"); }
          });
          on("line", async (data) => {
            log(`lent ${data.writable ? "both ends" : "the listening end"} of a connection`);
            writer = data.writable ? data.writable.getWriter() : null;
            const reader = data.readable.getReader();
            for (;;) {
              const { value, done } = await reader.read().catch(() => ({ done: true }));
              if (done) { log("the connection was closed by its owner"); writer = null; break; }
              log(String(value)); tell("heard");
            }
          });
          on("say", async () => {
            if (!writer) return log("I have nothing to speak into");
            try { await writer.write(`hello ${++n} from the widget`); log(`said hello ${n}`); tell("pulse", { cable: "lent-out" }); }
            catch { log("the connection is gone"); writer = null; }
          });
        },
      });
      stage.on((name, data) => { if (name === "widget" && data.wire === "heard") stage.pulse("lent", "page"); });
      const open = async () => {
        if ("WebSocketStream" in self) { const wss = new WebSocketStream(echo); const { readable, writable } = await wss.opened; return { readable, writable, close: () => wss.close(), how: "WebSocketStream" }; }
        const ws = new WebSocket(echo);
        await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(new Error("could not connect")); });
        const readable = new ReadableStream({
          start(c) {
            ws.onmessage = (e) => c.enqueue(e.data);
            ws.onerror = () => { try { c.error(new Error("socket error")); } catch {} };
            ws.onclose = () => { try { c.close(); } catch {} };
          },
          cancel() { ws.close(); },
        });
        const writable = new WritableStream({
          write(chunk) { if (ws.readyState !== 1) throw new Error("socket closed"); ws.send(chunk); },
          close() { ws.close(); },
          abort() { ws.close(); },
        });
        return { readable, writable, close: () => ws.close(), how: "a WebSocket wrapped in streams" };
      };
      let line = null, alive = true;
      stage.cleanup(() => { alive = false; try { line?.close(); } catch {} });
      let lend, hello, back;
      ui.button("Widget: try to connect by itself", () => stage.post("widget", { cmd: "own", url: echo }), false, true);
      ui.button("Open a connection to the server", async (btn) => {
        btn.disabled = true;
        try { line = await open(); if (!alive) return line.close(); say(`connected, using ${line.how}`); lend.disabled = false; }
        catch (err) { say("could not connect: " + err.message); btn.disabled = false; }
      });
      lend = ui.button("Lend the widget the connection", async (btn) => {
        btn.disabled = true;
        await stage.transfer("page", "widget", { color: "red", label: "WS streams", duration: 680 });
        if (!alive) return;
        try {
          stage.post("widget", { cmd: "line", readable: line.readable, writable: line.writable }, [line.readable, line.writable]);
          stage.cable("lent", "page", "widget", "red", "stream");
          stage.cable("lent-out", "widget", "page", "red", "stream");
          say("transferred both streams — kept the socket handle here");
          hello.disabled = back.disabled = false;
        } catch {
          say("This browser cannot transfer streams yet.");
        }
      }, true);
      hello = ui.button("Widget: say hello to the server", () => stage.post("widget", { cmd: "say" }), true);
      back = ui.button("Close the connection", (btn) => { line.close(); btn.disabled = true; stage.cut("lent"); stage.cut("lent-out"); say("closed the socket — the widget is cut off"); }, true);
    },
  },
];
