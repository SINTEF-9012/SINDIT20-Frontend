// One refresh at a time per sign-in (X-03, decision 13). The backend spends a refresh token
// when it answers a refresh, and ends the whole sign-in when a spent token is sent again. A
// sign-in's requests share one refresh token cookie, so the proxy must never send it twice:
// - requests of a sign-in that need new tokens while a refresh of their refresh token runs
//   wait for it and use its result;
// - a request that still carries a refresh token this process has spent for the sign-in (the
//   browser sent it before the refresh's answer and its cookies arrived, or never got that
//   answer) uses the newest pair this process has for the sign-in instead, and refreshes with
//   that pair's refresh token when it needs to.
// Only the sign-in's own tokens share a refresh: a request of the same sign-in id with a refresh
// token this process does not know as one of the sign-in's gets nothing of it, and its refresh
// changes nothing here.
//
// The state lives in this server process, like the registries in ./proxy-sessions and
// ./proxy-writes: the guarantee holds when one proxy process serves a sign-in (as the Docker
// image runs it, `node build`). Per sign-in it keeps the SHA-256 digests of the refresh tokens
// it spent, each until that token would have expired, and the newest pair (needed to answer
// late requests) until its refresh token expires; a sign-in that ends is forgotten at once.

import { createHash } from 'node:crypto';

export type TokenPair = {
	access: string;
	/** None if the backend could not issue one. */
	refresh?: string;
	/** Lifetimes in seconds from `receivedAt` (ms), if the backend gave them. */
	accessLifetime?: number;
	refreshLifetime?: number;
	receivedAt: number;
};

export type RefreshResult =
	| { kind: 'pair'; pair: TokenPair }
	/** The backend refused the refresh token: the sign-in is over. */
	| { kind: 'rejected' }
	/** No answer to use (backend unavailable, slow or failing); the sign-in goes on. */
	| { kind: 'failed'; error: unknown };

type SignInTokens = {
	running: { digest: string; result: Promise<RefreshResult> } | null;
	latest: { pair: TokenPair; digest?: string; until: number } | null;
	/** Digests of spent refresh tokens, each with the time (ms) it would have expired by. */
	spent: Map<string, number>;
	/** Digest of a refresh token the backend refused, until the time (ms) it is forgotten. */
	rejected: { digest: string; until: number } | null;
};

// A refresh token without a lifetime is taken to live as long as the backend's in-memory one
const DEFAULT_LIFETIME_S = 8 * 60 * 60;
// A refused token is remembered briefly, so its late requests do not send it again
const REJECTED_REMEMBER_MS = 10 * 60 * 1000;
// Sign-ins whose state has expired are looked for at most this often
const SWEEP_INTERVAL_MS = 60 * 1000;

const signIns = new Map<string, SignInTokens>();
let lastSweep = 0;

const digest = (token: string) => createHash('sha256').update(token).digest('base64url');

// Drops what has expired from a sign-in's state; true if nothing is left
function prune(tokens: SignInTokens, now: number) {
	for (const [spent, until] of tokens.spent) if (until <= now) tokens.spent.delete(spent);
	if (tokens.latest && tokens.latest.until <= now) tokens.latest = null;
	if (tokens.rejected && tokens.rejected.until <= now) tokens.rejected = null;
	return !tokens.running && !tokens.latest && !tokens.rejected && tokens.spent.size === 0;
}

// The state of sign-in `id`, without what has expired; now and then also forgets other
// sign-ins whose state has expired
function stateOf(id: string): SignInTokens | undefined {
	const now = Date.now();
	if (now - lastSweep >= SWEEP_INTERVAL_MS) {
		lastSweep = now;
		for (const [other, tokens] of signIns) if (prune(tokens, now)) signIns.delete(other);
	}
	const tokens = signIns.get(id);
	if (tokens && prune(tokens, now)) {
		signIns.delete(id);
		return undefined;
	}
	return tokens;
}

const lifetimeMs = (seconds: number | undefined) => (seconds ?? DEFAULT_LIFETIME_S) * 1000;

/**
 * The newest pair of sign-in `id` if `refresh` is a token this process has spent for it: a
 * request still carrying it uses that pair instead.
 */
export function newerPair(id: string, refresh: string): TokenPair | undefined {
	const tokens = stateOf(id);
	if (!tokens?.latest || !tokens.spent.has(digest(refresh))) return undefined;
	return tokens.latest.pair;
}

/**
 * New tokens for sign-in `id`, whose request was refused with access token `usedAccess` (none
 * if the request had no access token) and carried `refresh`. Waits for a running refresh of
 * that token; answers a newer pair the request has not tried yet without refreshing;
 * otherwise refreshes once with `send`, never with a token already spent here.
 */
export async function refreshOnce(
	id: string,
	refresh: string,
	usedAccess: string | undefined,
	send: (refreshToken: string) => Promise<RefreshResult>
): Promise<RefreshResult> {
	let tokens = stateOf(id);
	const presented = digest(refresh);
	const spent = tokens?.spent.has(presented) ?? false;
	const current = tokens?.latest?.digest === presented;
	// A token this process has not seen for this sign-in is not one of its tokens: it shares
	// nothing with them and changes nothing of their state
	if (tokens && !spent && !current && tokens.running?.digest !== presented) {
		if (tokens.running || tokens.latest || tokens.rejected) return send(refresh);
	}
	if (tokens?.running && (spent || tokens.running.digest === presented || current)) {
		return tokens.running.result;
	}
	// A refused token, or a spent one whose sign-in has no newer pair (refused, or expired)
	if (tokens?.rejected?.digest === presented || (spent && !tokens?.latest)) {
		return { kind: 'rejected' };
	}
	let token = refresh;
	let spending = presented;
	if (tokens?.latest && spent) {
		// The request carried a rotated token: the newest pair replaces it
		if (tokens.latest.pair.access !== usedAccess) return { kind: 'pair', pair: tokens.latest.pair };
		// The newest pair's access token was refused too: refresh with its refresh token
		if (!tokens.latest.pair.refresh || !tokens.latest.digest) return { kind: 'rejected' };
		token = tokens.latest.pair.refresh;
		spending = tokens.latest.digest;
	}
	if (!tokens) {
		tokens = { running: null, latest: null, spent: new Map(), rejected: null };
		signIns.set(id, tokens);
	}
	const state = tokens;
	const result = send(token)
		.catch((error): RefreshResult => ({ kind: 'failed', error }))
		.then((outcome) => {
			state.running = null;
			const now = Date.now();
			if (outcome.kind === 'pair') {
				const { pair } = outcome;
				const until = now + lifetimeMs(pair.refreshLifetime);
				// The spent token lived at most as long as the new one will
				state.spent.set(spending, until);
				state.latest = { pair, digest: pair.refresh && digest(pair.refresh), until };
				state.rejected = null;
			} else if (outcome.kind === 'rejected') {
				state.rejected = { digest: spending, until: now + REJECTED_REMEMBER_MS };
				state.latest = null;
			}
			// Failed: not spent (the backend leaves it on a 503); the next request tries again
			return outcome;
		});
	state.running = { digest: spending, result };
	return result;
}

/** Sign-in `id` has ended: its tokens are not used any more. */
export function forgetSignInTokens(id: string | undefined): void {
	if (id) signIns.delete(id);
}

/** Number of sign-ins with refresh state, after forgetting what has expired (for tests). */
export function rememberedRefreshes(): number {
	lastSweep = 0;
	stateOf('');
	return signIns.size;
}
