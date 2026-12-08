// Browser workspace backends for the Pi coding-agent harness:
// - OPFS (Origin Private File System) persisted per browser origin
// - In-memory fallback (also used for unit tests)
// - Optional local folder mounted via showDirectoryPicker()

export const STARTER_FILES = {
  "README.md": `# Pocket Storefront

This starter project lives right inside your browser (in OPFS, or a local folder if you open one).

Try asking Pi:
- "Run \`math.test.js\` with \`run_js\`, find the bug in \`math.js\`, fix it with \`edit\`, and re-run the tests."
- "Add a promo code input (\`SAVE25\`) to \`index.html\` and \`app.js\`."
`,

  "math.js": `// Pricing helpers for the mini checkout preview.

export function applyDiscount(price, percent) {
  if (typeof price !== "number" || typeof percent !== "number") {
    throw new TypeError("price and percent must be numbers");
  }
  if (percent < 0 || percent > 100) {
    throw new RangeError("percent must be between 0 and 100");
  }
  // BUG: multiplies by the discount fraction instead of subtracting it from 1.
  return Math.round(price * (percent / 100) * 100) / 100;
}

export function totalWithTax(items, taxRate = 0.08) {
  const subtotal = items.reduce((sum, item) => sum + item.price * item.qty, 0);
  return Math.round(subtotal * (1 + taxRate) * 100) / 100;
}

export function formatMoney(amount) {
  return "$" + amount.toFixed(2);
}
`,

  "math.test.js": `import { applyDiscount, totalWithTax, formatMoney } from "./math.js";

assertEqual(applyDiscount(100, 20), 80, "20% off $100 should be $80");
assertEqual(applyDiscount(49.99, 0), 49.99, "0% off leaves price unchanged");
assertEqual(applyDiscount(25, 100), 0, "100% off is free");

const items = [
  { name: "Notebook", price: 12, qty: 2 },
  { name: "Pen", price: 3, qty: 1 },
];
assertEqual(totalWithTax(items, 0.1), 29.7, "subtotal 27 + 10% tax = 29.70");
assertEqual(formatMoney(80), "$80.00", "formats two decimals");

console.log("All pricing tests passed!");
`,

  "index.html": `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Pocket Storefront</title>
  <link rel="stylesheet" href="./style.css">
</head>
<body>
  <main>
    <h1>Pocket Storefront</h1>
    <p class="muted">Zero-network sandbox preview powered by workspace files.</p>
    <div class="card">
      <label>Base price ($)<input id="price" type="number" value="100" min="0" step="1"></label>
      <label>Discount (%)<input id="discount" type="number" value="20" min="0" max="100" step="1"></label>
      <p class="total">Final price: <strong id="final"></strong></p>
    </div>
  </main>
  <script type="module" src="./app.js"></script>
</body>
</html>
`,

  "style.css": `body {
  font-family: system-ui, sans-serif;
  margin: 0;
  padding: 1.5rem;
  background: #fafafa;
  color: #161616;
}
.card {
  display: grid;
  gap: 0.8rem;
  max-width: 24rem;
  padding: 1rem;
  background: #fff;
  border: 2px solid #161616;
  border-radius: 12px;
}
label {
  display: grid;
  gap: 0.25rem;
  font-weight: 600;
  font-size: 0.9rem;
}
input {
  padding: 0.45rem 0.6rem;
  border: 1.5px solid #161616;
  border-radius: 8px;
  font: inherit;
}
.total { font-size: 1.15rem; margin: 0.3rem 0 0; }
.muted { color: #555; font-size: 0.9rem; }
`,

  "app.js": `import { applyDiscount, formatMoney } from "./math.js";

const priceEl = document.getElementById("price");
const discountEl = document.getElementById("discount");
const finalEl = document.getElementById("final");

function update() {
  const price = Number(priceEl.value) || 0;
  const pct = Math.min(100, Math.max(0, Number(discountEl.value) || 0));
  finalEl.textContent = formatMoney(applyDiscount(price, pct));
}

priceEl.addEventListener("input", update);
discountEl.addEventListener("input", update);
update();
`,
};

const SKIP_DIRS = new Set([".git", "node_modules", ".wrangler", "dist"]);
const MAX_LOCAL_FILES = 400;

/**
 * Validates and normalizes a workspace-relative POSIX path.
 * Blocks absolute paths, backslashes, null bytes, and `..` traversal.
 */
export function normalizePath(raw) {
  if (typeof raw !== "string") throw new Error("Path must be a string.");
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes("\0") || trimmed.includes("\\")) {
    throw new Error(`Invalid workspace path: "${raw}"`);
  }
  const stripped = trimmed.replace(/^(?:\.\/)+/, "");
  if (!stripped || stripped.startsWith("/")) {
    throw new Error(`Path must stay relative to the workspace root: "${raw}"`);
  }
  const parts = stripped.split("/");
  const clean = [];
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") throw new Error(`Path traversal is not allowed: "${raw}"`);
    clean.push(part);
  }
  if (!clean.length) throw new Error(`Invalid workspace path: "${raw}"`);
  return clean.join("/");
}

function normalizePrefix(raw) {
  if (!raw || raw === "." || raw === "./") return "";
  return normalizePath(raw.replace(/\/+$/, ""));
}

const byteLength = (text) => new TextEncoder().encode(text).byteLength;

function makeNotifier() {
  const listeners = new Set();
  return {
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    emit(detail) {
      for (const fn of listeners) fn(detail);
    },
  };
}

/** In-memory workspace backed by a plain Map. */
export function createMemoryWorkspace(initial = STARTER_FILES, { label = "In-memory" } = {}) {
  const map = new Map();
  const events = makeNotifier();
  const seed = (src) => {
    map.clear();
    for (const [k, v] of Object.entries(src)) map.set(normalizePath(k), String(v));
  };
  seed(initial);

  return {
    kind: "memory",
    label,
    async list(prefix = "") {
      const clean = normalizePrefix(prefix);
      const out = [];
      for (const [path, text] of map.entries()) {
        if (!clean || path === clean || path.startsWith(clean + "/")) {
          out.push({ path, size: byteLength(text) });
        }
      }
      out.sort((a, b) => a.path.localeCompare(b.path));
      return out;
    },
    async exists(path) {
      return map.has(normalizePath(path));
    },
    async read(path) {
      const clean = normalizePath(path);
      if (!map.has(clean)) throw new Error(`File not found: ${clean}`);
      return map.get(clean);
    },
    async write(path, content) {
      const clean = normalizePath(path);
      const text = String(content ?? "");
      map.set(clean, text);
      events.emit({ type: "write", path: clean });
      return { path: clean, size: byteLength(text) };
    },
    async remove(path) {
      const clean = normalizePath(path);
      if (!map.has(clean)) throw new Error(`File not found: ${clean}`);
      map.delete(clean);
      events.emit({ type: "delete", path: clean });
    },
    async snapshot() {
      const out = {};
      for (const [k, v] of map.entries()) out[k] = v;
      return out;
    },
    async reset() {
      seed(initial);
      events.emit({ type: "reset" });
    },
    subscribe: events.subscribe,
  };
}

/** Browser OPFS workspace (`navigator.storage.getDirectory()`), falling back to memory if unavailable. */
export async function createOpfsWorkspace(dirName = "pi-harness-v1", initial = STARTER_FILES) {
  if (typeof navigator === "undefined" || !navigator.storage?.getDirectory) {
    return createMemoryWorkspace(initial, { label: "In-memory (OPFS unavailable)" });
  }
  const opfsRoot = await navigator.storage.getDirectory();
  const root = await opfsRoot.getDirectoryHandle(dirName, { create: true });
  const events = makeNotifier();

  async function walk(dir, prefix = "", out = []) {
    for await (const [name, handle] of dir.entries()) {
      const path = prefix ? `${prefix}/${name}` : name;
      if (handle.kind === "file") {
        const file = await handle.getFile();
        out.push({ path, size: file.size, handle });
      } else if (handle.kind === "directory" && !SKIP_DIRS.has(name)) {
        await walk(handle, path, out);
      }
    }
    return out;
  }

  async function resolveParent(path, create) {
    const clean = normalizePath(path);
    const parts = clean.split("/");
    const fileName = parts.pop();
    let dir = root;
    for (const seg of parts) dir = await dir.getDirectoryHandle(seg, { create });
    return { clean, dir, fileName };
  }

  async function writeRaw(path, content) {
    const { clean, dir, fileName } = await resolveParent(path, true);
    const fh = await dir.getFileHandle(fileName, { create: true });
    const writable = await fh.createWritable();
    const text = String(content ?? "");
    await writable.write(text);
    await writable.close();
    return { path: clean, size: byteLength(text) };
  }

  const existing = await walk(root);
  if (!existing.length) {
    for (const [path, text] of Object.entries(initial)) await writeRaw(path, text);
  }

  return {
    kind: "opfs",
    label: "Browser OPFS",
    async list(prefix = "") {
      const clean = normalizePrefix(prefix);
      const entries = await walk(root);
      return entries
        .filter((e) => !clean || e.path === clean || e.path.startsWith(clean + "/"))
        .map(({ path, size }) => ({ path, size }))
        .sort((a, b) => a.path.localeCompare(b.path));
    },
    async exists(path) {
      try {
        const { dir, fileName } = await resolveParent(path, false);
        await dir.getFileHandle(fileName);
        return true;
      } catch {
        return false;
      }
    },
    async read(path) {
      const { clean, dir, fileName } = await resolveParent(path, false);
      try {
        const fh = await dir.getFileHandle(fileName);
        const file = await fh.getFile();
        return await file.text();
      } catch {
        throw new Error(`File not found: ${clean}`);
      }
    },
    async write(path, content) {
      const res = await writeRaw(path, content);
      events.emit({ type: "write", path: res.path });
      return res;
    },
    async remove(path) {
      const { clean, dir, fileName } = await resolveParent(path, false);
      await dir.removeEntry(fileName);
      events.emit({ type: "delete", path: clean });
    },
    async snapshot() {
      const entries = await walk(root);
      const out = {};
      for (const e of entries) {
        const file = await e.handle.getFile();
        out[e.path] = await file.text();
      }
      return out;
    },
    async reset() {
      for await (const [name] of root.entries()) {
        await root.removeEntry(name, { recursive: true });
      }
      for (const [path, text] of Object.entries(initial)) await writeRaw(path, text);
      events.emit({ type: "reset" });
    },
    subscribe: events.subscribe,
  };
}

/** Wraps a user-selected FileSystemDirectoryHandle via the File System Access API. */
export function createDirectoryHandleWorkspace(dirHandle) {
  const events = makeNotifier();

  async function walk(dir, prefix = "", out = []) {
    if (out.length >= MAX_LOCAL_FILES) return out;
    for await (const [name, handle] of dir.entries()) {
      if (out.length >= MAX_LOCAL_FILES) break;
      const path = prefix ? `${prefix}/${name}` : name;
      if (handle.kind === "file") {
        const file = await handle.getFile();
        out.push({ path, size: file.size, handle });
      } else if (handle.kind === "directory" && !SKIP_DIRS.has(name)) {
        await walk(handle, path, out);
      }
    }
    return out;
  }

  async function resolveParent(path, create) {
    const clean = normalizePath(path);
    const parts = clean.split("/");
    const fileName = parts.pop();
    let dir = dirHandle;
    for (const seg of parts) dir = await dir.getDirectoryHandle(seg, { create });
    return { clean, dir, fileName };
  }

  return {
    kind: "local",
    label: dirHandle.name || "Local folder",
    async list(prefix = "") {
      const clean = normalizePrefix(prefix);
      const entries = await walk(dirHandle);
      return entries
        .filter((e) => !clean || e.path === clean || e.path.startsWith(clean + "/"))
        .map(({ path, size }) => ({ path, size }))
        .sort((a, b) => a.path.localeCompare(b.path));
    },
    async exists(path) {
      try {
        const { dir, fileName } = await resolveParent(path, false);
        await dir.getFileHandle(fileName);
        return true;
      } catch {
        return false;
      }
    },
    async read(path) {
      const { clean, dir, fileName } = await resolveParent(path, false);
      try {
        const fh = await dir.getFileHandle(fileName);
        const file = await fh.getFile();
        return await file.text();
      } catch {
        throw new Error(`File not found: ${clean}`);
      }
    },
    async write(path, content) {
      const { clean, dir, fileName } = await resolveParent(path, true);
      const fh = await dir.getFileHandle(fileName, { create: true });
      const writable = await fh.createWritable();
      const text = String(content ?? "");
      await writable.write(text);
      await writable.close();
      events.emit({ type: "write", path: clean });
      return { path: clean, size: byteLength(text) };
    },
    async remove(path) {
      const { clean, dir, fileName } = await resolveParent(path, false);
      await dir.removeEntry(fileName);
      events.emit({ type: "delete", path: clean });
    },
    async snapshot() {
      const entries = await walk(dirHandle);
      const out = {};
      for (const e of entries) {
        if (e.size > 256 * 1024) continue;
        const file = await e.handle.getFile();
        out[e.path] = await file.text();
      }
      return out;
    },
    subscribe: events.subscribe,
  };
}
