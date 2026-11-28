// Full-page explanations, try-it notes, real uses, gotchas, and related links
// for each pattern. New domain modules export their own entries and merge here.
import { routerDiagram } from "/patterns/router.js";
import { securityDeep } from "/patterns/security.js";
import { archDeep } from "/patterns/arch.js";
import { opsDeep } from "/patterns/ops.js";

export const deep = {
  hello: {
    how: [
      "<code>new MessageChannel()</code> gives you two ports joined to each other and nothing else. Whatever goes into one comes out of the other in order. There's no origin check on every message because nobody else has access to the channel.",
      "A port is one of the few web objects you can <em>transfer</em> with <code>postMessage</code>. Put it in the transfer list and it moves out of your context and into the receiver's, still entangled with its twin. Every pattern on this site builds on that one primitive.",
      "Compare that with <code>window.postMessage</code>, where every listener on the window sees every message and you have to validate <code>event.origin</code> and <code>event.source</code> on every call. With a port, you check identity once when you hand the port over — after that, the port itself is the channel.",
    ],
    tryIt: ["Open the channel and watch the yellow <code>port2</code> badge cross to the frame, then fire a few pings in a row.", "Hit Start again and check the frame's log before opening the channel: no port has arrived yet."],
    uses: ["A private line between a host page and an embedded widget that third-party scripts listening to <code>window</code> message events can't eavesdrop on.", "The bootstrap handshake for any protocol on this site: one <code>window.postMessage</code> to deliver a port, then ports only."],
    traps: ["If you attach a listener with <code>addEventListener</code>, the port stays silent until you call <code>port.start()</code>. Setting <code>onmessage</code> starts it automatically.", "Messages posted before the other side starts listening queue inside the port instead of being dropped. You can transfer a port and start posting into it straight away.", "Transferring a port neuters it in the sender — posting the same port a second time throws.", "Never pass <code>\"*\"</code> as the target origin when delivering a port to an iframe; if the frame navigated elsewhere, the wrong site gets the port. Wait for a ready signal or verify the target origin first."],
    related: ["introduce", "reply", "attenuate"],
  },
  introduce: {
    how: [
      "The introducer holds a port to two parties that have never met. In the classic model above, it creates a brand-new <code>MessageChannel</code> and transfers <code>port1</code> down its port to Site A and <code>port2</code> down its port to Site B. Because it kept neither end, it can't read anything they say and can close immediately.",
      "There's also a second, equally useful model shown in <a href=\"#built-forward\">caller-minted forwarding</a> below: Site A creates the <code>MessageChannel</code> up front, keeps <code>port1</code>, and transfers <code>port2</code> to the introducer to forward untouched when it opens Site B. That lets Site A start posting into <code>port1</code> before Site B has even opened — the browser queues those messages until <code>port2</code> lands.",
      "How does the introducer get those first handles? Never by discovering random open tabs. A browser only gives one origin a handle to another in two ways: either via a <strong><code>window.open()</code> chain</strong> (Site A opens the Introducer, which opens Site B), or because a <strong>parent page embeds both sites in <code>&lt;iframe&gt;</code> elements</strong> (shown in <a href=\"#built-wire\">wiring two widgets on one page</a> below).",
      "Two top-level tabs that a user opened independently on different origins have no handle to each other, and no third-party introducer can connect them out of thin air. Same-origin tabs can coordinate through a <code>BroadcastChannel</code> or <code>SharedWorker</code>, and two sites can always relay via a server — but for direct cross-origin <code>MessagePort</code> channels between windows, you need a <code>window.open()</code> chain or a shared host page.",
    ],
    tryIt: ["Step through opening the Introducer, opening Site B, and passing <code>port1</code> &amp; <code>port2</code> over the existing ports. Watch the yellow badges ride down both dark cables before snapping into the direct line.", "Try <a href=\"#built-forward\">caller-minted forwarding</a> below and send a message into <code>port1</code> before Site B even opens.", "Close the introducer before making either site speak, then press Site A says hello: the direct yellow line still delivers."],
    uses: [
      "A picker or hub popup opened via <code>window.open()</code> that opens the user's chosen service, passes a fresh channel to both sides, and closes. This site's <a href=\"/hub/\">hub</a> and <a href=\"/ai-router/\">AI router</a> both work this way.",
      "A host page that already embeds two third-party <code>&lt;iframe&gt;</code> widgets from different vendors and wires them directly together so they talk without bouncing messages through the host page.",
      "A caller that creates a <code>MessageChannel</code> up front, starts queueing work into <code>port1</code>, and hands <code>port2</code> to a broker to forward once the target window opens.",
    ],
    traps: ["You can't connect two already-open cross-origin tabs out of thin air. Every first port has to cross an existing handle from <code>window.open()</code> or an embedded <code>&lt;iframe&gt;</code>.", "Opening a popup introducer requires user activation (a click), and a strict <code>Cross-Origin-Opener-Policy</code> header severs <code>window.opener</code>. Give posted ports a tick to queue before calling <code>window.close()</code>.", "Once you give away both ends, you can't revoke the direct channel. If you need revocation, stay in the middle and forward — see <a href=\"/patterns/attenuate/\">attenuate</a>.", "Neither side gets an event when the other closes its port. Use a <a href=\"/patterns/health-pair/\">health port</a> or a same-origin Web Lock if you need liveness."],
    measured: "Chromium 157: messages keep flowing between two frames on different sites after the introducing frame, on a third site, is removed from the document.",
    related: ["hello", "attenuate", "actors", "router"],
  },
  router: {
    diagram: routerDiagram,
    how: [
      "Most patterns on this site introduce two parties and step away. Sometimes you want the worker to stay in the middle on purpose so windows don't need to track who else is open, or you want a <code>SharedWorker</code> to introduce tabs directly into a peer-to-peer mesh once they join.",
      "The router itself is just a map from role names to ports. A window registers by announcing its name, then sends <code>{ to, text }</code>. The router looks up <code>to</code>, stamps the real sender name from the incoming port (preventing spoofing), and forwards the message. If two windows start talking heavily, the same <code>SharedWorker</code> can upgrade them to a direct channel by minting a <code>MessageChannel</code> and sending each an end.",
      "As a <code>SharedWorker</code>, the table holds live ports and lasts as long as at least one tab is open. As a <code>ServiceWorker</code> (see the second demo below), there are no long-lived ports — the table stores client IDs and rebuilds itself with a roll call whenever the browser wakes it from idle.",
      "Because every message passes through one place, the router can queue messages for windows that aren't open yet, fan out to every window sharing a role, or coordinate leader election across tabs (see <a href=\"/patterns/opfs-leader/\">OPFS DB leader</a> for combining this with exclusive OPFS writes).",
    ],
    tryIt: ["Open a fourth window from the link (called <code>florist</code>), then send from Orders to the florist again.", "Close the kitchen window and send to it — the Web Lock drops and the router removes it from the table immediately.", "In the Service Worker version below, make it forget its table and send again to watch the roll call rebuild it."],
    uses: [
      "Windows of one app opening and closing in any order while still addressing each other by role.",
      "A hub that routes each request to whichever open window currently provides that tool.",
      "A message queue in the worker holding messages for a window that hasn't opened yet.",
      "Addressing every window with a role at once, such as every open editor tab.",
      "Keeping live state (like a shopping list or draft notes) synced across tabs in a <code>SharedWorker</code> with zero server round trips.",
      "Electing one tab as the leader for a background job and automatically promoting another when it closes.",
    ],
    traps: ["The router sees every message unless it upgrades two peers to a direct <code>MessageChannel</code>.", "If you only need to broadcast tiny JSON events to all same-origin tabs without transferables or 1-to-1 routing, <code>BroadcastChannel</code> is simpler and needs no worker.", "Inside a cross-site iframe, a <code>SharedWorker</code> is partitioned by the top-level site.", "A Service Worker loses all in-memory state whenever the browser stops it when idle — rebuild from open clients or persist in IndexedDB.", "Names here are last-writer-wins; decide upfront whether a duplicate name replaces, fails, or joins a group.", "Holding a Web Lock for tab presence can block bfcache in some browsers; release on <code>pagehide</code> if bfcache matters."],
    measured: "Chromium 157: three same-origin frames exchange messages through a SharedWorker, and through a Service Worker via <code>clients.get</code>. After clearing the Service Worker's table, a single roll call rebuilds it.",
    related: ["opfs-leader", "introduce", "socket", "actors"],
  },
  reply: {
    how: [
      "Every request carries a brand-new <code>MessagePort</code> minted just for that call. The service answers on that port and closes it. Replies can't collide even when requests finish out of order because no other call ever held that port.",
      "That eliminates the request-ID map most <code>postMessage</code> wrappers maintain, and a reply port can't be guessed or forged.",
      "It also decouples who asked from who receives the answer: a client can hand its reply port to another worker or frame, and the response lands directly there.",
    ],
    tryIt: ["Make both clients ask at once and watch each yellow <code>reply port</code> ride into the service before spawning its own temporary reply cable.", "Fire several questions rapidly from Client one to watch overlapping reply cables resolve independently."],
    uses: ["Request/response RPC over ports — this is what Comlink and Hawser do underneath.", "Streaming progress updates on the reply port until the final answer arrives, or cancelling work in flight.", "Delegating the reply to a third context by transferring the reply end."],
    traps: ["An unanswered reply port leaks until the page closes — always attach a timeout.", "Minting a channel per call is cheap, but for tens of thousands of tiny messages a second, batch them or reuse a multiplexed channel."],
    related: ["hello", "functions", "signer"],
  },
  attenuate: {
    how: [
      "The owner holds full authority (here a counter it can read and increment), but wants to hand a guest read-only access. So it creates a new channel, keeps one end behind a narrow handler that only answers <code>read</code>, and transfers the other end to the guest.",
      "The restriction lives entirely on the owner's side of the port. The guest can post whatever it likes; anything outside the allowlist is ignored or refused.",
      "Revocation is one line: <code>port1.close()</code>. Because each grant gets its own channel, revoking one plugin never affects any other plugin — and you don't need token lists or trust the guest to stop.",
      "You can apply the exact same principle to <em>direction</em> to build a one-way data diode (see <a href=\"#built-figures\">the one-way figures widget</a> below): put a valve in the middle that copies plain JSON forward without a transfer list (so ports can't sneak through) and drops everything sent backwards.",
    ],
    tryIt: ["Share read-only, read, try to add, then revoke and read again.", "Share read-only again after revoking — a fresh channel works without changing the guest's code.", "Try the one-way diode and covert timing demos below to see where one-way guarantees end."],
    uses: [
      "Third-party embeds that should only see a narrow slice of your app's state.",
      "Time-limited or use-limited access: count calls in the handler and close the port at the limit.",
      "Delegation chains where each intermediary hands on less authority than it holds.",
      "Feeding sensitive figures one-way to a locked-down chart widget that can't talk back.",
      "Understanding why a transferred <code>ReadableStream</code> isn't strictly one-way — timing reads creates a covert back-channel.",
    ],
    traps: ["Attenuation only holds if the guest never also receives the unattenuated port.", "A port is a bearer capability: the guest can forward its limited port to someone else, who inherits that limited access until you revoke it.", "Closing your end doesn't fire an event on the guest's side — the port <code>close</code> event was removed from the HTML spec in October 2026. Their calls simply go silent."],
    related: ["signer", "vault", "vfs", "port-identity"],
  },
  stream: {
    how: [
      "A <code>ReadableStream</code> can go straight in the transfer list. Underneath, the browser wires an internal <code>MessageChannel</code> between the source and reader: chunks cross as they're produced, so the reader starts consuming long before the writer finishes.",
      "What a stream buys you over raw <code>postMessage</code> is built-in back-pressure. The browser only pulls new chunks when the reader has room, so a slow consumer on another origin automatically throttles a fast producer on yours.",
      "Transferring a stream locks and detaches it in the sender — ownership moves cleanly.",
    ],
    tryIt: ["Open a channel, send a stream, and watch the teal <code>ReadableStream</code> badge cross before chunks start arriving one by one.", "Send a second stream right away — each stream is independent."],
    uses: ["Handing a large download or generated file to a worker or another origin without buffering the whole thing in RAM.", "Streaming incremental output (like LLM tokens) to a viewer frame.", "Tracking progress chunk by chunk."],
    traps: ["If you forward a stream through an intermediate context, chunks keep flowing through that middleman — if it closes, the reader stalls silently with no error (introduce with a <code>MessagePort</code> first, then send the stream directly).", "Chunks are structured-cloned by default unless you transfer underlying buffers.", "A write to a transferred <code>WritableStream</code> can resolve before the far side rejects it."],
    related: ["halves", "roundtrip", "zerocopy", "lend"],
  },
  functions: {
    how: [
      "You can't structured-clone or transfer a JavaScript function, but you can transfer a <code>MessagePort</code>. Keep the function on your side, wrap it in a channel that invokes it when arguments arrive, and transfer the other end. Need return values or thrown errors? Pair each call with a <a href=\"/patterns/reply/\">reply port</a> — that's essentially <a href=\"/comlink/\">Comlink</a> in a nutshell.",
      "The function never leaves your context, so it keeps its closure and origin privileges while the receiver can only invoke it, never inspect its source.",
      "Closing your end revokes the callback cleanly from the receiver.",
    ],
    tryIt: ["Lend <code>onTick()</code>, start the countdown, and watch each tick call arrive across the wire.", "Click Take the function back mid-countdown and watch calls stop arriving immediately."],
    uses: ["Cross-origin callbacks and event listeners.", "Exposing one specific method instead of an entire object.", "RPC proxy libraries like Comlink and Hawser."],
    traps: ["Every remote call is asynchronous even if the underlying function is synchronous.", "The minimal 6-line wrapper is fire-and-forget; add a reply port or call ID map for return values and errors.", "Arguments are structured-cloned snapshots, not live references.", "Ports aren't garbage-collected automatically when a caller stops using a remote proxy — close proxies you're done with (or use <code>Symbol.dispose</code>)."],
    related: ["reply", "attenuate", "remote-dom"],
  },
  zerocopy: {
    how: [
      "Putting an <code>ArrayBuffer</code> in the transfer list hands ownership to the receiver instead of cloning it in JavaScript. Between a page and its own worker in the same process, it's a true zero-copy pointer move; between two separate site processes, the browser still crosses an IPC boundary, but avoids duplicating the buffer in JS. Either way, the sender's buffer immediately drops to <code>byteLength === 0</code>.",
      "Without the transfer list, sending 64 MB copies every byte twice and doubles peak memory.",
      "Because the sender can no longer touch the detached buffer, there's no shared mutable state and no locking required.",
    ],
    tryIt: ["Compare the round-trip time of Transfer 64 MB vs Copy 64 MB.", "Notice the sender's byte count drops to 0 bytes during transfer vs 64 MB held during copy."],
    uses: ["Moving decoded images, audio buffers, or ML weights between workers.", "Returning large binary results from a sandboxed computation.", "Ping-ponging a fixed pool of reusable buffers between two threads to avoid GC churn."],
    traps: ["Forgetting the transfer list silently clones the buffer with zero warning.", "Transferring <code>view.buffer</code> transfers the entire underlying <code>ArrayBuffer</code>, not just a typed-array sub-slice.", "Typed arrays pointing at a transferred buffer immediately have length 0.", "If both threads genuinely need simultaneous access to the same bytes, you want a <code>SharedArrayBuffer</code> on a cross-origin isolated page."],
    measured: "Chromium 157: 64 MB round-trip to a sandboxed frame in a few milliseconds by transfer.",
    related: ["privsep", "media-pipeline", "stream"],
  },
  tearoff: {
    how: [
      "This page holds a port to a feed running on another origin. When you tear the meter off, the page opens a popup window and transfers its end of the port straight into that popup. The feed keeps ticking into the exact same channel — it neither knows nor cares which window now holds the other end.",
      "No state gets serialised and nothing reconnects. Any ticks posted mid-transfer wait inside the port's queue and land cleanly in the popup.",
      "Docking it back just transfers the port in the opposite direction.",
    ],
    tryIt: ["Connect to the feed, tear the widget off, and watch the popup continue counting with zero gap.", "Click Put it back (or close the popup) and watch the host page handle the return."],
    uses: ["Pop-out video players, chat panels, or live inspector windows.", "Moving an active tool from a sidebar into Document Picture-in-Picture.", "Handing a live connection from one window or worker to its replacement without dropping state (see also <a href=\"/patterns/hotswap/\">live worker hot-swap</a>)."],
    traps: ["Popup windows require user activation (a click) and are mainly a desktop pattern; strict <code>Cross-Origin-Opener-Policy</code> severs <code>window.opener</code>.", "If the popup crashes or is force-closed, <code>pagehide</code> may not run — watch <code>win.closed</code> so you know when to recover.", "If the host page holding the feed iframe reloads, that iframe dies unless the feed runs in its own window or worker."],
    related: ["reload", "hotswap", "introduce"],
  },
  tabserver: {
    how: [
      "A Service Worker intercepts every navigation and <code>fetch</code> inside its scope and can respond however it likes. Here it forwards each request down a <code>MessagePort</code> to your app tab along with a per-request reply port, and constructs a real <code>Response</code> from what your tab sends back.",
      "This is the same foundational pattern behind <strong>StackBlitz WebContainers</strong> and <strong>vscode.dev</strong> webviews: real URLs, real relative assets, and even streaming <code>ReadableStream</code> response bodies served straight out of browser memory with no backend server.",
      "Because browsers stop idle Service Workers and wipe their in-memory variables, this worker asks open clients for a fresh port whenever it wakes up empty.",
    ],
    tryIt: ["Connect this tab to the Service Worker, load the served page, then edit the HTML on the left and load it again.", "Open the served page in a new tab at any path under <code>/patterns/served/</code>."],
    uses: [
      "In-browser IDE live previews (like StackBlitz WebContainers or CodeSandbox) serving in-memory builds at real URLs with working relative imports.",
      "Serving generated files or virtual bundles (files already persisted in OPFS can also be read directly by the Service Worker).",
      "Local-first apps exposing in-memory data to sibling tabs over standard HTTP URLs.",
      "Live preview panes that stream response bodies from another tab or sandboxed origin.",
    ],
    traps: ["<strong>Critical security boundary:</strong> anything served by your Service Worker runs with your origin's cookies and storage. Always host untrusted user-edited HTML previews on a dedicated, isolated preview subdomain (like <code>*.webcontainer.io</code>), never your main app origin.", "<code>Request</code> and <code>Response</code> objects aren't cloneable — pull out URL, method, headers, and body manually.", "Requests fail once the serving tab closes unless backed by OPFS or another tab takes over.", "Opaque sandboxed iframes aren't controlled by your Service Worker."],
    related: ["vfs", "opfs-leader", "socket"],
  },
  reload: {
    how: [
      "A <code>MessagePort</code> dies with its page, and you can't save it in IndexedDB, <code>sessionStorage</code>, or history state because ports can only be moved, never copied. You <em>can</em> park it in a <code>SharedWorker</code>.",
      "During <code>pagehide</code>, the unloading page transfers its port to the <code>SharedWorker</code> under a key. When the page finishes reloading, it connects back to the worker and withdraws the exact same port. Any ticks sent during the reload simply buffer inside the port.",
      "Creating the worker with <code>extendedLifetime: true</code> (currently Chromium 148+) keeps it alive briefly even when the reloading page was its only client.",
    ],
    tryIt: ["Click Try to store a port in IndexedDB to see the browser's <code>DataCloneError</code>.", "Reload the frame repeatedly and check the gap count: 0 gaps and 0 duplicates."],
    uses: ["Keeping a live cross-origin connection alive across multi-page navigations.", "Surviving hard refreshes without forcing the user back through a permission picker.", "Handing a live port from an old version of a page to a freshly loaded one."],
    traps: ["<code>extendedLifetime: true</code> is currently Chromium-only (148+). Without it, the <code>SharedWorker</code> dies with its last page unless another tab stays open.", "If the browser restores the page from bfcache, top-level scripts don't re-run — handle <code>pageshow</code> when <code>event.persisted</code> is true to withdraw the port back.", "<code>pagehide</code> won't run if a tab crashes or gets killed by the OS.", "<code>SharedWorker</code> is partitioned inside cross-site iframes, so this only works for your own origin's pages."],
    measured: "Chromium 157: the feed count shows zero gaps across reloads of the receiving frame.",
    related: ["hotswap", "tearoff", "opfs-leader"],
  },
  frozen: {
    how: [
      "Every Web Worker runs on its own OS thread and event loop. Once you transfer the two ends of a <code>MessageChannel</code> into two workers, their traffic never touches the main thread again.",
      "Blocking the main thread in a 3-second busy loop freezes the page's tick counter and buttons completely, while both workers keep exchanging messages and painting directly into their transferred <code>OffscreenCanvas</code> surfaces.",
    ],
    tryIt: ["Introduce the two workers (watch <code>port1</code> and <code>port2</code> fly from the page to Worker A and Worker B), then freeze the page for 3 seconds and try clicking any button while the workers keep flying."],
    uses: ["A decoder worker feeding a renderer worker directly.", "Keeping compute or sync pipelines responsive during main-thread layout or GC stalls.", "Multi-worker architectures where background actors coordinate directly without bouncing through the UI thread."],
    traps: ["Workers spawned by a page still terminate if the page closes or the OS discards the tab.", "Fast producer-to-consumer worker ports have no built-in back-pressure — throttle or transfer a <code>ReadableStream</code> so queues don't grow unbounded.", "Worker-to-worker channels are invisible to main-thread DevTools unless you wire telemetry or a <a href=\"/patterns/wiretap/\">wiretap</a>."],
    measured: "Chromium 157: during a 3-second main-thread freeze, the page ticked 0 times while the workers kept exchanging messages every 100 ms.",
    related: ["actors", "media-pipeline", "audio"],
  },
  signer: {
    how: [
      "WebCrypto lets you generate a private key marked <code>extractable: false</code> — code can sign with it, and nobody (not even the origin that created it) can export the raw key bytes.",
      "Here's the crucial contrast with <code>postMessage({ key })</code>: if you post a non-extractable <code>CryptoKey</code> itself to another origin, the browser <em>copies</em> it, and that site can stash it in IndexedDB and sign as you permanently with no way to revoke it. Instead, keep the key locked inside your vault origin and hand out a signing <code>MessagePort</code>.",
      "This page goes one step further and attenuates the vault's signing port before lending it to the shop: orders only, max 3 uses. Revoking the shop's port cuts off access immediately while the vault never even needed to know the shop existed.",
    ],
    tryIt: ["Have the shop sign an order, then try signing a payment — the page refuses the payment before it ever reaches the vault.", "Use all 3 signatures or take the port back early."],
    uses: ["A wallet or passkey-style signing origin that signs messages for third-party sites without ever handing over keys.", "API credentials held in one trusted origin and lent under quotas (see <a href=\"/patterns/vault/\">secret broker</a> and <a href=\"/ai-router/\">AI router</a>).", "Enforcing spending limits, prefix allowlists, and expiry in an attenuation layer."],
    traps: ["WebCrypto requires a secure context (HTTPS or localhost).", "Never post a private <code>CryptoKey</code> to another origin if you ever want to revoke it — send a port instead.", "Don't expose a blind-signing oracle; validate prefixes, structured domains, or user consent before signing.", "A cross-site vault iframe's IndexedDB is partitioned by the top-level site; use a top-level popup window (like <a href=\"/ai-router/\">AI router</a>) for shared first-party vault storage."],
    related: ["vault", "port-identity", "attenuate"],
  },
  halves: {
    how: [
      "A <code>ReadableStream</code> can only be read, and a <code>WritableStream</code> can only be written. Because each is independently transferable, handing out one half gives a site read-only or write-only access.",
      "The library gets a <code>ReadableStream</code> (listen only); the florist gets a <code>WritableStream</code> (write only, unable to see other notes in the box). The owner keeps both controllers and can close or error either side independently.",
    ],
    tryIt: ["Hand out both halves, drop a note from the florist, then close the feed and shut the drop box.", "Try dropping another note after shutting the box to watch the florist's write reject."],
    uses: ["A live log or metrics stream that a third-party viewer can read without influencing.", "A blind submission drop-box accepting notes from multiple origins that can't read each other's entries.", "Separating read-only and write-only capabilities on the same backing resource."],
    traps: ["A write to a transferred <code>WritableStream</code> can resolve before the far side rejects it.", "Erroring a stream is final; create a fresh stream to reopen.", "A <code>ReadableStream</code> isn't strictly covert-channel-free: the reader controls pull timing and can pass a reason to <code>cancel(reason)</code> (see <a href=\"/patterns/attenuate/#built-covert\">the timing demo</a>).", "Transferred streams stall silently if an intermediate forwarding context closes."],
    related: ["stream", "roundtrip", "attenuate", "lend"],
  },
  roundtrip: {
    how: [
      "A <code>TransformStream</code> exposes both a <code>writable</code> end and a <code>readable</code> end, and both are transferable. The library origin creates a redacting transform and transfers both halves back to this page.",
      "From your code's point of view it's a normal <code>pipeThrough</code>: lines flow out to the library origin, get processed by code you never load, and return redacted — with real cross-origin back-pressure.",
    ],
    tryIt: ["Ask the library for its transform and send several lines through it.", "Try the multi-stage pipeline demo below to see chained cross-origin transforms with back-pressure."],
    uses: ["Offering redaction, compression, translation, or encryption from another origin as a composable stream pipe.", "Keeping proprietary transform code or keys on your own origin.", "Chaining multiple processing stages across origins with automatic back-pressure."],
    traps: ["You're still sending your raw data to the other origin — this isolates their code from your page, not your data from them.", "Always specify the exact target origin in <code>postMessage</code> rather than <code>\"*\"</code> when returning stream halves.", "If the transform iframe unloads, the pipe stalls silently with no error."],
    related: ["stream", "halves", "privsep", "lend"],
  },
  lend: {
    how: [
      "View a WebSocket as a pair of streams — a <code>ReadableStream</code> for incoming messages and a <code>WritableStream</code> for outgoing ones. <code>WebSocketStream</code> exposes that pair directly, and both streams are transferable.",
      "The sandboxed widget has <code>default-src 'none'</code> in its CSP, so it has zero network access. Once this page hands it the two streams, it can talk over that one specific connection without ever seeing the server URL or opening a second socket. Closing the socket on the host page cuts the widget off immediately.",
    ],
    tryIt: ["Have the widget try connecting by itself first to verify CSP blocks it.", "Open the socket, lend the streams, send a message, then close the socket from the host page."],
    uses: ["Sandboxed plugins that need one narrow server channel without general internet access.", "Authenticating a session in a privileged host page and delegating the open stream to a worker.", "Read-only network taps by transferring only the <code>ReadableStream</code>."],
    traps: ["<code>WebSocketStream</code> is currently Chromium-only; elsewhere you wrap a normal <code>WebSocket</code> in streams on the host page.", "Scope what the server accepts on that socket — lending a fully authenticated user socket lets the widget issue anything that socket permits."],
    measured: "Chromium 157: a frame locked down with <code>default-src 'none'</code> exchanges live messages over lent WebSocket streams.",
    related: ["privsep", "vault", "halves", "socket"],
  },
  far: {
    how: [
      "Two browsers on different machines can't pass a native <code>MessagePort</code> directly, so we bridge one over a WebRTC data channel. Both devices meet via a short pairing code on a tiny signalling server, establish a direct WebRTC channel, and wrap each end in a real local <code>MessagePort</code>.",
      "Once wrapped, you can transfer that port into a sandboxed iframe or worker just like any local port — the counter frame here has no idea its caller is a phone across the room.",
      "<a href=\"/portwire.js\"><code>portwire.js</code></a> multiplexes binary chunks, nested <code>MessagePort</code>s, and back-pressured <code>ReadableStream</code> / <code>WritableStream</code> handles over the same ordered data channel (and works identically over a WebSocket too).",
    ],
    tryIt: ["Open a line, scan the QR code on your phone (or use the stand-in tab), and press the buttons.", "Try the demos below to stream a photo or lend a revocable sub-port across devices."],
    uses: ["Using a phone as a remote control or second screen for a desktop web app.", "Approving sensitive actions on a second device.", "Pairing a local AI agent or CLI tool with browser tabs on another machine.", "Streaming a file from phone to laptop peer-to-peer with no cloud upload.", "Lending another device a revocable sub-port to one specific capability."],
    traps: ["Bridged ports and streams depend on the host page keeping the WebRTC data channel open — close either host tab and everything riding on it ends.", "Binary buffers are sent over the network, so transferring an <code>ArrayBuffer</code> into a bridged port doesn't avoid network transmission.", "<code>OffscreenCanvas</code>, <code>VideoFrame</code>, and shared memory can't cross machines; stream files via <code>file.stream()</code>.", "Without a TURN relay, strict corporate/symmetric NATs may fail to connect directly.", "Treat the pairing code as a short-lived capability secret."],
    measured: "Chromium 157: a 600 kB photo streams whole across the WebRTC port bridge, nested ports work on the far device, and closing one sub-port leaves others alive.",
    related: ["introduce", "socket", "lend", "stream"],
  },
  socket: {
    how: [
      "Every open tab connects to a single <code>SharedWorker</code> over a port, and the worker maintains the one and only WebSocket to the server.",
      "The worker assigns each outgoing request an ID and maps it to the requesting tab's port, so server responses route back exclusively to the tab that asked.",
      "If the WebSocket drops, the worker reconnects and replays in-flight requests automatically — tabs never need reconnection logic. Each tab holds a Web Lock so the worker immediately knows when the last tab closes and hangs up cleanly.",
    ],
    tryIt: ["Connect both tabs, send messages from each, and watch Sockets opened stay at 1.", "Open a third real tab via the link.", "Drop the connection and keep sending from Tab two — the worker reconnects transparently."],
    uses: ["Staying under per-user WebSocket limits when users open 10+ tabs.", "Sharing one real-time subscription feed across every open tab.", "Centralising WebSocket reconnection, auth refresh, and exponential backoff in one worker."],
    traps: ["Always keep a per-tab WebSocket fallback for browsers without <code>SharedWorker</code> (Chrome Android only added it in 148).", "Reset or close the shared socket when a user signs out or switches accounts in any tab.", "Never match replies by arrival order — tag requests with IDs so one dropped response doesn't misroute every subsequent tab.", "Only auto-replay idempotent requests on reconnect, or deduplicate by request ID on the server."],
    measured: "Chromium 157: three tabs share one WebSocket, each reply routes to its caller, and a dropped socket reconnects transparently.",
    related: ["router", "opfs-leader", "reply", "reload"],
  },
  audio: {
    how: [
      "An <code>AudioWorkletProcessor</code> runs on the browser's high-priority real-time audio thread — no DOM, no <code>setTimeout</code>, no network — and exposes a <code>MessagePort</code> that can accept further transferred ports.",
      "This page creates a <code>MessageChannel</code>, hands one end to a Composer Web Worker and the other to the AudioWorklet, and steps out of the way. Freezing the main thread for 3 seconds locks up the entire UI while the music keeps playing without missing a beat.",
    ],
    tryIt: ["Start the music, freeze this page for 3 seconds, and listen — the beat never stutters.", "Check the note count after the freeze: roughly 13 notes played while the main thread ticked 0 times."],
    uses: ["Sequencers and synthesisers whose timing can't afford main-thread jank.", "Streaming decoded audio from a worker straight into the audio thread.", "Sending real-time level meters or FFT data from the audio thread to an <code>OffscreenCanvas</code> worker."],
    traps: ["Browsers require a real user gesture before unlocking <code>AudioContext</code>.", "Never allocate heavily or post messages on every 128-sample render quantum inside <code>process()</code> — batch telemetry, and use a <code>SharedArrayBuffer</code> ring buffer on cross-origin isolated pages for jitter-free high-rate PCM streaming.", "The audio thread only accepts a tiny subset of transferables (ports, buffers, and streams)."],
    measured: "Chromium 157: 13 notes played cleanly during a 3-second main-thread freeze.",
    related: ["frozen", "media-pipeline", "actors"],
  },
  "health-pair": {
    how: [
      "A <code>MessagePort</code> gives you no connection state and no close event. If the far end closes, navigates, crashes, or hangs, <code>postMessage</code> silently succeeds into thin air.",
      "Pairing a second port solely for health checks keeps your work protocol completely clean. You can run either request/reply pings (caller pings, callee pongs) or one-way heartbeats (each side beats on a timer and listens to the other — half the traffic, mutual detection). In both models, pages also post an immediate <code>bye</code> message from <code>pagehide</code> so normal closes are caught in a few milliseconds, while missed pings catch silent crashes, hangs, and <code>port.close()</code>.",
      "For same-origin contexts, you can also pair this with a <strong>Web Lock</strong>: have the far side hold a unique named lock forever and queue for the same lock on your side. The browser releases the lock within milliseconds if the frame unloads or the worker terminates/crashes (try the <a href=\"/patterns/#alive-signals\">live signal benchmark</a> to compare all four detectors).",
      "Why not a native <code>close</code> event? One was added to the HTML standard in 2024, never shipped on by default in any browser, and was removed again in October 2026 because it exposed garbage-collection timing.",
    ],
    uses: ["Showing users immediately when a connected tool or plugin goes away instead of hanging forever.", "Detecting hung workers so you can terminate and replace them cleanly."],
    tryIt: ["Make the far side busy for 5 seconds and watch it transition Late → Silent → Alive again once it unblocks.", "Close the far side's ports directly: with no <code>pagehide</code>, three missed pings catch it cleanly.", "Run the <a href=\"/patterns/#alive-signals\">5×5 disconnect signal benchmark</a> on the patterns page to time every signal in your browser."],
    traps: ["Never treat a single missed ping as death — GC pauses and busy main threads cause brief delays; count consecutive misses.", "Browsers throttle timers on hidden tabs down to ~1/minute; include <code>document.hidden</code> in pongs/beats so the watcher widens its timeout (<code>/alive.js</code> handles this automatically).", "<code>pagehide</code> with <code>event.persisted === true</code> means the page entered bfcache and may return — treat it as paused rather than dead.", "Health pings prove the thread's event loop is responsive, not that every individual work job succeeded — put timeouts on work requests too."],
    measured: "Chromium 153: <code>pagehide</code> goodbye arrives in &lt;10 ms; a 5-second hung frame goes late at 1 s, silent at 3 s, and recovers immediately when it unblocks.",
    related: ["alive-restart", "hotswap", "wiretap", "opfs-leader"],
  },
  "alive-restart": {
    how: [
      "Track every in-flight request in a <code>pending</code> map and run health pings on a dedicated second port. After three missed pings, call <code>worker.terminate()</code> (which kills even an infinite synchronous loop), spawn a replacement worker with fresh work and health ports, and replay every unanswered request.",
      "Callers never see the crash or restart — their promise just takes a couple of seconds longer to resolve.",
      "Only replay work that's idempotent (like counting primes or parsing). For requests with side effects, deduplicate with an idempotency key on the server or in IndexedDB because the new worker starts with blank memory.",
    ],
    tryIt: ["Trigger Make the worker hang, then ask for primes — after three missed pings, worker #2 boots and delivers the answer.", "Trigger Make the worker close itself to see silent self-termination caught the same way."],
    uses: ["Resilient worker pools that automatically replace hung third-party libraries or Wasm modules without failing caller promises."],
    traps: ["Don't auto-replay non-idempotent requests without external deduplication.", "Long synchronous loops block health pings too — yield periodically in legitimately slow workers, and don't detach transferable buffers you'd need to resend on retry.", "Cap retry attempts so a worker that crashes on startup doesn't spin in an infinite restart loop."],
    measured: "Chromium 153: an infinite-loop worker is terminated and replaced 1.5–2 s after pings stop, and the queued job completes on worker #2.",
    related: ["health-pair", "hotswap", "privsep", "wiretap"],
  },
  ...securityDeep,
  ...archDeep,
  ...opsDeep,
};
