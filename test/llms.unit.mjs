// /llms.txt is the map of this site for agents (https://llmstxt.org). These
// checks keep it in step with the site: every pattern page and every section
// it names exists, Hawser's exports are listed, and the Worker serves it as
// text from the main origin.
//   node --test test/llms.unit.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, existsSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import worker from "../src/worker.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const llms = readFileSync(join(root, "sites/main/llms.txt"), "utf8");
const MAIN = "https://port-authority.dev";

test("llms.txt has the llmstxt.org shape: one H1, a summary, H2 sections, an Optional section", () => {
  assert.match(llms, /^# Port Authority\n\n> \S/);
  assert.equal(llms.match(/^# /gm).length, 1);
  for (const section of ["Hawser (@paulkinlan/hawser)", "AI Router (llmchannel.dev)", "Hub (Web Intents and agents)", "Missing Platform Features census", "Patterns", "Optional"]) {
    assert.match(llms, new RegExp("^## " + section.replace(/[()]/g, "\\$&") + "$", "m"), `section "${section}"`);
  }
});

test("every pattern page is listed", () => {
  const pages = readdirSync(join(root, "sites/main/patterns"))
    .filter((name) => statSync(join(root, "sites/main/patterns", name)).isDirectory() && existsSync(join(root, "sites/main/patterns", name, "index.html")));
  assert.ok(pages.length > 20);
  const missing = pages.filter((id) => !llms.includes(`${MAIN}/patterns/${id}/`));
  assert.deepEqual(missing, [], "add these to sites/main/llms.txt under ## Patterns");
});

test("every page it links on the main origin exists", () => {
  const links = [...llms.matchAll(/https:\/\/port-authority\.dev(\/[^)\s]*)/g)].map((m) => m[1].split("#")[0]);
  assert.ok(links.length > 40);
  for (const path of new Set(links)) {
    const file = path.endsWith("/") ? path + "index.html" : path;
    const found = existsSync(join(root, "sites/main", file)) || existsSync(join(root, "sites/shared", file));
    assert.ok(found, `${path} is linked from llms.txt but is not in sites/main or sites/shared`);
  }
});

test("every section of /missing/ it links exists", () => {
  const matches = [...llms.matchAll(/port-authority\.dev(\/missing\/(?:[a-z0-9-]+\/)?)#([a-z0-9-]+)/g)];
  assert.ok(matches.length >= 6);
  for (const [, path, id] of matches) {
    const html = readFileSync(join(root, "sites/main", path, "index.html"), "utf8");
    assert.match(html, new RegExp(`id="${id}"`), `${path}#${id}`);
  }
});

test("Hawser's exports are all named", async () => {
  const hawser = await import("../packages/hawser/hawser.js");
  for (const name of Object.keys(hawser)) assert.ok(llms.includes("`" + name + "`"), `${name} is not mentioned in llms.txt`);
});

test("the Worker serves /llms.txt from the main site as plain text", async () => {
  const env = {
    MAIN_HOST: "port-authority.dev", ROUTER_HOST: "llmchannel.dev", DEMO_SUFFIX: ".kinlan-test.workers.dev",
    ASSETS: { fetch: async (request) => {
      const key = new URL(request.url).pathname.slice(1);
      return existsSync(join(root, "sites", key)) ? new Response(readFileSync(join(root, "sites", key))) : new Response("", { status: 404 });
    } },
  };
  const res = await worker.fetch(new Request(`${MAIN}/llms.txt`), env);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "text/plain; charset=utf-8");
  assert.equal(await res.text(), llms);
});
