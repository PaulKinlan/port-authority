// Client-side Pi coding-agent harness powered by @mariozechner/pi-agent-core
// and Port Authority's MessagePort AI router.

import { sites } from "/_sites.js";
import { highlightCode } from "/highlight.js";
import { render as renderMarkdown } from "/chat/markdown.js";
import { createRouterStreamFn } from "/pi/router-stream.js";
import {
  STARTER_FILES,
  createOpfsWorkspace,
  createMemoryWorkspace,
  createDirectoryHandleWorkspace,
  normalizePath,
} from "/pi/workspace.js";
import { runInSandbox, buildPreviewSrcdoc } from "/pi/sandbox.js";
import { createPiTools, DEFAULT_SYSTEM_PROMPT } from "/pi/tools.js";

const PI_CORE_CDN = "https://esm.sh/@mariozechner/pi-agent-core@0.73.1";
const PI_AI_CDN = "https://esm.sh/@mariozechner/pi-ai@0.73.1";

const STARTER_PROMPTS = [
  "Run math.test.js with run_js, find the bug in math.js, fix it cleanly with edit, and re-run the tests.",
  "Inspect the workspace files and add a promo code box (code SAVE25 gives 25% off) to index.html and app.js, then test your helper in run_js.",
  "List every file in the workspace and add a new test file edge.test.js verifying error cases in applyDiscount.",
];

const HIGHLIGHTED = new Set(["js", "mjs", "jsx", "ts", "tsx", "json", "html", "css", "md", "sh", "bash"]);
const EXT_TO_LANG = { js: "js", mjs: "js", json: "json", html: "html", css: "css", md: "md", sh: "sh" };

const $ = (id) => document.getElementById(id);
const esc = (text) => String(text ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const markdown = (text) => renderMarkdown(text, { highlight: (code, lang) => (HIGHLIGHTED.has(lang) ? highlightCode(code, lang) : null) });
const formatUsd = (n) => {
  if (typeof n !== "number" || !Number.isFinite(n)) return "";
  const abs = Math.abs(n);
  if (abs === 0) return "$0.00";
  if (abs < 0.01) return "$" + abs.toFixed(4);
  if (abs < 1) return "$" + abs.toFixed(3).replace(/0$/, "");
  return "$" + abs.toFixed(2);
};

const EMBED_ROUTE = /^\/pi\/embed(?:\/|$)/.test(location.pathname);
const EMBEDDED = EMBED_ROUTE || window.self !== window.top;
const wanted = EMBEDDED ? "port" : (new URLSearchParams(location.search).get("via") || localStorage.getItem("pi.via") || "frame");

let ai = null;
let unreachable = null;
let unsubAi = null;
let hostOrigin = null;
let lentBudget = null;
let workspace = null;
let agent = null;
let sdkLoaded = false;
let sdkError = null;
let selectedFile = "math.js";
let editingFile = false;
let lastInspectorSig = "";
let pendingApproval = null;
const toolCards = new Map();
const queuedDisplay = [];
let agentRunning = false;

function hostLabel() {
  if (!hostOrigin) return "the parent page";
  try { return new URL(hostOrigin).host; } catch { return hostOrigin; }
}

function budgetText() {
  return lentBudget == null ? "" : ` up to ${lentBudget} ${lentBudget === 1 ? "request" : "requests"}`;
}

// ---------------------------------------------------------------- router wiring

function routerModelObject() {
  const name = ai?.ready ? ai.model.name : "router-unconnected";
  const provider = ai?.ready ? ai.model.provider : "port-authority";
  return {
    id: name,
    name,
    api: "openai-completions",
    provider,
    baseUrl: ai?.router || sites.router || "",
    reasoning: false,
    input: ["text", "image"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128000,
    maxTokens: 128000,
  };
}

async function connectRouter() {
  drawConnection();
  try {
    if (EMBEDDED) {
      const { fromPort } = await import(sites.router + "/router.js");
      window.addEventListener("message", (event) => {
        if (event.source !== parent || !event.data || event.data.t !== "ai-port" || !event.ports[0]) return;
        if (!/^https?:\/\//.test(event.origin)) return;
        unsubAi?.();
        hostOrigin = event.origin;
        lentBudget = Number(event.data.requests) > 0 ? Math.round(Number(event.data.requests)) : null;
        ai = fromPort(event.ports[0]);
        unsubAi = ai.onchange(() => {
          if (agent) agent.state.model = routerModelObject();
          drawConnection();
          drawStatus();
          if (!agentRunning && !(agent?.state?.messages?.length)) drawThread();
        });
        if (agent) agent.state.model = routerModelObject();
        notice("");
        drawConnection();
        drawStatus();
        if (!agentRunning && !(agent?.state?.messages?.length)) drawThread();
      });
      parent.postMessage({ t: "pa-embed-ready", app: "pi" }, "*");
    } else {
      const { connect } = await import(sites.router + "/router.js");
      ai = await connect(wanted === "window" ? { via: "window" } : {});
      ai.onchange(() => {
        if (agent) agent.state.model = routerModelObject();
        drawConnection();
        drawStatus();
      });
    }
  } catch (error) {
    unreachable = error;
  }
  if (agent) agent.state.model = routerModelObject();
  drawConnection();
  drawStatus();
}

function drawConnection() {
  const button = $("model"), jack = $("model-jack"), text = $("model-text");
  const ready = !!(ai && ai.ready);
  const paused = !!(ai && ai.paused);
  jack.classList.toggle("on", ready);
  button.classList.toggle("ask", (!!ai || EMBEDDED) && !ready);
  button.disabled = !ai && !unreachable && !EMBEDDED;
  if (ready) text.innerHTML = `<b>${esc(ai.model.name)}</b> <span class="from">${esc(ai.model.account)}</span>`;
  else if (paused) text.textContent = "Model paused";
  else if (EMBEDDED) text.textContent = unreachable ? "Router helper unreachable" : !ai ? "Waiting for lent port" : "Connect model above";
  else text.textContent = unreachable ? "Router out of reach" : !ai ? "Connecting" : ai.mode === "window" ? "Connect a model" : "Choose a model";

  const state = $("connection-state");
  if (unreachable) state.textContent = "Could not load the router script. Check your network connection and reload.";
  else if (!ai) state.textContent = EMBEDDED ? "Waiting for the parent page to transfer a bounded MessagePort from its AI router." : "Connecting to your router.";
  else if (paused) {
    state.textContent = EMBEDDED
      ? "Access is paused in your AI router. Resume it on llmchannel.dev or via the host bar."
      : "Access is paused in your AI router. Choose a model (or resume on llmchannel.dev) to continue.";
  } else if (ready) {
    const bits = [];
    if (ai.left != null) bits.push(`${ai.left} ${ai.left === 1 ? "request" : "requests"} left`);
    if (ai.budget != null) bits.push(`${formatUsd(ai.spent || 0)} of ${formatUsd(ai.budget)} spent`);
    else if ((ai.spent || 0) > 0) bits.push(`${formatUsd(ai.spent)} spent`);
    const left = bits.length ? ` (${bits.join(", ")})` : "";
    if (EMBEDDED) {
      state.innerHTML = ai.model.id === "builtin"
        ? `This embedded Pi preview holds a bounded <code>MessagePort</code> lent by <strong>${esc(hostLabel())}</strong>${esc(budgetText())}, using <strong>this browser's built-in model</strong>${esc(left)}.`
        : `This embedded Pi preview holds a bounded <code>MessagePort</code> lent by <strong>${esc(hostLabel())}</strong>${esc(budgetText())}, using <strong class="model-name">${esc(ai.model.name)}</strong> from ${esc(ai.model.provider)} on <strong>${esc(ai.model.account)}</strong>${esc(left)}.`;
    } else {
      state.innerHTML = ai.model.id === "builtin"
        ? `Using <strong>this browser's built-in model</strong>${esc(left)}.`
        : `Using <strong class="model-name">${esc(ai.model.name)}</strong> from ${esc(ai.model.provider)} on <strong>${esc(ai.model.account)}</strong>${esc(left)}.`;
    }
  } else if (EMBEDDED) {
    state.textContent = "No model granted on the parent page yet. Use Connect a model in the host bar above to lend Pi a bounded MessagePort.";
  } else {
    state.textContent = ai.mode === "window"
      ? "No model is connected. The router window stays open while Pi runs."
      : "No model yet. Choose one of your accounts in the router window.";
  }
  $("connection-choose").textContent = EMBEDDED
    ? (ready || paused ? "Ask host bar to relend / switch" : "Highlight Connect above")
    : (ready || paused ? "Choose a different model" : ai && ai.mode === "window" ? "Connect a model" : "Choose a model");
  $("connection-choose").disabled = !ai && !EMBEDDED;
  $("connection-forget").hidden = EMBEDDED || (!ready && !paused);
  $("via").hidden = EMBEDDED;
  for (const input of document.querySelectorAll('input[name="via"]')) {
    input.checked = input.value === (ai ? ai.mode : wanted);
    input.disabled = !ai || EMBEDDED;
  }
  $("via-note").textContent = EMBEDDED
    ? "Embedded previews only accept a lent MessagePort from the parent page and never open the router picker directly."
    : ai && ai.mode === "window" && wanted !== "window"
      ? "The router's frame could not load here, so Pi is using the router window."
      : "Changing this reloads the page.";
}

async function choose() {
  if (EMBEDDED) {
    parent.postMessage({ t: "pa-embed-needs-model", app: "pi", reason: ai?.ready ? "limit" : "no-grant" }, hostOrigin || "*");
    notice("Connect a model using the host bar above this demo — the parent page lends Pi a bounded MessagePort.");
    return false;
  }
  if (!ai) {
    notice(unreachable ? "The router could not be reached. Reload to try again." : "Still connecting to your router.");
    return false;
  }
  try {
    const ok = await ai.choose();
    if (ok) notice("");
    return ok;
  } catch (error) {
    notice(error.message);
    return false;
  }
}

// ---------------------------------------------------------------- workspace UI

async function refreshFiles(preferFile) {
  if (!workspace) return;
  $("ws-badge").textContent = workspace.label;
  $("reset-ws").hidden = workspace.kind === "local";
  const entries = await workspace.list();
  if (preferFile) selectedFile = preferFile;
  if (!entries.some((e) => e.path === selectedFile)) {
    selectedFile = entries[0]?.path || "";
  }
  $("file-list").innerHTML = entries.length
    ? entries.map((e) => `<li><button type="button" class="quiet" data-file="${esc(e.path)}"${e.path === selectedFile ? ' aria-current="true"' : ""}><span>${esc(e.path)}</span><span class="size">${e.size}B</span></button></li>`).join("")
    : '<li class="small muted" style="padding:.4rem .6rem">No files yet</li>';
  await drawInspector();
}

async function drawInspector() {
  if (!workspace || !selectedFile) {
    const sig = "\0empty";
    if (lastInspectorSig === sig) return;
    lastInspectorSig = sig;
    $("inspector-name").textContent = "No file selected";
    $("edit-file-btn").hidden = true;
    $("save-file-btn").hidden = true;
    $("cancel-file-btn").hidden = true;
    $("inspector-edit").hidden = true;
    $("inspector-code").hidden = false;
    $("inspector-code").innerHTML = "<code></code>";
    return;
  }
  let content = "";
  try {
    content = await workspace.read(selectedFile);
  } catch {
    content = "";
  }
  const sig = `${selectedFile}\0${editingFile ? "edit" : "view"}\0${content}`;
  if (lastInspectorSig === sig) return;
  lastInspectorSig = sig;
  $("inspector-name").textContent = selectedFile;
  if (editingFile) {
    $("inspector-code").hidden = true;
    $("inspector-edit").hidden = false;
    $("inspector-edit").value = content;
    $("edit-file-btn").hidden = true;
    $("save-file-btn").hidden = false;
    $("cancel-file-btn").hidden = false;
  } else {
    $("inspector-edit").hidden = true;
    $("inspector-code").hidden = false;
    const ext = selectedFile.split(".").pop().toLowerCase();
    const lang = EXT_TO_LANG[ext];
    const pre = $("inspector-code");
    pre.classList.toggle("hl", !!lang);
    pre.innerHTML = `<code>${lang ? highlightCode(content, lang) : esc(content)}</code>`;
    $("edit-file-btn").hidden = false;
    $("save-file-btn").hidden = true;
    $("cancel-file-btn").hidden = true;
  }
}

async function bootWorkspace() {
  if (EMBEDDED) {
    workspace = createMemoryWorkspace(STARTER_FILES);
  } else {
    try {
      workspace = await createOpfsWorkspace("pi-harness-v1", STARTER_FILES);
    } catch {
      workspace = createMemoryWorkspace(STARTER_FILES);
    }
  }
  const onChange = () => refreshFiles();
  workspace.subscribe(onChange);
  $("open-folder").hidden = EMBEDDED || !("showDirectoryPicker" in window);
  await refreshFiles("math.js");
  drawStatus();
}

// ------------------------------------------------------------------ Pi SDK boot

async function bootPiSdk() {
  try {
    const [core, piAi] = await Promise.all([
      import(PI_CORE_CDN),
      import(PI_AI_CDN),
    ]);
    const tools = createPiTools(() => workspace, {
      runJs: (code, files, opts) => runInSandbox(code, files, opts),
    });

    agent = new core.Agent({
      initialState: {
        systemPrompt: DEFAULT_SYSTEM_PROMPT,
        model: routerModelObject(),
        thinkingLevel: "off",
        tools,
        messages: [],
      },
      streamFn: createRouterStreamFn(() => ai, piAi.createAssistantMessageEventStream),
      beforeToolCall: async (ctx, signal) => maybeRequestApproval(ctx, signal),
    });

    agent.subscribe(onAgentEvent);
    sdkLoaded = true;
    $("sdk-status").textContent = "pi-agent-core 0.73.1";
  } catch (err) {
    sdkError = err;
    $("sdk-status").textContent = "Pi SDK failed to load";
    notice("Could not load @mariozechner/pi-agent-core from esm.sh: " + err.message);
  }
  drawThread();
  drawComposer();
  drawStatus();
}

function maybeRequestApproval(ctx, signal) {
  if (!$("approve-writes").checked) return undefined;
  const name = ctx.toolCall?.name;
  if (name !== "write" && name !== "edit" && name !== "delete") return undefined;

  return new Promise((resolve) => {
    const args = ctx.args || {};
    let detail = JSON.stringify(args, null, 2);
    if (name === "edit") {
      detail = `${args.path}\n- ${String(args.oldText || "").replace(/\n/g, "\n- ")}\n+ ${String(args.newText || "").replace(/\n/g, "\n+ ")}`;
    } else if (name === "write") {
      const text = String(args.content || "");
      detail = `${args.path} (${text.length} chars)\n\n${text.slice(0, 600)}${text.length > 600 ? "\n..." : ""}`;
    }
    $("approval-title").textContent = `Approve \`${name}\` on ${args.path || "workspace"}?`;
    $("approval-detail").textContent = detail;
    $("approval-box").hidden = false;

    const cleanup = () => {
      $("approval-box").hidden = true;
      signal?.removeEventListener("abort", onAbort);
      pendingApproval = null;
    };
    const onAbort = () => { cleanup(); resolve({ block: true, reason: "Aborted before tool approval." }); };
    signal?.addEventListener("abort", onAbort, { once: true });

    pendingApproval = (approved) => {
      cleanup();
      resolve(approved ? undefined : { block: true, reason: "User denied the tool call." });
    };
    $("approve-yes").focus();
  });
}

// ------------------------------------------------------------------ rendering

let pinned = true;
$("scroller").addEventListener("scroll", () => {
  const s = $("scroller");
  pinned = s.scrollHeight - s.scrollTop - s.clientHeight < 80;
}, { passive: true });
function toEnd(force = false) {
  if (!force && !pinned) return;
  const s = $("scroller");
  s.scrollTop = s.scrollHeight;
  pinned = true;
}

let paintPending = false;
function schedulePaint() {
  if (paintPending) return;
  paintPending = true;
  requestAnimationFrame(() => {
    paintPending = false;
    drawThread();
    toEnd();
  });
}

function renderDiffHtml(diff) {
  if (!Array.isArray(diff) || !diff.length) return "";
  return `<pre class="diff"><code>${diff.map((line) => {
    const prefix = line.kind === "add" ? "+ " : line.kind === "del" ? "- " : "  ";
    return `<span class="diff-line ${esc(line.kind)}">${esc(prefix + line.text)}</span>`;
  }).join("")}</code></pre>`;
}

function summarizeArgs(name, args) {
  if (!args || typeof args !== "object") return "";
  if (args.path) return args.path;
  if (args.pattern) return `"${args.pattern}"`;
  if (name === "run_js" && args.code) return "(inline JS)";
  return "";
}

function reconcileChildren(parent, items) {
  const existing = new Map();
  for (const child of Array.from(parent.children)) {
    if (child.dataset.key) existing.set(child.dataset.key, child);
  }
  const keep = new Set(items.map((item) => item.key));
  for (const child of Array.from(parent.children)) {
    if (!keep.has(child.dataset.key)) child.remove();
  }
  items.forEach((item, index) => {
    let el = existing.get(item.key);
    if (!el) {
      el = item.create();
      el.dataset.key = item.key;
    }
    item.update(el);
    const currentAt = parent.children[index];
    if (currentAt !== el) {
      parent.insertBefore(el, currentAt || null);
    }
  });
}

function createToolCardEl() {
  const details = document.createElement("details");
  details.className = "tool-card";
  details.innerHTML = `<summary>
    <span class="tool-summary-main"><strong class="tool-name"></strong><span class="tool-label muted" hidden></span></span>
    <span class="tool-status"></span>
  </summary>
  <div class="tool-body"></div>`;
  return details;
}

function reconcileToolCards(listEl, calls) {
  const items = calls.map((tc, idx) => {
    const tcKey = String(tc.id || `tc-${idx}`);
    return {
      key: tcKey,
      create: createToolCardEl,
      update(card) {
        const entry = toolCards.get(tc.id);
        const status = entry ? entry.status : "queued";
        const result = entry?.result;
        const details = result?.details;
        const label = summarizeArgs(tc.name, tc.arguments);

        if (card.dataset.tc !== tcKey) card.dataset.tc = tcKey;
        const prevStatus = card.dataset.status;
        if (prevStatus !== status) {
          card.dataset.status = status;
          card.querySelector(".tool-status").textContent = status;
          if (status === "running" || status === "error") {
            card.open = true;
          }
        }

        const name = tc.name || "";
        if (card._toolName !== name) {
          card._toolName = name;
          card.querySelector(".tool-name").textContent = name;
        }
        if (card._toolLabel !== label) {
          card._toolLabel = label;
          const labelEl = card.querySelector(".tool-label");
          labelEl.hidden = !label;
          labelEl.textContent = label;
        }

        const argsStr = JSON.stringify(tc.arguments, null, 2) || "{}";
        const textOut = (result?.content || []).filter((c) => c.type === "text").map((c) => c.text).join("\n");
        const diff = details?.diff?.length ? details.diff : null;
        const bodySig = `${argsStr}\0${textOut}`;
        if (card._bodySig !== bodySig || card._diffRef !== diff) {
          card._bodySig = bodySig;
          card._diffRef = diff;
          const diffHtml = diff ? renderDiffHtml(diff) : "";
          card.querySelector(".tool-body").innerHTML =
            `${diffHtml || `<pre class="tool-out">${esc(argsStr)}</pre>`}` +
            `${textOut ? `<pre class="tool-out">${esc(textOut)}</pre>` : ""}`;
        }
      },
    };
  });
  reconcileChildren(listEl, items);
}

function createEmptyEl() {
  const ready = !!(ai && ai.ready);
  const div = document.createElement("div");
  div.className = "empty";
  div.innerHTML = EMBEDDED
    ? `
    <h3>Pi in your browser, with zero API keys in the page.</h3>
    <p>Powered by <code>@mariozechner/pi-agent-core</code>. Tools operate on an in-memory starter workspace (no OPFS or local folder access), execute code inside a zero-network sandboxed iframe, and stream model calls over a bounded <code>MessagePort</code> lent by <strong>${esc(hostLabel())}</strong>.</p>
    ${!ready ? '<p><button type="button" class="accent" data-act="choose">Connect a model in the bar above</button></p>' : ""}
    <div class="starters">${STARTER_PROMPTS.map((p, i) => `<button type="button" class="starter quiet" data-starter="${i}">${esc(p)}</button>`).join("")}</div>`
    : `
    <h3>Pi in your browser, with zero API keys in the page.</h3>
    <p>Powered by <code>@mariozechner/pi-agent-core</code>. Tools operate on your browser's OPFS workspace (or a local folder), execute code inside a zero-network sandboxed iframe, and stream model calls over a Port Authority <code>MessagePort</code>.</p>
    <div class="starters">${STARTER_PROMPTS.map((p, i) => `<button type="button" class="starter quiet" data-starter="${i}">${esc(p)}</button>`).join("")}</div>`;
  return div;
}

function createUserMsgEl() {
  const article = document.createElement("article");
  article.className = "msg user";
  article.innerHTML = '<h3 class="visually-hidden">You</h3><div class="bubble"></div>';
  return article;
}

function createAssistantMsgEl() {
  const article = document.createElement("article");
  article.className = "msg assistant";
  article.innerHTML = `<h3 class="who"></h3>
    <div class="md" hidden></div>
    <div class="tool-list" hidden></div>
    <div class="failed" hidden></div>`;
  return article;
}

function createThinkingMsgEl() {
  const article = document.createElement("article");
  article.className = "msg assistant pending thinking";
  article.innerHTML = '<h3 class="who"></h3><p class="small muted">Thinking…</p>';
  return article;
}

function explainRouterError(msg) {
  const code = msg.errorCode;
  if (code === "no-grant") return EMBEDDED ? "Connect a model in the host bar above before running Pi." : "Pi needs a model from your AI router before running.";
  if (code === "paused") return "Access is paused in your AI router. Resume it or choose a model to continue.";
  if (code === "limit") return EMBEDDED ? "This embedded Pi preview used all requests on its lent port. Use Relend ports in the bar above for more." : "This site reached its granted request or spend cap. Choose a model again to grant more.";
  if (code === "closed") return "The router window closed before the turn completed.";
  if (code === "key-refused") return "The model provider rejected the API key. " + (msg.errorMessage || "");
  return msg.errorMessage || "The turn failed.";
}

function drawThread() {
  const thread = $("thread");
  const committed = agent?.state?.messages || [];
  const streamingMsg = agent?.state?.streamingMessage;
  const messages = streamingMsg ? [...committed, streamingMsg] : committed;

  if (!messages.length && !agentRunning) {
    const emptyKey = EMBEDDED ? (ai && ai.ready ? "empty-ready" : "empty-wait") : "empty";
    reconcileChildren(thread, [{ key: emptyKey, create: createEmptyEl, update() {} }]);
    return;
  }

  const items = [];
  messages.forEach((msg, index) => {
    if (msg.role === "toolResult") return;
    if (msg.role === "user") {
      const text = typeof msg.content === "string"
        ? msg.content
        : (msg.content || []).filter((c) => c.type === "text").map((c) => c.text).join("\n");
      items.push({
        key: `u-${index}`,
        create: createUserMsgEl,
        update(el) {
          if (el._text !== text) {
            el._text = text;
            el.querySelector(".bubble").textContent = text;
          }
        },
      });
      return;
    }
    if (msg.role === "assistant") {
      const blocks = Array.isArray(msg.content) ? msg.content : [];
      const text = blocks.filter((b) => b.type === "text").map((b) => b.text).join("");
      const calls = blocks.filter((b) => b.type === "toolCall");
      const active = !!streamingMsg && msg === streamingMsg;
      const who = msg.model && msg.model !== "router-unconnected" ? msg.model : "Pi";
      const isFailed = (msg.stopReason === "error" || msg.stopReason === "aborted") && !active;
      const errText = isFailed ? (msg.stopReason === "aborted" ? "Run stopped." : explainRouterError(msg)) : "";
      const hasAction = isFailed && ["no-grant", "paused", "limit", "closed"].includes(msg.errorCode);
      const failSig = isFailed ? `${msg.stopReason}\0${errText}\0${hasAction ? 1 : 0}` : "";

      items.push({
        key: `a-${index}`,
        create: createAssistantMsgEl,
        update(el) {
          el.classList.toggle("pending", active);

          if (el._who !== who) {
            el._who = who;
            el.querySelector(".who").textContent = who;
          }

          const mdEl = el.querySelector(".md");
          if (el._mdText !== text) {
            el._mdText = text;
            mdEl.hidden = !text;
            mdEl.innerHTML = text ? markdown(text) : "";
          }

          const toolListEl = el.querySelector(".tool-list");
          toolListEl.hidden = !calls.length;
          if (calls.length || toolListEl.childElementCount) {
            reconcileToolCards(toolListEl, calls);
          }

          const failEl = el.querySelector(".failed");
          if (el._failSig !== failSig) {
            el._failSig = failSig;
            failEl.hidden = !failSig;
            failEl.innerHTML = failSig
              ? `<p>${esc(errText)}</p>${hasAction ? `<div class="actions"><button type="button" class="tiny accent" data-act="choose">${EMBEDDED ? (msg.errorCode === "limit" ? "Request fresh port above" : "Connect a model above") : "Choose a model"}</button></div>` : ""}`
              : "";
          }
        },
      });
    }
  });

  const isStreamingAssistant = streamingMsg?.role === "assistant";
  if (agentRunning && !isStreamingAssistant && !(agent?.state?.pendingToolCalls?.size > 0)) {
    const who = ai?.ready ? ai.model.name : "Pi";
    items.push({
      key: "thinking",
      create: createThinkingMsgEl,
      update(el) {
        if (el._who !== who) {
          el._who = who;
          el.querySelector(".who").textContent = who;
        }
      },
    });
  }

  reconcileChildren(thread, items);
}

function drawComposer() {
  const streaming = agentRunning;
  $("send").hidden = streaming;
  $("steer-btn").hidden = !streaming;
  $("followup-btn").hidden = !streaming;
  $("stop").hidden = !streaming;
  $("send").disabled = !sdkLoaded;
  $("steer-btn").disabled = !streaming;
  $("followup-btn").disabled = !streaming;
}

function drawQueue() {
  const bar = $("queue-bar");
  bar.hidden = !queuedDisplay.length;
  $("queue-items").innerHTML = queuedDisplay
    .map((q) => `<span class="queue-chip"><strong>${esc(q.mode)}:</strong> ${esc(q.text)}</span>`)
    .join("");
}

function drawStatus() {
  const spendNote = ai && (ai.budget != null || (ai.spent || 0) > 0)
    ? ` · ${formatUsd(ai.spent || 0)}${ai.budget != null ? "/" + formatUsd(ai.budget) : ""}`
    : "";
  const modelText = ai?.paused
    ? `${ai.model ? ai.model.name + " · " : ""}paused${spendNote}`
    : ai?.ready
      ? `${ai.model.name} · ${ai.model.account}${ai.left == null ? "" : ` (${ai.left} left)`}${spendNote}`
      : EMBEDDED
        ? (ai ? "router: connect model above" : "router: waiting for lent port")
        : (ai?.mode === "window" ? "router: window mode (no model)" : "router: no model yet");
  $("status-model").textContent = `${modelText} · ws: ${workspace ? workspace.label : "..."}`;

  let input = 0, output = 0;
  for (const m of agent?.state?.messages || []) {
    if (m.role === "assistant" && m.usage) {
      input += m.usage.input || 0;
      output += m.usage.output || 0;
    }
  }
  $("status-usage").textContent = `${input} in · ${output} out`;
}

function onAgentEvent(event) {
  switch (event.type) {
    case "agent_start":
      agentRunning = true;
      drawComposer();
      drawThread();
      toEnd(true);
      break;
    case "turn_start":
      drawThread();
      toEnd();
      break;
    case "message_start":
      if (event.message.role === "user" && queuedDisplay.length) {
        queuedDisplay.shift();
        drawQueue();
      }
      drawThread();
      toEnd();
      break;
    case "message_update":
      schedulePaint();
      break;
    case "message_end":
      drawThread();
      drawStatus();
      toEnd();
      break;
    case "tool_execution_start":
      toolCards.set(event.toolCallId, { status: "running", args: event.args });
      drawThread();
      toEnd();
      break;
    case "tool_execution_update": {
      const prev = toolCards.get(event.toolCallId) || { status: "running" };
      toolCards.set(event.toolCallId, { ...prev, status: "running", result: event.partialResult });
      schedulePaint();
      break;
    }
    case "tool_execution_end":
      toolCards.set(event.toolCallId, {
        status: event.isError ? "error" : "done",
        result: event.result,
        isError: event.isError,
      });
      if (!event.isError && event.result?.details?.path) {
        editingFile = false;
        refreshFiles(event.result.details.path).catch(() => {});
      }
      drawThread();
      toEnd();
      break;
    case "turn_end":
    case "agent_end":
      if (event.type === "agent_end") {
        agentRunning = false;
        queuedDisplay.length = 0;
      }
      drawQueue();
      drawThread();
      drawComposer();
      drawStatus();
      toEnd();
      break;
  }
}

// ------------------------------------------------------------------ interactions

let noticeTimer = 0;
function notice(text) {
  clearTimeout(noticeTimer);
  $("notice").textContent = text;
  $("notice").hidden = !text;
  if (text) noticeTimer = setTimeout(() => { $("notice").hidden = true; }, 8000);
}

const growsAlone = CSS.supports("field-sizing", "content");
function grow() {
  if (growsAlone) return;
  const box = $("prompt");
  box.style.height = "auto";
  box.style.height = Math.min(box.scrollHeight, 192) + "px";
}
$("prompt").addEventListener("input", grow);
$("prompt").addEventListener("keydown", (event) => {
  if (event.key !== "Enter" || event.shiftKey || event.isComposing || event.keyCode === 229) return;
  if (matchMedia("(pointer: coarse)").matches) return;
  event.preventDefault();
  runPrompt();
});

async function runPrompt(overrideText) {
  if (!sdkLoaded || !agent) {
    notice(sdkError ? "Pi SDK failed to load from esm.sh." : "Pi SDK is still loading.");
    return;
  }
  const box = $("prompt");
  const text = (overrideText ?? box.value).trim();
  if (!text) return;
  if (agentRunning || agent.state.isStreaming) {
    queueMessage("steer", text);
    return;
  }
  if (!ai || !ai.ready) {
    if (!(await choose())) return;
  }
  if (overrideText === undefined) {
    box.value = "";
    grow();
  }
  agent.state.model = routerModelObject();
  agentRunning = true;
  drawComposer();
  drawThread();
  toEnd(true);
  try {
    await agent.prompt(text);
  } catch (err) {
    notice(err.message);
  } finally {
    agentRunning = false;
    drawQueue();
    drawThread();
    drawComposer();
    drawStatus();
    toEnd();
  }
}

function queueMessage(mode, overrideText) {
  if (!agent || (!agentRunning && !agent.state.isStreaming)) return;
  const box = $("prompt");
  const text = (overrideText ?? box.value).trim();
  if (!text) return;
  const msg = { role: "user", content: [{ type: "text", text }], timestamp: Date.now() };
  if (mode === "steer") agent.steer(msg);
  else agent.followUp(msg);
  queuedDisplay.push({ mode, text });
  if (overrideText === undefined) {
    box.value = "";
    grow();
  }
  drawQueue();
}

$("composer").addEventListener("submit", (event) => { event.preventDefault(); runPrompt(); });
$("steer-btn").addEventListener("click", () => queueMessage("steer"));
$("followup-btn").addEventListener("click", () => queueMessage("followUp"));
$("stop").addEventListener("click", () => { pendingApproval?.(false); agent?.abort(); });
$("clear-queues").addEventListener("click", () => {
  agent?.clearAllQueues();
  queuedDisplay.length = 0;
  drawQueue();
});
$("approve-yes").addEventListener("click", () => pendingApproval?.(true));
$("approve-no").addEventListener("click", () => pendingApproval?.(false));

$("thread").addEventListener("click", async (event) => {
  const starter = event.target.closest("[data-starter]");
  if (starter) {
    const prompt = STARTER_PROMPTS[Number(starter.dataset.starter)];
    if (prompt) runPrompt(prompt);
    return;
  }
  const copyCode = event.target.closest("[data-copy-code]");
  if (copyCode) {
    const code = copyCode.closest(".code").querySelector("code").textContent;
    const prev = copyCode.textContent;
    try { await navigator.clipboard.writeText(code); copyCode.textContent = "Copied"; } catch { copyCode.textContent = "Error"; }
    setTimeout(() => { copyCode.textContent = prev; }, 1400);
    return;
  }
  const act = event.target.closest("[data-act]")?.dataset?.act;
  if (act === "choose") await choose();
});

// ---- workspace file & inspector actions
$("file-list").addEventListener("click", (event) => {
  const btn = event.target.closest("[data-file]");
  if (!btn) return;
  selectedFile = btn.dataset.file;
  editingFile = false;
  if (!wideSideQuery.matches) closeSide();
  setCodeOpen(true);
  refreshFiles(selectedFile);
});
$("edit-file-btn").addEventListener("click", () => { editingFile = true; drawInspector(); $("inspector-edit").focus(); });
$("cancel-file-btn").addEventListener("click", () => { editingFile = false; drawInspector(); });
$("save-file-btn").addEventListener("click", async () => {
  if (!workspace || !selectedFile) return;
  await workspace.write(selectedFile, $("inspector-edit").value);
  editingFile = false;
  await refreshFiles(selectedFile);
});

$("open-folder").addEventListener("click", async () => {
  if (EMBEDDED) return;
  try {
    const handle = await window.showDirectoryPicker({ mode: "readwrite" });
    workspace = createDirectoryHandleWorkspace(handle);
    workspace.subscribe(() => refreshFiles());
    $("approve-writes").checked = true;
    await refreshFiles();
    drawStatus();
    notice(`Mounted local folder "${handle.name}" with approval prompts enabled.`);
  } catch (err) {
    if (err?.name !== "AbortError") notice("Could not open folder: " + err.message);
  }
});

$("reset-ws").addEventListener("click", async () => {
  if (!workspace?.reset) return;
  editingFile = false;
  await workspace.reset();
  await refreshFiles("math.js");
  notice("Starter workspace restored.");
});

async function openPreview() {
  const files = await workspace.snapshot();
  try {
    $("preview-frame").srcdoc = buildPreviewSrcdoc(files, "index.html");
  } catch (err) {
    $("preview-frame").srcdoc = `<p style="font-family:sans-serif;padding:1rem;color:#b00020">${esc(err.message)}</p>`;
  }
  $("preview-dialog").showModal();
}
$("preview-btn").addEventListener("click", openPreview);
$("preview-reload").addEventListener("click", openPreview);

$("new-file").addEventListener("click", () => {
  $("new-file-path").value = "";
  $("new-file-content").value = "";
  $("new-file-dialog").showModal();
  $("new-file-path").focus();
});
$("new-file-dialog").addEventListener("close", async () => {
  if ($("new-file-dialog").returnValue !== "create") return;
  try {
    const path = normalizePath($("new-file-path").value);
    await workspace.write(path, $("new-file-content").value);
    editingFile = false;
    await refreshFiles(path);
  } catch (err) {
    notice(err.message);
  }
});

// ---- header dialogs & menus
$("model").addEventListener("click", () => {
  if (EMBEDDED && (!ai || !ai.ready)) {
    choose();
    return;
  }
  $("connection-dialog").showModal();
});
$("connection-choose").addEventListener("click", async () => { $("connection-dialog").close(); await choose(); });
$("connection-forget").addEventListener("click", () => { if (!EMBEDDED) { ai?.forget(); drawConnection(); drawStatus(); } });
$("via").addEventListener("change", (event) => {
  if (EMBEDDED || event.target.name !== "via") return;
  localStorage.setItem("pi.via", event.target.value);
  const url = new URL(location.href);
  url.searchParams.delete("via");
  location.href = url;
});

$("menu-prompt").addEventListener("click", () => {
  $("menu").hidePopover();
  $("system-prompt-input").value = agent?.state?.systemPrompt || DEFAULT_SYSTEM_PROMPT;
  $("prompt-dialog").showModal();
});
$("system-prompt-reset").addEventListener("click", () => {
  $("system-prompt-input").value = DEFAULT_SYSTEM_PROMPT;
});
$("prompt-dialog").addEventListener("close", () => {
  if ($("prompt-dialog").returnValue !== "save" || !agent) return;
  agent.state.systemPrompt = $("system-prompt-input").value;
  notice("System prompt updated.");
});
$("menu-preview").addEventListener("click", () => { $("menu").hidePopover(); openPreview(); });
$("menu-clear").addEventListener("click", () => {
  $("menu").hidePopover();
  agentRunning = false;
  pendingApproval?.(false);
  agent?.abort();
  agent?.reset();
  toolCards.clear();
  queuedDisplay.length = 0;
  drawQueue();
  drawThread();
  drawComposer();
  drawStatus();
});
$("menu-export").addEventListener("click", () => {
  $("menu").hidePopover();
  const lines = ["# Pi session", ""];
  for (const m of agent?.state?.messages || []) {
    if (m.role === "user") {
      const t = typeof m.content === "string" ? m.content : m.content.filter((c) => c.type === "text").map((c) => c.text).join("");
      lines.push("## User", "", t, "");
    } else if (m.role === "assistant") {
      lines.push(`## ${m.model || "Pi"}`, "");
      for (const b of m.content || []) {
        if (b.type === "text" && b.text) lines.push(b.text, "");
        if (b.type === "toolCall") lines.push(`> Tool \`${b.name}\`(${JSON.stringify(b.arguments)})`, "");
      }
    } else if (m.role === "toolResult") {
      const t = (m.content || []).filter((c) => c.type === "text").map((c) => c.text).join("\n");
      lines.push(`### Tool output: ${m.toolName}${m.isError ? " (error)" : ""}`, "", "```", t, "```", "");
    }
  }
  const blob = new Blob([lines.join("\n")], { type: "text/markdown;charset=utf-8" });
  const link = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: "pi-session.md" });
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
});
$("menu-connection").addEventListener("click", () => { $("menu").hidePopover(); $("connection-dialog").showModal(); });

// Responsive drawers (file list + code viewer) + resizable panes + inert background
const wideCodeQuery = matchMedia("(min-width: 66.01rem)");
const wideSideQuery = matchMedia("(min-width: 56.01rem)");
let codeOpen = wideCodeQuery.matches;

const SIDE_MIN = 176;
const SIDE_MAX = 420;
const SIDE_DEFAULT = 248;
const CODE_MIN = 240;
const MAIN_MIN = 320;
const SPLITTER_W = 6;
const DRAWER_MIN = 280;
const DEFAULT_DRAWER_W = 672;

function readSavedWidth(key) {
  if (EMBEDDED) return null;
  try {
    const n = Number(localStorage.getItem(key));
    return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
  } catch {
    return null;
  }
}
function saveWidth(key, value) {
  if (EMBEDDED) return;
  try {
    if (value == null) localStorage.removeItem(key);
    else localStorage.setItem(key, String(Math.round(value)));
  } catch { /* ignore storage errors */ }
}

let sideWidth = readSavedWidth("pi.sideWidth");
let codeWidth = readSavedWidth("pi.codeWidth");
let codeDrawerWidth = readSavedWidth("pi.codeDrawerWidth");

const defaultCodeWidth = () => Math.min(480, Math.max(320, Math.round(window.innerWidth * 0.32)));

function getPaneLimits() {
  const vw = window.innerWidth;
  const isWideSide = wideSideQuery.matches;
  const isWideCode = wideCodeQuery.matches;

  const sideMax = Math.max(SIDE_MIN, Math.min(SIDE_MAX, vw - MAIN_MIN - (isWideCode && codeOpen ? CODE_MIN + SPLITTER_W * 2 : SPLITTER_W)));
  const effSide = Math.max(SIDE_MIN, Math.min(sideMax, sideWidth ?? SIDE_DEFAULT));

  const codeMax = Math.max(CODE_MIN, vw - (isWideSide ? effSide + SPLITTER_W * 2 : 0) - MAIN_MIN);
  const effCode = Math.max(CODE_MIN, Math.min(codeMax, codeWidth ?? defaultCodeWidth()));

  const drawerMax = Math.max(DRAWER_MIN, Math.round(vw * 0.94));
  const effDrawer = Math.max(DRAWER_MIN, Math.min(drawerMax, codeDrawerWidth ?? DEFAULT_DRAWER_W));

  return { sideMax, effSide, codeMax, effCode, drawerMax, effDrawer };
}

function applyPaneWidths() {
  const appEl = $("app");
  const { sideMax, effSide, codeMax, effCode, drawerMax, effDrawer } = getPaneLimits();

  if (sideWidth != null) appEl.style.setProperty("--side-w", `${effSide}px`);
  else appEl.style.removeProperty("--side-w");

  if (codeWidth != null) appEl.style.setProperty("--code-w", `${effCode}px`);
  else appEl.style.removeProperty("--code-w");

  if (codeDrawerWidth != null) appEl.style.setProperty("--code-drawer-w", `${effDrawer}px`);
  else appEl.style.removeProperty("--code-drawer-w");

  $("resize-side")?.setAttribute("aria-valuemax", String(Math.round(sideMax)));
  $("resize-side")?.setAttribute("aria-valuenow", String(Math.round(effSide)));
  $("resize-code")?.setAttribute("aria-valuemax", String(Math.round(codeMax)));
  $("resize-code")?.setAttribute("aria-valuenow", String(Math.round(effCode)));
  $("resize-code-drawer")?.setAttribute("aria-valuemax", String(Math.round(drawerMax)));
  $("resize-code-drawer")?.setAttribute("aria-valuenow", String(Math.round(effDrawer)));
}

function bindSplitter(handle, { min, getMax, getValue, setValue, getDefault, storageKey, direction = 1 }) {
  if (!handle) return;
  handle.addEventListener("pointerdown", (event) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    event.preventDefault();
    handle.setPointerCapture(event.pointerId);
    handle.classList.add("dragging");
    document.body.classList.add("resizing");
    const startX = event.clientX;
    const startW = getValue();
    let moved = false;

    const move = (e) => {
      if (!moved && Math.abs(e.clientX - startX) < 2) return;
      moved = true;
      const dx = (e.clientX - startX) * direction;
      const max = getMax();
      setValue(Math.max(min, Math.min(max, Math.round(startW + dx))));
      applyPaneWidths();
    };
    const end = (e) => {
      if (handle.hasPointerCapture(e.pointerId)) {
        handle.releasePointerCapture(e.pointerId);
      }
      handle.classList.remove("dragging");
      document.body.classList.remove("resizing");
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", end);
      handle.removeEventListener("pointercancel", end);
      if (moved) saveWidth(storageKey, getValue());
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", end);
    handle.addEventListener("pointercancel", end);
  });

  handle.addEventListener("dblclick", () => {
    setValue(null);
    saveWidth(storageKey, null);
    applyPaneWidths();
  });

  handle.addEventListener("keydown", (event) => {
    const step = event.shiftKey ? 64 : 24;
    const max = getMax();
    let next = null;
    if (event.key === "ArrowLeft") next = getValue() - step * direction;
    else if (event.key === "ArrowRight") next = getValue() + step * direction;
    else if (event.key === "Home") next = min;
    else if (event.key === "End") next = max;
    else if (event.key === "Enter" || event.key === "0") {
      event.preventDefault();
      setValue(null);
      saveWidth(storageKey, null);
      applyPaneWidths();
      return;
    } else {
      return;
    }
    event.preventDefault();
    const clamped = Math.max(min, Math.min(max, Math.round(next ?? getDefault())));
    setValue(clamped);
    saveWidth(storageKey, clamped);
    applyPaneWidths();
  });
}

function syncDrawers() {
  const sideOpen = $("app").classList.contains("side-is-open") && !wideSideQuery.matches;
  const codeOverlay = codeOpen && !wideCodeQuery.matches;
  $("app").classList.toggle("code-closed", !codeOpen);
  $("toggle-code").setAttribute("aria-pressed", String(codeOpen));
  $("scrim").hidden = !(sideOpen || codeOverlay);
  $("main").inert = sideOpen || codeOverlay;
  applyPaneWidths();
}
function setCodeOpen(open) {
  codeOpen = open;
  if (open && !wideSideQuery.matches) {
    $("app").classList.remove("side-is-open");
    $("side-open").setAttribute("aria-expanded", "false");
  }
  syncDrawers();
  if (open && !wideCodeQuery.matches) $("close-code-btn").focus();
}
function openSide() {
  if (!wideCodeQuery.matches) codeOpen = false;
  $("app").classList.add("side-is-open");
  $("side-open").setAttribute("aria-expanded", "true");
  syncDrawers();
  $("side-close").focus();
}
function closeSide() {
  $("app").classList.remove("side-is-open");
  $("side-open").setAttribute("aria-expanded", "false");
  syncDrawers();
}
$("side-open").addEventListener("click", openSide);
$("side-close").addEventListener("click", () => { closeSide(); $("side-open").focus(); });
$("toggle-code").addEventListener("click", () => setCodeOpen(!codeOpen));
$("close-code-btn").addEventListener("click", () => { setCodeOpen(false); $("toggle-code").focus(); });
$("scrim").addEventListener("click", () => {
  closeSide();
  if (!wideCodeQuery.matches) setCodeOpen(false);
});
wideSideQuery.addEventListener("change", (event) => { if (event.matches) closeSide(); applyPaneWidths(); });
wideCodeQuery.addEventListener("change", (event) => {
  codeOpen = event.matches;
  syncDrawers();
});
addEventListener("resize", applyPaneWidths);
bindSplitter($("resize-side"), {
  min: SIDE_MIN,
  getMax: () => getPaneLimits().sideMax,
  getValue: () => getPaneLimits().effSide,
  setValue: (v) => { sideWidth = v; },
  getDefault: () => SIDE_DEFAULT,
  storageKey: "pi.sideWidth",
});
bindSplitter($("resize-code"), {
  min: CODE_MIN,
  getMax: () => getPaneLimits().codeMax,
  getValue: () => getPaneLimits().effCode,
  setValue: (v) => { codeWidth = v; },
  getDefault: defaultCodeWidth,
  storageKey: "pi.codeWidth",
});
bindSplitter($("resize-code-drawer"), {
  min: DRAWER_MIN,
  getMax: () => getPaneLimits().drawerMax,
  getValue: () => getPaneLimits().effDrawer,
  setValue: (v) => { codeDrawerWidth = v; },
  getDefault: () => DEFAULT_DRAWER_W,
  storageKey: "pi.codeDrawerWidth",
  direction: -1,
});
addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  if (codeOpen && !wideCodeQuery.matches) { setCodeOpen(false); $("toggle-code").focus(); return; }
  if ($("app").classList.contains("side-is-open")) { closeSide(); $("side-open").focus(); }
});
syncDrawers();

// Fallback backdrop click dismissal for browsers without HTML `closedby="any"`
if (!("closedBy" in HTMLDialogElement.prototype)) {
  for (const dialog of document.querySelectorAll('dialog[closedby="any"]')) {
    dialog.addEventListener("click", (event) => {
      if (event.target !== dialog || (event.clientX === 0 && event.clientY === 0)) return;
      const r = dialog.getBoundingClientRect();
      if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) dialog.close();
    });
  }
}

if (EMBED_ROUTE && window.self === window.top) {
  location.replace("/pi/");
} else {
  if (EMBEDDED) {
    document.documentElement.dataset.embed = "true";
    for (const a of document.querySelectorAll(".side-foot a, #connection-dialog a")) {
      a.target = "_blank";
      a.rel = "noopener";
    }
  }
  $("router-link").href = sites.router + "/";
  $("connection-router").href = sites.router + "/";
  bootWorkspace();
  connectRouter();
  bootPiSdk();
}
