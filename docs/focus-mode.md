# Focus mode

| Command | Behavior |
| --- | --- |
| `/focus` | Toggle Focus immediately, including during a run. |
| `/focus on` / `/focus off` | Select Focus or the normal transcript. |
| `/focus status` | Report the requested state and whether Focus attached to the transcript. |
| `Ctrl+O` (Pi's tool expansion binding) | Show the native transcript, including expanded tools. Press again to return to Focus if enabled. |

Focus folds tool-using assistant messages and routine reads, searches, edits and shell commands into a compact activity summary. It keeps the prompt, final answer, failures, unknown tools, and important coordination such as subagent and background tasks. Native prompts and approval surfaces are untouched. Focus retains recognized blocked and approval states in messages and tool output even when the tool does not set an error flag. That detection is heuristic for unstructured text; use `Ctrl+O` to inspect any hidden details. Summary text does not repeat tool arguments. Focus does not change session files or model context. Normal view is the default in a new Pi process, including when opening a saved session. In-process session changes can keep the current preference; use `/focus status` to check it.

## Install and rollback

The normal pi-config Update/Reinstall copies `extensions/` into the Pi agent directory. Both `focus.ts` and `focus-core.mjs` must be present together; no package or settings change is required. Restart Pi to discover the extension. Focus does not block based on Pi's version number: it checks the component shapes it needs and falls back to the native view if checks or rendering fail. Pi 1.6.0 and 1.6.1 have been tested; other versions may change private behavior in ways shape checks cannot detect. No additional runtime dependencies.

Use `/focus off` to restore native rendering immediately. To uninstall, remove the two Focus files from `${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/extensions/` and restart. A subsequent managed Update reinstalls them; use a checkout without the feature for permanent rollback. Don't enable another transcript renderer alongside Focus.

## Upstream audit

| Source | What works | Why not install or vendor it |
| --- | --- | --- |
| [pi-compact-tools @ 3f07f6f](https://github.com/nedleeds/pi-compact-tools/tree/3f07f6f24848e23748aa4b22710de28e8aebe065), MIT | Claude-style grouping, public renderer resolver and live redraw; silent mode goes further. | The tool resolver alone cannot fold assistant narration or group the transcript; adopting the whole package adds separate style and silent-mode ownership. |
| [pi-desktop-transcript @ d7ee5fb](https://github.com/nanvon/pi-desktop-transcript/tree/d7ee5fbcbe68d042e9acc85ae9ab5e09e628532d), MIT | Closest behavior: Focus preset, live summary and protected tool floors. | Patches tool/assistant prototypes and appends display entries for summaries/settings. Reused the behavioral approach, not the code or transcript persistence. |
| [pi-cc-tools @ c306294](https://github.com/FammasMaz/pi-cc-tools/tree/c3062946d10a36a090be4c9afbd574dd8090a285) | Groups consecutive tools; owns additional theme, spinner, mouse and terminal behavior. | Broad prototype hooks overlap the existing UI. Package metadata declares MIT, but the inspected checkout had no license text; no source copied. |

The [extension API](https://docs.pi.dev/latest/extensions) provides commands, lifecycle events, widgets and native tool-expansion state. Its per-tool renderer API cannot group separate components or fold existing assistant messages. Focus uses those public APIs where possible, with a private adapter in `focus-core.mjs` wrapping one chat-container instance. It doesn't patch class prototypes, override the editor, install a shortcut, or rebuild the session. On a render error it falls back to native output. Native terminal scrollback outside Pi's live render surface is not edited.

Run `node --test tests/focus-core.test.mjs`. Integration cases use the managed Pi install when available; otherwise they're skipped.
