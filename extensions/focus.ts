/**
 * focus — Claude Code-style `/focus` view for Pi (presentation only).
 *
 *   /focus            toggle between the normal Pi view and Focus
 *   /focus on|off     explicit control
 *   /focus status     show state, compatibility and adoption health
 *
 * Focus shows each user prompt, one compact activity summary per work group
 * (reads / searches / edits / commands aggregated, live-updating while the
 * agent runs) and the final assistant response with thinking collapsed.
 * Failures, protected coordination tools (subagents, delegates, fusion),
 * interactive prompts, custom messages and unknown components stay native.
 * Ctrl+O (global tool expansion) or `/focus off` restores the full view.
 *
 * Guarantees: no model/tool/context/permission changes, no transcript entries,
 * no extra inference. The only TUI-internal hook is an instance-level `render`
 * wrapper on Pi's chat container, guarded to verified Pi versions,
 * shape-checked, removed on `/focus off`, and fail-open on any error.
 * Default view stays normal.
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
	AssistantMessageComponent,
	keyText,
	ToolExecutionComponent,
	UserMessageComponent,
	VERSION,
} from "@earendil-works/pi-coding-agent";
import { Spacer, truncateToWidth } from "@earendil-works/pi-tui";
import {
	createFocusEngine,
	FOCUS_ENGINE_VERSION,
	isSupportedPiVersion,
	parseFocusArgs,
	SHARED_STATE,
	SUPPORTED_PI_VERSIONS,
} from "./focus-core.mjs";

type TuiLike = { requestRender: (force?: boolean) => void; children?: unknown[] };
type SharedState = { enabled: boolean };

const PROBE_WIDGET = "pi-config-focus-probe";

function sharedState(): SharedState {
	const g = globalThis as unknown as Record<symbol, SharedState | undefined>;
	let state = g[SHARED_STATE];
	if (!state || typeof state.enabled !== "boolean") {
		state = { enabled: false }; // default: normal Pi view
		g[SHARED_STATE] = state;
	}
	return state;
}

export default function focusExtension(pi: ExtensionAPI): void {
	const state = sharedState();
	let tui: TuiLike | undefined;
	let lastCtx: ExtensionContext | undefined;
	let pendingAdoption = false;

	const engine = createFocusEngine({
		UserMessageComponent,
		AssistantMessageComponent,
		ToolExecutionComponent,
		Spacer,
		truncateToWidth,
		state,
		getTheme: () => lastCtx?.ui.theme,
		isExpanded: () => lastCtx?.ui.getToolsExpanded() === true,
		expandKey: () => {
			try {
				return keyText("app.tools.expand") || "ctrl+o";
			} catch {
				return "ctrl+o";
			}
		},
		onDegrade: (reason: string) => {
			// Called from inside a render frame: finish the frame natively, then unwind.
			setImmediate(() => {
				state.enabled = false;
				engine.release();
				redraw();
				notify(`Focus turned off (native view restored): ${reason}`, "warning");
			});
		},
	});

	const versionOk = () => isSupportedPiVersion(VERSION);

	function notify(message: string, level: "info" | "warning" | "error" = "info") {
		try {
			lastCtx?.ui.notify(message, level);
		} catch {
			// stale context after session replacement
		}
	}

	function redraw() {
		try {
			tui?.requestRender(true);
		} catch {
			// ignore
		}
	}

	function captureTui(ctx: ExtensionContext) {
		if (tui) return;
		try {
			ctx.ui.setWidget(PROBE_WIDGET, (ui: unknown) => {
				tui = ui as TuiLike;
				return { render: () => [], invalidate() {} };
			});
			ctx.ui.setWidget(PROBE_WIDGET, undefined);
		} catch {
			tui = undefined;
		}
	}

	/** Try to adopt the chat container; returns true when Focus is rendering. */
	function tryAdopt(): boolean {
		if (!state.enabled) return false;
		if (engine.container) return true;
		try {
			const container = engine.findChatContainer(tui);
			if (container && engine.adopt(container)) {
			pendingAdoption = false;
				redraw();
				return true;
			}
		} catch {
			disable();
			notify("Focus could not attach; native view kept.", "warning");
			return false;
		}
		pendingAdoption = true; // empty transcript: adopt once the first message renders
		return false;
	}

	function enable(ctx: ExtensionContext): string | undefined {
		if (ctx.mode !== "tui") return "Focus is only available in the interactive TUI.";
		if (!versionOk()) {
			return `Focus supports Pi ${SUPPORTED_PI_VERSIONS.join(", ")} (found ${VERSION}); native view kept.`;
		}
		const problem = engine.shapeProblem();
		if (problem) return `Focus unavailable (${problem}); native view kept.`;
		captureTui(ctx);
		if (!tui) return "Focus could not reach the TUI; native view kept.";
		engine.resetDegraded();
		state.enabled = true;
		tryAdopt();
		return state.enabled ? undefined : "Focus could not attach; native view kept.";
	}

	function disable() {
		state.enabled = false;
		pendingAdoption = false;
		engine.release();
		redraw();
	}

	function statusText(): string {
		const adoption = !state.enabled
			? "native"
			: engine.container
				? "transcript adopted"
				: pendingAdoption
					? "waiting for first message"
					: "not adopted";
		return [
			`Focus: ${state.enabled ? "on" : "off"}`,
			adoption,
			`Pi ${VERSION} ${versionOk() ? "supported" : "unsupported"}`,
			`engine ${FOCUS_ENGINE_VERSION}`,
			engine.degraded ? `degraded: ${engine.degraded}` : "",
		]
			.filter(Boolean)
			.join(" · ");
	}

	pi.registerCommand("focus", {
		description: "Toggle Focus view: prompt, compact activity summary, final answer (/focus on|off|status)",
		getArgumentCompletions: (prefix: string) => {
			const items = ["on", "off", "status"]
				.filter((value) => value.startsWith(prefix.trim().toLowerCase()))
				.map((value) => ({ value, label: value }));
			return items.length > 0 ? items : null;
		},
		handler: async (args, ctx) => {
			lastCtx = ctx;
			const parsed = parseFocusArgs(args);
			if (parsed.action === "error") {
				ctx.ui.notify(parsed.message, "warning");
				return;
			}
			if (parsed.action === "status") {
				ctx.ui.notify(statusText(), "info");
				return;
			}
			const target = parsed.action === "toggle" ? !state.enabled : parsed.action === "on";
			if (!target) {
				disable();
				if (!engine.agentActive) ctx.ui.notify("Focus off — normal view", "info");
				return;
			}
			const error = enable(ctx);
			if (error) {
				state.enabled = false;
				ctx.ui.notify(error, "warning");
				return;
			}
			// Pi puts notifications in the chat. Do not split a live activity group.
			if (!engine.agentActive) ctx.ui.notify(`Focus on — ${keyText("app.tools.expand") || "ctrl+o"} or /focus off for full detail`, "info");
		},
	});

	const touch = (ctx: ExtensionContext) => {
		lastCtx = ctx;
		if (state.enabled && !engine.container) tryAdopt();
	};

	pi.on("session_start", (_event, ctx) => {
		if (ctx.mode !== "tui") return;
		lastCtx = ctx;
		// Persisted within this process only (e.g. /resume, /new, /reload).
		if (state.enabled) {
			const error = enable(ctx);
			if (error) {
				state.enabled = false;
				notify(error, "warning");
			}
		}
	});

	pi.on("agent_start", (_event, ctx) => {
		engine.setAgentActive(true);
		touch(ctx);
	});
	pi.on("message_start", (_event, ctx) => touch(ctx));
	pi.on("message_end", (_event, ctx) => touch(ctx));
	pi.on("tool_execution_start", (_event, ctx) => touch(ctx));
	pi.on("tool_execution_end", (_event, ctx) => touch(ctx));
	pi.on("agent_end", (_event, ctx) => {
		engine.setAgentActive(false);
		touch(ctx);
		if (state.enabled) {
			try {
				tui?.requestRender();
			} catch {
				// ignore
			}
		}
	});

	pi.on("session_shutdown", () => {
		// Restore the native render method; the enabled flag survives in-process.
		engine.release();
		engine.setAgentActive(false);
		tui = undefined;
		lastCtx = undefined;
	});
}
