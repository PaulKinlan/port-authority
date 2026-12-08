#!/usr/bin/env node
// Bakes documentation links, code syntax highlighting, and the "References"
// section into static HTML at build time so no browser needs a runtime script
// to scan the page or highlight static code blocks.
//
//   node scripts/refs.mjs           update the standalone static pages
//   node scripts/refs.mjs --verify  exit 1 if any page is out of date or still loads /refs.js
//
// Pattern pages, /patterns/, /guide/ and /missing/ call bakeRefs() directly
// from scripts/patterns.mjs, and this script verifies those too.
// To add a feature, add a row to `refs` below and run `node scripts/check-refs.mjs`.

import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { highlightCode } from "../sites/shared/highlight.js";

const MDN = "https://developer.mozilla.org/en-US/docs/";
const API = MDN + "Web/API/";
const JS = MDN + "Web/JavaScript/Reference/Global_Objects/";
const HTML = "https://html.spec.whatwg.org/multipage/";
const STREAMS = "https://streams.spec.whatwg.org/";
const ES = "https://tc39.es/ecma262/multipage/";

// name: how the list at the foot of the page shows it.
// what: one or two plain sentences saying what it is, shown in that list.
// text: words that are linked wherever they appear in prose or in <code>.
// code: words that are only linked inside <code>, because in a sentence they
//       could mean something else.
// loose: phrases matched in any letter case, with an optional plural "s".
// mdn, spec: where it is documented and where it is defined or described.
// url, by: for a project or a document that is not a platform feature.
export const refs = [
  // Channel messaging
  { name: "MessagePort", what: "One end of a message channel. Whatever is posted into it comes out of the other end, and it can be sent to another page, frame or worker.", text: ["MessagePort"], loose: ["message port"], mdn: API + "MessagePort", spec: [HTML + "web-messaging.html#message-ports", "HTML Standard"] },
  { name: "MessageChannel", what: "Makes a new pair of joined ports, port1 and port2.", text: ["MessageChannel"], loose: ["message channel"], mdn: API + "MessageChannel", spec: [HTML + "web-messaging.html#message-channels", "HTML Standard"] },
  { name: "Window.postMessage()", what: "Sends a message to another window or frame, which can be on a different origin. The receiver has to check who sent it.", text: ["window.postMessage", "parent.postMessage", "opener.postMessage"], mdn: API + "Window/postMessage", spec: [HTML + "web-messaging.html#posting-messages", "HTML Standard"] },
  { name: "Worker.postMessage()", what: "Sends a message from a page to a worker it started.", text: ["worker.postMessage"], mdn: API + "Worker/postMessage" },
  { name: "Client.postMessage()", what: "Sends a message from a service worker to one of the pages it controls.", text: ["client.postMessage"], mdn: API + "Client/postMessage", spec: ["https://w3c.github.io/ServiceWorker/#client-postmessage", "Service Workers"] },
  { name: "ServiceWorker.postMessage()", what: "Sends a message from a page to a service worker.", text: ["serviceWorker.postMessage"], mdn: API + "ServiceWorker/postMessage", spec: ["https://w3c.github.io/ServiceWorker/#service-worker-postmessage", "Service Workers"] },
  { name: "MessagePort.postMessage()", what: "Sends a message through a port. A second argument lists the objects to move instead of copy.", text: ["port.postMessage", "postMessage"], mdn: API + "MessagePort/postMessage", spec: [HTML + "web-messaging.html#dom-messageport-postmessage", "HTML Standard"] },
  { name: "MessagePort.start()", what: "Starts delivery of the messages queued on a port. It is needed when you listen with addEventListener, and not when you set onmessage.", text: ["port.start()"], code: ["start()"], mdn: API + "MessagePort/start", spec: [HTML + "web-messaging.html#dom-messageport-start", "HTML Standard"] },
  { name: "MessagePort close event", what: "An event fired on a port when its other end is closed or its owner goes away. It was added to the HTML Standard in 2024 and removed in October 2026. Chromium has it behind a flag.", text: ["MessagePortCloseEvent"], spec: [HTML + "web-messaging.html#disentangle", "HTML Standard"] },
  { name: "MessageEvent.ports", what: "The ports that arrived with a message, as an array on the event.", text: ["event.ports"], mdn: API + "MessageEvent/ports", spec: [HTML + "comms.html#dom-messageevent-ports", "HTML Standard"] },
  { name: "MessageEvent.origin", what: "The origin of the page that sent a message.", text: ["event.origin"], mdn: API + "MessageEvent/origin", spec: [HTML + "comms.html#dom-messageevent-origin", "HTML Standard"] },
  { name: "MessageEvent.source", what: "The window, port or worker that sent a message.", text: ["event.source"], mdn: API + "MessageEvent/source", spec: [HTML + "comms.html#dom-messageevent-source", "HTML Standard"] },
  { name: "messageerror event", what: "An event fired when a message arrives but cannot be rebuilt on the receiving side.", code: ["messageerror", "onmessageerror"], mdn: API + "MessagePort/messageerror_event", spec: [HTML + "indices.html#event-messageerror", "HTML Standard"] },
  { name: "BroadcastChannel", what: "A named channel that every page and worker on the same origin can join. A message goes to all of them. It cannot carry ports or other transferable objects.", text: ["BroadcastChannel"], mdn: API + "BroadcastChannel", spec: [HTML + "web-messaging.html#broadcasting-to-other-browsing-contexts", "HTML Standard"] },

  // Cloning and transferring
  { name: "Transferable objects", what: "Objects that can be moved to another page or worker instead of copied. After the move the sender can no longer use them. The transfer list is the argument to postMessage that names them.", text: ["transferables"], loose: ["transferable object", "transfer list"], mdn: API + "Web_Workers_API/Transferable_objects", spec: [HTML + "structured-data.html#transferable-objects", "HTML Standard"] },
  { name: "The structured clone algorithm", what: "The rules the browser follows to copy a value when it is posted. Most data is copied. Functions and DOM nodes are refused.", loose: ["structured clone algorithm", "structured clone", "structured cloning"], mdn: API + "Web_Workers_API/Structured_clone_algorithm", spec: [HTML + "structured-data.html#safe-passing-of-structured-data", "HTML Standard"] },
  { name: "structuredClone()", what: "Copies a value using the same rules as postMessage, without sending it anywhere.", text: ["structuredClone"], mdn: API + "Window/structuredClone", spec: [HTML + "structured-data.html#dom-structuredclone", "HTML Standard"] },
  { name: "DataCloneError", what: "The error thrown when something that cannot be copied or moved is posted.", text: ["DataCloneError"], mdn: API + "DOMException#datacloneerror", spec: ["https://webidl.spec.whatwg.org/#datacloneerror", "Web IDL"] },
  { name: "ArrayBuffer", what: "A block of raw bytes. It can be moved to another thread without copying.", text: ["ArrayBuffer"], mdn: JS + "ArrayBuffer", spec: [ES + "structured-data.html#sec-arraybuffer-objects", "ECMAScript"] },
  { name: "SharedArrayBuffer", what: "A block of raw bytes that several threads can read and write at the same time. Posting it shares it instead of copying it.", text: ["SharedArrayBuffer"], mdn: JS + "SharedArrayBuffer", spec: [ES + "structured-data.html#sec-sharedarraybuffer-objects", "ECMAScript"] },
  { name: "Atomics", what: "Functions for reading, writing and waiting on shared memory safely from several threads.", text: ["Atomics"], mdn: JS + "Atomics", spec: [ES + "structured-data.html#sec-atomics-object", "ECMAScript"] },
  { name: "Cross-origin isolation", what: "A state a page enters by sending two headers. It keeps other origins out of the page's process, and the browser then allows shared memory.", text: ["crossOriginIsolated"], loose: ["cross-origin isolated", "cross-origin isolation"], mdn: API + "Window/crossOriginIsolated", spec: [HTML + "webappapis.html#dom-crossoriginisolated", "HTML Standard"] },

  // Workers
  { name: "SharedWorker", what: "A worker that every page on the same origin can connect to. Each page that connects gets a port to it.", text: ["SharedWorker"], loose: ["shared worker"], mdn: API + "SharedWorker", spec: [HTML + "workers.html#shared-workers-and-the-sharedworker-interface", "HTML Standard"] },
  { name: "SharedWorker extendedLifetime", what: "An option in Chrome that keeps a shared worker running for a short time after its last page has closed.", code: ["extendedLifetime"], spec: ["https://developer.chrome.com/blog/extended-lifetime-shared-workers-origin-trial", "Chrome for Developers"] },
  { name: "Service workers", what: "A worker the browser starts for an origin to handle its network requests and events, even when no page is open. The browser stops it when it is idle.", loose: ["service worker"], mdn: API + "Service_Worker_API", spec: ["https://w3c.github.io/ServiceWorker/", "Service Workers"] },
  { name: "Clients.get()", what: "Looks up one page that a service worker controls, by its id.", code: ["clients.get"], mdn: API + "Clients/get", spec: ["https://w3c.github.io/ServiceWorker/#clients-get", "Service Workers"] },
  { name: "Web Workers", what: "Scripts that run on their own thread, away from the page.", loose: ["web worker", "dedicated worker"], mdn: API + "Web_Workers_API", spec: [HTML + "workers.html#dedicated-workers-and-the-worker-interface", "HTML Standard"] },
  { name: "AudioWorklet", what: "Code that processes audio on the browser's audio thread. Each node has a port for talking to the page, and newer browsers are adding a shared audioWorklet.port on the scope itself.", text: ["AudioWorklet", "AudioWorkletProcessor", "AudioWorkletGlobalScope", "audioWorkletNode.port", "audioContext.audioWorklet.port", "audioWorklet.port"], mdn: API + "AudioWorklet", spec: ["https://webaudio.github.io/web-audio-api/#AudioWorklet", "Web Audio API"] },

  // Streams
  { name: "ReadableStream", what: "A source of data that is read a piece at a time. It can be moved to another page or worker.", text: ["ReadableStream"], mdn: API + "ReadableStream", spec: [STREAMS + "#rs-class", "Streams Standard"] },
  { name: "WritableStream", what: "A destination that data is written to a piece at a time. It can be moved to another page or worker.", text: ["WritableStream"], mdn: API + "WritableStream", spec: [STREAMS + "#ws-class", "Streams Standard"] },
  { name: "TransformStream", what: "A pair of streams: what is written to one side comes out of the other, changed.", text: ["TransformStream"], mdn: API + "TransformStream", spec: [STREAMS + "#ts-class", "Streams Standard"] },
  { name: "ReadableStream.pipeThrough()", what: "Sends a readable stream through a transform and returns the result as a new readable stream.", code: ["pipeThrough"], mdn: API + "ReadableStream/pipeThrough", spec: [STREAMS + "#rs-pipe-through", "Streams Standard"] },
  { name: "ReadableStream.tee()", what: "Splits one readable stream into two that carry the same data.", code: ["tee()"], mdn: API + "ReadableStream/tee", spec: [STREAMS + "#rs-tee", "Streams Standard"] },
  { name: "WebSocketStream", what: "A WebSocket whose messages are read and written as streams, so a slow reader slows the sender. Chromium only at the time of writing.", text: ["WebSocketStream"], mdn: API + "WebSocketStream" },
  { name: "WebSocket", what: "A two-way connection between a page and a server that stays open.", text: ["WebSocket"], mdn: API + "WebSocket", spec: ["https://websockets.spec.whatwg.org/", "WebSockets Standard"] },
  { name: "WebTransport", what: "A connection to a server over HTTP/3 that carries several streams and unordered datagrams.", text: ["WebTransport"], mdn: API + "WebTransport", spec: ["https://w3c.github.io/webtransport/", "WebTransport"] },

  // Other things that can be sent
  { name: "OffscreenCanvas", what: "A canvas that is not attached to the page, so a worker can draw to it.", text: ["OffscreenCanvas"], mdn: API + "OffscreenCanvas", spec: [HTML + "canvas.html#the-offscreencanvas-interface", "HTML Standard"] },
  { name: "transferControlToOffscreen()", what: "Hands the drawing of a canvas on the page to an OffscreenCanvas, which can then be sent to a worker.", code: ["transferControlToOffscreen"], mdn: API + "HTMLCanvasElement/transferControlToOffscreen", spec: [HTML + "canvas.html#dom-canvas-transfercontroltooffscreen", "HTML Standard"] },
  { name: "ImageBitmap", what: "A decoded image that is ready to draw. It can be moved to another thread without copying the pixels.", text: ["ImageBitmap"], mdn: API + "ImageBitmap", spec: [HTML + "imagebitmap-and-animations.html#imagebitmap", "HTML Standard"] },
  { name: "VideoFrame", what: "One frame of video. It can be moved between threads without copying the pixels.", text: ["VideoFrame"], mdn: API + "VideoFrame", spec: ["https://w3c.github.io/webcodecs/#videoframe-interface", "WebCodecs"] },
  { name: "AudioData", what: "A block of decoded audio samples.", text: ["AudioData"], mdn: API + "AudioData", spec: ["https://w3c.github.io/webcodecs/#audiodata-interface", "WebCodecs"] },
  { name: "MediaStreamTrack", what: "One live track of audio or video, for example from a camera.", text: ["MediaStreamTrack"], mdn: API + "MediaStreamTrack", spec: ["https://www.w3.org/TR/mediacapture-streams/#mediastreamtrack", "Media Capture and Streams"] },
  { name: "MediaSourceHandle", what: "A handle to a MediaSource that lives in a worker. The page gives it to a video element to play what the worker feeds in.", text: ["MediaSourceHandle"], mdn: API + "MediaSourceHandle", spec: ["https://w3c.github.io/media-source/#mediasourcehandle", "Media Source Extensions"] },
  { name: "RTCDataChannel", what: "A channel for data between two browsers over a WebRTC connection.", text: ["RTCDataChannel"], mdn: API + "RTCDataChannel", spec: ["https://www.w3.org/TR/webrtc/#rtcdatachannel", "WebRTC"] },
  { name: "WebRTC", what: "The browser's APIs for direct connections between two browsers, carrying audio, video or data.", text: ["WebRTC"], mdn: API + "WebRTC_API", spec: ["https://w3c.github.io/webrtc-pc/", "WebRTC"] },
  { name: "CryptoKey", what: "A key made by the Web Crypto API. It is an opaque object: code can use it to sign or encrypt, but a key marked as not extractable can never be read out, even after it is posted to another page.", text: ["CryptoKey"], mdn: API + "CryptoKey", spec: ["https://w3c.github.io/webcrypto/#cryptokey-interface", "Web Cryptography"] },
  { name: "WebAssembly.Module", what: "Compiled WebAssembly code. It can be posted to a worker so that it is not compiled twice.", text: ["WebAssembly.Module"], mdn: MDN + "WebAssembly/Reference/JavaScript_interface/Module", spec: ["https://webassembly.github.io/spec/js-api/#modules", "WebAssembly JavaScript Interface"] },
  { name: "WebAssembly.Memory", what: "The block of memory a WebAssembly program runs in. It can be created as shared.", text: ["WebAssembly.Memory"], mdn: MDN + "WebAssembly/Reference/JavaScript_interface/Memory", spec: ["https://webassembly.github.io/spec/js-api/#memories", "WebAssembly JavaScript Interface"] },

  // Lifetime
  { name: "pagehide event", what: "An event fired when a page is being left: closed, navigated away from, or put in the back/forward cache.", text: ["pagehide"], mdn: API + "Window/pagehide_event", spec: [HTML + "indices.html#event-pagehide", "HTML Standard"] },
  { name: "AbortSignal", what: "An object that tells running work to stop. It is passed in when the work starts.", text: ["AbortSignal"], mdn: API + "AbortSignal", spec: ["https://dom.spec.whatwg.org/#interface-AbortSignal", "DOM Standard"] },
  { name: "WeakRef", what: "A reference to an object that does not stop it from being garbage collected.", text: ["WeakRef"], mdn: JS + "WeakRef", spec: [ES + "managing-memory.html#sec-weak-ref-objects", "ECMAScript"] },
  { name: "FinalizationRegistry", what: "Runs a callback some time after an object has been garbage collected.", text: ["FinalizationRegistry"], mdn: JS + "FinalizationRegistry", spec: [ES + "managing-memory.html#sec-finalization-registry-objects", "ECMAScript"] },
  { name: "Symbol.dispose", what: "The method the using keyword calls to clean up an object when it goes out of scope.", text: ["Symbol.dispose"], mdn: JS + "Symbol/dispose" },
  { name: "Proxy", what: "An object that stands in for another and intercepts what is done to it, such as reading a property or calling it.", code: ["Proxy"], mdn: JS + "Proxy", spec: [ES + "reflection.html#sec-proxy-objects", "ECMAScript"] },

  // Storage and security
  { name: "Origin private file system", what: "Origin-scoped file storage hidden from the user's normal filesystem. A worker can open a file in it for fast, exclusive synchronous access.", text: ["OPFS"], loose: ["origin private file system"], mdn: API + "File_System_API/Origin_private_file_system", spec: ["https://fs.spec.whatwg.org/#sandboxed-filesystem", "File System Standard"] },
  { name: "Web Locks", what: "Lets pages and workers on one origin take a named lock, so that only one of them does a piece of work at a time.", loose: ["web lock"], code: ["navigator.locks"], mdn: API + "Web_Locks_API", spec: ["https://w3c.github.io/web-locks/", "Web Locks"] },
  { name: "Content Security Policy", what: "A header that limits what a page may load and where it may connect.", text: ["CSP"], loose: ["content security policy"], mdn: MDN + "Web/HTTP/Guides/CSP", spec: ["https://w3c.github.io/webappsec-csp/", "Content Security Policy"] },
  { name: "Connection Allowlists", what: "A proposed HTTP header (Connection-Allowlist) that restricts every outbound connection a page or worker can initiate — Fetch, WebSockets, WebRTC, WebTransport, DNS prefetch, preloads, and navigations — to an explicit list of URL patterns.", text: ["Connection-Allowlist"], loose: ["connection allowlist"], spec: ["https://wicg.github.io/connection-allowlists", "WICG Connection Allowlists"] },
  { name: "Storage Access API", what: "Lets an embedded frame ask for the storage it would have as a top-level page.", text: ["requestStorageAccess"], mdn: API + "Storage_Access_API", spec: ["https://privacycg.github.io/storage-access/", "Storage Access API"] },

  // Other platform features the pages name
  { name: "<iframe>", what: "An element that shows another page inside this one. The inner page can be on a different origin, and the two can only talk by posting messages.", text: ["iframe"], mdn: MDN + "Web/HTML/Reference/Elements/iframe", spec: [HTML + "iframe-embed-object.html#the-iframe-element", "HTML Standard"] },
  { name: "IndexedDB", what: "A database in the browser that belongs to one origin. It can store most things that can be posted, including a CryptoKey.", text: ["IndexedDB"], mdn: API + "IndexedDB_API", spec: ["https://w3c.github.io/IndexedDB/", "Indexed Database API"] },
  { name: "Web Crypto API", what: "The browser's built-in functions for making keys, signing, encrypting and hashing.", text: ["WebCrypto", "Web Crypto", "crypto.subtle"], mdn: API + "Web_Crypto_API", spec: ["https://w3c.github.io/webcrypto/", "Web Cryptography"] },
  { name: "sessionStorage", what: "A small store of strings that belongs to one tab and one origin, and is emptied when the tab closes.", text: ["sessionStorage"], mdn: API + "Window/sessionStorage", spec: [HTML + "webstorage.html#dom-sessionstorage", "HTML Standard"] },
  { name: "localStorage", what: "A small store of strings that belongs to one origin and is kept between visits.", text: ["localStorage"], mdn: API + "Window/localStorage", spec: [HTML + "webstorage.html#dom-localstorage", "HTML Standard"] },
  { name: "WebAssembly", what: "A compact binary format for code that browsers run at close to native speed.", text: ["WebAssembly"], mdn: MDN + "WebAssembly", spec: ["https://webassembly.github.io/spec/js-api/", "WebAssembly JavaScript Interface"] },
  { name: "RTCPeerConnection", what: "A WebRTC connection between this browser and another one.", text: ["RTCPeerConnection"], mdn: API + "RTCPeerConnection", spec: ["https://www.w3.org/TR/webrtc/#rtcpeerconnection-interface", "WebRTC"] },
  { name: "RTCCertificate", what: "The certificate a WebRTC connection uses to prove which browser it is talking to.", text: ["RTCCertificate"], mdn: API + "RTCCertificate", spec: ["https://www.w3.org/TR/webrtc/#dom-rtccertificate", "WebRTC"] },
  { name: "MediaStream", what: "A set of live audio and video tracks, for example what a camera and microphone are capturing.", text: ["MediaStream"], mdn: API + "MediaStream", spec: ["https://www.w3.org/TR/mediacapture-streams/#mediastream", "Media Capture and Streams"] },
  { name: "EncodedVideoChunk", what: "One piece of compressed video, before it is decoded into a frame.", text: ["EncodedVideoChunk"], mdn: API + "EncodedVideoChunk", spec: ["https://w3c.github.io/webcodecs/#encodedvideochunk-interface", "WebCodecs"] },
  { name: "ImageData", what: "The raw pixels of an area of a canvas.", text: ["ImageData"], mdn: API + "ImageData", spec: [HTML + "imagebitmap-and-animations.html#imagedata", "HTML Standard"] },
  { name: "Blob", what: "A fixed piece of binary data, such as the contents of a file. It is copied when posted, and the copy points at the same bytes.", text: ["Blob"], mdn: API + "Blob", spec: ["https://w3c.github.io/FileAPI/#blob-section", "File API"] },
  { name: "CropTarget", what: "A token for an element on a page. A screen capture can be cropped to that element, and the token can be posted to the frame doing the capture.", text: ["CropTarget"], mdn: API + "CropTarget", spec: ["https://w3c.github.io/mediacapture-region/", "Region Capture"] },
  { name: "Back/forward cache", what: "The browser keeps a page it has left, whole and paused, so that Back shows it at once. A page in the cache receives no messages.", text: ["bfcache"], loose: ["back/forward cache"], mdn: MDN + "Glossary/bfcache", spec: [HTML + "browsing-the-web.html#note-bfcache", "HTML Standard"] },

  // Projects and documents this site draws on
  { name: "Comlink", text: ["Comlink"], url: "https://github.com/GoogleChromeLabs/comlink", by: "Surma and the Chrome Labs team" },
  { name: "WebMCP", text: ["WebMCP"], url: "https://webmachinelearning.github.io/webmcp/", by: "the W3C Web Machine Learning Community Group" },
  { name: "Model Context Protocol", text: ["Model Context Protocol", "MCP"], url: "https://modelcontextprotocol.io/", by: "the Model Context Protocol project" },
  { name: "Agent Client Protocol", text: ["Agent Client Protocol", "ACP"], url: "https://agentclientprotocol.com/", by: "the Agent Client Protocol project" },
  { name: "Web Intents", text: ["Web Intents"], url: "https://www.w3.org/TR/web-intents/", by: "the W3C Web Intents Task Force, a Working Group Note from 2013" },
];

// A project is linked once on a page. A platform feature is linked once in
// each section, because readers arrive at sections from other pages.
const perPage = (ref) => !!ref.by;
export const href = (ref) => ref.mdn || ref.url || ref.spec[0];

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const longest = (a, b) => b.length - a.length;
function matcher(key, flags, plural, allowDot = false) {
  const words = new Map();
  for (const ref of refs) for (const word of ref[key] || []) words.set(flags.includes("i") ? word.toLowerCase() : word, ref);
  if (!words.size) return null;
  const before = allowDot ? "(?<![\\w$/-])" : "(?<![\\w.$/-])";
  const re = new RegExp(`${before}(${[...words.keys()].sort(longest).map(escapeRe).join("|")})${plural ? "s?" : ""}(?![\\w])`, flags);
  return { re, find: (hit) => words.get(flags.includes("i") ? hit.toLowerCase() : hit) };
}
const TEXT = matcher("text", "g", true);
const LOOSE = matcher("loose", "gi", true);
const CODE = matcher("code", "g", false, true);

// Every place in a string that names something, in order, with no overlaps.
export function mentions(string, inCode = false) {
  const found = [];
  for (const m of [TEXT, LOOSE, inCode ? CODE : null]) {
    if (!m) continue;
    m.re.lastIndex = 0;
    for (let hit; (hit = m.re.exec(string)); ) found.push({ at: hit.index, end: hit.index + hit[0].length, ref: m.find(hit[1]) });
  }
  found.sort((a, b) => a.at - b.at || b.end - a.end);
  const kept = [];
  for (const f of found) if (!kept.length || f.at >= kept.at(-1).end) kept.push(f);
  return kept;
}

const escHtml = (text) => String(text).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

const NAMED_ENTITIES = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'",
  nbsp: "\u00a0", ndash: "\u2013", mdash: "\u2014",
  lsquo: "\u2018", rsquo: "\u2019", ldquo: "\u201c", rdquo: "\u201d",
  hellip: "\u2026", rsaquo: "\u203a", lsaquo: "\u2039",
  rarr: "\u2192", larr: "\u2190", uarr: "\u2191", darr: "\u2193",
  times: "\u00d7", middot: "\u00b7",
};
const ENTITY_RE = /&(?:#(\d+)|#x([0-9a-fA-F]+)|([a-zA-Z]+));/g;

function decodeEntity(match, dec, hex, named) {
  if (dec !== undefined) return String.fromCodePoint(Number(dec));
  if (hex !== undefined) return String.fromCodePoint(parseInt(hex, 16));
  return Object.hasOwn(NAMED_ENTITIES, named) ? NAMED_ENTITIES[named] : match;
}

function decodeEntities(raw) {
  return raw.replace(ENTITY_RE, decodeEntity);
}

// Decode entities while recording each decoded character's span in `raw`, so
// untouched HTML entities outside matched words are preserved verbatim.
function decodeWithMap(raw) {
  let text = "";
  const starts = [];
  const ends = [];
  ENTITY_RE.lastIndex = 0;
  let last = 0;
  let m;
  while ((m = ENTITY_RE.exec(raw)) !== null) {
    for (let i = last; i < m.index; i++) {
      text += raw[i];
      starts.push(i);
      ends.push(i + 1);
    }
    const decoded = decodeEntity(m[0], m[1], m[2], m[3]);
    for (let k = 0; k < decoded.length; k++) {
      text += decoded[k];
      starts.push(m.index);
      ends.push(m.index + m[0].length);
    }
    last = m.index + m[0].length;
  }
  for (let i = last; i < raw.length; i++) {
    text += raw[i];
    starts.push(i);
    ends.push(i + 1);
  }
  return { text, starts, ends };
}

const VOID_TAGS = new Set([
  "area", "base", "br", "col", "embed", "hr", "img", "input",
  "link", "meta", "param", "source", "track", "wbr",
]);
const RAW_TAGS = new Set(["script", "style", "textarea", "title"]);
const SKIP_TAGS = new Set([
  "a", "pre", "button", "nav", "header", "footer",
  "h1", "h2", "h3", "h4", "summary", "label",
  "select", "option", "textarea", "input",
  "script", "style", "svg", "dialog",
]);

function parseAttrs(attrString) {
  const attrs = Object.create(null);
  const re = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m;
  while ((m = re.exec(attrString)) !== null) {
    const name = m[1].toLowerCase();
    const val = m[2] ?? m[3] ?? m[4] ?? "";
    attrs[name] = decodeEntities(val);
  }
  return attrs;
}

const classesOf = (attrs) => new Set((attrs.class || "").split(/\s+/).filter(Boolean));

// Lightweight HTML5 tokenizer that handles comments, declarations, quoted
// attributes, and raw-text elements (<script>, <style>, <textarea>, <title>).
function tokenize(html) {
  const tokens = [];
  const len = html.length;
  let i = 0;
  let textStart = 0;
  const flushText = (end) => {
    if (end > textStart) tokens.push({ type: "text", raw: html.slice(textStart, end) });
  };

  while (i < len) {
    const lt = html.indexOf("<", i);
    if (lt === -1) break;
    const next = html[lt + 1];

    // Comment <!-- ... -->
    if (html.startsWith("<!--", lt)) {
      flushText(lt);
      const end = html.indexOf("-->", lt + 4);
      const close = end === -1 ? len : end + 3;
      tokens.push({ type: "comment", raw: html.slice(lt, close) });
      i = textStart = close;
      continue;
    }

    // Declaration <!doctype ...> or processing instruction <?...?>
    if (next === "!" || next === "?") {
      flushText(lt);
      const end = html.indexOf(">", lt + 2);
      const close = end === -1 ? len : end + 1;
      tokens.push({ type: "decl", raw: html.slice(lt, close) });
      i = textStart = close;
      continue;
    }

    // Close tag </tag>
    if (next === "/" && /[a-zA-Z]/.test(html[lt + 2] || "")) {
      const end = html.indexOf(">", lt + 2);
      if (end === -1) break;
      const tag = html.slice(lt + 2, end).trim().toLowerCase();
      flushText(lt);
      tokens.push({ type: "close", tag, raw: html.slice(lt, end + 1) });
      i = textStart = end + 1;
      continue;
    }

    // Open tag <tag ...>
    if (next && /[a-zA-Z]/.test(next)) {
      let j = lt + 1;
      while (j < len && /[a-zA-Z0-9:-]/.test(html[j])) j++;
      const tag = html.slice(lt + 1, j).toLowerCase();
      let quote = "";
      let k = j;
      while (k < len) {
        const ch = html[k];
        if (quote) {
          if (ch === quote) quote = "";
        } else if (ch === '"' || ch === "'") {
          quote = ch;
        } else if (ch === ">") {
          break;
        }
        k++;
      }
      if (k >= len) break;
      flushText(lt);
      const raw = html.slice(lt, k + 1);
      const selfClosing = html[k - 1] === "/";
      const attrSlice = html.slice(j, selfClosing ? k - 1 : k);
      const attrs = parseAttrs(attrSlice);
      tokens.push({ type: "open", tag, attrs, selfClosing, raw });
      i = textStart = k + 1;

      if (RAW_TAGS.has(tag) && !selfClosing) {
        const closeRe = new RegExp(`</${tag}\\s*>`, "gi");
        closeRe.lastIndex = i;
        const m = closeRe.exec(html);
        if (m) {
          if (m.index > i) tokens.push({ type: "raw", tag, raw: html.slice(i, m.index) });
          tokens.push({ type: "close", tag, raw: m[0] });
          i = textStart = m.index + m[0].length;
        }
      }
      continue;
    }

    // Not a tag (e.g. `a < b` inside text or code): treat `<` as plain text.
    i = lt + 1;
  }
  flushText(len);
  return tokens;
}

function addClassToOpenTag(raw, className) {
  if (/\bclass\s*=\s*"([^"]*)"/i.test(raw)) {
    return raw.replace(/\bclass\s*=\s*"([^"]*)"/i, (m, val) => {
      const list = val.split(/\s+/).filter(Boolean);
      if (list.includes(className)) return m;
      return `class="${val ? val + " " : ""}${className}"`;
    });
  }
  if (/\bclass\s*=\s*'([^']*)'/i.test(raw)) {
    return raw.replace(/\bclass\s*=\s*'([^']*)'/i, (m, val) => {
      const list = val.split(/\s+/).filter(Boolean);
      if (list.includes(className)) return m;
      return `class='${val ? val + " " : ""}${className}'`;
    });
  }
  return raw.replace(/^<([a-zA-Z0-9:-]+)/, `<$1 class="${className}"`);
}

function addAttrToOpenTag(raw, attrName, attrValue) {
  if (new RegExp(`\\b${attrName}\\s*=`, "i").test(raw)) return raw;
  return raw.replace(/\s*>$/, ` ${attrName}="${attrValue}">`);
}

function normalizeUrl(rawHref) {
  try { return new URL(rawHref, "https://port-authority.dev/").href; }
  catch { return rawHref; }
}

function renderRefsSection(mentioned, pathname, indent) {
  const all = [...mentioned];
  if (!all.length) return "";
  const link = (url, text, label) => `<a href="${escHtml(url)}"${label ? ` aria-label="${escHtml(label)}"` : ""}>${escHtml(text)}</a>`;
  const features = all.filter((r) => !r.by).map((r) => `<div><dt>${escHtml(r.name)}</dt><dd>${escHtml(r.what)} <span class="refs-links">${r.mdn ? link(r.mdn, "MDN", `${r.name} on MDN`) : ""}${r.spec ? link(r.spec[0], r.spec[1], `${r.name}, ${r.spec[1]}`) : ""}</span></dd></div>`);
  const projects = all.filter((r) => r.by).map((r) => `<li>${link(r.url, r.name)}, by ${escHtml(r.by)}.</li>`);
  const inner = indent + "  ";
  const lines = [
    `${indent}<section class="refs" aria-labelledby="refs-title">`,
    `${inner}<h2 id="refs-title">References</h2>`,
  ];
  if (features.length) {
    lines.push(`${inner}<p>The web platform features this page mentions, with what each one is, its documentation on <a href="https://developer.mozilla.org/">MDN</a> and the specification that defines it.</p>`);
    lines.push(`${inner}<dl class="refs-features">${features.join("")}</dl>`);
  }
  if (projects.length) {
    lines.push(`${inner}<p>Projects and documents this page draws on.</p>`);
    lines.push(`${inner}<ul class="refs-projects">${projects.join("")}</ul>`);
  }
  if (!pathname.startsWith("/reading/")) {
    lines.push(`${inner}<p class="refs-more">For more, see <a href="/reading/">Further reading</a>: articles, talks, papers, libraries and <a href="/reading/#specs">the specifications</a>, collected in one place.</p>`);
  }
  lines.push(`${indent}</section>`);
  return lines.join("\n");
}

// Strip any previously baked <section class="refs"> and unwrap <a class="ref">
// so running bakeRefs() repeatedly is 100% idempotent.
function stripPrevious(tokens) {
  const out = [];
  let refsDepth = 0;
  let unwrapRefA = false;
  let preDepth = 0;

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];

    if (refsDepth > 0) {
      if (tok.type === "open" && tok.tag === "section" && !tok.selfClosing) refsDepth++;
      else if (tok.type === "close" && tok.tag === "section") refsDepth--;
      continue;
    }

    if (tok.type === "open" && tok.tag === "section" && !tok.selfClosing) {
      const cls = classesOf(tok.attrs);
      if (cls.has("refs") && tok.attrs["aria-labelledby"] === "refs-title") {
        // Also drop the newline + indentation immediately before the baked section.
        if (out.length && out[out.length - 1].type === "text") {
          const prev = out[out.length - 1].raw;
          const trimmed = prev.replace(/\n[ \t]*$/, "");
          if (trimmed) out[out.length - 1] = { type: "text", raw: trimmed };
          else out.pop();
        }
        refsDepth = 1;
        continue;
      }
    }

    if (tok.type === "open" && tok.tag === "pre" && !tok.selfClosing) preDepth++;
    else if (tok.type === "close" && tok.tag === "pre" && preDepth > 0) preDepth--;

    if (preDepth === 0) {
      if (tok.type === "open" && tok.tag === "a" && !tok.selfClosing && classesOf(tok.attrs).has("ref")) {
        unwrapRefA = true;
        continue;
      }
      if (tok.type === "close" && tok.tag === "a" && unwrapRefA) {
        unwrapRefA = false;
        continue;
      }
    }

    if (tok.type === "text" && out.length && out[out.length - 1].type === "text") {
      out[out.length - 1] = { type: "text", raw: out[out.length - 1].raw + tok.raw };
    } else {
      out.push(tok);
    }
  }
  return out;
}

export function bakeRefs(html, pathname = "/") {
  const tokens = stripPrevious(tokenize(html));

  const ROOT = 0;
  const linked = new Map();
  const mentioned = new Set();
  const refByUrl = new Map(refs.map((r) => [href(r), r]));

  const stack = [];
  const inBody = () => stack.some((e) => e.tag === "body");
  const inSkip = () => stack.some((e) => e.skip);
  const inSkipPre = () => stack.some((e) => e.skipPre);
  const currentSection = () => {
    for (let i = stack.length - 1; i >= 0; i--) if (stack[i].tag === "section") return stack[i].id;
    return ROOT;
  };
  const popTag = (tag) => {
    for (let i = stack.length - 1; i >= 0; i--) {
      if (stack[i].tag === tag) {
        stack.length = i;
        return;
      }
    }
  };

  const take = (ref, near = false) => {
    mentioned.add(ref);
    const scope = perPage(ref) && !near ? ROOT : currentSection();
    if (!linked.has(scope)) linked.set(scope, new Set());
    if (linked.get(scope).has(ref) || (scope !== ROOT && perPage(ref) && linked.get(ROOT)?.has(ref))) return false;
    linked.get(scope).add(ref);
    if (near && perPage(ref)) {
      if (!linked.has(ROOT)) linked.set(ROOT, new Set());
      linked.get(ROOT).add(ref);
    }
    return true;
  };

  const openAnchor = (ref) => {
    const title = ref.by ? `${ref.name}, by ${ref.by}` : `${ref.what} (${ref.mdn ? "MDN" : ref.spec[1]})`;
    return `<a class="ref" href="${escHtml(href(ref))}" title="${escHtml(title)}">`;
  };

  const out = [];
  let mainCloseIndex = -1;
  let mainCloseIndent = "      ";
  let footerOpenIndex = -1;
  let footerIndent = "      ";
  let nextId = 1;

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];

    if (tok.type === "open") {
      const cls = classesOf(tok.attrs);
      const isVoid = tok.selfClosing || VOID_TAGS.has(tok.tag);
      const bodyActive = inBody();

      // Track <pre> blocks for static syntax highlighting.
      if (bodyActive && tok.tag === "pre" && !isVoid) {
        const skipThisPre = inSkipPre()
          || cls.has("note")
          || Object.hasOwn(tok.attrs, "data-no-hl")
          || Object.hasOwn(tok.attrs, "data-file")
          || Object.hasOwn(tok.attrs, "data-far");

        // Find matching </pre>.
        let endIdx = -1;
        let depth = 1;
        for (let k = i + 1; k < tokens.length; k++) {
          if (tokens[k].type === "open" && tokens[k].tag === "pre" && !tokens[k].selfClosing) depth++;
          else if (tokens[k].type === "close" && tokens[k].tag === "pre") {
            depth--;
            if (depth === 0) { endIdx = k; break; }
          }
        }

        if (!skipThisPre && endIdx !== -1) {
          const inner = tokens.slice(i + 1, endIdx);
          let candidate = inner;
          if (
            candidate.length >= 2 &&
            candidate[0].type === "open" &&
            candidate[0].tag === "code" &&
            !candidate[0].selfClosing &&
            candidate.at(-1).type === "close" &&
            candidate.at(-1).tag === "code"
          ) {
            let codeDepth = 1;
            let closesAtEnd = true;
            for (let k = 1; k < candidate.length - 1; k++) {
              if (candidate[k].type === "open" && candidate[k].tag === "code" && !candidate[k].selfClosing) codeDepth++;
              else if (candidate[k].type === "close" && candidate[k].tag === "code") {
                codeDepth--;
                if (codeDepth === 0) { closesAtEnd = false; break; }
              }
            }
            if (closesAtEnd && codeDepth === 1) candidate = candidate.slice(1, -1);
          }
          const safeToHighlight = candidate.every((t) =>
            t.type === "text" || ((t.type === "open" || t.type === "close") && t.tag === "span")
          );
          if (safeToHighlight) {
            const rawCode = candidate.filter((t) => t.type === "text").map((t) => decodeEntities(t.raw)).join("");
            if (rawCode.trim()) {
              const lang = tok.attrs["data-lang"] || (Object.hasOwn(tok.attrs, "data-command") ? "sh" : "js");
              out.push(addAttrToOpenTag(addClassToOpenTag(tok.raw, "hl"), "tabindex", "0"));
              out.push("<code>");
              out.push(highlightCode(rawCode, lang));
              out.push("</code>");
              out.push(tokens[endIdx].raw);
              i = endIdx;
              continue;
            }
          }
        }
      }

      // Track pre-existing <a href="..."> so we credit them and don't double-link.
      if (bodyActive && !inSkip() && tok.tag === "a" && tok.attrs.href && !cls.has("ref")) {
        const resolved = normalizeUrl(tok.attrs.href);
        const matched = refByUrl.get(resolved) || refByUrl.get(tok.attrs.href);
        if (matched) take(matched, true);
      }

      // Track inline <code> elements: a short piece of code becomes one link, whole.
      if (bodyActive && !inSkip() && tok.tag === "code" && !isVoid) {
        const skipCode = Object.hasOwn(tok.attrs, "hidden")
          || Object.hasOwn(tok.attrs, "contenteditable")
          || cls.has("demo") || cls.has("no-refs") || cls.has("refs");
        let endIdx = -1;
        let depth = 1;
        for (let k = i + 1; k < tokens.length; k++) {
          if (tokens[k].type === "open" && tokens[k].tag === "code" && !tokens[k].selfClosing) depth++;
          else if (tokens[k].type === "close" && tokens[k].tag === "code") {
            depth--;
            if (depth === 0) { endIdx = k; break; }
          }
        }
        if (endIdx !== -1) {
          const inner = tokens.slice(i + 1, endIdx);
          const hasChildElement = inner.some((t) => t.type === "open");
          if (!skipCode && !hasChildElement) {
            const text = inner.filter((t) => t.type === "text").map((t) => decodeEntities(t.raw)).join("");
            if (text.length <= 70) {
              const [first] = mentions(text, true);
              if (first && take(first.ref)) {
                out.push(openAnchor(first.ref));
                out.push(tok.raw);
                for (const t of inner) out.push(t.raw);
                out.push(tokens[endIdx].raw);
                out.push("</a>");
                i = endIdx;
                continue;
              }
            }
          }
          // Even when not linked, never split text inside <code>.
          out.push(tok.raw);
          for (const t of inner) out.push(t.raw);
          out.push(tokens[endIdx].raw);
          i = endIdx;
          continue;
        }
      }

      if (tok.tag === "footer") {
        footerOpenIndex = out.length;
        const prev = out.length ? out[out.length - 1] : "";
        const m = /\n([ \t]*)$/.exec(prev);
        footerIndent = m ? m[1] : "    ";
      }

      out.push(tok.raw);
      if (!isVoid) {
        const skip = SKIP_TAGS.has(tok.tag)
          || Object.hasOwn(tok.attrs, "hidden")
          || Object.hasOwn(tok.attrs, "contenteditable")
          || cls.has("demo") || cls.has("no-refs") || cls.has("refs");
        const skipPre = cls.has("demo") || cls.has("fx");
        stack.push({ tag: tok.tag, id: nextId++, skip, skipPre });
      }
      continue;
    }

    if (tok.type === "close") {
      if (tok.tag === "main") {
        mainCloseIndex = out.length;
        const prev = out.length ? out[out.length - 1] : "";
        const m = /\n([ \t]*)$/.exec(prev);
        mainCloseIndent = (m ? m[1] : "    ") + "  ";
      }
      popTag(tok.tag);
      out.push(tok.raw);
      continue;
    }

    if (tok.type === "text" && inBody() && !inSkip()) {
      const { text, starts, ends } = decodeWithMap(tok.raw);
      const found = mentions(text, false);
      if (found.length) {
        let built = "";
        let from = 0;
        let linkedAny = false;
        for (const { at, end, ref } of found) {
          if (!take(ref)) continue;
          linkedAny = true;
          built += tok.raw.slice(from, starts[at]);
          built += openAnchor(ref) + tok.raw.slice(starts[at], ends[end - 1]) + "</a>";
          from = ends[end - 1];
        }
        if (linkedAny) {
          built += tok.raw.slice(from);
          out.push(built);
          continue;
        }
      }
    }

    out.push(tok.raw);
  }

  if (mentioned.size > 0) {
    if (mainCloseIndex !== -1) {
      const section = renderRefsSection(mentioned, pathname, mainCloseIndent);
      const prev = out[mainCloseIndex - 1] || "";
      const closeIndent = mainCloseIndent.slice(2);
      if (/\n[ \t]*$/.test(prev)) {
        out[mainCloseIndex - 1] = prev.replace(/\n[ \t]*$/, "");
        out.splice(mainCloseIndex, 0, "\n" + section + "\n" + closeIndent);
      } else {
        out.splice(mainCloseIndex, 0, "\n" + section + "\n" + closeIndent);
      }
    } else if (footerOpenIndex !== -1) {
      const section = renderRefsSection(mentioned, pathname, footerIndent);
      out.splice(footerOpenIndex, 0, section + "\n" + footerIndent);
    }
  }

  return out.join("");
}

// Standalone HTML pages managed directly by this script.
export const STANDALONE_PAGES = [
  ["sites/main/index.html", "/"],
  ["sites/main/ai-router/index.html", "/ai-router/"],
  ["sites/main/ai-router/architecture/index.html", "/ai-router/architecture/"],
  ["sites/main/ai-router/security/index.html", "/ai-router/security/"],
  ["sites/main/comlink/index.html", "/comlink/"],
  ["sites/main/isolated/index.html", "/isolated/"],
  ["sites/main/far/index.html", "/far/"],
  ["sites/main/lab/index.html", "/lab/"],
  ["sites/main/lab/results/index.html", "/lab/results/"],
  ["sites/main/hub/index.html", "/hub/"],
  ["sites/main/hub/agent/index.html", "/hub/agent/"],
  ["sites/main/missing/index.html", "/missing/"],
  ["sites/main/missing/cross-origin-data/index.html", "/missing/cross-origin-data/"],
  ["sites/main/patterns/census/index.html", "/patterns/census/"],
  ["sites/main/patterns/alive-signals/index.html", "/patterns/alive-signals/"],
];

function walkHtml(dirUrl, out = []) {
  for (const entry of readdirSync(dirUrl, { withFileTypes: true })) {
    const child = new URL(entry.name + (entry.isDirectory() ? "/" : ""), dirUrl);
    if (entry.isDirectory()) walkHtml(child, out);
    else if (entry.name.endsWith(".html")) out.push(child);
  }
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = new URL("../", import.meta.url);
  const verify = process.argv.includes("--verify");

  if (verify) {
    const patternDir = new URL("sites/main/patterns/", root);
    const patternPages = readdirSync(patternDir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => [`sites/main/patterns/${e.name}/index.html`, `/patterns/${e.name}/`]);
    const allPagesMap = new Map([
      ...STANDALONE_PAGES,
      ["sites/main/patterns/index.html", "/patterns/"],
      ["sites/main/guide/index.html", "/guide/"],
      ["sites/main/guide/mental-model/index.html", "/guide/mental-model/"],
      ["sites/main/guide/transfers/index.html", "/guide/transfers/"],
      ["sites/main/guide/capabilities/index.html", "/guide/capabilities/"],
      ["sites/main/guide/workers/index.html", "/guide/workers/"],
      ["sites/main/guide/lifecycle/index.html", "/guide/lifecycle/"],
      ["sites/main/guide/far/index.html", "/guide/far/"],
      ["sites/main/guide/gotchas/index.html", "/guide/gotchas/"],
      ["sites/main/missing/capabilities/index.html", "/missing/capabilities/"],
      ["sites/main/missing/workers-and-types/index.html", "/missing/workers-and-types/"],
      ...patternPages,
    ]);
    const allPages = [...allPagesMap.entries()];
    const wrong = [];
    for (const [rel, pathname] of allPages) {
      const current = readFileSync(new URL(rel, root), "utf8");
      if (bakeRefs(current, pathname) !== current) wrong.push(rel);
    }
    const runtimeRefs = walkHtml(new URL("sites/", root))
      .filter((u) => readFileSync(u, "utf8").includes("/refs.js"))
      .map((u) => u.pathname.slice(root.pathname.length));
    if (wrong.length || runtimeRefs.length) {
      if (wrong.length) console.error(`Refs/highlighting out of date: ${wrong.join(", ")}.\nRun: node scripts/patterns.mjs && node scripts/refs.mjs`);
      if (runtimeRefs.length) console.error(`Pages still loading /refs.js at runtime: ${runtimeRefs.join(", ")}`);
      process.exit(1);
    }
    console.log(`ok   ${allPages.length} pages have up-to-date static refs and syntax highlighting (0 runtime /refs.js tags).`);
  } else {
    let changed = 0;
    for (const [rel, pathname] of STANDALONE_PAGES) {
      const url = new URL(rel, root);
      const current = readFileSync(url, "utf8");
      const baked = bakeRefs(current, pathname);
      if (baked !== current) {
        writeFileSync(url, baked);
        changed++;
      }
    }
    console.log(`${STANDALONE_PAGES.length} standalone pages checked: ${changed} written.`);
  }
}
