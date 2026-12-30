import importlib.util
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / 'bin' / 'build-isolated-sandbox.py'
spec = importlib.util.spec_from_file_location('isolated_sandbox', SCRIPT)
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

class SandboxBuilderTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.runtime = self.root / 'runtime'
        self.subagent = self.root / 'subagent'
        self.runtime.mkdir(); self.subagent.mkdir()
        (self.runtime / 'package.json').write_text('{"version":"1.2.3"}')
        (self.runtime / '.env').write_text('SECRET=bad')
        (self.runtime / 'nested').mkdir()
        (self.runtime / 'nested' / 'keep').write_text('runtime')
        (self.runtime / 'nested' / 'sessions').mkdir()
        (self.runtime / 'nested' / 'sessions' / 'module.mjs').write_text('export {};')
        (self.subagent / 'package.json').write_text('{"version":"4.5.6"}')
        (self.subagent / 'index.js').write_text('module.exports = 1')

    def tearDown(self):
        self.tmp.cleanup()

    def test_copies_trees_versions_and_excludes_secret_files(self):
        out = mod.build(self.runtime, self.subagent, self.root / 'sandbox')
        rt = out / 'home/.pi/agent/install/releases/runtime'
        sa = out / 'home/.pi/agent/node_modules/@parke.dev/pi-subagent'
        self.assertEqual((rt / 'package.json').read_text(), '{"version":"1.2.3"}')
        self.assertEqual((sa / 'package.json').read_text(), '{"version":"4.5.6"}')
        self.assertEqual((rt / 'nested/keep').read_text(), 'runtime')
        self.assertTrue((rt / 'nested/sessions/module.mjs').is_file())
        self.assertFalse((rt / '.env').exists())
        self.assertEqual((out / 'home/.pi/agent/settings.json').read_text(), '{}\n')
        self.assertEqual((out / '.pi-resilience-sandbox').read_text(), 'pi-resilience-sandbox-v1\n')
        launcher = (out / 'run-pi').read_text()
        self.assertIn('env -i', launcher)
        self.assertIn('PI_OFFLINE=1', launcher)
        self.assertIn('PATH="$ROOT/bin:', launcher)
        self.assertTrue((out / 'bin/pi').is_file())
        self.assertIn('PI_CODING_AGENT_DIR="$HOME/.pi/agent"', launcher)

    def test_refuses_overwrite(self):
        out = self.root / 'existing'; out.mkdir()
        with self.assertRaises(ValueError):
            mod.build(self.runtime, self.subagent, out)

    def test_refuses_output_ancestor_of_source(self):
        with self.assertRaises(ValueError):
            mod.build(self.runtime, self.subagent, self.root)

    def test_refuses_output_inside_source(self):
        with self.assertRaises(ValueError):
            mod.build(self.runtime, self.subagent, self.runtime / 'sandbox')

    def test_rejects_symlinks_to_external_files(self):
        secret = self.root / 'outside'
        secret.write_text('not copied')
        (self.runtime / 'external-link').symlink_to(secret)
        out = self.root / 'sandbox'
        with self.assertRaises(ValueError):
            mod.build(self.runtime, self.subagent, out)
        self.assertFalse(out.exists())

    def test_missing_source_rejected(self):
        with self.assertRaises(ValueError):
            mod.build(self.root / 'missing', self.subagent, self.root / 'out')

if __name__ == '__main__':
    unittest.main()
