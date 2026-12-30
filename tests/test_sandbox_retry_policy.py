import importlib.util
import hashlib
import json
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / 'bin/sandbox-retry-policy.py'
spec = importlib.util.spec_from_file_location('sandbox_retry_policy', SCRIPT)
policy = importlib.util.module_from_spec(spec)
spec.loader.exec_module(policy)


class SandboxRetryPolicyTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name) / 'sandbox'
        self.root.mkdir()
        (self.root / '.pi-resilience-sandbox').write_text('pi-resilience-sandbox-v1\n')
        self.target = self.root / policy.CHUNK
        self.target.parent.mkdir(parents=True)
        self.original = ('prefix;' + policy.OLD + ';suffix').encode()
        self.target.write_bytes(self.original)
        self.previous_hash = policy.EXPECTED
        policy.EXPECTED = hashlib.sha256(self.original).hexdigest()
        self.settings = self.root / 'home/.pi/agent/settings.json'
        self.settings.write_text('{"unrelated":true}')

    def tearDown(self):
        policy.EXPECTED = self.previous_hash
        self.temp.cleanup()

    def test_patch_idempotence_and_settings(self):
        self.assertEqual(policy.apply(self.root), 'patched')
        self.assertIn(policy.NEW.encode(), self.target.read_bytes())
        self.assertEqual(policy.apply(self.root), 'already-patched')
        config = json.loads(self.settings.read_text())
        self.assertTrue(config['unrelated'])
        self.assertTrue(config['retry']['enabled'])
        self.assertEqual(config['retry']['provider']['maxRetries'], 0)

    def test_reject_unknown_runtime_without_config_change(self):
        self.target.write_bytes(b'unknown')
        before = self.settings.read_bytes()
        with self.assertRaises(ValueError):
            policy.apply(self.root)
        self.assertEqual(self.settings.read_bytes(), before)

    def test_reject_unmarked_and_parent_path(self):
        (self.root / '.pi-resilience-sandbox').unlink()
        with self.assertRaises(ValueError):
            policy.apply(self.root)
        with self.assertRaises(ValueError):
            policy.apply(self.root / '..' / 'sandbox')

    def test_refuse_symlink(self):
        link = self.root.parent / 'link'
        link.symlink_to(self.root)
        with self.assertRaises(ValueError):
            policy.apply(link)

    def test_refuse_live_pi(self):
        for candidate in (Path.home() / '.pi', Path.home(), Path.home().parent):
            with self.assertRaises(ValueError):
                policy.apply(candidate)


if __name__ == '__main__':
    unittest.main()
