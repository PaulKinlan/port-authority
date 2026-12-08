#!/usr/bin/env node
// Writes the pattern pages out as HTML, so that everything there is to read
// is in the page before any script runs. The scripts then only start demos.
//
//   node scripts/patterns.mjs           write sites/main/patterns/<id>/index.html, the lists in /patterns/index.html,
//                                       and the demo cards in /guide/ and /missing/
//   node scripts/patterns.mjs --verify  exit 1 if any of them is out of date
//
// The words come from the same modules the demos do (all.js, deep.js,
// usage.js, built.js, demos.js), so a change there is a change here: run this
// after editing them. `npm test` runs the --verify form.
import { register } from "node:module";
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, rmSync, rmdirSync } from "node:fs";
import { bakeRefs } from "./refs.mjs";
import { renderNav, renderFooter } from "./chrome.mjs";

register("./site-loader.mjs", import.meta.url);

// The modules also hold the demos' code, which names browser things when it
// is loaded. None of it is run here, so these only have to exist.
const nothing = () => new Proxy(function () {}, { get: (_, key) => (key === Symbol.toPrimitive ? () => "" : nothing()), apply: () => nothing(), construct: () => nothing(), set: () => true });
for (const name of ["document", "navigator", "localStorage", "sessionStorage"]) { try { globalThis[name] ??= nothing(); } catch {} }
globalThis.location ??= new URL("https://main.site.invalid/patterns/");
globalThis.window ??= globalThis;
globalThis.self ??= globalThis;
globalThis.addEventListener ??= () => {};
globalThis.matchMedia ??= () => ({ matches: false, addEventListener() {} });

const { all, groups, plain, TAGS } = await import("/patterns/all.js");
const { deep } = await import("/patterns/deep.js");
const { usage } = await import("/patterns/usage.js");
const { built, shown } = await import("/patterns/built.js");
const { TOURS } = await import("/patterns/demos.js");
const { bites } = await import("/patterns/bites.js");
const { legend } = await import("/wire.js");

const dir = new URL("../sites/main/patterns/", import.meta.url);
const attr = (text) => String(text).replace(/"/g, "&quot;");
const list = (items, tag = "ul") => `<${tag}>\n${items.map((item) => `          <li>${item}</li>`).join("\n")}\n        </${tag}>`;
const paras = (items) => `<div class="stack paras">\n${items.map((p) => `          <p>${p}</p>`).join("\n")}\n        </div>`;
const escHtml = (text) => String(text).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
const stepList = (steps) => list(steps.map(([label, text]) => `<strong>${escHtml(label)}.</strong> ${escHtml(text)}`), "ol");
const NAV = renderNav("/patterns/");
const FOOTER = renderFooter("/patterns/");
const NO_SCRIPT = `<noscript><p class="small muted">The demo that runs here needs JavaScript. Everything else on this page reads the same without it.</p></noscript>`;

function page(demo, index) {
  const id = demo.id, more = deep[id] || {}, used = usage[id];
  const title = `${plain(demo.title)} | Port Authority`;
  const desc = attr(plain(demo.blurb).slice(0, 180));
  const steps = (demo.tour || TOURS[id] || { steps: [] }).steps;
  // A demo built for another pattern can also be what an idea on this page asks for.
  const mine = built.filter((b) => b.pattern === id || b.also?.[id]).map((b) => (b.pattern === id ? b : { ...b, use: b.also[id] }));
  const parts = [];
  parts.push(`<section id="what">\n        <p>${demo.blurb}</p>\n      </section>`);
  if (used) parts.push(`<section id="case">\n        <h2>When you'd use this</h2>\n        <p>${used.when.replace(/^A real case\.\s*/, "")}</p>\n      </section>`);
  // The minimal code, followed by how you wire it up in practice.
  parts.push(`<section id="code">\n        <h2>Code</h2>\n        <pre>${demo.code}</pre>${used ? `\n        <h3 id="using">In practice</h3>\n        <pre>${used.code}</pre>` : ""}\n      </section>`);
  if (more.how) parts.push(`<section id="how">\n        <h2>How it works</h2>\n        ${more.diagram || ""}${paras(more.how)}\n      </section>`);
  if (steps.length) parts.push(`<section id="steps">\n        <h2>Step by step</h2>\n        <p>What each press of Next does in the demo above.</p>\n        ${stepList(steps)}\n      </section>`);
  if (more.uses) {
    const covered = new Set(mine.flatMap((b) => b.use));
    const seen = more.uses.map((text, i) => [text, shown[`${id}:${i}`]]).filter(([, where], i) => where && !covered.has(i));
    const todo = more.uses.filter((_, i) => !covered.has(i) && !shown[`${id}:${i}`]);
    const articles = mine.map((b) => `<article class="built" id="${b.id}">
          <h3>${b.title}</h3>
          <p class="small muted idea">${b.use.map((i) => more.uses[i]).filter(Boolean).join(" ")}</p>
          <div class="demo"></div>
          <p>${b.blurb}</p>
          <h4>Code</h4>
          <pre>${b.code}</pre>${b.how ? `\n          <h4>How it works</h4>\n          ${paras(b.how)}` : ""}${b.tour?.steps.length ? `\n          <h4>Step by step</h4>\n          <p>What each press of Next does in this demo.</p>\n          ${stepList(b.tour.steps)}` : ""}
        </article>`);
    parts.push(`<section id="uses">\n        <h2>What you can build with it</h2>${mine.length ? `\n        <p>${mine.length === 1 ? "Built and running below." : "Built and running below."}</p>` : ""}${articles.map((a) => "\n        " + a).join("")}${seen.length ? `\n        <h3 class="todo">Already running elsewhere</h3>\n        ${list(seen.map(([text, [href, label]]) => `${text} <a href="${href}">See ${label}.</a>`))}` : ""}${todo.length ? `\n        <h3 class="todo">Other ideas</h3>\n        ${list(todo)}` : ""}\n      </section>`);
  }
  if (more.tryIt) parts.push(`<section id="try">\n        <h2>Things to try</h2>\n        ${list(more.tryIt)}\n      </section>`);
  if (more.traps) parts.push(`<section id="traps">\n        <h2>Gotchas</h2>\n        ${list(more.traps)}\n      </section>`);
  if (more.measured) parts.push(`<section id="measured">\n        <h2>Measured</h2>\n        <p class="measured">${more.measured} Other browsers are being filled in from <a href="/lab/results/">the lab's results</a>.</p>\n      </section>`);
  const related = (more.related || []).map((other) => all.find((d) => d.id === other)).filter(Boolean);
  if (related.length) parts.push(`<section id="related">\n        <h2>Read next</h2>\n        <ul class="cards">\n${related.map((d) => `          <li><a href="/patterns/${d.id}/"><strong>${d.title}</strong><span>${plain(d.blurb).split(". ")[0]}.</span></a></li>`).join("\n")}\n        </ul>\n      </section>`);
  const prev = all[index - 1], next = all[index + 1];
  const pager = `${prev ? `<a href="/patterns/${prev.id}/"><small>\u2039 Before this</small>${prev.title}</a>` : "<span></span>"}<a class="pager-all" href="/patterns/">All patterns</a>${next ? `<a class="pager-next" href="/patterns/${next.id}/"><small>After this \u203a</small>${next.title}</a>` : "<span></span>"}`;

  const html = `<!doctype html>
<!-- Written by scripts/patterns.mjs from the modules in /patterns/. Edit those, then run it. -->
<html lang="en" data-pattern="${id}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light dark">
  <title>${title}</title>
  <meta name="description" content="${desc}">
  <meta property="og:title" content="${attr(title)}">
  <meta property="og:description" content="${desc}">
  <meta property="og:type" content="article">
  <meta name="twitter:card" content="summary">
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:opsz,wght@12..96,400..800&family=Instrument+Sans:wght@400..700&display=swap">
  <link rel="stylesheet" href="/base.css">
  <script src="/nav.js"></script>
  <link rel="stylesheet" href="/patterns/patterns.css">
  <link rel="stylesheet" href="/patterns/page.css">
  <script defer src="/errors.js"></script>
</head>
<body>
  <a class="skip-link" href="#main">Skip to content</a>
  <div class="wrap">
    <header class="site-bar">
      <a class="wordmark" href="/">Port Authority</a>
      ${NAV}
    </header>
    <main id="main" tabindex="-1">
      <div class="stack page-head">
        <p class="crumb"><a href="/patterns/">Port patterns</a> / <span id="group"><a href="/patterns/#group-${demo.group.id}">${demo.group.title}</a></span></p>
        <h1 id="title">${demo.title}</h1>
        ${demo.tags?.length ? `<ul class="tag-pills" aria-label="Contexts and topics">${demo.tags.map((t) => `<li><a class="tag-pill" href="/patterns/?tag=${encodeURIComponent(t)}">${escHtml(t)}</a></li>`).join("")}</ul>` : ""}
      </div>
      <section class="pattern" id="demo"><div class="demo">${NO_SCRIPT}</div></section>
      <div class="deep" id="deep">
      ${parts.join("\n      ")}
      </div>
      <nav class="pager" id="pager" aria-label="More patterns">${pager}</nav>
    </main>
    ${FOOTER}
  </div>
  <script type="module" src="/patterns/page.js"></script>
</body>
</html>
`;
  return bakeRefs(html, `/patterns/${id}/`);
}

const useCase = (id) => usage[id]?.when?.replace(/^A real case\.\s*/, "") || "";

const firstSentence = (s) => {
  const m = String(s || "").match(/^[\s\S]*?[.!?](?=\s|$)/);
  return m ? m[0] : s;
};

// The index page is written by hand, apart from the parts between markers.
function fillIndex(html) {
  const fill = (name, body) => {
    const open = `<!-- made:${name} -->`, close = `<!-- /made:${name} -->`;
    const from = html.indexOf(open), to = html.indexOf(close);
    if (from < 0 || to < from) throw new Error(`patterns/index.html has no ${open} ... ${close}`);
    html = html.slice(0, from + open.length) + "\n" + body + "\n        " + html.slice(to);
  };
  fill("legend", "          " + legend());
  const counts = new Map(TAGS.map((t) => [t.id, all.filter((d) => d.tags?.includes(t.id)).length]));
  fill("tags", [
    `          <button type="button" class="tag-chip" data-tag="" aria-pressed="true">All <span class="muted">(${all.length})</span></button>`,
    ...TAGS.filter((t) => counts.get(t.id) > 0).map((t) =>
      `          <button type="button" class="tag-chip" data-tag="${escHtml(t.id)}" aria-pressed="false">${escHtml(t.label)} <span class="muted">(${counts.get(t.id)})</span></button>`
    ),
  ].join("\n"));
  const groupHtml = groups.map((group) => `        <section class="pattern-group" id="group-${group.id}">
          <h2>${group.title}</h2>
          <ul class="chapter-grid">
${group.demos.map((d) => {
  const summary = firstSentence(plain(d.blurb));
  const tagsList = (d.tags || []).join(" ");
  const haystack = attr((plain(d.title + " " + d.blurb) + " " + tagsList).toLowerCase());
  return `            <li class="chapter-card pattern-card" data-id="${d.id}" data-tags="${escHtml(tagsList)}" data-haystack="${haystack}">
              <div>
                <h3><a href="/patterns/${d.id}/">${d.title}</a></h3>
                <p>${escHtml(summary)}</p>
              </div>
              <ul class="tag-pills" aria-label="Tags">${(d.tags || []).map((t) => `<li><span class="tag-pill">${escHtml(t)}</span></li>`).join("")}</ul>
            </li>`;
}).join("\n")}
          </ul>
        </section>`).join("\n");
  const toolsHtml = `        <section class="stack" id="reference-tools">
          <h2>Reference tools</h2>
          <ul class="chapter-grid">
            <li class="chapter-card">
              <h3><a href="/patterns/census/">What can cross a port in your browser</a></h3>
              <p>Live census sending 23 platform objects to a worker, another origin, and IndexedDB.</p>
              <ul class="tag-pills"><li><span class="tag-pill">Transferables</span></li></ul>
            </li>
            <li class="chapter-card">
              <h3><a href="/patterns/alive-signals/">Which disconnect signal fires, and how fast</a></h3>
              <p>Live timing benchmark across pagehide goodbyes, pings, heartbeats, and Web Locks.</p>
              <ul class="tag-pills"><li><span class="tag-pill">Liveness</span></li></ul>
            </li>
            <li class="chapter-card">
              <h3><a href="/isolated/">Block on a port: synchronous call with no await</a></h3>
              <p>Use SharedArrayBuffer and Atomics.wait() inside a cross-origin isolated page.</p>
              <ul class="tag-pills"><li><span class="tag-pill">DedicatedWorker</span></li></ul>
            </li>
          </ul>
        </section>`;
  fill("directory", groupHtml + "\n" + toolsHtml);
  return bakeRefs(html, "/patterns/");
}

// The guide chapters and missing pages show demos beside their words as collapsed disclosures,
// lazy-mounting each live diagram only when the reader opens it.
const anyDemo = (id) => all.find((d) => d.id === id) || built.find((d) => d.id === id) || bites.find((d) => d.id === id);
const cardCase = (demo) => {
  if (demo.bite || demo.pattern) return "";
  const when = useCase(demo.id);
  return when ? `<p class="case"><strong>When you'd use this:</strong> ${when}</p>` : "";
};
const collapsibleCard = (prefix = "") => (demo, href) =>
  `<details class="live" id="live-${demo.id}"><summary><span class="live-title">${prefix}${demo.title}</span><span class="live-cta">Run live demo</span></summary><div class="live-body"><p>${demo.blurb}</p>${cardCase(demo)}<div class="demo"><noscript><p class="small muted">The interactive demo needs JavaScript.</p></noscript></div>${href ? `<p class="small"><a href="${href}">Open full pattern page &rsaquo;</a></p>` : ""}</div></details>`;

const CARDS = {
  "../guide/mental-model/index.html": collapsibleCard(),
  "../guide/transfers/index.html": collapsibleCard(),
  "../guide/capabilities/index.html": collapsibleCard(),
  "../guide/workers/index.html": collapsibleCard(),
  "../guide/lifecycle/index.html": collapsibleCard(),
  "../guide/far/index.html": collapsibleCard(),
  "../guide/gotchas/index.html": collapsibleCard(),
  "../missing/capabilities/index.html": collapsibleCard("Running: "),
  "../missing/workers-and-types/index.html": collapsibleCard("Running: "),
};
const CARD_PATHS = {
  "../guide/mental-model/index.html": "/guide/mental-model/",
  "../guide/transfers/index.html": "/guide/transfers/",
  "../guide/capabilities/index.html": "/guide/capabilities/",
  "../guide/workers/index.html": "/guide/workers/",
  "../guide/lifecycle/index.html": "/guide/lifecycle/",
  "../guide/far/index.html": "/guide/far/",
  "../guide/gotchas/index.html": "/guide/gotchas/",
  "../missing/capabilities/index.html": "/missing/capabilities/",
  "../missing/workers-and-types/index.html": "/missing/workers-and-types/",
};
function fillCards(name, html) {
  let sets = 0;
  html = html.replace(/(<div class="live-set" data-demos="([^"]+)">(?:<h3>[^<]*<\/h3>)?)(?:\s*<!-- made:live -->[\s\S]*?<!-- \/made:live -->\s*)?<\/div>/g, (_, open, ids) => {
    sets++;
    const cards = ids.split(" ").map((id) => {
      const demo = anyDemo(id);
      if (!demo) throw new Error(`${name} asks for a demo called "${id}", and there is none`);
      return "          " + CARDS[name](demo, demo.bite ? "" : demo.pattern ? `/patterns/${demo.pattern}/#${demo.id}` : `/patterns/${demo.id}/`);
    });
    return `${open}\n          <!-- made:live -->\n${cards.join("\n")}\n          <!-- /made:live -->\n        </div>`;
  });
  if (!sets) throw new Error(`${name} has no live sets to fill`);
  // The key to the diagrams, where the page has one.
  html = html.replace(/(<div data-legend>)[\s\S]*?(<\/div>)/, (_, open, close) => `${open}${legend()}${close}`);
  return bakeRefs(html, CARD_PATHS[name]);
}

function fillLegend(html, pathname) {
  return bakeRefs(
    html.replace(/(<div data-legend>)[\s\S]*?(<\/div>)/, (_, open, close) => `${open}${legend()}${close}`),
    pathname
  );
}

function fillSitemap(html) {
  const open = "<!-- made:sitemap-patterns -->", close = "<!-- /made:sitemap-patterns -->";
  const from = html.indexOf(open), to = html.indexOf(close);
  if (from < 0 || to < from) throw new Error(`sitemap/index.html has no ${open} ... ${close}`);
  const body = [
    ...groups.map((group) => `          <div><h3>${group.title}</h3><ol>${group.demos.map((d) => `<li><a href="/patterns/${d.id}/">${d.title}</a></li>`).join("")}</ol></div>`),
    `          <div><h3>Reference tools</h3><ol><li><a href="/isolated/">Block on a port: a synchronous call with no await</a></li><li><a href="/patterns/census/">What can cross a port in your browser</a></li><li><a href="/patterns/alive-signals/">Which disconnect signal fires, and how fast</a></li></ol></div>`,
  ].join("\n");
  return html.slice(0, from + open.length) + "\n" + body + "\n        " + html.slice(to);
}

const files = new Map(all.map((demo, index) => [`${demo.id}/index.html`, page(demo, index)]));
files.set("index.html", fillIndex(readFileSync(new URL("index.html", dir), "utf8")));
files.set("../guide/index.html", fillLegend(readFileSync(new URL("../guide/index.html", dir), "utf8"), "/guide/"));
files.set("../sitemap/index.html", fillSitemap(readFileSync(new URL("../sitemap/index.html", dir), "utf8")));
for (const name of Object.keys(CARDS)) files.set(name, fillCards(name, readFileSync(new URL(name, dir), "utf8")));

// Nothing written out may name a site's address: those differ between here and the deployed sites.
for (const [name, html] of files) if (html.includes(".site.invalid")) { console.error(`${name} would contain a site address, which cannot be written ahead of time.`); process.exit(1); }

// A pattern that has been removed or renamed must not leave its page behind.
const made = "<!-- Written by scripts/patterns.mjs";
const stale = readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && !files.has(`${e.name}/index.html`) && existsSync(new URL(`${e.name}/index.html`, dir)) && readFileSync(new URL(`${e.name}/index.html`, dir), "utf8").includes(made)).map((e) => e.name);

if (process.argv.includes("--verify")) {
  const wrong = [...files].filter(([name, html]) => !existsSync(new URL(name, dir)) || readFileSync(new URL(name, dir), "utf8") !== html).map(([name]) => name);
  if (wrong.length || stale.length) {
    console.error(`Out of date: ${[...wrong, ...stale.map((name) => name + "/ (no such pattern now)")].join(", ")}.\nRun: node scripts/patterns.mjs`);
    process.exit(1);
  }
  console.log(`${all.length} pattern pages, the patterns index, and the demo cards in the guide and in what is missing are up to date.`);
} else {
  let changed = 0;
  for (const [name, html] of files) {
    const url = new URL(name, dir);
    if (existsSync(url) && readFileSync(url, "utf8") === html) continue;
    mkdirSync(new URL(".", url), { recursive: true });
    writeFileSync(url, html);
    changed++;
  }
  // Only the page this script wrote is removed, and its folder if that leaves it empty.
  for (const name of stale) { rmSync(new URL(name + "/index.html", dir)); try { rmdirSync(new URL(name + "/", dir)); } catch {} }
  console.log(`${all.length} pattern pages, the patterns index, the guide and what is missing: ${changed} written${stale.length ? `, ${stale.length} removed` : ""}.`);
}
// The modules that were loaded may have left timers or handles open.
process.exit(0);
