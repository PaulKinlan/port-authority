// SharedWorker coordinator for the multi-tab OPFS leader pattern.
// It never touches OPFS and never relays database writes. Its only job is to
// track the current leader's control port and ask the leader's Dedicated DB
// Worker to mint a direct MessagePort for every follower tab.

const rooms = new Map();

function getRoom(run) {
  let room = rooms.get(run);
  if (!room) {
    room = {
      run,
      leaderTabId: null,
      leaderName: null,
      backend: null,
      dbControlPort: null,
      elections: 0,
      handoffs: 0,
      clients: new Map(),   // tabId -> { tabId, name, port }
      observers: new Set(), // stage observer ports
    };
    rooms.set(run, room);
  }
  return room;
}

function broadcast(room, event = "") {
  const payload = {
    type: "state",
    run: room.run,
    leaderTabId: room.leaderTabId,
    leaderName: room.leaderName,
    backend: room.backend,
    elections: room.elections,
    handoffs: room.handoffs,
    tabs: [...room.clients.values()].map((c) => c.name),
    event,
  };
  for (const obs of room.observers) {
    try { obs.postMessage(payload); } catch {}
  }
}

function requestMint(room, client) {
  if (!room.dbControlPort || !client || client.tabId === room.leaderTabId) return;
  try {
    room.dbControlPort.postMessage({ type: "mint", forTabId: client.tabId, forName: client.name });
  } catch {}
}

function dropClient(room, tabId) {
  const client = room.clients.get(tabId);
  if (!client) return;
  room.clients.delete(tabId);
  if (room.leaderTabId === tabId) {
    room.leaderTabId = null;
    room.leaderName = null;
    try { room.dbControlPort?.close(); } catch {}
    room.dbControlPort = null;
    broadcast(room, `${client.name} closed — lock dropped, electing new leader`);
  } else {
    try { room.dbControlPort?.postMessage({ type: "drop-client", tabId }); } catch {}
    broadcast(room, `${client.name} disconnected`);
  }
}

function disposeRoom(run) {
  const room = rooms.get(run);
  if (!room) return;
  try { room.dbControlPort?.close(); } catch {}
  for (const obs of room.observers) { try { obs.close(); } catch {} }
  room.observers.clear();
  room.clients.clear();
  rooms.delete(run);
}

onconnect = (event) => {
  const port = event.ports[0];
  port.onmessage = ({ data, ports }) => {
    if (!data || !data.run) return;
    if (data.type === "dispose") {
      disposeRoom(data.run);
      return;
    }
    const room = getRoom(data.run);

    if (data.type === "observe") {
      room.observers.add(port);
      broadcast(room);
      return;
    }
    if (data.type === "unobserve") {
      room.observers.delete(port);
      try { port.close(); } catch {}
      return;
    }
    if (data.type === "join") {
      const client = { tabId: data.tabId, name: data.name || data.tabId, port };
      room.clients.set(data.tabId, client);
      if (data.presenceLock && navigator.locks) {
        navigator.locks.request(data.presenceLock, () => dropClient(room, data.tabId));
      }
      broadcast(room, `${client.name} connected`);
      if (room.dbControlPort && room.leaderTabId !== client.tabId) {
        requestMint(room, client);
      }
      return;
    }
    if (data.type === "leave") {
      dropClient(room, data.tabId);
      return;
    }
    if (data.type === "announce-leader" && ports[0]) {
      try { room.dbControlPort?.close(); } catch {}
      room.leaderTabId = data.tabId;
      room.leaderName = data.name || data.tabId;
      room.backend = data.backend || "OPFS SyncAccessHandle";
      room.dbControlPort = ports[0];
      room.elections++;

      room.dbControlPort.onmessage = ({ data: msg, ports: mintedPorts }) => {
        if (!msg || msg.type !== "minted" || !mintedPorts[0]) return;
        const dbPort = mintedPorts[0];
        const target = room.clients.get(msg.forTabId);
        if (!target || msg.forTabId === room.leaderTabId) {
          try { dbPort.close(); } catch {}
          return;
        }
        room.handoffs++;
        target.port.postMessage({
          type: "db-port",
          leaderTabId: room.leaderTabId,
          leaderName: room.leaderName,
          backend: msg.backend || room.backend,
          rowCount: msg.rowCount ?? 0,
          failover: room.elections > 1,
        }, [dbPort]);
        broadcast(room, `handed ${target.name} a direct db port → ${room.leaderName}`);
      };

      const rows = data.rowCount ?? 0;
      broadcast(
        room,
        room.elections === 1
          ? `${room.leaderName} won Web Lock → leader (${room.backend})`
          : `failover: ${room.leaderName} won Web Lock (${rows} rows recovered from ${room.backend})`,
      );

      for (const client of room.clients.values()) {
        if (client.tabId !== room.leaderTabId) requestMint(room, client);
      }
    }
  };
};
