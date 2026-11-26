# Focus handoff

The live demo is in Herdr pane `w2T:p1N` (`focus-gp`). It uses the disposable `/tmp/focus-gp` fixture and isolated session storage under that fixture, with the real installed pi-config extensions. To reopen the session from the fixture in a fresh Pi process:

```sh
pi --provider deepseek --model deepseek-flash --thinking low \
  --session-dir /tmp/focus-gp/.sessions --session 01a21471-e798-761f-a277-140439cf30db
```

Run `/focus off` and `/focus on` to compare the same saved transcript, or `Ctrl+O` to inspect tool output. The demo uses Pi 1.6.0 and DeepSeek Flash Low, confirmed in the live footer. It was launched without an approval bypass flag, using the operator's existing trust/default tool settings; Pi was not OS-sandboxed. All file edits and commands were scoped to the disposable fixture.

## Visual evidence

[Normal capture](normal.png) · [Focus capture](focus.png)

The PNGs are rendered from two Herdr terminal snapshots of the same settled eight-step run. Counting transcript rows from the prompt through the final answer (excluding chrome and command notices), the early live comparison was **80 → 35 rows (56% fewer)**. The snapshots predate the shell-category refinement, so their summary counts several shell reads/searches as commands. They show both failures retained and the successful output folded. The normal snapshot uses Herdr's unwrapped text; the Focus snapshot uses its ANSI viewport output.

The live session also exercised `Ctrl+O`, a real `scout-dsflash` subagent with its native coordination row, reopening the saved session, switching Focus off and on during a running bash call, and resizing the pane from 100 to 50 columns and back. No separate live approval dialog or blocked-state fixture was exercised.

## Regression and independent review

- All 64 Node tests passed, including 22 Focus tests and eight Focus cases with real Pi components.
- Full Python suite: 137 passed, 1 skipped, 4 failed. The four failures (`command_safety_guard` and `masthead`) reproduce on the unchanged base commit `d14a2a6` on this machine.
- Canonical `pi-reviewer`, explicitly pinned to `openai-codex/gpt-6.2-terra` High, received a provider rejection. The operator then requested the named `reviewer` subagent. Its first pass identified four issues (renderer ownership, protected narration, non-error approval states, and broad tool classification); those were fixed and regression-tested. Its second read-only pass found no remaining merge blockers. This was the configured reviewer route, not GPT-6.2 Terra.
