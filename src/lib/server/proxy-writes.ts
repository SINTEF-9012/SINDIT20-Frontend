// The backend keeps one active workspace per user, and a workspace switch changes it for every
// request of that user that follows (FE-05). The proxy orders a user's requests around a
// switch, so the workspace a request reaches is the one the page saw when it sent it:
// - a switch waits until the writes the proxy is handling for that user have finished
//   (including their retry after a token renewal), also when the page's connection to the
//   proxy broke and the page no longer waits for them;
// - a read of that user waits until a switch in progress has finished, so a lookup of the
//   active workspace sees its outcome;
// - a write of that user that arrives while a switch is in progress (e.g. from another tab
//   still showing the previous workspace) is refused: it was meant for a workspace that is
//   being left, and would otherwise land in the new one.
// A write is registered when it arrives, before its body is read.
//
// The registry lives in this server process: the guarantee holds when one proxy process
// serves a user (as the Docker image runs it, `node build`).

type Gate = {
	writes: number;
	whenNoWrites: Array<() => void>;
	switching: Promise<void> | null;
};

const gates = new Map<string, Gate>();

// Switches started so far, and the number of the last one of each user (one entry per user
// who has switched in this process): a write whose user is only known after it waited can
// tell whether a switch of that user started meanwhile
let switchCount = 0;
const lastSwitch = new Map<string, number>();

/** A mark of now, to pass to `switchedSince` later. */
export const switchMark = (): number => switchCount;

/** Whether a switch of `user` started after `mark` (from `switchMark`). */
export const switchedSince = (user: string, mark: number): boolean =>
	(lastSwitch.get(user) ?? 0) > mark;

function gateOf(user: string): Gate {
	let gate = gates.get(user);
	if (!gate) {
		gate = { writes: 0, whenNoWrites: [], switching: null };
		gates.set(user, gate);
	}
	return gate;
}

function forget(user: string, gate: Gate) {
	if (gate.writes === 0 && !gate.switching && gate.whenNoWrites.length === 0) {
		if (gates.get(user) === gate) gates.delete(user);
	}
}

/** Resolves once no switch of `user` is in progress. */
export async function afterSwitch(user: string): Promise<void> {
	for (;;) {
		const switching = gates.get(user)?.switching;
		if (!switching) return;
		await switching;
	}
}

/** A write that arrived while a switch of its user was in progress. */
export class SwitchInProgress extends Error {
	constructor() {
		super('A workspace switch is in progress');
	}
}

/**
 * Registers a write of `user` (checked and registered in one step); returns the function
 * that ends it.
 * @throws {SwitchInProgress} If a switch of that user is in progress
 */
export function startWrite(user: string): () => void {
	const gate = gateOf(user);
	if (gate.switching) throw new SwitchInProgress();
	gate.writes++;
	let ended = false;
	return () => {
		if (ended) return;
		ended = true;
		gate.writes--;
		if (gate.writes === 0) {
			const waiting = gate.whenNoWrites;
			gate.whenNoWrites = [];
			for (const resolve of waiting) resolve();
		}
		forget(user, gate);
	};
}

/** Runs a write of `user` (see `startWrite`). */
export async function runWrite<T>(user: string, write: () => Promise<T>): Promise<T> {
	const end = startWrite(user);
	try {
		return await write();
	} finally {
		end();
	}
}

/**
 * Runs a switch of `user`: after a switch of that user in progress, and once the user's
 * writes have finished; the user's reads wait for it, and writes arriving meanwhile are
 * refused.
 */
export async function runSwitch<T>(user: string, doSwitch: () => Promise<T>): Promise<T> {
	// No await between the last check and taking the gate: one switch at a time
	let gate = gateOf(user);
	while (gate.switching) {
		await gate.switching;
		gate = gateOf(user);
	}
	let finished!: () => void;
	gate.switching = new Promise((resolve) => (finished = resolve));
	lastSwitch.set(user, ++switchCount);
	try {
		if (gate.writes > 0) {
			await new Promise<void>((resolve) => gate.whenNoWrites.push(resolve));
		}
		return await doSwitch();
	} finally {
		gate.switching = null;
		finished();
		forget(user, gate);
	}
}
