import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest


class LauncherStartupTest(unittest.TestCase):
    def test_launch_does_not_run_quota_maintenance(self):
        source = Path(__file__).resolve().parents[1] / "bin" / "pi"
        with tempfile.TemporaryDirectory() as tmp:
            agent = Path(tmp) / "agent"
            launcher = agent / "bin" / "pi"
            launcher.parent.mkdir(parents=True)
            shutil.copy(source, launcher)
            launcher.chmod(0o755)
            marker = agent / "maintenance-ran"
            maintenance = launcher.parent / "ensure-quota-line.sh"
            maintenance.write_text(f'#!/bin/sh\ntouch "{marker}"\n')
            maintenance.chmod(0o755)
            version = agent / "install" / "current-version"
            version.parent.mkdir(parents=True)
            version.write_text("test\n")
            executable = agent / "install" / "releases" / "test" / "node_modules" / ".bin" / "pi"
            executable.parent.mkdir(parents=True)
            executable.write_text('#!/bin/sh\nprintf "%s\\n" "$@"\n')
            executable.chmod(0o755)
            result = subprocess.run([str(launcher), "--version"], text=True, capture_output=True, env=os.environ.copy(), check=True)
            self.assertEqual(result.stdout.strip(), "--version")
            self.assertFalse(marker.exists())


if __name__ == "__main__":
    unittest.main()
