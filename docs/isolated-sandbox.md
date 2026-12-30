# Credential-separated Pi sandbox

`bin/build-isolated-sandbox.py` assembles a disposable local copy of an already-installed Pi runtime and `@parke.dev/pi-subagent`. It performs no package-manager operation and has no network code.

```sh
python3 bin/build-isolated-sandbox.py \
  --runtime "$HOME/.pi/agent/install/releases/1.12.0" \
  --subagent "$HOME/.pi/agent/npm/node_modules/@parke.dev/pi-subagent" \
  --output "$HOME/tmp/pi-sandbox"
```

The runtime and subagent trees are copied as-is, so their `package.json` files, lock/version metadata, and dependency versions are retained. The builder does not resolve or update dependencies. Run the sandbox with `./run-pi --help` from its output directory. It refuses to overwrite an existing output directory. Only the selected package trees are copied; known secret-like entries (`.env*`, `auth.json`, selected credential files, `.pi` directories, secrets, and logs) are excluded. The source directories must be trusted package trees, not user home or agent-state directories; names such as `sessions` are retained because they can be package code. Exclusion patterns cannot guarantee removal of all secrets from arbitrary sources. A minimal empty local settings/models file is created instead of importing live config.

## Isolation and fidelity

The launcher sets `HOME`, `PI_CODING_AGENT_DIR`, XDG paths, and `TMPDIR` inside the sandbox, then starts Node with `env -i`; inherited environment variables (including API keys, live config overrides, and session locations) are not passed through. This avoids activating the user's live Pi agent directory or credentials. It sets `PI_OFFLINE=1` to disable Pi startup network operations, but does not block model requests or other network access. A sandbox-local `pi` wrapper is placed first on PATH for child invocations. It is an operational separation boundary, not a hardened OS sandbox: the process still has the invoking user's filesystem and network permissions if explicitly requested by the program. Do not put credentials into the sandbox.

The builder is version-agnostic and does not authenticate package metadata or prove a complete matching dependency set; the experiment patchers separately pin specific source files. Fidelity is limited to copied package contents and dependency versions. User settings, extensions, skills, models, authentication, session history, and host-specific native dependencies are intentionally not reproduced. Only relative symlinks resolving within each source tree are permitted. Validation and copying are not atomic: use stable, trusted source trees, not trees being modified concurrently. The subagent package is copied but is not automatically loaded, and its external dependencies are not separately copied; this does not yet replicate the installed extension environment. The builder is Termux-compatible Python 3 and relies on a compatible installed Node runtime. The launcher currently expects the standard Pi distribution entrypoint at `node_modules/@earendil-works/pi-coding-agent/dist/cli.js`; distributions with another entrypoint may need an adapted launcher. No live installation files are changed by the builder. On Termux the clean environment omits `LD_PRELOAD`; executables that require the Termux shebang compatibility layer may not work inside the launcher. This has not been verified for subagent child execution.

Run builder tests with:

```sh
python3 -m unittest discover -s tests -p 'test_isolated_sandbox.py'
```
