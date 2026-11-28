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

export const groups = [
  { id: "primitives", title: "The four primitives", demos: [D.hello, D.introduce, D.reply, D.attenuate] },
  { id: "streams", title: "Streams, zero-copy data and RPC", demos: [D.stream, O.halves, O.roundtrip, M.zerocopy, M.functions] },
  { id: "trust", title: "Capabilities and trust boundaries", demos: [T.signer, S.vault, S["port-identity"], S.privsep, S.vfs, O.lend] },
  { id: "windows", title: "Across windows, tabs and reloads", demos: [M.tearoff, M.reload, router, X["opfs-leader"], P.socket, M.tabserver, P.far] },
  { id: "offthread", title: "Off the main thread: Actors, Remote DOM and media", demos: [R.actors, R["remote-dom"], R["media-pipeline"], T.frozen, P.audio] },
  { id: "ops", title: "Hot-swapping, wiretapping and liveness", demos: [X.hotswap, X.wiretap, A["health-pair"], A["alive-restart"]] },
];
export const all = groups.flatMap((group) => group.demos.map((demo) => ({ ...demo, group })));
export const plain = (html) => html.replace(/<[^>]+>/g, "");
