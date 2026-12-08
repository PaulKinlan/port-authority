// Pi-style minimalist coding toolset backed by the client workspace and
// zero-network iframe JS sandbox.
//
// Tools use standard JSON Schema parameters so they work directly with both
// @mariozechner/pi-ai tool validation and sites/router/chat.js without runtime
// schema libraries.

import { normalizePath } from "./workspace.js";

export const DEFAULT_SYSTEM_PROMPT = `You are Pi, a crisp coding agent running directly inside the user's browser and talking to your model over a Port Authority MessagePort.

You operate on a workspace inside the user's browser using these tools:
- ls: list files in the workspace
- read: inspect file contents with line numbers (read files before editing them)
- edit: perform exact surgical text replacements (unique oldText match)
- write: create new files or rewrite whole files when appropriate
- grep: search across files for symbols or text
- delete: remove a file
- run_js: run JavaScript or execute a workspace test file in a zero-network iframe sandbox (supports ES imports of workspace files, assert(), assertEqual(), readFile(), loadModule(), and captured console output)

Guidelines:
- Read relevant files first instead of guessing contents or line numbers.
- Prefer surgical \`edit\` calls over rewriting whole files.
- After making code changes, run relevant tests or checks with \`run_js\` to verify they pass.
- Be concise and clear about what you observed and changed.`;

function countMatches(haystack, needle) {
  if (!needle) return 0;
  let count = 0;
  let idx = 0;
  while ((idx = haystack.indexOf(needle, idx)) !== -1) {
    count++;
    idx += needle.length;
  }
  return count;
}

/** Builds a compact unified-style diff slice for UI display. */
export function buildLineDiff(beforeText, afterText, contextLines = 3) {
  const before = String(beforeText).split(/\r?\n/);
  const after = String(afterText).split(/\r?\n/);

  let prefix = 0;
  while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) {
    prefix++;
  }
  let suffix = 0;
  while (
    suffix < before.length - prefix &&
    suffix < after.length - prefix &&
    before[before.length - 1 - suffix] === after[after.length - 1 - suffix]
  ) {
    suffix++;
  }

  const out = [];
  const startCtx = Math.max(0, prefix - contextLines);
  for (let i = startCtx; i < prefix; i++) {
    out.push({ kind: "ctx", oldLine: i + 1, newLine: i + 1, text: before[i] });
  }
  const delEnd = before.length - suffix;
  for (let i = prefix; i < delEnd; i++) {
    out.push({ kind: "del", oldLine: i + 1, text: before[i] });
  }
  const addEnd = after.length - suffix;
  for (let i = prefix; i < addEnd; i++) {
    out.push({ kind: "add", newLine: i + 1, text: after[i] });
  }
  const endCtx = Math.min(before.length, delEnd + contextLines);
  for (let i = delEnd; i < endCtx; i++) {
    const newLineNum = addEnd + (i - delEnd) + 1;
    out.push({ kind: "ctx", oldLine: i + 1, newLine: newLineNum, text: before[i] });
  }
  return out;
}

/**
 * Returns the array of pi-agent-core `AgentTool` definitions bound to `getWorkspace()`.
 */
export function createPiTools(getWorkspace, { runJs } = {}) {
  const ws = () => {
    const w = typeof getWorkspace === "function" ? getWorkspace() : getWorkspace;
    if (!w) throw new Error("No workspace is loaded.");
    return w;
  };

  return [
    {
      name: "ls",
      label: "List files",
      description: "List workspace files (optionally filtered to a directory prefix) along with byte sizes.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Optional directory or path prefix (defaults to workspace root)" },
        },
      },
      async execute(_id, params = {}) {
        const entries = await ws().list(params.path || "");
        const text = entries.length
          ? entries.map((e) => `${e.path} (${e.size} bytes)`).join("\n")
          : "(workspace is empty)";
        return {
          content: [{ type: "text", text }],
          details: { count: entries.length, entries },
        };
      },
    },

    {
      name: "read",
      label: "Read file",
      description: "Read a workspace file with 1-based line numbers. Supports optional offset (1-based line) and limit (line count).",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Workspace-relative path to read" },
          offset: { type: "integer", minimum: 1, description: "1-based start line (default: 1)" },
          limit: { type: "integer", minimum: 1, maximum: 500, description: "Max lines to read (default: 250)" },
        },
        required: ["path"],
      },
      async execute(_id, params) {
        const path = normalizePath(params.path);
        const raw = await ws().read(path);
        const lines = raw.split(/\r?\n/);
        const start = Math.max(1, Number.isInteger(params.offset) ? params.offset : 1);
        const limit = Math.max(1, Math.min(500, Number.isInteger(params.limit) ? params.limit : 250));
        const slice = lines.slice(start - 1, start - 1 + limit);
        const width = String(start + slice.length - 1).length;
        const numbered = slice.map((line, i) => `${String(start + i).padStart(width, " ")} | ${line}`).join("\n");
        const remaining = Math.max(0, lines.length - (start - 1 + slice.length));
        const note = remaining > 0 ? `\n... (${remaining} more lines; use offset=${start + slice.length})` : "";
        return {
          content: [{ type: "text", text: numbered + note }],
          details: { path, totalLines: lines.length, start, returned: slice.length },
        };
      },
    },

    {
      name: "write",
      label: "Write file",
      description: "Create a new workspace file or replace an existing file completely.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Workspace-relative path to write" },
          content: { type: "string", description: "Full file contents" },
        },
        required: ["path", "content"],
      },
      async execute(_id, params) {
        const path = normalizePath(params.path);
        const existed = await ws().exists(path);
        const prev = existed ? await ws().read(path) : "";
        const content = String(params.content ?? "");
        const res = await ws().write(path, content);
        const lineCount = content.split(/\r?\n/).length;
        return {
          content: [{ type: "text", text: `${existed ? "Updated" : "Created"} ${res.path} (${lineCount} lines, ${res.size} bytes).` }],
          details: { path: res.path, created: !existed, size: res.size, diff: buildLineDiff(prev, content) },
        };
      },
    },

    {
      name: "edit",
      label: "Edit file",
      description: "Replace an exact unique substring in an existing file. Include enough surrounding context if the text repeats.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Workspace-relative file path" },
          oldText: { type: "string", description: "Exact existing text to replace (must match uniquely)" },
          newText: { type: "string", description: "Replacement text" },
        },
        required: ["path", "oldText", "newText"],
      },
      async execute(_id, params) {
        const path = normalizePath(params.path);
        const content = await ws().read(path);
        const oldText = String(params.oldText ?? "");
        const newText = String(params.newText ?? "");
        if (!oldText) throw new Error("oldText must not be empty.");
        const hits = countMatches(content, oldText);
        if (hits === 0) {
          throw new Error(`Could not find oldText in ${path}. Call read on ${path} to inspect its exact contents.`);
        }
        if (hits > 1) {
          throw new Error(`Found ${hits} occurrences of oldText in ${path}. Include more surrounding context so oldText matches uniquely.`);
        }
        if (oldText === newText) {
          return {
            content: [{ type: "text", text: `No changes made to ${path} (oldText and newText are identical).` }],
            details: { path, diff: [] },
          };
        }
        const idx = content.indexOf(oldText);
        const updated = content.slice(0, idx) + newText + content.slice(idx + oldText.length);
        await ws().write(path, updated);
        const diff = buildLineDiff(content, updated);
        return {
          content: [{ type: "text", text: `Edited ${path}.` }],
          details: { path, diff },
        };
      },
    },

    {
      name: "grep",
      label: "Search files",
      description: "Search across workspace files using a regex (or literal substring if invalid regex) and return matching lines.",
      parameters: {
        type: "object",
        properties: {
          pattern: { type: "string", description: "Search pattern (regex or literal text)" },
          path: { type: "string", description: "Optional file or directory prefix to restrict the search" },
          caseSensitive: { type: "boolean", description: "Match case strictly (default: true)" },
        },
        required: ["pattern"],
      },
      async execute(_id, params) {
        const pattern = String(params.pattern ?? "");
        if (!pattern) throw new Error("pattern must not be empty.");
        const flags = params.caseSensitive === false ? "i" : "";
        let re;
        try {
          re = new RegExp(pattern, flags);
        } catch {
          re = new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), flags);
        }
        const entries = await ws().list(params.path || "");
        const matches = [];
        for (const entry of entries) {
          const text = await ws().read(entry.path);
          const lines = text.split(/\r?\n/);
          for (let i = 0; i < lines.length; i++) {
            re.lastIndex = 0;
            if (re.test(lines[i])) {
              matches.push(`${entry.path}:${i + 1}: ${lines[i]}`);
              if (matches.length >= 80) break;
            }
          }
          if (matches.length >= 80) break;
        }
        return {
          content: [{ type: "text", text: matches.length ? matches.join("\n") : `No matches for "${pattern}".` }],
          details: { count: matches.length, truncated: matches.length >= 80 },
        };
      },
    },

    {
      name: "delete",
      label: "Delete file",
      description: "Remove a file from the workspace.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Workspace-relative path to remove" },
        },
        required: ["path"],
      },
      async execute(_id, params) {
        const path = normalizePath(params.path);
        await ws().remove(path);
        return {
          content: [{ type: "text", text: `Deleted ${path}.` }],
          details: { path },
        };
      },
    },

    {
      name: "run_js",
      label: "Run JS (zero-network sandbox)",
      description: "Run JavaScript code or execute a workspace .js file inside an isolated, zero-network iframe sandbox with access to loadModule(), readFile(), assert(), assertEqual(), and console output.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Workspace .js file to execute (for example math.test.js)" },
          code: { type: "string", description: "Inline JavaScript source to execute instead of reading a file" },
        },
      },
      async execute(_id, params = {}, signal) {
        if (typeof runJs !== "function") {
          throw new Error("No JS sandbox runner is available in this environment.");
        }
        const files = await ws().snapshot();
        let entryPath = "inline.js";
        let code = typeof params.code === "string" ? params.code : "";
        if (params.path) {
          entryPath = normalizePath(params.path);
          if (!code) code = await ws().read(entryPath);
        }
        if (!code.trim()) {
          throw new Error("Provide either `path` to a workspace script or `code` to execute.");
        }
        const result = await runJs(code, files, { entryPath, signal });
        const sections = [];
        if (result.stdout) sections.push(`stdout:\n${result.stdout}`);
        if (result.stderr) sections.push(`stderr:\n${result.stderr}`);
        if (result.result !== null && result.result !== undefined) sections.push(`return: ${result.result}`);
        if (!result.ok) {
          const detail = [result.error || "Execution failed", ...sections].join("\n\n");
          throw new Error(detail);
        }
        return {
          content: [{ type: "text", text: sections.join("\n\n") || `(finished cleanly in ${result.durationMs}ms with no output)` }],
          details: { entryPath, ok: result.ok, durationMs: result.durationMs, stdout: result.stdout, stderr: result.stderr },
        };
      },
    },
  ];
}
