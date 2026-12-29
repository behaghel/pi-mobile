// Keep the existing process-local keys across extension reloads and session switches.
const HIDDEN = Symbol.for("pi-mobile.hidden");
const FLAG_OFF = Symbol.for("pi-mobile.flag-off");

type Overrides = { [HIDDEN]?: boolean; [FLAG_OFF]?: boolean };

interface SharingOptions {
	mode?: string;
	state?: Overrides;
	remote(): boolean;
	enabled(): boolean;
	setEnabled(value: boolean): void;
}

/** Explicit grants live only until the current Pi conversation is detached. */
export function sharingPolicy({ mode, state = globalThis as Overrides, remote, enabled, setEnabled }: SharingOptions) {
	// Unset preserves the machine switch. Unknown overrides fail closed to explicit opt-in.
	const explicit = mode !== undefined && mode !== "machine";
	let shared = false;
	return {
		explicit,
		shouldShare() {
			if (explicit) return shared;
			return !state[HIDDEN] && (enabled() || (remote() && !state[FLAG_OFF]));
		},
		detach() {
			shared = false;
		},
		enable() {
			if (explicit) {
				shared = true;
				return;
			}
			state[HIDDEN] = false;
			if (!enabled()) setEnabled(true);
		},
		hide() {
			if (explicit) {
				shared = false;
				return;
			}
			state[FLAG_OFF] = true;
			state[HIDDEN] = true;
		},
		disableMachine() {
			if (explicit) throw new Error("Explicit sharing cannot change the machine switch");
			// Neither form of /remote off lets --remote silently re-enable this process.
			state[FLAG_OFF] = true;
			setEnabled(false);
			state[HIDDEN] = false;
		},
	};
}
