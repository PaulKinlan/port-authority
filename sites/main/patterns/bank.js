// A port bank. Ports cannot be written to IndexedDB, sessionStorage or the
// history state, because they cannot be cloned. But they can be handed to a
// SharedWorker, which outlives any one page of its origin. Deposit a port
// under a key before the page goes away, withdraw it when the page is back.
const TTL = 10000;
const vault = new Map();    // key -> { port, timer }
const waiting = new Map();
const drop = (key) => {
  const held = vault.get(key);
  if (!held) return;
  clearTimeout(held.timer);
  held.port.close();
  vault.delete(key);
};
onconnect = (event) => {
  const port = event.ports[0];
  port.onmessage = ({ data, ports }) => {
    if (!data) return;
    if (data.drop) { drop(data.drop); return; }
    if (data.deposit && ports[0]) {
      const collect = waiting.get(data.deposit);
      if (collect) { waiting.delete(data.deposit); collect(ports[0]); }
      else {
        drop(data.deposit);
        const kept = ports[0];
        const timer = setTimeout(() => drop(data.deposit), TTL);
        vault.set(data.deposit, { port: kept, timer });
      }
    }
    if (data.withdraw) {
      const give = (kept) => port.postMessage({ withdrawn: data.withdraw, found: !!kept }, kept ? [kept] : []);
      const held = vault.get(data.withdraw);
      if (held) {
        clearTimeout(held.timer);
        vault.delete(data.withdraw);
        return give(held.port);
      }
      // The deposit from the page that just unloaded can arrive a moment
      // after the new page asks. Wait briefly before saying there is nothing.
      const timer = setTimeout(() => { waiting.delete(data.withdraw); give(null); }, 400);
      waiting.set(data.withdraw, (late) => { clearTimeout(timer); give(late); });
    }
  };
};
