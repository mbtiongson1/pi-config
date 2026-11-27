/**
 * Focus mode — behavioural tests.
 *
 * Run with:  node --test tests/focus-core.test.mjs
 *
 * Unit tests cover the pure planner. Integration tests drive the engine with
 * the REAL Pi components from the managed install (skipped when absent), so a
 * Pi upgrade that changes component shapes fails here before it ships.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
	classifyTool,
	createFocusEngine,
	CONTAINER_RECORD,
	describeTool,
	parseFocusArgs,
	planFocus,
	summaryText,
} from "../extensions/focus-core.mjs";

const ops = (items, opts) => planFocus(items, opts).ops.map((op) => (op.kind === "summary" ? "S" : `${op.kind[0]}${op.index}`));
const user = { type: "user" };
const narr = { type: "assistant", hasToolCalls: true };
const resp = { type: "assistant", hasToolCalls: false };
const tool = (name, state = "ok", args = {}) => ({ type: "tool", name, state, args });
const spacer = { type: "spacer" };
const other = { type: "other" };

// --------------------------------------------------------------- arguments
test("parseFocusArgs: toggle/on/off/status/error", () => {
	assert.deepEqual(parseFocusArgs(""), { action: "toggle" });
	assert.deepEqual(parseFocusArgs("  ON "), { action: "on" });
	assert.deepEqual(parseFocusArgs("off"), { action: "off" });
	assert.deepEqual(parseFocusArgs("status"), { action: "status" });
	assert.equal(parseFocusArgs("maybe").action, "error");
});

test("compatibility checks reject missing private components without relying on a version", () => {
	class Message { render() {} }
	class Assistant extends Message { updateContent() {} }
	const deps = { UserMessageComponent: Message, AssistantMessageComponent: Assistant, ToolExecutionComponent: Message, truncateToWidth: (text) => text };
	assert.equal(createFocusEngine(deps).shapeProblem(), "");
	assert.match(createFocusEngine({ ...deps, ToolExecutionComponent: undefined }).shapeProblem(), /ToolExecutionComponent unavailable/);
	assert.match(createFocusEngine({ ...deps, AssistantMessageComponent: Message }).shapeProblem(), /updateContent missing/);
	assert.match(createFocusEngine({ ...deps, truncateToWidth: undefined }).shapeProblem(), /truncateToWidth unavailable/);
});

test("classifyTool: categories, MCP prefixes, protected and interactive floors", () => {
	assert.equal(classifyTool("read"), "read");
	assert.equal(classifyTool("ls"), "list");
	assert.equal(classifyTool("grep"), "search");
	assert.equal(classifyTool("google_search"), "other");
	assert.equal(classifyTool("edit"), "edit");
	assert.equal(classifyTool("write"), "edit");
	assert.equal(classifyTool("bash"), "command");
	assert.equal(classifyTool("subagent"), "protected");
	assert.equal(classifyTool("subagent_wait"), "protected");
	assert.equal(classifyTool("fusion_validate"), "protected");
	assert.equal(classifyTool("bg_delegate"), "protected");
	assert.equal(classifyTool("ask_user_question"), "interactive");
	assert.equal(classifyTool("mcp__github__search_code"), "other");
	for (const name of ["approval_search", "search_delegates", "lsp_custom", "mcp__vendor__read", "other__bash", "weird_tool"]) {
		assert.equal(classifyTool(name), "other", name);
	}
});

test("read-only shell one-liners summarise like their tools", () => {
	assert.equal(classifyTool("bash", { command: "ls -la" }), "list");
	assert.equal(classifyTool("bash", { command: "cat src/a.js" }), "read");
	assert.equal(classifyTool("bash", { command: "grep -rn export src" }), "search");
	assert.equal(classifyTool("bash", { command: "rg foo | head -5" }), "search");
	assert.equal(classifyTool("bash", { command: "cat a > b" }), "command");
	assert.equal(classifyTool("bash", { command: "ls && rm -rf x" }), "command");
	assert.equal(classifyTool("bash", { command: "echo $(cat a)" }), "command");
	assert.equal(classifyTool("bash", { command: "node test.mjs" }), "command");
	const items = [user, narr, tool("bash", "ok", { command: "ls" }), tool("bash", "ok", { command: "cat a.js" }), tool("bash", "ok", { command: "grep x ." }), resp];
	assert.equal(summaryText(planFocus(items).ops[1].group), "Listed 1 directory, read 1 file, searched 1 pattern");
});

test("activity summaries do not include tool arguments", () => {
	assert.equal(describeTool("bash", { command: "curl -H 'Authorization: Bearer abc.def' x" }), "Running command");
	assert.equal(describeTool("read", { path: "src/a.ts" }), "Reading files");
});

// ----------------------------------------------------------------- planner
test("settled turn: prompt, one summary, final answer", () => {
	const items = [user, narr, tool("read"), tool("grep"), narr, tool("edit"), tool("bash"), resp];
	assert.deepEqual(ops(items), ["n0", "S", "r7"]);
	const summary = planFocus(items).ops[1].group;
	assert.equal(summary.active, false);
	assert.equal(summaryText(summary), "Read 1 file, searched 1 pattern, edited 1 file, ran 1 command");
});

test("failures stay visible and are counted", () => {
	const items = [user, narr, tool("bash", "ok"), tool("bash", "error"), resp];
	assert.deepEqual(ops(items), ["n0", "S", "n3", "r4"]);
	const s = planFocus(items).ops[1].group;
	assert.equal(s.failed, 1);
	assert.equal(s.counts.command, 2);
});

test("protected subagent and interactive tools render natively", () => {
	const items = [user, narr, tool("subagent"), tool("read"), tool("ask_user_question"), resp];
	assert.deepEqual(ops(items), ["n0", "S", "n2", "n4", "r5"]);
});

test("live run: running tool collapses into active summary with current action", () => {
	const items = [user, narr, tool("read"), tool("bash", "running", { command: "npm test" })];
	assert.deepEqual(ops(items, { agentActive: true }), ["n0", "S"]);
	const s = planFocus(items, { agentActive: true }).ops[1].group;
	assert.equal(s.active, true);
	assert.equal(s.current, "Running command");
});

test("stale running tool (agent stopped) stays visible", () => {
	const items = [user, narr, tool("bash", "running")];
	assert.deepEqual(ops(items, { agentActive: false }), ["n0", "S", "n2"]);
});

test("custom messages are boundaries; earlier final answers stay visible", () => {
	const items = [user, narr, tool("read"), resp, other, narr, tool("bash"), resp];
	assert.deepEqual(ops(items), ["n0", "S", "r3", "n4", "S", "r7"]);
});

test("spacers before folded rows vanish; spacers before visible rows stay", () => {
	const items = [spacer, user, spacer, narr, spacer, tool("read"), spacer, resp];
	assert.deepEqual(ops(items), ["n0", "n1", "S", "n6", "r7"]);
});

test("only the final group is active while the agent runs", () => {
	const items = [user, narr, tool("read"), resp, user, narr, tool("read", "running")];
	const plan = planFocus(items, { agentActive: true }).ops.filter((o) => o.kind === "summary");
	assert.deepEqual(plan.map((o) => o.group.active), [false, true]);
});

test("unique files are counted once", () => {
	const items = [user, narr, tool("read", "ok", { path: "a" }), tool("read", "ok", { path: "a" }), tool("read", "ok", { path: "b" }), resp];
	assert.equal(summaryText(planFocus(items).ops[1].group), "Read 2 files");
});

// ------------------------------------------------- integration (real Pi)
const PI = join(homedir(), ".pi/agent/install/releases");
const current = process.env.FOCUS_TEST_PI_VERSION || (() => {
	try {
		return readFileSync(join(homedir(), ".pi/agent/install/current-version"), "utf8").trim();
	} catch {
		return "";
	}
})();
const PI_ROOT = current ? join(PI, current, "node_modules/@earendil-works") : "";
const havePi = PI_ROOT && existsSync(join(PI_ROOT, "pi-coding-agent/dist/index.js"));
const strip = (lines) => lines.map((l) => l.replace(/\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07/g, ""));

async function loadPi() {
	const agent = await import(join(PI_ROOT, "pi-coding-agent/dist/index.js"));
	const tui = await import(join(PI_ROOT, "pi-tui/dist/index.js"));
	agent.initTheme?.("dark");
	return { agent, tui };
}

function buildTranscript({ agent, tui }) {
	const chat = new tui.Container();
	const fakeUi = { requestRender() {} };
	const tc = (name, args, result) => {
		const c = new agent.ToolExecutionComponent(name, `id-${Math.random()}`, args, {}, undefined, fakeUi, "/tmp");
		if (result) c.updateResult(result, false);
		return c;
	};
	const ok = (text) => ({ content: [{ type: "text", text }], isError: false });
	chat.addChild(new tui.Spacer(1));
	chat.addChild(new agent.UserMessageComponent("Fix the failing test"));
	chat.addChild(
		new agent.AssistantMessageComponent(
			{ role: "assistant", content: [{ type: "thinking", thinking: "SECRET-THOUGHT-1" }, { type: "text", text: "NARRATION: let me look" }, { type: "toolCall", id: "x", name: "read", arguments: {} }], stopReason: "toolUse" },
			false,
		),
	);
	chat.addChild(tc("read", { path: "src/a.ts" }, ok("line1\nline2\nline3\nline4\nline5\nline6")));
	chat.addChild(tc("grep", { pattern: "foo" }, ok("a:1\nb:2\nc:3")));
	chat.addChild(tc("edit", { path: "src/a.ts" }, ok("edited")));
	chat.addChild(tc("bash", { command: "npm test" }, ok("PASS 1\nPASS 2\nPASS 3\nPASS 4")));
	chat.addChild(tc("bash", { command: "false" }, { content: [{ type: "text", text: "FAILED-COMMAND-OUTPUT" }], isError: true }));
	chat.addChild(
		new agent.AssistantMessageComponent(
			{ role: "assistant", content: [{ type: "thinking", thinking: "SECRET-THOUGHT-2" }, { type: "text", text: "FINAL-ANSWER: fixed it" }], stopReason: "stop" },
			false,
		),
	);
	return chat;
}

function makeEngine({ agent, tui }, state = { enabled: true }) {
	return createFocusEngine({
		UserMessageComponent: agent.UserMessageComponent,
		AssistantMessageComponent: agent.AssistantMessageComponent,
		ToolExecutionComponent: agent.ToolExecutionComponent,
		Spacer: tui.Spacer,
		truncateToWidth: tui.truncateToWidth,
		state,
	});
}

test("integration: real Pi components — focus folds, native restores", { skip: !havePi && "managed Pi install not found" }, async () => {
	const pi = await loadPi();
	const chat = buildTranscript(pi);
	const engine = makeEngine(pi);
	assert.equal(engine.shapeProblem(), "");

	const nativeLines = strip(chat.render(80));
	assert.ok(engine.adopt(chat));
	const focusLines = strip(chat.render(80));
	const focusText = focusLines.join("\n");

	assert.ok(focusLines.length < nativeLines.length / 2, `expected >50% reduction: ${nativeLines.length} → ${focusLines.length}`);
	assert.match(focusText, /Fix the failing test/);
	assert.match(focusText, /FINAL-ANSWER: fixed it/);
	assert.match(focusText, /FAILED-COMMAND-OUTPUT/, "failures stay visible");
	assert.match(focusText, /Read 1 file, searched 1 pattern, edited 1 file, ran 2 commands · 1 failed/);
	assert.doesNotMatch(focusText, /SECRET-THOUGHT/, "thinking collapsed");
	assert.doesNotMatch(focusText, /NARRATION/, "intermediate narration collapsed");
	assert.doesNotMatch(focusText, /PASS 3/, "successful output collapsed");

	// Transcript components are untouched (presentation only).
	const final = chat.children[chat.children.length - 1];
	assert.equal(final.hideThinkingBlock, false);
	assert.equal(final.lastMessage.content[0].thinking, "SECRET-THOUGHT-2");

	// Ctrl+O inspection: expanded tools → native rendering.
	for (const c of chat.children) if (c instanceof pi.agent.ToolExecutionComponent) c.setExpanded(true);
	assert.ok(strip(chat.render(80)).join("\n").includes("SECRET-THOUGHT-1"));
	for (const c of chat.children) if (c instanceof pi.agent.ToolExecutionComponent) c.setExpanded(false);

	// Toggle off at runtime → native, without rebuilding anything.
	engine.state.enabled = false;
	assert.deepEqual(strip(chat.render(80)), nativeLines);
	engine.state.enabled = true;

	// Release removes the instance hook entirely.
	engine.release();
	assert.equal(Object.prototype.hasOwnProperty.call(chat, "render"), false);
	assert.equal(chat[CONTAINER_RECORD], undefined);
	assert.deepEqual(strip(chat.render(80)), nativeLines);
});

test("integration: narrow widths never overflow", { skip: !havePi && "managed Pi install not found" }, async () => {
	const pi = await loadPi();
	const chat = buildTranscript(pi);
	const engine = makeEngine(pi);
	engine.adopt(chat);
	for (const width of [20, 32, 48]) {
		for (const line of chat.render(width)) {
			assert.ok(pi.tui.visibleWidth(line) <= width, `line exceeds ${width}: ${JSON.stringify(line)}`);
		}
	}
});

test("integration: live run shows one in-place activity line", { skip: !havePi && "managed Pi install not found" }, async () => {
	const pi = await loadPi();
	const chat = new pi.tui.Container();
	chat.addChild(new pi.agent.UserMessageComponent("go"));
	chat.addChild(new pi.agent.AssistantMessageComponent({ role: "assistant", content: [{ type: "toolCall", id: "1", name: "bash", arguments: {} }], stopReason: "toolUse" }, false));
	const running = new pi.agent.ToolExecutionComponent("bash", "1", { command: "sleep 5" }, {}, undefined, { requestRender() {} }, "/tmp");
	chat.addChild(running);
	const engine = makeEngine(pi);
	engine.adopt(chat);
	engine.setAgentActive(true);
	const text = strip(chat.render(80)).join("\n");
	assert.match(text, /● Running command/);
	running.updateResult({ content: [{ type: "text", text: "done" }], isError: false }, false);
	engine.setAgentActive(false);
	assert.match(strip(chat.render(80)).join("\n"), /⎿ Ran 1 command/);
});

test("integration: renderer errors fail open to native", { skip: !havePi && "managed Pi install not found" }, async () => {
	const pi = await loadPi();
	const chat = buildTranscript(pi);
	const reasons = [];
	const engine = createFocusEngine({
		UserMessageComponent: pi.agent.UserMessageComponent,
		AssistantMessageComponent: pi.agent.AssistantMessageComponent,
		ToolExecutionComponent: pi.agent.ToolExecutionComponent,
		Spacer: pi.tui.Spacer,
		truncateToWidth: () => {
			throw new Error("boom");
		},
		state: { enabled: true },
		onDegrade: (r) => reasons.push(r),
	});
	const nativeLines = strip(chat.render(80));
	engine.adopt(chat);
	assert.deepEqual(strip(chat.render(80)), nativeLines);
	assert.deepEqual(reasons, ["boom"]);
	assert.equal(engine.degraded, "boom");
});

test("integration: re-adoption after extension reload keeps a single wrapper", { skip: !havePi && "managed Pi install not found" }, async () => {
	const pi = await loadPi();
	const chat = buildTranscript(pi);
	const shared = { enabled: true };
	const first = makeEngine(pi, shared);
	first.adopt(chat);
	const wrapped = chat.render;
	const second = makeEngine(pi, shared); // simulates /reload creating a new extension instance
	second.adopt(chat);
	assert.equal(chat.render, wrapped, "no wrapper stacking");
	first.release(); // stale owner must not tear down the new owner's hook
	assert.ok(chat[CONTAINER_RECORD]);
	second.release();
	assert.equal(chat[CONTAINER_RECORD], undefined);
});

test("integration: finds the chat container inside a TUI-like tree", { skip: !havePi && "managed Pi install not found" }, async () => {
	const pi = await loadPi();
	const chat = buildTranscript(pi);
	const doc = new pi.tui.Container();
	doc.addChild(new pi.tui.Container()); // header
	doc.addChild(new pi.tui.Container()); // loaded resources
	doc.addChild(chat);
	const pending = new pi.tui.Container();
	const root = { children: [doc, pending, new pi.tui.Container()], requestRender() {} };
	const engine = makeEngine(pi);
	assert.equal(engine.findChatContainer(root), chat);
	assert.equal(engine.findChatContainer({ children: [pending] }), undefined);
});


test("integration: release keeps later wrappers and their captured delegates callable", { skip: !havePi }, async () => {
	const pi = await loadPi();
	const chat = buildTranscript(pi);
	const native = chat.render(80);
	const engine = makeEngine(pi);
	assert.equal(engine.adopt(chat), true);
	const render = chat.render;
	const invalidate = chat.invalidate;
	const outerRender = chat.render = function (width) { return [...render.call(this, width), "other renderer"]; };
	const outerInvalidate = chat.invalidate = function () { invalidate.call(this); };
	assert.deepEqual(chat.render(80), [...native, "other renderer"], "Focus yields while a wrapper owns rendering");
	engine.release();
	assert.equal(chat.render, outerRender);
	assert.equal(chat.invalidate, outerInvalidate);
	chat.invalidate();
	assert.deepEqual(chat.render(80), [...native, "other renderer"]);
	assert.equal(engine.adopt(chat), false, "do not stack on the competing wrapper");
});

test("integration: actionable assistant text and non-error tool statuses stay visible", { skip: !havePi }, async () => {
	const pi = await loadPi();
	const chat = new pi.tui.Container();
	chat.addChild(new pi.agent.UserMessageComponent("Start"));
	for (const [name, text] of [["subagent", "Delegating the coordination work"], ["ask_user_question", "Which scope should I use?"], ["bash", "I'm blocked on access"], ["bash", "Routine narration"]]) {
		chat.addChild(new pi.agent.AssistantMessageComponent({ role: "assistant", content: [{ type: "text", text }, { type: "toolCall", id: text, name, arguments: {} }], stopReason: "toolUse" }));
	}
	for (const [name, text, details] of [["bash", "Approval required to continue", {}], ["read", "STATUS_MARKER", { status: "awaiting_approval" }], ["search_delegates", "UNKNOWN_MARKER", {}], ["bash", "ROUTINE_MARKER", {}]]) {
		const row = new pi.agent.ToolExecutionComponent(name, text, {}, {}, undefined, { requestRender() {} }, "/tmp");
		row.updateResult({ content: [{ type: "text", text }], isError: false, details });
		chat.addChild(row);
	}
	makeEngine(pi).adopt(chat);
	const text = strip(chat.render(100)).join("\n");
	for (const expected of ["Delegating the coordination work", "Which scope should I use?", "blocked on access", "Approval required", "STATUS_MARKER", "UNKNOWN_MARKER"]) assert.ok(text.includes(expected), expected);
	assert.doesNotMatch(text, /ROUTINE_MARKER|Routine narration/);
});
