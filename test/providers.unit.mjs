// Unit tests for generate() in sites/router/providers.js: what the router sends
// to each kind of provider, and what it makes of the stream that comes back.
// There is no network here. fetch is replaced with a stand-in that records the
// request and answers with a stream the test wrote.
//   node --test test/providers.unit.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { generate, endpointOf, _retry } from "../sites/router/providers.js";

let sent = null;
let reply = [];
globalThis.fetch = async (url, init) => {
  sent = { url: String(url), headers: init.headers, body: JSON.parse(init.body) };
  const text = reply.map((event) => (event.type ? `event: ${event.type}\n` : "") + `data: ${JSON.stringify(event)}\n\n`).join("") + "data: [DONE]\n\n";
  return new Response(text, { status: 200, headers: { "content-type": "text/event-stream" } });
};
async function run(provider, ask, events = []) {
  reply = events;
  const pieces = [];
  const stream = generate({ provider, key: "sk-test", model: "the-model" }, ask);
  for (;;) {
    const { value, done } = await stream.next();
    if (done) return { pieces, result: value, body: sent.body, url: sent.url, headers: sent.headers };
    pieces.push(value);
  }
}

const PNG = "data:image/png;base64,iVBORw0KGgo=";
const weather = { name: "get_weather", description: "The weather in a town.", parameters: { type: "object", properties: { town: { type: "string" } }, required: ["town"] } };
const talk = [
  { role: "user", content: [{ type: "text", text: "What is this?" }, { type: "image", url: PNG }, { type: "image", url: "https://example.com/a.jpg" }] },
  { role: "assistant", content: "Let me look.", toolCalls: [{ id: "c1", name: "get_weather", arguments: '{"town":"Hull"}' }, { id: "c2", name: "get_weather", arguments: '{"town":"York"}' }] },
  { role: "tool", id: "c1", content: "Rain" },
  { role: "tool", id: "c2", content: "Sun" },
  { role: "user", content: "Thanks" },
];

test("plain text goes to each provider as it always did", async () => {
  const ask = { system: "Be brief.", messages: [{ role: "user", content: "Hello" }, { role: "assistant", content: "Hi" }, { role: "user", content: "Again" }], maxTokens: 50 };
  const a = await run("anthropic", ask);
  assert.equal(a.url, "https://api.anthropic.com/v1/messages");
  assert.equal(a.url, endpointOf("anthropic"));
  assert.deepEqual(a.body, { model: "the-model", max_tokens: 50, stream: true, system: "Be brief.", messages: [{ role: "user", content: "Hello" }, { role: "assistant", content: "Hi" }, { role: "user", content: "Again" }] });
  assert.equal(a.headers["x-api-key"], "sk-test");
  const o = await run("openai", ask);
  assert.equal(o.url, "https://api.openai.com/v1/chat/completions");
  assert.deepEqual(o.body, { model: "the-model", stream: true, stream_options: { include_usage: true }, max_completion_tokens: 50, messages: [{ role: "system", content: "Be brief." }, { role: "user", content: "Hello" }, { role: "assistant", content: "Hi" }, { role: "user", content: "Again" }] });
  assert.equal(o.headers.authorization, "Bearer sk-test");
  assert.equal((await run("gemini", ask)).body.max_tokens, 50);
  assert.equal((await run("ollama", ask)).url, "http://localhost:11434/v1/chat/completions");
});

test("Anthropic: images, tool calls and their results become blocks", async () => {
  const { body } = await run("anthropic", { messages: talk, tools: [weather, { name: "now" }] });
  assert.deepEqual(body.messages, [
    { role: "user", content: [
      { type: "text", text: "What is this?" },
      { type: "image", source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgo=" } },
      { type: "image", source: { type: "url", url: "https://example.com/a.jpg" } },
    ] },
    { role: "assistant", content: [
      { type: "text", text: "Let me look." },
      { type: "tool_use", id: "c1", name: "get_weather", input: { town: "Hull" } },
      { type: "tool_use", id: "c2", name: "get_weather", input: { town: "York" } },
    ] },
    // Both results, and the words after them, are one message from the user: Anthropic wants the results together.
    { role: "user", content: [{ type: "tool_result", tool_use_id: "c1", content: "Rain" }, { type: "tool_result", tool_use_id: "c2", content: "Sun" }, { type: "text", text: "Thanks" }] },
  ]);
  assert.deepEqual(body.tools, [
    { name: "get_weather", description: "The weather in a town.", input_schema: weather.parameters },
    { name: "now", input_schema: { type: "object", properties: {} } },
  ]);
  assert.equal(body.tool_choice, undefined);
});

test("Anthropic: how a tool is to be chosen", async () => {
  const choice = async (toolChoice, parallel) => (await run("anthropic", { messages: [{ role: "user", content: "x" }], tools: [weather], toolChoice, parallel })).body.tool_choice;
  assert.deepEqual(await choice("auto"), { type: "auto" });
  assert.deepEqual(await choice("required"), { type: "any" });
  assert.deepEqual(await choice("none"), { type: "none" });
  assert.deepEqual(await choice({ name: "get_weather" }), { type: "tool", name: "get_weather" });
  assert.deepEqual(await choice(undefined, false), { type: "auto", disable_parallel_tool_use: true });
  assert.deepEqual(await choice("required", false), { type: "any", disable_parallel_tool_use: true });
  assert.deepEqual(await choice("none", false), { type: "none" });
  // With no tools, nothing about tools is sent.
  const bare = (await run("anthropic", { messages: [{ role: "user", content: "x" }], toolChoice: "required", parallel: false })).body;
  assert.ok(!("tools" in bare) && !("tool_choice" in bare));
  // Arguments that are not JSON are sent as an empty object, not as broken JSON.
  const odd = await run("anthropic", { messages: [{ role: "user", content: "x" }, { role: "assistant", content: "", toolCalls: [{ id: "c", name: "now", arguments: "not json" }] }, { role: "tool", id: "c", content: "y" }], tools: [{ name: "now" }] });
  assert.deepEqual(odd.body.messages[1], { role: "assistant", content: [{ type: "tool_use", id: "c", name: "now", input: {} }] });
});

test("Anthropic: a tool call in the answer, as it streams", async () => {
  const { pieces, result } = await run("anthropic", { messages: [{ role: "user", content: "x" }], tools: [weather] }, [
    { type: "message_start", message: { usage: { input_tokens: 30 } } },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Looking. " } },
    { type: "content_block_stop", index: 0 },
    { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "toolu_1", name: "get_weather", input: {} } },
    { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: "" } },
    { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"town":' } },
    { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '"Hull"}' } },
    { type: "content_block_start", index: 2, content_block: { type: "tool_use", id: "toolu_2", name: "get_weather", input: {} } },
    { type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: '{"town":"York"}' } },
    { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 12 } },
    { type: "message_stop" },
  ]);
  assert.deepEqual(pieces, [
    "Looking. ",
    { tool: { index: 0, id: "toolu_1", name: "get_weather", arguments: "" } }, { tool: { index: 0, arguments: '{"town":' } }, { tool: { index: 0, arguments: '"Hull"}' } },
    { tool: { index: 1, id: "toolu_2", name: "get_weather", arguments: "" } }, { tool: { index: 1, arguments: '{"town":"York"}' } },
  ]);
  assert.deepEqual(result, { tokensIn: 30, tokensOut: 12, finish: "tool_calls" });
  const cut = await run("anthropic", { messages: [{ role: "user", content: "x" }] }, [{ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Half an" } }, { type: "message_delta", delta: { stop_reason: "max_tokens" }, usage: { output_tokens: 2 } }]);
  assert.equal(cut.result.finish, "length");
  const whole = await run("anthropic", { messages: [{ role: "user", content: "x" }] }, [{ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Done." } }, { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 2 } }]);
  assert.equal(whole.result.finish, "stop");
});

test("Chat Completions providers: images, tools and results in that API's own shapes", async () => {
  const { body } = await run("openai", { system: "Be brief.", messages: talk, tools: [weather, { name: "now" }], toolChoice: { name: "now" }, parallel: false });
  assert.deepEqual(body.messages, [
    { role: "system", content: "Be brief." },
    { role: "user", content: [{ type: "text", text: "What is this?" }, { type: "image_url", image_url: { url: PNG } }, { type: "image_url", image_url: { url: "https://example.com/a.jpg" } }] },
    { role: "assistant", content: "Let me look.", tool_calls: [{ id: "c1", type: "function", function: { name: "get_weather", arguments: '{"town":"Hull"}' } }, { id: "c2", type: "function", function: { name: "get_weather", arguments: '{"town":"York"}' } }] },
    { role: "tool", tool_call_id: "c1", content: "Rain" },
    { role: "tool", tool_call_id: "c2", content: "Sun" },
    { role: "user", content: "Thanks" },
  ]);
  assert.deepEqual(body.tools, [
    { type: "function", function: { name: "get_weather", description: "The weather in a town.", parameters: weather.parameters } },
    { type: "function", function: { name: "now", parameters: { type: "object", properties: {} } } },
  ]);
  assert.deepEqual(body.tool_choice, { type: "function", function: { name: "now" } });
  assert.equal(body.parallel_tool_calls, false);
  assert.equal((await run("openrouter", { messages: [{ role: "user", content: "x" }], tools: [weather], toolChoice: "required" })).body.tool_choice, "required");
  // An assistant message that only made calls has null for its words.
  const only = await run("openai", { messages: [{ role: "user", content: "x" }, { role: "assistant", content: "", toolCalls: [{ id: "c", name: "now", arguments: "{}" }] }, { role: "tool", id: "c", content: "y" }], tools: [{ name: "now" }] });
  assert.equal(only.body.messages[1].content, null);
  const bare = (await run("openai", { messages: [{ role: "user", content: "x" }], toolChoice: "required", parallel: false })).body;
  assert.ok(!("tools" in bare) && !("tool_choice" in bare) && !("parallel_tool_calls" in bare));
});

test("Chat Completions providers: a tool call in the answer, as it streams", async () => {
  const delta = (d, finish_reason = null) => ({ choices: [{ index: 0, delta: d, finish_reason }] });
  const { pieces, result } = await run("openai", { messages: [{ role: "user", content: "x" }], tools: [weather] }, [
    delta({ role: "assistant", content: "Looking. " }),
    delta({ tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "get_weather", arguments: "" } }] }),
    delta({ tool_calls: [{ index: 0, function: { arguments: '{"town":' } }] }),
    delta({ tool_calls: [{ index: 0, function: { arguments: '"Hull"}' } }, { index: 1, id: "call_2", type: "function", function: { name: "get_weather", arguments: '{"town":"York"}' } }] }),
    delta({}, "tool_calls"),
    { choices: [], usage: { prompt_tokens: 40, completion_tokens: 9 } },
  ]);
  assert.deepEqual(pieces, [
    "Looking. ",
    { tool: { index: 0, id: "call_1", name: "get_weather", arguments: "" } }, { tool: { index: 0, arguments: '{"town":' } }, { tool: { index: 0, arguments: '"Hull"}' } },
    { tool: { index: 1, id: "call_2", name: "get_weather", arguments: '{"town":"York"}' } },
  ]);
  assert.deepEqual(result, { tokensIn: 40, tokensOut: 9, finish: "tool_calls" });
  // Some providers give a call an id and no number. The calls are numbered in the order they arrive.
  const unnumbered = await run("gemini", { messages: [{ role: "user", content: "x" }], tools: [weather] }, [
    delta({ tool_calls: [{ id: "a", type: "function", function: { name: "get_weather", arguments: '{"town":"Hull"}' } }] }),
    delta({ tool_calls: [{ id: "b", type: "function", function: { name: "get_weather", arguments: '{"town":"York"}' } }] }, "tool_calls"),
  ]);
  assert.deepEqual(unnumbered.pieces.map((p) => [p.tool.index, p.tool.id]), [[0, "a"], [1, "b"]]);
  assert.equal((await run("openai", { messages: [{ role: "user", content: "x" }] }, [delta({ content: "Half an" }, "length")])).result.finish, "length");
  assert.equal((await run("openai", { messages: [{ role: "user", content: "x" }] }, [delta({ content: "Done." }, "stop")])).result.finish, "stop");
});

test("the browser's built-in model still refuses images and reports missing availability with tools", async () => {
  const prevLm = globalThis.LanguageModel;
  try {
    delete globalThis.LanguageModel;
    const err = async (ask) => { try { await generate({ provider: "builtin" }, ask).next(); return null; } catch (error) { return error; } };
    assert.equal((await err({ messages: [{ role: "user", content: [{ type: "text", text: "x" }, { type: "image", url: PNG }] }] })).code, "unsupported");
    const missing = await err({ messages: [{ role: "user", content: "x" }], tools: [weather] });
    assert.equal(missing.code, "provider");
    assert.match(missing.message, /no built-in model ready/i);
  } finally {
    if (prevLm === undefined) delete globalThis.LanguageModel;
    else globalThis.LanguageModel = prevLm;
  }
});

test("builtin model Tier 1: native Prompt API open-loop tools and multi-turn replay", async () => {
  const prevLm = globalThis.LanguageModel;
  const creates = [];
  const prompts = [];
  globalThis.LanguageModel = {
    async availability(opts) {
      if (opts?.expectedOutputs?.some((o) => o.type === "tool-call")) return "available";
      return "available";
    },
    async create(opts) {
      creates.push(opts);
      const turn = creates.length;
      return {
        inputUsage: 42,
        async prompt(input) {
          prompts.push(input);
          if (turn === 1) {
            return [{ type: "tool-call", value: { callID: "nat_1", name: "get_weather", arguments: { town: "Hull" } } }];
          }
          return [{ type: "text", value: "It is raining in Hull." }];
        },
        destroy() {},
      };
    },
  };
  try {
    const first = [];
    let firstResult;
    const g1 = generate({ provider: "builtin" }, { system: "Be helpful", messages: [{ role: "user", content: "Weather?" }], tools: [weather] });
    for (;;) {
      const { value, done } = await g1.next();
      if (done) { firstResult = value; break; }
      first.push(value);
    }
    assert.deepEqual(first, [{ tool: { index: 0, id: "nat_1", name: "get_weather", arguments: '{"town":"Hull"}' } }]);
    assert.equal(firstResult.finish, "tool_calls");
    assert.equal(firstResult.tokensIn, 42);
    assert.equal(creates[0].tools[0].name, "get_weather");
    assert.deepEqual(creates[0].tools[0].inputSchema.required, ["town"]);

    const second = [];
    let secondResult;
    const g2 = generate({ provider: "builtin" }, {
      system: "Be helpful",
      messages: [
        { role: "user", content: "Weather?" },
        { role: "assistant", content: "", toolCalls: [{ id: "nat_1", name: "get_weather", arguments: '{"town":"Hull"}' }] },
        { role: "tool", id: "nat_1", content: "Rain" },
      ],
      tools: [weather],
    });
    for (;;) {
      const { value, done } = await g2.next();
      if (done) { secondResult = value; break; }
      second.push(value);
    }
    assert.deepEqual(second, ["It is raining in Hull."]);
    assert.equal(secondResult.finish, "stop");
    assert.equal(creates[1].initialPrompts[1].role, "user");
    assert.equal(creates[1].initialPrompts[2].role, "assistant");
    assert.equal(creates[1].initialPrompts[2].content[0].type, "tool-call");
    assert.equal(prompts[1][0].role, "user");
    assert.equal(prompts[1][0].content[0].type, "tool-response");
  } finally {
    if (prevLm === undefined) delete globalThis.LanguageModel;
    else globalThis.LanguageModel = prevLm;
  }
});

test("builtin model Tier 2: Chrome responseConstraint JSON Schema fallback, NotSupportedError fallback, toolChoice none, and QuotaExceededError", async () => {
  const prevLm = globalThis.LanguageModel;
  const calls = [];
  globalThis.LanguageModel = {
    async availability(opts) {
      if (opts?.expectedOutputs?.some((o) => o.type === "tool-call")) return "unavailable";
      return "available";
    },
    async create(opts) {
      calls.push({ kind: "create", opts });
      return {
        inputUsage: 18,
        async prompt(input, promptOpts) {
          calls.push({ kind: "prompt", input, promptOpts });
          const hasToolResult = opts.initialPrompts?.some((p) => p.role === "user" && /Tool "get_weather" result/.test(String(p.content)))
            || /Tool "get_weather" result/.test(String(input));
          if (hasToolResult) {
            return JSON.stringify({ action: "answer", text: "It is raining in Hull." });
          }
          return JSON.stringify({ action: "tool_call", name: "get_weather", arguments: { town: "Hull" } });
        },
        async *promptStreaming(input) {
          calls.push({ kind: "stream", input });
          yield "Done without tools.";
        },
        destroy() {},
      };
    },
  };
  try {
    // 1. First turn picks tool via responseConstraint anyOf
    const turn1 = [];
    let res1;
    const g1 = generate({ provider: "builtin" }, { messages: [{ role: "user", content: "Weather in Hull?" }], tools: [weather] });
    for (;;) {
      const { value, done } = await g1.next();
      if (done) { res1 = value; break; }
      turn1.push(value);
    }
    assert.equal(turn1.length, 1);
    assert.equal(turn1[0].tool.name, "get_weather");
    assert.equal(turn1[0].tool.arguments, '{"town":"Hull"}');
    assert.equal(res1.finish, "tool_calls");
    const firstConstraint = calls.find((c) => c.kind === "prompt").promptOpts.responseConstraint;
    assert.ok(Array.isArray(firstConstraint.anyOf) && firstConstraint.anyOf.length === 2);

    // 2. Follow-up turn returns final answer
    const turn2 = [];
    let res2;
    const g2 = generate({ provider: "builtin" }, {
      messages: [
        { role: "user", content: "Weather in Hull?" },
        { role: "assistant", content: "", toolCalls: [{ id: "b_1", name: "get_weather", arguments: '{"town":"Hull"}' }] },
        { role: "tool", id: "b_1", content: "Rain, 9C" },
      ],
      tools: [weather],
    });
    for (;;) {
      const { value, done } = await g2.next();
      if (done) { res2 = value; break; }
      turn2.push(value);
    }
    assert.deepEqual(turn2, ["It is raining in Hull."]);
    assert.equal(res2.finish, "stop");

    // 3. NotSupportedError on typed anyOf falls back to flat schema with stringified arguments
    globalThis.LanguageModel.create = async () => ({
      async prompt(_input, promptOpts) {
        if (promptOpts?.responseConstraint?.anyOf) {
          throw new DOMException("anyOf unsupported", "NotSupportedError");
        }
        return JSON.stringify({ action: "tool_call", name: "get_weather", arguments: '{"town":"York"}', text: "" });
      },
      destroy() {},
    });
    const turn3 = [];
    const g3 = generate({ provider: "builtin" }, { messages: [{ role: "user", content: "York?" }], tools: [weather] });
    for (;;) {
      const { value, done } = await g3.next();
      if (done) break;
      turn3.push(value);
    }
    assert.equal(turn3[0].tool.name, "get_weather");
    assert.equal(turn3[0].tool.arguments, '{"town":"York"}');

    // 4. toolChoice: "none" with tool history streams text via promptStreaming
    let streamedInput = null;
    globalThis.LanguageModel.create = async () => ({
      async *promptStreaming(input) {
        streamedInput = input;
        yield "Summary.";
      },
      destroy() {},
    });
    const turn4 = [];
    const g4 = generate({ provider: "builtin" }, {
      messages: [
        { role: "user", content: "York?" },
        { role: "assistant", content: "", toolCalls: [{ id: "b_2", name: "get_weather", arguments: '{"town":"York"}' }] },
        { role: "tool", id: "b_2", content: "Sunny" },
      ],
      tools: [weather],
      toolChoice: "none",
    });
    for (;;) {
      const { value, done } = await g4.next();
      if (done) break;
      turn4.push(value);
    }
    assert.deepEqual(turn4, ["Summary."]);
    assert.match(streamedInput, /Tool "get_weather" result/);

    // 5. QuotaExceededError surfaces a friendly context-window error
    globalThis.LanguageModel.create = async () => { throw new DOMException("Input too large", "QuotaExceededError"); };
    let quotaErr = null;
    try { await generate({ provider: "builtin" }, { messages: [{ role: "user", content: "hi" }], tools: [weather] }).next(); } catch (e) { quotaErr = e; }
    assert.equal(quotaErr?.code, "provider");
    assert.match(quotaErr?.message, /context window/i);
  } finally {
    if (prevLm === undefined) delete globalThis.LanguageModel;
    else globalThis.LanguageModel = prevLm;
  }
});

test("Gemini transient 503 array errors retry with backoff, respect AbortSignal, and fail immediately on 400", async () => {
  const prevFetch = globalThis.fetch;
  const prevDelays = [..._retry.delays];
  const prevJitter = _retry.jitter;
  _retry.delays = [1, 1, 1];
  _retry.jitter = 0;

  try {
    // 1. Retries twice on 503 array error and succeeds on 3rd attempt
    let attempts = 0;
    globalThis.fetch = async () => {
      attempts++;
      if (attempts < 3) {
        return new Response(JSON.stringify([{ error: { code: 503, message: "This model is currently experiencing high demand.", status: "UNAVAILABLE" } }]), { status: 503 });
      }
      return new Response('data: {"choices":[{"index":0,"delta":{"content":"Recovered"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      });
    };
    const pieces = [];
    const g1 = generate({ provider: "gemini", key: "k", model: "gemini-2.5-flash" }, { messages: [{ role: "user", content: "hi" }] });
    for (;;) {
      const { value, done } = await g1.next();
      if (done) break;
      pieces.push(value);
    }
    assert.equal(attempts, 3);
    assert.deepEqual(pieces, ["Recovered"]);

    // 2. Persistent 503 exhausts retries and surfaces Gemini array error detail + httpStatus 503
    attempts = 0;
    globalThis.fetch = async () => {
      attempts++;
      return new Response(JSON.stringify([{ error: { code: 503, message: "This model is currently experiencing high demand.", status: "UNAVAILABLE" } }]), { status: 503 });
    };
    let err503 = null;
    try { await generate({ provider: "gemini", key: "k", model: "gemini-2.5-flash" }, { messages: [{ role: "user", content: "hi" }] }).next(); } catch (e) { err503 = e; }
    assert.equal(attempts, 4);
    assert.equal(err503?.code, "provider");
    assert.equal(err503?.httpStatus, 503);
    assert.match(err503?.message, /Google Gemini answered 503: This model is currently experiencing high demand/);

    // 3. AbortSignal stops waiting during retry backoff
    _retry.delays = [500, 500, 500];
    attempts = 0;
    const ac = new AbortController();
    globalThis.fetch = async () => {
      attempts++;
      setTimeout(() => ac.abort(new DOMException("cancelled", "AbortError")), 15);
      return new Response(JSON.stringify([{ error: { code: 503, message: "Overloaded" } }]), { status: 503 });
    };
    let abortErr = null;
    try { await generate({ provider: "gemini", key: "k", model: "gemini-2.5-flash" }, { messages: [{ role: "user", content: "hi" }] }, ac.signal).next(); } catch (e) { abortErr = e; }
    assert.equal(attempts, 1);
    assert.equal(abortErr?.name, "AbortError");

    // 4. Non-retryable 400 fails immediately with parsed array error
    _retry.delays = [1, 1, 1];
    attempts = 0;
    globalThis.fetch = async () => {
      attempts++;
      return new Response(JSON.stringify([{ error: { code: 400, message: "Invalid argument in payload" } }]), { status: 400 });
    };
    let err400 = null;
    try { await generate({ provider: "gemini", key: "k", model: "gemini-2.5-flash" }, { messages: [{ role: "user", content: "hi" }] }).next(); } catch (e) { err400 = e; }
    assert.equal(attempts, 1);
    assert.equal(err400?.code, "provider");
    assert.equal(err400?.httpStatus, 400);
    assert.match(err400?.message, /Invalid argument in payload/);
  } finally {
    globalThis.fetch = prevFetch;
    _retry.delays = prevDelays;
    _retry.jitter = prevJitter;
  }
});

test("what is not a message, a tool or an image is left out before anything is sent", async () => {
  const { body } = await run("openai", {
    messages: [null, 7, { role: "user", content: [{ type: "text", text: "hi" }, { type: "video", url: "x" }, { type: "image" }, null] }, { role: "assistant", content: null, toolCalls: [null, { id: 1 }] }],
    tools: [null, { description: "no name" }, { name: "ok", parameters: "not an object" }],
  });
  assert.deepEqual(body.messages, [{ role: "user", content: [{ type: "text", text: "hi" }] }, { role: "assistant", content: "" }]);
  assert.deepEqual(body.tools, [{ type: "function", function: { name: "ok", parameters: { type: "object", properties: {} } } }]);
});

test("Gemini: preserves extra_content.google.thought_signature, normalizes finish_reason stop with tool_calls, and isolates signature replay by provider", async () => {
  const delta = (d, finish_reason = null) => ({ choices: [{ index: 0, delta: d, finish_reason }] });
  const { pieces, result } = await run("gemini", { messages: [{ role: "user", content: "x" }], tools: [weather] }, [
    delta({
      tool_calls: [{
        index: 0,
        id: "call_g1",
        type: "function",
        function: { name: "get_weather", arguments: '{"town":"Hull"}' },
        extra_content: { google: { thought_signature: "sig_hull" } },
      }],
    }),
    delta({
      tool_calls: [{
        index: 0,
        id: "call_g2",
        type: "function",
        function: { name: "get_weather", arguments: '{"town":"York"}' },
        extra_content: { google: { thought_signature: "sig_york" } },
      }],
    }, "stop"),
  ]);
  assert.deepEqual(pieces, [
    { tool: { index: 0, id: "call_g1", name: "get_weather", arguments: '{"town":"Hull"}', thoughtSignature: "sig_hull" } },
    { tool: { index: 1, id: "call_g2", name: "get_weather", arguments: '{"town":"York"}', thoughtSignature: "sig_york" } },
  ]);
  assert.equal(result.finish, "tool_calls");

  const replay = [
    { role: "user", content: "Weather?" },
    {
      role: "assistant",
      content: "",
      toolCalls: [{ id: "call_g1", name: "get_weather", arguments: '{"town":"Hull"}', thoughtSignature: "sig_hull" }],
    },
    { role: "tool", id: "call_g1", content: "Cloudy" },
  ];
  const geminiReq = await run("gemini", { messages: replay, tools: [weather] });
  assert.deepEqual(geminiReq.body.messages[1].tool_calls[0].extra_content, { google: { thought_signature: "sig_hull" } });

  const openrouterReq = await run("openrouter", { messages: replay, tools: [weather] });
  assert.deepEqual(openrouterReq.body.messages[1].tool_calls[0].extra_content, { google: { thought_signature: "sig_hull" } });

  const openaiReq = await run("openai", { messages: replay, tools: [weather] });
  assert.equal("extra_content" in openaiReq.body.messages[1].tool_calls[0], false);

  const ollamaReq = await run("ollama", { messages: replay, tools: [weather] });
  assert.equal("extra_content" in ollamaReq.body.messages[1].tool_calls[0], false);
});

test("providers.js extracts Anthropic cache tokens, OpenAI/Gemini cached_tokens, and OpenRouter cost/model", async () => {
  const anthro = await run("anthropic", { messages: [{ role: "user", content: "hi" }] }, [
    { type: "message_start", message: { usage: { input_tokens: 120, cache_read_input_tokens: 400, cache_creation_input_tokens: 80 } } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ok" } },
    { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 15 } },
  ]);
  assert.deepEqual(anthro.result, { tokensIn: 600, tokensOut: 15, cacheRead: 400, cacheWrite: 80, finish: "stop" });

  const or = await run("openrouter", { messages: [{ role: "user", content: "hi" }] }, [
    { model: "anthropic/claude-sonnet-5-5", choices: [{ index: 0, delta: { content: "hi" }, finish_reason: "stop" }] },
    {
      model: "anthropic/claude-sonnet-5-5",
      choices: [],
      usage: { prompt_tokens: 300, completion_tokens: 50, cost: 0.0018, prompt_tokens_details: { cached_tokens: 100 } },
    },
  ]);
  assert.deepEqual(or.result, {
    tokensIn: 300,
    tokensOut: 50,
    cacheRead: 100,
    cost: 0.0018,
    model: "anthropic/claude-sonnet-5-5",
    finish: "stop",
  });
});

test("DeepSeek: a request goes to its own address with thinking off, in the shape it documents", async () => {
  const { body, url, headers } = await run("deepseek", { system: "Be brief.", messages: talk, tools: [weather], toolChoice: "required", parallel: false, maxTokens: 50, temperature: 0.3 });
  assert.equal(url, "https://api.deepseek.com/chat/completions");
  assert.equal(url, endpointOf("deepseek"));
  assert.equal(headers.authorization, "Bearer sk-test");
  // DeepSeek thinks unless told not to. Then it wants its reasoning sent back
  // whenever there are tools, which a site is never given, and refuses "required".
  assert.deepEqual(body.thinking, { type: "disabled" });
  assert.equal(body.tool_choice, "required");
  assert.equal(body.max_tokens, 50);
  assert.equal(body.temperature, 0.3);
  assert.equal("parallel_tool_calls" in body, false);
  assert.deepEqual(body.messages[1].content[1], { type: "image_url", image_url: { url: PNG } });
  assert.equal(body.messages[2].tool_calls.length, 2);
  // No other provider is sent DeepSeek's own setting.
  for (const other of ["openai", "openrouter", "gemini", "ollama"]) {
    assert.equal("thinking" in (await run(other, { messages: [{ role: "user", content: "x" }] })).body, false, other);
  }
});

test("DeepSeek: text, tool calls and cached tokens are read from its stream", async () => {
  const { pieces, result } = await run("deepseek", { messages: [{ role: "user", content: "x" }], tools: [weather] }, [
    { model: "the-model", choices: [{ index: 0, delta: { role: "assistant", content: "Looking." }, finish_reason: null }], usage: null },
    { model: "the-model", choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "c1", type: "function", function: { name: "get_weather", arguments: "" } }] }, finish_reason: null }], usage: null },
    { model: "the-model", choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '{"town":"Hull"}' } }] }, finish_reason: null }], usage: null },
    { model: "the-model", choices: [{ index: 0, delta: { content: "" }, finish_reason: "tool_calls" }], usage: { prompt_tokens: 100, completion_tokens: 9, total_tokens: 109, prompt_tokens_details: { cached_tokens: 64 }, prompt_cache_hit_tokens: 64, prompt_cache_miss_tokens: 36 } },
  ]);
  assert.deepEqual(pieces, ["Looking.", { tool: { index: 0, id: "c1", name: "get_weather", arguments: "" } }, { tool: { index: 0, arguments: '{"town":"Hull"}' } }]);
  assert.deepEqual(result, { tokensIn: 100, tokensOut: 9, cacheRead: 64, finish: "tool_calls" });
});

test("the router puts no limit of its own on the length of an answer", async () => {
  const messages = [{ role: "user", content: "Write a long file." }];
  const limits = ({ body }) => ({ max_tokens: body.max_tokens, max_completion_tokens: body.max_completion_tokens });
  // What a site asks for is passed on, however large.
  assert.equal(limits(await run("anthropic", { messages, maxTokens: 100000 })).max_tokens, 100000);
  assert.equal(limits(await run("openai", { messages, maxTokens: 100000 })).max_completion_tokens, 100000);
  assert.equal(limits(await run("gemini", { messages, maxTokens: 50000.7 })).max_tokens, 50000);
  // When a site asks for no limit, none is sent, and the model's own applies.
  for (const id of ["openai", "openrouter", "gemini", "ollama"]) {
    assert.deepEqual(limits(await run(id, { messages })), { max_tokens: undefined, max_completion_tokens: undefined }, id);
  }
  // DeepSeek stops at 8K unless told otherwise, so it is asked for the most it allows.
  assert.equal(limits(await run("deepseek", { messages })).max_tokens, 393216);
});

test("Anthropic must be given a limit, so it is given the most the model can write", async () => {
  const most = async (model) => {
    await generate({ provider: "anthropic", key: "k", model }, { messages: [{ role: "user", content: "x" }] }).next();
    return sent.body.max_tokens;
  };
  assert.equal(await most("claude-sonnet-5-5"), 128000);
  assert.equal(await most("claude-opus-4-6"), 128000);
  assert.equal(await most("claude-haiku-4-5"), 64000);
  assert.equal(await most("claude-opus-4-5-20251101"), 64000);
});
