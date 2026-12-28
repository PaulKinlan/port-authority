// The providers the router can call. Each one turns a prompt into pieces of
// text. This file runs in pages served from the router's own address: the
// router frame inside a site, and the router's home page when it tests a key.

// A provider is only ever called from /call/<provider>, which is served with a
// Content-Security-Policy that lets it connect to the one provider named in
// its address. So this list is fixed. Adding a provider means adding it here
// and to ROUTER_PROVIDERS in src/worker.js.
//
// The model names are only what the form offers when an account is added, and
// the first one is what Test uses. They go out of date. Last checked against
// each provider on 2026-11-24, and against DeepSeek on 2026-12-28.
export const PROVIDERS = {
  builtin: { name: "This browser's built-in model", needsKey: false, models: ["built-in"], note: "Runs on this device. Only offered when the browser has the Prompt API and the model is downloaded." },
  anthropic: { name: "Anthropic", needsKey: true, kind: "anthropic", baseUrl: "https://api.anthropic.com/v1", models: ["claude-sonnet-5-5", "claude-haiku-5-5", "claude-opus-5-5", "claude-fable-5-2"], note: "Your key from console.anthropic.com." },
  openai: { name: "OpenAI", needsKey: true, kind: "chat", baseUrl: "https://api.openai.com/v1", models: ["gpt-6.2-sol", "gpt-6-luna", "gpt-6.1-terra", "gpt-6.2-astra"], note: "Your key from platform.openai.com. Change the model names to the ones you use." },
  openrouter: { name: "OpenRouter", needsKey: true, kind: "chat", baseUrl: "https://openrouter.ai/api/v1", models: ["openrouter/auto"], note: "Your key from openrouter.ai. Change the model names to the ones you use." },
  deepseek: { name: "DeepSeek", needsKey: true, kind: "chat", baseUrl: "https://api.deepseek.com", models: ["deepseek-flash", "deepseek-v4-pro"], note: "Your key from platform.deepseek.com. Prices double at DeepSeek's peak hours." },
  gemini: { name: "Google Gemini", needsKey: true, kind: "chat", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", models: ["gemini-4-hydrogen", "gemini-4-neon", "gemini-4-carbon", "gemini-4-argon"], note: "Your key from aistudio.google.com. Change the model names to the ones you use." },
  ollama: { name: "Ollama on this computer", needsKey: false, local: true, kind: "chat", baseUrl: "http://localhost:11434/v1", models: ["gemma4", "qwen3.5", "llama3.2"], note: "No key. Ollama must be running and must allow this address: start it with OLLAMA_ORIGINS set to the router's address." },
};

const LM = () => (typeof globalThis.LanguageModel !== "undefined" ? globalThis.LanguageModel : undefined);

// True only when the browser has the Prompt API and its model is already on
// this device. A model that still has to download is not offered.
export async function hasBuiltin() {
  const lm = LM();
  if (!lm) return false;
  // A browser can have the API and take a long time to say whether the model
  // is there, or never say. The picker window waits on this before it shows
  // anything, so the question gets a second and a half and then counts as no.
  const late = new Promise((resolve) => setTimeout(() => resolve("late"), 1500));
  try { return (await Promise.race([lm.availability(), late])) === "available"; } catch { return false; }
}

async function hasBuiltinTools() {
  const lm = LM();
  if (!lm) return false;
  const late = new Promise((resolve) => setTimeout(() => resolve("late"), 1500));
  try {
    return (await Promise.race([
      lm.availability({
        expectedInputs: [{ type: "text" }, { type: "tool-response" }],
        expectedOutputs: [{ type: "text" }, { type: "tool-call" }],
      }),
      late,
    ])) === "available";
  } catch {
    return false;
  }
}

const RETRYABLE_STATUS = new Set([502, 503, 504, 529]);
export const _retry = { delays: [800, 1800, 3500], jitter: 300 };

function sleep(ms, signal) {
  if (signal?.aborted) return Promise.reject(signal.reason || new DOMException("cancelled", "AbortError"));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason || new DOMException("cancelled", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function retryDelayMs(response, attempt) {
  const header = response.headers?.get?.("retry-after");
  const seconds = header != null && /^\s*\d+(?:\.\d+)?\s*$/.test(header) ? Number(header) : NaN;
  if (Number.isFinite(seconds) && seconds > 0) return Math.min(5000, Math.max(250, Math.round(seconds * 1000)));
  const base = _retry.delays[attempt] ?? 1000;
  const jitter = _retry.jitter > 0 ? Math.round(Math.random() * _retry.jitter) : 0;
  return base + jitter;
}

async function fetchWithRetry(url, init, signal) {
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(url, init);
    if (response.ok || !RETRYABLE_STATUS.has(response.status) || attempt >= _retry.delays.length) {
      return response;
    }
    response.body?.cancel?.().catch(() => {});
    await sleep(retryDelayMs(response, attempt), signal);
  }
}

// Read a server-sent event stream and yield each event's data as parsed JSON.
async function* events(response) {
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    let end;
    while ((end = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, end).trim();
      buffer = buffer.slice(end + 1);
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (!data || data === "[DONE]") continue;
      try { yield JSON.parse(data); } catch { /* a partial or non-JSON line */ }
    }
  }
}

async function refuse(response, who) {
  let detail = "";
  try {
    const raw = await response.text();
    let body = null;
    try { body = JSON.parse(raw); } catch { /* not JSON */ }
    // Gemini's OpenAI compatibility endpoint can wrap errors as [{ error: { ... } }].
    const item = Array.isArray(body) ? body[0] : body;
    detail =
      item?.error?.message ||
      (typeof item?.error === "string" ? item.error : "") ||
      item?.message ||
      item?.error?.status ||
      "";
    if (!detail && raw && !raw.trim().startsWith("<")) detail = raw.trim();
  } catch { /* no body */ }
  if (!detail) {
    if (response.status === 503) detail = "service temporarily overloaded (try again or switch to a Flash model)";
    else if (response.status === 529) detail = "provider overloaded, please try again";
  }
  const error = new Error(`${who} answered ${response.status}${detail ? ": " + String(detail).slice(0, 300) : ""}`);
  error.code = response.status === 401 || response.status === 403 ? "key-refused" : "provider";
  error.httpStatus = response.status;
  return error;
}

// The one address the router calls at a provider. The page that makes the call
// is served with a rule that allows this address and no other, so it has to be
// the same as ROUTER_ENDPOINTS in src/worker.js. A unit test checks that it is.
export function endpointOf(id) {
  const provider = Object.hasOwn(PROVIDERS, id) ? PROVIDERS[id] : null;
  if (!provider || !provider.kind) return null;
  return provider.baseUrl + (provider.kind === "anthropic" ? "/messages" : "/chat/completions");
}

// The policy the call worker for a provider is sent with, and checks that it is
// held to before it will take a key (call-worker.js). The server builds the
// same words (routerCsp() in src/worker.js), and a test checks the two agree.
export function callWorkerPolicy(id) {
  const endpoint = endpointOf(id);
  return endpoint ? `default-src 'none'; script-src 'self'; connect-src ${endpoint}` : null;
}

// account: { provider, key, model }
// ask: {
//   system, maxTokens, temperature, topP, stop: ["text"],     all but system are optional
//   messages: [
//     { role: "user", content: "text" }
//     { role: "user", content: [{ type: "text", text }, { type: "image", url }] }      url is https: or data:
//     { role: "assistant", content: "text", toolCalls: [{ id, name, arguments }] }     arguments is JSON text
//     { role: "tool", id, content: "text" } ],                                          the result of one tool call
//   tools: [{ name, description, parameters }],      functions the model may ask to have called
//   toolChoice: "auto" | "none" | "required" | { name },
//   parallel: false                                   to be asked for one call at a time
// }
// Yields a string for each piece of text. For a tool call it yields
// { tool: { index, id, name, arguments } }: the first piece of a call has its
// id and name, and the arguments arrive as pieces of JSON text.
// Returns { tokensIn, tokensOut, finish }. finish is "stop", "length" when the
// answer ran out of tokens, or "tool_calls" when the model wants tools called.
// Each provider has its own shapes for all of this. They are translated here,
// so that everything outside this file deals with one.

const words = (value) => (typeof value === "string" ? value : "");
const unsupported = (text) => Object.assign(new Error(text), { code: "unsupported" });

// Put what was asked into one known shape, whoever asked.
function readMessages(list) {
  const out = [];
  for (const m of Array.isArray(list) ? list : []) {
    if (!m || typeof m !== "object") continue;
    if (m.role === "tool") out.push({ role: "tool", id: words(m.id), content: words(m.content) });
    else if (m.role === "assistant") {
      const toolCalls = (Array.isArray(m.toolCalls) ? m.toolCalls : [])
        .filter((c) => c && typeof c.name === "string")
        .map((c) => ({
          id: words(c.id),
          name: c.name,
          arguments: words(c.arguments) || "{}",
          ...(typeof c.thoughtSignature === "string" && c.thoughtSignature ? { thoughtSignature: c.thoughtSignature } : {}),
        }));
      out.push({ role: "assistant", content: m.content == null ? "" : String(m.content), toolCalls });
    } else if (Array.isArray(m.content)) {
      out.push({ role: "user", content: m.content.filter((p) => p && ((p.type === "text" && typeof p.text === "string") || (p.type === "image" && typeof p.url === "string"))).map((p) => (p.type === "text" ? { type: "text", text: p.text } : { type: "image", url: p.url })) });
    } else out.push({ role: "user", content: m.content == null ? "" : String(m.content) });
  }
  return out;
}
function readTools(ask) {
  const tools = (Array.isArray(ask.tools) ? ask.tools : []).filter((t) => t && typeof t.name === "string").map((t) => ({
    name: t.name, description: words(t.description), parameters: t.parameters && typeof t.parameters === "object" ? t.parameters : { type: "object", properties: {} },
  }));
  const choice = ask.toolChoice;
  const toolChoice = !tools.length ? null : choice === "auto" || choice === "none" || choice === "required" ? choice : choice && typeof choice === "object" && typeof choice.name === "string" ? { name: choice.name } : null;
  return { tools, toolChoice, parallel: tools.length && typeof ask.parallel === "boolean" ? ask.parallel : null };
}
const parseJson = (text) => { try { const value = JSON.parse(text); return value && typeof value === "object" && !Array.isArray(value) ? value : {}; } catch { return {}; } };

// Anthropic: a message is a list of blocks. A tool call is a block in the
// assistant's message, and its result is a block in the user's next message.
// An image is a block too, as base64 or as an address to fetch.
function forAnthropic(messages) {
  const out = [];
  const add = (role, blocks) => { if (!blocks.length) return; const last = out.at(-1); if (last && last.role === role) last.content.push(...blocks); else out.push({ role, content: blocks }); };
  for (const m of messages) {
    if (m.role === "tool") add("user", [{ type: "tool_result", tool_use_id: m.id, content: m.content }]);
    else if (m.role === "assistant") add("assistant", [...(m.content ? [{ type: "text", text: m.content }] : []), ...m.toolCalls.map((call) => ({ type: "tool_use", id: call.id, name: call.name, input: parseJson(call.arguments) }))]);
    else if (typeof m.content === "string") add("user", m.content ? [{ type: "text", text: m.content }] : []);
    else add("user", m.content.map((part) => {
      if (part.type === "text") return { type: "text", text: part.text };
      const data = /^data:(image\/[a-z0-9.+-]+);base64,(.*)$/is.exec(part.url);
      return { type: "image", source: data ? { type: "base64", media_type: data[1].toLowerCase(), data: data[2] } : { type: "url", url: part.url } };
    }));
  }
  // A message that is one piece of text is sent as plain text.
  return out.map((m) => (m.content.length === 1 && m.content[0].type === "text" ? { role: m.role, content: m.content[0].text } : m));
}

// Anthropic refuses a request that sets no limit, and one that asks for more
// than the model can write. This is the most each can: 64K for the 4.5 models
// and 128K for all those since. Older ones are retired. Checked on 2026-12-28.
const mostFromAnthropic = (model) => (/-4-5(-|$)/.test(String(model)) ? 64000 : 128000);
const DEEPSEEK_MOST = 393216;

// Chat Completions: the shape OpenAI, OpenRouter, DeepSeek, Gemini and Ollama take.
function forChat(messages, system, provider = "") {
  const out = system ? [{ role: "system", content: system }] : [];
  const keepSignature = provider === "gemini" || provider === "openrouter";
  for (const m of messages) {
    if (m.role === "tool") out.push({ role: "tool", tool_call_id: m.id, content: m.content });
    else if (m.role === "assistant") {
      out.push({
        role: "assistant",
        content: m.content || (m.toolCalls.length ? null : ""),
        ...(m.toolCalls.length
          ? {
              tool_calls: m.toolCalls.map((call) => ({
                id: call.id,
                type: "function",
                function: { name: call.name, arguments: call.arguments },
                ...(keepSignature && call.thoughtSignature
                  ? { extra_content: { google: { thought_signature: call.thoughtSignature } } }
                  : {}),
              })),
            }
          : {}),
      });
    } else out.push({ role: "user", content: typeof m.content === "string" ? m.content : m.content.map((part) => (part.type === "text" ? { type: "text", text: part.text } : { type: "image_url", image_url: { url: part.url } })) });
  }
  return out;
}

const makeCallId = () => {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return "builtin_" + crypto.randomUUID().slice(0, 12);
  }
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  return "builtin_" + Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
};

function sanitizeBuiltinSchema(schema, depth = 0, keepDesc = false) {
  if (depth > 4) return { type: "string" };
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) {
    return depth === 0 ? { type: "object", properties: {}, additionalProperties: false } : { type: "string" };
  }
  const out = {};
  if (keepDesc && typeof schema.description === "string" && schema.description) {
    out.description = schema.description.slice(0, 200);
  }
  if (Array.isArray(schema.enum) && schema.enum.length) {
    out.enum = schema.enum.slice(0, 32).filter((v) => typeof v === "string" || typeof v === "number" || typeof v === "boolean");
    if (typeof schema.type === "string") out.type = schema.type;
    return out;
  }
  const type = typeof schema.type === "string" ? schema.type : schema.properties ? "object" : null;
  if (!type) {
    return depth === 0 ? { type: "object", properties: {}, additionalProperties: false } : { type: "string" };
  }
  out.type = type;
  if (type === "object") {
    const props = {};
    if (schema.properties && typeof schema.properties === "object" && !Array.isArray(schema.properties)) {
      for (const [key, val] of Object.entries(schema.properties)) {
        props[key] = sanitizeBuiltinSchema(val, depth + 1, keepDesc);
      }
    }
    out.properties = props;
    if (Array.isArray(schema.required)) {
      const req = schema.required.filter((k) => typeof k === "string" && Object.hasOwn(props, k));
      if (req.length) out.required = req;
    }
    out.additionalProperties = false;
  } else if (type === "array") {
    out.items = sanitizeBuiltinSchema(schema.items, depth + 1, keepDesc);
    if (Number.isInteger(schema.minItems) && schema.minItems >= 0) out.minItems = schema.minItems;
    if (Number.isInteger(schema.maxItems) && schema.maxItems >= 0) out.maxItems = schema.maxItems;
  } else if (type === "number" || type === "integer") {
    if (typeof schema.minimum === "number" && Number.isFinite(schema.minimum)) out.minimum = schema.minimum;
    if (typeof schema.maximum === "number" && Number.isFinite(schema.maximum)) out.maximum = schema.maximum;
  }
  return out;
}

function describeToolForBuiltin(tool) {
  const params = tool.parameters?.properties && typeof tool.parameters.properties === "object" ? tool.parameters.properties : {};
  const required = new Set(Array.isArray(tool.parameters?.required) ? tool.parameters.required : []);
  const sig = Object.entries(params)
    .map(([name, spec]) => {
      const t = (spec && typeof spec.type === "string" ? spec.type : "any") + (Array.isArray(spec?.enum) ? `[${spec.enum.join("|")}]` : "");
      return `${name}${required.has(name) ? "" : "?"}: ${t}`;
    })
    .join(", ");
  const desc = tool.description ? `: ${tool.description.slice(0, 180)}` : "";
  return `- ${tool.name}(${sig})${desc}`;
}

function mergeTurns(turns) {
  const out = [];
  for (const turn of turns) {
    if (!turn || (turn.role !== "user" && turn.role !== "assistant")) continue;
    const content = turn.content;
    if (typeof content === "string" ? !content : (!Array.isArray(content) || !content.length)) continue;
    const prev = out.at(-1);
    if (!prev || prev.role !== turn.role) {
      out.push({ role: turn.role, content });
      continue;
    }
    if (typeof prev.content === "string" && typeof content === "string") {
      prev.content = prev.content + "\n\n" + content;
    } else {
      const toParts = (c) => (typeof c === "string" ? [{ type: "text", value: c }] : c);
      prev.content = [...toParts(prev.content), ...toParts(content)];
    }
  }
  return out;
}

function formatBuiltinError(error) {
  if (error?.name === "QuotaExceededError") {
    return Object.assign(
      new Error("This browser's built-in model ran out of context window for this request. Start a shorter conversation or choose a cloud model."),
      { code: "provider" },
    );
  }
  return error;
}

function extractJsonObject(raw) {
  const text = String(raw ?? "").trim();
  const stripped = text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  for (const candidate of [stripped, text]) {
    if (!candidate) continue;
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
    } catch { /* try substring */ }
  }
  const start = stripped.indexOf("{");
  const end = stripped.lastIndexOf("}");
  if (start >= 0 && end > start) {
    try {
      const parsed = JSON.parse(stripped.slice(start, end + 1));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
    } catch { /* unparseable */ }
  }
  return null;
}

function serializeBuiltinArgs(args) {
  if (typeof args === "string") {
    try {
      const parsed = JSON.parse(args);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return args;
    } catch { /* ignore invalid JSON */ }
    return JSON.stringify(parseJson(args));
  }
  if (args && typeof args === "object" && !Array.isArray(args)) return JSON.stringify(args);
  return "{}";
}

function plainTextTurns(messages, callNames) {
  const turns = [];
  for (const m of messages) {
    if (m.role === "tool") {
      const name = callNames.get(m.id) || "tool";
      turns.push({ role: "user", content: `Tool "${name}" result:\n${m.content}` });
    } else if (m.role === "assistant") {
      const parts = [];
      if (m.content) parts.push(m.content);
      for (const c of m.toolCalls || []) {
        parts.push(JSON.stringify({ action: "tool_call", name: c.name, arguments: parseJson(c.arguments) }));
      }
      turns.push({ role: "assistant", content: parts.join("\n") });
    } else {
      const text = typeof m.content === "string" ? m.content : m.content.map((p) => p.text).join("");
      turns.push({ role: "user", content: text });
    }
  }
  return mergeTurns(turns);
}

function formatBuiltinToolSystem(system, activeTools, toolChoice) {
  const mustCall = toolChoice === "required" || (toolChoice && typeof toolChoice === "object");
  const lines = activeTools.map(describeToolForBuiltin).join("\n");
  const rule = mustCall
    ? `Respond ONLY with valid JSON calling a tool: {"action":"tool_call","name":"<tool>","arguments":{...}}.`
    : `Respond ONLY with valid JSON. Either call a tool: {"action":"tool_call","name":"<tool>","arguments":{...}} or answer the user directly: {"action":"answer","text":"<reply>"}. Call a tool whenever you need information or must act before answering.`;
  const block = `Available tools:\n${lines}\n\n${rule}`;
  return system ? `${system}\n\n${block}` : block;
}

function isSchemaFallbackError(err) {
  return err?.name === "TypeError" || err?.name === "NotSupportedError" || err?.name === "InvalidStateError";
}

async function promptWithFallback(session, lastPrompt, typedSchema, flatSchema, signal) {
  try {
    return await session.prompt(lastPrompt, { responseConstraint: typedSchema, omitResponseConstraintInput: true, signal });
  } catch (err) {
    if (!isSchemaFallbackError(err)) throw err;
  }
  try {
    return await session.prompt(lastPrompt, { responseConstraint: flatSchema, signal });
  } catch (err) {
    if (!isSchemaFallbackError(err)) throw err;
  }
  return await session.prompt(lastPrompt, { signal });
}

export async function* generate(account, ask, signal) {
  const messages = readMessages(ask.messages);
  const { tools, toolChoice, parallel } = readTools(ask);
  const system = ask.system ? String(ask.system) : "";
  // The router has no limit of its own on the length of an answer. null when the
  // site asked for none.
  const maxTokens = Number(ask.maxTokens) >= 1 && Number.isFinite(Number(ask.maxTokens)) ? Math.floor(Number(ask.maxTokens)) : null;
  const usage = { tokensIn: 0, tokensOut: 0, finish: "stop" };
  // Settings a site may set. They are sent to the provider only when the site
  // set them. The browser's built-in model takes no notice of them.
  const temperature = Number.isFinite(ask.temperature) ? Math.min(Math.max(ask.temperature, 0), 2) : null;
  const topP = Number.isFinite(ask.topP) ? Math.min(Math.max(ask.topP, 0), 1) : null;
  const stop = Array.isArray(ask.stop) ? ask.stop.filter((s) => typeof s === "string" && s).slice(0, 4) : [];

  if (account.provider === "builtin") {
    if (messages.some((m) => Array.isArray(m.content) && m.content.some((part) => part.type === "image"))) {
      throw unsupported("This browser's built-in model cannot be given images through the router. Choose another model for that.");
    }
    if (!(await hasBuiltin())) {
      const e = new Error("This browser has no built-in model ready to use.");
      e.code = "provider";
      throw e;
    }
    const lm = LM();
    const callNames = new Map();
    for (const m of messages) {
      if (m.role === "assistant") {
        for (const c of m.toolCalls || []) {
          if (c.id) callNames.set(c.id, c.name);
        }
      }
    }
    const hasToolHistory = messages.some((m) => m.role === "tool" || (m.toolCalls && m.toolCalls.length));
    const activeTools = toolChoice === "none"
      ? []
      : toolChoice && typeof toolChoice === "object"
        ? tools.filter((t) => t.name === toolChoice.name)
        : tools;

    // Case A & B: no active tools (plain text chat, or tool_choice: "none" after tool turns).
    if (!activeTools.length) {
      const turns = hasToolHistory
        ? plainTextTurns(messages, callNames)
        : messages.map((m) => ({
            role: m.role,
            content: typeof m.content === "string" ? m.content : m.content.map((part) => part.text).join(""),
          }));
      const last = turns.at(-1)?.role === "user" ? turns.pop().content : "";
      const session = await lm.create({
        initialPrompts: [...(system ? [{ role: "system", content: system }] : []), ...turns],
        signal,
      }).catch((e) => { throw formatBuiltinError(e); });
      try {
        for await (const piece of session.promptStreaming(last, { signal })) yield piece;
        if (typeof session.inputUsage === "number") usage.tokensIn = session.inputUsage;
      } catch (e) {
        throw formatBuiltinError(e);
      } finally {
        session.destroy?.();
      }
      return usage;
    }

    // Case C Tier 1: native open-loop Prompt API tools (expectedOutputs: ["tool-call"]).
    if (await hasBuiltinTools()) {
      const ToolCallCtor = typeof globalThis.LanguageModelToolCall === "function" ? globalThis.LanguageModelToolCall : null;
      const ToolSuccessCtor = typeof globalThis.LanguageModelToolSuccess === "function" ? globalThis.LanguageModelToolSuccess : null;
      const nativeRaw = [];
      for (const m of messages) {
        if (m.role === "tool") {
          const name = callNames.get(m.id) || "tool";
          const val = ToolSuccessCtor
            ? new ToolSuccessCtor({ callID: m.id, name, result: [{ type: "text", value: m.content }] })
            : { callID: m.id, callId: m.id, name, result: [{ type: "text", value: m.content }] };
          nativeRaw.push({ role: "user", content: [{ type: "tool-response", value: val }] });
        } else if (m.role === "assistant") {
          const parts = [];
          if (m.content) parts.push({ type: "text", value: m.content });
          for (const c of m.toolCalls || []) {
            const input = parseJson(c.arguments);
            const val = ToolCallCtor
              ? new ToolCallCtor({ callID: c.id, name: c.name, input })
              : { callID: c.id, callId: c.id, name: c.name, arguments: input, input };
            parts.push({ type: "tool-call", value: val });
          }
          if (parts.length) nativeRaw.push({ role: "assistant", content: parts });
        } else {
          const text = typeof m.content === "string" ? m.content : m.content.map((p) => p.text).join("");
          nativeRaw.push({ role: "user", content: text });
        }
      }
      const nativeTurns = mergeTurns(nativeRaw);
      const lastTurn = nativeTurns.at(-1)?.role === "user" ? nativeTurns.pop() : null;
      const lastPrompt = !lastTurn ? ""
        : typeof lastTurn.content === "string" ? lastTurn.content
        : [{ role: "user", content: lastTurn.content }];
      const nativeTools = activeTools.map((t) => ({
        name: t.name,
        description: t.description || t.name,
        inputSchema: sanitizeBuiltinSchema(t.parameters, 0, true),
      }));

      let nativeSession = null;
      let yieldedNative = false;
      let fallThroughToTier2 = false;
      try {
        nativeSession = await lm.create({
          expectedInputs: [{ type: "text" }, { type: "tool-response" }],
          expectedOutputs: [{ type: "text" }, { type: "tool-call" }],
          tools: nativeTools,
          initialPrompts: [...(system ? [{ role: "system", content: system }] : []), ...nativeTurns],
          signal,
        });
        const out = await nativeSession.prompt(lastPrompt, { signal });
        if (typeof out === "string") {
          yieldedNative = true;
          yield out;
        } else if (Array.isArray(out)) {
          let toolIndex = 0;
          for (const part of out) {
            if (typeof part === "string") {
              yieldedNative = true;
              yield part;
            } else if (part && part.type === "text") {
              const txt = typeof part.value === "string" ? part.value : typeof part.text === "string" ? part.text : "";
              if (txt) { yieldedNative = true; yield txt; }
            } else if (part && part.type === "tool-call") {
              const tc = part.value && typeof part.value === "object" ? part.value : part;
              const id = String(tc.callID || tc.callId || tc.id || makeCallId());
              const name = String(tc.name || "");
              const rawArgs = tc.arguments !== undefined ? tc.arguments : tc.input;
              const args = serializeBuiltinArgs(rawArgs);
              yieldedNative = true;
              usage.finish = "tool_calls";
              yield { tool: { index: toolIndex++, id, name, arguments: args } };
            }
          }
        }
        if (typeof nativeSession.inputUsage === "number") usage.tokensIn = nativeSession.inputUsage;
        return usage;
      } catch (err) {
        if (!yieldedNative && (err?.name === "TypeError" || err?.name === "NotSupportedError")) {
          fallThroughToTier2 = true;
        } else {
          throw formatBuiltinError(err);
        }
      } finally {
        nativeSession?.destroy?.();
      }
      if (!fallThroughToTier2) return usage;
    }

    // Case C Tier 2: constrained JSON Schema `responseConstraint` fallback (works in shipped Chrome).
    const turns = plainTextTurns(messages, callNames);
    const lastPrompt = turns.at(-1)?.role === "user" ? turns.pop().content : "";
    const toolSystem = formatBuiltinToolSystem(system, activeTools, toolChoice);
    const mustCallTool = toolChoice === "required" || (toolChoice && typeof toolChoice === "object");

    const branches = activeTools.map((t) => ({
      type: "object",
      properties: {
        action: { enum: ["tool_call"] },
        name: { enum: [t.name] },
        arguments: sanitizeBuiltinSchema(t.parameters, 0, false),
      },
      required: ["action", "name", "arguments"],
      additionalProperties: false,
    }));
    if (!mustCallTool) {
      branches.push({
        type: "object",
        properties: {
          action: { enum: ["answer"] },
          text: { type: "string" },
        },
        required: ["action", "text"],
        additionalProperties: false,
      });
    }
    const typedSchema = branches.length === 1 ? branches[0] : { anyOf: branches };
    const names = activeTools.map((t) => t.name);
    const flatSchema = {
      type: "object",
      properties: {
        action: { enum: mustCallTool ? ["tool_call"] : ["answer", "tool_call"] },
        name: { enum: mustCallTool ? names : ["", ...names] },
        arguments: { type: "string" },
        text: { type: "string" },
      },
      required: ["action", "name", "arguments", "text"],
      additionalProperties: false,
    };

    const session = await lm.create({
      initialPrompts: [{ role: "system", content: toolSystem }, ...turns],
      signal,
    }).catch((e) => { throw formatBuiltinError(e); });
    try {
      const raw = await promptWithFallback(session, lastPrompt, typedSchema, flatSchema, signal);
      const parsed = extractJsonObject(raw);
      const isValidToolName = parsed && typeof parsed.name === "string" && names.includes(parsed.name);
      if (parsed && (parsed.action === "tool_call" || (isValidToolName && parsed.arguments !== undefined)) && isValidToolName) {
        usage.finish = "tool_calls";
        yield { tool: { index: 0, id: makeCallId(), name: parsed.name, arguments: serializeBuiltinArgs(parsed.arguments) } };
      } else if (parsed && typeof parsed.text === "string") {
        yield parsed.text;
      } else if (typeof raw === "string" && raw) {
        yield raw;
      }
      if (typeof session.inputUsage === "number") usage.tokensIn = session.inputUsage;
    } catch (e) {
      throw formatBuiltinError(e);
    } finally {
      session.destroy?.();
    }
    return usage;
  }

  const kind = PROVIDERS[account.provider]?.kind;
  if (kind === "anthropic") {
    // Anthropic says how to choose a tool, and whether to ask for one at a time, in one object.
    let choice = toolChoice === "required" ? { type: "any" } : toolChoice === "none" ? { type: "none" } : toolChoice === "auto" ? { type: "auto" } : toolChoice ? { type: "tool", name: toolChoice.name } : null;
    if (parallel === false && (!choice || choice.type !== "none")) choice = { ...(choice || { type: "auto" }), disable_parallel_tool_use: true };
    const response = await fetchWithRetry(endpointOf(account.provider), {
      method: "POST", signal,
      headers: { "content-type": "application/json", "x-api-key": account.key, "anthropic-version": "2023-06-01", "anthropic-dangerous-direct-browser-access": "true" },
      body: JSON.stringify({
        model: account.model, max_tokens: maxTokens ?? mostFromAnthropic(account.model), stream: true, messages: forAnthropic(messages), ...(system ? { system } : {}),
        // Anthropic counts temperature from 0 to 1.
        ...(temperature !== null ? { temperature: Math.min(temperature, 1) } : {}), ...(topP !== null ? { top_p: topP } : {}), ...(stop.length ? { stop_sequences: stop } : {}),
        ...(tools.length ? { tools: tools.map((t) => ({ name: t.name, ...(t.description ? { description: t.description } : {}), input_schema: t.parameters })), ...(choice ? { tool_choice: choice } : {}) } : {}),
      }),
    }, signal);
    if (!response.ok) throw await refuse(response, "Anthropic");
    const callAt = new Map();    // which block of the answer is which tool call
    let baseIn = 0, cacheRead = 0, cacheWrite = 0;
    const applyAnthropicUsage = (u) => {
      if (!u || typeof u !== "object") return;
      if (typeof u.input_tokens === "number") baseIn = u.input_tokens;
      if (typeof u.cache_read_input_tokens === "number") cacheRead = u.cache_read_input_tokens;
      if (typeof u.cache_creation_input_tokens === "number") cacheWrite = u.cache_creation_input_tokens;
      usage.tokensIn = baseIn + cacheRead + cacheWrite;
      if (cacheRead > 0) usage.cacheRead = cacheRead;
      if (cacheWrite > 0) usage.cacheWrite = cacheWrite;
      if (typeof u.output_tokens === "number") usage.tokensOut = u.output_tokens;
      if (typeof u.cost === "number" && Number.isFinite(u.cost) && u.cost >= 0) usage.cost = u.cost;
    };
    for await (const event of events(response)) {
      if (event.type === "content_block_delta" && event.delta?.type === "text_delta") yield event.delta.text;
      else if (event.type === "content_block_start" && event.content_block?.type === "tool_use") {
        callAt.set(event.index, callAt.size);
        yield { tool: { index: callAt.get(event.index), id: String(event.content_block.id || ""), name: String(event.content_block.name || ""), arguments: "" } };
      } else if (event.type === "content_block_delta" && event.delta?.type === "input_json_delta" && callAt.has(event.index)) {
        if (event.delta.partial_json) yield { tool: { index: callAt.get(event.index), arguments: String(event.delta.partial_json) } };
      } else if (event.type === "message_start") {
        if (typeof event.message?.model === "string" && event.message.model && event.message.model !== account.model) usage.model = event.message.model;
        applyAnthropicUsage(event.message?.usage);
      } else if (event.type === "message_delta") {
        applyAnthropicUsage(event.usage);
        const why = event.delta?.stop_reason;
        if (why) usage.finish = why === "tool_use" ? "tool_calls" : why === "max_tokens" ? "length" : "stop";
      } else if (event.type === "error") { const e = new Error("Anthropic: " + (event.error?.message || "error")); e.code = "provider"; throw e; }
    }
    return usage;
  }

  if (kind === "chat") {
    const base = PROVIDERS[account.provider].baseUrl;
    // DeepSeek's models think before they answer unless told not to. With
    // thinking on, a request that has tools is refused unless all the earlier
    // thinking is sent back, and a site is never given that. Thinking also rules
    // out making the model call a tool. So it is turned off.
    const deepseek = account.provider === "deepseek";
    // With no limit sent, a model's own applies. DeepSeek would stop at 8K, so it
    // is asked for the most it allows.
    const most = maxTokens ?? (deepseek ? DEEPSEEK_MOST : null);
    const limit = most === null ? {} : base.includes("api.openai.com") ? { max_completion_tokens: most } : { max_tokens: most };
    const response = await fetchWithRetry(endpointOf(account.provider), {
      method: "POST", signal,
      headers: { "content-type": "application/json", ...(account.key ? { authorization: "Bearer " + account.key } : {}) },
      body: JSON.stringify({
        model: account.model, stream: true, stream_options: { include_usage: true }, ...limit, ...(deepseek ? { thinking: { type: "disabled" } } : {}), messages: forChat(messages, system, account.provider),
        ...(temperature !== null ? { temperature } : {}), ...(topP !== null ? { top_p: topP } : {}), ...(stop.length ? { stop } : {}),
        ...(tools.length ? {
          tools: tools.map((t) => ({ type: "function", function: { name: t.name, ...(t.description ? { description: t.description } : {}), parameters: t.parameters } })),
          ...(toolChoice ? { tool_choice: typeof toolChoice === "string" ? toolChoice : { type: "function", function: { name: toolChoice.name } } } : {}),
          // DeepSeek does not list this setting, so it is not sent there.
          ...(parallel !== null && !deepseek ? { parallel_tool_calls: parallel } : {}),
        } : {}),
      }),
    }, signal);
    if (!response.ok) throw await refuse(response, PROVIDERS[account.provider].name);
    const byId = new Map();      // call.id -> normalized index
    const atIndex = new Map();   // raw call.index -> { index, id }
    let nextIndex = 0;
    let sawTools = false;
    for await (const event of events(response)) {
      const choice = event.choices?.[0];
      const piece = choice?.delta?.content;
      if (piece) yield piece;
      for (const call of Array.isArray(choice?.delta?.tool_calls) ? choice.delta.tool_calls : []) {
        if (!call) continue;
        const callId = call.id ? String(call.id) : "";
        let index;
        if (callId && byId.has(callId)) {
          index = byId.get(callId);
        } else if (Number.isInteger(call.index) && call.index >= 0) {
          const existing = atIndex.get(call.index);
          if (existing && callId && existing.id && existing.id !== callId) {
            // Gemini parallel tool calls can reuse index 0 with distinct ids.
            index = nextIndex++;
            atIndex.set(call.index, { index, id: callId });
          } else if (existing) {
            index = existing.index;
            if (callId && !existing.id) existing.id = callId;
          } else {
            index = call.index;
            nextIndex = Math.max(nextIndex, index + 1);
            atIndex.set(call.index, { index, id: callId });
          }
          if (callId) byId.set(callId, index);
        } else {
          index = callId ? nextIndex++ : Math.max(nextIndex - 1, 0);
          if (callId) byId.set(callId, index);
        }
        sawTools = true;
        const thoughtSignature = typeof call.extra_content?.google?.thought_signature === "string"
          ? call.extra_content.google.thought_signature
          : "";
        yield {
          tool: {
            index,
            ...(callId ? { id: callId } : {}),
            ...(call.function?.name ? { name: String(call.function.name) } : {}),
            arguments: words(call.function?.arguments),
            ...(thoughtSignature ? { thoughtSignature } : {}),
          },
        };
      }
      if (typeof event.model === "string" && event.model && event.model !== account.model) {
        usage.model = event.model;
      }
      const why = choice?.finish_reason;
      if (why) usage.finish = why === "tool_calls" || why === "function_call" ? "tool_calls" : why === "length" ? "length" : "stop";
      if (event.usage) {
        const u = event.usage;
        usage.tokensIn = u.prompt_tokens || 0;
        usage.tokensOut = u.completion_tokens || 0;
        const cr = u.prompt_tokens_details?.cached_tokens || 0;
        const cw = u.prompt_tokens_details?.cache_write_tokens || 0;
        if (cr > 0) usage.cacheRead = cr;
        if (cw > 0) usage.cacheWrite = cw;
        const upstreamCost = typeof u.cost === "number" ? u.cost : u.cost_details?.upstream_inference_cost;
        if (typeof upstreamCost === "number" && Number.isFinite(upstreamCost) && upstreamCost >= 0) {
          usage.cost = upstreamCost;
        }
      }
    }
    if (sawTools && usage.finish === "stop") usage.finish = "tool_calls";
    return usage;
  }

  const e = new Error("The router does not know the provider \"" + account.provider + "\"."); e.code = "provider"; throw e;
}
