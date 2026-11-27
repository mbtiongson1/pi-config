/**
 * focus-core — pure, testable core of the Claude Code-style `/focus` view.
 *
 * Presentation only. Nothing here touches model instructions, tools, tool
 * results, session entries or context. The engine wraps the `render` method of
 * exactly ONE container instance (Pi's chat transcript container) and, while
 * Focus is on, renders a filtered *view* of the existing child components:
 *
 *   user prompt → one compact activity summary per work group → final answer
 *
 * Failures, protected coordination/interactive tools and every unknown
 * component render natively. Any exception degrades to native rendering.
 *
 * Pi classes are injected (see createFocusEngine) so this file has no runtime
 * dependency on Pi and can be exercised by `node --test`.
 *
 * Design informed by prior art (see docs/focus-mode.md):
 *   - nanvon/pi-desktop-transcript: owner registry, version/shape guards,
 *     fail-open patching, protected tool floors, focus preset semantics.
 *   - nedleeds/pi-compact-tools, FammasMaz/pi-cc-tools: consecutive tool
 *     grouping and Claude-style one-line summaries.
 */

export const FOCUS_ENGINE_VERSION = "1.0.0";
export const SUPPORTED_PI_VERSIONS = Object.freeze(["1.6.0", "1.6.1"]);
export const CONTAINER_RECORD = Symbol.for("pi-config.focus.container.v1");
export const SHARED_STATE = Symbol.for("pi-config.focus.state.v1");

export function isSupportedPiVersion(value) {
	return SUPPORTED_PI_VERSIONS.includes(value);
}

// ---------------------------------------------------------------------------
// Command arguments
// ---------------------------------------------------------------------------

/** @returns {{action: "toggle"|"on"|"off"|"status"} | {action: "error", message: string}} */
export function parseFocusArgs(raw) {
	const arg = String(raw ?? "").trim().toLowerCase();
	if (arg === "" || arg === "toggle") return { action: "toggle" };
	if (arg === "on" || arg === "enable") return { action: "on" };
	if (arg === "off" || arg === "disable") return { action: "off" };
	if (arg === "status") return { action: "status" };
	return { action: "error", message: `Unknown /focus argument "${arg}". Use /focus [on|off|status].` };
}

// ---------------------------------------------------------------------------
// Tool classification
// ---------------------------------------------------------------------------

/** Strip MCP-style prefixes: `mcp__server__tool` → `tool`. */
export function bareToolName(name) {
	const value = String(name ?? "");
	const parts = value.split("__");
	return (parts[parts.length - 1] || value).toLowerCase();
}

const PROTECTED_PATTERN =
	/^(subagent(_.*)?|bg_.*|codemode|fusion_.*|task|agent|delegate|goal_(complete|blocked|wait))$/;
const INTERACTIVE_PATTERN =
	/^(ask|ask_user|ask_user_question|question|questionnaire|confirm|request_approval|approval|plan_mode.*|exit_plan_mode)$/;
// Exact, unqualified Pi tool identities. Unknown and namespaced tools
// remain native even if their names resemble built-ins.
const ROUTINE = new Map([
	["ls", "list"], ["read", "read"], ["grep", "search"], ["find", "search"],
	["glob", "search"], ["edit", "edit"], ["write", "edit"], ["bash", "command"],
]);

const SHELL_LIST = new Set(["ls", "tree", "pwd"]);
const SHELL_READ = new Set(["cat", "head", "tail", "wc", "stat", "file", "less", "bat"]);
const SHELL_SEARCH = new Set(["grep", "rg", "find", "fd", "ag", "ack"]);

/**
 * Read-only shell one-liners are summarised like their dedicated tools
 * ("ls"/"cat" → read, "grep"/"rg"/"find" → search). Anything chained,
 * piped into a writer, redirected or unknown stays a command.
 */
export function classifyShellCommand(command) {
	const text = String(command ?? "").trim();
	if (!text || /[;&|]{1,2}|>|`|\$\(/.test(text.replace(/\|\s*(head|tail|wc|sort|uniq)\b[^|;&>]*/g, ""))) return "command";
	const first = text.split(/\s+/)[0].replace(/^.*\//, "");
	if (SHELL_LIST.has(first)) return "list";
	if (SHELL_READ.has(first)) return "read";
	if (SHELL_SEARCH.has(first)) return "search";
	if (first === "git" && /^git\s+grep\b/.test(text)) return "search";
	return "command";
}

/** @returns {"protected"|"interactive"|"list"|"read"|"search"|"edit"|"command"|"other"} */
export function classifyTool(name, args) {
	const bare = bareToolName(name);
	if (PROTECTED_PATTERN.test(bare)) return "protected";
	if (INTERACTIVE_PATTERN.test(bare)) return "interactive";
	if (name === "bash" && args && typeof args === "object") {
		return classifyShellCommand(args.command);
	}
	return ROUTINE.get(name) ?? "other";
}

// Pi's native guard uses isError, but some tools report access or prompt
// state in structured details or plain text instead. Prefer false positives
// (a visible tool row) over hiding an actionable state.
const ATTENTION_TEXT = /\b(?:blocked|denied|rejected|unauthori[sz]ed|forbidden|not allowed|not permitted|not approved|access refused|(?:approval|confirmation|permission|authorization) (?:is |was )?(?:required|needed|pending|requested)|(?:waiting|awaiting) (?:for )?(?:approval|confirmation|input|permission)|(?:requires?|needs?) (?:your |user )?(?:approval|confirmation|authorization)|(?:please |must )approve)\b/i;

function needsAttention(value) {
	if (!value || typeof value !== "object") return false;
	return ["blocked", "denied", "approvalRequired", "requiresApproval", "needsApproval", "pendingApproval", "requiresConfirmation", "requiresInput", "error"]
		.some((key) => Boolean(value[key])) ||
		["status", "state", "reason", "message"].some((key) => typeof value[key] === "string" &&
			ATTENTION_TEXT.test(value[key].replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_-]/g, " ")));
}

function resultState(result, partial) {
	if (result?.isError === true) return "error";
	if (result && (needsAttention(result) || needsAttention(result.details) ||
		!Array.isArray(result.content) || result.content.some((block) => block?.type !== "text" ||
			typeof block.text !== "string" || ATTENTION_TEXT.test(block.text)))) return "attention";
	if (!result || partial) return "running";
	return result.isError === false && result.content.length ? "ok" : "attention";
}

function pathArg(args) {
	if (!args || typeof args !== "object") return "";
	const value = args.path ?? args.file_path ?? args.filePath ?? args.file ?? args.url ?? "";
	return typeof value === "string" ? value : "";
}

/** Show categories, not arguments: never duplicate secrets in the activity rail. */
export function describeTool(name, args) {
	return {
		list: "Listing directories", read: "Reading files", search: "Searching",
		edit: "Editing files", command: "Running command",
	}[classifyTool(name, args)] ?? "Working…";
}

// ---------------------------------------------------------------------------
// Planning (pure)
// ---------------------------------------------------------------------------

/**
 * Item shapes (produced by the engine's describe step, or by tests):
 *   { type: "user" }
 *   { type: "assistant", hasToolCalls: boolean, streaming?: boolean }
 *   { type: "tool", name: string, args?: object, state: "running"|"ok"|"error"|"attention" }
 *   { type: "spacer" }
 *   { type: "other" }
 *
 * Dispositions:
 *   native   – render the original component unchanged
 *   response – render the assistant message with thinking collapsed
 *   collapse – fold into the group's activity summary (not drawn)
 *
 * A *group* is a maximal run of non-boundary items. Boundaries are user
 * prompts, assistant responses (messages without tool calls) and unknown
 * components (custom messages, notices, compaction summaries …).
 */
export function planFocus(items, options = {}) {
	const agentActive = options.agentActive === true;
	const dispositions = items.map((item) => dispositionOf(item, agentActive));

	// Spacers vanish when the next non-spacer item is folded (or nothing follows).
	for (let i = 0; i < items.length; i++) {
		if (items[i]?.type !== "spacer") continue;
		let j = i + 1;
		while (j < items.length && items[j]?.type === "spacer") j++;
		dispositions[i] = j >= items.length || dispositions[j] === "collapse" ? "collapse" : "native";
	}

	const groups = [];
	let current = null;
	const close = () => {
		if (current && current.firstCollapsed !== -1) groups.push(current);
		current = null;
	};
	for (let i = 0; i < items.length; i++) {
		const item = items[i] ?? { type: "other" };
		const boundary = isBoundary(item);
		if (boundary) {
			close();
			continue;
		}
		if (item.type === "spacer") continue;
		current ??= { firstCollapsed: -1, members: [], active: false };
		current.members.push(i);
		if (dispositions[i] === "collapse" && current.firstCollapsed === -1) current.firstCollapsed = i;
	}
	const last = current;
	close();
	if (agentActive && last && groups[groups.length - 1] === last) last.active = true;

	const groupAt = new Map(groups.map((g) => [g.firstCollapsed, g]));
	const ops = [];
	for (let i = 0; i < items.length; i++) {
		const group = groupAt.get(i);
		if (group) {
			const summary = summarizeGroup(group, items);
			if (summary.active || summaryText(summary)) ops.push({ kind: "summary", group: summary });
		}
		const d = dispositions[i];
		if (d === "native") ops.push({ kind: "native", index: i });
		else if (d === "response") ops.push({ kind: "response", index: i });
	}
	return { ops, groups: groups.length };
}

function isBoundary(item) {
	if (item.type === "user" || item.type === "other") return true;
	if (item.type === "assistant") return !item.hasToolCalls;
	return false;
}

function dispositionOf(item, agentActive) {
	if (!item || typeof item !== "object") return "native";
	switch (item.type) {
		case "user":
		case "other":
			return "native";
		case "assistant":
			return item.preserve ? "native" : item.hasToolCalls ? "collapse" : "response";
		case "tool": {
			const kind = classifyTool(item.name);
			if (kind === "protected" || kind === "interactive" || kind === "other") return "native";
			if (item.state !== "ok" && item.state !== "running") return "native";
			// A tool still "running" after the agent stopped is an anomaly
			// (aborted / interrupted): keep it visible.
			if (item.state === "running" && !agentActive) return "native";
			return "collapse";
		}
		case "spacer":
			return "native";
		default:
			return "native";
	}
}

function summarizeGroup(group, items) {
	const counts = { list: 0, read: 0, search: 0, edit: 0, command: 0, other: 0 };
	const readPaths = new Set();
	const editPaths = new Set();
	let failed = 0;
	let steps = 0;
	let current = "";
	for (const index of group.members) {
		const item = items[index];
		if (item.type === "assistant") {
			steps++;
			continue;
		}
		if (item.type !== "tool") continue;
		const kind = classifyTool(item.name, item.args);
		if (kind === "protected" || kind === "interactive" || kind === "other") continue;
		if (item.state === "error") failed++;
		if (item.state === "attention") continue;
		if (item.state === "running") current = describeTool(item.name, item.args);
		const path = pathArg(item.args) || shellPath(item.args);
		if (kind === "read") {
			counts.read++;
			if (path) readPaths.add(path);
		} else if (kind === "edit") {
			counts.edit++;
			if (path) editPaths.add(path);
		} else {
			counts[kind]++;
		}
	}
	return {
		anchorIndex: group.firstCollapsed,
		active: group.active,
		current,
		failed,
		steps,
		counts,
		files: { read: readPaths.size || counts.read, edit: editPaths.size || counts.edit },
	};
}

function shellPath(args) {
	const command = args && typeof args === "object" ? String(args.command ?? "") : "";
	const match = /^\s*(?:cat|head|tail|less|bat)\s+(?:-\S+\s+)*(\S+)/.exec(command);
	return match ? match[1] : "";
}

function plural(n, one, many) {
	return `${n} ${n === 1 ? one : many}`;
}

/** "Read 3 files, searched 2 patterns, edited 1 file, ran 4 commands" */
export function summaryText(group) {
	const parts = [];
	if (group.counts.list) parts.push(`listed ${plural(group.counts.list, "directory", "directories")}`);
	if (group.counts.read) parts.push(`read ${plural(group.files.read, "file", "files")}`);
	if (group.counts.search) parts.push(`searched ${plural(group.counts.search, "pattern", "patterns")}`);
	if (group.counts.edit) parts.push(`edited ${plural(group.files.edit, "file", "files")}`);
	if (group.counts.command) parts.push(`ran ${plural(group.counts.command, "command", "commands")}`);
	if (group.counts.other) parts.push(`used ${plural(group.counts.other, "tool", "tools")}`);
	if (parts.length === 0) return "";
	const text = parts.join(", ");
	return text[0].toUpperCase() + text.slice(1);
}

export function formatElapsed(ms) {
	const s = Math.max(0, Math.floor(ms / 1000));
	if (s < 60) return `${s}s`;
	const m = Math.floor(s / 60);
	return `${m}m ${String(s % 60).padStart(2, "0")}s`;
}

// ---------------------------------------------------------------------------
// Engine (DI over Pi classes)
// ---------------------------------------------------------------------------

/**
 * @param {object} deps
 * @param {Function} deps.UserMessageComponent
 * @param {Function} deps.AssistantMessageComponent
 * @param {Function} deps.ToolExecutionComponent
 * @param {Function} [deps.Spacer]
 * @param {(text: string, width: number, ellipsis?: string) => string} deps.truncateToWidth
 * @param {() => any} [deps.getTheme]       current Pi theme (fg/bold), optional
 * @param {() => string} [deps.expandKey]  configured key text for app.tools.expand
 * @param {() => number} [deps.now]
 * @param {(reason: string) => void} [deps.onDegrade]
 * @param {object} [deps.state]            shared state object (survives extension reloads)
 */
export function createFocusEngine(deps) {
	const {
		UserMessageComponent,
		AssistantMessageComponent,
		ToolExecutionComponent,
		Spacer,
		truncateToWidth,
		getTheme = () => undefined,
		isExpanded = () => false,
		expandKey = () => "ctrl+o",
		now = () => Date.now(),
		onDegrade = () => {},
	} = deps;
	const state = deps.state ?? { enabled: false };
	const owner = Symbol("focus-engine-owner");
	const runtime = {
		container: undefined,
		agentActive: false,
		runStartedAt: 0,
		degraded: "",
		shadows: new WeakMap(),
		summaries: new WeakMap(),
	};

	function shapeProblem() {
		for (const [name, cls] of [
			["UserMessageComponent", UserMessageComponent],
			["AssistantMessageComponent", AssistantMessageComponent],
			["ToolExecutionComponent", ToolExecutionComponent],
		]) {
			if (typeof cls !== "function" || typeof cls.prototype?.render !== "function") return `${name} unavailable`;
		}
		if (typeof AssistantMessageComponent.prototype.updateContent !== "function") return "AssistantMessageComponent.updateContent missing";
		if (typeof truncateToWidth !== "function") return "truncateToWidth unavailable";
		return "";
	}

	function isMessageComponent(child) {
		return (
			child instanceof UserMessageComponent ||
			child instanceof AssistantMessageComponent ||
			child instanceof ToolExecutionComponent
		);
	}

	/** Bounded breadth-first search for the transcript container. */
	function findChatContainer(root) {
		if (!root) return undefined;
		const seen = new Set();
		let frontier = [root];
		for (let depth = 0; depth < 7 && frontier.length; depth++) {
			const next = [];
			for (const node of frontier) {
				if (!node || typeof node !== "object" || seen.has(node)) continue;
				seen.add(node);
				const children = Array.isArray(node.children) ? node.children : undefined;
				if (children && typeof node.render === "function" && !isMessageComponent(node) && children.some(isMessageComponent)) {
					return node;
				}
				if (children) next.push(...children);
				for (const key of ["document", "root", "content", "child", "transcript", "body"]) {
					const value = node[key];
					if (value && typeof value === "object") next.push(value);
				}
			}
			frontier = next;
		}
		return undefined;
	}

	function adopt(container) {
		if (!container || typeof container.render !== "function" || !Array.isArray(container.children)) return false;
		if (runtime.container && runtime.container !== container) release();
		let record = container[CONTAINER_RECORD];
		if (!record) {
			record = {
				originalRender: container.render,
				originalInvalidate: container.invalidate,
				hadOwnRender: Object.prototype.hasOwnProperty.call(container, "render"),
				hadOwnInvalidate: Object.prototype.hasOwnProperty.call(container, "invalidate"),
				owner: undefined,
				renderer: undefined,
				invalidator: undefined,
			};
			Object.defineProperty(container, CONTAINER_RECORD, { value: record, configurable: true, enumerable: false });
			const installed = record;
			record.renderWrapper = function focusRender(width) {
				const renderer = installed.renderer;
				if (renderer && this.render === installed.renderWrapper && this.invalidate === installed.invalidateWrapper) {
					return renderer(this, width);
				}
				return installed.originalRender.call(this, width);
			};
			record.invalidateWrapper = function focusInvalidate() {
				try {
					installed.invalidator?.();
				} catch {
					// presentation cache only
				}
				return installed.originalInvalidate?.call(this);
			};
			container.render = record.renderWrapper;
			container.invalidate = record.invalidateWrapper;
		}
		if (container.render !== record.renderWrapper || container.invalidate !== record.invalidateWrapper) return false;
		record.owner = owner;
		record.renderer = renderFocused;
		record.invalidator = () => runtime.shadows = new WeakMap();
		runtime.container = container;
		return true;
	}

	function release() {
		const container = runtime.container;
		runtime.container = undefined;
		runtime.shadows = new WeakMap();
		if (!container) return;
		const record = container[CONTAINER_RECORD];
		if (!record || record.owner !== owner) return;
		// A later wrapper may retain a reference to ours. Disable ours before
		// detaching anything so those references remain safe native delegates.
		record.renderer = undefined;
		record.invalidator = undefined;
		record.owner = undefined;
		const ownsRender = container.render === record.renderWrapper;
		const ownsInvalidate = container.invalidate === record.invalidateWrapper;
		if (ownsRender) {
			if (record.hadOwnRender) container.render = record.originalRender;
			else delete container.render;
		}
		if (ownsInvalidate) {
			if (record.hadOwnInvalidate) container.invalidate = record.originalInvalidate;
			else delete container.invalidate;
		}
		if (ownsRender && ownsInvalidate) delete container[CONTAINER_RECORD];
		container.childLines = undefined;
	}

	function describe(child) {
		if (child instanceof UserMessageComponent) return { type: "user" };
		if (child instanceof AssistantMessageComponent) {
			const message = child.lastMessage;
			if (!message || !Array.isArray(message.content)) return { type: "other" };
			return {
				type: "assistant",
				preserve: ["length", "error", "aborted"].includes(message.stopReason) ||
					message.content.some((block) => block?.type === "toolCall"
						? ["protected", "interactive", "other"].includes(classifyTool(block.name))
						: block?.type === "text" && ATTENTION_TEXT.test(block.text)),
				hasToolCalls: message.content.some((block) => block?.type === "toolCall"),
				streaming: child.isStreaming === true,
			};
		}
		if (child instanceof ToolExecutionComponent) {
			const name = child.toolName;
			if (typeof name !== "string" || !name) return { type: "other" };
			const state = resultState(child.result, child.isPartial === true);
			return { type: "tool", name, args: child.args, state };
		}
		if (Spacer && child instanceof Spacer) return { type: "spacer" };
		return { type: "other" };
	}

	function thinkingSignature(message) {
		let sig = `${message.content.length}|${message.stopReason ?? ""}`;
		let hasThinking = false;
		for (const block of message.content) {
			if (block?.type === "thinking") hasThinking = true;
			sig += `|${block?.type}:${(block?.text ?? block?.thinking ?? "").length}`;
		}
		return hasThinking ? sig : "";
	}

	/** Display-only copy of an assistant message with thinking removed. */
	function responseView(original) {
		const message = original.lastMessage;
		const signature = thinkingSignature(message);
		if (!signature) return original; // nothing to collapse — render natively
		let entry = runtime.shadows.get(original);
		if (!entry) {
			const shadow = new AssistantMessageComponent(
				message,
				true,
				original.markdownTheme,
				"",
				original.outputPad,
				original.markdownTransformers,
				original.messageId,
				original.timestamp,
			);
			shadow.updateContent(message, original.isStreaming);
			entry = { shadow, signature, message, streaming: original.isStreaming };
			runtime.shadows.set(original, entry);
		} else if (entry.signature !== signature || entry.message !== message || entry.streaming !== original.isStreaming) {
			entry.shadow.updateContent(message, original.isStreaming);
			entry.signature = signature;
			entry.message = message;
			entry.streaming = original.isStreaming;
		}
		return entry.shadow;
	}

	/** Summary row keyed by its group's first folded child, so it is stable across frames. */
	function summaryComponent(anchor, group) {
		let component = runtime.summaries.get(anchor);
		if (!component) {
			component = { group, render: (width) => renderSummary(component.group, width), invalidate() {} };
			runtime.summaries.set(anchor, component);
		}
		component.group = group;
		return component;
	}

	function renderSummary(group, width) {
		const theme = safeTheme();
		const fg = (color, text) => (theme ? theme.fg(color, text) : text);
		const bold = (text) => (theme && typeof theme.bold === "function" ? theme.bold(text) : text);
		const stats = summaryText(group);
		let line;
		if (group.active) {
			const label = group.current || (group.steps ? "Working…" : "Thinking…");
			const tail = [stats, runtime.runStartedAt ? formatElapsed(now() - runtime.runStartedAt) : ""]
				.filter(Boolean)
				.join(" · ");
			line = ` ${fg("accent", "●")} ${bold(label)}${tail ? fg("dim", ` · ${tail}`) : ""}`;
		} else {
			const failed = group.failed ? fg("error", ` · ${group.failed} failed`) : "";
			const hint = fg("dim", `  (${expandKeySafe()} to expand)`);
			line = ` ${fg("dim", "⎿")} ${fg("muted", stats || "Activity")}${failed}${hint}`;
		}
		return ["", truncateToWidth(line, Math.max(1, width), "…")];
	}

	function safeTheme() {
		try {
			const theme = getTheme();
			return theme && typeof theme.fg === "function" ? theme : undefined;
		} catch {
			return undefined;
		}
	}

	function expandKeySafe() {
		try {
			return expandKey() || "ctrl+o";
		} catch {
			return "ctrl+o";
		}
	}

	function renderFocused(container, width) {
		const record = container[CONTAINER_RECORD];
		const native = () => record.originalRender.call(container, width);
		if (!state.enabled || runtime.degraded) return native();
		try {
			const children = container.children;
			// Ctrl+O (global tool expansion) is the native inspection escape hatch.
			if (isExpanded() || children.some((child) => child instanceof ToolExecutionComponent && child.expanded === true)) return native();
			const items = children.map(describe);
			const { ops } = planFocus(items, { agentActive: runtime.agentActive });
			const visible = [];
			for (const op of ops) {
				if (op.kind === "native") visible.push(children[op.index]);
				else if (op.kind === "response") visible.push(responseView(children[op.index]));
				else visible.push(summaryComponent(children[op.group.anchorIndex], op.group));
			}
			const parts = visible.map((child) => child.render(width));
			const lines = [];
			for (const part of parts) for (const line of part) lines.push(line);
			// Keep Container.handleMouse aligned with what is actually on screen.
			container.childLines = { width, children: visible, parts, lines };
			return lines;
		} catch (error) {
			degrade(error instanceof Error ? error.message : String(error));
			return native();
		}
	}

	function degrade(reason) {
		if (runtime.degraded) return;
		runtime.degraded = reason || "unknown error";
		try {
			onDegrade(runtime.degraded);
		} catch {
			// ignore
		}
	}

	return {
		owner,
		state,
		shapeProblem,
		findChatContainer,
		adopt,
		release,
		describe,
		get container() {
			return runtime.container;
		},
		get degraded() {
			return runtime.degraded;
		},
		resetDegraded() {
			runtime.degraded = "";
		},
		setAgentActive(active) {
			runtime.agentActive = active === true;
			if (runtime.agentActive) runtime.runStartedAt = now();
		},
		get agentActive() {
			return runtime.agentActive;
		},
	};
}
