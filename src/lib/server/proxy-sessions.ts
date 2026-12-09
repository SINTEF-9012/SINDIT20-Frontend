// Every sign-in through the proxy gets its own id (the `session_id` cookie) and keeps its
// tokens in cookies of its own (`api_token_<id>`, `refresh_token_<id>`). A token refresh
// finishes in the response to the request that needed it, and the browser stores that
// response's cookies whenever it arrives, even after the user signed out and someone signed in
// again (FE-11). So:
// - a refresh of an earlier sign-in can only write that sign-in's token cookies, never the
//   current one's (also a refresh answer still on its way, or from another proxy process);
// - a refresh does not store its tokens, and its request gets no answer, if its sign-in has
//   ended in the meantime (sign-out, or another sign-in in the same browser): the proxy
//   tracks the sign-ins that have requests in progress here and notes when one ends.
// One refresh at a time per sign-in: see ./proxy-refresh.
//
// The registry lives in this server process, like the write registry in ./proxy-writes. It
// holds only sign-ins with requests in progress.

type SignIn = { requests: number; ended: boolean };

const signIns = new Map<string, SignIn>();

/** Notes a request of sign-in `id` (none for a session from before sign-in ids); returns the function that ends it. */
export function requestStarted(id: string | undefined): () => void {
	if (!id) return () => {};
	let signIn = signIns.get(id);
	if (!signIn) {
		signIn = { requests: 0, ended: false };
		signIns.set(id, signIn);
	}
	const tracked = signIn;
	tracked.requests += 1;
	let done = false;
	return () => {
		if (done) return;
		done = true;
		tracked.requests -= 1;
		if (tracked.requests === 0 && signIns.get(id) === tracked) signIns.delete(id);
	};
}

/** Sign-in `id` has ended: refreshes of its requests still in progress must not set tokens. */
export function endSignIn(id: string | undefined): void {
	// Nothing is stored for a sign-in without requests in progress (the id comes from a cookie)
	const signIn = id ? signIns.get(id) : undefined;
	if (signIn) signIn.ended = true;
}

/** Whether sign-in `id` has ended while this process handled requests of it. */
export function hasEnded(id: string | undefined): boolean {
	return id ? signIns.get(id)?.ended === true : false;
}

/** Number of sign-ins remembered (for tests). */
export function rememberedSignIns(): number {
	return signIns.size;
}
