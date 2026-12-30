#!/usr/bin/env python3
"""Opt-in Pi 1.12.0 agent retry experiment; modifies marked sandbox copies only.

This is not a general Pi installer. It intentionally refuses other runtimes and
never changes the invoking user's live ~/.pi installation.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import tempfile

CHUNK = Path('home/.pi/agent/install/releases/runtime/node_modules/@earendil-works/pi-coding-agent/dist/bundle/chunks/chunk-BK73QR35.js')
EXPECTED = '10081058cc325e88fdaa98edab90af6a203ec8cac02c8dae4cc619865d49cb4c'
OLD = 'function retryDelayMs(policy,attempt){let delay=policy.baseDelayMs*2**Math.max(0,attempt-1),safeDelay=Number.isSafeInteger(delay)?delay:Number.MAX_SAFE_INTEGER;return Math.min(safeDelay,policy.maxAgentDelayMs??DEFAULT_MAX_AGENT_RETRY_DELAY_MS)}'
NEW = 'function retryDelayMs(policy,attempt){let delay=policy.baseDelayMs*2**Math.max(0,attempt-1),safeDelay=Number.isSafeInteger(delay)?delay:Number.MAX_SAFE_INTEGER,cap=Math.min(safeDelay,policy.maxAgentDelayMs??DEFAULT_MAX_AGENT_RETRY_DELAY_MS);return Math.round(cap*(0.5+Math.random()*0.5))}'


def atomic_write(path, data):
    fd, temp = tempfile.mkstemp(prefix='.pi-resilience-', dir=path.parent)
    try:
        os.fchmod(fd, path.stat().st_mode & 0o777)
        with os.fdopen(fd, 'wb') as f:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
        os.replace(temp, path)
    finally:
        if os.path.exists(temp):
            os.unlink(temp)


def check_path(path):
    if '..' in path.parts:
        raise ValueError('parent path components are not supported')
    path = path.absolute()
    for entry in (path, *path.parents):
        if entry.is_symlink():
            raise ValueError('symlink paths are not supported')
    return path


def apply(root):
    root = check_path(Path(root).expanduser())
    live = (Path.home() / '.pi').resolve()
    if '.pi' in root.parts or root == live or live in root.parents or root in live.parents:
        raise ValueError('refusing live Pi directory or a root inside any .pi directory')
    marker = check_path(root / '.pi-resilience-sandbox')
    if not marker.is_file() or marker.read_text() != 'pi-resilience-sandbox-v1\n':
        raise ValueError('sandbox marker missing or invalid')
    target = check_path(root / CHUNK)
    config = check_path(root / 'home/.pi/agent/settings.json')
    raw = target.read_bytes()
    old = OLD.encode()
    new = NEW.encode()
    original = hashlib.sha256(raw).hexdigest() == EXPECTED
    patched = raw.count(new) == 1 and hashlib.sha256(raw.replace(new, old)).hexdigest() == EXPECTED
    if not original and not patched:
        raise ValueError('unsupported or modified runtime chunk')
    if original and raw.count(old) != 1:
        raise ValueError('unexpected retry function structure')
    settings = json.loads(config.read_text())
    if not isinstance(settings, dict):
        raise ValueError('settings must be a JSON object')
    # Replace only the sandbox retry policy. Avoid multiplying retries at provider layer.
    settings['retry'] = {'enabled': True, 'maxRetries': 100, 'baseDelayMs': 1000,
                         'maxAgentDelayMs': 30000, 'provider': {'maxRetries': 0}}
    if original:
        atomic_write(target, raw.replace(old, new))
    atomic_write(config, (json.dumps(settings, indent=2) + '\n').encode())
    return 'already-patched' if patched else 'patched'


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--sandbox', required=True, help='marked sandbox produced by build-isolated-sandbox.py')
    args = parser.parse_args()
    try:
        print(apply(args.sandbox))
    except (OSError, ValueError, json.JSONDecodeError) as exc:
        parser.exit(2, f'sandbox retry policy refused: {exc}\n')


if __name__ == '__main__':
    main()
