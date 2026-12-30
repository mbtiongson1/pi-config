# Pi transient-network resilience

Pi's native agent retry path now handles recoverable transport failures (for example `ECONNRESET`, `ECONNABORTED`, `ETIMEDOUT`, `EPIPE`, DNS errors, interrupted streams, and provider 429/5xx responses). Invalid credentials, quota/billing exhaustion, and explicit cancellation are not retried by Pi's retry classifier.

## Installed defaults

`bin/ensure-subagent-config.sh` (called by `bin/install-pi-config.sh`) now enforces:

- `settings.json` `retry.enabled: true`
- 12 native retries with a 1-second base, a 60-second maximum backoff, and jitter at 50–100% of each capped delay
- provider-level `retry.maxRetries: 0` to avoid multiplying retries across layers
- subagent replacement `maxRetries: 0` for the root and task profiles, so a failed worker process is not silently replaced after it may have performed side effects

The jitter patch is pinned to Pi **1.12.0** by `install/current-version` and an exact SHA-256 of its bundled retry chunk. Unknown Pi versions are left unpatched with a warning; native retry settings still apply. The settings writer preserves unrelated settings and refuses malformed JSON or symlinked settings files.

## Install, verify, and roll back

The normal repository installer applies this automatically:

```sh
bash bin/install-pi-config.sh
```

It records the pre-install settings and files in `~/.pi/backups/pi-config-...`; use its `--rollback <backup-dir>` command to restore the previous settings, subagent config, and runtime patch. You can inspect the runtime patch without changing it:

```sh
node bin/patch-pi-retry.mjs "$HOME/.pi/agent" --check
node bin/patch-pi-retry.mjs "$HOME/.pi/agent" --status
node bin/patch-pi-retry.mjs "$HOME/.pi/agent" --revert
```

## Limits

This makes temporary network loss recoverable **within a running Pi process**. It does not make a killed process, Android background suspension, or a device reboot resume automatically, and it does not provide exactly-once external side effects or worker session takeover. Subagent retries are intentionally disabled across worker replacement because the extension does not yet persist a safe, resumable worker checkpoint. See `docs/resilience-investigation.md` for the verified scope and remaining gaps.
