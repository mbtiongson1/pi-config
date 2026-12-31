#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
agent_dir="${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}"
target="$agent_dir/extensions/pi-openai-accounts.ts"
case "${1:-}" in
  --uninstall)
    rm -f -- "$target"
    printf 'Removed %s (credentials untouched). Restart Pi or use /reload.\n' "$target"
    ;;
  '')
    version="$(pi --version)"
    if [[ "$version" != 1.12.0 ]]; then
      printf 'Expected Pi 1.12.0 (found %s); see docs/pi-openai-accounts.md.\n' "$version" >&2
      exit 1
    fi
    mkdir -p -- "$(dirname "$target")"
    if ! cmp -s "$root/optional/pi-openai-accounts/index.ts" "$target"; then
      tmp="$(mktemp "${target}.XXXXXX")"
      trap 'rm -f -- "$tmp"' EXIT
      cp -- "$root/optional/pi-openai-accounts/index.ts" "$tmp"
      mv -f -- "$tmp" "$target"
    fi
    printf 'Installed %s. Restart Pi or use /reload, then /login openai-account-1.\n' "$target"
    ;;
  *)
    printf 'Usage: bash %s [--uninstall]\n' "$0" >&2
    exit 2
    ;;
esac
