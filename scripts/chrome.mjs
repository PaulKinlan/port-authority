#!/usr/bin/env node
// Keeps the primary navigation and footer identical across every page that
// displays .site-bar.
//
//   node scripts/chrome.mjs           update nav and footer on all pages
//   node scripts/chrome.mjs --verify  exit 1 if any page is out of date

import { readFileSync, writeFileSync, readdirSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const NAV_ITEMS = [
  ["/guide/", "The guide"],
  ["/patterns/", "Port patterns"],
  ["/comlink/", "Comlink today"],
  ["/ai-router/", "AI router"],
  ["/lab/", "The lab"],
  ["/missing/", "What is missing"],
  ["/reading/", "Further reading"],
  ["/hub/", "Your hub"],
];

export function renderNav(pathname) {
  const links = NAV_ITEMS.map(([href, label]) => {
    const current = pathname === href || pathname.startsWith(href);
    return `<a href="${href}"${current ? ' aria-current="page"' : ""}>${label}</a>`;
  }).join("");
  return `<nav aria-label="Primary">${links}</nav>`;
}

export function renderFooter(pathname) {
  const about = pathname === "/about/" ? "" : ' <a href="/about/">About this site</a>.';
  const sitemap = pathname === "/sitemap/" ? "" : ' <a href="/sitemap/">Site map</a>.';
  const extra = pathname === "/reading/" ? ' The list on this page is also available as <a href="/reading/links.json">links.json</a>.' : "";
  return `<footer class="small muted" style="padding-block:2rem 4rem">Port Authority, by <a href="https://paul.kinlan.me">Paul Kinlan</a>.${about}${sitemap} <a href="https://github.com/PaulKinlan/port-authority/issues">Feedback &amp; gaps on GitHub</a>.${extra}</footer>`;
}

const NAV_RE = /<nav aria-label="Primary">[\s\S]*?<\/nav>/;
const FOOTER_RE = /<footer class="small muted"[^>]*>[\s\S]*?<\/footer>/;

export function syncChrome(html, pathname) {
  if (!NAV_RE.test(html)) throw new Error(`Missing <nav aria-label="Primary"> on ${pathname}`);
  if (!FOOTER_RE.test(html)) throw new Error(`Missing <footer class="small muted"> on ${pathname}`);
  return html
    .replace(NAV_RE, renderNav(pathname))
    .replace(FOOTER_RE, renderFooter(pathname));
}

export const CHROME_PAGES = [
  ["sites/main/index.html", "/"],
  ["sites/main/about/index.html", "/about/"],
  ["sites/main/ai-router/index.html", "/ai-router/"],
  ["sites/main/ai-router/architecture/index.html", "/ai-router/architecture/"],
  ["sites/main/ai-router/security/index.html", "/ai-router/security/"],
  ["sites/main/ai-router/attacks/index.html", "/ai-router/attacks/"],
  ["sites/main/comlink/index.html", "/comlink/"],
  ["sites/main/far/index.html", "/far/"],
  ["sites/main/guide/index.html", "/guide/"],
  ["sites/main/guide/mental-model/index.html", "/guide/mental-model/"],
  ["sites/main/guide/transfers/index.html", "/guide/transfers/"],
  ["sites/main/guide/capabilities/index.html", "/guide/capabilities/"],
  ["sites/main/guide/workers/index.html", "/guide/workers/"],
  ["sites/main/guide/lifecycle/index.html", "/guide/lifecycle/"],
  ["sites/main/guide/far/index.html", "/guide/far/"],
  ["sites/main/guide/gotchas/index.html", "/guide/gotchas/"],
  ["sites/main/hub/index.html", "/hub/"],
  ["sites/main/hub/agent/index.html", "/hub/agent/"],
  ["sites/main/isolated/index.html", "/isolated/"],
  ["sites/main/lab/index.html", "/lab/"],
  ["sites/main/lab/results/index.html", "/lab/results/"],
  ["sites/main/missing/index.html", "/missing/"],
  ["sites/main/missing/cross-origin-data/index.html", "/missing/cross-origin-data/"],
  ["sites/main/missing/capabilities/index.html", "/missing/capabilities/"],
  ["sites/main/missing/workers-and-types/index.html", "/missing/workers-and-types/"],
  ["sites/main/patterns/_page.html", "/patterns/"],
  ["sites/main/patterns/index.html", "/patterns/"],
  ["sites/main/reading/index.html", "/reading/"],
  ["sites/main/sitemap/index.html", "/sitemap/"],
];

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = new URL("../", import.meta.url);
  const patternDir = new URL("sites/main/patterns/", root);
  const patternPages = existsSync(patternDir)
    ? readdirSync(patternDir, { withFileTypes: true })
        .filter((e) => e.isDirectory() && existsSync(new URL(`${e.name}/index.html`, patternDir)))
        .map((e) => [`sites/main/patterns/${e.name}/index.html`, `/patterns/${e.name}/`])
    : [];
  const allPages = [...CHROME_PAGES, ...patternPages];
  const verify = process.argv.includes("--verify");

  if (verify) {
    const wrong = [];
    for (const [rel, pathname] of allPages) {
      const url = new URL(rel, root);
      if (!existsSync(url)) { wrong.push(`${rel} (missing)`); continue; }
      const current = readFileSync(url, "utf8");
      if (syncChrome(current, pathname) !== current) wrong.push(rel);
    }
    if (wrong.length) {
      console.error(`Navigation or footer out of date: ${wrong.join(", ")}.\nRun: node scripts/chrome.mjs`);
      process.exit(1);
    }
    console.log(`ok   ${allPages.length} pages have up-to-date navigation and footers.`);
  } else {
    let changed = 0;
    for (const [rel, pathname] of allPages) {
      const url = new URL(rel, root);
      const current = readFileSync(url, "utf8");
      const next = syncChrome(current, pathname);
      if (next !== current) {
        writeFileSync(url, next);
        changed++;
      }
    }
    console.log(`${allPages.length} pages checked: ${changed} written.`);
  }
}
