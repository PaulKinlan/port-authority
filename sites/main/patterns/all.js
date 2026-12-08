// Every pattern on the site, grouped in reading order for /patterns/ and each
// pattern's standalone page.
import { demos } from "/patterns/demos.js";
import { more } from "/patterns/more.js";
import { threads } from "/patterns/threads.js";
import { origins } from "/patterns/origins.js";
import { places } from "/patterns/places.js";
import { router } from "/patterns/router.js";
import { alive } from "/patterns/alive.js";
import { securityPatterns } from "/patterns/security.js";
import { archPatterns } from "/patterns/arch.js";
import { opsPatterns } from "/patterns/ops.js";

const byId = (list) => Object.fromEntries(list.map((d) => [d.id, d]));
const D = byId(demos);
const M = byId(more);
const T = byId(threads);
const O = byId(origins);
const P = byId(places);
const A = byId(alive);
const S = byId(securityPatterns);
const R = byId(archPatterns);
const X = byId(opsPatterns);

export const TAGS = [
  { id: "iframe", label: "iframe", kind: "context" },
  { id: "Window", label: "Window / Tabs", kind: "context" },
  { id: "DedicatedWorker", label: "DedicatedWorker", kind: "context" },
  { id: "SharedWorker", label: "SharedWorker", kind: "context" },
  { id: "ServiceWorker", label: "ServiceWorker", kind: "context" },
  { id: "AudioWorklet", label: "AudioWorklet", kind: "context" },
  { id: "WebRTC", label: "WebRTC", kind: "context" },
  { id: "Capabilities", label: "Capabilities & Security", kind: "topic" },
  { id: "Streams", label: "Streams", kind: "topic" },
  { id: "Transferables", label: "Transferables", kind: "topic" },
  { id: "OPFS", label: "OPFS", kind: "topic" },
  { id: "Liveness", label: "Liveness & Recovery", kind: "topic" },
];

export const PATTERN_TAGS = {
  hello: ["iframe", "Transferables"],
  introduce: ["Window", "iframe", "Capabilities"],
  reply: ["iframe", "Transferables"],
  attenuate: ["iframe", "Capabilities"],
  stream: ["iframe", "Streams", "Transferables"],
  halves: ["iframe", "Streams", "Capabilities"],
  roundtrip: ["iframe", "Streams"],
  zerocopy: ["iframe", "Transferables"],
  functions: ["iframe", "Capabilities"],
  signer: ["iframe", "Capabilities"],
  vault: ["iframe", "Capabilities"],
  "port-identity": ["iframe", "Capabilities"],
  privsep: ["iframe", "Capabilities"],
  vfs: ["iframe", "Capabilities"],
  lend: ["iframe", "Capabilities", "Streams"],
  tearoff: ["Window", "Transferables"],
  reload: ["Window", "SharedWorker", "Liveness"],
  router: ["Window", "SharedWorker", "ServiceWorker"],
  "opfs-leader": ["Window", "DedicatedWorker", "OPFS", "Liveness"],
  socket: ["Window", "SharedWorker"],
  tabserver: ["Window", "iframe", "ServiceWorker"],
  far: ["Window", "WebRTC", "Streams"],
  actors: ["DedicatedWorker", "Transferables"],
  "remote-dom": ["DedicatedWorker", "Capabilities"],
  "media-pipeline": ["DedicatedWorker", "Streams", "Transferables"],
  frozen: ["DedicatedWorker", "SharedWorker"],
  audio: ["DedicatedWorker", "AudioWorklet"],
  hotswap: ["DedicatedWorker", "Liveness"],
  wiretap: ["iframe", "Liveness"],
  "health-pair": ["iframe", "DedicatedWorker", "Liveness"],
  "alive-restart": ["DedicatedWorker", "Liveness"],
};

const withTags = (demosList) => demosList.map((d) => ({ ...d, tags: PATTERN_TAGS[d.id] || [] }));

export const groups = [
  { id: "primitives", title: "The four primitives", demos: withTags([D.hello, D.introduce, D.reply, D.attenuate]) },
  { id: "streams", title: "Streams, zero-copy data and RPC", demos: withTags([D.stream, O.halves, O.roundtrip, M.zerocopy, M.functions]) },
  { id: "trust", title: "Capabilities and trust boundaries", demos: withTags([T.signer, S.vault, S["port-identity"], S.privsep, S.vfs, O.lend]) },
  { id: "windows", title: "Across windows, tabs and reloads", demos: withTags([M.tearoff, M.reload, router, X["opfs-leader"], P.socket, M.tabserver, P.far]) },
  { id: "offthread", title: "Off the main thread: Actors, Remote DOM and media", demos: withTags([R.actors, R["remote-dom"], R["media-pipeline"], T.frozen, P.audio]) },
  { id: "ops", title: "Hot-swapping, wiretapping and liveness", demos: withTags([X.hotswap, X.wiretap, A["health-pair"], A["alive-restart"]]) },
];
export const all = groups.flatMap((group) => group.demos.map((demo) => ({ ...demo, group })));
export const plain = (html) => html.replace(/<[^>]+>/g, "");
