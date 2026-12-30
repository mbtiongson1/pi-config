#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const SUPPORTED_VERSION = "1.12.0";
const CHUNK_REL = "install/releases/1.12.0/node_modules/@earendil-works/pi-coding-agent/dist/bundle/chunks/chunk-BK73QR35.js";
const ORIGINAL_SHA256 = "10081058cc325e88fdaa98edab90af6a203ec8cac02c8dae4cc619865d49cb4c";
const OLD = "function retryDelayMs(policy,attempt){let delay=policy.baseDelayMs*2**Math.max(0,attempt-1),safeDelay=Number.isSafeInteger(delay)?delay:Number.MAX_SAFE_INTEGER;return Math.min(safeDelay,policy.maxAgentDelayMs??DEFAULT_MAX_AGENT_RETRY_DELAY_MS)}";
const MARKER = "/* pi-config-full-jitter-v1 */";
const NEW = `${MARKER}function retryDelayMs(policy,attempt){let delay=policy.baseDelayMs*2**Math.max(0,attempt-1),safeDelay=Number.isSafeInteger(delay)?delay:Number.MAX_SAFE_INTEGER,cap=Math.min(safeDelay,policy.maxAgentDelayMs??DEFAULT_MAX_AGENT_RETRY_DELAY_MS);return Math.round(cap*(0.5+Math.random()*0.5))}`;

function sha256(text) {
  return crypto.createHash("sha256").update(text).digest("hex");
}

const args = process.argv.slice(2);
let agentDir = process.env.PI_CODING_AGENT_DIR || path.join(process.env.HOME || "", ".pi", "agent");
let mode = "apply";
for (const arg of args) {
  if (arg === "--status") mode = "status";
  else if (arg === "--check") mode = "check";
  else if (arg === "--revert") mode = "revert";
  else if (!arg.startsWith("-")) agentDir = arg;
  else {
    console.error(`Unknown option: ${arg}`);
    process.exit(2);
  }
}
agentDir = path.resolve(agentDir);

function statusOrSkip(version) {
  if (version !== SUPPORTED_VERSION) {
    console.log(`unsupported:${version}`);
    return true;
  }
  return false;
}

function releaseInfo() {
  const versionFile = path.join(agentDir, "install", "current-version");
  if (!fs.existsSync(versionFile)) return { version: null, chunk: null, versionFile };
  const raw = fs.readFileSync(versionFile, "utf8").trim();
  const version = /^[0-9A-Za-z._+-]+$/.test(raw) ? raw : "invalid";
  const chunk = path.join(agentDir, "install", "releases", version, "node_modules", "@earendil-works", "pi-coding-agent", "dist", "bundle", "chunks", "chunk-BK73QR35.js");
  return { version, chunk, versionFile };
}

function atomicReplace(file, text, mode) {
  const dir = path.dirname(file);
  const tmp = path.join(dir, `.pi-retry-${process.pid}-${Date.now()}`);
  try {
    const fd = fs.openSync(tmp, "wx", mode);
    try {
      fs.writeFileSync(fd, text, "utf8");
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, file);
  } finally {
    try { fs.unlinkSync(tmp); } catch {}
  }
}

const info = releaseInfo();
if (!fs.existsSync(info.versionFile)) {
  if (mode === "status") console.log("not-installed");
  else if (mode === "apply") console.log("! Pi runtime not found; retry patch skipped");
  process.exit(0);
}
if (statusOrSkip(info.version)) {
  if (mode === "apply") console.log(`! Pi ${info.version} has not been verified for retry jitter patch; native retry settings still apply`);
  process.exit(0);
}
if (!fs.existsSync(info.chunk)) {
  console.error(`Pi ${info.version} retry chunk not found: ${info.chunk}`);
  process.exit(1);
}
const stat = fs.lstatSync(info.chunk);
if (stat.isSymbolicLink() || !stat.isFile()) {
  console.error(`Refusing non-regular or symlinked Pi retry chunk: ${info.chunk}`);
  process.exit(1);
}
const current = fs.readFileSync(info.chunk, "utf8");
const original = current.replace(NEW, OLD);
const originalHash = sha256(original);
const isOriginal = current === original && originalHash === ORIGINAL_SHA256;
const isPatched = current !== original && originalHash === ORIGINAL_SHA256 && current.includes(MARKER);
const status = isPatched ? "applied" : isOriginal ? "unpatched" : "incompatible";
if (mode === "status") {
  console.log(status);
  process.exit(status === "incompatible" ? 1 : 0);
}
if (status === "incompatible") {
  console.error(`Pi ${info.version} retry chunk does not match the guarded 1.12.0 source or exact patch: ${info.chunk}`);
  process.exit(1);
}
if (mode === "check") {
  console.log(status === "applied" ? "✓ Pi 1.12.0 jitter retry patch check passed" : "! Pi 1.12.0 jitter retry patch is not installed");
  process.exit(0);
}
if (mode === "revert") {
  if (isOriginal) {
    console.log("✓ Pi 1.12.0 jitter retry patch already absent");
    process.exit(0);
  }
  const restored = current.replace(NEW, OLD);
  if (restored.includes(MARKER) || sha256(restored) !== ORIGINAL_SHA256) {
    console.error("Cannot safely revert Pi retry patch: guarded original hash mismatch");
    process.exit(1);
  }
  atomicReplace(info.chunk, restored, stat.mode & 0o777);
  console.log("✓ Reverted Pi 1.12.0 jitter retry patch");
  process.exit(0);
}
if (isPatched) {
  console.log("✓ Pi 1.12.0 jitter retry patch already applied");
  process.exit(0);
}
if (current.split(OLD).length !== 2 || !current.includes("function retryDelayMs(policy,attempt)")) {
  console.error("Cannot patch Pi retry function: guarded structure mismatch");
  process.exit(1);
}
const patched = current.replace(OLD, NEW);
if (patched.includes(MARKER) && patched.split(MARKER).length !== 2) {
  console.error("Cannot patch Pi retry function: marker collision");
  process.exit(1);
}
atomicReplace(info.chunk, patched, stat.mode & 0o777);
console.log("✓ Applied Pi 1.12.0 bounded-jitter retry patch");
