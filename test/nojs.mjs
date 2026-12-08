// The words of the site are in its HTML. Scripts start the demos and nothing else.
//
// Every pattern page, and the patterns index, is loaded with JavaScript turned
// off and must still have its title, its code, how it works and the rest. The
// other pages of the site are loaded both ways and compared, to show any page
// whose text mostly arrives by script.
// Needs `npx wrangler dev --port 8787` running, or LIVE=<workers.dev subdomain>.
import { createRequire } from "node:module";
const { chromium } = createRequire(import.meta.url)("playwright");
const LIVE = process.env.LIVE;
const root = LIVE ? process.env.LIVE_MAIN || `https://portauthority.${LIVE}` : `http://hub.localhost:${process.env.PORT || 8787}`;
const browser = await chromium.launch(process.env.HTTPS_PROXY && LIVE ? { proxy: { server: process.env.HTTPS_PROXY } } : {});
const off = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 1200, height: 900 } });
// Web fonts are not what is being tested, and can be slow to answer.
await off.route(/fonts\.(googleapis|gstatic)\.com/, (route) => route.abort());
const page = await off.newPage();
let failed = 0;
const check = (name, ok, extra = "") => { console.log(`${ok ? "ok  " : "FAIL"} ${name}${extra ? " " + extra : ""}`); if (!ok) failed++; };
const words = (text) => text.trim().split(/\s+/).filter(Boolean).length;

// The index: every pattern is listed with tags and references, without JS.
await page.goto(root + "/patterns/", { waitUntil: "domcontentloaded" });
const links = await page.locator('#contents .pattern-card a[href^="/patterns/"]').evaluateAll((as) => as.map((a) => a.getAttribute("href")));
check("with no script, the patterns page lists every pattern", links.length === 31, String(links.length));
check("with no script, the patterns page has filter tags and reference tool links", (await page.locator("#tag-bar .tag-chip").count()) > 5 && (await page.locator('#reference-tools a[href="/patterns/census/"]').count()) === 1);
check("with no script, the patterns page has static documentation links and a References section", (await page.locator("a.ref").count()) > 2 && (await page.locator("section.refs #refs-title").count()) === 1);
check("with no script, the patterns page has the key to the diagrams", (await page.locator("[data-legend] li").count()) > 3, String(await page.locator("[data-legend] li").count()));

// Each pattern's own page.
const short = [];
let withRefs = 0;
for (const href of links) {
  const res = await page.goto(root + href, { waitUntil: "domcontentloaded" });
  const got = await page.evaluate(() => ({
    title: document.querySelector("#title")?.textContent || "",
    sections: [...document.querySelectorAll("#deep > section")].map((s) => s.id),
    code: document.querySelector("#code pre.hl")?.textContent.length || 0,
    using: document.querySelector("#using + pre.hl")?.textContent.length || 0,
    when: document.querySelector("#case p")?.textContent || "",
    refs: document.querySelectorAll("section.refs dt").length,
    refLinks: document.querySelectorAll("a.ref").length,
    text: document.querySelector("#main").innerText,
    described: document.querySelector('meta[name="description"]')?.content || "",
    pager: document.querySelectorAll("#pager a").length,
  }));
  const missing = ["what", "case", "code", "how", "uses", "traps"].filter((id) => !got.sections.includes(id));
  const problems = [];
  if (res.status() !== 200) problems.push("status " + res.status());
  if (!got.title || /Loading/.test(got.title)) problems.push("no title");
  if (missing.length) problems.push("no " + missing.join(", "));
  if (got.code < 40) problems.push("no highlighted code");
  if (got.using < 40 || got.when.length < 40) problems.push("no code in use, or no real-world use case");
  if (got.refs && got.refLinks) withRefs++;
  if (words(got.text) < 350) problems.push(words(got.text) + " words");
  if (got.described.length < 60) problems.push("no description");
  if (got.pager < 2) problems.push("no pager");
  if (problems.length) short.push(`${href}: ${problems.join("; ")}`);
}
check("with no script, every pattern's page has its title, where to use it, highlighted code, code in use, how it works, what to build and mistakes", short.length === 0, short.join(" | "));
check("with no script, pattern pages that name platform APIs have baked documentation links and References", withRefs >= 28, `${withRefs} of ${links.length}`);

await page.goto(root + "/ai-router/", { waitUntil: "domcontentloaded" });
const aiStatic = await page.evaluate(() => ({
  code: document.querySelector("#code-site.hl")?.textContent.includes("router.js") || false,
  sites: document.querySelectorAll("#sites li").length,
  refs: document.querySelectorAll("section.refs dt").length,
}));
await page.goto(root + "/ai-router/architecture/", { waitUntil: "domcontentloaded" });
const aiArchStatic = await page.evaluate(() => ({
  urls: [...document.querySelectorAll("svg [data-url]")].every((el) => el.textContent.trim().length > 0),
  refs: document.querySelectorAll("section.refs dt").length,
}));
check("with no script, the AI router pages have their code, example sites, diagram addresses and References", aiStatic.code && aiStatic.sites === 5 && aiStatic.refs > 0 && aiArchStatic.urls && aiArchStatic.refs > 0, JSON.stringify({ aiStatic, aiArchStatic }));

const missing = await page.goto(root + "/patterns/nonsense/", { waitUntil: "domcontentloaded" });
check("an address with no pattern is a 404 that says so, with no script", missing.status() === 404 && /There is no pattern here/.test(await page.locator("#title").innerText()), String(missing.status()));

// The rest of the site: how much of each page's text is there before any script runs.
const on = await browser.newContext({ viewport: { width: 1200, height: 900 } });
await on.route(/fonts\.(googleapis|gstatic)\.com/, (route) => route.abort());
const live = await on.newPage();
const thin = [];
for (const path of ["/", "/guide/", "/guide/mental-model/", "/comlink/", "/ai-router/", "/ai-router/architecture/", "/ai-router/security/", "/ai-router/attacks/", "/missing/", "/missing/cross-origin-data/", "/reading/", "/about/", "/sitemap/", "/lab/", "/lab/results/", "/hub/", "/isolated/", "/far/", "/chat/"]) {
  await page.goto(root + path, { waitUntil: "domcontentloaded" });
  const without = words(await page.locator("body").innerText());
  await live.goto(root + path, { waitUntil: "domcontentloaded" });
  await live.waitForTimeout(1500);
  const withScript = words(await live.locator("body").innerText());
  const share = withScript ? Math.round((without / withScript) * 100) : 100;
  console.log(`     ${path.padEnd(22)} ${String(without).padStart(5)} words with no script, ${String(withScript).padStart(5)} with (${share}%)`);
  if (share < 60) thin.push(`${path} ${share}%`);
}
// These are tools, not reading: the lab's tables, a person's hub and the chat are made by running them.
const tools = ["/lab/", "/lab/results/", "/hub/", "/chat/", "/far/"];
const reading = thin.filter((entry) => !tools.includes(entry.split(" ")[0]));
check("every page that is for reading has most of its words with no script", reading.length === 0, reading.join(", "));
if (thin.length > reading.length) console.log("     made by running them, so thin with no script: " + thin.filter((entry) => tools.includes(entry.split(" ")[0])).join(", "));

await browser.close();
process.exit(failed ? 1 : 0);
