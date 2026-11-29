// Whether spaces get a companion pane. A work dir's rail runs without one for
// now: the TUI turns it off when it starts for a work dir, and passes that on
// in LASAGNA_NO_COMPANION to everything it starts (idow, the agent and
// companion sessions, and so the CLI an agent runs). The companion code all
// stays; this only decides whether it is used.

export const NO_COMPANION_ENV = 'LASAGNA_NO_COMPANION';

let turnedOff = false;

/** Turn the companion off for this process and the ones it starts. */
export function turnCompanionOff(): void {
	turnedOff = true;
	process.env[NO_COMPANION_ENV] = '1';
}

export function companionEnabled(
	env: NodeJS.ProcessEnv = process.env,
): boolean {
	return !turnedOff && env[NO_COMPANION_ENV] !== '1';
}

/** What the CLI says when a companion verb is used where there is none. */
export const COMPANION_OFF_MESSAGE =
	"A work dir's spaces have no companion pane for now.";
