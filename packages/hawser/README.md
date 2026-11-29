# @paulkinlan/hawser

Remote objects over a `MessagePort`. Comlink's idea, rebuilt for the web
platform as it is now: one ES module, no build step, **zero dependencies**.

Expose an object on one end of a port, wrap the other end, and call it as if
it were local. Hawser adds what Comlink could not have when it was written:
calls that fail when the other side goes away, an allow list, revocable
narrowed ports, `AbortSignal`s that cross, `Symbol.dispose`, and errors that
keep their class.

- Live demos and the design notes: https://port-authority.dev/comlink/
- Source: [`packages/hawser/`](https://github.com/PaulKinlan/port-authority/tree/main/packages/hawser) in github.com/PaulKinlan/port-authority

## Install

```sh
npm install @paulkinlan/hawser
```

Or load the one file directly. Port Authority serves it on every origin:

```js
import { expose, wrap } from "https://port-authority.dev/hawser.js";
```

## Quickstart

```js
// worker.js
import { expose } from "@paulkinlan/hawser";
expose({
  add: (a, b) => a + b,
  async *count(n) { for (let i = 0; i < n; i++) yield i; },
}, self);
```

```js
// page.js
import { wrap } from "@paulkinlan/hawser";
const api = wrap(new Worker(new URL("./worker.js", import.meta.url), { type: "module" }));
await api.add(1, 2);                          // 3
for await (const n of api.count(3)) console.log(n);
```

Anything with `postMessage`, `addEventListener` and `removeEventListener` is
an endpoint: a `MessagePort`, a `Worker`, `self` inside a worker, a
`BroadcastChannel`-like wrapper of your own.

### Between windows on different origins

```js
// parent page on https://app.example
import { offer, wrap } from "@paulkinlan/hawser";
const port = offer(frame.contentWindow, "https://widget.example"); // exact origin, never "*"
const widget = wrap(port);

// inside the frame on https://widget.example
import { accept, expose } from "@paulkinlan/hawser";
accept(["https://app.example"], (port, { origin }) => {
  expose({ render: (data) => draw(data) }, port, { only: ["render"] });
});
```

## Security model

Holding a port is the permission to use it, so Hawser is built to hand out as
little as possible and to take it back.

| Feature | What it does |
| --- | --- |
| **The prototype is out of reach** | A path can only reach own properties and class methods. `constructor`, `__proto__`, `prototype`, and anything on `Object.prototype` or `Function.prototype` (`call`, `bind`, …) are refused, so a caller cannot walk from your object to `Function`. |
| **`only` allow list** | `expose(target, port, { only: ["read", "admin.stats"] })` lists the dotted paths that may be reached. Everything else is refused, including a forbidden path passed back in as an argument. |
| **Narrowed, revocable ports** | `port(remote, { only, signal })` asks the owner for a *new* `MessagePort` that reaches only that object, optionally only some of its paths. Hand it to a third party; abort the signal (or call `handle.revoke()`) and it stops working. |
| **`AbortSignal`** | Pass a signal as an argument and the far side receives a working `AbortSignal`: abort it here and the remote work is told to stop, and the call rejects with the signal's reason. A link-wide `signal` option closes the whole link. |
| **`Symbol.dispose`** | Remotes and handles are `Disposable` / `AsyncDisposable`. `using api = wrap(port)` closes the link at the end of the block; a proxy for a remote function or object is released by `using`, by the garbage collector (`FinalizationRegistry`), or when the link closes. `give(object)` hands its lifetime to the other side: its `Symbol.dispose` runs here when they let go. |
| **`LinkClosedError`** | Every pending call rejects with a `LinkClosedError` when the link closes: the other side said goodbye (sent on `close()` and `pagehide`), its port fired `close`, a `heartbeat` went unanswered, or this side closed it. `timeout` rejects a slow call with a `DOMException` named `TimeoutError`. Nothing hangs forever. |
| **Exact origins** | `offer()` and `accept()` refuse `"*"`. A port posted to `"*"` can be collected by whoever has navigated that window. |
| **Errors keep their class** | A thrown `TypeError` arrives as a `TypeError`, with its `name`, `message` and `cause`. |

```js
import { expose, wrap, port, closed, LinkClosedError } from "@paulkinlan/hawser";

const handle = expose(store, serverPort, { only: ["read", "list"], heartbeat: 5_000 });

// Give a third party read-only access for one minute.
const narrowed = await port(wrap(clientPort), { only: ["read"], signal: AbortSignal.timeout(60_000) });
thirdParty.postMessage({ store: narrowed }, [narrowed]);

try {
  await api.read("key");
} catch (error) {
  if (error instanceof LinkClosedError) reconnect();
}
console.log("closed because:", (await closed(api)).message);
handle.revoke(); // closes this link and every port minted through it
```

## API

| Export | Signature | |
| --- | --- | --- |
| `expose` | `expose(target, endpoint, { only?, timeout?, heartbeat?, signal?, onclose? }) → LinkHandle` | Make `target` callable from the other end. |
| `wrap` | `wrap<T>(endpoint, { timeout?, heartbeat?, signal?, onclose? }) → Remote<T>` | A proxy for what the other end exposed. Disposing it closes the link. |
| `connect` | `connect<R>(target, endpoint, options?) → LinkHandle<R>` | Both at once: expose `target`, and get `handle.remote` for the other side. |
| `port` | `port(remote, { only?, signal? }) → Promise<MessagePort>` | Mint a narrowed, revocable port to a remote object. |
| `closed` | `closed(remote) → Promise<Error>` | Resolves with the reason a remote's link closed. |
| `isRemote` | `isRemote(value) → boolean` | True for a proxy made by Hawser. |
| `share` | `share(object) → object` | Pass by reference instead of copying. Functions, class instances and async iterables already are. |
| `give` | `give(object) → object` | Pass by reference and hand over its lifetime. |
| `transfer` | `transfer(object) → object` | Move (an `ArrayBuffer`, an `ImageBitmap`…) instead of copying. Ports and streams always move. |
| `offer` | `offer(window, origin, hello?) → MessagePort` | Give a window one end of a new channel. |
| `accept` | `accept(origins, (port, { origin, source, hello }) => void, scope?) → stop()` | Take ports offered from the listed origins only. |
| `LinkClosedError` | `class extends Error` | The rejection reason when a link closes. |

`LinkHandle` is `{ remote, closed, close(), revoke(), [Symbol.dispose]() }`.

A chain such as `api.login(user).profile.name()` is sent as one message and
resolved against the real values on the far side.

## TypeScript

Types ship with the package (`index.d.ts`, `hawser.d.ts`). `wrap<T>()` maps
`T` to what crosses a link: methods return awaitable chains, properties
become promises, functions and class instances become `Remote<…>`, and async
iterables become async iterators.

```ts
import { wrap, type Remote } from "@paulkinlan/hawser";
const api: Remote<typeof impl> = wrap<typeof impl>(port);
const sum = await api.add(1, 2); // number
```

## Runtime support

Any modern browser, worker or Node.js 20+ (`MessageChannel`, `WeakRef`,
`FinalizationRegistry`). `Symbol.dispose` is used where it exists and falls
back to `Symbol.for("Symbol.dispose")`.

## Keeping copies in step

This package is the canonical copy. Port Authority serves a byte-identical
`sites/shared/hawser.js`, and `scripts/check-hawser.mjs` (run by `npm test`)
fails if the two differ, if `package.json` gains a dependency, or if the
runtime exports and `hawser.d.ts` disagree. Beyond the Tab
(github.com/PaulKinlan/handlers) pins the SHA-256 of these files and checks
its copy against them.

```sh
npm test                      # unit tests of the shared copy, then this package
npm run typecheck:hawser      # tsc --noEmit over index.d.ts, hawser.d.ts and test/types.ts
node scripts/check-hawser.mjs --print   # the hashes other repos pin
```
