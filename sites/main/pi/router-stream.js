// Bridge between @mariozechner/pi-agent-core (StreamFn) and Port Authority's
// AI Router (ai.chat.completions.create over a MessagePort).
//
// Zero network calls happen here: the page holds a MessagePort into the
// isolated router origin, which calls the user's selected provider.

const ZERO_COST = Object.freeze({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 });
const zeroUsage = () => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { ...ZERO_COST } });

function userContentToOpenAI(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return String(content ?? "");
  const parts = [];
  for (const part of content) {
    if (!part || typeof part !== "object") continue;
    if (part.type === "text" && typeof part.text === "string") {
      parts.push({ type: "text", text: part.text });
    } else if (part.type === "image" && typeof part.data === "string" && typeof part.mimeType === "string") {
      parts.push({ type: "image_url", image_url: { url: `data:${part.mimeType};base64,${part.data}` } });
    }
  }
  return parts.length ? parts : "";
}

function toolResultContentToText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return String(content ?? "");
  const lines = [];
  for (const part of content) {
    if (!part || typeof part !== "object") continue;
    if (part.type === "text" && typeof part.text === "string") lines.push(part.text);
    else if (part.type === "image") lines.push(`[image: ${part.mimeType || "binary"}]`);
  }
  return lines.join("\n") || "(empty tool output)";
}

/**
 * Converts a pi-agent-core Context snapshot into the Chat Completions payload
 * accepted by sites/router/chat.js (`readRequest()`).
 */
export function piContextToOpenAI(context) {
  const messages = [];
  if (typeof context?.systemPrompt === "string" && context.systemPrompt.trim()) {
    messages.push({ role: "system", content: context.systemPrompt.trim() });
  }

  for (const m of context?.messages || []) {
    if (!m || typeof m !== "object") continue;
    if (m.role === "user") {
      messages.push({ role: "user", content: userContentToOpenAI(m.content) });
      continue;
    }
    if (m.role === "assistant") {
      const failed = m.stopReason === "error" || m.stopReason === "aborted";
      const textParts = [];
      const toolCalls = [];
      for (const block of Array.isArray(m.content) ? m.content : []) {
        if (!block || typeof block !== "object") continue;
        if (block.type === "text" && typeof block.text === "string" && block.text) {
          textParts.push(block.text);
        } else if (!failed && block.type === "toolCall" && typeof block.name === "string") {
          let serialized = "{}";
          try {
            serialized = typeof block.arguments === "string"
              ? block.arguments
              : JSON.stringify(block.arguments ?? {});
          } catch {
            serialized = "{}";
          }
          toolCalls.push({
            id: String(block.id || `call_${toolCalls.length + 1}`),
            type: "function",
            function: { name: block.name, arguments: serialized },
            ...(typeof block.thoughtSignature === "string" && block.thoughtSignature
              ? { extra_content: { google: { thought_signature: block.thoughtSignature } } }
              : {}),
          });
        }
      }
      // Drop blank errored/aborted assistant shells (and never replay partial
      // tool calls from failed turns without matching tool results).
      const text = textParts.join("");
      if (failed && !text) {
        continue;
      }
      messages.push({
        role: "assistant",
        content: toolCalls.length ? (text || null) : text,
        ...(toolCalls.length ? { tool_calls: toolCalls } : {}),
      });
      continue;
    }
    if (m.role === "toolResult") {
      messages.push({
        role: "tool",
        tool_call_id: String(m.toolCallId || "call_unknown"),
        content: toolResultContentToText(m.content),
      });
    }
  }

  const tools = [];
  for (const tool of context?.tools || []) {
    if (!tool || typeof tool.name !== "string") continue;
    tools.push({
      type: "function",
      function: {
        name: tool.name,
        ...(typeof tool.description === "string" && tool.description ? { description: tool.description } : {}),
        ...(tool.parameters && typeof tool.parameters === "object" ? { parameters: tool.parameters } : {}),
      },
    });
  }

  return { messages, tools };
}

function snapshotPartial(partial) {
  return {
    ...partial,
    content: partial.content.map((block) => (
      block.type === "toolCall"
        ? { ...block, arguments: block.arguments && typeof block.arguments === "object" ? { ...block.arguments } : block.arguments }
        : { ...block }
    )),
    usage: { ...partial.usage, cost: { ...partial.usage.cost } },
  };
}

function parseToolArgs(raw) {
  if (!raw || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
    return { value: parsed };
  } catch {
    return { _raw: raw };
  }
}

function mapStopReason(finishReason, hasToolCalls) {
  if (finishReason === "length") return "length";
  if (finishReason === "tool_calls" || hasToolCalls) return "toolUse";
  return "stop";
}

/**
 * Builds a pi-agent-core `StreamFn` backed by Port Authority's AI Router.
 * Per the StreamFn contract, this never throws or returns a rejected promise;
 * failures become terminal `{ type: "error", reason, error }` events.
 */
export function createRouterStreamFn(getAi, createStream, { maxTokens = 4000 } = {}) {
  return function routerStreamFn(model, context, options = {}) {
    const stream = createStream();

    (async () => {
      const partial = {
        role: "assistant",
        content: [],
        api: model?.api || "openai-completions",
        provider: model?.provider || "port-authority",
        model: model?.id || "router",
        usage: zeroUsage(),
        stopReason: "stop",
        timestamp: Date.now(),
      };

      let textSlot = null;
      const toolSlots = new Map();
      const indexToSlotKey = new Map();
      const idToSlotKey = new Map();
      let nextToolKey = 0;

      const closeOpenText = () => {
        if (!textSlot) return;
        const idx = textSlot.contentIndex;
        const text = partial.content[idx]?.text || "";
        textSlot = null;
        stream.push({ type: "text_end", contentIndex: idx, content: text, partial: snapshotPartial(partial) });
      };

      const closeOpenTools = () => {
        for (const slot of toolSlots.values()) {
          if (slot.closed) continue;
          slot.closed = true;
          const toolCall = {
            type: "toolCall",
            id: slot.id || `call_${slot.index + 1}`,
            name: slot.name,
            arguments: parseToolArgs(slot.rawArgs),
            ...(slot.thoughtSignature ? { thoughtSignature: slot.thoughtSignature } : {}),
          };
          partial.content[slot.contentIndex] = toolCall;
          stream.push({ type: "toolcall_end", contentIndex: slot.contentIndex, toolCall, partial: snapshotPartial(partial) });
        }
      };

      try {
        const ai = typeof getAi === "function" ? getAi() : getAi;
        if (!ai || !ai.ready) {
          throw Object.assign(new Error("This site is not connected to a model. Ask the person to choose one."), {
            code: "no-grant",
            status: 401,
          });
        }

        const { messages, tools } = piContextToOpenAI(context);
        const requestedMax = Number.isFinite(options?.maxTokens) && options.maxTokens > 0
          ? Math.min(Math.floor(options.maxTokens), 4000)
          : maxTokens;

        const body = {
          messages,
          stream: true,
          stream_options: { include_usage: true },
          max_completion_tokens: requestedMax,
          ...(tools.length ? { tools, tool_choice: "auto" } : {}),
        };

        const createOptions = options?.signal ? { signal: options.signal } : {};
        const routerStream = await ai.chat.completions.create(body, createOptions);

        let started = false;
        let finishReason = null;

        for await (const chunk of routerStream) {
          if (chunk.model) {
            partial.model = chunk.model;
            partial.responseModel = chunk.model;
          }
          if (!started) {
            started = true;
            stream.push({ type: "start", partial: snapshotPartial(partial) });
          }
          if (chunk.usage) {
            const input = chunk.usage.prompt_tokens || 0;
            const output = chunk.usage.completion_tokens || 0;
            const totalTokens = chunk.usage.total_tokens || input + output;
            partial.usage = { input, output, cacheRead: 0, cacheWrite: 0, totalTokens, cost: { ...ZERO_COST } };
          }
          const choice = chunk.choices?.[0];
          if (!choice) continue;
          if (choice.finish_reason) finishReason = choice.finish_reason;

          const delta = choice.delta || {};
          if (typeof delta.content === "string" && delta.content.length > 0) {
            if (!textSlot) {
              const contentIndex = partial.content.length;
              partial.content.push({ type: "text", text: "" });
              textSlot = { contentIndex };
              stream.push({ type: "text_start", contentIndex, partial: snapshotPartial(partial) });
            }
            partial.content[textSlot.contentIndex].text += delta.content;
            stream.push({
              type: "text_delta",
              contentIndex: textSlot.contentIndex,
              delta: delta.content,
              partial: snapshotPartial(partial),
            });
          }

          if (Array.isArray(delta.tool_calls)) {
            closeOpenText();
            for (const tc of delta.tool_calls) {
              const rawIndex = Number.isInteger(tc.index) ? tc.index : 0;
              const tcId = tc.id ? String(tc.id) : "";
              let slotKey = tcId && idToSlotKey.has(tcId) ? idToSlotKey.get(tcId) : indexToSlotKey.get(rawIndex);
              let slot = slotKey !== undefined ? toolSlots.get(slotKey) : undefined;
              if (slot && tcId && slot.hasExplicitId && tcId !== slot.id && !idToSlotKey.has(tcId)) {
                slot = undefined;
              }
              const sig = typeof tc.extra_content?.google?.thought_signature === "string"
                ? tc.extra_content.google.thought_signature
                : "";
              if (!slot) {
                slotKey = nextToolKey++;
                indexToSlotKey.set(rawIndex, slotKey);
                if (tcId) idToSlotKey.set(tcId, slotKey);
                const contentIndex = partial.content.length;
                const id = tcId || `call_${slotKey + 1}`;
                const name = tc.function?.name ? String(tc.function.name) : "";
                slot = {
                  index: slotKey,
                  contentIndex,
                  id,
                  hasExplicitId: !!tcId,
                  name,
                  rawArgs: "",
                  thoughtSignature: sig,
                  closed: false,
                };
                toolSlots.set(slotKey, slot);
                partial.content.push({
                  type: "toolCall",
                  id,
                  name,
                  arguments: {},
                  ...(sig ? { thoughtSignature: sig } : {}),
                });
                stream.push({ type: "toolcall_start", contentIndex, partial: snapshotPartial(partial) });
              } else {
                if (tcId) {
                  slot.id = tcId;
                  slot.hasExplicitId = true;
                  partial.content[slot.contentIndex].id = slot.id;
                  idToSlotKey.set(tcId, slotKey);
                }
                if (tc.function?.name) {
                  slot.name = String(tc.function.name);
                  partial.content[slot.contentIndex].name = slot.name;
                }
                if (sig) {
                  slot.thoughtSignature = sig;
                  partial.content[slot.contentIndex].thoughtSignature = sig;
                }
              }
              const argDelta = tc.function?.arguments;
              if (typeof argDelta === "string" && argDelta.length > 0) {
                slot.rawArgs += argDelta;
                stream.push({
                  type: "toolcall_delta",
                  contentIndex: slot.contentIndex,
                  delta: argDelta,
                  partial: snapshotPartial(partial),
                });
              }
            }
          }
        }

        if (!started) {
          stream.push({ type: "start", partial: snapshotPartial(partial) });
        }
        closeOpenText();
        closeOpenTools();

        const stopReason = mapStopReason(finishReason, toolSlots.size > 0);
        partial.stopReason = stopReason;
        stream.push({ type: "done", reason: stopReason, message: snapshotPartial(partial) });
      } catch (err) {
        const isAbort = err?.name === "AbortError" || err?.code === "cancelled" || options?.signal?.aborted;
        const reason = isAbort ? "aborted" : "error";
        partial.stopReason = reason;
        partial.errorMessage = String(err?.message || err || "Router request failed");
        if (err?.code) partial.errorCode = String(err.code);
        if (err?.status) partial.errorStatus = err.status;
        stream.push({ type: "error", reason, error: snapshotPartial(partial) });
      } finally {
        stream.end();
      }
    })();

    return stream;
  };
}
