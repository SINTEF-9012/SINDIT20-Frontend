// Every sign-in through the proxy gets its own id (the `session_id` cookie), and the token
// cookie names the sign-in it was issued for (`api_token_session`). A token renewal finishes
// in the response to the request that needed it, and the browser stores that response's
// cookies whenever it arrives, even after the user signed out and someone signed in again
// (FE-11). So:
// - a renewal does not set its token if its sign-in has ended in the meantime (sign-out, or
//   another sign-in in the same browser): the proxy tracks the sign-ins that have requests in
//   progress and notes when one ends;
// - a token cookie of another sign-in than the request's is not used (it renews for the
//   current one instead), which also covers a renewal answer still on its way when the
//   sign-in ended, and a renewal handled by another proxy process.
//
// The registry lives in this server process, like the write registry in ./proxy-writes.

type SignIn = { requests: number; ended: boolean; forget?: ReturnType<typeof setTimeout> };

const signIns = new Map<string, SignIn>();

// How long an ended sign-in is remembered after its last request here: a request sent
// before the sign-out can reach the proxy after it.
const ENDED_KEPT_MS = 120_000;

function release(id: string, signIn: SignIn) {
	if (signIn.requests > 0 || signIn.forget) return;
	if (!signIn.ended) {
		signIns.delete(id);
		return;
	}
	signIn.forget = setTimeout(() => {
		if (signIns.get(id) === signIn && signIn.requests === 0) signIns.delete(id);
		else signIn.forget = undefined;
	}, ENDED_KEPT_MS);
	signIn.forget.unref?.();
}

function signInOf(id: string): SignIn {
	let signIn = signIns.get(id);
	if (!signIn) {
		signIn = { requests: 0, ended: false };
		signIns.set(id, signIn);
	}
	return signIn;
}

/** Notes a request of sign-in `id` (none for a session from before sign-in ids); returns the function that ends it. */
export function requestStarted(id: string | undefined): () => void {
	if (!id) return () => {};
	const signIn = signInOf(id);
	signIn.requests += 1;
	let done = false;
	return () => {
		if (done) return;
		done = true;
		signIn.requests -= 1;
		release(id, signIn);
	};
}

/** Sign-in `id` has ended: renewals of its requests still in progress must not set a token. */
export function endSignIn(id: string | undefined): void {
	if (!id) return;
	const signIn = signInOf(id);
	signIn.ended = true;
	release(id, signIn);
}

/** Whether sign-in `id` has ended while this process handled requests of it. */
export function hasEnded(id: string | undefined): boolean {
	return id ? signIns.get(id)?.ended === true : false;
}

/** Number of sign-ins remembered (for tests). */
export function rememberedSignIns(): number {
	return signIns.size;
}
