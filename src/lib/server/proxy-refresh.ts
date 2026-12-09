// One refresh at a time per sign-in (X-03, decision 13). The backend spends a refresh token
// when it answers a refresh, and ends the whole sign-in when a spent token is sent again. A
// sign-in's requests share one refresh token cookie, so the proxy must never send it twice:
// - requests of a sign-in that need new tokens while a refresh runs wait for it and use its
//   result;
// - a request that still carries a refresh token this process has spent for the sign-in (the
//   browser sent it before the refresh's answer and its cookies arrived, or never got that
//   answer) uses the newest pair this process has for the sign-in instead, and refreshes with
//   that pair's refresh token when it needs to.
//
// The state lives in this server process, like the registries in ./proxy-sessions and
// ./proxy-writes: the guarantee holds when one proxy process serves a sign-in (as the Docker
// image runs it, `node build`). Per sign-in it keeps the SHA-256 digests of the refresh tokens
// it spent, and the newest pair (needed to answer late requests), for as long as that pair's
// refresh token lives (at most a day); a sign-in that ends is forgotten at once.

import { createHash } from 'node:crypto';

export type TokenPair = {
	access: string;
	/** None if the backend could not issue one. */
	refresh?: string;
	/** Lifetimes in seconds, if the backend gave them. */
	accessLifetime?: number;
	refreshLifetime?: number;
};

export type RefreshResult =
	| { kind: 'pair'; pair: TokenPair }
	/** The backend refused the refresh token: the sign-in is over. */
	| { kind: 'rejected' }
	/** No answer to use (backend unavailable, slow or failing); the sign-in goes on. */
	| { kind: 'failed'; error: unknown };

type SignInTokens = {
	running: Promise<RefreshResult> | null;
	latest: TokenPair | null;
	spent: Set<string>;
	rejected: boolean;
	/** Forgotten after this time (ms), unless a refresh runs. */
	until: number;
};

// Without a refresh token lifetime, remembered as long as the backend's in-memory refresh
// token lives; never longer than a day
const DEFAULT_REMEMBER_S = 8 * 60 * 60;
const MAX_REMEMBER_S = 24 * 60 * 60;
// A refused sign-in is remembered briefly, so its late requests do not send the token again
const REJECTED_REMEMBER_S = 10 * 60;

const signIns = new Map<string, SignInTokens>();

const digest = (token: string) => createHash('sha256').update(token).digest('base64url');

function forgetExpired(now: number) {
	for (const [id, tokens] of signIns) {
		if (!tokens.running && tokens.until <= now) signIns.delete(id);
	}
}

function rememberFor(seconds: number | undefined) {
	return Date.now() + Math.min(seconds ?? DEFAULT_REMEMBER_S, MAX_REMEMBER_S) * 1000;
}

/**
 * The newest pair of sign-in `id` if `refresh` is a token this process has spent for it: a
 * request still carrying it uses that pair instead.
 */
export function newerPair(id: string, refresh: string): TokenPair | undefined {
	forgetExpired(Date.now());
	const tokens = signIns.get(id);
	if (!tokens?.latest || !tokens.spent.has(digest(refresh))) return undefined;
	return tokens.latest;
}

/**
 * New tokens for sign-in `id`, whose request was refused with access token `usedAccess` (none
 * if the request had no access token) and carried `refresh`. Waits for a refresh of the
 * sign-in that is running; answers a newer pair the request has not tried yet without
 * refreshing; otherwise refreshes once with `send`, never with a token already spent here.
 */
export async function refreshOnce(
	id: string,
	refresh: string,
	usedAccess: string | undefined,
	send: (refreshToken: string) => Promise<RefreshResult>
): Promise<RefreshResult> {
	forgetExpired(Date.now());
	let tokens = signIns.get(id);
	if (tokens?.running) return tokens.running;
	if (tokens?.rejected) return { kind: 'rejected' };
	let token = refresh;
	if (tokens?.latest && tokens.spent.has(digest(refresh))) {
		// The request carried a rotated token: the newest pair replaces it
		if (tokens.latest.access !== usedAccess) return { kind: 'pair', pair: tokens.latest };
		// The newest pair's access token was refused too: refresh with its refresh token
		if (!tokens.latest.refresh) return { kind: 'rejected' };
		token = tokens.latest.refresh;
	}
	if (!tokens) {
		tokens = { running: null, latest: null, spent: new Set(), rejected: false, until: 0 };
		signIns.set(id, tokens);
	}
	const state = tokens;
	const spending = digest(token);
	const running = send(token)
		.catch((error): RefreshResult => ({ kind: 'failed', error }))
		.then((result) => {
			state.running = null;
			if (result.kind === 'pair') {
				state.spent.add(spending);
				state.latest = result.pair;
				state.until = rememberFor(result.pair.refreshLifetime);
			} else if (result.kind === 'rejected') {
				state.rejected = true;
				state.latest = null;
				state.until = Date.now() + REJECTED_REMEMBER_S * 1000;
			} else {
				// Not spent (the backend leaves it on a 503); try again with the next request
				state.until = Math.max(state.until, Date.now());
			}
			return result;
		});
	state.running = running;
	return running;
}

/** Sign-in `id` has ended: its tokens are not used any more. */
export function forgetSignInTokens(id: string | undefined): void {
	if (id) signIns.delete(id);
}

/** Number of sign-ins with refresh state (for tests). */
export function rememberedRefreshes(): number {
	forgetExpired(Date.now());
	return signIns.size;
}
