// Zero-network iframe sandbox runner & preview builder for the Pi harness.
//
// Both runInSandbox() and buildPreviewSrcdoc() execute code inside an opaque
// origin iframe (`sandbox="allow-scripts"`, no `allow-same-origin`) with a
// `default-src 'none'` CSP so code cannot touch the parent DOM, storage,
// cookies, or any network endpoint.

import { normalizePath } from "./workspace.js";

const MAX_LOG_CHARS = 64 * 1024;
const escapeInlineTag = (tag, text) => String(text ?? "").replace(new RegExp(`</(${tag})`, "gi"), "<\\/$1");

function dirname(filePath) {
  const idx = filePath.lastIndexOf("/");
  return idx === -1 ? "" : filePath.slice(0, idx);
}

export function resolveModulePath(fromFile, specifier) {
  if (typeof specifier !== "string" || (!specifier.startsWith("./") && !specifier.startsWith("../") && !specifier.startsWith("/"))) {
    throw new Error(`Bare module imports are disabled in the zero-network sandbox: "${specifier}"`);
  }
  if (specifier.startsWith("/")) return normalizePath(specifier.slice(1));
  const base = dirname(fromFile);
  const combined = base ? `${base}/${specifier}` : specifier;
  const parts = combined.split("/");
  const stack = [];
  for (const seg of parts) {
    if (!seg || seg === ".") continue;
    if (seg === "..") {
      if (!stack.length) throw new Error(`Module import escapes workspace root: "${specifier}" from "${fromFile}"`);
      stack.pop();
    } else {
      stack.push(seg);
    }
  }
  return normalizePath(stack.join("/"));
}

/**
 * Lightweight line-level ESM -> async factory rewriter so small browser modules
 * (`import ... from "./x.js"`, `export ...`) execute inside an opaque sandbox
 * with zero network or `blob:` script URLs.
 */
export function rewriteEsmToFactoryBody(source) {
  const lines = String(source ?? "").split(/\r?\n/);
  const out = [];
  const exportsList = [];
  let tmpSeq = 0;

  for (const line of lines) {
    const trimmed = line.trim();

    // import "./side-effect.js";
    let m = /^import\s+["']([^"']+)["']\s*;?$/.exec(trimmed);
    if (m) {
      out.push(`await __import(${JSON.stringify(m[1])});`);
      continue;
    }

    // import * as ns from "./mod.js";
    m = /^import\s+\*\s+as\s+([A-Za-z_$][\w$]*)\s+from\s+["']([^"']+)["']\s*;?$/.exec(trimmed);
    if (m) {
      out.push(`const ${m[1]} = await __import(${JSON.stringify(m[2])});`);
      continue;
    }

    // import def, { a, b as c } from "./mod.js";
    m = /^import\s+([A-Za-z_$][\w$]*)\s*,\s*\{([^}]+)\}\s+from\s+["']([^"']+)["']\s*;?$/.exec(trimmed);
    if (m) {
      const id = `__m${++tmpSeq}`;
      const binds = m[2].split(",").map((s) => s.trim()).filter(Boolean).map((s) => s.replace(/\s+as\s+/g, ": ")).join(", ");
      out.push(`const ${id} = await __import(${JSON.stringify(m[3])}); const ${m[1]} = ${id}.default; const { ${binds} } = ${id};`);
      continue;
    }

    // import { a, b as c } from "./mod.js";
    m = /^import\s+\{([^}]+)\}\s+from\s+["']([^"']+)["']\s*;?$/.exec(trimmed);
    if (m) {
      const binds = m[1].split(",").map((s) => s.trim()).filter(Boolean).map((s) => s.replace(/\s+as\s+/g, ": ")).join(", ");
      out.push(`const { ${binds} } = await __import(${JSON.stringify(m[2])});`);
      continue;
    }

    // import def from "./mod.js";
    m = /^import\s+([A-Za-z_$][\w$]*)\s+from\s+["']([^"']+)["']\s*;?$/.exec(trimmed);
    if (m) {
      out.push(`const ${m[1]} = (await __import(${JSON.stringify(m[2])})).default;`);
      continue;
    }

    // export default ...
    m = /^export\s+default\s+([\s\S]+)$/.exec(trimmed);
    if (m) {
      out.push(`__exports.default = ${m[1]}`);
      continue;
    }

    // export [async] function name(
    m = /^export\s+(async\s+)?function\s+([A-Za-z_$][\w$]*)([\s\S]*)$/.exec(trimmed);
    if (m) {
      out.push(`${m[1] || ""}function ${m[2]}${m[3]}`);
      exportsList.push([m[2], m[2]]);
      continue;
    }

    // export class Name
    m = /^export\s+class\s+([A-Za-z_$][\w$]*)([\s\S]*)$/.exec(trimmed);
    if (m) {
      out.push(`class ${m[1]}${m[2]}`);
      exportsList.push([m[1], m[1]]);
      continue;
    }

    // export const|let|var name = ...
    m = /^export\s+(const|let|var)\s+([A-Za-z_$][\w$]*)([\s\S]*)$/.exec(trimmed);
    if (m) {
      out.push(`${m[1]} ${m[2]}${m[3]}`);
      exportsList.push([m[2], m[2]]);
      continue;
    }

    // export { a, b as c };
    m = /^export\s+\{([^}]+)\}\s*;?$/.exec(trimmed);
    if (m) {
      for (const part of m[1].split(",").map((s) => s.trim()).filter(Boolean)) {
        const asMatch = /^([A-Za-z_$][\w$]*)\s+as\s+([A-Za-z_$][\w$]*)$/.exec(part);
        if (asMatch) exportsList.push([asMatch[2], asMatch[1]]);
        else exportsList.push([part, part]);
      }
      continue;
    }

    out.push(line);
  }

  for (const [expName, localName] of exportsList) {
    out.push(`__exports[${JSON.stringify(expName)}] = ${localName};`);
  }
  return out.join("\n");
}

function collectModuleGraph(files, entryPath) {
  const modules = new Map();
  const visit = (path) => {
    const clean = normalizePath(path);
    if (modules.has(clean)) return;
    if (!Object.hasOwn(files, clean)) throw new Error(`Missing module in workspace: ${clean}`);
    const src = files[clean];
    modules.set(clean, src);
    const lines = String(src).split(/\r?\n/);
    for (const line of lines) {
      const m = /^\s*import(?:\s+[\s\S]*?\s+from)?\s+["']([^"']+)["']/.exec(line);
      if (m) visit(resolveModulePath(clean, m[1]));
    }
  };
  visit(entryPath);
  return modules;
}

const SANDBOX_SRCDOC = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval';">
</head>
<body>
<script>
const __rewrite = ${rewriteEsmToFactoryBody.toString()};
const __AsyncFn = Object.getPrototypeOf(async function () {}).constructor;

function formatVal(v) {
  if (typeof v === "string") return v;
  if (v instanceof Error) return v.stack || v.name + ": " + v.message;
  try { return JSON.stringify(v, null, 2); } catch { return String(v); }
}

function resolvePath(fromFile, spec) {
  if (typeof spec !== "string" || (!spec.startsWith("./") && !spec.startsWith("../") && !spec.startsWith("/"))) {
    throw new Error('Only workspace-relative imports (./ or ../) are available in the sandbox: "' + spec + '"');
  }
  const base = fromFile.includes("/") ? fromFile.slice(0, fromFile.lastIndexOf("/")) : "";
  const raw = spec.startsWith("/") ? spec.slice(1) : (base ? base + "/" + spec : spec);
  const stack = [];
  for (const p of raw.split("/")) {
    if (!p || p === ".") continue;
    if (p === "..") {
      if (!stack.length) throw new Error("Import escapes workspace root: " + spec);
      stack.pop();
    } else stack.push(p);
  }
  return stack.join("/");
}

addEventListener("message", async (event) => {
  if (event.source !== parent || !event.data || event.data.t !== "run" || !event.ports[0]) return;
  const port = event.ports[0];
  const { code, files, entryPath } = event.data;
  const stdout = [];
  const stderr = [];
  let charCount = 0;
  const append = (arr, args) => {
    if (charCount >= ${MAX_LOG_CHARS}) return;
    const line = args.map(formatVal).join(" ");
    charCount += line.length;
    arr.push(line);
  };
  const sandboxConsole = {
    log: (...a) => append(stdout, a),
    info: (...a) => append(stdout, a),
    warn: (...a) => append(stderr, a),
    error: (...a) => append(stderr, a),
  };
  const assert = (cond, msg = "Assertion failed") => {
    if (!cond) throw new Error(msg);
  };
  const assertEqual = (actual, expected, msg) => {
    const a = JSON.stringify(actual);
    const e = JSON.stringify(expected);
    if (a !== e) throw new Error((msg ? msg + ": " : "") + "expected " + e + ", got " + a);
  };
  const readFile = (path) => {
    const clean = resolvePath("", path.startsWith("./") || path.startsWith("/") ? path : "./" + path);
    if (!Object.prototype.hasOwnProperty.call(files, clean)) throw new Error("File not found: " + path);
    return files[clean];
  };
  const cache = new Map();
  async function loadModule(spec, fromFile = entryPath || "script.js") {
    const target = resolvePath(fromFile, spec.startsWith("./") || spec.startsWith("../") || spec.startsWith("/") ? spec : "./" + spec);
    if (cache.has(target)) return cache.get(target);
    if (!Object.prototype.hasOwnProperty.call(files, target)) throw new Error("Module not found: " + target);
    const __exports = {};
    cache.set(target, __exports);
    const body = __rewrite(files[target]);
    const fn = new __AsyncFn("__exports", "__import", "console", "files", "readFile", "loadModule", "assert", "assertEqual", body);
    await fn(__exports, (child) => loadModule(child, target), sandboxConsole, files, readFile, (s) => loadModule(s, target), assert, assertEqual);
    return __exports;
  }

  try {
    const __exports = {};
    const body = __rewrite(code);
    const fn = new __AsyncFn("__exports", "__import", "console", "files", "readFile", "loadModule", "assert", "assertEqual", body);
    const ret = await fn(__exports, (spec) => loadModule(spec, entryPath || "script.js"), sandboxConsole, files, readFile, (s) => loadModule(s, entryPath || "script.js"), assert, assertEqual);
    port.postMessage({ ok: true, stdout: stdout.join("\\n"), stderr: stderr.join("\\n"), result: ret === undefined ? null : formatVal(ret) });
  } catch (err) {
    port.postMessage({ ok: false, stdout: stdout.join("\\n"), stderr: stderr.join("\\n"), error: err && err.stack ? err.stack : String(err) });
  }
}, { once: true });
</script>
</body>
</html>`;

/**
 * Executes user/agent JavaScript inside an opaque-origin zero-network
 * sandboxed iframe (`default-src 'none'`).
 */
export function runInSandbox(code, files = {}, { entryPath = "script.js", timeoutMs = 5000, signal } = {}) {
  if (typeof document === "undefined") {
    return Promise.reject(new Error("runInSandbox requires a browser DOM."));
  }
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException("Aborted", "AbortError"));

    const started = performance.now();
    const frame = document.createElement("iframe");
    frame.setAttribute("sandbox", "allow-scripts");
    frame.hidden = true;
    frame.title = "Zero-network JS sandbox";

    const channel = new MessageChannel();
    let settled = false;

    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      try { channel.port1.close(); } catch {}
      frame.remove();
    };

    const done = (fn, val) => {
      if (settled) return;
      settled = true;
      cleanup();
      fn(val);
    };

    const timer = setTimeout(() => {
      done(reject, new Error(`Sandbox execution timed out after ${timeoutMs}ms.`));
    }, timeoutMs);

    const onAbort = () => done(reject, new DOMException("Sandbox execution aborted.", "AbortError"));
    signal?.addEventListener("abort", onAbort, { once: true });

    channel.port1.onmessage = (event) => {
      const data = event.data || {};
      const durationMs = Math.round(performance.now() - started);
      done(resolve, { ...data, durationMs });
    };

    frame.onload = () => {
      try {
        frame.contentWindow.postMessage({ t: "run", code, files, entryPath }, "*", [channel.port2]);
      } catch (err) {
        done(reject, err);
      }
    };

    frame.srcdoc = SANDBOX_SRCDOC;
    document.body.append(frame);
  });
}

/**
 * Builds a zero-network `srcdoc` HTML string from workspace files by inlining
 * local `<link rel="stylesheet">` and bundling relative ES `<script>` tags so
 * workspace HTML previews run inside `<iframe sandbox="allow-scripts">` with
 * `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'`.
 */
export function buildPreviewSrcdoc(files, entry = "index.html") {
  const cleanEntry = normalizePath(entry);
  if (!Object.hasOwn(files, cleanEntry)) {
    throw new Error(`Preview entry file not found: ${cleanEntry}`);
  }
  let html = String(files[cleanEntry]);
  const cspMeta = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\'; style-src \'unsafe-inline\'; img-src data:;">';

  if (/<head[^>]*>/i.test(html)) {
    html = html.replace(/<head[^>]*>/i, (m) => `${m}\n  ${cspMeta}`);
  } else {
    html = `<!doctype html><html><head>${cspMeta}</head><body>${html}</body></html>`;
  }

  // Inline local stylesheets: <link rel="stylesheet" href="./style.css">
  html = html.replace(/<link\b[^>]*rel=["']stylesheet["'][^>]*href=["']([^"']+)["'][^>]*>/gi, (full, href) => {
    try {
      const target = resolveModulePath(cleanEntry, href);
      if (!Object.hasOwn(files, target)) return full;
      return `<style>\n${escapeInlineTag("style", files[target])}\n</style>`;
    } catch {
      return full;
    }
  });

  // Inline local scripts (bundling relative module imports without eval or network):
  html = html.replace(/<script\b([^>]*)src=["']([^"']+)["']([^>]*)><\/script>/gi, (full, before, src, after) => {
    const attrs = `${before} ${after}`;
    let target;
    try {
      target = resolveModulePath(cleanEntry, src);
    } catch {
      return full;
    }
    if (!Object.hasOwn(files, target)) return full;

    const isModule = /\btype=["']module["']/i.test(attrs);
    if (!isModule) {
      return `<script>\n${escapeInlineTag("script", files[target])}\n</script>`;
    }

    const graph = collectModuleGraph(files, target);
    const factories = [];
    for (const [modPath, modSrc] of graph.entries()) {
      const body = escapeInlineTag("script", rewriteEsmToFactoryBody(modSrc));
      factories.push(`${JSON.stringify(modPath)}: async (__exports, __import) => {\n${body}\n}`);
    }
    const runner = `<script>
(async () => {
  const __factories = {\n${factories.join(",\n")}\n  };
  const __cache = new Map();
  const __resolve = (from, spec) => {
    const base = from.includes("/") ? from.slice(0, from.lastIndexOf("/")) : "";
    const raw = spec.startsWith("/") ? spec.slice(1) : (base ? base + "/" + spec : spec);
    const stack = [];
    for (const seg of raw.split("/")) {
      if (!seg || seg === ".") continue;
      if (seg === "..") stack.pop();
      else stack.push(seg);
    }
    return stack.join("/");
  };
  async function __load(id) {
    if (__cache.has(id)) return __cache.get(id);
    const fn = __factories[id];
    if (!fn) throw new Error("Missing bundled module: " + id);
    const exports = {};
    __cache.set(id, exports);
    await fn(exports, (spec) => __load(__resolve(id, spec)));
    return exports;
  }
  await __load(${JSON.stringify(target)});
})().catch((err) => console.error(err));
</script>`;
    return runner;
  });

  return html;
}
