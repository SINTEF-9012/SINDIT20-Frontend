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
// changes nothing here. Requests with the same refresh token always share its refresh.
//
// The state lives in this server process, like the registries in ./proxy-sessions and
// ./proxy-writes: the guarantee holds when one proxy process serves a sign-in (as the Docker
// image runs it, `node build`). Per sign-in it keeps the SHA-256 digests of the refresh tokens
// it spent, each with that token's own expiry if it saw that token issued, the newest pair (needed to answer late
// requests) and the user it signed in as, from the sign-in until the newest refresh token
// expires; a sign-in that ends is forgotten at once.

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
	| { kind: 'failed'; error: unknown }
	/** A rotated token past its own expiry: this request is refused, the sign-in goes on. */
	| { kind: 'stale' };

type SignInTokens = {
	/** The user the sign-in's access token named when the proxy signed it in or refreshed. */
	user?: string;
	/** Digest of the refresh token this sign-in is spending now. */
	running: string | null;
	/**
	 * The newest pair, its refresh token's digest, when that token expires (ms), and whether the
	 * backend has not yet answered a request sent with its access token although the pair was
	 * issued without sending the request it was refreshed for (see `issuedUnsent`).
	 */
	latest: { pair: TokenPair; digest?: string; until: number; unanswered?: boolean } | null;
	/**
	 * Digests of spent refresh tokens, each with the time (ms) that token itself expires, or
	 * null if this process did not see it issued (only kept so it is never sent again).
	 */
	spent: Map<string, number | null>;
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
// Refreshes in progress by the digest of the refresh token they spend: a token is never sent
// twice at once, whichever request sends it
const refreshing = new Map<string, Promise<RefreshResult>>();
let lastSweep = 0;

const digest = (token: string) => createHash('sha256').update(token).digest('base64url');

const expiryOf = (pair: TokenPair) =>
	pair.receivedAt +
	(pair.refresh ? (pair.refreshLifetime ?? DEFAULT_LIFETIME_S) : (pair.accessLifetime ?? 0)) * 1000;

const latestOf = (pair: TokenPair) => ({
	pair,
	digest: pair.refresh && digest(pair.refresh),
	until: expiryOf(pair)
});

// Drops what has expired from a sign-in's state; true if the sign-in can be forgotten. Spent
// digests stay as long as the sign-in is remembered (none of them is ever sent again).
function prune(tokens: SignInTokens, now: number) {
	if (tokens.latest && tokens.latest.until <= now) tokens.latest = null;
	if (tokens.rejected && tokens.rejected.until <= now) tokens.rejected = null;
	return !tokens.running && !tokens.latest && !tokens.rejected;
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

/** Sign-in `id` has started with `pair` for `user`: its tokens and user are known from here on. */
export function signedIn(id: string, pair: TokenPair, user: string): void {
	signIns.set(id, {
		user,
		running: null,
		latest: latestOf(pair),
		spent: new Map(),
		rejected: null
	});
}

/** Notes the user of sign-in `id` (read from a refreshed token) if it is not known yet. */
export function noteUser(id: string, user: string): void {
	const tokens = stateOf(id);
	if (tokens && !tokens.user) tokens.user = user;
}

/** The user sign-in `id` was signed in as, if this process knows it. */
export function userOfSignIn(id: string): string | undefined {
	return stateOf(id)?.user;
}

/**
 * The newest pair of sign-in `id` if `refresh` is a token this process has spent for it and
 * that token has not expired (by the expiry recorded when it was issued here): a request
 * still carrying it uses that pair instead.
 */
export function newerPair(id: string, refresh: string): TokenPair | undefined {
	const tokens = stateOf(id);
	const expires = tokens?.spent.get(digest(refresh));
	if (!tokens?.latest || expires == null || expires <= Date.now()) return undefined;
	return tokens.latest.pair;
}

/**
 * The newest refresh token of sign-in `id` if `refresh` is a token this process has spent for
 * it, whatever that token's expiry: only for ending the sign-in at the backend, it never goes
 * to the browser (a spent token is never sent, and the newest one may still be live).
 */
export function successorToRevoke(id: string, refresh: string): string | undefined {
	const tokens = stateOf(id);
	if (!tokens?.latest?.pair.refresh || !tokens.spent.has(digest(refresh))) return undefined;
	return tokens.latest.pair.refresh;
}

/**
 * `pair`, the newest of sign-in `id`, was issued without sending the request it was refreshed
 * for: the first answer to its access token is that token's first use at the backend.
 */
export function issuedUnsent(id: string, pair: TokenPair): void {
	const latest = stateOf(id)?.latest;
	if (latest?.pair === pair) latest.unanswered = true;
}

/**
 * Whether `access` is the access token of sign-in `id`'s newest pair, issued without sending
 * its request, within its known lifetime, and no request with it has been answered yet: the
 * token service has just issued it, so a 401 to it means the backend cannot check tokens
 * right now, not that it expired (as for the retry after an ordinary refresh).
 */
export function isUnanswered(id: string, access: string): boolean {
	const latest = stateOf(id)?.latest;
	if (!latest?.unanswered || latest.pair.access !== access) return false;
	// Past its known lifetime a 401 just means the token expired: refresh as usual
	const { accessLifetime, receivedAt } = latest.pair;
	return accessLifetime === undefined || receivedAt + accessLifetime * 1000 > Date.now();
}

/** The backend has answered a request of sign-in `id` sent with `access`. */
export function answered(id: string, access: string): void {
	const latest = stateOf(id)?.latest;
	if (latest?.pair.access === access) latest.unanswered = false;
}

// Sends `token` for new tokens, the only request doing so until it is answered
function spend(
	key: string,
	token: string,
	send: (refreshToken: string) => Promise<RefreshResult>,
	settled: (outcome: RefreshResult) => void = () => {}
) {
	const result = send(token)
		.catch((error): RefreshResult => ({ kind: 'failed', error }))
		.then((outcome) => {
			refreshing.delete(key);
			settled(outcome);
			return outcome;
		});
	refreshing.set(key, result);
	return result;
}

/**
 * New tokens for sign-in `id`, whose request was refused with access token `usedAccess` (none
 * if the request had no access token) and carried `refresh`. Waits for a running refresh of
 * that token or of the sign-in; answers a newer pair the request has not tried yet without
 * refreshing; otherwise refreshes once with `send`, never with a token already spent here.
 */
export async function refreshOnce(
	id: string,
	refresh: string,
	usedAccess: string | undefined,
	send: (refreshToken: string) => Promise<RefreshResult>
): Promise<RefreshResult> {
	const now = Date.now();
	const tokens = stateOf(id);
	const presented = digest(refresh);
	// Requests with the same refresh token share its refresh
	const inFlight = refreshing.get(presented);
	if (inFlight) return inFlight;
	if (tokens?.rejected?.digest === presented) return { kind: 'rejected' };
	const spentExpires = tokens?.spent.get(presented);
	const current = tokens?.latest?.digest === presented;
	// A token this process does not know as one of the sign-in's: it gets nothing of the
	// sign-in's tokens, and its refresh changes nothing of their state
	if (tokens && spentExpires === undefined && !current) return spend(presented, refresh, send);
	let token = refresh;
	let spending = presented;
	if (tokens && spentExpires !== undefined) {
		// A spent token is never sent again. Without a newer pair the sign-in is over; after
		// its own expiry, or without a known one (not seen issued here, e.g. issued before a
		// restart of the proxy), it gets nothing, but the sign-in (whose newer cookies the
		// browser may hold by now) goes on
		if (!tokens.latest) return { kind: 'rejected' };
		if (spentExpires === null || spentExpires <= now) return { kind: 'stale' };
		// The sign-in is refreshing its newest token: use that refresh's result
		const running = tokens.running && refreshing.get(tokens.running);
		if (running) return running;
		// The newest pair replaces the rotated token
		if (tokens.latest.pair.access !== usedAccess) return { kind: 'pair', pair: tokens.latest.pair };
		// The newest pair's access token was refused too: refresh with its refresh token
		if (!tokens.latest.pair.refresh || !tokens.latest.digest) return { kind: 'rejected' };
		token = tokens.latest.pair.refresh;
		spending = tokens.latest.digest;
	}
	const state: SignInTokens = tokens ?? {
		running: null,
		latest: null,
		spent: new Map(),
		rejected: null
	};
	if (!tokens) signIns.set(id, state);
	// When the spent token expires, as recorded when it was issued; none if not seen issued
	// here: its digest is then kept only so it is never sent again
	const spentUntil = state.latest?.digest === spending ? state.latest.until : null;
	state.running = spending;
	return spend(spending, token, send, (outcome) => {
		state.running = null;
		if (outcome.kind === 'pair') {
			const latest = latestOf(outcome.pair);
			state.spent.set(spending, spentUntil === null ? null : Math.min(spentUntil, latest.until));
			state.latest = latest;
			state.rejected = null;
		} else if (outcome.kind === 'rejected') {
			state.rejected = { digest: spending, until: Date.now() + REJECTED_REMEMBER_MS };
			state.latest = null;
		}
		// Failed: not spent (the backend leaves it on a 503); the next request tries again
	});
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
