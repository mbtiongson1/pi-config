# Pi Config — mbtiongson1 (v1.10.0)

Portable, reproducible pi setup with custom agents, extensions, prompts, and a **mandatory pi-cost skill**.
**Repo:** `https://github.com/mbtiongson1/pi-config`

---

## Pi Agent Prompt

```
You are helping manage a pi config
from https://github.com/mbtiongson1/pi-config.

Ask if the user wants to:
- Update (pull latest and layer over existing config, including mandatory pi-cost)
- Reinstall (clean wipe of managed folders, then copy fresh from repo and install mandatory pi-cost)
- Sync (push current ~/.pi/agent/ state back to the repo)
- Diff (show differences between ~/.pi/agent/ and the repo)

Then carry out whichever they choose.

After **every Update or Reinstall**, run `bash bin/install-pi-cost.sh` from this checkout. It copies and verifies the versioned skill, script, license/notice, and Gaia/LiteLLM price catalog into `${PI_CODING_AGENT_DIR:-~/.pi/agent}/skills/pi-cost`; installation failure blocks completion. Pi discovers this user skill without a `settings.json` package entry. `pi-cost` is **mandatory**, not an optional package.

Then check `optional-packages.json`. If any optional package is missing from `~/.pi/agent/settings.json`, ask whether to install it. Never treat `pi-cost` as optional.
```

---

## Quick One-Liners

**Update** — pull latest and layer over existing config (additive, won't delete anything):

```
Pull the latest from https://github.com/mbtiongson1/pi-config
and copy agents, extensions, prompts, and bin
into ~/.pi/agent/ without removing anything already there.
Run bash bin/install-pi-cost.sh and bash bin/install-append-system.sh from the repo and verify both succeed (mandatory).
Then check optional-packages.json in the repo and ask
if I want to install any listed packages that are missing from ~/.pi/agent/settings.json.
```

**Reinstall** — clean wipe, then copy fresh from repo:

```
Clone https://github.com/mbtiongson1/pi-config (or pull if already cloned),
wipe ~/.pi/agent/agents, extensions, prompts, and bin,
then copy them fresh from the repo.
Run bash bin/install-pi-cost.sh and bash bin/install-append-system.sh from the repo and verify both succeed (mandatory).
Also reset settings.json from the template.
Then check optional-packages.json in the repo and ask
if I want to install any listed packages that are missing from ~/.pi/agent/settings.json.
```

**Sync** — push current `~/.pi/agent/` state back to the repo:

```
Copy agents, extensions, prompts, and bin
from ~/.pi/agent/ into the local pi-config repo,
then commit and push to https://github.com/mbtiongson1/pi-config.
Skip auth.json, models.json, trust.json, and sessions/.
```

**Diff** — show differences between `~/.pi/agent/` and the repo:

```
Show differences between the installed files in ~/.pi/agent/
and the local repository /Users/marcotiongson/Documents/pi-config/
by diffing agents, extensions, prompts, and bin.
```

---

## Transient-network resilience

`bin/install-pi-config.sh` (through `bin/ensure-subagent-config.sh`) enables Pi's native retry policy for recoverable network failures, adds bounded jitter to Pi 1.12.0's retry delay, and disables automatic replacement of failed subagent workers after an uncertain outcome. Settings, patch status, and rollback are documented in [`docs/pi-resilience.md`](docs/pi-resilience.md). This repairs network interruptions within a running Pi process; process-kill and device-reboot auto-resume remain outside the supported scope.

---

## What's in the Repo

| Path | Purpose |
|------|---------|
| `agents/` | Custom subagents (advisor, planner, reviewer, scout, worker) |
| `agents/*bunny*.md` | Bunny family (MiniMax M3.1 Flash) — scouts and workers with pinned thinking levels |
| `extensions/` | Custom pi extensions (including `/statusline` bloat manager and last-message/cache status) |
| `extensions/command-safety-guard.ts` | Global command execution safety guard enforcing timeout tiers (`30s` searches, `120s` bash, `180s` git, `600s` tests/Python, `1800s` authorized deploys) and blocking runaway searches |
| [`extensions/focus.ts`](docs/focus-mode.md) | `/focus` toggles a compact, reversible transcript view (Pi 1.6.0) |
| `extensions/masthead.ts` | Topmost Pi header showing live session title, start timestamp, and current GitHub PR |
| `extensions/bunny-router.ts` | Registers the stable `bunny/minimax-m3.1-flash` virtual model and resolves its physical route per request |
| `extensions/bunny-route.mjs` | Pure, testable Bunny routing core (schedule, credit gates, failure diagnostics) |
| `extensions/antigravity-prompt-compat.ts` | Antigravity-only compatibility for prompt-triggered false 429s; preserves system priority and survives provider updates |
| `statusline.json.template` | Default statusline settings (`showExtensions: false` clean default) |
| `prompts/` | Prompt templates |
| `themes/` | Dark-mode-first custom themes (`favor-cream`, `favor-dark`, `favor-events`, `favor-finance-green`, `favor-indigo`, `favor-watershed`, `finance-editorial`, `gaia-research`, `gaia-skill-tree`) |
| `bin/` | Utility scripts |
| `bin/ensure-quota-line.sh` | Idempotent quota surface verification ensuring quota box is never on by default and default is always quota line |
| `bin/ensure-antigravity-argon.sh` | Linux/Termux compatibility repair for Gemini 4 Argon model mapping; review its shell-profile and package-source edits before running on other platforms |
| `bin/device-models.sh` | Device-scoped model catalog: `enroll`, `status`, `verify`, `sync`, `diff`, `restore`, `disable` |
| `device-profiles/` | Sanitized, Git-trackable per-device model catalog and routing policy (`macbook-air-m1` first) |
| `docs/bunny-routing.md` | Bunny provider transition, credit safety, and device enrollment guide |
| `docs/gemini-4-argon.md` | Antigravity/Argon setup and portability notes |
| `settings.json.template` | Base settings — fill in your provider + models |
| `skills/pi-cost/` | Mandatory v1.10.0 skill, cost calculator, license/notice, and auto-refreshing Gaia/LiteLLM price catalog |
| `skills/astra-advisor/` | Portable one-round decision advisor skill (`SKILL.md`) and native Codex configuration profile (`codex.config.toml`) |
| `skills/download/` | Precise media and file downloader skill with cross-device preflights, queuing system, and automated organization |
| `skills/open/` | Cross-platform native file and media opener skill (`termux-open`, `open`, `xdg-open`, `wslview`) |
| `prompts/download.md` | `/download` prompt command for precise episodic media, torrents, and direct URLs |
| `prompts/open.md` | `/open` prompt command for opening files or the latest download in native viewers/players |
| `prompts/queue.md` | `/queue` prompt command for managing torrent download queue |
| `extensions/queue.ts` | `/queue` command extension for instant 0-token offline queueing, list, clear, and Wi-Fi batch downloads |
| `bin/install-astra-advisor.sh` | Standalone installer for Astra Advisor across Pi and Codex |
| `APPEND_SYSTEM.md` | Global engineering-discipline contract (Pi native system-prompt append) |
| `bin/install-pi-config.sh` | Manifest-backed idempotent installer & `--rollback` tool (prunes retired agents, preserves secrets) |
| `bin/patch-pi-subagent.mjs` | Version-aware, idempotent patcher for `@parke.dev/pi-subagent` (`patches/pi-subagent/`) |
| `bin/configure-pi-retry.mjs` | Safely enables Pi's bounded native transient-network retry policy in `settings.json` while preserving unrelated settings |
| `bin/patch-pi-retry.mjs` | Version- and hash-pinned Pi 1.12.0 jitter backoff patch with `--check`, `--status`, and `--revert` |
| [`docs/pi-resilience.md`](docs/pi-resilience.md) | Pi resilience behavior, installation/rollback, and verified limits |
| `bin/patch-pi-quota.mjs` | Version-aware, idempotent patcher for `piQuota` (`patches/pi-quota/`) |
| `patches/` | Durable unified patches applied to installed `pi-subagent` and `piQuota` packages |
| `bin/install-append-system.sh` | Required idempotent installer for the contract on Update and Reinstall; preserves user text |
| `bin/install-pi-cost.sh` | Required idempotent, verified install step on Update and Reinstall |
| `VERSION` | pi-config release version (`1.10.0`) |
| `bin/install-codex-computer-use.sh` | Optional installer & health-check runner for Codex Computer Use on macOS |
| `docs/codex-computer-use.md` | Guide for Codex Computer Use integration, doctor, and permissions |
| `optional-packages.json` | List of *other* optional packages/extensions to prompt for installation |
| [`optional/pi-openai-accounts/`](docs/pi-openai-accounts.md) | Opt-in OpenAI subscription slots for Pi 1.12.0; install with `bash bin/install-pi-openai-accounts.sh`. Not copied by the default setup. |

## What's NOT Committed (stays local)

`auth.json` · `models.json` · `trust.json` · `sessions/` · any API keys or proxy config
· `<agent-dir>/device-profile.json` (device enrollment and routing authorization flags)

---

## Bunny — routed MiniMax M3.1 Flash subagents

The Bunny family keeps one stable internal identity, `bunny/minimax-m3.1-flash`.
The physical provider behind it is resolved per request, so the published
OpenRouter-free → Vercel AI Gateway transition never requires renaming or
editing an agent file.

| Agent | Level | Agent | Level |
|---|---|---|---|
| `scout-bunny` (alias) | low | `worker-bunny` (alias) | high |
| `scout-bunny-low` | low | `worker-bunny-low` | low |
| `scout-bunny-medium` | medium | `worker-bunny-medium` | medium |
| | | `worker-bunny-high` | high |
| | | `worker-bunny-xhigh` | xhigh |
| | | `worker-bunny-max` | max |

- **Before 2026-10-22 20:00 Asia/Manila** the scheduled route is OpenRouter
  free (`minimax/minimax-m3.1-flash:free`), which cannot bill.
- **From that moment** the scheduled route is the Vercel AI Gateway
  (`minimax/minimax-m3.1-flash`), used only after free-credit eligibility is
  verified or paid use is explicitly authorized.
- A missing credential, a missing model, an unverified credit state, or an
  unsupported thinking level produces an actionable error. There is no
  automatic purchase, no auto top-up, and no silent paid fallback.
- In-flight jobs finish on the provider that already served them; new
  invocations use the new route.
- The default Hydrogen provider (`antigravity/gemini-4-hydrogen`) and every other
  model family are untouched.

```bash
pi --list-models bunny                 # the registered virtual model
bash bin/device-models.sh status        # local enrollment + resolved route
```

Full guide: [`docs/bunny-routing.md`](docs/bunny-routing.md).

---

## Device-scoped model catalog

Each machine may keep its own model catalog and routing preferences. Only
machines that explicitly enroll are affected; enrollment never happens during
an Update or a Reinstall.

```bash
bash bin/device-models.sh list
bash bin/device-models.sh status
bash bin/device-models.sh enroll macbook-air-m1
bash bin/device-models.sh verify
bash bin/device-models.sh sync macbook-air-m1
bash bin/device-models.sh diff macbook-air-m1
bash bin/device-models.sh restore macbook-air-m1 --yes
bash bin/device-models.sh disable
```

- Git-tracked and sanitized: `device-profiles/<device>/profile.json` and
  `device-profiles/<device>/model-catalog.json` — device alias, provider and
  model identifiers, routing policy, availability, verification timestamps.
- Local only: `<agent-dir>/device-profile.json` — enrollment flag, free-credit
  and paid-use authorization flags, spend counters. Never synced, never
  committed.
- `sync` writes a sanitized snapshot and excludes every secret, account
  identifier, balance, and machine identifier.
- `restore` only adds the profile's models; it never removes entries and
  never touches `auth.json`.

Details: [`device-profiles/README.md`](device-profiles/README.md).

---

## Antigravity prompt compatibility

The local-first `antigravity-prompt-compat.ts` extension addresses the recurring
prompt-related `429 RESOURCE_EXHAUSTED` seen with pi-antigravity 0.14.0. It
rewords only the known stock opener and a documentation-index phrase, without
removing rules, changing tools, or moving instructions out of system priority.
It is copied with the other managed extensions; use `/reload` after installation.
Set `ANTIGRAVITY_PROMPT_COMPAT=off` before starting Pi to disable it.

The quota-line launcher repair also preserves user-owned HA policies and package
removals instead of re-enabling the separate crashing retry integration.
See [setup, tests, limitations, and upstream context](docs/antigravity-prompt-compat.md).

## Antigravity cache warming

The default Pi template opts `antigravity/gemini-4-hydrogen` into the extension's guarded `force` warming policy. Other Antigravity Flash/Hydrogen models retain the existing streaming-only policy. The model template supplies a five-minute scheduling hint; it is a local Pi refresh cadence, **not a published or guaranteed Antigravity cache TTL**. The extension may override Pi's default savings decision only inside its estimated per-refresh miss-premium guard, and Pi's own active/idle safety windows still apply. A completed refresh is not itself proof that the provider reported a cache hit.

---

## UI Extensions

### Pi Header (`/header`, `/masthead`)
Topmost header replacing default startup banner with live session and repository context:
- **Session Title**: Live summarized session title derived from custom session name or initial prompt.
- **Start Timestamp**: Localized session creation date and time (`YYYY-MM-DD HH:mm:ss`).
- **Live PR Status**: Asynchronously checks GitHub PR status (`gh pr view`) and branch name without blocking TUI render.
- **Responsive Layout**: Formats a clean `π Pi` border box with color-coded status badges, adapting cleanly to narrow/mobile terminal widths.
- **Commands**:
  - `/header` / `/header refresh` — Refresh PR information and re-render header (or `/masthead`)
  - `/header toggle` — Toggle header visibility (switch between Pi header and default banner)
  - `/header status` — View active session title, start time, and PR metadata

### Command Execution Safety Guard (`/guard`)
Harness-level timeout and search safety guard (`extensions/command-safety-guard.ts`) using Pi's native `tool_call` and `tool_result` hooks:
- **Timeout Tiers** (enforced regardless of model-requested timeout):
  - Searches (`rg`, `grep`, `find`, `fd`): **30s**
  - Ordinary Bash: **120s**
  - Git operations (`git`, `gh`): **180s**
  - Tests, builds, Python scripts: **600s (10m)**
  - Authorized production deployments: **1800s (30m)**
- **Safety Checks**: Blocks unbounded wide searches across `/` or `$HOME`, blocks repeated identical timed-out commands within the session, and requires explicit authorization for production deployments (`/guard authorize-deploy` or explicit user prompt).
- **Commands**: `/guard [status | on | off | authorize-deploy | revoke-deploy | reset]`

---

## Optional Integrations

### Statusline Bloat Manager (`/statusline`)
Control statusline bloat from extensions with clean-by-default behavior:

- **Clean Default**: Extension statuses are suppressed by default unless explicitly specified.
- **Commands**:
  - `/statusline` — Open interactive picker menu
  - `/statusline hide` — Hide extension statuses (clean mode)
  - `/statusline show` — Show extension statuses
  - `/statusline hide all` — Hide entire footer/statusline (zen view)
  - `/statusline show all` — Show full footer and all extension statuses
  - `/statusline toggle` / `/statusline toggle all` — Toggle visibility
  - `/statusline block <key>` / `/statusline allow <key>` / `/statusline only <key>` — Fine-grained key filtering
  - `/statusline status` / `/statusline list` — View current state and active keys in memory
  - `/statusline reset` — Reset to default clean state
- **Config**: Persisted to `~/.pi/agent/statusline.json` across sessions.

---

### Completion Sound Effects (`/sound`)
Audio notification cues on task completion:
- **Agent Settled**: Plays audio chime when main agent completes all actions and reaches idle.
- **Subagent Finish**: Plays a distinct audio chime when delegated subagent tool completes.
- **Cross-platform**: Auto-detects Android/Termux (`termux-media-player`), macOS (`afplay`), Linux PulseAudio (`paplay`), ALSA (`aplay`), and `mpv`.
- **Commands**:
  - `/sound` — View status and active sound paths
  - `/sound toggle` — Mute/unmute sounds
  - `/sound test` — Test main agent chime
  - `/sound test-subagent` — Test subagent chime
- **Config**: Persisted to `~/.pi/agent/sounds.json`.

---

### Codex Computer Use (macOS)
Give Pi agents native access to macOS desktop inspection and control using `pi-codex-computer-use`.

- **Platform**: macOS only
- **Prerequisites**: Pi CLI, Codex CLI, Codex.app / ChatGPT.app (`com.openai.codex`), Accessibility and Screen Recording permissions.
- **Install / Verify**:
  ```bash
  bash bin/install-codex-computer-use.sh          # Idempotent install
  bash bin/install-codex-computer-use.sh --doctor # Status check
  bash bin/install-codex-computer-use.sh --smoke-test # Live tool verification
  ```
- **Disable**:
  ```bash
  bash bin/install-codex-computer-use.sh --disable
  ```
- Full guide: [`docs/codex-computer-use.md`](docs/codex-computer-use.md)

---

### Jev (System One) & Selectable Decision Engine
Fast probabilistic decision layer, semantic MCP tool discovery, and reflex classification:

- **Features**:
  - **Selectable Classifier Engines** (`extensions/jev-classifier.ts`): Switch seamlessly between actual TypeSafe Jev (`openrouter/~typesafe/jev-latest` / `typesafe`) and lightweight LLM mimics (`antigravity/gemini-4-hydrogen` or `openai/gpt-6-luna` with thinking: off).
  - **Pi Tool (`classify`)**: Evaluates discrete questions (choice, bool, score) over arbitrary JSON states.
  - **Subagent (`jev-wannabe`)**: Specialized agent for isolated decision routing and classification.
  - **Telemetry in Statusline**: Real-time token and cost meter (`⚡ Jev [actual|flash|luna]`) with zero extra footprint.
- **Commands**:
  - `/classifier mode [actual|flash|luna|auto]` — Switch active engine
  - `/classifier` or `/jev` — Interactive picker and telemetry review
- **Install & Setup**:
  ```bash
  bash bin/install-jev.sh
  ~/.pi/agent/npm/node_modules/.bin/pi-mcp-adapter key set systemone
  ```

---

### OpenAI Fast Mode (`/fast`)
Enables OpenAI priority service tier routing directly inside Pi:

- **Package**: `npm:@benvargas/pi-openai-fast` (in `optional-packages.json`)
- **Commands**:
  - `/fast` — Toggle fast mode on/off
  - `/fast status` — Inspect priority tier status on active model
  - `--fast` — CLI flag on startup
- **Supported Models**: `openai/*`, `openai-codex/*` (GPT-5 and GPT-6 families).

---

### Anthropic API Keys with `pi-background-tasks`
By default, `npm:pi-background-tasks` enables Claude Code subscription OAuth attribution for Anthropic models. If you use standard Anthropic API keys (`sk-ant-api...` via `ANTHROPIC_API_KEY` or `~/.pi/agent/auth.json`), Pi will reject the non-OAuth credential:
`Error: Anthropic attribution refuses non-OAuth Anthropic credential; subscription OAuth token is required`

To use standard Anthropic API keys, disable ambient attribution in your shell startup (`~/.bashrc` / `~/.zshrc`):
```bash
export PI_BG_FEATURES="process,delegate,fusion,attested"
```
This preserves all background task and delegation features while allowing standard Anthropic API keys to work directly. See [`docs/anthropic-api-keys.md`](docs/anthropic-api-keys.md) for full details.

---

### Gemini 4 Argon on Antigravity
The templates enable `npm:pi-antigravity`, include `antigravity/gemini-4-argon`, and define the Argon model metadata. Authentication is per-environment and must be completed locally; never copy `auth.json` or provider tokens between machines. For a new machine, validate the package, enabled-model entry, model override, and local Antigravity login. If the installed provider lacks Argon, the Linux/Termux compatibility repair is `bash bin/ensure-antigravity-argon.sh`; it can modify shell profiles and installed provider source, and its User-Agent override should not be blindly applied to other operating systems. See [`docs/gemini-4-argon.md`](docs/gemini-4-argon.md) for setup and verification guidance.

---

### Advisor Roles in Pi (`advisor-astra` & `advisor-argon`)
Advisors in Pi are specialized one-round decision agents for high-stakes technical and architectural choices:

- **Core Behavioral Contract**:
  - **Pure Reasoning Only**: Advisors receive a complete brief and return advice in one round. They have zero tools attached—no filesystem edits, bash commands, or web searches.
  - **Maximum Reasoning Depth**: Explicitly configured to maximum thinking depth (`:max`).
  - **Strict Brief Prerequisites**: Callers must provide **Situation**, **Constraints**, **Options** (at least 2), and **Goal**. If any prerequisite is missing or vague, the advisor refuses to speculate and returns:
    `❌ **Insufficient context.** I need the following before I can advise: [list what's missing]`
  - **Structured Output**: Every evaluation returns four mandatory sections: `## Decision`, `## Reasoning`, `## Risks`, and `## Confidence`.
- **Configured Advisor Roles**:
  - `advisor-astra`: Pinned to `openai/gpt-6.2-astra:max` (or `openai-codex/gpt-6.2-astra:max`).
  - `advisor-argon`: Pinned to `antigravity/gemini-4-argon:max`.
  - *Fable Advisor Note*: In audit discovery, while `anthropic/claude-fable-5` was enabled in model settings and tracked in pricing catalogs, no dedicated `advisor-fable.md` agent file or prompt was authored on disk or committed to repository history.
  - `agent-templates.json`: Maps the abstract role `"advisor"` to `openai--gpt-6.2-astra` at `thinkingLevel: "max"`.
- **How Advisors are Invoked in Pi**:
  - Via subagent delegation:
    ```javascript
    subagent({
      agent: "advisor-astra",
      task: "Situation: ... Constraints: ... Options: 1) ... 2) ... Goal: ..."
    })
    ```
  - Via role template:
    ```javascript
    subagent({
      role: "advisor",
      task: "Situation: ... Constraints: ... Options: 1) ... 2) ... Goal: ..."
    })
    ```
  - Interactively in session:
    ```bash
    /agent advisor-astra
    ```

---

### Astra Advisor for Codex & Pi

Astra Advisor is packaged as a reusable, portable skill and native configuration profile compatible across Pi, OpenAI Codex CLI, and standard AgentSkills harnesses.

#### Installation

Astra Advisor is fully decoupled from personal configurations, private API keys, and custom extensions. Friends or external collaborators can install it standalone:

```bash
# Clone the repository (or download skills/astra-advisor)
git clone https://github.com/mbtiongson1/pi-config.git
cd pi-config

# Standalone install to Codex CLI only:
bash bin/install-astra-advisor.sh --codex

# Standalone install to Pi only:
bash bin/install-astra-advisor.sh --pi

# Or install to both:
bash bin/install-astra-advisor.sh --all
```

**Manual installation (no scripts required):**
- **For Codex CLI**:
  1. Copy `skills/astra-advisor/SKILL.md` to `~/.codex/skills/astra-advisor/SKILL.md` (for in-session skill usage).
  2. Copy `skills/astra-advisor/codex.config.toml` to `~/.codex/astra-advisor.config.toml` (for native `-p astra-advisor` profile execution).
  3. Copy `bin/astra-advisor-preflight.py` and `bin/run-astra-advisor.sh` to `~/.codex/skills/astra-advisor/preflight.py` and `~/.codex/skills/astra-advisor/run-astra-advisor.sh`, then make the launcher executable.
- **For Pi**:
  1. Copy `skills/astra-advisor/SKILL.md` to `~/.pi/agent/skills/astra-advisor/SKILL.md`.
  2. Copy `agents/advisor-astra.md` to `~/.pi/agent/agents/advisor-astra.md`.

#### Invocations

**In OpenAI Codex CLI:**
- *Native Agent Profile (Recommended)*:
  ```bash
  # Check the installed Codex model catalog, then run one isolated advisor turn.
  ~/.codex/skills/astra-advisor/run-astra-advisor.sh "Situation: ... Constraints: ... Options: 1) ... 2) ... Goal: ..."
  ```
  Direct `codex -p astra-advisor` invocations bypass preflight and are unsupported when model freshness must be guaranteed. The launcher uses `codex debug models`, checks the named profile overlay, and updates only its top-level `model` when the newest catalogued Astra supports `max`. Catalog errors, ambiguous Astra identifiers, unsupported `max`, or missing/unwritable profile settings block the advisor process.
- *As a Skill in an existing session*:
  ```
  $ codex
  > Use $astra-advisor to evaluate the architecture options below...
  ```

**In Pi:**
- *As a dedicated subagent*:
  ```javascript
  subagent({
    agent: "advisor-astra",
    task: "Situation: ... Constraints: ... Options: 1) Migrate to Postgres 2) Stay on SQLite with WAL Goal: High concurrency with zero devops overhead"
  })
  ```
- *As a skill*:
  ```
  /skill astra-advisor
  ```

#### Skill vs. Agent Behavior

Understanding the architectural distinction prevents false assumptions about safety and model guarantees:

| Dimension | In-Context Skill (`SKILL.md`) | Dedicated Agent / Profile (`advisor-astra.md` / `astra-advisor.config.toml`) |
|:---|:---|:---|
| **Context Isolation** | Shares the existing conversation context, previous tool outputs, and prompt history. | Executes in a fresh, isolated thread/turn (`--ephemeral` or isolated subagent context) with zero baggage. |
| **Tool Restrictions** | Soft behavioral instruction: advises the model not to mutate files or run tools. Tools remain accessible to the harness. | Hard architectural enforcement: Pi strips all tools (`tools: none`); Codex enforces `sandbox_mode = "read-only"` and `web_search = false`. |
| **Model & Thinking** | Inherits whatever model the active host session is running on. Instructs model to warn if thinking is disabled. | Preflights the installed Codex catalog, then uses the newest max-capable Astra with `model_reasoning_effort = "max"`. |
| **Execution Flow** | Can be queried iteratively, though instructed to return one-round structured advice. | Hard one-round boundary: brief in → decisive recommendation out → session concludes. |

#### Supported Capabilities and Limitations

- **Capabilities**:
  - Uncompromising trade-off analysis between 2 or more concrete architectural paths.
  - Identification of subtle second-order failures, lock-in risks, and operational costs.
  - Decisive, single-sentence recommendation with explicit confidence ratings (**High** / **Medium** / **Low**).
- **Limitations & Guardrails**:
  - **No implementation**: Strictly read-only; will not generate boilerplate or write code.
  - **No autonomous delegation**: Will never dispatch subagents or escalate model tiers without explicit user authorization.
  - **No guessing**: Incomplete briefs are rejected immediately with `❌ **Insufficient context.**`.

---

### Agent routing & Roster Architecture

**Explicit shared routes:** the OpenAI-family roster also has separate
`*-shared` personas pinned to `openai-codex`, including `worker-luna-shared`,
`worker-sol-shared`, `worker-terra-shared`, `worker-astra-shared`,
`reviewer-shared`, `scout-luna-shared`, and `advisor-astra-shared`. Original
personas remain unchanged. See [the full shared roster and routing/timeout
contract](docs/shared-agents.md).

Use Hydrogen or Luna for economical scouting, routine review, and bounded work. Use
Terra for intermediate implementation, independent review, and substantial
planning; `reviewer` defaults to Terra with read-only tools, and `planner-terra`
is a lower-cost planning option than Sol. Use Sol for difficult architecture and
integration, and reserve Astra and Opus for explicitly authorized premium work.
Choose the least expensive route likely to produce a verified result, including
retries; never escalate tiers autonomously or dispatch unauthorized premium agents.
Pi subagent calls must not set turn caps.

The canonical roster is simplified into foundational roles (`worker`, `scout`,
`planner`, `reviewer`, `advisor`) plus model family personas (`worker-terra`,
`worker-sol`, `worker-astra`, etc.). Use native per-dispatch parameters (`model`,
`thinking`, `profile`, `description`, `cwd`, `tasks[]`) rather than proliferating
effort-suffixed agent files. All planners request MAX effort, falling back to HIGH
only if unsupported.

The Terra agents target `openai-codex/gpt-6.1-terra` via the existing Codex
OAuth route (with `openai/gpt-5.6-terra` as verified alternative). Reviewers
and planners expose read-only tools (`read, grep, find, ls`). Operator selections
override agent defaults per dispatch.

The Qwen personas (`worker-qwen`, `scout-qwen`) target
`vercel-ai-gateway/alibaba/qwen4-35b-a3b` — the current lead-session model.
`worker-qwen` defaults to medium thinking (supports low and high per dispatch);
`scout-qwen` runs at low thinking for fast, bounded recon.

For provider/model setup, see [pi.dev docs](https://pi.dev).
