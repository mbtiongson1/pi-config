#!/usr/bin/env bash
# Idempotent pi-config installer & manifest-backed transactional rollback tool.
# Usage:
#   bash bin/install-pi-config.sh [--agent-dir <dir>] [--home-dir <dir>] [--backup-dir <dir>]
#   bash bin/install-pi-config.sh --rollback <backup-dir> [--agent-dir <dir>] [--home-dir <dir>]
set -euo pipefail
umask 077

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
repo_root="$(cd "$script_dir/.." && pwd -P)"

agent_dir="${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}"
agent_dir_explicit=false
home_dir="$HOME"
backup_dir=""
rollback_dir=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --agent-dir)
      agent_dir="$2"; agent_dir_explicit=true; shift 2 ;;
    --home-dir)
      home_dir="$2"; shift 2 ;;
    --backup-dir)
      backup_dir="$2"; shift 2 ;;
    --rollback)
      rollback_dir="$2"; shift 2 ;;
    -h|--help)
      sed -n '2,6p' "$0"; exit 0 ;;
    *)
      echo "Unknown argument: $1" >&2; exit 2 ;;
  esac
done

export HOME="$home_dir"
export PI_CODING_AGENT_DIR="$agent_dir"

run_rollback() {
  local rb_dir="$1"
  local manifest="$rb_dir/manifest.json"
  [[ -f "$manifest" ]] || { echo "Rollback manifest missing: $manifest" >&2; return 1; }

  local target_agent_dir
  target_agent_dir="$(node -e '
    const fs = require("fs");
    const path = require("path");
    const m = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    const explicit = process.argv[2] === "true";
    const supplied = path.resolve(process.argv[3]);
    const recorded = path.resolve(m.agentDir);
    if (explicit && supplied !== recorded) {
      console.error(`✗ --agent-dir (${supplied}) does not match manifest agentDir (${recorded})`);
      process.exit(2);
    }
    console.log(recorded);
  ' "$manifest" "$agent_dir_explicit" "$agent_dir")" || return 1

  local patch_revert_rc=0
  # 1. Revert only package patches that this installation applied; continue snapshot restore even on error
  if node -e 'const m=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); process.exit((m.packagePatches||[]).includes("pi-subagent") ? 0 : 1)' "$manifest"; then
    if [[ -f "$repo_root/bin/patch-pi-subagent.mjs" ]]; then
      node "$repo_root/bin/patch-pi-subagent.mjs" "$target_agent_dir" --revert || patch_revert_rc=1
    else
      echo "✗ Missing required patcher for rollback: $repo_root/bin/patch-pi-subagent.mjs" >&2
      patch_revert_rc=1
    fi
  fi
  if node -e 'const m=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); process.exit((m.packagePatches||[]).includes("pi-quota") ? 0 : 1)' "$manifest"; then
    if [[ -f "$repo_root/bin/patch-pi-quota.mjs" ]]; then
      node "$repo_root/bin/patch-pi-quota.mjs" "$target_agent_dir" --revert || patch_revert_rc=1
    else
      echo "✗ Missing required patcher for rollback: $repo_root/bin/patch-pi-quota.mjs" >&2
      patch_revert_rc=1
    fi
  fi
  if node -e 'const m=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); process.exit((m.packagePatches||[]).includes("pi-retry") ? 0 : 1)' "$manifest"; then
    if [[ -f "$repo_root/bin/patch-pi-retry.mjs" ]]; then
      node "$repo_root/bin/patch-pi-retry.mjs" "$target_agent_dir" --revert || patch_revert_rc=1
    else
      echo "✗ Missing required patcher for rollback: $repo_root/bin/patch-pi-retry.mjs" >&2
      patch_revert_rc=1
    fi
  fi

  # 2. Always remove newly created files and restore modified/removed files from snapshot
  node -e '
    const fs = require("fs");
    const path = require("path");
    const rbDir = process.argv[1];
    const m = JSON.parse(fs.readFileSync(path.join(rbDir, "manifest.json"), "utf8"));

    for (const rel of m.created || []) {
      const target = path.join(m.rootBase, rel);
      if (fs.existsSync(target)) {
        fs.rmSync(target, { recursive: true, force: true });
      }
    }
    for (const entry of [...(m.modified || []), ...(m.removed || [])]) {
      const src = path.join(rbDir, "files", entry.backupRel);
      const dst = path.join(m.rootBase, entry.rel);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(src, dst);
      if (typeof entry.mode === "number") {
        fs.chmodSync(dst, entry.mode);
      }
    }
    for (const dirRel of (m.createdDirs || []).reverse()) {
      const d = path.join(m.rootBase, dirRel);
      try {
        if (fs.existsSync(d) && fs.readdirSync(d).length === 0) {
          fs.rmdirSync(d);
        }
      } catch {}
    }
    console.log(`✓ Rolled back ${(m.created || []).length} created, ${(m.modified || []).length} modified, ${(m.removed || []).length} removed paths`);
  ' "$rb_dir"
  return "$patch_revert_rc"
}

if [[ -n "$rollback_dir" ]]; then
  run_rollback "$rollback_dir"
  exit 0
fi

if [[ -z "$backup_dir" ]]; then
  ts="$(date +%Y%m%d-%H%M%S)"
  mkdir -p -m 0700 "$home_dir/.pi/backups"
  backup_dir="$(mktemp -d "$home_dir/.pi/backups/pi-config-${ts}-XXXXXX")"
elif [[ -f "$backup_dir/manifest.json" ]]; then
  echo "✗ Refusing to overwrite existing backup manifest in $backup_dir" >&2
  exit 1
fi
mkdir -p -m 0700 "$backup_dir" "$backup_dir/files" "$agent_dir" "$home_dir/.pi"
chmod 0700 "$backup_dir" "$backup_dir/files"

# Detect exact pre-install package patch state before any mutation
subagent_needs_patch=false
if [[ -f "$agent_dir/npm/node_modules/@parke.dev/pi-subagent/package.json" && -f "$repo_root/bin/patch-pi-subagent.mjs" ]]; then
  subagent_status="$(node "$repo_root/bin/patch-pi-subagent.mjs" "$agent_dir" --status || true)"
  if [[ "$subagent_status" == "unpatched" ]]; then
    subagent_needs_patch=true
  fi
fi

retry_needs_patch=false
if [[ -f "$agent_dir/install/current-version" && -f "$repo_root/bin/patch-pi-retry.mjs" ]]; then
  retry_status="$(node "$repo_root/bin/patch-pi-retry.mjs" "$agent_dir" --status || true)"
  if [[ "$retry_status" == "unpatched" ]]; then
    retry_needs_patch=true
  fi
fi

quota_needs_patch=false
if [[ -f "$agent_dir/git/github.com/J3fp/piQuota/package.json" && -f "$repo_root/bin/patch-pi-quota.mjs" ]]; then
  quota_status="$(node "$repo_root/bin/patch-pi-quota.mjs" "$agent_dir" --status || true)"
  if [[ "$quota_status" == "unpatched" ]]; then
    quota_needs_patch=true
  fi
fi

# Phase 1: Snapshot ALL potential targets and write manifest.json BEFORE any mutation
node -e '
  const fs = require("fs");
  const path = require("path");

  const repoRoot = process.argv[1];
  const agentDir = path.resolve(process.argv[2]);
  const homeDir = path.resolve(process.argv[3]);
  const backupDir = path.resolve(process.argv[4]);
  const subagentNeedsPatch = process.argv[5] === "true";
  const quotaNeedsPatch = process.argv[6] === "true";
  const retryNeedsPatch = process.argv[7] === "true";
  const piRoot = path.join(homeDir, ".pi");

  const rootBase = "/";
  const relToRoot = (abs) => path.relative(rootBase, abs);

  const created = [];
  const createdDirs = [];
  const modified = [];
  const removed = [];
  const trackedSet = new Set();

  function trackDirCreation(absDir) {
    const parts = [];
    let cur = absDir;
    while (cur !== "/" && !fs.existsSync(cur)) {
      parts.unshift(cur);
      cur = path.dirname(cur);
    }
    for (const d of parts) {
      const rel = relToRoot(d);
      if (!createdDirs.includes(rel)) createdDirs.push(rel);
    }
  }

  function snapshotTarget(absDst, kind = "write") {
    const rel = relToRoot(absDst);
    if (trackedSet.has(rel)) return;
    trackedSet.add(rel);
    if (fs.existsSync(absDst)) {
      const st = fs.statSync(absDst);
      const backupRel = rel;
      const bPath = path.join(backupDir, "files", backupRel);
      fs.mkdirSync(path.dirname(bPath), { recursive: true, mode: 0o700 });
      fs.copyFileSync(absDst, bPath);
      fs.chmodSync(bPath, 0o600);
      const entry = { rel, backupRel, mode: st.mode & 0o777 };
      if (kind === "remove") removed.push(entry);
      else modified.push(entry);
    } else if (kind === "write") {
      trackDirCreation(path.dirname(absDst));
      created.push(rel);
    }
  }

  function planTree(srcDir, dstDir) {
    if (!fs.existsSync(srcDir)) return;
    for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
      const s = path.join(srcDir, entry.name);
      const d = path.join(dstDir, entry.name);
      if (entry.isDirectory()) planTree(s, d);
      else if (entry.isFile()) snapshotTarget(d, "write");
    }
  }

  for (const dir of ["agents", "extensions", "prompts", "themes", "bin", "patches"]) {
    planTree(path.join(repoRoot, dir), path.join(agentDir, dir));
  }
  if (fs.existsSync(path.join(repoRoot, "agent-templates.json"))) {
    snapshotTarget(path.join(agentDir, "agent-templates.json"), "write");
  }
  planTree(path.join(repoRoot, "skills", "pi-cost"), path.join(agentDir, "skills", "pi-cost"));

  // Always-managed config/state targets
  for (const target of [
    path.join(agentDir, "APPEND_SYSTEM.md"),
    path.join(agentDir, "statusline.json"),
    path.join(agentDir, "settings.json"),
    path.join(agentDir, "models.json"),
    path.join(agentDir, "ha.json"),
    path.join(piRoot, "subagent.json"),
  ]) {
    snapshotTarget(target, "write");
  }

  // Downstream optional targets that ensure-antigravity-argon.sh / ensure-quota-line.sh may mutate if present
  for (const optionalTarget of [
    path.join(homeDir, ".bashrc"),
    path.join(homeDir, ".zshrc"),
    path.join(agentDir, "antigravity-model-catalog.json"),
    path.join(agentDir, "npm", "node_modules", "pi-antigravity", "src", "client", "client.ts"),
    path.join(agentDir, "npm", "node_modules", "pi-antigravity", "src", "models", "models.ts"),
    path.join(agentDir, "npm", "node_modules", "@parke.dev", "pi-subagent", "src", "format.ts"),
    path.join(agentDir, "git", "github.com", "J3fp", "piQuota", "extensions", "quota-panel.ts"),
  ]) {
    if (fs.existsSync(optionalTarget)) {
      snapshotTarget(optionalTarget, "write");
    }
  }

  // Snapshot any additional */piQuota/extensions/quota-panel.ts under agentDir (excluding backups/)
  function walkQuotaPanels(dir) {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "backups") continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walkQuotaPanels(full);
      else if (entry.isFile() && full.endsWith(`${path.sep}piQuota${path.sep}extensions${path.sep}quota-panel.ts`)) {
        snapshotTarget(full, "write");
      }
    }
  }
  walkQuotaPanels(agentDir);

  // Retired agents
  for (const retired of ["worker-hydrogen-low.md", "worker-hydrogen-medium.md", "worker-hydrogen-high.md", "advisor-argon.md"]) {
    const abs = path.join(agentDir, "agents", retired);
    if (fs.existsSync(abs)) {
      snapshotTarget(abs, "remove");
    }
  }

  const packagePatches = [];
  if (subagentNeedsPatch) packagePatches.push("pi-subagent");
  if (quotaNeedsPatch) packagePatches.push("pi-quota");
  if (retryNeedsPatch) packagePatches.push("pi-retry");

  const manifestPath = path.join(backupDir, "manifest.json");
  fs.writeFileSync(
    manifestPath,
    JSON.stringify({ rootBase, agentDir, homeDir, created, createdDirs, modified, removed, packagePatches }, null, 2) + "\n",
    { encoding: "utf-8", mode: 0o600 },
  );
  console.log(`✓ Pre-install manifest & snapshot saved to ${backupDir}`);
' "$repo_root" "$agent_dir" "$home_dir" "$backup_dir" "$subagent_needs_patch" "$quota_needs_patch" "$retry_needs_patch"

# Auto-rollback if any mutation step fails
cleanup_on_error() {
  local rc=$?
  echo "✗ Installation failed (exit $rc); restoring pre-install state from $backup_dir" >&2
  run_rollback "$backup_dir" || true
  exit "$rc"
}
trap cleanup_on_error ERR

# Phase 2: Apply managed files, retired-agent removal, and config merges
node -e '
  const fs = require("fs");
  const path = require("path");

  const repoRoot = process.argv[1];
  const agentDir = path.resolve(process.argv[2]);

  function copyTree(srcDir, dstDir) {
    if (!fs.existsSync(srcDir)) return;
    for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
      const s = path.join(srcDir, entry.name);
      const d = path.join(dstDir, entry.name);
      if (entry.isDirectory()) {
        copyTree(s, d);
      } else if (entry.isFile()) {
        fs.mkdirSync(path.dirname(d), { recursive: true });
        fs.copyFileSync(s, d);
        fs.chmodSync(d, fs.statSync(s).mode);
      }
    }
  }

  for (const dir of ["agents", "extensions", "prompts", "themes", "bin", "patches"]) {
    copyTree(path.join(repoRoot, dir), path.join(agentDir, dir));
  }
  if (fs.existsSync(path.join(repoRoot, "agent-templates.json"))) {
    fs.copyFileSync(path.join(repoRoot, "agent-templates.json"), path.join(agentDir, "agent-templates.json"));
  }

  for (const retired of ["worker-hydrogen-low.md", "worker-hydrogen-medium.md", "worker-hydrogen-high.md", "advisor-argon.md"]) {
    fs.rmSync(path.join(agentDir, "agents", retired), { force: true });
  }

  const tplSettings = JSON.parse(fs.readFileSync(path.join(repoRoot, "settings.json.template"), "utf8"));
  const settingsPath = path.join(agentDir, "settings.json");
  let curSettings = fs.existsSync(settingsPath)
    ? JSON.parse(fs.readFileSync(settingsPath, "utf8"))
    : structuredClone(tplSettings);

  curSettings.defaultProvider = "antigravity";
  curSettings.defaultModel = "gemini-4-hydrogen";
  curSettings.defaultThinkingLevel = "high";
  curSettings.compaction = curSettings.compaction || { enabled: true, reserveTokens: 16384, keepRecentTokens: 20000 };
  curSettings.compaction.enabled = true;
  curSettings.compaction.modelOverrides = Object.assign(
    {},
    curSettings.compaction.modelOverrides || {},
    tplSettings.compaction.modelOverrides,
  );
  curSettings.quota = Object.assign({}, curSettings.quota || {}, { surface: "line" });
  const g4Head = [
    "antigravity/gemini-4-hydrogen",
    "antigravity/gemini-4-neon",
    "antigravity/gemini-4-carbon",
    "antigravity/gemini-4-argon",
  ];
  const existingEnabled = Array.isArray(curSettings.enabledModels) ? curSettings.enabledModels : tplSettings.enabledModels;
  curSettings.enabledModels = [...g4Head, ...existingEnabled.filter((m) => !g4Head.includes(m))];
  const tmpSettings = `${settingsPath}.tmp-${process.pid}`;
  fs.writeFileSync(tmpSettings, JSON.stringify(curSettings, null, 2) + "\n", { encoding: "utf-8", mode: 0o600 });
  fs.renameSync(tmpSettings, settingsPath);

  const tplModels = JSON.parse(fs.readFileSync(path.join(repoRoot, "models.json.template"), "utf8"));
  const modelsPath = path.join(agentDir, "models.json");
  let curModels = fs.existsSync(modelsPath) ? JSON.parse(fs.readFileSync(modelsPath, "utf8")) : { providers: {} };
  curModels.providers = curModels.providers || {};
  for (const prov of ["antigravity", "google-antigravity"]) {
    curModels.providers[prov] = curModels.providers[prov] || {};
    curModels.providers[prov].modelOverrides = Object.assign(
      {},
      curModels.providers[prov].modelOverrides || {},
      tplModels.providers[prov].modelOverrides,
    );
  }
  const tmpModels = `${modelsPath}.tmp-${process.pid}`;
  fs.writeFileSync(tmpModels, JSON.stringify(curModels, null, 2) + "\n", { encoding: "utf-8", mode: 0o600 });
  fs.renameSync(tmpModels, modelsPath);
' "$repo_root" "$agent_dir"

bash "$repo_root/bin/install-pi-cost.sh"
bash "$repo_root/bin/install-append-system.sh"
bash "$repo_root/bin/ensure-subagent-config.sh"
trap - ERR
echo "✓ pi-config installation complete (backup/rollback dir: $backup_dir)"
