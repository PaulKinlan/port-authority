// The router's home page: accounts, and the sites that were allowed.

import { sites } from "/_sites.js";
import { PROVIDERS, generate } from "/providers.js";
import { priceOf, formatUsd, formatRate, formatTokens, formatUpdated, PRICING_SOURCE, PRICING_UPDATED } from "/pricing.js";
import { openCaller } from "/caller.js";
import { askOver } from "/line.js";
import { accounts, removeAccount, secretOf, allowed, sighting, setPausedNote, stopped, forgetNote } from "/store.js";
import { all as keptHere, change as changeHere, remove as deleteHere, stateOf } from "/grants.js";
import { accountForm } from "/account-form.js";
import "/keep.js";
const $ = (id) => document.getElementById(id);
const esc = (text) => String(text).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
$("main-link").href = sites.main + "/ai-router/";
$("main-link-inline").href = sites.main + "/ai-router/";
$("pa-link").href = sites.main + "/";
$("about-pa-link").href = sites.main + "/";
$("explainer-link").href = sites.main + "/ai-router/";
$("limits-link").href = sites.main + "/ai-router/security/#limits";
$("try").innerHTML = [
  [sites.main + "/chat/", "Chat", "A chat app that keeps your conversations in your browser and uses your accounts."],
  [sites.main + "/pi/", "Pi agent harness", "A client-side coding agent built on @mariozechner/pi-agent-core that reads, edits, and runs code in your browser using your router."],
  [sites.florist + "/card/", "Stem and Petal", "A florist that writes the card for a bouquet."],
  [sites.library + "/digest/", "Harbour Street Library", "A library that hands its port to a worker, and lends a 3-request port."],
  [sites.main + "/ai-router/", "Port Authority", "How the router works, with a box to try it in."],
].map(([href, name, what]) => `<li><span><a href="${esc(href)}"><strong>${esc(name)}</strong></a><br><span class="small muted">${esc(what)}</span></span></li>`).join("");

// ---- accounts
// The form that adds an account is shared with the router window.
accountForm($("form"), () => { $("add").open = false; drawAccounts(); });
// The router window sends people here to add an account, with the form already open.
if (location.hash === "#add") { $("add").open = true; $("label").focus(); }

function drawAccounts() {
  const all = accounts();
  $("accounts").innerHTML = all.length ? all.map((a) => `<li data-id="${esc(a.id)}">
    <span><strong>${esc(a.label)}</strong><br><span class="small muted">${esc(PROVIDERS[a.provider].name)} · ${esc(a.models.join(", "))} ${a.ends ? " · key ends " + esc(a.ends) : ""}</span><br><span class="small" data-result></span></span>
    <span class="actions"><button class="tiny quiet" data-test>Test</button><button class="tiny quiet" data-remove>Remove</button></span></li>`).join("")
    : `<li class="muted">None yet. A site can only use an account you add here.</li>`;
}
drawAccounts();
$("accounts").onclick = async (event) => {
  const row = event.target.closest("li[data-id]");
  if (!row) return;
  const account = accounts().find((a) => a.id === row.dataset.id);
  if (!account) return;
  if (event.target.matches("[data-remove]")) {
    // Removing an account here does not reach a site that was already allowed to use it.
    // That site keeps an encrypted copy of the key until its grant runs out or is stopped.
    const using = allowed().filter((a) => !a.stopped && !a.gone && Date.now() < a.expires && a.label === account.label && a.provider === account.provider);
    const warning = using.length ? ` ${using.length === 1 ? "One site you allowed" : using.length + " sites you allowed"} may still be using it: ${using.map((a) => a.site.replace(/^https?:\/\//, "")).join(", ")}. Removing it here does not stop them. They stop when their limit runs out, or when you stop them from the site, or when you cancel the key at the provider.` : "";
    if (!confirm(`Remove "${account.label}" from this browser?${warning}`)) return;
    await removeAccount(account.id);
    drawAccounts();
    return;
  }
  if (event.target.matches("[data-test]")) {
    const btn = event.target;
    if (btn.disabled) return;
    btn.disabled = true;
    btn.textContent = "Testing...";
    const out = row.querySelector("[data-result]");
    out.textContent = "Asking " + account.models[0] + " to say hello...";
    try {
      let text = "";
      const model = account.models[0];
      const ask = { messages: [{ role: "user", content: "Say hello in five words or fewer." }], maxTokens: 30 };
      // This page cannot reach a provider. The call is made by the page that may
      // connect to this account's provider and to nowhere else.
      const opened = PROVIDERS[account.provider].kind ? await openCaller(account.provider) : null;
      try {
        // The key goes to the caller as it is kept: encrypted, with the key that opens it. This page does not open it.
        const secret = opened ? await secretOf(account.id) : null;
        const how = !secret ? {} : secret.plain ? { key: secret.plain } : { sealed: secret.sealed, opens: secret.key };
        const pieces = opened ? askOver(opened.port, { account: { provider: account.provider, model, ...how }, ask }) : generate({ ...account, model }, ask);
        for await (const piece of pieces) { text += piece; out.textContent = "It answered: " + text; }
      } finally { if (opened) opened.close(); }
    } catch (error) {
      out.innerHTML = `<span class="error">${esc(error.message)}</span>`;
    } finally {
      if (btn.isConnected) {
        btn.disabled = false;
        btn.textContent = "Test";
      }
    }
  }
};

// ---- sites you have allowed
// There is no server, so this page has no list of grants to ask for. It shows
// the note the router window made each time you allowed a site (store.js).
// A grant kept inside a site cannot be read or stopped from here. A grant for
// a site that uses the router window is kept at this address, so this page can
// read it and stop it.
const day = (ms) => new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short" });
const plural = (n, word) => `${n} ${n === 1 ? word : word + "s"}`;
const meterHtml = (value, max, label) => (max > 0
  ? `<meter min="0" max="${max}" low="${max * 0.7}" high="${max * 0.9}" optimum="0" value="${Math.min(max, value)}" aria-label="${esc(label)}"></meter>`
  : "");

async function manageFrameSite(site, pagePath, action) {
  let targetUrl;
  try { targetUrl = new URL(pagePath || "/", site); } catch { targetUrl = new URL(site); }
  if (targetUrl.origin !== site) targetUrl = new URL(site);
  const w = 480, h = 560;
  const features = `popup,width=${w},height=${h},left=${Math.max(0, screenX + (outerWidth - w) / 2)},top=${Math.max(0, screenY + (outerHeight - h) / 2)}`;
  const win = window.open(targetUrl.href, "ai-router-manage", features);
  if (!win) throw new Error(`Your browser blocked the helper window. Allow popups for ${location.host}, or open ${targetUrl.host} directly.`);

  const ports = [];
  const cleanup = () => {
    for (const p of ports) { try { p.close(); } catch { /* closed */ } }
    try { if (!win.closed) win.close(); } catch { /* cross-origin */ }
  };

  try {
    const found = await new Promise((resolve, reject) => {
      let settled = false;
      const done = (fn, val) => {
        if (settled) return;
        settled = true;
        clearInterval(probeTimer);
        clearTimeout(timeout);
        fn(val);
      };
      const probe = () => {
        try {
          if (win.closed) return done(reject, new Error("The helper window closed before connecting to the site's router frame."));
          const count = win.length;
          for (let i = 0; i < count; i++) {
            const line = new MessageChannel();
            ports.push(line.port1);
            line.port1.onmessage = (event) => {
              const d = event.data;
              if (d && d.t === "site" && d.site === site) {
                done(resolve, { port: line.port1, ...d });
              }
            };
            try { win[i].postMessage({ router: "picker" }, location.origin, [line.port2]); } catch { /* not router frame */ }
          }
        } catch { /* window still navigating */ }
      };
      const probeTimer = setInterval(probe, 250);
      const timeout = setTimeout(() => {
        done(reject, new Error(`Could not find an active router frame at ${targetUrl.href}. Open the page where you granted access and use its model picker to manage it.`));
      }, 6500);
      probe();
    });

    if (action === "sync") {
      sighting(site, found.current, found.pagePath);
    } else if (action === "pause" || action === "resume") {
      const paused = action === "pause";
      const updated = await new Promise((resolve) => {
        const timer = setTimeout(() => resolve(null), 3500);
        found.port.onmessage = (event) => {
          if (event.data && event.data.t === "paused") { clearTimeout(timer); resolve(event.data.current || null); }
        };
        found.port.postMessage({ t: "pause", paused });
      });
      if (updated) sighting(site, updated, found.pagePath);
      setPausedNote(site, paused);
    } else if (action === "stop") {
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 3500);
        found.port.onmessage = (event) => { if (event.data && event.data.t === "stopped") { clearTimeout(timer); resolve(); } };
        found.port.postMessage({ t: "stop" });
      });
      stopped(site);
    }
  } finally {
    cleanup();
  }
}

let lastKey = null;
async function drawGrants(force = false) {
  let here = [];
  try { here = await keptHere(); } catch { /* this browser gives the page no storage */ }
  const live = new Map(here.map((g) => [g.id, g]));
  const notes = allowed().sort((a, b) => b.made - a.made);
  const key = JSON.stringify([notes, here.map((g) => [g.id, g.used, g.tokensIn, g.tokensOut, g.spent, g.paused, g.costSource])]);
  if (!force && key === lastKey) return;
  lastKey = key;
  const now = Date.now();

  let totalSpent = 0, totalRequests = 0, totalTokens = 0, activeCount = 0, pausedCount = 0;
  for (const a of notes) {
    const kept = live.get(a.id);
    const kState = kept ? stateOf(kept, now) : null;
    const isStopped = !!a.stopped;
    const isActive = !isStopped && (kState ? kState === "active" : (!a.gone && !a.capReached && now <= a.expires && !a.paused));
    const isPaused = !isStopped && (kState ? kState === "paused" : (!a.gone && !a.capReached && now <= a.expires && !!a.paused));
    if (isActive) activeCount++;
    if (isPaused) pausedCount++;
    totalSpent += kept ? (kept.spent || 0) : (a.spent || 0);
    totalRequests += kept ? kept.used : (a.used || 0);
    totalTokens += kept ? ((kept.tokensIn || 0) + (kept.tokensOut || 0)) : ((a.tokensIn || 0) + (a.tokensOut || 0));
  }
  const updated = formatUpdated(PRICING_UPDATED);
  $("grants-summary").innerHTML = notes.length
    ? `<span><strong>${esc(formatUsd(totalSpent))}</strong> tracked spend</span>` +
      `<span><strong>${activeCount}</strong> active${pausedCount ? `, <strong>${pausedCount}</strong> paused` : ""}</span>` +
      `<span><strong>${totalRequests}</strong> ${totalRequests === 1 ? "request" : "requests"} · <strong>${esc(formatTokens(totalTokens))}</strong> tokens</span>` +
      `<span class="muted">Rates: ${esc(PRICING_SOURCE)}${updated ? " (" + esc(updated) + ")" : ""}</span>`
    : `<span class="muted">Catalog pricing loaded from ${esc(PRICING_SOURCE)}${updated ? " (" + esc(updated) + ")" : ""}.</span>`;

  $("grants").innerHTML = notes.length ? notes.map((a) => {
    const kept = live.get(a.id);     // kept at this address: the numbers are exact, and controls apply in place
    const kState = kept ? stateOf(kept, now) : null;
    const state = a.stopped ? "Stopped"
      : kState ? ({ active: "Allowed", paused: "Paused", expired: "Expired", "used up": "Used up", budget: "Cap reached" })[kState]
      : a.capReached ? "Cap reached"
      : a.gone ? "Ended"
      : now > a.expires ? "Expired"
      : a.paused ? "Paused"
      : "Allowed";
    const on = state === "Allowed";
    const paused = state === "Paused";
    const controllable = on || paused;
    const tagClass = paused ? "paused" : state === "Cap reached" ? "capped" : on ? "active" : "off";

    const spent = kept ? (kept.spent || 0) : (a.spent || 0);
    const budget = kept ? kept.budget : a.budget;
    const cacheRead = kept ? (kept.cacheRead || 0) : (a.cacheRead || 0);
    const costSource = kept ? kept.costSource : a.costSource;
    const tokensIn = kept ? (kept.tokensIn || 0) : (a.tokensIn || 0);
    const tokensOut = kept ? (kept.tokensOut || 0) : (a.tokensOut || 0);

    const used = kept ? `${kept.used} of ${plural(kept.requests, "request")} used${tokensIn + tokensOut ? `, ${tokensIn} tokens in and ${tokensOut} out` : ""}`
      : `up to ${plural(a.requests, "request")}. ${a.used} used when you last opened the router window from this site, on ${day(a.seen)}${tokensIn + tokensOut ? ` (${tokensIn} in, ${tokensOut} out)` : ""}`;
    const rate = priceOf(a.provider, a.model);
    const rateHint = rate ? ` · ${rate.free ? "free" : formatRate(rate)}` : "";
    const spendLine = budget > 0
      ? `${formatUsd(spent)} of ${formatUsd(budget)} spend cap${costSource === "provider" ? " (exact)" : costSource === "catalog" ? " (est.)" : ""}${cacheRead > 0 ? ` · ${formatTokens(cacheRead)} cached` : ""}`
      : `${formatUsd(spent)} spent${budget == null ? " (no cap)" : ""}${cacheRead > 0 ? ` · ${formatTokens(cacheRead)} cached` : ""}`;
    const meters = budget > 0 || kept
      ? `<span class="usage-meters">${budget > 0 ? meterHtml(spent, budget, "Spend cap usage") : ""}${kept ? meterHtml(kept.used, kept.requests, "Request quota usage") : ""}</span>`
      : "";
    const where = kept ? "Kept at this address, because this site uses the router window."
      : controllable ? "Kept inside that site. Refresh, pause, or remove via a brief window." : "";

    let buttons = "";
    if (controllable && kept) {
      buttons = `<button type="button" class="tiny quiet" data-pause>${paused ? "Resume" : "Pause"}</button><button type="button" class="tiny quiet" data-revoke>Stop</button>`;
    } else if (controllable) {
      buttons = `<button type="button" class="tiny quiet" data-frame-act="sync">Refresh</button><button type="button" class="tiny quiet" data-frame-act="${paused ? "resume" : "pause"}">${paused ? "Resume" : "Pause"}</button><button type="button" class="tiny quiet" data-frame-act="stop">Remove</button>`;
    } else {
      buttons = `<button type="button" class="tiny quiet" data-dismiss>Dismiss</button>`;
    }

    return `<li data-id="${esc(a.id)}" data-site="${esc(a.site)}" data-path="${esc(a.pagePath || "/")}">
      <span class="grant-info"><strong><a href="${esc(a.site)}${esc(a.pagePath && a.pagePath !== "/" ? a.pagePath : "")}">${esc(a.site.replace(/^https?:\/\//, ""))}</a></strong><br>
      <span class="small muted"><span class="model-name">${esc(a.model)}</span>, from ${esc(a.label)}${esc(rateHint)}</span><br>
      <span class="small"><strong>${esc(spendLine)}</strong> · <span class="muted">${esc(used)} · ${controllable ? "until " + day(a.expires) : "allowed " + day(a.made)}</span></span>${meters}${where ? `<span class="small muted">${where}</span>` : ""}</span>
      <span class="actions"><span class="tag ${tagClass}">${state}</span>${buttons}</span></li>`;
  }).join("") : `<li class="muted">No site has asked yet. Try one of the sites below.</li>`;
}

$("grants").onclick = async (event) => {
  const row = event.target.closest("li[data-id]");
  if (!row) return;
  const btn = event.target.closest("button");
  if (!btn || btn.disabled) return;
  $("grants-error").hidden = true;

  if (btn.matches("[data-dismiss]")) {
    forgetNote(row.dataset.id);
    await drawGrants(true);
    return;
  }

  if (btn.matches("[data-pause]")) {
    const wasLabel = btn.textContent;
    btn.disabled = true;
    btn.textContent = "Updating...";
    try {
      const res = await changeHere(row.dataset.site, (kept) => {
        if (!kept) return { out: null };
        kept.paused = !kept.paused;
        return { put: kept, out: { paused: kept.paused } };
      });
      if (res) {
        setPausedNote(row.dataset.site, res.paused);
        try { const tell = new BroadcastChannel("router.grant:" + row.dataset.site); tell.postMessage("changed"); tell.close(); } catch { /* ignore */ }
      }
      await drawGrants(true);
    } catch (error) {
      $("grants-error").textContent = "Could not update that site: " + error.message;
      $("grants-error").hidden = false;
      if (btn.isConnected) { btn.disabled = false; btn.textContent = wasLabel; }
    }
    return;
  }

  if (btn.matches("[data-revoke]")) {
    btn.disabled = true;
    btn.textContent = "Stopping...";
    try {
      await deleteHere(row.dataset.site);    // the grant and the key that opens your API key are deleted. The open window notices at the site's next request
      stopped(row.dataset.site);
      try { const tell = new BroadcastChannel("router.grant:" + row.dataset.site); tell.postMessage("changed"); tell.close(); } catch { /* the window finds out at the next request */ }
      await drawGrants(true);
    } catch (error) {
      $("grants-error").textContent = "Could not stop that site: " + error.message;
      $("grants-error").hidden = false;
      if (btn.isConnected) { btn.disabled = false; btn.textContent = "Stop"; }
    }
    return;
  }

  const frameAct = btn.dataset.frameAct;
  if (frameAct) {
    const wasLabel = btn.textContent;
    btn.disabled = true;
    btn.textContent = frameAct === "stop" ? "Removing..." : frameAct === "sync" ? "Syncing..." : "Updating...";
    try {
      await manageFrameSite(row.dataset.site, row.dataset.path, frameAct);
      await drawGrants(true);
    } catch (error) {
      $("grants-error").textContent = error.message;
      $("grants-error").hidden = false;
      if (btn.isConnected) { btn.disabled = false; btn.textContent = wasLabel; }
    }
  }
};
drawGrants(true);
addEventListener("focus", () => drawGrants());
addEventListener("storage", () => drawGrants());
setInterval(() => { if (!document.hidden) drawGrants(); }, 3000);
