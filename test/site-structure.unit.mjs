// Structural, link-integrity, word-count, and accessibility checks for the refactored site.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { register } from "node:module";
import { resolve } from "node:path";
import { CHROME_PAGES } from "../scripts/chrome.mjs";

register("../scripts/site-loader.mjs", import.meta.url);
const noop = () => new Proxy(function () {}, {
  get: (_, k) => (k === Symbol.toPrimitive ? () => "" : noop()),
  apply: () => noop(),
  construct: () => noop(),
  set: () => true,
});
for (const name of ["document", "navigator", "localStorage", "sessionStorage"]) {
  try { globalThis[name] ??= noop(); } catch {}
}
globalThis.location ??= new URL("https://main.site.invalid/patterns/");
globalThis.window ??= globalThis;
globalThis.self ??= globalThis;
globalThis.addEventListener ??= () => {};
globalThis.matchMedia ??= () => ({ matches: false, addEventListener() {} });

const { all, TAGS } = await import("/patterns/all.js");

const ROOT = resolve(import.meta.dirname, "..");
const read = (rel) => readFileSync(resolve(ROOT, rel), "utf8");

function wordCount(html) {
  const main = html.match(/<main[^>]*>([\s\S]*?)<\/main>/)?.[1] || html;
  const cleaned = main
    .replace(/<svg[\s\S]*?<\/svg>/g, " ")
    .replace(/<script[\s\S]*?<\/script>/g, " ")
    .replace(/<style[\s\S]*?<\/style>/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&\w+;/g, " ");
  return cleaned.trim().split(/\s+/).filter(Boolean).length;
}

const KNOWN_ASSET_ROUTES = new Set(["/hawser.js", "/hawser.d.ts", "/bridge.mjs", "/reading/links.json", "/lab/data/summary", "/lab/data/reports", "/lab/data/errors", "/chat/", "/pi/", "/isolated/lab/"]);

function resolveTarget(rawHref) {
  const [rawPath, hash] = rawHref.split("#");
  const path = rawPath.split("?")[0];
  if (KNOWN_ASSET_ROUTES.has(path)) return { file: null, ok: true };
  if (!path.startsWith("/")) return { file: null, ok: true };
  let rel;
  if (path === "/") rel = "sites/main/index.html";
  else if (path.endsWith("/")) rel = `sites/main${path}index.html`;
  else rel = `sites/main${path}`;
  if (!existsSync(resolve(ROOT, rel))) {
    const sharedRel = path.endsWith("/") ? `sites/shared${path}index.html` : `sites/shared${path}`;
    if (existsSync(resolve(ROOT, sharedRel))) rel = sharedRel;
    else return { file: rel, ok: false, reason: "missing file" };
  }
  if (hash) {
    const targetHtml = read(rel);
    const idOk = targetHtml.includes(`id="${hash}"`) || targetHtml.includes(`id='${hash}'`);
    if (!idOk) return { file: rel, ok: false, reason: `missing #${hash}` };
  }
  return { file: rel, ok: true };
}

test("all 31 patterns have valid context/topic tags and /patterns/ is a clean tagged directory", () => {
  const validTags = new Set(TAGS.map((t) => t.id));
  assert.equal(all.length, 31);
  for (const demo of all) {
    assert.ok(Array.isArray(demo.tags) && demo.tags.length >= 1, `${demo.id} has tags`);
    for (const t of demo.tags) assert.ok(validTags.has(t), `${demo.id} unknown tag ${t}`);
  }
  const patternsHtml = read("sites/main/patterns/index.html");
  const cardIds = [...patternsHtml.matchAll(/class="chapter-card pattern-card" data-id="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(cardIds.length, 31);
  assert.equal((patternsHtml.match(/<div class="demo">/g) || []).length, 0);
  assert.ok(patternsHtml.includes('id="tag-bar"'));
  assert.ok(patternsHtml.includes("/patterns/census/"));
  assert.ok(patternsHtml.includes("/patterns/alive-signals/"));
});

test("overview and directory pages are concise after refactoring", () => {
  for (const rel of [
    "sites/main/index.html",
    "sites/main/patterns/index.html",
    "sites/main/guide/index.html",
    "sites/main/ai-router/index.html",
    "sites/main/missing/index.html",
  ]) {
    const words = wordCount(read(rel));
    assert.ok(words < 3500, `${rel} too long: ${words} words`);
  }
});

test("all internal links and hash anchors resolve across every page in CHROME_PAGES", () => {
  const pages = [...CHROME_PAGES.map(([rel]) => rel), ...all.map((d) => `sites/main/patterns/${d.id}/index.html`), "sites/main/patterns/census/index.html", "sites/main/patterns/alive-signals/index.html"];
  const failures = [];
  for (const rel of pages) {
    const html = read(rel).replace(/<script\b[\s\S]*?<\/script>/g, "");
    for (const m of html.matchAll(/href="(\/[^"]*)"/g)) {
      const href = m[1];
      if (href.startsWith("//")) continue;
      const res = resolveTarget(href);
      if (!res.ok) failures.push(`${rel} -> ${href} (${res.reason}: ${res.file})`);
    }
  }
  assert.deepEqual(failures, []);
});

test("/comlink/ compares Hawser with Comlink 4, comctx, kkrpc and Cap'n Web", () => {
  const html = read("sites/main/comlink/index.html");
  assert.ok(html.includes('id="compare"'));
  for (const name of ["Hawser", "Comlink 4", "comctx", "kkrpc", "Cap'n Web"]) {
    assert.ok(html.includes(name), `missing ${name} in /comlink/`);
  }
});

test("stepper caption uses polite live status and keeps focus on Next", () => {
  const demosJs = read("sites/main/patterns/demos.js");
  assert.ok(demosJs.includes('role="status" aria-live="polite" aria-atomic="true"'));
  assert.ok(demosJs.includes("steppingFwd"));
  assert.ok(demosJs.includes('setAttribute("aria-disabled"'));
});

test("GitHub feedback templates exist", () => {
  for (const f of ["config.yml", "site-feedback.yml", "browser-gap.yml"]) {
    assert.ok(existsSync(resolve(ROOT, ".github/ISSUE_TEMPLATE", f)), `missing ${f}`);
  }
});
