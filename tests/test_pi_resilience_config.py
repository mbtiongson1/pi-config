import json
import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
CONFIGURE = REPO / "bin" / "configure-pi-retry.mjs"
PATCH = REPO / "bin" / "patch-pi-retry.mjs"
CHUNK_REL = Path("install/releases/1.12.0/node_modules/@earendil-works/pi-coding-agent/dist/bundle/chunks/chunk-BK73QR35.js")


class PiRetrySettingsTests(unittest.TestCase):
    def test_enable_retry_preserves_unrelated_settings_and_is_idempotent(self):
        with tempfile.TemporaryDirectory() as td:
            agent = Path(td) / "agent"
            agent.mkdir()
            settings = agent / "settings.json"
            settings.write_text(json.dumps({"theme": "fav-dark", "retry": {"enabled": False, "provider": {"timeoutMs": 1234}}}))
            first = subprocess.run(["node", str(CONFIGURE), str(agent)], capture_output=True, text=True)
            self.assertEqual(first.returncode, 0, first.stderr)
            data = json.loads(settings.read_text())
            self.assertEqual(data["theme"], "fav-dark")
            self.assertTrue(data["retry"]["enabled"])
            self.assertEqual(data["retry"]["maxRetries"], 12)
            self.assertEqual(data["retry"]["baseDelayMs"], 1000)
            self.assertEqual(data["retry"]["maxAgentDelayMs"], 60000)
            self.assertEqual(data["retry"]["provider"]["maxRetries"], 0)
            self.assertEqual(data["retry"]["provider"]["timeoutMs"], 1234)
            before = settings.read_bytes()
            second = subprocess.run(["node", str(CONFIGURE), str(agent)], capture_output=True, text=True)
            self.assertEqual(second.returncode, 0, second.stderr)
            self.assertEqual(settings.read_bytes(), before)

    def test_refuses_malformed_settings_and_symlink(self):
        with tempfile.TemporaryDirectory() as td:
            agent = Path(td) / "agent"
            agent.mkdir()
            settings = agent / "settings.json"
            settings.write_text("{broken")
            res = subprocess.run(["node", str(CONFIGURE), str(agent)], capture_output=True, text=True)
            self.assertNotEqual(res.returncode, 0)
            self.assertEqual(settings.read_text(), "{broken")
            target = agent / "real.json"
            target.write_text("{}")
            settings.unlink()
            settings.symlink_to(target)
            res = subprocess.run(["node", str(CONFIGURE), str(agent)], capture_output=True, text=True)
            self.assertNotEqual(res.returncode, 0)


class PiRetryPatchTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.agent = self.root / "agent"
        source = Path.home() / ".pi/agent" / CHUNK_REL
        if not source.is_file():
            self.skipTest("installed Pi 1.12.0 retry chunk not available")
        target = self.agent / CHUNK_REL
        target.parent.mkdir(parents=True)
        shutil.copy2(source, target)
        version_file = self.agent / "install/current-version"
        version_file.parent.mkdir(parents=True, exist_ok=True)
        version_file.write_text("1.12.0\n")
        self.target = target
        self.original = target.read_bytes()

    def tearDown(self):
        self.temp.cleanup()

    def invoke(self, *args):
        return subprocess.run(["node", str(PATCH), str(self.agent), *args], capture_output=True, text=True)

    def test_apply_idempotent_revert_and_structure(self):
        self.assertEqual(self.invoke("--status").stdout.strip(), "unpatched")
        applied = self.invoke()
        self.assertEqual(applied.returncode, 0, applied.stderr)
        patched = self.target.read_bytes()
        self.assertIn(b"pi-config-full-jitter-v1", patched)
        self.assertIn(b"Math.random()*0.5", patched)
        self.assertEqual(self.invoke("--status").stdout.strip(), "applied")
        self.assertEqual(self.invoke().returncode, 0)
        self.assertEqual(self.target.read_bytes(), patched)
        reverted = self.invoke("--revert")
        self.assertEqual(reverted.returncode, 0, reverted.stderr)
        self.assertEqual(self.target.read_bytes(), self.original)

    def test_refuses_unknown_chunk(self):
        self.target.write_text("unrelated runtime")
        res = self.invoke()
        self.assertNotEqual(res.returncode, 0)
        self.assertEqual(self.target.read_text(), "unrelated runtime")

    def test_installer_applies_and_rolls_back_retry_patch_and_configs(self):
        installer = REPO / "bin/install-pi-config.sh"
        home = self.root / "home"
        agent = home / ".pi/agent"
        target = agent / CHUNK_REL
        target.parent.mkdir(parents=True)
        shutil.copy2(self.target, target)
        (agent / "install/current-version").write_text("1.12.0\n")
        settings = agent / "settings.json"
        settings.write_text(json.dumps({"theme": "fav-dark", "retry": {"enabled": False}}))
        subagent = home / ".pi/subagent.json"
        subagent.write_text(json.dumps({"graceTurns": 2, "maxRetries": 1}))
        backup = self.root / "backup"
        env = {**os.environ, "HOME": str(home), "PI_CODING_AGENT_DIR": str(agent)}
        first = subprocess.run(["bash", str(installer), "--agent-dir", str(agent), "--home-dir", str(home), "--backup-dir", str(backup)], env=env, capture_output=True, text=True)
        self.assertEqual(first.returncode, 0, first.stderr + first.stdout)
        manifest = json.loads((backup / "manifest.json").read_text())
        self.assertIn("pi-retry", manifest["packagePatches"])
        self.assertIn(b"pi-config-full-jitter-v1", target.read_bytes())
        self.assertTrue(json.loads(settings.read_text())["retry"]["enabled"])
        self.assertEqual(json.loads(subagent.read_text())["maxRetries"], 0)
        second_backup = self.root / "backup2"
        second = subprocess.run(["bash", str(installer), "--agent-dir", str(agent), "--home-dir", str(home), "--backup-dir", str(second_backup)], env=env, capture_output=True, text=True)
        self.assertEqual(second.returncode, 0, second.stderr + second.stdout)
        self.assertNotIn("pi-retry", json.loads((second_backup / "manifest.json").read_text())["packagePatches"])
        rollback = subprocess.run(["bash", str(installer), "--rollback", str(backup), "--agent-dir", str(agent), "--home-dir", str(home)], env=env, capture_output=True, text=True)
        self.assertEqual(rollback.returncode, 0, rollback.stderr + rollback.stdout)
        self.assertEqual(target.read_bytes(), self.original)
        self.assertFalse(json.loads(settings.read_text())["retry"]["enabled"])
        self.assertEqual(json.loads(subagent.read_text())["maxRetries"], 1)


if __name__ == "__main__":
    unittest.main()
