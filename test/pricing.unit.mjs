import test from "node:test";
import assert from "node:assert/strict";

import { compactModelsDevPricing, renderPricingModule } from "../src/worker.js";
import { PRICING, priceOf, costOf, formatUsd, formatRate, formatTokens } from "../sites/router/pricing.js";
import { stateOf, view } from "../sites/router/grants.js";

test("compactModelsDevPricing validates, extracts tiers, and maps providers", () => {
  const compact = compactModelsDevPricing({
    anthropic: {
      models: {
        "claude-sonnet-5-5": { cost: { input: 2, output: 10, cache_read: 0.1, cache_write: 2.5 } },
        "bad-model": { cost: { input: -1, output: 5 } },
        "missing-cost": {},
      },
    },
    openai: {
      models: {
        "gpt-6.2-sol": {
          cost: {
            input: 2, output: 10, cache_read: 0.1, cache_write: 2.5,
            tiers: [
              { tier: { type: "context", size: 272000 }, input: 4, output: 15, cache_read: 0.2 },
              { tier: { type: "batch", size: 100 }, input: 1, output: 5 },
            ],
          },
        },
      },
    },
    google: {
      models: {
        "gemini-4-hydrogen": { cost: { input: 1.5, output: 7.5, cache_read: 0.075 } },
      },
    },
    openrouter: {
      models: {
        "acme/model:free": { cost: { input: 0, output: 0 } },
      },
    },
    deepseek: {
      models: {
        "deepseek-flash": { cost: { input: 0.15, output: 0.6, reasoning: 0.6, cache_read: 0.003 } },
      },
    },
    other_ignored: {
      models: { foo: { cost: { input: 1, output: 2 } } },
    },
  });

  assert.deepEqual(Object.keys(compact).sort(), ["anthropic", "deepseek", "gemini", "openai", "openrouter"]);
  assert.deepEqual(compact.deepseek["deepseek-flash"], { i: 0.15, o: 0.6, cr: 0.003 });
  assert.deepEqual(compact.anthropic, { "claude-sonnet-5-5": { i: 2, o: 10, cr: 0.1, cw: 2.5 } });
  assert.deepEqual(compact.openai["gpt-6.2-sol"], {
    i: 2, o: 10, cr: 0.1, cw: 2.5,
    t: [{ at: 272000, i: 4, o: 15, cr: 0.2 }],
  });
  assert.deepEqual(compact.gemini["gemini-4-hydrogen"], { i: 1.5, o: 7.5, cr: 0.075 });
  assert.deepEqual(compact.openrouter["acme/model:free"], { i: 0, o: 0 });

  const moduleText = renderPricingModule(compact, "2026-12-04T00:00:00.000Z");
  assert.ok(moduleText.includes('export const PRICING_SOURCE = "models.dev";'));
  assert.ok(moduleText.includes('export const PRICING_UPDATED = "2026-12-04T00:00:00.000Z";'));
  assert.ok(moduleText.includes('"claude-sonnet-5-5"'));
});

test("priceOf resolves catalog models, prefixes, date suffixes, variants, and free/local models", () => {
  assert.equal(priceOf("builtin", "built-in").free, true);
  assert.equal(priceOf("ollama", "llama3.2").free, true);
  assert.equal(priceOf("openrouter", "meta-llama/llama-4:free").free, true);

  assert.ok(priceOf("anthropic", "claude-sonnet-5-5").i > 0);
  assert.ok(priceOf("anthropic", "claude-haiku-4-5-20251001").i > 0);
  assert.ok(priceOf("anthropic", "claude-haiku-4.5").i > 0);
  assert.ok(priceOf("openai", "gpt-6.2-sol").o > 0);
  assert.ok(priceOf("gemini", "models/gemini-4-hydrogen-20260101").i > 0);
  assert.ok(priceOf("openrouter", "anthropic/claude-sonnet-5-5:nitro").i > 0);
  assert.equal(priceOf("openai", "non-existent-model-xyz"), null);
  assert.ok(PRICING.anthropic && PRICING.openai && PRICING.gemini);
});

test("costOf prefers provider cost, applies cache rates and context tiers, and formats USD", () => {
  const catalog = {
    anthropic: { "claude-sonnet-5-5": { i: 3, o: 15, cr: 0.3, cw: 3.75 } },
    openai: {
      "gpt-big": {
        i: 2, o: 10, cr: 0.2,
        t: [{ at: 200000, i: 4, o: 20, cr: 0.4 }],
      },
    },
    gemini: {},
    openrouter: {},
  };

  // Authoritative provider cost (e.g. OpenRouter) beats catalog estimation.
  const exact = costOf("anthropic", "claude-sonnet-5-5", { tokensIn: 1000, tokensOut: 1000, cost: 0.0042 }, catalog);
  assert.deepEqual({ usd: exact.usd, source: exact.source }, { usd: 0.0042, source: "provider" });

  // Catalog math with cache read & cache write:
  // uncached = 1000 - 400 - 100 = 500 -> 500*3/1e6 = 0.0015
  // cacheRead = 400 * 0.3 / 1e6 = 0.00012
  // cacheWrite = 100 * 3.75 / 1e6 = 0.000375
  // out = 200 * 15 / 1e6 = 0.003
  // total = 0.004995
  const anthro = costOf("anthropic", "claude-sonnet-5-5", { tokensIn: 1000, tokensOut: 200, cacheRead: 400, cacheWrite: 100 }, catalog);
  assert.equal(anthro.source, "catalog");
  assert.equal(anthro.usd, 0.004995);

  // Context tier above 200k tokens:
  // 250k in with 50k cached -> 200k*4/1e6 (0.8) + 50k*0.4/1e6 (0.02) + 1k*20/1e6 (0.02) = 0.84
  const tiered = costOf("openai", "gpt-big", { tokensIn: 250000, cacheRead: 50000, tokensOut: 1000 }, catalog);
  assert.equal(tiered.usd, 0.84);

  assert.equal(costOf("ollama", "gemma4", { tokensIn: 5000, tokensOut: 500 }, catalog).usd, 0);
  assert.deepEqual(costOf("openai", "unknown-custom", { tokensIn: 100, tokensOut: 10 }, catalog), { usd: null, source: "unknown", rate: null });

  assert.equal(formatUsd(0), "$0.00");
  assert.equal(formatUsd(0.0042), "$0.0042");
  assert.equal(formatUsd(0.25), "$0.25");
  assert.equal(formatUsd(5), "$5.00");
  assert.ok(formatRate(catalog.anthropic["claude-sonnet-5-5"]).includes("$3 in"));
  assert.equal(formatTokens(1250000), "1.25M");
});

test("grants stateOf and view reflect paused and spend-capped grants accurately", () => {
  const future = Date.now() + 86400000;
  const base = {
    id: "g1", site: "https://example.com", provider: "anthropic", providerName: "Anthropic",
    model: "claude-sonnet-5-5", label: "Work", requests: 20, used: 3, tokensIn: 500, tokensOut: 200,
    cacheRead: 100, cacheWrite: 0, budget: 1, spent: 0.25, costSource: "catalog", paused: false,
    pagePath: "/chat/", made: Date.now() - 1000, expires: future,
  };
  assert.equal(stateOf(base), "active");
  assert.equal(stateOf({ ...base, paused: true }), "paused");
  assert.equal(stateOf({ ...base, spent: 1.0 }), "budget");
  assert.equal(stateOf({ ...base, spent: 1.02, paused: true }), "paused");
  assert.equal(stateOf({ ...base, used: 20 }), "used up");
  assert.equal(stateOf({ ...base, expires: Date.now() - 1 }), "expired");

  const v = view(base);
  assert.equal(v.budget, 1);
  assert.equal(v.spent, 0.25);
  assert.equal(v.paused, false);
  assert.equal(v.pagePath, "/chat/");
  assert.equal(v.state, "active");
});

test("DeepSeek costs twice the catalog price in its peak hours, so a spend cap is not undercounted", async () => {
  const catalog = { deepseek: { "deepseek-flash": { i: 0.15, o: 0.6, cr: 0.003 } }, openai: { "gpt-x": { i: 1, o: 2 } } };
  const at = (iso) => priceOf("deepseek", "deepseek-flash", catalog, Date.parse(iso));
  const usual = { i: 0.15, o: 0.6, cr: 0.003 }, peak = { i: 0.3, o: 1.2, cr: 0.006 };
  // Monday 28 December 2026.
  assert.deepEqual(at("2026-12-28T00:59:59Z"), usual);
  assert.deepEqual(at("2026-12-28T01:00:00Z"), peak);
  assert.deepEqual(at("2026-12-28T03:59:59Z"), peak);
  assert.deepEqual(at("2026-12-28T04:00:00Z"), usual);
  assert.deepEqual(at("2026-12-28T06:00:00Z"), peak);
  assert.deepEqual(at("2026-12-28T10:00:00Z"), usual);
  assert.deepEqual(at("2026-12-27T02:00:00Z"), usual, "Sunday");
  assert.deepEqual(priceOf("openai", "gpt-x", catalog, Date.parse("2026-12-28T02:00:00Z")), { i: 1, o: 2 });

  const usage = { tokensIn: 1e6, tokensOut: 1e6 };
  assert.equal(costOf("deepseek", "deepseek-flash", usage, catalog, Date.parse("2026-12-28T12:00:00Z")).usd, 0.75);
  assert.equal(costOf("deepseek", "deepseek-flash", usage, catalog, Date.parse("2026-12-28T02:00:00Z")).usd, 1.5);
});

test("a reply that names a model the catalog does not have is costed as the model that was asked for", () => {
  const catalog = { deepseek: { "deepseek-flash": { i: 0.15, o: 0.6 } } };
  const cost = costOf("deepseek", "deepseek-flash", { tokensIn: 1e6, tokensOut: 0, model: "DeepSeek-V4.1-Flash-1214" }, catalog, Date.parse("2026-12-28T12:00:00Z"));
  assert.deepEqual({ usd: cost.usd, source: cost.source }, { usd: 0.15, source: "catalog" });
});

test("the prices bundled with the router cover every DeepSeek model it offers", async () => {
  const { PROVIDERS } = await import("../sites/router/providers.js");
  for (const model of PROVIDERS.deepseek.models) assert.ok(priceOf("deepseek", model)?.i > 0, model);
});
