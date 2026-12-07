// The backend keeps one active workspace per user, and a workspace switch changes it for every
// request of that user that follows. A write the proxy is still handling (including its retry
// after a token renewal) must not end up in the workspace the user switches to, even when the
// page's connection to the proxy broke and the page no longer waits for it (FE-05). So the
// proxy holds a user's switch until the writes it is handling for that user have finished.

const inFlight = new Map<string, Set<Promise<unknown>>>();

/** Runs `write` for `user`, so that a switch of that user waits for it. */
export async function trackWrite<T>(user: string, write: () => Promise<T>): Promise<T> {
	const running = write();
	let writes = inFlight.get(user);
	if (!writes) {
		writes = new Set();
		inFlight.set(user, writes);
	}
	writes.add(running);
	try {
		return await running;
	} finally {
		writes.delete(running);
		if (writes.size === 0 && inFlight.get(user) === writes) inFlight.delete(user);
	}
}

/** Resolves once no write of `user` is being handled (also writes that start meanwhile). */
export async function writesDone(user: string): Promise<void> {
	for (;;) {
		const writes = inFlight.get(user);
		if (!writes || writes.size === 0) return;
		await Promise.allSettled([...writes]);
	}
}
