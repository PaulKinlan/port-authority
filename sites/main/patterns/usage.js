// Real-world usage snippets and concrete scenarios for each pattern.
// New domain modules export their own usage entries and merge here.
import { securityUsage } from "/patterns/security.js";
import { archUsage } from "/patterns/arch.js";
import { opsUsage } from "/patterns/ops.js";

export const usage = {
  attenuate: {
    code: `<span class="c">// document editor + third-party word-count plugin in an iframe</span>
const grant = readOnly(counter);
plugin.contentWindow.postMessage({ counter: grant.port }, pluginOrigin, [grant.port]);

<span class="c">// inside the plugin: const port = event.data.counter;</span>
port.postMessage("read");
port.onmessage = (e) =&gt; show(e.data);

<span class="c">// user disables the plugin, signs out, or opens a private doc</span>
offButton.onclick = () =&gt; grant.revoke();

<span class="c">// The plugin still holds its port, but nothing answers it now.</span>
<span class="c">// No close event fires, so the plugin needs a timeout to notice.</span>`,
    when: "Say you're building a document editor and want to support third-party plugins like a word counter. When the user turns the plugin on, you hand it a read-only port; when they turn it off, sign out, or open a private document, you call <code>revoke()</code>. You don't have to trust the plugin to clean up after itself, and each plugin gets its own channel so revoking one won't affect any others.",
  },

  hello: {
    code: `<span class="c">// inside an embedded support-chat iframe on a shop's order page</span>
addEventListener("message", (event) =&gt; {
  <span class="c">// verify the origin once here — messages on the port need no origin check</span>
  if (event.origin !== shopOrigin || event.data !== "here") return;
  const port = event.ports[0];          <span class="c">// port2 now belongs to the frame</span>
  <span class="c">// any message posted before this ran queued inside the port</span>
  port.onmessage = (e) =&gt; {
    if (e.data === "ping") port.postMessage("pong");
    else showOrder(e.data.order);
  };
});

<span class="c">// back in the shop's page when the user opens an order</span>
port1.postMessage({ order: "A-1041" });`,
    when: "A shop embeds a third-party support chat iframe on its order page. Once the iframe loads, the shop creates a <code>MessageChannel</code> and posts one end in. The chat validates <code>event.origin</code> once when the port arrives and keeps the port. After that, order details flow down the private channel — analytics and third-party scripts listening to <code>window</code> message events never see a byte of it.",
  },

  introduce: {
    code: `<span class="c">// Site A (a print shop) wants photos. When the user clicks "Choose photos",</span>
<span class="c">// Site A calls window.open() on a picker window and posts it a port (toA).</span>
const picker = window.open(pickerUrl, "", "popup");
const line = new MessageChannel();
<span class="c">// once the picker signals ready:</span>
picker.postMessage("line", pickerOrigin, [line.port2]);  <span class="c">// picker keeps this as toA</span>

<span class="c">// In the picker, the user chooses a photo service. The picker calls window.open()</span>
<span class="c">// on that service, sends it a port (toB), creates a new MessageChannel(),</span>
<span class="c">// transfers port1 down toA and port2 down toB, and closes itself.</span>

<span class="c">// Back in the print shop, port1 arrives on its existing port to the picker:</span>
line.port1.onmessage = (e) =&gt; {
  const store = e.ports[0];             <span class="c">// port1 of the fresh direct channel</span>
  line.port1.close();                   <span class="c">// picker is out of the loop now</span>
  show("Connected to " + e.data.meet);
  store.onmessage = (m) =&gt; addToOrder(m.data.photo);
  store.postMessage({ want: "photos" });
};`,
    when: "A print shop wants photos stored on a third-party photo site it doesn't have an integration with. When the user clicks Choose photos, the shop calls <code>window.open()</code> on a picker window and hands it a port. The user picks their photo provider, so the picker calls <code>window.open()</code> on that provider, transfers a fresh channel's ends down both ports (or forwards a caller-minted port untouched), and closes. If both sites are already embedded in <code>&lt;iframe&gt;</code> elements on one host page, the host page wires them directly without any popups.",
  },

  reply: {
    code: `<span class="c">// a writing app spell-checking paragraphs concurrently in a worker</span>
const service = new Worker("/spelling.js");

<span class="c">// two paragraphs go out at once</span>
const [intro, chapter] = await Promise.all([
  ask(service, { text: introText }),
  ask(service, { text: chapterText }),
]);
underline(introBox, intro);
underline(chapterBox, chapter);

<span class="c">// in spelling.js: reply on the port attached to this request</span>
onmessage = async (e) =&gt; {
  const reply = e.ports[0];
  reply.postMessage(await mistakesIn(e.data.text));
  reply.close();
};

<span class="c">// Even if the short paragraph finishes first, every reply lands on the right</span>
<span class="c">// promise. Add a timeout in production so an unanswered port doesn't leak.</span>`,
    when: "A writing app runs spell-check in a Web Worker while the user edits, firing off multiple paragraphs concurrently. Because each request carries a dedicated reply port, results for a long chapter can't collide with a short intro no matter what order they finish in — and the worker stays completely stateless.",
  },

  stream: {
    code: `<span class="c">// spreadsheet app streaming a huge table to a third-party chart iframe</span>
let next = 0;
const nextChunk = () =&gt; sheet.rows.slice(next, (next += 500));
const stream = new ReadableStream({
  pull(controller) {                    <span class="c">// only runs when the chart has room for more</span>
    if (next &gt;= sheet.rows.length) return controller.close();
    controller.enqueue(nextChunk());
  },
});
try { port.postMessage({ stream }, [stream]); }
catch { showError("This browser can't transfer streams yet."); }

<span class="c">// in the chart iframe</span>
async function use(rows) { await chart.add(rows); }
port.onmessage = async ({ data }) =&gt; {
  for await (const chunk of data.stream) await use(chunk);  <span class="c">// slow chart slows pull()</span>
  chart.finish();
};`,
    when: "A spreadsheet app hands a million-row sheet to a third-party chart iframe without serialising the whole dataset into RAM. It transfers a <code>ReadableStream</code> that slices 500 rows whenever the chart asks for more; if the chart falls behind, back-pressure automatically throttles the spreadsheet. Works in Chrome, Firefox, and Safari 27+.",
  },

  functions: {
    code: `<span class="c">// photo site lending a progress-bar callback to an embedded resizing tool</span>
const onProgress = (done, total) =&gt; { bar.max = total; bar.value = done; };
const grant = lend(onProgress);
tool.contentWindow.postMessage({ resize: photos }, toolOrigin, [grant.port]);

<span class="c">// inside the resizing iframe</span>
addEventListener("message", async (event) =&gt; {
  if (event.origin !== photoSiteOrigin) return;
  const onProgress = borrow(event.ports[0]);
  let done = 0;
  for (const photo of event.data.resize) {
    await shrink(photo);
    onProgress(++done, event.data.resize.length);  <span class="c">// executes in the host page</span>
  }
});

<span class="c">// user dismisses the progress UI: revoke the callback port</span>
dismissButton.onclick = () =&gt; grant.revoke();`,
    when: "A photo app embeds a third-party batch resizer and wants it to drive a native progress bar without giving the iframe DOM access. You wrap <code>onProgress</code> in a channel and transfer the far end; the iframe calls it like a normal function, and calling <code>revoke()</code> disconnects it cleanly if the user navigates away.",
  },

  zerocopy: {
    code: `<span class="c">// photo editor transferring raw RGBA pixel data to a filter plugin</span>
const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
const buffer = image.data.buffer;       <span class="c">// 48 MB for 4000×3000 RGBA</span>
port.postMessage(buffer, [buffer]);
<span class="c">// buffer.byteLength is now 0 — no duplicate 48 MB copy in JS heap</span>

<span class="c">// plugin mutates the bytes and transfers the exact same buffer back</span>
port.onmessage = ({ data: buffer }) =&gt; {
  sepia(new Uint8ClampedArray(buffer));
  port.postMessage(buffer, [buffer]);
};

<span class="c">// host wraps the returned buffer in a fresh ImageData view</span>
port.onmessage = ({ data: buffer }) =&gt;
  ctx.putImageData(new ImageData(new Uint8ClampedArray(buffer), canvas.width), 0, 0);`,
    when: "A browser photo editor runs a 48 MB pixel buffer (4000×3000 RGBA) through a worker or sandboxed filter plugin. Transferring the <code>ArrayBuffer</code> hands ownership across without doubling peak RAM; once the filter finishes, it transfers the same buffer back so the editor can paint it.",
  },

  tearoff: {
    code: `<span class="c">// trading dashboard letting users pop a live ticker out onto a second monitor</span>
<span class="c">// /meter.html in the popup: announce ready, then take over the live port</span>
let port = null;
opener.postMessage("ready", location.origin);
addEventListener("message", (event) =&gt; {
  if (event.origin !== location.origin || !event.data.feed) return;
  port = event.data.feed;
  port.onmessage = (e) =&gt; showPrice(e.data);
});
<span class="c">// popup closing: return the port to the opener</span>
addEventListener("pagehide", () =&gt; { if (port) { opener.postMessage({ back: true }, location.origin, [port]); port = null; } });

<span class="c">// host page hands over the port on "ready" and catches it on return</span>
addEventListener("message", (event) =&gt; {
  if (event.source !== win || event.origin !== location.origin) return;
  if (event.data === "ready" &amp;&amp; port) { win.postMessage({ feed: port }, location.origin, [port]); port = null; }
  if (event.data.back) { port = event.ports[0]; port.onmessage = (e) =&gt; showPrice(e.data); }
});`,
    when: "A live dashboard or chat widget gets its updates over a <code>MessagePort</code>, and the user wants to pop that panel out onto a second screen. Opening a popup and transferring the port straight into it keeps the stream ticking with zero re-authentication and zero missed events; closing the popup hands the port straight back.",
  },

  tabserver: {
    code: `<span class="c">// in-browser IDE serving unsaved files from memory (like StackBlitz / vscode.dev)</span>
const offer = () =&gt; {
  const channel = new MessageChannel();
  channel.port1.onmessage = (event) =&gt; {
    const path = new URL(event.data.url).pathname;
    const body = files.get(path) || "Not found";
    event.ports[0].postMessage({ body, headers: { "content-type": typeOf(path) } });
  };
  registration.active.postMessage({ serve: true }, [channel.port2]);
};
offer();

<span class="c">// Service Worker saves tabPort and re-requests it if restarted after idle</span>
onmessage = (event) =&gt; { if (event.data.serve) tabPort = event.ports[0]; };
navigator.serviceWorker.onmessage = (event) =&gt; { if (event.data === "need-port") offer(); };

previewButton.onclick = () =&gt; window.open("/preview/index.html");`,
    when: "An in-browser code editor (like StackBlitz WebContainers or vscode.dev) keeps unsaved build outputs in memory and wants a real live-preview URL with working ES module imports and relative paths. Host the preview Service Worker on a dedicated preview subdomain so user-edited scripts can't touch your main app's cookies or storage, and hand it a port to your editor tab.",
  },

  reload: {
    code: `<span class="c">// /bank.js (SharedWorker): park ports under a per-tab key</span>
const kept = new Map();
onconnect = ({ ports: [client] }) =&gt; {
  client.onmessage = ({ data, ports }) =&gt; {
    if (data.deposit) return kept.set(data.deposit, ports[0]);
    const port = kept.get(data.withdraw);
    kept.delete(data.withdraw);
    client.postMessage({ found: !!port }, port ? [port] : []);
  };
};

<span class="c">// in the page: keep a per-tab token in sessionStorage</span>
const key = sessionStorage.portKey || (sessionStorage.portKey = crypto.randomUUID());
const resume = (p) =&gt; { port = p; port.onmessage = (e) =&gt; showEvent(e.data); };
bank.port.onmessage = ({ data, ports }) =&gt; data.found ? resume(ports[0]) : connectAgain();
addEventListener("pageshow", (e) =&gt; { if (e.persisted &amp;&amp; !port) bank.port.postMessage({ withdraw: key }); });`,
    when: "A notes app is connected via a <code>MessagePort</code> to a user's calendar or local tool picked through a chooser. When the user hits reload, the page deposits the port into a <code>SharedWorker</code> during <code>pagehide</code> and withdraws it on the next load — avoiding another permission prompt and keeping messages sent mid-reload intact. Fall back cleanly to reconnecting after a crash or on browsers without <code>extendedLifetime: true</code>.",
  },

  router: {
    code: `<span class="c">// multi-window POS app: orders, kitchen, and driver screens open in any order</span>
const { port } = new SharedWorker("/router-worker.js");
port.postMessage({ iam: "kitchen" });
port.onmessage = ({ data }) =&gt; {
  if (data.undelivered) return warn("No window called " + data.undelivered + " is open");
  show(data.from, data.text);
  port.postMessage({ to: data.from, text: "started" });
};
readyButton.onclick = () =&gt; port.postMessage({ to: "driver", text: "two tulip bunches ready" });

<span class="c">// inside the SharedWorker router</span>
const table = new Map();
const nameOf = (port) =&gt; [...table].find(([, p]) =&gt; p === port)?.[0];`,
    when: "A multi-screen web app (like an orders counter, kitchen display, and dispatch board) opens windows in arbitrary order with no parent/opener relationships between them. Each window registers its role with a <code>SharedWorker</code> router and sends messages by role name — getting immediate <code>undelivered</code> feedback if a screen isn't open, or upgrading busy pairs to direct channels.",
  },

  frozen: {
    code: `<span class="c">// live market feed: workerA parses WebSocket frames, workerB paints the chart</span>
const workerA = new Worker("/parse.js"), workerB = new Worker("/draw.js");
const surface = chart.transferControlToOffscreen();
workerB.postMessage({ surface }, [surface]);

<span class="c">// /parse.js: send parsed ticks directly into workerB's port</span>
const socket = new WebSocket("wss://prices.example/live");
onmessage = ({ ports: [toDraw] }) =&gt; { socket.onmessage = (e) =&gt; toDraw.postMessage(parse(e.data)); };

<span class="c">// /draw.js: paint ticks directly onto the OffscreenCanvas</span>
let ctx = null;
onmessage = ({ data, ports: [fromParse] }) =&gt; {
  if (data.surface) ctx = data.surface.getContext("2d");
  if (fromParse) fromParse.onmessage = (e) =&gt; draw(ctx, e.data);
};`,
    when: "A financial dashboard renders a live chart alongside a massive sortable table. Wiring the WebSocket parser worker directly to the <code>OffscreenCanvas</code> chart worker keeps the chart ticking smoothly even when sorting 50,000 rows stalls the main thread.",
  },

  signer: {
    code: `<span class="c">// purchasing portal + identity vault iframe + third-party ordering widget</span>
const ECDSA = { name: "ECDSA", namedCurve: "P-256" }, SHA = { name: "ECDSA", hash: "SHA-256" };
const sign = (key, text) =&gt; crypto.subtle.sign(SHA, key, new TextEncoder().encode(text));
port.postMessage({ publicKey: await crypto.subtle.exportKey("jwk", publicKey) });

<span class="c">// host page attenuates the vault port before lending it to the widget</span>
const forShop = new Set();
vault.onmessage = ({ data }) =&gt; {
  if (data.publicKey) publish(data.publicKey);
  else if (forShop.delete(data.id)) lent.postMessage(data);
};
const refuse = (data) =&gt; lent.postMessage({ id: data.id, refused: "orders only, 3 uses max" });

<span class="c">// sign out: revoke immediately without touching the vault</span>
lent.close();`,
    when: "A company purchasing app embeds a third-party ordering widget that needs signed purchase orders, while the private key lives in a separate identity vault origin. Instead of copying a <code>CryptoKey</code> (which can't be revoked once saved in IndexedDB), you hand the widget a 3-use, orders-only signing port and close it on sign-out.",
  },

  halves: {
    code: `<span class="c">// community noticeboard embedding both read-only displays and write-only submitters</span>
let open = true;
const readable = new ReadableStream({ start(c) { feed = c; }, cancel() { open = false; } });
const keep = (notice) =&gt; { if (open) feed.enqueue(notice); };

<span class="c">// display iframe: can only read</span>
const reader = readable.getReader();
for (;;) {
  const { value, done } = await reader.read();
  if (done) break;
  show(value);
}

<span class="c">// submitter iframe: can only write</span>
const writer = writable.getWriter();
try { await writer.write("Tulips half price on Friday"); }
catch { show("Submission box closed"); }`,
    when: "A host app embeds both a read-only display widget and a write-only submission widget from different vendors. Transferring a <code>ReadableStream</code> to the display and a <code>WritableStream</code> to the submitter enforces directionality at the API level — and lets you error a spammy writer without interrupting anyone else.",
  },

  roundtrip: {
    code: `<span class="c">// support desk piping customer chat through a third-party PII redactor</span>
const redact = (line, controller) =&gt;
  controller.enqueue(line.replace(/[0-9][0-9 -]{6,}[0-9]/g, "[redacted]"));

addEventListener("message", (e) =&gt; {
  if (e.origin !== serviceOrigin || !e.data?.readable) return;
  const { readable, writable } = e.data;
  const myLines = new ReadableStream({ start(c) { chat.onmessage = (m) =&gt; c.enqueue(m.data); } });
  const screen = new WritableStream({ write(line) { agentView.append(line); } });
  myLines.pipeThrough({ readable, writable }).pipeTo(screen);
});`,
    when: "A support desk app wants to scrub card numbers and PII from live chat messages using a compliance vendor's redaction library without loading that vendor's JavaScript into its own origin. Piping through the vendor iframe's transferred <code>TransformStream</code> keeps their code isolated while preserving back-pressure.",
  },

  lend: {
    code: `<span class="c">// chat app lending a poll-only WebSocket to a zero-network plugin iframe</span>
const socket = new WebSocketStream(pollSocketUrl); <span class="c">// server scopes this endpoint to polls</span>
const { readable, writable } = await socket.opened;
widget.postMessage({ readable, writable }, widgetOrigin, [readable, writable]);

<span class="c">// inside the CSP-locked plugin (default-src 'none')</span>
const writer = writable.getWriter(), reader = readable.getReader();
await writer.write(JSON.stringify({ vote: "Tuesday" }));
for (;;) {
  const { value, done } = await reader.read().catch(() =&gt; ({ done: true }));
  if (done) break;
  show(JSON.parse(value));
}

<span class="c">// removing the plugin closes the socket immediately</span>
removeButton.onclick = () =&gt; socket.close();`,
    when: "A collaborative app runs third-party room widgets inside <code>default-src 'none'</code> iframes so they can't exfiltrate data over the internet, yet a poll widget still needs live votes from one specific backend channel. Open a narrowly scoped WebSocket on the host, lend its readable/writable streams to the iframe, and close the socket when the widget closes.",
  },

  far: {
    code: `<span class="c">// front-desk laptop pairing with a steward's phone via QR code</span>
const line = far({ code, host: true, onPort(port) {
  counterFrame.postMessage({ cmd: "port" }, counterOrigin, [port]);
} });

<span class="c">// phone joins with the same code and speaks standard MessagePort</span>
far({ code, onPort(port) {
  addButton.onclick = () =&gt; port.postMessage({ do: "add" });
  port.onmessage = ({ data }) =&gt; show(data.count);
}, onState(state) { if (state === "gone") show("Front desk disconnected"); } });`,
    when: "You want a phone to act as a remote controller, second-screen approver, or peer-to-peer file sender for a web app open on a laptop. Wrapping a WebRTC data channel in a local <code>MessagePort</code> lets the rest of your app (including sandboxed iframes) talk to the phone without knowing a network is even involved.",
  },

  socket: {
    code: `<span class="c">// issue tracker open in 10 tabs, sharing 1 WebSocket inside a SharedWorker</span>
const lock = "tab-" + crypto.randomUUID();
port.postMessage({ say: "status of issue 4127" });
navigator.locks.request(lock, () =&gt; { port.postMessage({ lock }); return new Promise(() =&gt; {}); });

<span class="c">// in the SharedWorker: watch each tab's lock and auto-reconnect the single socket</span>
onconnect = ({ ports: [port] }) =&gt; {
  port.onmessage = ({ data }) =&gt; {
    if (data.lock) return navigator.locks.request(data.lock, () =&gt; leave(port));
    forwardToSocket(port, data.say);
  };
};`,
    when: "Users routinely open ten tabs of your SaaS app at once, hitting backend per-user WebSocket limits and hammering your servers on reconnects. Funnel every tab's port into a single <code>SharedWorker</code> holding one WebSocket, tag requests with IDs, and handle reconnection in one place.",
  },

  audio: {
    code: `<span class="c">// AudioWorkletProcessor accepting a direct port from a sequencer Worker</span>
class Bell extends AudioWorkletProcessor {
  constructor() {
    super();
    this.port.onmessage = ({ ports: [notes] }) =&gt; {
      notes.onmessage = ({ data }) =&gt; { this.freq = data.freq; notes.postMessage({ played: true }); };
    };
  }
  process(inputs, outputs) { <span class="c">/* synthesise audio into outputs[0] */</span> return true; }
}
registerProcessor("bell", Bell);

<span class="c">// composer worker sends notes straight to the audio thread</span>
onmessage = ({ ports: [port] }) =&gt; {
  setInterval(() =&gt; port.postMessage({ freq: pattern[step++ % pattern.length] }), 125);
};`,
    when: "You're building a browser DAW, step sequencer, or audio synthesiser where opening a heavy UI dialog or rendering waveforms on the main thread must never make playback stutter. Wire your sequencer Worker straight to your <code>AudioWorkletProcessor</code> over a <code>MessageChannel</code>.",
  },

  "health-pair": {
    code: `<span class="c">// checkout page watching a third-party shipping-quote iframe</span>
const watcher = watch(health.port1, { every: 1000, misses: 3,
  onState: (state) =&gt; state === "silent" || state === "closed" ? giveUp() : null });

data.port1.onmessage = (e) =&gt; { deliveryPrice.textContent = e.data; };
postcode.onchange = () =&gt; data.port1.postMessage(postcode.value);

function giveUp() {
  watcher.stop(); data.port1.close(); health.port1.close();
  courierFrame.remove();
  deliveryPrice.textContent = "Delivery quotes temporarily unavailable — you can still order.";
}`,
    when: "A checkout page embeds a third-party delivery quote iframe. If that iframe crashes, hangs, or navigates away, messages posted into the data port vanish without an error. Pairing a dedicated health port lets you catch normal unloads in milliseconds via <code>pagehide</code> and silent hangs after three missed pings, falling back cleanly instead of stranding the user.",
  },

  "alive-restart": {
    code: `<span class="c">// document scanner running third-party OCR in a worker that occasionally hangs</span>
const pending = new Map();
let current, next = 0;
start();

const wordsOnPage = (n) =&gt; new Promise((resolve, reject) =&gt; {
  const id = ++next;
  pending.set(id, { n, resolve, reject, tries: 0 });
  current.postMessage({ id, n });
});

<span class="c">// worker hangs mid-page: 3 missed pings terminate it, boot worker #2, and replay</span>
wordCount.textContent = await wordsOnPage(12);`,
    when: "You run a third-party OCR, PDF, or Wasm library in a Web Worker that occasionally deadlocks on weird inputs. Tracking pending idempotent calls alongside a health port lets you automatically kill hung workers, boot a clean replacement, and replay in-flight work transparently.",
  },

  ...securityUsage,
  ...archUsage,
  ...opsUsage,
};
