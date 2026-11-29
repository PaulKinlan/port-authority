// Tests of @paulkinlan/hawser as a consumer sees it: imported by its package
// name, through the "exports" map. The behaviour, case by case, is covered by
// test/hawser.unit.mjs at the root of github.com/PaulKinlan/port-authority,
// which runs against sites/shared/hawser.js, a byte-identical copy of
// hawser.js here (scripts/check-hawser.mjs fails if they differ).
//   node --expose-gc --test test/*.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import * as hawser from "@paulkinlan/hawser";
import * as direct from "@paulkinlan/hawser/hawser.js";
import { expose, wrap, connect, port, closed, isRemote, LinkClosedError } from "@paulkinlan/hawser";

const open = new Set();
function channel() {
  const { port1, port2 } = new MessageChannel();
  open.add(port1); open.add(port2);
  return { client: port1, server: port2 };
}
test.afterEach(() => { for (const p of open) p.close(); open.clear(); });

test("the package exports exactly the public API", () => {
  assert.deepEqual(Object.keys(hawser).sort(), [
    "LinkClosedError", "accept", "closed", "connect", "expose", "give", "isRemote", "offer", "port", "share", "transfer", "wrap",
  ]);
  assert.equal(direct.expose, hawser.expose, "the ./hawser.js subpath is the same module");
});

test("quickstart: expose on one end, wrap on the other", async () => {
  const { client, server } = channel();
  expose({ add: (a, b) => a + b, math: { double: (n) => n * 2 } }, server);
  const api = wrap(client);
  assert.equal(await api.add(1, 2), 3);
  assert.equal(await api.math.double(21), 42);
  assert.equal(isRemote(api), true);
});

test("security: `only` is an allow list and the prototype is out of reach", async () => {
  const { client, server } = channel();
  expose({ read: () => "data", admin: { wipe: () => "wiped", stats: () => 7 } }, server, { only: ["read", "admin.stats"] });
  const api = wrap(client);
  assert.equal(await api.read(), "data");
  assert.equal(await api.admin.stats(), 7);
  await assert.rejects(async () => await api.admin.wipe());
  await assert.rejects(async () => await api.read.constructor("return 1")(), TypeError);
});

test("security: port() mints a narrowed port, revoked by its signal", async () => {
  const { client, server } = channel();
  expose({ read: () => "data", write: () => "written" }, server);
  const owner = wrap(client);
  const controller = new AbortController();
  const narrowed = await port(owner, { only: ["read"], signal: controller.signal });
  open.add(narrowed);
  const third = wrap(narrowed);
  assert.equal(await third.read(), "data");
  await assert.rejects(async () => await third.write());
  controller.abort();
  assert.ok((await closed(third)) instanceof LinkClosedError);
});

test("an AbortSignal crosses as a working signal", async () => {
  let seen;
  const { client, server } = channel();
  expose({ work: (signal) => new Promise((_, reject) => signal.addEventListener("abort", () => { seen = signal.reason; reject(signal.reason); })) }, server);
  const api = wrap(client);
  const controller = new AbortController();
  const call = api.work(controller.signal);
  await new Promise((resolve) => setTimeout(resolve, 10));
  controller.abort(new Error("stop now"));
  await assert.rejects(async () => await call, /stop now/);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(seen?.message, "stop now", "the far side's signal aborted with the same reason");
});

test("Symbol.dispose closes the link and pending work rejects with LinkClosedError", async () => {
  const { client, server } = channel();
  const handle = expose({ never: () => new Promise(() => {}) }, server);
  const api = wrap(client);
  const pending = api.never();
  await new Promise((resolve) => setTimeout(resolve, 10));
  handle[Symbol.dispose]();
  await assert.rejects(async () => await pending, LinkClosedError);
  assert.ok((await handle.closed) instanceof LinkClosedError);
});

test("a timeout rejects a call that is never answered", async () => {
  const { client, server } = channel();
  expose({ never: () => new Promise(() => {}) }, server);
  const api = wrap(client, { timeout: 20 });
  const error = await api.never().catch((e) => e);
  assert.equal(error.name, "TimeoutError");
});

test("connect() exposes and wraps on one endpoint", async () => {
  const { client, server } = channel();
  const a = connect({ name: () => "a" }, client);
  const b = connect({ name: () => "b" }, server);
  assert.equal(await a.remote.name(), "b");
  assert.equal(await b.remote.name(), "a");
});
