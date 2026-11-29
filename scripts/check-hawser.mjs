#!/usr/bin/env node
// Keeps the two copies of Hawser in step, and the package ready to publish.
//
// packages/hawser/ is @paulkinlan/hawser, the canonical copy. sites/shared/
// serves the same files to every origin of this site (and Beyond the Tab,
// github.com/PaulKinlan/handlers, serves a pinned copy of them too). They
// have to be byte-identical, so test/hawser.unit.mjs, which runs against
// sites/shared/hawser.js, covers exactly what is published.
//
//   node scripts/check-hawser.mjs          exit 1 if anything below fails (npm test runs this)
//   node scripts/check-hawser.mjs --write  copy packages/hawser/ over sites/shared/, then check
//   node scripts/check-hawser.mjs --print  also print the SHA-256 of each file, to pin elsewhere
//
// Checks: the copies are byte-identical; package.json is publishable with no
// dependencies of any kind; every file it lists exists; and the names the
// runtime exports are exactly the names hawser.d.ts declares.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const pkgDir = join(root, "packages/hawser");
const PAIRS = [
  ["packages/hawser/hawser.js", "sites/shared/hawser.js"],
  ["packages/hawser/hawser.d.ts", "sites/shared/hawser.d.ts"],
];
const args = new Set(process.argv.slice(2));
const problems = [];
const fail = (message) => problems.push(message);
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

if (args.has("--write")) {
  for (const [canonical, copy] of PAIRS) writeFileSync(join(root, copy), readFileSync(join(root, canonical)));
}

// 1. Byte-identical copies.
for (const [canonical, copy] of PAIRS) {
  const a = readFileSync(join(root, canonical));
  const b = readFileSync(join(root, copy));
  if (!a.equals(b)) fail(`${copy} differs from ${canonical}. Edit ${canonical}, then run: node scripts/check-hawser.mjs --write`);
  if (args.has("--print")) console.log(`${sha256(a)}  ${canonical}`);
}

// 2. A publishable, zero-dependency package.json.
const pkg = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8"));
if (pkg.name !== "@paulkinlan/hawser") fail(`package name is ${pkg.name}, expected @paulkinlan/hawser`);
if (!/^\d+\.\d+\.\d+(-[\w.]+)?$/.test(pkg.version || "")) fail(`package version ${pkg.version} is not semver`);
if (pkg.private) fail("package.json is private, so it cannot be published");
if (pkg.type !== "module") fail('package.json needs "type": "module"');
for (const field of ["dependencies", "peerDependencies", "optionalDependencies", "bundleDependencies", "bundledDependencies", "devDependencies"]) {
  if (pkg[field] && Object.keys(pkg[field]).length) fail(`package.json has ${field}: Hawser has none`);
}
const dot = pkg.exports?.["."];
if (dot?.types !== "./index.d.ts" || dot?.default !== "./hawser.js") fail('exports["."] must be { types: "./index.d.ts", default: "./hawser.js" }');
if (Object.keys(dot || {})[0] !== "types") fail('exports["."].types must come first, or TypeScript will not see it');
for (const file of pkg.files || []) if (!existsSync(join(pkgDir, file))) fail(`package.json lists ${file}, which does not exist`);
for (const needed of ["hawser.js", "hawser.d.ts", "index.d.ts", "README.md"]) if (!(pkg.files || []).includes(needed)) fail(`package.json "files" leaves out ${needed}`);

// 3. The runtime and the declarations name the same exports.
const runtime = Object.keys(await import(pathToFileURL(join(pkgDir, "hawser.js")).href)).sort();
const dts = readFileSync(join(pkgDir, "hawser.d.ts"), "utf8");
const declared = [...dts.matchAll(/^export (?:declare )?(?:function|class|const|let) (\w+)/gm)].map((m) => m[1]);
const declaredSet = [...new Set(declared)].sort();
if (runtime.join() !== declaredSet.join()) {
  fail(`hawser.js exports [${runtime}] but hawser.d.ts declares [${declaredSet}]`);
}
if (!/^export \* from "\.\/hawser\.js";$/m.test(readFileSync(join(pkgDir, "index.d.ts"), "utf8"))) fail('index.d.ts must re-export "./hawser.js"');

if (problems.length) {
  console.error("check-hawser: " + problems.length + " problem(s)\n  - " + problems.join("\n  - "));
  process.exit(1);
}
console.log(`check-hawser: ok. ${PAIRS.length} files byte-identical, ${runtime.length} exports match hawser.d.ts, @paulkinlan/hawser@${pkg.version} has no dependencies`);
