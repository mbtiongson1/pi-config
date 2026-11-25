import json
import os
import re
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]


def parse_frontmatter(path: Path) -> dict[str, str]:
    raw = path.read_text(encoding="utf-8")
    head = raw.split("\n---\n", 1)[0]
    out = {}
    for line in head.splitlines()[1:]:
        if ": " in line:
            k, v = line.split(": ", 1)
            out[k.strip()] = v.strip()
    return out


class TestGemini4Standardization(unittest.TestCase):
    def test_settings_template_hydrogen_first_and_350k_compaction(self):
        data = json.loads((REPO / "settings.json.template").read_text(encoding="utf-8"))
        self.assertEqual(data["defaultProvider"], "antigravity")
        self.assertEqual(data["defaultModel"], "gemini-4-hydrogen")
        self.assertEqual(data["defaultThinkingLevel"], "high")
        self.assertEqual(data["quota"]["surface"], "line")

        enabled = data["enabledModels"]
        self.assertEqual(
            enabled[:4],
            [
                "antigravity/gemini-4-hydrogen",
                "antigravity/gemini-4-neon",
                "antigravity/gemini-4-carbon",
                "antigravity/gemini-4-argon",
            ],
        )
        self.assertIn("openai-codex/gpt-6-luna", enabled)
        self.assertIn("openai/gpt-6-luna", enabled)

        overrides = data["compaction"]["modelOverrides"]
        for model_id in (
            "antigravity/gemini-4-hydrogen",
            "antigravity/gemini-4-neon",
            "antigravity/gemini-4-carbon",
            "antigravity/gemini-4-argon",
        ):
            self.assertEqual(overrides[model_id]["reserveTokens"], 698576)

    def test_models_template_gemini4_metadata(self):
        data = json.loads((REPO / "models.json.template").read_text(encoding="utf-8"))
        expected = {
            "gemini-4-hydrogen": 262144,
            "gemini-4-neon": 262144,
            "gemini-4-carbon": 262144,
            "gemini-4-argon": 65536,
        }
        for provider in ("antigravity", "google-antigravity"):
            overrides = data["providers"][provider]["modelOverrides"]
            for model_id, max_tokens in expected.items():
                self.assertIn(model_id, overrides)
                self.assertEqual(overrides[model_id]["contextWindow"], 1048576)
                self.assertEqual(overrides[model_id]["maxTokens"], max_tokens)

    def test_gemini4_agent_roster_and_removals(self):
        agents_dir = REPO / "agents"
        expected_agents = {
            "worker-hydrogen.md": ("antigravity/gemini-4-hydrogen", "medium"),
            "worker.md": ("antigravity/gemini-4-hydrogen:medium", "medium"),
            "scout.md": ("antigravity/gemini-4-hydrogen:minimal", "minimal"),
            "worker-neon.md": ("antigravity/gemini-4-neon", "medium"),
            "planner-neon.md": ("antigravity/gemini-4-neon:max", "max"),
            "reviewer-neon.md": ("antigravity/gemini-4-neon:high", "high"),
            "planner-agy.md": ("antigravity/gemini-4-neon:max", "max"),
            "worker-carbon.md": ("antigravity/gemini-4-carbon", "medium"),
            "planner-carbon.md": ("antigravity/gemini-4-carbon:max", "max"),
            "advisor-carbon.md": ("antigravity/gemini-4-carbon:max", "max"),
            "worker-argon.md": ("antigravity/gemini-4-argon:medium", "medium"),
            "planner-argon.md": ("antigravity/gemini-4-argon:max", "max"),
        }
        for fname, (model, thinking) in expected_agents.items():
            path = agents_dir / fname
            self.assertTrue(path.is_file(), f"Missing agent: {fname}")
            fm = parse_frontmatter(path)
            self.assertEqual(fm.get("model"), model, fname)
            self.assertEqual(fm.get("thinking"), thinking, fname)
            self.assertEqual(fm.get("fallback_models"), "[]", fname)

        advisor_carbon = parse_frontmatter(agents_dir / "advisor-carbon.md")
        self.assertEqual(advisor_carbon.get("tools"), "[]")
        self.assertEqual(advisor_carbon.get("spawns"), "false")

        reviewer_neon = parse_frontmatter(agents_dir / "reviewer-neon.md")
        self.assertEqual(reviewer_neon.get("tools"), "read, grep, find, ls")

        for retired in (
            "worker-hydrogen-low.md",
            "worker-hydrogen-medium.md",
            "worker-hydrogen-high.md",
            "advisor-argon.md",
        ):
            self.assertFalse((agents_dir / retired).exists(), f"Retired agent exists: {retired}")

    def test_worker_reasoning_overrides_work_with_and_without_model_suffix(self):
        live_policy = Path.home() / ".pi/agent/npm/node_modules/@parke.dev/pi-subagent/src/policy.ts"
        jiti_path = Path.home() / ".pi/agent/install/releases/1.6.0/node_modules/jiti/lib/jiti.cjs"
        if not live_policy.is_file() or not jiti_path.is_file():
            self.skipTest("Installed pi-subagent or jiti not available")

        script = """
        const fs = require("fs");
        const path = require("path");
        const assert = require("node:assert/strict");
        const { createJiti } = require(process.argv[1]);
        const jiti = createJiti(path.join(process.cwd(), "index.js"), { interopDefault: true });
        (async () => {
          const pkgSrc = path.dirname(process.argv[2]);
          const agentsMod = await jiti.import(path.join(pkgSrc, "agents.ts"));
          const policyMod = await jiti.import(path.join(pkgSrc, "policy.ts"));
          const repoAgents = path.join(process.argv[3], "agents");
          const catalog = new Map();
          for (const fname of fs.readdirSync(repoAgents)) {
            if (!fname.endsWith(".md")) continue;
            const stem = fname.slice(0, -3);
            const raw = fs.readFileSync(path.join(repoAgents, fname), "utf8");
            const parsed = agentsMod.parseAgentFile(stem, raw, path.join(repoAgents, fname), "user");
            if (parsed) catalog.set(parsed.name, parsed);
          }
          const parent = {
            cwd: process.argv[3],
            model: "antigravity/gemini-4-hydrogen",
            thinking: "high",
            availableTools: ["read", "bash", "edit", "write", "grep", "find", "ls"],
            activeTools: ["read", "bash", "edit", "write"],
            depth: 0,
          };
          for (const [agent, override] of [
            ["worker", "low"],
            ["worker", "xhigh"],
            ["worker-hydrogen", "low"],
            ["worker-hydrogen", "xhigh"],
            ["worker-neon", "xhigh"],
            ["worker-carbon", "high"],
            ["worker-argon", "low"],
          ]) {
            const res = policyMod.validateSubagentRequest({ agent, thinking: override, task: "Probe" }, parent, { agents: catalog });
            assert.equal(res.ok, true, res.error);
            assert.equal(res.tasks[0].requestedThinking, override, `${agent} lost explicit override ${override}`);
          }
          console.log("OVERRIDES_OK");
        })();
        """
        proc = subprocess.run(
            ["node", "-e", script, str(jiti_path), str(live_policy), str(REPO)],
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(proc.returncode, 0, proc.stderr + proc.stdout)
        self.assertIn("OVERRIDES_OK", proc.stdout)

    def test_install_reproducibility_idempotency_and_exact_rollback(self):
        with tempfile.TemporaryDirectory() as td:
            home = Path(td)
            pi_dir = home / ".pi"
            agent_dir = pi_dir / "agent"
            (agent_dir / "agents").mkdir(parents=True)
            (agent_dir / "extensions").mkdir(parents=True)

            # Seed pre-existing custom user state, retired agents, and a bearer credential to ensure preservation
            sentinel_agent = agent_dir / "agents" / "custom-user.md"
            sentinel_agent.write_text("custom", encoding="utf-8")
            retired = agent_dir / "agents" / "advisor-argon.md"
            retired.write_text("legacy-advisor-argon", encoding="utf-8")
            (agent_dir / "agents" / "worker-hydrogen-high.md").write_text("legacy-h-high", encoding="utf-8")

            settings_path = agent_dir / "settings.json"
            settings_path.write_text(
                json.dumps(
                    {
                        "theme": "favor-dark",
                        "pi-image-gen": {"customProviders": {"auth": "DO_NOT_TOUCH"}},
                        "quota": {"surface": "box"},
                    },
                    indent=2,
                ),
                encoding="utf-8",
            )
            models_path = agent_dir / "models.json"
            models_path.write_text(
                json.dumps({"providers": {"custom": {"apiKey": "KEEP_LOCAL_KEY"}}}, indent=2),
                encoding="utf-8",
            )

            backup_dir = home / "backup-run1"
            env = {**os.environ, "HOME": str(home), "PI_CODING_AGENT_DIR": str(agent_dir)}

            # 1. Initial install (also verify 0700/0600 backup permissions & shell/catalog snapshot)
            bashrc = home / ".bashrc"
            bashrc.write_text("# original bashrc\n", encoding="utf-8")
            r1 = subprocess.run(
                ["bash", str(REPO / "bin" / "install-pi-config.sh"), "--agent-dir", str(agent_dir), "--home-dir", str(home), "--backup-dir", str(backup_dir)],
                env=env,
                capture_output=True,
                text=True,
            )
            self.assertEqual(r1.returncode, 0, r1.stderr + r1.stdout)
            self.assertEqual(os.stat(backup_dir).st_mode & 0o777, 0o700)
            backed_settings = backup_dir / "files" / str(settings_path).lstrip("/")
            self.assertEqual(os.stat(backed_settings).st_mode & 0o777, 0o600)
            self.assertFalse(retired.exists(), "Retired advisor-argon.md must be pruned")
            self.assertFalse((agent_dir / "agents" / "worker-hydrogen-high.md").exists())
            self.assertTrue((agent_dir / "agents" / "worker-hydrogen.md").is_file())
            self.assertEqual(sentinel_agent.read_text(), "custom")

            installed_settings = json.loads(settings_path.read_text())
            self.assertEqual(installed_settings["defaultModel"], "gemini-4-hydrogen")
            self.assertEqual(installed_settings["quota"]["surface"], "line")
            self.assertEqual(installed_settings["pi-image-gen"]["customProviders"]["auth"], "DO_NOT_TOUCH")
            self.assertEqual(json.loads(models_path.read_text())["providers"]["custom"]["apiKey"], "KEEP_LOCAL_KEY")

            # 2. Repeated install (idempotent; retired agents do not reappear; pre-existing patches not flagged as newly applied)
            backup_dir2 = home / "backup-run2"
            r2 = subprocess.run(
                ["bash", str(REPO / "bin" / "install-pi-config.sh"), "--agent-dir", str(agent_dir), "--home-dir", str(home), "--backup-dir", str(backup_dir2)],
                env=env,
                capture_output=True,
                text=True,
            )
            self.assertEqual(r2.returncode, 0, r2.stderr + r2.stdout)
            self.assertFalse(retired.exists())
            self.assertTrue((agent_dir / "agents" / "worker-hydrogen.md").is_file())
            manifest2 = json.loads((backup_dir2 / "manifest.json").read_text())
            self.assertEqual(manifest2["packagePatches"], [])

            # Refusing existing backup manifest overwrite
            dup = subprocess.run(
                ["bash", str(REPO / "bin" / "install-pi-config.sh"), "--agent-dir", str(agent_dir), "--home-dir", str(home), "--backup-dir", str(backup_dir2)],
                env=env,
                capture_output=True,
                text=True,
            )
            self.assertNotEqual(dup.returncode, 0)
            self.assertIn("existing backup manifest", dup.stderr)

            # 3. Exact rollback of run1 removes newly introduced files and restores modified/removed files including .bashrc
            rb = subprocess.run(
                ["bash", str(REPO / "bin" / "install-pi-config.sh"), "--rollback", str(backup_dir), "--agent-dir", str(agent_dir), "--home-dir", str(home)],
                env=env,
                capture_output=True,
                text=True,
            )
            self.assertEqual(rb.returncode, 0, rb.stderr + rb.stdout)
            self.assertFalse((agent_dir / "agents" / "worker-hydrogen.md").exists(), "Rollback must remove newly introduced files")
            self.assertFalse((agent_dir / "agents" / "planner-neon.md").exists(), "Rollback must remove newly introduced files")
            self.assertEqual(retired.read_text(), "legacy-advisor-argon")
            self.assertEqual((agent_dir / "agents" / "worker-hydrogen-high.md").read_text(), "legacy-h-high")
            self.assertEqual(json.loads(settings_path.read_text())["quota"]["surface"], "box")
            self.assertEqual(sentinel_agent.read_text(), "custom")
            self.assertEqual(bashrc.read_text(), "# original bashrc\n")

    def test_package_patch_tracking_and_rollback_hermetic(self):
        patch_path = REPO / "patches/pi-quota/0.13.0-antigravity-and-line-tests.patch"
        unified_mod = REPO / "bin/lib/unified-patch.mjs"

        with tempfile.TemporaryDirectory() as td:
            home = Path(td)
            agent_dir = home / ".pi/agent"
            q_dir = agent_dir / "git/github.com/J3fp/piQuota"
            q_dir.mkdir(parents=True)
            (q_dir / "package.json").write_text(json.dumps({"name": "@j3pf/piquota", "version": "0.13.0"}))

            # Build an exact pre-image fixture dynamically from the tracked patch file (zero dependency on live ~/.pi)
            seed_script = """
            const fs = require("fs");
            const path = require("path");
            (async () => {
              const { parseUnifiedPatch } = await import(process.argv[1]);
              const patchText = fs.readFileSync(process.argv[2], "utf8");
              const targetRoot = process.argv[3];
              const files = parseUnifiedPatch(patchText);
              for (const fp of files) {
                const lines = [];
                for (const h of fp.hunks) {
                  while (lines.length < h.oldStart - 1) lines.push("// filler");
                  for (const entry of h.body) {
                    if (entry.op === " " || entry.op === "-") lines.push(entry.text);
                  }
                }
                const outPath = path.join(targetRoot, fp.relPath);
                fs.mkdirSync(path.dirname(outPath), { recursive: true });
                fs.writeFileSync(outPath, lines.join("\\n") + "\\n", "utf8");
              }
            })();
            """
            subprocess.run(["node", "-e", seed_script, str(unified_mod), str(patch_path), str(q_dir)], check=True)

            env = {**os.environ, "HOME": str(home), "PI_CODING_AGENT_DIR": str(agent_dir)}
            b1 = home / "b1"
            b2 = home / "b2"

            # First install applies pi-quota patch and records it
            r1 = subprocess.run(
                ["bash", str(REPO / "bin/install-pi-config.sh"), "--agent-dir", str(agent_dir), "--home-dir", str(home), "--backup-dir", str(b1)],
                env=env, capture_output=True, text=True,
            )
            self.assertEqual(r1.returncode, 0, r1.stderr + r1.stdout)
            self.assertEqual(json.loads((b1 / "manifest.json").read_text())["packagePatches"], ["pi-quota"])

            # Second install sees already-applied patch -> packagePatches == []
            r2 = subprocess.run(
                ["bash", str(REPO / "bin/install-pi-config.sh"), "--agent-dir", str(agent_dir), "--home-dir", str(home), "--backup-dir", str(b2)],
                env=env, capture_output=True, text=True,
            )
            self.assertEqual(r2.returncode, 0, r2.stderr + r2.stdout)
            self.assertEqual(json.loads((b2 / "manifest.json").read_text())["packagePatches"], [])

            # Mismatched --agent-dir on rollback is rejected
            bad_rb = subprocess.run(
                ["bash", str(REPO / "bin/install-pi-config.sh"), "--rollback", str(b2), "--agent-dir", str(home / "wrong"), "--home-dir", str(home)],
                env=env, capture_output=True, text=True,
            )
            self.assertNotEqual(bad_rb.returncode, 0)
            self.assertIn("does not match manifest agentDir", bad_rb.stderr)

            # Rolling back b2 without --agent-dir reads manifest.agentDir and keeps pi-quota patched
            rb2 = subprocess.run(
                ["bash", str(REPO / "bin/install-pi-config.sh"), "--rollback", str(b2), "--home-dir", str(home)],
                env={**os.environ, "HOME": str(home)}, capture_output=True, text=True,
            )
            self.assertEqual(rb2.returncode, 0, rb2.stderr + rb2.stdout)
            st2 = subprocess.run(["node", str(REPO / "bin/patch-pi-quota.mjs"), str(agent_dir), "--status"], capture_output=True, text=True)
            self.assertEqual(st2.stdout.strip(), "applied")

            # Rolling back b1 without --agent-dir reverts pi-quota back to unpatched
            rb1 = subprocess.run(
                ["bash", str(REPO / "bin/install-pi-config.sh"), "--rollback", str(b1), "--home-dir", str(home)],
                env={**os.environ, "HOME": str(home)}, capture_output=True, text=True,
            )
            self.assertEqual(rb1.returncode, 0, rb1.stderr + rb1.stdout)
            st1 = subprocess.run(["node", str(REPO / "bin/patch-pi-quota.mjs"), str(agent_dir), "--status"], capture_output=True, text=True)
            self.assertEqual(st1.stdout.strip(), "unpatched")

            # If patch reversal fails on rollback, created removals AND modified/removed restorations STILL execute and exit nonzero
            (agent_dir / "agents").mkdir(parents=True, exist_ok=True)
            (agent_dir / "settings.json").write_text(json.dumps({"quota": {"surface": "box"}}), encoding="utf-8")
            (agent_dir / "agents/advisor-argon.md").write_text("pre-r3-advisor", encoding="utf-8")
            b3 = home / "b3"
            r3 = subprocess.run(
                ["bash", str(REPO / "bin/install-pi-config.sh"), "--agent-dir", str(agent_dir), "--home-dir", str(home), "--backup-dir", str(b3)],
                env=env, capture_output=True, text=True,
            )
            self.assertEqual(r3.returncode, 0, r3.stderr + r3.stdout)
            (q_dir / "src/providers/antigravity.js").write_text("// externally altered post-install\n")
            rb3 = subprocess.run(
                ["bash", str(REPO / "bin/install-pi-config.sh"), "--rollback", str(b3), "--home-dir", str(home)],
                env={**os.environ, "HOME": str(home)}, capture_output=True, text=True,
            )
            self.assertNotEqual(rb3.returncode, 0)
            self.assertFalse((agent_dir / "agents/worker-hydrogen.md").exists(), "Snapshot cleanup must still run when patch revert fails")
            self.assertEqual(json.loads((agent_dir / "settings.json").read_text())["quota"]["surface"], "box")
            self.assertEqual((agent_dir / "agents/advisor-argon.md").read_text(), "pre-r3-advisor")

    def test_durable_patchers_fail_visibly_on_upstream_incompatibility(self):
        with tempfile.TemporaryDirectory() as td:
            agent_dir = Path(td)
            pkg = agent_dir / "npm/node_modules/@parke.dev/pi-subagent"
            (pkg / "src").mkdir(parents=True)
            (pkg / "package.json").write_text(json.dumps({"name": "@parke.dev/pi-subagent", "version": "0.9.0"}))
            (pkg / "src/policy.ts").write_text("// incompatible upstream 0.9.0 change\n")

            res = subprocess.run(
                ["node", str(REPO / "bin/patch-pi-subagent.mjs"), str(agent_dir), "--require-installed"],
                capture_output=True,
                text=True,
            )
            self.assertNotEqual(res.returncode, 0)
            self.assertIn("compatibility check FAILED", res.stderr)
            self.assertIn("0.9.0", res.stderr)

            q_pkg = agent_dir / "git/github.com/J3fp/piQuota"
            (q_pkg / "src/providers").mkdir(parents=True)
            (q_pkg / "package.json").write_text(json.dumps({"name": "@j3pf/piquota", "version": "0.14.0"}))
            (q_pkg / "src/providers/antigravity.js").write_text("// incompatible upstream 0.14.0 change\n")

            res_q = subprocess.run(
                ["node", str(REPO / "bin/patch-pi-quota.mjs"), str(agent_dir), "--require-installed"],
                capture_output=True,
                text=True,
            )
            self.assertNotEqual(res_q.returncode, 0)
            self.assertIn("compatibility check FAILED", res_q.stderr)
            self.assertIn("0.14.0", res_q.stderr)

    def test_no_secrets_in_templates_or_patches(self):
        secret_patterns = [
            re.compile(r"Bearer\s+[A-Za-z0-9._-]{20,}"),
            re.compile(r"eyJ[A-Za-z0-9_-]{15,}\.eyJ[A-Za-z0-9_-]{15,}"),
            re.compile(r"sk-[A-Za-z0-9_-]{20,}"),
            re.compile(r"AIza[0-9A-Za-z_-]{20,}"),
        ]
        targets = [
            REPO / "settings.json.template",
            REPO / "models.json.template",
            REPO / "subagent.json.template",
            REPO / "agent-templates.json",
            *sorted((REPO / "patches").rglob("*.patch")),
            *sorted((REPO / "bin").glob("*.sh")),
            *sorted((REPO / "bin").rglob("*.mjs")),
        ]
        for path in targets:
            text = path.read_text(encoding="utf-8")
            for pat in secret_patterns:
                self.assertIsNone(pat.search(text), f"Potential credential leaked in {path}: {pat.pattern}")


if __name__ == "__main__":
    unittest.main()
