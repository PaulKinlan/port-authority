// Model pricing lookup, token cost calculation, and USD formatting.
// Catalog data comes from /pricing-data.js (compacted from models.dev and
// served from the router's own origin so connect-src 'none' stays intact).

import { PRICING, PRICING_UPDATED, PRICING_SOURCE } from "./pricing-data.js";

export { PRICING, PRICING_UPDATED, PRICING_SOURCE };

const round8 = (n) => Math.round(n * 1e8) / 1e8;
const FREE_RATE = Object.freeze({ i: 0, o: 0, free: true });

function lookupTable(table, name) {
  if (!table || typeof table !== "object" || !name) return null;
  const clean = name.replace(/^models\//i, "").trim();
  const baseVariant = clean.replace(/:[a-z0-9._-]+$/i, "");
  const noDate = baseVariant.replace(/[@-](?:\d{8}|\d{4}-\d{2}-\d{2})$/, "");
  const candidates = [clean, baseVariant, noDate];
  for (const c of candidates) {
    if (!c) continue;
    if (Object.hasOwn(table, c)) return table[c];
    const lower = c.toLowerCase();
    if (Object.hasOwn(table, lower)) return table[lower];
    const dotDash = lower.replace(/(\d)\.(\d)/g, "$1-$2");
    if (dotDash !== lower && Object.hasOwn(table, dotDash)) return table[dotDash];
    const dashDot = lower.replace(/(\d)-(\d)/g, "$1.$2");
    if (dashDot !== lower && Object.hasOwn(table, dashDot)) return table[dashDot];
  }
  return null;
}

const OPENROUTER_PREFIX = {
  "anthropic/": "anthropic",
  "openai/": "openai",
  "google/": "gemini",
};

// DeepSeek charges twice as much in its peak hours: 01:00 to 04:00 and 06:00 to
// 10:00 UTC, Monday to Friday. The catalog has only the lower price. Chinese
// public holidays are off-peak, which is not known here, so on those days a
// cost is counted too high and never too low.
// From https://api-docs.deepseek.com/quick_start/pricing on 2026-12-28.
function deepseekRate(rate, at) {
  const now = new Date(at), day = now.getUTCDay(), hour = now.getUTCHours();
  const peak = day >= 1 && day <= 5 && ((hour >= 1 && hour < 4) || (hour >= 6 && hour < 10));
  if (!peak) return rate;
  return { ...rate, i: rate.i * 2, o: rate.o * 2, ...(typeof rate.cr === "number" ? { cr: rate.cr * 2 } : {}) };
}

/**
 * Look up per-1M-token USD pricing for `(provider, model)`.
 * `at` is the time the price is for, which only matters for DeepSeek.
 * Returns `{ i, o, cr?, cw?, t?, free? }` or `null` if unknown.
 */
export function priceOf(provider, model, catalog = PRICING, at = Date.now()) {
  if (provider === "builtin" || provider === "ollama") return FREE_RATE;
  const raw = typeof model === "string" ? model.trim() : "";
  if (!raw) return null;
  if (provider === "openrouter" && /:free$/i.test(raw)) return FREE_RATE;

  const direct = lookupTable(catalog && catalog[provider], raw);
  if (direct) return provider === "deepseek" ? deepseekRate(direct, at) : direct;

  if (provider === "openrouter") {
    const lower = raw.toLowerCase();
    for (const [prefix, target] of Object.entries(OPENROUTER_PREFIX)) {
      if (lower.startsWith(prefix)) {
        const hit = lookupTable(catalog && catalog[target], raw.slice(prefix.length));
        if (hit) return hit;
      }
    }
  }
  return null;
}

/**
 * Compute USD cost for one completed request from usage metrics.
 * Prefers authoritative provider-reported `usage.cost` (e.g. OpenRouter) over
 * catalog rates from models.dev.
 *
 * Returns `{ usd: number | null, source: "provider" | "catalog" | "free" | "unknown", rate }`.
 */
export function costOf(provider, model, usage, catalog = PRICING, at = Date.now()) {
  if (usage && typeof usage.cost === "number" && Number.isFinite(usage.cost) && usage.cost >= 0) {
    const rate = priceOf(provider, usage.model || model, catalog, at);
    return { usd: round8(usage.cost), source: "provider", rate };
  }

  const resolvedModel = (usage && typeof usage.model === "string" && usage.model) || model;
  // A provider can name its model in its own way in the reply. If the catalog
  // does not have that name, the price is that of the model that was asked for.
  const rate = priceOf(provider, resolvedModel, catalog, at) || priceOf(provider, model, catalog, at);
  if (rate && rate.free) return { usd: 0, source: "free", rate };
  if (!rate) return { usd: null, source: "unknown", rate: null };

  const tokensIn = Math.max(0, Number(usage && usage.tokensIn) || 0);
  const tokensOut = Math.max(0, Number(usage && usage.tokensOut) || 0);
  const cacheRead = Math.min(tokensIn, Math.max(0, Number(usage && usage.cacheRead) || 0));
  const cacheWrite = Math.min(Math.max(0, tokensIn - cacheRead), Math.max(0, Number(usage && usage.cacheWrite) || 0));
  const uncachedIn = Math.max(0, tokensIn - cacheRead - cacheWrite);

  let tier = rate;
  if (Array.isArray(rate.t)) {
    for (const candidate of rate.t) {
      if (candidate && typeof candidate.at === "number" && tokensIn > candidate.at) {
        tier = candidate;
      }
    }
  }

  const cr = typeof tier.cr === "number" ? tier.cr : tier.i;
  const cw = typeof tier.cw === "number" ? tier.cw : tier.i;
  const usd = round8((uncachedIn * tier.i + cacheRead * cr + cacheWrite * cw + tokensOut * tier.o) / 1e6);
  return { usd, source: "catalog", rate };
}

export function formatUsd(amount) {
  if (typeof amount !== "number" || !Number.isFinite(amount)) return "$0.00";
  const abs = Math.abs(amount);
  const sign = amount < 0 ? "-" : "";
  if (abs === 0) return "$0.00";
  if (abs < 0.01) return `${sign}$${abs.toFixed(4)}`;
  if (abs < 1) return `${sign}$${abs.toFixed(3).replace(/0$/, "")}`;
  return `${sign}$${abs.toFixed(2)}`;
}

export function formatTokens(count) {
  const n = Math.max(0, Math.round(Number(count) || 0));
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2).replace(/\.00$/, "")}M`;
  if (n >= 10_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, "")}k`;
  return n.toLocaleString();
}

export function formatRate(rate) {
  if (!rate) return "";
  if (rate.free) return "Free (no per-token fee)";
  const fmt = (n) => (n < 1 && n > 0 ? `$${Number(n.toFixed(4))}` : `$${Number(n.toFixed(2))}`);
  const parts = [`${fmt(rate.i)} in`, `${fmt(rate.o)} out`];
  if (typeof rate.cr === "number" && rate.cr > 0) parts.push(`${fmt(rate.cr)} cached`);
  return `${parts.join(" · ")} / 1M tokens`;
}

export function formatUpdated(iso = PRICING_UPDATED) {
  if (!iso) return "";
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    return d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
  } catch {
    return "";
  }
}
