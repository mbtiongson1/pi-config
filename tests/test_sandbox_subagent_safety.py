import hashlib
import importlib.util
import json
import tempfile
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location('sandbox_subagent_safety', Path(__file__).resolve().parents[1] / 'bin/sandbox-subagent-safety.py')
patch = importlib.util.module_from_spec(spec)
spec.loader.exec_module(patch)


class SubagentSafetyTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name) / 'sandbox'
        package = self.root / patch.PACKAGE
        (package / 'src').mkdir(parents=True)
        (self.root / '.pi-resilience-sandbox').write_text('pi-resilience-sandbox-v1\n')
        (package / 'package.json').write_text(json.dumps({'name': '@parke.dev/pi-subagent', 'version': '0.8.0'}))
        self.target = package / 'src/orchestrator.ts'
        self.original = ('prefix;' + patch.OLD + ';suffix').encode()
        self.target.write_bytes(self.original)
        self.expected = patch.EXPECTED
        patch.EXPECTED = hashlib.sha256(self.original).hexdigest()

    def tearDown(self):
        patch.EXPECTED = self.expected
        self.tmp.cleanup()

    def test_fail_closed_and_idempotent(self):
        self.assertEqual(patch.apply(self.root), 'patched')
        self.assertIn(patch.NEW.encode(), self.target.read_bytes())
        self.assertEqual(patch.apply(self.root), 'already-patched')

    def test_refuses_unknown_runtime(self):
        self.target.write_text('different')
        with self.assertRaises(ValueError):
            patch.apply(self.root)
        self.assertEqual(self.target.read_text(), 'different')

    def test_refuses_unmarked_and_live(self):
        (self.root / '.pi-resilience-sandbox').unlink()
        with self.assertRaises(ValueError):
            patch.apply(self.root)
        for candidate in (Path.home() / '.pi', Path.home(), Path.home().parent):
            with self.assertRaises(ValueError):
                patch.apply(candidate)

    def test_refuses_symlinks_and_parent_traversal(self):
        link = self.root.parent / 'link'
        link.symlink_to(self.root)
        for candidate in (link, self.root / '..' / 'sandbox'):
            with self.assertRaises(ValueError):
                patch.apply(candidate)


if __name__ == '__main__':
    unittest.main()
