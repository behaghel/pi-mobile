// Keep the existing process-local keys across extension reloads and session switches.
const HIDDEN = Symbol.for("pi-mobile.hidden");
const FLAG_OFF = Symbol.for("pi-mobile.flag-off");

type Overrides = { [HIDDEN]?: boolean; [FLAG_OFF]?: boolean };

interface SharingOptions {
	state?: Overrides;
	remote(): boolean;
	enabled(): boolean;
	setEnabled(value: boolean): void;
}

/** Machine-wide sharing with process-local overrides. Re-read the switch on every sync. */
export function sharingPolicy({ state = globalThis as Overrides, remote, enabled, setEnabled }: SharingOptions) {
	return {
		shouldShare() {
			return !state[HIDDEN] && (enabled() || (remote() && !state[FLAG_OFF]));
		},
		enable() {
			state[HIDDEN] = false;
			if (!enabled()) setEnabled(true);
		},
		hide() {
			state[FLAG_OFF] = true;
			state[HIDDEN] = true;
		},
		disableMachine() {
			// Neither form of /remote off lets --remote silently re-enable this process.
			state[FLAG_OFF] = true;
			setEnabled(false);
			state[HIDDEN] = false;
		},
	};
}
