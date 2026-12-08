// Shared runtime controller for all /missing/ pages. Only runs the probes,
// demos, or census UI present on the current page.
import { runAll, show, PROBES, otherHost } from "/missing/probes.js";
import { mount as mountEffects } from "/missing/effects-demo.js";
import { mountAll as mountMissingDemos } from "/missing/demos.js";
import { mount as mountStage } from "/patterns/demos.js";
import { all } from "/patterns/all.js";
import { built } from "/patterns/built.js";
import { bites } from "/patterns/bites.js";

const esc = (t) => String(t ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

for (const el of document.querySelectorAll("[data-host]")) el.textContent = otherHost;

const effectsEl = document.getElementById("effects-demo");
if (effectsEl) mountEffects(effectsEl);

if (document.querySelector("[data-missing-demo]")) mountMissingDemos();

const othersTable = document.getElementById("others-table");
const othersDetail = document.getElementById("others-detail");
if (othersTable && othersDetail) {
  let activeOthersBtn = null;
  othersTable.addEventListener("click", (event) => {
    const btn = event.target.closest(".probe-detail-btn");
    if (!btn) return;
    const td = btn.closest("td[data-probe]");
    const tr = btn.closest("tr");
    const typeName = tr?.querySelector("th")?.textContent?.trim() || "Check";
    const same = activeOthersBtn === btn;
    if (activeOthersBtn) activeOthersBtn.setAttribute("aria-expanded", "false");
    if (same) {
      activeOthersBtn = null;
      othersDetail.hidden = true;
      return;
    }
    activeOthersBtn = btn;
    btn.setAttribute("aria-expanded", "true");
    othersDetail.hidden = false;
    othersDetail.innerHTML = `<strong>${esc(typeName)}:</strong> ${esc(td?.dataset.detail || td?.title || "No details available.")}`;
  });
}

// Lazily mount collapsed pattern/bite demos inside details.live when opened.
const findDemo = (id) =>
  all.find((d) => d.id === id) ||
  built.find((d) => d.id === id) ||
  bites.find((d) => d.id === id);

for (const card of document.querySelectorAll('details.live[id^="live-"]')) {
  const demo = findDemo(card.id.slice(5));
  if (!demo) continue;
  const el = card.querySelector(".demo");
  const boot = () => {
    if (!card.open || card.dataset.mounted || !el) return;
    card.dataset.mounted = "1";
    mountStage(el, demo, undefined, { autoplay: false });
  };
  card.addEventListener("toggle", boot);
  if (card.open) boot();
}

const censusTable = document.getElementById("census-table");
const censusDetail = document.getElementById("census-detail");
const runCensusBtn = document.getElementById("run-census");
if (censusTable && censusDetail && runCensusBtn) {
  let activeCensusBtn = null;
  censusTable.addEventListener("click", (event) => {
    const btn = event.target.closest(".cell-btn");
    if (!btn) return;
    const same = activeCensusBtn === btn;
    if (activeCensusBtn) activeCensusBtn.setAttribute("aria-expanded", "false");
    if (same) {
      activeCensusBtn = null;
      censusDetail.hidden = true;
      return;
    }
    activeCensusBtn = btn;
    btn.setAttribute("aria-expanded", "true");
    censusDetail.hidden = false;
    censusDetail.innerHTML = `<strong>${esc(btn.dataset.kind)} (${esc(btn.dataset.col)}):</strong> ${esc(btn.dataset.detail)}`;
  });

  runCensusBtn.addEventListener("click", async (event) => {
    const btn = event.target;
    btn.disabled = true;
    const table = censusTable, body = table.tBodies[0], note = document.getElementById("census-note");
    body.innerHTML = "";
    delete table.dataset.done;
    censusDetail.hidden = true;
    activeCensusBtn = null;
    note.textContent = "Connecting to the cross-origin frame…";
    let frame, port1;
    try {
      const { runCensus, TYPES } = await import("/missing/census.js");
      const { sites } = await import("/_sites.js");
      frame = Object.assign(document.createElement("iframe"), { hidden: true });
      const ready = new Promise((resolve, reject) => {
        const timer = setTimeout(() => { removeEventListener("message", on); reject(new Error("the cross-origin frame did not respond in time")); }, 8000);
        function on(e) {
          if (e.source === frame.contentWindow && e.data?.missing === "ready") {
            clearTimeout(timer); removeEventListener("message", on); resolve();
          }
        }
        addEventListener("message", on);
      });
      frame.src = sites.florist + "/missing-peer.html?role=census";
      document.body.append(frame);
      await ready;

      const ch = new MessageChannel();
      port1 = ch.port1;
      const hello = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("the cross-origin frame did not answer on its port")), 6000);
        port1.onmessage = () => { clearTimeout(timer); resolve(); };
      });
      frame.contentWindow.postMessage({ missing: true }, sites.florist, [ch.port2]);
      await hello;

      table.hidden = false;
      const peer = {
        post: (message, transfer) => new Promise((resolve) => {
          const timer = setTimeout(() => resolve(null), 2000);
          port1.onmessage = (e) => { clearTimeout(timer); resolve(e.data); };
          try { port1.postMessage(message, transfer); } catch (err) { clearTimeout(timer); resolve({ threw: err.name }); }
        }),
      };
      const cell = (c, kind, col) => !c
        ? "<td></td>"
        : c.ok === true
          ? `<td class="yes">Yes</td>`
          : c.ok === "lossy"
            ? `<td class="no">Yes, but ${esc(c.note)}</td>`
            : `<td class="no" title="${esc(c.note)}"><button type="button" class="cell-btn" aria-expanded="false" data-kind="${esc(kind)}" data-col="${esc(col)}" data-detail="${esc(c.note)}" aria-label="No: ${esc(c.note)}">No</button></td>`;
      let group = "", n = 0;
      const NAMES = { Messaging: "Messaging and plain objects", Memory: "Bytes and memory", Streams: "Streams", Network: "Network", Media: "Pictures, video and sound", Grants: "Keys, files and other grants" };
      await runCensus(peer, (row) => {
        if (row.group !== group) { group = row.group; body.insertAdjacentHTML("beforeend", `<tr class="group"><th colspan="4" scope="colgroup">${esc(NAMES[group] || group)}</th></tr>`); }
        body.insertAdjacentHTML("beforeend", row.made
          ? `<tr><th scope="row">${esc(row.name)}</th>${cell(row.copy, row.name, "Copied")}${cell(row.move, row.name, "Moved")}${cell(row.other, row.name, "To another origin")}</tr>`
          : `<tr><th scope="row">${esc(row.name)}</th><td colspan="3" class="muted">This browser could not make one (${esc(row.note)}).</td></tr>`);
        note.textContent = `${++n} of ${TYPES.length} tried. Select any "No" to see why.`;
      });
      table.dataset.done = "1";
      btn.textContent = "Run them all again";
    } catch (err) {
      note.textContent = `Could not run the full table (${err.message || err}). Try again.`;
    } finally {
      try { port1?.close(); } catch {}
      frame?.remove();
      btn.disabled = false;
    }
  });
}

const tally = document.getElementById("tally");
const hasProbes = document.querySelector("[data-probe]:not([data-manual])");
const count = () => {
  if (!tally) return;
  const seen = new Map();
  for (const el of document.querySelectorAll("[data-probe][data-state]")) seen.set(el.dataset.probe, el.dataset.state);
  const states = [...seen.values()];
  const n = (s) => states.filter((x) => x === s).length;
  tally.textContent = `This page ran ${states.length} checks in your browser. ${n("gap")} found the gap described. ${n("works")} found that your browser already does it. ${n("unknown") ? n("unknown") + " could not be run here." : ""}`;
};
if (hasProbes) {
  runAll(document, (done, total) => {
    if (tally) tally.textContent = `Running checks in your browser (${done} of ${total})…`;
  }).then(count, (err) => { if (tally) tally.textContent = "The checks could not run: " + err.message; });
}

const runCanvas = document.getElementById("run-canvas");
if (runCanvas) {
  runCanvas.addEventListener("click", async (event) => {
    event.target.disabled = true;
    const out = document.querySelector('[data-probe="canvas-other"]');
    out.hidden = false;
    show(out, await PROBES["canvas-other"]().catch((err) => ({ gap: null, text: "The check could not run: " + err.message })));
    count();
  });
}
