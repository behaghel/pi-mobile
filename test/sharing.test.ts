import assert from "node:assert/strict";
import { test } from "node:test";
import { sharingPolicy } from "../src/sharing.ts";

// Each process has its own overrides but reads the same machine switch.
function machine() {
	let enabled = false;
	const writes: boolean[] = [];
	const host = (remote = false, state = {}) => sharingPolicy({
		state,
		remote: () => remote,
		enabled: () => enabled,
		setEnabled(value) {
			enabled = value;
			writes.push(value);
		},
	});
	return { host, writes };
}

test("--remote is local; hiding survives reload and another process enabling the machine", () => {
	const { host, writes } = machine();
	const state = {};
	const a = host(true, state);
	const b = host();
	assert.equal(a.shouldShare(), true);
	assert.equal(b.shouldShare(), false);
	a.hide();
	assert.deepEqual(writes, []);
	b.enable();
	const reloaded = host(true, state);
	assert.equal(reloaded.shouldShare(), false);
	assert.equal(b.shouldShare(), true);
	reloaded.enable();
	assert.equal(reloaded.shouldShare(), true);
	assert.deepEqual(writes, [true], "unhiding does not rewrite an enabled switch");
	b.disableMachine();
	assert.equal(reloaded.shouldShare(), false, "the original launch flag stays suppressed");
});

test("machine off suppresses the local launch flag but follows the next machine opt-in", () => {
	const { host, writes } = machine();
	const a = host(true);
	a.disableMachine();
	assert.equal(a.shouldShare(), false);
	host().enable();
	assert.equal(a.shouldShare(), true);
	assert.deepEqual(writes, [false, true]);
});
