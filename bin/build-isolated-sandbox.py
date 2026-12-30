#!/usr/bin/env python3
"""Build a credential-separated Pi + subagent sandbox from installed package trees."""
from __future__ import annotations
import argparse
import os
from pathlib import Path
import shutil
import sys


def copy_tree(source: Path, destination: Path) -> None:
    if not source.is_dir():
        raise ValueError(f"source is not a directory: {source}")
    # Do not create links back to live files. Package-internal relative links are OK.
    for root, dirs, files in os.walk(source, followlinks=False):
        for name in dirs + files:
            entry = Path(root) / name
            if entry.is_symlink():
                target = entry.resolve()
                if os.path.isabs(os.readlink(entry)) or not target.is_relative_to(source):
                    raise ValueError(f"external symlink in source: {entry}")
    shutil.copytree(source, destination, symlinks=True, ignore=shutil.ignore_patterns(
        '.git', '.pi', '.env', '.env.*', '*.log', 'auth.json',
        'credentials.json', 'secrets', 'secrets.*', 'keychain*',
    ))


def build(runtime: Path, subagent: Path, output: Path) -> Path:
    runtime, subagent, output = (p.expanduser().resolve() for p in (runtime, subagent, output))
    if output.exists():
        raise ValueError(f"output already exists (refusing overwrite): {output}")
    if any(output == source or output in source.parents or source in output.parents for source in (runtime, subagent)):
        raise ValueError("output must not overlap a source directory")
    live_agent = (Path.home() / '.pi').resolve()
    if output == live_agent or live_agent in output.parents:
        raise ValueError("output must not be inside the live Pi home")
    output.mkdir(parents=True, mode=0o700)
    try:
        (output / '.pi-resilience-sandbox').write_text('pi-resilience-sandbox-v1\n', encoding='utf-8')
        home = output / 'home'
        agent = home / '.pi' / 'agent'
        releases = agent / 'install' / 'releases'
        packages = agent / 'node_modules' / '@parke.dev'
        releases.mkdir(parents=True)
        packages.mkdir(parents=True)
        copy_tree(runtime, releases / 'runtime')
        copy_tree(subagent, packages / 'pi-subagent')
        # Local, deliberately empty config locations. Do not import any live config or credentials.
        (agent / 'settings.json').write_text('{}\n', encoding='utf-8')
        (agent / 'models.json').write_text('{}\n', encoding='utf-8')
        launcher = output / 'run-pi'
        launcher.write_text('''#!/bin/sh\nset -eu\nROOT=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)\nHOME="$ROOT/home"\nexport HOME\nexport PI_CODING_AGENT_DIR="$HOME/.pi/agent"\nexport XDG_CONFIG_HOME="$HOME/.config" XDG_DATA_HOME="$HOME/.local/share" XDG_CACHE_HOME="$HOME/.cache"\nexport TMPDIR="$ROOT/tmp"\nmkdir -p "$TMPDIR" "$XDG_CONFIG_HOME" "$XDG_DATA_HOME" "$XDG_CACHE_HOME"\n# env -i prevents inherited API keys, live config overrides, and session paths from leaking in.\nexec env -i PATH="$ROOT/bin:${PATH:-/usr/bin:/bin}" HOME="$HOME" PI_CODING_AGENT_DIR="$PI_CODING_AGENT_DIR" PI_OFFLINE=1 XDG_CONFIG_HOME="$XDG_CONFIG_HOME" XDG_DATA_HOME="$XDG_DATA_HOME" XDG_CACHE_HOME="$XDG_CACHE_HOME" TMPDIR="$TMPDIR" node "$PI_CODING_AGENT_DIR/install/releases/runtime/node_modules/@earendil-works/pi-coding-agent/dist/cli.js" "$@"\n''', encoding='utf-8')
        launcher.chmod(0o755)
        bindir = output / 'bin'
        bindir.mkdir()
        wrapper = bindir / 'pi'
        wrapper.write_text('#!/bin/sh\nROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)\nexec "$ROOT/run-pi" "$@"\n', encoding='utf-8')
        wrapper.chmod(0o755)
        return output
    except Exception:
        shutil.rmtree(output, ignore_errors=True)
        raise


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--runtime', required=True, type=Path, help='installed Pi versioned release directory containing node_modules')
    parser.add_argument('--subagent', required=True, type=Path, help='installed @parke.dev/pi-subagent package directory')
    parser.add_argument('--output', required=True, type=Path, help='new sandbox directory; must not exist')
    args = parser.parse_args()
    try:
        print(build(args.runtime, args.subagent, args.output))
        return 0
    except (OSError, ValueError) as exc:
        print(f'build-isolated-sandbox: {exc}', file=sys.stderr)
        return 2

if __name__ == '__main__':
    raise SystemExit(main())
