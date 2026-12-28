import test from "node:test";
import assert from "node:assert/strict";

import { chatApi } from "../sites/router/chat.js";
import { piContextToOpenAI, createRouterStreamFn } from "../sites/main/pi/router-stream.js";
import { STARTER_FILES, normalizePath, createMemoryWorkspace } from "../sites/main/pi/workspace.js";
import { createPiTools } from "../sites/main/pi/tools.js";
import { buildPreviewSrcdoc, resolveModulePath, rewriteEsmToFactoryBody } from "../sites/main/pi/sandbox.js";

// Minimal EventStream double matching AssistantMessageEventStream semantics
// so tests run offline with zero CDN dependencies.
function createTestEventStream() {
  const queue = [];
  const waiting = [];
  let done = false;
  let resolveFinal;
  const finalPromise = new Promise((r) => { resolveFinal = r; });
  return {
    push(event) {
      if (done) return;
      if (event.type === "done") { done = true; resolveFinal(event.message); }
      else if (event.type === "error") { done = true; resolveFinal(event.error); }
      if (waiting.length) waiting.shift()({ value: event, done: false });
      else queue.push(event);
    },
    end() {
      done = true;
      while (waiting.length) waiting.shift()({ value: undefined, done: true });
    },
    result() { return finalPromise; },
    async *[Symbol.asyncIterator]() {
      for (;;) {
        if (queue.length) yield queue.shift();
        else if (done) return;
        else {
          const next = await new Promise((r) => waiting.push(r));
          if (next.done) return;
          yield next.value;
        }
      }
    },
  };
}

function routerClientFromAnswer(answerFn, modelName = "mock-pi-model") {
  const api = chatApi(answerFn, () => modelName);
  return {
    ready: true,
    router: "https://llmchannel.dev",
    model: { id: "acc-1", provider: "openai", name: modelName, account: "test" },
    chat: {
      completions: {
        async create(body, options) {
          const out = await api.chat.completions.create(body, options);
          if (out && out.error) throw Object.assign(new Error(out.error.message), out.error);
          if (!out || typeof out[Symbol.asyncIterator] !== "function") return out;
          return (async function* () {
            for await (const chunk of out) {
              if (chunk.error) throw Object.assign(new Error(chunk.error.message), chunk.error);
              yield chunk;
            }
          })();
        },
      },
    },
  };
}

test("piContextToOpenAI converts system prompt, images, tool calls, tool results, and omits strict", () => {
  const tools = createPiTools(() => createMemoryWorkspace());
  const payload = piContextToOpenAI({
    systemPrompt: "  Be brief.  ",
    tools,
    messages: [
      { role: "user", content: [{ type: "text", text: "Check" }, { type: "image", mimeType: "image/png", data: "AA==" }], timestamp: 1 },
      { role: "assistant", content: [], stopReason: "error", timestamp: 2 },
      {
        role: "assistant",
        content: [
          { type: "text", text: "Reading math.js" },
          { type: "toolCall", id: "call_1", name: "read", arguments: { path: "math.js" } },
        ],
        stopReason: "toolUse",
        timestamp: 3,
      },
      {
        role: "toolResult",
        toolCallId: "call_1",
        toolName: "read",
        content: [{ type: "text", text: "1 | export..." }, { type: "image", mimeType: "image/jpeg", data: "BB==" }],
        isError: false,
        timestamp: 4,
      },
    ],
  });

  assert.equal(payload.messages[0].role, "system");
  assert.equal(payload.messages[0].content, "Be brief.");
  assert.equal(payload.messages[1].content[1].image_url.url, "data:image/png;base64,AA==");
  // Blank failed assistant turn was omitted
  assert.equal(payload.messages.length, 4);
  assert.equal(payload.messages[2].role, "assistant");
  assert.equal(payload.messages[2].tool_calls[0].function.arguments, '{"path":"math.js"}');
  assert.equal(payload.messages[3].role, "tool");
  assert.equal(payload.messages[3].content, "1 | export...\n[image: image/jpeg]");
  assert.equal(payload.tools.length, tools.length);
  for (const t of payload.tools) {
    assert.equal("strict" in t.function, false);
  }
});

test("createRouterStreamFn streams text and chunked tool calls through real router chatApi", async () => {
  let seenTools = null;
  const limits = [];
  const ai = routerClientFromAnswer(async function* (ask) {
    seenTools = ask.tools;
    limits.push(ask.maxTokens);
    if (ask.messages.some((m) => m.role === "tool")) {
      yield "All fixed.";
      return { usage: { tokensIn: 12, tokensOut: 4, finish: "stop" } };
    }
    yield "Checking ";
    yield { tool: { index: 0, id: "call_read_1", name: "read", arguments: '{"path":' } };
    yield { tool: { index: 0, arguments: '"math.js"}' } };
    return { usage: { tokensIn: 10, tokensOut: 8, finish: "tool_calls" } };
  });

  const streamFn = createRouterStreamFn(() => ai, createTestEventStream);
  const tools = createPiTools(() => createMemoryWorkspace());
  const model = { id: "mock-pi-model", api: "openai-completions", provider: "openai" };

  // Turn 1: text + chunked tool call
  const ctx1 = { systemPrompt: "You are Pi.", tools, messages: [{ role: "user", content: "Read math.js", timestamp: 1 }] };
  const s1 = streamFn(model, ctx1, {});
  const events1 = [];
  for await (const ev of s1) events1.push(ev);
  const res1 = await s1.result();

  assert.equal(seenTools.length, tools.length);
  assert.equal(res1.stopReason, "toolUse");
  assert.equal(res1.usage.input, 10);
  assert.equal(res1.usage.output, 8);
  assert.deepEqual(res1.content[0], { type: "text", text: "Checking " });
  assert.deepEqual(res1.content[1], { type: "toolCall", id: "call_read_1", name: "read", arguments: { path: "math.js" } });
  assert.ok(events1.some((e) => e.type === "toolcall_start"));
  assert.ok(events1.some((e) => e.type === "toolcall_delta"));
  assert.ok(events1.some((e) => e.type === "toolcall_end"));

  // Turn 2: feed AssistantMessage + toolResult back through chatApi
  const ctx2 = {
    ...ctx1,
    messages: [
      ...ctx1.messages,
      res1,
      { role: "toolResult", toolCallId: "call_read_1", toolName: "read", content: [{ type: "text", text: "1 | // ok" }], isError: false, timestamp: 2 },
    ],
  };
  const s2 = streamFn(model, ctx2, { maxTokens: 50000 });
  for await (const _ of s2) { /* drain */ }
  const res2 = await s2.result();
  assert.deepEqual(limits, [undefined, 50000], "no limit unless Pi asks for one, and then the one it asks for");
  assert.equal(res2.stopReason, "stop");
  assert.deepEqual(res2.content, [{ type: "text", text: "All fixed." }]);
});

test("createRouterStreamFn handles abort and disconnected router without throwing", async () => {
  const slowAi = routerClientFromAnswer(async function* (_ask, signal) {
    yield "partial ";
    await new Promise((_, reject) => signal.addEventListener("abort", () => reject(new DOMException("cancelled", "AbortError")), { once: true }));
  });
  const sAbort = createRouterStreamFn(() => slowAi, createTestEventStream);
  const ac = new AbortController();
  const stream = sAbort({ id: "m", api: "openai-completions", provider: "openai" }, { messages: [{ role: "user", content: "hi" }] }, { signal: ac.signal });
  setTimeout(() => ac.abort(), 10);
  for await (const _ of stream) { /* drain */ }
  const aborted = await stream.result();
  assert.equal(aborted.stopReason, "aborted");

  const noAiStream = createRouterStreamFn(() => null, createTestEventStream)({ id: "m" }, { messages: [{ role: "user", content: "hi" }] }, {});
  for await (const _ of noAiStream) { /* drain */ }
  const noGrant = await noAiStream.result();
  assert.equal(noGrant.stopReason, "error");
  assert.equal(noGrant.errorCode, "no-grant");
});

test("workspace path normalization, memory workspace, and Pi tools work cleanly", async () => {
  assert.equal(normalizePath("./dir//file.js"), "dir/file.js");
  for (const bad of ["", "   ", "/abs.js", "../escape.js", "a/../b/../../c.js", "win\\path.js"]) {
    assert.throws(() => normalizePath(bad));
  }

  const ws = createMemoryWorkspace();
  let notifications = 0;
  const unsub = ws.subscribe(() => { notifications++; });

  const sandboxCalls = [];
  const tools = createPiTools(() => ws, {
    runJs: async (code, files, opts) => {
      sandboxCalls.push({ code, files, opts });
      return { ok: true, durationMs: 4, stdout: "ran " + opts.entryPath, stderr: "", result: null };
    },
  });
  const byName = Object.fromEntries(tools.map((t) => [t.name, t]));

  const listed = await byName.ls.execute("1", {});
  assert.ok(listed.content[0].text.includes("math.js"));

  const readRes = await byName.read.execute("2", { path: "math.js", offset: 8, limit: 4 });
  assert.ok(readRes.content[0].text.includes(" 8 | "));
  assert.ok(readRes.content[0].text.includes("more lines"));

  await assert.rejects(() => byName.edit.execute("3", { path: "math.js", oldText: "NON_EXISTENT", newText: "x" }), /Could not find/);

  const edited = await byName.edit.execute("4", {
    path: "math.js",
    oldText: "  // BUG: multiplies by the discount fraction instead of subtracting it from 1.\n  return Math.round(price * (percent / 100) * 100) / 100;",
    newText: "  return Math.round(price * (1 - percent / 100) * 100) / 100;",
  });
  assert.ok(edited.details.diff.some((d) => d.kind === "del"));
  assert.ok(edited.details.diff.some((d) => d.kind === "add"));

  const searched = await byName.grep.execute("5", { pattern: "totalWithTax" });
  assert.ok(searched.content[0].text.includes("math.js:"));
  assert.ok(searched.content[0].text.includes("math.test.js:"));

  await byName.write.execute("6", { path: "notes.txt", content: "hello" });
  assert.equal(await ws.read("notes.txt"), "hello");
  await byName.delete.execute("7", { path: "notes.txt" });
  assert.equal(await ws.exists("notes.txt"), false);

  const runRes = await byName.run_js.execute("8", { path: "math.test.js" });
  assert.ok(runRes.content[0].text.includes("ran math.test.js"));
  assert.equal(sandboxCalls[0].files["math.test.js"], STARTER_FILES["math.test.js"]);

  unsub();
  assert.equal(notifications, 3);
});

test("buildPreviewSrcdoc and ESM rewriter bundle workspace files with zero-network CSP", () => {
  assert.equal(resolveModulePath("sub/a.js", "./b.js"), "sub/b.js");
  assert.equal(resolveModulePath("sub/a.js", "../math.js"), "math.js");
  assert.throws(() => resolveModulePath("math.js", "https://evil.example/x.js"));

  const transformed = rewriteEsmToFactoryBody('import { x as y } from "./m.js";\nexport function f() { return y; }');
  assert.ok(transformed.includes('__import("./m.js")'));
  assert.ok(transformed.includes('__exports["f"] = f;'));

  const html = buildPreviewSrcdoc({
    ...STARTER_FILES,
    "app.js": STARTER_FILES["app.js"] + '\nconsole.log("</script>");\n',
  }, "index.html");
  assert.ok(html.includes("default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'"));
  assert.ok(html.includes("<style>"));
  assert.ok(html.includes('"math.js": async (__exports, __import)'));
  assert.equal(html.includes('href="./style.css"'), false);
  assert.equal(html.includes('src="./app.js"'), false);
  assert.ok(html.includes('<\\/script>'));
});

test("createRouterStreamFn completes multi-turn Gemini tool calls with thought_signature and finish_reason stop", async () => {
  const seenAsks = [];
  const ai = routerClientFromAnswer(async function* (ask) {
    seenAsks.push(ask);
    const toolMsgs = ask.messages.filter((m) => m.role === "tool");
    if (toolMsgs.length === 0) {
      yield {
        tool: {
          index: 0,
          id: "call_ls_1",
          name: "ls",
          arguments: "{}",
          thoughtSignature: "sig_turn_1",
        },
      };
      return { usage: { tokensIn: 10, tokensOut: 4, finish: "stop" } };
    }
    if (toolMsgs.length === 1) {
      yield {
        tool: {
          index: 0,
          id: "call_read_2",
          name: "read",
          arguments: '{"path":"math.js"}',
          thoughtSignature: "sig_turn_2",
        },
      };
      return { usage: { tokensIn: 20, tokensOut: 6, finish: "stop" } };
    }
    yield "Checked math.js.";
    return { usage: { tokensIn: 30, tokensOut: 5, finish: "stop" } };
  }, "gemini-4-hydrogen");

  const streamFn = createRouterStreamFn(() => ai, createTestEventStream);
  const tools = createPiTools(() => createMemoryWorkspace());
  const model = { id: "gemini-4-hydrogen", api: "openai-completions", provider: "gemini" };

  for (const t of tools) {
    assert.equal("additionalProperties" in t.parameters, false);
  }

  const messages = [{ role: "user", content: "Inspect math.js", timestamp: 1 }];
  const s1 = streamFn(model, { systemPrompt: "You are Pi.", tools, messages }, {});
  for await (const _ of s1) { /* drain */ }
  const res1 = await s1.result();
  assert.equal(res1.stopReason, "toolUse");
  assert.equal(res1.content[0].thoughtSignature, "sig_turn_1");

  messages.push(res1, { role: "toolResult", toolCallId: "call_ls_1", toolName: "ls", content: [{ type: "text", text: "math.js" }], isError: false, timestamp: 2 });
  const s2 = streamFn(model, { systemPrompt: "You are Pi.", tools, messages }, {});
  for await (const _ of s2) { /* drain */ }
  const res2 = await s2.result();
  assert.equal(res2.stopReason, "toolUse");
  assert.equal(res2.content[0].thoughtSignature, "sig_turn_2");
  assert.equal(seenAsks[1].messages[1].toolCalls[0].thoughtSignature, "sig_turn_1");

  messages.push(res2, { role: "toolResult", toolCallId: "call_read_2", toolName: "read", content: [{ type: "text", text: "1 | export..." }], isError: false, timestamp: 3 });
  const s3 = streamFn(model, { systemPrompt: "You are Pi.", tools, messages }, {});
  for await (const _ of s3) { /* drain */ }
  const res3 = await s3.result();
  assert.equal(res3.stopReason, "stop");
  assert.equal(seenAsks[2].messages[3].toolCalls[0].thoughtSignature, "sig_turn_2");
  assert.deepEqual(res3.content, [{ type: "text", text: "Checked math.js." }]);
});

test("piContextToOpenAI omits partial toolCalls from errored/aborted assistant messages", () => {
  const payload = piContextToOpenAI({
    messages: [
      { role: "user", content: "Run tests", timestamp: 1 },
      {
        role: "assistant",
        content: [
          { type: "text", text: "Starting..." },
          { type: "toolCall", id: "partial_1", name: "run_js", arguments: {} },
        ],
        stopReason: "aborted",
        timestamp: 2,
      },
      {
        role: "assistant",
        content: [{ type: "toolCall", id: "err_only", name: "ls", arguments: {} }],
        stopReason: "error",
        timestamp: 3,
      },
      { role: "user", content: "Try again", timestamp: 4 },
    ],
  });

  assert.deepEqual(payload.messages, [
    { role: "user", content: "Run tests" },
    { role: "assistant", content: "Starting..." },
    { role: "user", content: "Try again" },
  ]);
});
