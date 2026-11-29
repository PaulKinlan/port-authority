// Type-level tests for @paulkinlan/hawser. Never run: `tsc --noEmit` passes
// only if every line below type-checks and every @ts-expect-error is an error.
// The package is imported by its own name, as a consumer would import it.
import {
  expose, wrap, connect, share, give, transfer, port, closed, isRemote, offer, accept, LinkClosedError,
} from "@paulkinlan/hawser";
import type { Endpoint, LinkHandle, LinkOptions, ExposeOptions, Remote, Shared } from "@paulkinlan/hawser";

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
const expectType = <T extends true>(_: T) => {};

class Counter {
  #n = 0;
  add(by = 1) { return (this.#n += by); }
}

const api = {
  add: (a: number, b: number) => a + b,
  math: { pi: 3.14, double(n: number) { return n * 2; } },
  async later(value: string) { return value; },
  async *count(n: number) { for (let i = 0; i < n; i++) yield i; },
  counter: () => new Counter(),
  Counter,
};
type Api = typeof api;

// Endpoints: a MessagePort is one; so is anything with the same three methods.
const { port1, port2 } = new MessageChannel();
const asEndpoint: Endpoint = port1;
void asEndpoint;

// expose() takes the security options and returns a handle.
const exposeOptions: ExposeOptions = {
  only: ["add", "math.double", "later", "count"],
  timeout: 5_000,
  heartbeat: 10_000,
  signal: AbortSignal.timeout(60_000),
  onclose(reason) { expectType<Equal<typeof reason, Error>>(true); },
};
const handle: LinkHandle = expose(api, port2, exposeOptions);
expectType<Equal<typeof handle.closed, Promise<Error>>>(true);
handle.close();
handle.revoke();
handle[Symbol.dispose]();

// wrap() returns a typed remote: calls become awaitable, reads become promises.
const linkOptions: LinkOptions = { timeout: 1_000, signal: new AbortController().signal };
const remote: Remote<Api> = wrap<Api>(port1, linkOptions);

async function calls() {
  // Exact types, not just assignability: an awaited call is the plain value.
  const sum = await remote.add(1, 2);
  expectType<Equal<typeof sum, number>>(true);
  const pi = await remote.math.pi;
  expectType<Equal<typeof pi, number>>(true);
  const doubled = await remote.math.double(4);
  expectType<Equal<typeof doubled, number>>(true);
  const later = await remote.later("x");
  expectType<Equal<typeof later, string>>(true);
  for await (const n of remote.count(3)) expectType<Equal<typeof n, number>>(true);
  const counter = await remote.counter();
  const total = await counter.add(2);
  expectType<Equal<typeof total, number>>(true);
  const made = await new remote.Counter();
  const again = await made.add();
  expectType<Equal<typeof again, number>>(true);
  // A chain is one round trip, and its end is still typed.
  const chained = await remote.counter().add(5);
  expectType<Equal<typeof chained, number>>(true);

  // @ts-expect-error add takes numbers
  remote.add("1", 2);
  // @ts-expect-error there is no such member
  remote.nothing();
}

// Lifetimes: a remote is Disposable and AsyncDisposable, so `using` closes it.
async function lifetimes() {
  {
    using scoped = wrap<Api>(port1);
    await scoped.add(1, 1);
  }
  {
    await using scoped = wrap<Api>(port1);
    await scoped.add(1, 1);
  }
  const reason: Error = await closed(remote);
  const yes: boolean = isRemote(remote);
  void [reason, yes];
}

// Attenuation: a narrowed, revocable port for a third party.
async function attenuate() {
  const controller = new AbortController();
  const narrowed: MessagePort = await port(remote, { only: ["math.double"], signal: controller.signal });
  const third = wrap<Pick<Api, "math">>(narrowed);
  const n: number = await third.math.double(2);
  controller.abort();
  void n;
}

// Errors: pending calls reject with LinkClosedError when the link goes.
async function errors() {
  try { await remote.add(1, 2); } catch (error) {
    if (error instanceof LinkClosedError) {
      const name: "LinkClosedError" = error.name;
      const message: string = error.message;
      void [name, message];
    }
  }
  const made = new LinkClosedError("gone", { cause: new Error("why") });
  expectType<Equal<typeof made.name, "LinkClosedError">>(true);
}

// connect(): expose and wrap on the one endpoint.
async function both() {
  const link = connect<{ hello(name: string): string }>({ ping: () => "pong" }, port1);
  const greeting: string = await link.remote.hello("you");
  void greeting;
}

// Marking values.
const sharedObject: Shared<{ x: number }> = share({ x: 1 });
const givenObject = give({ [Symbol.dispose]() {} });
const buffer: ArrayBuffer = transfer(new ArrayBuffer(8));
void [sharedObject, givenObject, buffer];

// Windows: offer() needs an exact origin; accept() returns a function that stops listening.
declare const frame: Window;
const offered: MessagePort = offer(frame, "https://example.com", { app: "demo" });
const stop: () => void = accept(["https://example.com"], (incoming, from) => {
  const origin: string = from.origin;
  void [incoming, origin, from.hello];
});
stop();
void [offered, calls, lifetimes, attenuate, errors, both];
