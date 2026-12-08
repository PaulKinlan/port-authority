// Refresh sites/router/pricing-data.js from https://models.dev/api.json
// Usage: node scripts/pricing.mjs
import { writeFile } from "node:fs/promises";
import { compactModelsDevPricing, renderPricingModule } from "../src/worker.js";

const response = await fetch("https://models.dev/api.json", {
  headers: { accept: "application/json" },
  signal: AbortSignal.timeout(15000),
});
if (!response.ok) {
  throw new Error(`models.dev returned ${response.status}`);
}
const raw = await response.json();
const compact = compactModelsDevPricing(raw);
const counts = Object.fromEntries(Object.entries(compact).map(([k, v]) => [k, Object.keys(v).length]));
if (!counts.anthropic || !counts.openai || !counts.gemini) {
  throw new Error("Incomplete models.dev payload: " + JSON.stringify(counts));
}

const outUrl = new URL("../sites/router/pricing-data.js", import.meta.url);
await writeFile(outUrl, renderPricingModule(compact));
console.log("ok   wrote sites/router/pricing-data.js:", counts);
