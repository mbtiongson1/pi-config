#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";

const agentDir = path.resolve(process.argv[2] || process.env.PI_CODING_AGENT_DIR || path.join(process.env.HOME || "", ".pi", "agent"));
const settingsPath = path.join(agentDir, "settings.json");
const desiredRetry = {
  enabled: true,
  maxRetries: 12,
  baseDelayMs: 1000,
  maxAgentDelayMs: 60_000,
  provider: { maxRetries: 0 },
};

if (process.argv.length > 3) {
  console.error("Usage: configure-pi-retry.mjs [agent-dir]");
  process.exit(2);
}

let current = {};
let mode = 0o600;
if (fs.existsSync(settingsPath)) {
  const stat = fs.lstatSync(settingsPath);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    console.error(`Refusing non-regular or symlinked settings file: ${settingsPath}`);
    process.exit(1);
  }
  mode = stat.mode & 0o777;
  try {
    current = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
  } catch (error) {
    console.error(`Refusing malformed settings.json (${settingsPath}): ${error.message}`);
    process.exit(1);
  }
  if (!current || typeof current !== "object" || Array.isArray(current)) {
    console.error(`Refusing settings.json that is not a JSON object: ${settingsPath}`);
    process.exit(1);
  }
}

const existingRetry = current.retry && typeof current.retry === "object" && !Array.isArray(current.retry) ? current.retry : {};
const next = {
  ...current,
  retry: {
    ...existingRetry,
    ...desiredRetry,
    provider: {
      ...(existingRetry.provider && typeof existingRetry.provider === "object" && !Array.isArray(existingRetry.provider) ? existingRetry.provider : {}),
      ...desiredRetry.provider,
    },
  },
};
const output = JSON.stringify(next, null, 2) + "\n";
if (fs.existsSync(settingsPath) && fs.readFileSync(settingsPath, "utf8") === output) {
  console.log(`✓ Pi retry policy verified: ${settingsPath}`);
  process.exit(0);
}

fs.mkdirSync(agentDir, { recursive: true, mode: 0o700 });
const tmp = path.join(agentDir, `.settings.json.retry-${process.pid}-${Date.now()}`);
try {
  const fd = fs.openSync(tmp, "wx", mode);
  try {
    fs.writeFileSync(fd, output, "utf8");
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, settingsPath);
} finally {
  try { fs.unlinkSync(tmp); } catch {}
}
console.log(`✓ Enforced Pi transient-network retry policy: ${settingsPath}`);
