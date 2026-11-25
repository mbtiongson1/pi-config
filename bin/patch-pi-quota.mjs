#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { canApplyPatch, runUnifiedPatch } from "./lib/unified-patch.mjs";

const EXPECTED_VERSION = "0.13.0";
const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, "..");
const PATCH_REL = path.join("patches", "pi-quota", "0.13.0-antigravity-and-line-tests.patch");
const patchFile = [
  path.join(repoRoot, PATCH_REL),
  path.join(os.homedir(), "pi-config", PATCH_REL),
  path.join(os.homedir(), "Documents", "pi-config", PATCH_REL),
].find((p) => fs.existsSync(p));
if (!patchFile) {
  console.error(`✗ Patch file not found (${PATCH_REL})`);
  process.exit(1);
}

const args = process.argv.slice(2);
let agentDir = process.env.PI_CODING_AGENT_DIR || path.join(process.env.HOME || "", ".pi", "agent");
let mode = "apply";
let requireInstalled = false;

for (const arg of args) {
  if (arg === "--check") mode = "check";
  else if (arg === "--status") mode = "status";
  else if (arg === "--revert") mode = "revert";
  else if (arg === "--require-installed") requireInstalled = true;
  else if (!arg.startsWith("-")) agentDir = arg;
  else {
    console.error(`Unknown option: ${arg}`);
    process.exit(2);
  }
}

const pkgDir = path.join(agentDir, "git", "github.com", "J3fp", "piQuota");
const pkgJsonPath = path.join(pkgDir, "package.json");

if (!fs.existsSync(pkgJsonPath)) {
  if (mode === "status") {
    console.log("not-installed");
    process.exit(0);
  }
  if (requireInstalled) {
    console.error(`✗ piQuota not found at ${pkgDir}`);
    process.exit(1);
  }
  console.log(`! piQuota package not installed at ${pkgDir}; skipping package patch`);
  process.exit(0);
}

const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, "utf-8"));
const installedVersion = String(pkg.version || "unknown");
const patchText = fs.readFileSync(patchFile, "utf-8");

const REQUIRED_MARKERS = [
  { file: "src/providers/antigravity.js", needle: "effectiveBaseCachedAt" },
  { file: "src/providers/antigravity.js", needle: "antigravity/cli/1.5.5" },
  { file: "src/providers/antigravity-oauth.js", needle: '"Rahularya01", "pi-antigravity"' },
  { file: "extensions/quota-panel.ts", needle: 'provider === "google-antigravity"' },
  { file: "tests/extension.test.mjs", needle: "LINE_DEFAULT_PATCHED" },
];

function verifyMarkers() {
  for (const m of REQUIRED_MARKERS) {
    const content = fs.readFileSync(path.join(pkgDir, m.file), "utf-8");
    if (!content.includes(m.needle)) {
      throw new Error(`Post-patch marker missing in ${m.file}: ${m.needle}`);
    }
  }
}

if (mode === "revert") {
  const rev = canApplyPatch(pkgDir, patchText, { reverse: true });
  if (rev.ok) {
    runUnifiedPatch(pkgDir, patchText, { reverse: true });
    console.log(`✓ Reverted piQuota (${installedVersion}) patch cleanly`);
    process.exit(0);
  }
  const fwd = canApplyPatch(pkgDir, patchText, { reverse: false });
  if (fwd.ok) {
    console.log(`✓ piQuota (${installedVersion}) already unpatched`);
    process.exit(0);
  }
  console.error(`✗ Cannot safely revert piQuota (${installedVersion}): ${rev.error}`);
  process.exit(1);
}

const alreadyApplied = canApplyPatch(pkgDir, patchText, { reverse: true });
if (mode === "status") {
  if (alreadyApplied.ok) {
    try {
      verifyMarkers();
      console.log("applied");
      process.exit(0);
    } catch {
      console.log("incompatible");
      process.exit(1);
    }
  }
  const fwd = canApplyPatch(pkgDir, patchText, { reverse: false });
  if (fwd.ok) {
    console.log("unpatched");
    process.exit(0);
  }
  console.log("incompatible");
  process.exit(1);
}
if (alreadyApplied.ok) {
  verifyMarkers();
  console.log(`✓ piQuota (${installedVersion}) Antigravity & line-test patch already applied`);
  process.exit(0);
}

const forwardCheck = canApplyPatch(pkgDir, patchText, { reverse: false });
if (!forwardCheck.ok) {
  console.error(
    `✗ piQuota patch compatibility check FAILED (installed: ${installedVersion}, target: ${EXPECTED_VERSION}):\n  ${forwardCheck.error}`,
  );
  process.exit(1);
}

if (installedVersion !== EXPECTED_VERSION) {
  console.warn(
    `! piQuota version ${installedVersion} differs from tested ${EXPECTED_VERSION}, but all patch anchors matched cleanly`,
  );
}

if (mode === "check") {
  console.log(`✓ piQuota (${installedVersion}) patch check passed cleanly`);
  process.exit(0);
}

runUnifiedPatch(pkgDir, patchText, { reverse: false });
verifyMarkers();
console.log(`✓ Applied piQuota (${installedVersion}) Antigravity & line-test patch`);
