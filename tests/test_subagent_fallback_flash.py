import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
ENSURE_SUBAGENT = REPO / "bin" / "ensure-subagent-config.sh"
SUBAGENT_TEMPLATE = REPO / "subagent.json.template"
AGENTS_DIR = REPO / "agents"


class SubagentNoCrossModelFallbackTests(unittest.TestCase):
    def test_subagent_template_defaults(self):
        self.assertTrue(SUBAGENT_TEMPLATE.exists())
        data = json.loads(SUBAGENT_TEMPLATE.read_text())
        self.assertEqual(data.get("maxRetries"), 0)
        self.assertIn("taskDefaults", data)
        for profile in ("general", "explore", "review"):
            self.assertIn(profile, data["taskDefaults"])
            self.assertEqual(data["taskDefaults"][profile].get("fallbackModels"), [])
            self.assertEqual(data["taskDefaults"][profile].get("maxRetries"), 0)

    def test_worker_agent_spawns_disabled_and_no_fallback(self):
        worker_file = AGENTS_DIR / "worker.md"
        self.assertTrue(worker_file.exists())
        content = worker_file.read_text()
        self.assertIn("spawns: false", content)
        self.assertIn("model: antigravity/gemini-4-hydrogen:medium", content)
        self.assertIn("thinking: medium", content)
        self.assertIn("fallback_models: []", content)

    def test_flexible_hydrogen_worker_replaces_fixed_variants(self):
        flex = AGENTS_DIR / "worker-hydrogen.md"
        self.assertTrue(flex.exists())
        text = flex.read_text()
        self.assertIn("spawns: false", text)
        self.assertIn("model: antigravity/gemini-4-hydrogen", text)
        self.assertIn("thinking: medium", text)
        self.assertIn("fallback_models: []", text)
        for retired in ("worker-hydrogen-low.md", "worker-hydrogen-medium.md", "worker-hydrogen-high.md"):
            self.assertFalse((AGENTS_DIR / retired).exists(), f"{retired} must remain retired")

    def test_ensure_subagent_script_updates_config(self):
        with tempfile.TemporaryDirectory() as td:
            pi_dir = Path(td) / ".pi"
            pi_dir.mkdir(parents=True)
            subagent_file = pi_dir / "subagent.json"
            subagent_file.write_text(json.dumps({"graceTurns": 2}))

            env = {
                **os.environ,
                "HOME": td,
                "PI_CODING_AGENT_DIR": td,
            }
            res = subprocess.run(["bash", str(ENSURE_SUBAGENT)], env=env, capture_output=True, text=True)
            self.assertEqual(res.returncode, 0, res.stderr)

            data = json.loads(subagent_file.read_text())
            self.assertEqual(data.get("maxRetries"), 0)
            self.assertIn("taskDefaults", data)
            for profile in ("general", "explore", "review"):
                self.assertEqual(data["taskDefaults"][profile]["fallbackModels"], [])
                self.assertEqual(data["taskDefaults"][profile]["maxRetries"], 0)
            settings = json.loads((Path(td) / "settings.json").read_text())
            self.assertTrue(settings["retry"]["enabled"])
            self.assertEqual(settings["retry"]["provider"]["maxRetries"], 0)


if __name__ == "__main__":
    unittest.main()
