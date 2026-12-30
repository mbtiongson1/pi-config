#!/usr/bin/env python3
"""Disable ambiguous subagent replacement attempts in a marked sandbox copy.

Same-process Pi agent retries are unaffected. No process restart is attempted.
"""
import argparse
import hashlib
import json
from pathlib import Path
import os
import tempfile

PACKAGE = Path('home/.pi/agent/node_modules/@parke.dev/pi-subagent')
EXPECTED = '752a0540afd2faba3cc2d41709acf07f7d3f2d154ee64063ae50136ab408a77b'
OLD = 'const canRetry = attempt < maxAttempts && !options.signal?.aborted && isTransientFailure(result);'
NEW = 'const canRetry = false; // sandbox: no replacement after an uncertain worker outcome'


def safe_path(path):
    if '..' in path.parts:
        raise ValueError('parent path components are not supported')
    path = path.absolute()
    for part in (path, *path.parents):
        if part.is_symlink():
            raise ValueError('symlink paths are not supported')
    return path


def apply(root):
    root = safe_path(Path(root).expanduser())
    live = (Path.home() / '.pi').resolve()
    if '.pi' in root.parts or root == live or live in root.parents or root in live.parents:
        raise ValueError('refusing a root that overlaps a Pi directory')
    marker = safe_path(root / '.pi-resilience-sandbox')
    if not marker.is_file() or marker.read_text() != 'pi-resilience-sandbox-v1\n':
        raise ValueError('sandbox marker missing or invalid')
    package = safe_path(root / PACKAGE / 'package.json')
    metadata = json.loads(package.read_text())
    if metadata.get('name') != '@parke.dev/pi-subagent' or metadata.get('version') != '0.8.0':
        raise ValueError('unsupported subagent package')
    target = safe_path(root / PACKAGE / 'src/orchestrator.ts')
    raw = target.read_bytes()
    old, new = OLD.encode(), NEW.encode()
    original = hashlib.sha256(raw).hexdigest() == EXPECTED
    patched = raw.count(new) == 1 and hashlib.sha256(raw.replace(new, old)).hexdigest() == EXPECTED
    if patched:
        return 'already-patched'
    if not original or raw.count(old) != 1:
        raise ValueError('unsupported or modified subagent source')
    fd, temp = tempfile.mkstemp(prefix='.pi-subagent-safety-', dir=target.parent)
    try:
        os.fchmod(fd, target.stat().st_mode & 0o777)
        with os.fdopen(fd, 'wb') as f:
            f.write(raw.replace(old, new))
            f.flush()
            os.fsync(f.fileno())
        os.replace(temp, target)
    finally:
        if os.path.exists(temp):
            os.unlink(temp)
    return 'patched'


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--sandbox', required=True)
    args = parser.parse_args()
    try:
        print(apply(args.sandbox))
    except (OSError, ValueError) as exc:
        parser.exit(2, f'sandbox subagent patch refused: {exc}\n')


if __name__ == '__main__':
    main()
