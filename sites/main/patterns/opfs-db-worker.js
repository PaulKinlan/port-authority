// Dedicated DB Worker for the multi-tab OPFS leader pattern.
// Only the tab holding the leader Web Lock spawns this worker, because
// FileSystemSyncAccessHandle only works in a Dedicated Worker and only one
// handle can hold the exclusive write lock on a file at a time.

let runId = "";
let leaderName = "Leader";
let backend = "OPFS SyncAccessHandle";
let syncHandle = null;
let idb = null;
let coordPort = null;
let rows = [];
let writeChain = Promise.resolve();
const clients = new Map(); // tabId -> MessagePort
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function openIdb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open("pa-opfs-fallback", 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains("runs")) req.result.createObjectStore("runs");
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("IndexedDB open failed"));
  });
}

function idbGet(db, key) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction("runs", "readonly");
    const req = tx.objectStore("runs").get(key);
    req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
    req.onerror = () => reject(req.error);
  });
}

function idbPut(db, key, value) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction("runs", "readwrite");
    tx.objectStore("runs").put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function openOpfsHandle(fileName) {
  if (!navigator.storage?.getDirectory) return null;
  const root = await navigator.storage.getDirectory();
  const fileHandle = await root.getFileHandle(fileName, { create: true });
  if (typeof fileHandle.createSyncAccessHandle !== "function") return null;
  for (let attempt = 0; attempt < 25; attempt++) {
    try {
      return await fileHandle.createSyncAccessHandle();
    } catch (err) {
      // Right after a previous leader tab closes, the browser can take a few
      // milliseconds to release the OS lock held by its terminating worker.
      const transient = err?.name === "NoModificationAllowedError" || err?.name === "InvalidStateError";
      if (transient && attempt < 24) {
        await new Promise((r) => setTimeout(r, 40));
        continue;
      }
      return null;
    }
  }
  return null;
}

function readRowsFromSyncHandle(handle) {
  const size = handle.getSize();
  if (!size) return [];
  const buf = new Uint8Array(size);
  handle.read(buf, { at: 0 });
  const loaded = [];
  for (const line of decoder.decode(buf).split("\n")) {
    if (!line.trim()) continue;
    try { loaded.push(JSON.parse(line)); } catch {}
  }
  return loaded;
}

async function openStorage(run) {
  runId = run;
  rows = [];
  try {
    syncHandle = await openOpfsHandle(`pa-opfs-${run}.wal`);
  } catch {
    syncHandle = null;
  }
  if (syncHandle) {
    backend = "OPFS SyncAccessHandle";
    rows = readRowsFromSyncHandle(syncHandle);
    return;
  }
  try {
    idb = await openIdb();
    backend = "IndexedDB fallback";
    rows = await idbGet(idb, runId);
    return;
  } catch {
    idb = null;
    backend = "memory fallback";
  }
}

function appendRow(from, text, reqId, replyPort) {
  writeChain = writeChain.then(async () => {
    const row = {
      id: rows.length + 1,
      from: String(from || "Tab"),
      text: String(text || ""),
    };
    rows.push(row);
    if (syncHandle) {
      const bytes = encoder.encode(JSON.stringify(row) + "\n");
      syncHandle.write(bytes, { at: syncHandle.getSize() });
      syncHandle.flush();
    } else if (idb) {
      await idbPut(idb, runId, rows);
    }
    const snapshot = rows.slice();
    self.postMessage({ type: "committed", row, rows: snapshot, rowCount: snapshot.length, backend, reqId });
    if (replyPort) {
      replyPort.postMessage({ type: "ack", reqId, row, rows: snapshot, rowCount: snapshot.length, backend });
    }
    for (const clientPort of clients.values()) {
      clientPort.postMessage({ type: "sync", row, rows: snapshot, rowCount: snapshot.length, backend, leaderName });
    }
  });
  return writeChain;
}

function mintClientPort(forTabId, forName) {
  const ch = new MessageChannel();
  clients.get(forTabId)?.close();
  clients.set(forTabId, ch.port1);
  ch.port1.onmessage = ({ data }) => {
    if (!data) return;
    if (data.type === "write") {
      appendRow(data.from || forName, data.text, data.reqId, ch.port1);
    } else if (data.type === "list") {
      ch.port1.postMessage({ type: "sync", rows: rows.slice(), rowCount: rows.length, backend, leaderName });
    }
  };
  ch.port1.postMessage({ type: "sync", rows: rows.slice(), rowCount: rows.length, backend, leaderName });
  coordPort?.postMessage({ type: "minted", forTabId, forName, backend, rowCount: rows.length }, [ch.port2]);
}

function shutdown() {
  for (const port of clients.values()) { try { port.close(); } catch {} }
  clients.clear();
  try { coordPort?.close(); } catch {}
  coordPort = null;
  try { syncHandle?.close(); } catch {}
  syncHandle = null;
  try { idb?.close(); } catch {}
  idb = null;
}

self.onmessage = async ({ data, ports }) => {
  if (!data) return;
  if (data.type === "open") {
    leaderName = data.leaderName || "Leader";
    await openStorage(data.run || "default");
    self.postMessage({ type: "opened", backend, rows: rows.slice(), rowCount: rows.length });
  } else if (data.type === "attach-coord" && ports[0]) {
    coordPort?.close();
    coordPort = ports[0];
    coordPort.onmessage = ({ data: msg }) => {
      if (!msg) return;
      if (msg.type === "mint") mintClientPort(msg.forTabId, msg.forName);
      else if (msg.type === "drop-client") {
        clients.get(msg.tabId)?.close();
        clients.delete(msg.tabId);
      }
    };
  } else if (data.type === "write") {
    appendRow(data.from || leaderName, data.text, data.reqId, null);
  } else if (data.type === "close") {
    shutdown();
    self.close();
  }
};
