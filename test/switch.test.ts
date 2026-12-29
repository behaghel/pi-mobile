// The machine-wide switch: `/remote` in one pi shares every pi; `/remote off` can hide one or all.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { freePort, Phone, until } from "./phone.ts";

const dir = mkdtempSync(join(tmpdir(), "remote-switch-"));
process.env.PI_CODING_AGENT_DIR = dir;
const { default: piMobile } = await import("../src/index.ts");
const { closeProcessHub, processHub } = await import("../src/link.ts");
const { loadConfig, saveConfig, stateDir } = await import("../src/store.ts");

after(() => {
	closeProcessHub();
	rmSync(dir, { recursive: true, force: true });
});

function host(selectAnswer: string, remote = false) {
	const received: string[] = [];
	const handlers = new Map<string, any[]>();
	const commands = new Map<string, any>();
	const statuses: (string | undefined)[] = [];
	const ui: any = {
		notify: () => {},
		setStatus: (_k: string, v?: string) => statuses.push(v),
		onTerminalInput: () => () => {},
		theme: { fg: (_c: string, t: string) => t, bold: (t: string) => t },
		select: async () => selectAnswer,
		confirm: async () => true,
		input: async () => undefined,
		custom: async () => undefined,
	};
	const ctx: any = {
		hasUI: true,
		mode: "rpc",
		cwd: "/w",
		ui,
		sessionManager: { getBranch: () => [], getSessionId: () => "s" },
		modelRegistry: {},
		isIdle: () => true,
		hasPendingMessages: () => false,
		getContextUsage: () => undefined,
	};
	const pi: any = {
		on: (n: string, h: any) => handlers.set(n, [...(handlers.get(n) ?? []), h]),
		registerFlag: () => {},
		getFlag: () => remote,
		sendUserMessage: (text: string) => received.push(text),
		registerCommand: (n: string, c: any) => commands.set(n, c),
		registerShortcut: () => {},
		getSessionName: () => "s",
		getThinkingLevel: () => "off",
	};
	piMobile(pi);
	const fire = async (n: string, e: any = {}) => {
		for (const h of handlers.get(n) ?? []) await h({ type: n, ...e }, ctx);
	};
	return { fire, statuses, received, ctx, run: (args: string) => commands.get("remote").handler(args, ctx) };
}

test("a running pi joins and leaves when the machine switch flips elsewhere", async () => {
	writeFileSync(join(stateDir(), "config.json"), JSON.stringify({ port: await freePort() }));
	const h = host("Only this session");
	await h.fire("session_start", { reason: "startup" });
	await new Promise((r) => setTimeout(r, 300));
	assert.equal(h.statuses.at(-1), undefined, "not shared before /remote");

	saveConfig({ ...loadConfig(), enabled: true }); // `/remote` in another terminal
	await until(() => h.statuses.at(-1) === "/remote", 6000);

	saveConfig({ ...loadConfig(), enabled: false }); // `/remote off` → every session, elsewhere
	await until(() => h.statuses.at(-1) === undefined, 6000);
	await h.fire("session_shutdown", { reason: "quit" });
});

test("/remote turns the switch on; /remote off can hide just this session", async () => {
	const h = host("Only this session");
	await h.fire("session_start", { reason: "startup" });
	await h.run(""); // no paired device yet → shows the pairing code (rpc mode: as a notification)
	assert.equal(loadConfig().enabled, true);
	await until(() => h.statuses.at(-1) === "/remote");

	await h.run("off");
	assert.equal(h.statuses.at(-1), undefined);
	assert.equal(loadConfig().enabled, true, "other sessions stay shared");
	await new Promise((r) => setTimeout(r, 2000));
	assert.equal(h.statuses.at(-1), undefined, "the config watcher does not re-share a hidden session");

	await h.run("");
	await until(() => h.statuses.at(-1) === "/remote");
	await h.fire("session_shutdown", { reason: "quit" });
});

test("explicit sharing ignores automatic enrollment and routes replies only to the current grant", async (t) => {
	const previous = process.env.PI_MOBILE_SHARING;
	process.env.PI_MOBILE_SHARING = "explicit";
	t.after(() => {
		if (previous === undefined) delete process.env.PI_MOBILE_SHARING;
		else process.env.PI_MOBILE_SHARING = previous;
	});
	saveConfig({ port: await freePort(), enabled: true });
	const h = host("Every session on this machine", true);
	const phone = new Phone();
	t.after(async () => {
		phone.close();
		await h.fire("session_shutdown", { reason: "quit" });
	});
	await h.fire("session_start", { reason: "startup" });
	assert.equal(h.statuses.at(-1), undefined);
	for (const command of ["", "devices", "pair"]) await h.run(command);
	assert.ok(!processHub(), "status and administration must not publish the conversation");
	saveConfig({ ...loadConfig(), enabled: false });
	await h.run("share");
	assert.equal(loadConfig().enabled, false);
	await phone.pair(processHub()!.createPairing().links[0].url);
	const agents = async () => (await phone.rpc("hub")).agents;
	const [original] = await agents();
	const send = (agent: string) => phone.rpc("agent", { agent, m: "send", p: { text: "blueberry" } });
	await send(original.agent);
	assert.deepEqual(h.received, ["blueberry"]);
	for (const reason of ["resume", "fork", "new", "reload"]) {
		assert.equal((await agents()).length, 1);
		await h.fire("session_shutdown", { reason });
		if (reason !== "reload") h.ctx.sessionManager.getSessionId = () => reason;
		await h.fire("session_start", { reason });
		assert.equal(h.statuses.at(-1), undefined);
		await h.run("share");
	}
	await h.fire("session_before_tree");
	assert.equal(h.statuses.at(-1), undefined, "stop before navigating within the same file");
	await h.fire("session_tree");
	await h.run("share");
	const [replacement] = await agents();
	assert.notEqual(replacement.agent, original.agent);
	await assert.rejects(send(original.agent), /no longer connected/);
	await send(replacement.agent);
	assert.deepEqual(h.received, ["blueberry", "blueberry"]);
	saveConfig({ ...loadConfig(), enabled: true });
	await h.run("off");
	assert.equal(loadConfig().enabled, true, "explicit off must not change the machine switch");
	assert.equal(h.statuses.at(-1), undefined);
	await h.run("share");
	await assert.rejects(send(replacement.agent), /no longer connected/);
	assert.equal((await agents()).length, 1);
});

test("conversation disclosure filters registration, pages, live events, replay and direct reads", async (t) => {
	const previous = process.env.PI_MOBILE_DISCLOSURE;
	process.env.PI_MOBILE_DISCLOSURE = "conversation";
	const phone = new Phone();
	const h = host("", true);
	t.after(async () => {
		phone.close();
		await h.fire("session_shutdown", { reason: "quit" });
		if (previous === undefined) delete process.env.PI_MOBILE_DISCLOSURE;
		else process.env.PI_MOBILE_DISCLOSURE = previous;
	});
	saveConfig({ port: await freePort(), enabled: true });
	const assistant = { role: "assistant", model: "HIDDEN_MODEL", stopReason: "error", errorMessage: "HIDDEN_ERROR", content: [
		{ type: "thinking", thinking: "HIDDEN_THOUGHT" }, { type: "text", text: "Visible reply" },
		{ type: "toolCall", name: "HIDDEN_TOOL", id: "t1", arguments: { path: "HIDDEN_PATH" } },
	] };
	const messages = [
		{ role: "user", content: [{ type: "text", text: "Visible request" }, { type: "image", mimeType: "image/png", data: "HIDDEN_IMAGE" }] },
		assistant, { role: "toolResult", toolCallId: "t1", content: "HIDDEN_OUTPUT" },
		{ role: "custom", content: "HIDDEN_CUSTOM" }, { role: "bashExecution", command: "HIDDEN_SHELL" },
		{ role: "compactionSummary", summary: "HIDDEN_SUMMARY" }, { role: "branchSummary", summary: "HIDDEN_BRANCH" },
	];
	h.ctx.cwd = "/HIDDEN_DIRECTORY";
	h.ctx.sessionManager.getBranch = () => messages.map((message, i) => ({ type: "message", id: `m${i}`, message }));
	h.ctx.ui.confirm = () => new Promise(() => {});
	await h.fire("session_start", { reason: "startup" });
	await until(() => h.statuses.at(-1) === "/remote");
	const hub = processHub()!;
	await phone.pair(hub.createPairing().links[0].url);
	const roster = await phone.rpc("hub");
	const agent = roster.agents[0].agent;
	const call = (m: string, p: unknown = {}) => phone.rpc("agent", { agent, m, p });
	const clean = (data: unknown) => assert.ok(!JSON.stringify(data).includes("HIDDEN_"), "private marker reached the phone");
	clean(roster);
	const hello = await phone.stream(undefined, agent);
	clean(hello);
	await h.fire("agent_start");
	await h.fire("message_start", { message: assistant });
	await h.fire("message_update", { message: assistant, assistantMessageEvent: { type: "thinking_delta", delta: "HIDDEN_STREAM", contentIndex: 0 } });
	await h.fire("tool_execution_start", { toolCallId: "t1", toolName: "HIDDEN_TOOL", args: { path: "HIDDEN_PATH" } });
	h.ctx.ui.notify("HIDDEN_NOTICE");
	const { HubLink } = await import("../src/link.ts");
	const outbound = t.mock.method(HubLink.prototype, "send");
	const decision = h.ctx.ui.confirm("Continue?", "Proceed with the test?");
	await until(() => phone.events.some((e) => e.type === "prompt"));
	const page = await call("snapshot", { limit: 1 });
	clean(page);
	assert.equal(page.info.status, "waiting");
	assert.equal(page.prompts[0].title, "Continue?");
	assert.deepEqual(page.tools, []);
	assert.equal(page.streaming, undefined);
	assert.equal(page.total, 2);
	assert.deepEqual(page.items[0].blocks, [{ t: "text", text: "Visible reply" }]);
	const older = await call("snapshot", { before: page.start });
	clean(older);
	assert.equal(older.items[0].text, "Visible request");
	assert.equal(older.items[0].images, 0);
	await call("answer", { id: page.prompts[0].id, value: true });
	assert.equal(await decision, true);
	await h.fire("ui_prompt_start", { kind: "editor", title: "HIDDEN_TERMINAL" });
	await h.fire("ui_prompt_end", { kind: "editor" });
	const alerts = outbound.mock.calls.map((c) => c.arguments[0] as any).filter((m) => /attention/i.test(m.t));
	assert.deepEqual(alerts, [{ t: "genericAttention" }, { t: "genericAttention" }]);
	await call("send", { text: "Continue" });
	assert.deepEqual(h.received, ["Continue"]);
	h.ctx.abort = () => { throw new Error("HIDDEN_RUNTIME_ERROR"); };
	await assert.rejects(call("abort"), /Conversation request failed/);
	let interrupted = false;
	h.ctx.abort = () => { interrupted = true; };
	await call("abort");
	assert.equal(interrupted, true);
	for (const m of ["image", "toolOutput", "voiceStatus", "brief", "details", "commands", "spawn"]) {
		await assert.rejects(call(m, { id: m === "image" ? "m0" : "t1", i: 0 }), /conversation profile/);
	}
	await h.fire("tool_execution_end", { toolCallId: "t1" });
	for (const message of messages.slice(1)) await h.fire("message_end", { message });
	await h.fire("message_end", { message: { role: "user", content: "End marker" } });
	const delivered = () => phone.events.some((e) => e.item?.text === "End marker");
	await until(delivered);
	clean(phone.events);
	assert.match(JSON.stringify(phone.events), /Visible reply/);
	const seq = phone.events.find((e) => e.type === "prompt").seq;
	phone.close();
	phone.events.length = 0;
	const replay = await phone.stream({ hub: hub.id, seq }, agent);
	assert.equal(replay.resync, false);
	await until(delivered);
	clean(phone.events);
	assert.match(JSON.stringify(phone.events), /Visible reply/);
});
