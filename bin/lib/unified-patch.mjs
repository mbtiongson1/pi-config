import fs from "node:fs";
import path from "node:path";

/**
 * Parse a standard unified diff into per-file hunk structures.
 * Supports `--- a/<rel>` / `+++ b/<rel>` headers.
 */
export function parseUnifiedPatch(patchText) {
  const lines = patchText.replace(/\r\n/g, "\n").split("\n");
  const files = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (!line.startsWith("--- ")) {
      i += 1;
      continue;
    }
    const oldHeader = line.slice(4).split("\t")[0].trim();
    i += 1;
    if (i >= lines.length || !lines[i].startsWith("+++ ")) {
      throw new Error(`Malformed patch near line ${i}: expected +++ header after --- ${oldHeader}`);
    }
    const newHeader = lines[i].slice(4).split("\t")[0].trim();
    i += 1;

    const cleanPath = (h) => (h.startsWith("a/") || h.startsWith("b/") ? h.slice(2) : h);
    const relPath = cleanPath(newHeader !== "/dev/null" ? newHeader : oldHeader);
    if (!relPath || relPath.startsWith("/") || relPath.split("/").includes("..")) {
      throw new Error(`Unsafe patch target path: ${relPath}`);
    }

    const hunks = [];
    while (i < lines.length && !lines[i].startsWith("--- ")) {
      if (lines[i].startsWith("@@ ")) {
        const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(lines[i]);
        if (!m) {
          throw new Error(`Malformed hunk header in ${relPath}: ${lines[i]}`);
        }
        const oldStart = Number(m[1]);
        const oldCount = m[2] === undefined ? 1 : Number(m[2]);
        const newStart = Number(m[3]);
        const newCount = m[4] === undefined ? 1 : Number(m[4]);
        i += 1;
        const body = [];
        while (i < lines.length && !lines[i].startsWith("@@ ") && !lines[i].startsWith("--- ")) {
          const hline = lines[i];
          if (hline === "\\ No newline at end of file") {
            i += 1;
            continue;
          }
          if (hline.length === 0 && i === lines.length - 1) {
            i += 1;
            break;
          }
          const prefix = hline[0];
          if (prefix !== " " && prefix !== "-" && prefix !== "+") {
            break;
          }
          body.push({ op: prefix, text: hline.slice(1) });
          i += 1;
        }
        hunks.push({ oldStart, oldCount, newStart, newCount, body });
      } else {
        i += 1;
      }
    }
    if (hunks.length > 0) {
      files.push({ relPath, hunks });
    }
  }

  if (files.length === 0) {
    throw new Error("Patch contained no file hunks");
  }
  return files;
}

function applyFileHunks(originalText, filePatch, reverse) {
  const hasTrailingNewline = originalText.endsWith("\n");
  const lines = originalText.split("\n");
  if (hasTrailingNewline) lines.pop();

  let offset = 0;
  const out = [...lines];

  for (let hIdx = 0; hIdx < filePatch.hunks.length; hIdx += 1) {
    const h = filePatch.hunks[hIdx];
    const start0 = (reverse ? h.newStart : h.oldStart) - 1 + offset;
    const expected = [];
    const replacement = [];

    for (const entry of h.body) {
      if (entry.op === " ") {
        expected.push(entry.text);
        replacement.push(entry.text);
      } else if ((!reverse && entry.op === "-") || (reverse && entry.op === "+")) {
        expected.push(entry.text);
      } else if ((!reverse && entry.op === "+") || (reverse && entry.op === "-")) {
        replacement.push(entry.text);
      }
    }

    const matchesAt = (pos) => {
      if (pos < 0 || pos + expected.length > out.length) return false;
      for (let k = 0; k < expected.length; k += 1) {
        if (out[pos + k] !== expected[k]) return false;
      }
      return true;
    };

    let targetPos = -1;
    if (matchesAt(start0)) {
      targetPos = start0;
    } else {
      // Allow modest line-number drift (e.g. from independent ensure-quota-line edits in another section)
      for (let delta = 1; delta <= 80; delta += 1) {
        if (matchesAt(start0 + delta)) {
          targetPos = start0 + delta;
          break;
        }
        if (matchesAt(start0 - delta)) {
          targetPos = start0 - delta;
          break;
        }
      }
    }

    if (targetPos === -1) {
      const preview = expected.slice(0, 3).join(" | ");
      throw new Error(
        `Hunk #${hIdx + 1} mismatch in ${filePatch.relPath} around line ${(reverse ? h.newStart : h.oldStart)} (expected: ${preview})`,
      );
    }

    out.splice(targetPos, expected.length, ...replacement);
    offset += replacement.length - expected.length;
  }

  return out.join("\n") + (hasTrailingNewline || out.length > 0 ? "\n" : "");
}

/**
 * Evaluate or apply a unified patch atomically across all files.
 * Returns { ok: true, results: [...] } or throws with exact hunk diagnostics.
 */
export function runUnifiedPatch(targetDir, patchText, { reverse = false, dryRun = false } = {}) {
  const root = path.resolve(targetDir);
  const parsed = parseUnifiedPatch(patchText);
  const staged = [];

  for (const filePatch of parsed) {
    const absPath = path.resolve(root, filePatch.relPath);
    if (!absPath.startsWith(root + path.sep)) {
      throw new Error(`Resolved path escapes targetDir: ${absPath}`);
    }
    if (!fs.existsSync(absPath)) {
      throw new Error(`Target file missing: ${absPath}`);
    }
    const mode = fs.statSync(absPath).mode;
    const original = fs.readFileSync(absPath, "utf-8");
    const updated = applyFileHunks(original, filePatch, reverse);
    staged.push({ relPath: filePatch.relPath, absPath, mode, original, updated });
  }

  if (!dryRun) {
    const tmpFiles = [];
    const replaced = [];
    try {
      for (const item of staged) {
        const tmp = `${item.absPath}.tmp-${process.pid}`;
        fs.writeFileSync(tmp, item.updated, { encoding: "utf-8", mode: item.mode });
        tmpFiles.push({ tmp, item });
      }
      for (const { tmp, item } of tmpFiles) {
        fs.renameSync(tmp, item.absPath);
        replaced.push(item);
      }
    } catch (err) {
      // Best-effort transactional rollback for any file already replaced
      for (const item of replaced.reverse()) {
        try {
          const rbTmp = `${item.absPath}.rb-${process.pid}`;
          fs.writeFileSync(rbTmp, item.original, { encoding: "utf-8", mode: item.mode });
          fs.renameSync(rbTmp, item.absPath);
        } catch {}
      }
      for (const { tmp } of tmpFiles) {
        try {
          if (fs.existsSync(tmp)) fs.rmSync(tmp, { force: true });
        } catch {}
      }
      throw err;
    }
  }

  return { ok: true, files: staged.map((s) => s.relPath) };
}

export function canApplyPatch(targetDir, patchText, { reverse = false } = {}) {
  try {
    runUnifiedPatch(targetDir, patchText, { reverse, dryRun: true });
    return { ok: true, error: null };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
