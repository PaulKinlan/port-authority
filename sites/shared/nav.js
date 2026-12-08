// Progressive enhancements shared by every page that loads /nav.js:
// 1. Mobile navigation drawer (.site-bar) with auto-close & site-wide map link
// 2. Sticky/sidebar "On this page" outline (.page-toc) for pages with >= 3 headings
// 3. Responsive stacked card labelling (.rtable) on prose & comparison tables
// 4. Speculation Rules prefetch on same-origin navigation
document.documentElement.classList.add("has-menu");

addEventListener("DOMContentLoaded", () => {
  if (HTMLScriptElement.supports?.("speculationrules") && !document.querySelector('script[type="speculationrules"]')) {
    const rules = document.createElement("script");
    rules.type = "speculationrules";
    rules.textContent = JSON.stringify({
      prefetch: [{
        where: {
          and: [
            { href_matches: "/*" },
            { not: { href_matches: "/isolated/*" } },
            { not: { href_matches: "/lab/*" } },
            { not: { href_matches: "/hub/*" } },
            { not: { href_matches: "/chat/*" } },
            { not: { href_matches: "/far/*" } },
            { not: { href_matches: "/patterns/served/*" } },
            { not: { href_matches: "/*.mjs" } },
            { not: { href_matches: "/*.js" } },
            { not: { href_matches: "/*.json" } },
          ],
        },
        eagerness: "moderate",
      }],
    });
    document.head.append(rules);
  }

  const bar = document.querySelector(".site-bar");
  const nav = bar && bar.querySelector("nav");
  if (bar && nav) {
    if (!nav.id) nav.id = "site-nav";
    if (!nav.querySelector('a[href="/sitemap/"]')) {
      const sitemapLink = document.createElement("a");
      sitemapLink.href = "/sitemap/";
      sitemapLink.className = "nav-sitemap";
      sitemapLink.textContent = "Site map (all pages)";
      if (location.pathname === "/sitemap/") sitemapLink.setAttribute("aria-current", "page");
      nav.append(sitemapLink);
    }

    const button = document.createElement("button");
    button.type = "button";
    button.className = "menu-toggle quiet tiny";
    button.textContent = "Menu";
    button.setAttribute("aria-expanded", "false");
    button.setAttribute("aria-controls", nav.id);
    nav.before(button);

    const isOpen = () => bar.classList.contains("menu-open");
    const updateBarHeight = () => {
      if (isOpen()) return;
      document.documentElement.style.setProperty("--bar-h", `${Math.ceil(bar.getBoundingClientRect().height)}px`);
    };
    const set = (open) => {
      bar.classList.toggle("menu-open", open);
      button.setAttribute("aria-expanded", String(open));
      if (!open) updateBarHeight();
    };
    button.addEventListener("click", () => set(!isOpen()));
    nav.addEventListener("click", (event) => {
      if (isOpen() && event.target.closest("a")) set(false);
    });
    document.addEventListener("click", (event) => {
      if (isOpen() && !bar.contains(event.target)) set(false);
    });
    addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || !isOpen()) return;
      set(false);
      button.focus();
    });
    updateBarHeight();
    if (typeof ResizeObserver === "function") new ResizeObserver(updateBarHeight).observe(bar);
  }

  initPageToc();
  initResponsiveTables();
});

function initPageToc() {
  if (document.body.classList.contains("embed") || document.body.hasAttribute("data-no-toc")) return;
  const wrap = document.querySelector(".wrap");
  const main = wrap && wrap.querySelector(":scope > main");
  if (!wrap || !main) return;

  const headings = [...main.querySelectorAll("h2, h3")].filter((el) =>
    !el.closest(".demo, .stage, .live, .contents, .cards, .toc-nav, aside, figure, form, [hidden]")
  );
  if (headings.length < 3) return;

  const slugify = (text) => text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "section";
  const uniqueId = (base) => {
    let candidate = base;
    let n = 2;
    while (document.getElementById(candidate)) candidate = `${base}-${n++}`;
    return candidate;
  };
  const targetFor = (heading) => {
    if (heading.id) return heading.id;
    const owner = heading.closest("section[id], article[id], div[id]");
    if (owner && owner !== main && owner !== wrap && owner.id !== "top") {
      const first = [...owner.querySelectorAll("h2, h3")].find((h) => !h.closest(".demo, .stage, .live"));
      if (first === heading) return owner.id;
    }
    const id = uniqueId(slugify(heading.textContent.trim()));
    heading.id = id;
    return id;
  };

  const items = [];
  const rootList = document.createElement("ul");
  rootList.className = "page-toc-list";
  let currentSub = null;

  for (const heading of headings) {
    const label = heading.textContent.trim();
    if (!label) continue;
    const id = targetFor(heading);
    const li = document.createElement("li");
    const a = document.createElement("a");
    a.href = `#${id}`;
    a.textContent = label;
    li.append(a);
    const observeEl = heading.closest("section[id]")?.querySelector("h2") === heading ? heading : heading;
    items.push({ id, heading, observeEl, a });

    if (heading.tagName === "H2") {
      rootList.append(li);
      currentSub = null;
    } else {
      const lastTop = rootList.lastElementChild;
      if (lastTop) {
        if (!currentSub) {
          currentSub = document.createElement("ul");
          lastTop.append(currentSub);
        }
        currentSub.append(li);
      } else {
        rootList.append(li);
      }
    }
  }
  if (items.length < 3) return;

  const aside = document.createElement("aside");
  aside.className = "page-toc";
  aside.setAttribute("aria-label", "On this page");

  const details = document.createElement("details");
  details.className = "page-toc-box";

  const summary = document.createElement("summary");
  const titleSpan = document.createElement("span");
  titleSpan.textContent = "On this page";
  const nowSpan = document.createElement("span");
  nowSpan.className = "page-toc-now";
  nowSpan.setAttribute("aria-hidden", "true");
  nowSpan.textContent = items[0].a.textContent;
  summary.append(titleSpan, nowSpan);

  const body = document.createElement("div");
  body.className = "page-toc-body";
  body.append(rootList);

  if (location.pathname !== "/sitemap/") {
    const foot = document.createElement("p");
    foot.className = "page-toc-foot";
    const allLink = document.createElement("a");
    allLink.href = "/sitemap/";
    allLink.textContent = "All pages (Site map) ›";
    foot.append(allLink);
    body.append(foot);
  }

  details.append(summary, body);
  aside.append(details);
  main.before(aside);
  wrap.classList.add("has-toc");

  const desktopMq = matchMedia("(min-width: 64rem)");
  const syncOpen = () => {
    details.open = desktopMq.matches;
  };
  syncOpen();
  desktopMq.addEventListener("change", syncOpen);

  body.addEventListener("click", (event) => {
    if (!desktopMq.matches && event.target.closest("a")) details.open = false;
  });

  let activeId = null;
  const setActive = (id) => {
    if (!id || id === activeId) return;
    activeId = id;
    for (const item of items) {
      if (item.id === id) {
        item.a.setAttribute("aria-current", "location");
        nowSpan.textContent = item.a.textContent;
      } else {
        item.a.removeAttribute("aria-current");
      }
    }
  };

  let raf = 0;
  const updateActive = () => {
    raf = 0;
    const barH = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--bar-h")) || 56;
    const threshold = barH + (desktopMq.matches ? 48 : 96);
    let best = items[0];
    for (const item of items) {
      if (item.heading.getBoundingClientRect().top <= threshold) best = item;
      else break;
    }
    setActive(best.id);
  };
  const scheduleUpdate = () => {
    if (!raf) raf = requestAnimationFrame(updateActive);
  };
  addEventListener("scroll", scheduleUpdate, { passive: true });
  addEventListener("hashchange", scheduleUpdate);
  updateActive();
}

function initResponsiveTables() {
  const applyTable = (table) => {
    if (table.classList.contains("matrix") || table.classList.contains("no-stack")) return;
    const headerRow = table.tHead?.rows?.[table.tHead.rows.length - 1];
    if (!headerRow) return;
    const labels = [...headerRow.cells].map((th) => th.textContent.trim());
    if (!labels.length) return;
    table.classList.add("rtable");

    const labelRows = (tbody) => {
      for (const tr of tbody.rows) {
        if (tr.classList.contains("group")) continue;
        if (tr.cells.length === 1 && tr.cells[0].colSpan > 1) continue;
        let col = 0;
        for (const cell of tr.cells) {
          const span = cell.colSpan || 1;
          if (cell.tagName === "TD" && span === 1 && labels[col]) {
            cell.dataset.label = labels[col];
          }
          col += span;
        }
      }
    };

    for (const tbody of table.tBodies) {
      labelRows(tbody);
      if (typeof MutationObserver === "function") {
        new MutationObserver(() => labelRows(tbody)).observe(tbody, { childList: true });
      }
    }
  };

  for (const table of document.querySelectorAll("table")) applyTable(table);

  const main = document.querySelector("main");
  if (main && typeof MutationObserver === "function") {
    new MutationObserver((records) => {
      for (const rec of records) {
        for (const node of rec.addedNodes) {
          if (!(node instanceof Element)) continue;
          if (node.tagName === "TABLE") applyTable(node);
          for (const t of node.querySelectorAll("table")) applyTable(t);
        }
      }
    }).observe(main, { childList: true, subtree: true });
  }
}
