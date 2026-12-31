# Optional: Multiple OpenAI subscription accounts

`pi-openai-accounts` adds OAuth-only providers to a single Pi installation. It is **not installed by default**. It does not replace `openai` or `openai-codex`, create another Pi profile, or switch accounts automatically. Use accounts only within their applicable subscription terms and usage limits.

## Install and configure

From a checkout of `pi-config`:

```bash
bash bin/install-pi-openai-accounts.sh
```

This idempotently installs one extension at `~/.pi/agent/extensions/pi-openai-accounts.ts`. For a custom agent directory, set `PI_CODING_AGENT_DIR` when installing and launching Pi. The installer does not modify settings, models, or credentials. Restart Pi or run `/reload` after installation. Re-run the installer after updating the checkout to update the installed copy.

The default is four providers, `openai-account-1` through `openai-account-4`. To change the count, set `PI_OPENAI_ACCOUNT_COUNT` (integer 1–32) **before launching Pi**. For example, `PI_OPENAI_ACCOUNT_COUNT=2 pi`. Add an `export` to your shell startup if you want the count to persist across launches. Reducing the count does not delete stored logins; log out of unused slots first if you want to remove their credentials.

## Authenticate and select a model

In Pi, log in one account at a time:

```text
/login openai-account-1
/login openai-account-2
/login openai-account-3
/login openai-account-4
```

Finish each browser flow before starting the next. Check the browser's account/workspace before approving; Pi does not check that you chose four different accounts. If your browser automatically selects the wrong account, use a different browser profile or a private window and open the authorization URL there. If the local callback does not complete, paste the final callback URL **into Pi's login prompt only**. Do not share or log it.

After login, use `/model` and search for the provider ID, then select the desired model. If scoped models hide the new entries, update `/scoped-models` or use the full provider/model reference. `pi --list-models openai-account` lists the authenticated slots' models from a fresh process. You can also launch `pi --provider openai-account-2 --model <model-id>`. Send a short test prompt on each account to verify access.

## Rename a signed-in account

The first four slots start with the display names **Main**, **Shared**, **Favor**, and **Database**. After signing in, change a label from Pi:

```text
/openai-account-name 1 Main
/openai-account-name 2 Team Shared
/openai-account-name 2 --reset
```

The label updates in `/login` and alongside the slot's models in `/model`. The provider ID (such as `openai-account-1`) and its saved credentials do not change, so existing commands and model references keep working. Labels persist in `openai-account-names/` under the Pi agent directory and survive logout and reinstall. They are local UI labels, not OpenAI account names.

## Compatibility and troubleshooting

- Tested against the Node.js distribution of **Pi 1.12.0**. The installer refuses other versions pending verification. Before upgrading, run the integration test against the new release and recheck the new native OpenAI Responses behavior. The extension uses the full-provider API and Pi AI's built-in provider catalog; it does not support older legacy-only hosts or guarantee compatibility with compiled binaries.
- The aliases reuse the native OpenAI subscription login, refresh, bundled chat model metadata and Responses streamer. Pi stores and rotates credentials in its normal `auth.json` under the alias IDs. The model list uses the bundled catalog, not the built-in provider's separate `pi.dev` catalog overlay or an account entitlement lookup. A listed model may still be unavailable to a particular subscription. The Decisions classifier API is not available through these subscription slots.
- Pi 1.12.0's streamer checks the literal `openai` ID to omit unsupported ChatGPT subscription request fields. The extension uses that ID only inside the streamer *after* Pi resolves the chosen slot's credentials. Hooks, stream events and saved assistant messages keep the slot ID. Do not add endpoint or auth-header overrides for these providers in `models.json` or other extensions; the slots are designed for native OpenAI routing. Add-ons that explicitly check for the built-in provider IDs (e.g. quota or fast-mode extensions) may not recognize the aliases.
- If the login entries are missing, verify the loaded agent directory and Pi version, make sure extension discovery is enabled, and check startup errors. If the browser says the callback port is busy, cancel the outstanding login or close the other OAuth client using port 1455, then retry. If refresh fails persistently, re-login to that slot. `OPENAI_API_KEY` does not authenticate these aliases.

## Remove

To clear the saved credentials, use `/logout openai-account-1` (repeat for each authenticated slot). Select a different default model if you were using an alias. Then run:

```bash
bash bin/install-pi-openai-accounts.sh --uninstall
```

Restart Pi or use `/reload`. The uninstall command removes only the installed extension file; it intentionally leaves `auth.json` untouched. You can use `/logout` without arguments to see stored provider entries. Remove any `PI_OPENAI_ACCOUNT_COUNT` export you added. If you don't want to keep your custom labels, delete `openai-account-names/` from the same agent directory.

## Maintainer test

Set `PI_CODING_AGENT_DIST` to the installed `@earendil-works/pi-coding-agent/dist` directory and run:

```bash
node --test tests/pi-openai-accounts.test.mjs
```

The test uses a temporary agent directory, a mock browser callback and mocked token/Responses requests. Port 1455 must be free for the native OAuth callback listener. No live account or API key is needed.
