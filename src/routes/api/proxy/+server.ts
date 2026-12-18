// This file implements a universal server-side proxy endpoint for the frontend.
// It handles sign-in, token refresh and sign-out, and proxies all backend API requests.
// A sign-in keeps only its access token and refresh token, in secure HTTP-only cookies; the
// password is used once, at sign-in (X-03, decision 13; docs/auth-refresh-tokens.md).
// All frontend API calls should go through this endpoint for secure, centralized authentication and backend access.

import { json, type Cookies } from '@sveltejs/kit';
import { env as envPublic } from '$env/dynamic/public';
import { resolveProxyTarget, type ProxyTarget } from '$lib/server/proxy-endpoint';
import { WORKSPACE_HEADER_MAX } from '$lib/tab-workspace';
import { afterSwitch, runSwitch, runWrite, SwitchInProgress } from '$lib/server/proxy-writes';
import { endSignIn, hasEnded, requestStarted } from '$lib/server/proxy-sessions';
import {
	answered,
	forgetSignInTokens,
	isUnanswered,
	issuedUnsent,
	newerPair,
	refreshOnce,
	noteUser,
	signedIn,
	successorToRevoke,
	userOfSignIn,
	type RefreshResult,
	type TokenPair
} from '$lib/server/proxy-refresh';
import {
	PROXY_FAILURE_MESSAGES,
	SESSION_RENEWED_MESSAGE,
	SIGN_IN_CHANGED_HEADER,
	SIGN_IN_ENDED_HEADER,
	SIGN_IN_HEADER,
	TOKENS_RENEWED_HEADER,
	WORKSPACE_REFUSED_HEADER
} from '$lib/errors';
import { randomUUID } from 'node:crypto';

// Workspaces - SINDIT API endpoints
const API_BASE_URL = envPublic.PUBLIC_SINDIT_BACKEND_API;

// Upstream time limits, covering the response headers and body (FE-09). A request that
// takes longer gets 504; the page sees an error instead of a request that never ends.
const BACKEND_TIMEOUT_MS = 60_000;
const TOKEN_TIMEOUT_MS = 15_000;
const HEALTH_TIMEOUT_MS = 5_000;
const HEALTH_HEADERS = { 'Cache-Control': 'no-store' };
// Time limit for a request body to arrive: a write holds a switch of its user until it has
// finished, so an upload that stalls must not hold it longer than this
const BODY_TIMEOUT_MS = 15_000;

const COOKIE_OPTIONS = { httpOnly: true, secure: true, sameSite: 'strict', path: '/' } as const;

const SIGN_IN_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// The workspace a request names (X-06): the page's `X-Workspace` header, the one request header
// the proxy forwards. A workspace URI or name, percent-encoded where it is not printable ASCII
// ($lib/tab-workspace); anything else is refused (400) rather than forwarded.
function workspaceOf(request: Request): { value?: string } | { invalid: true } {
	const value = request.headers.get('x-workspace');
	if (value === null) return {};
	const valid =
		value.length <= WORKSPACE_HEADER_MAX && /^[\x21-\x7e](?:[\x20-\x7e]*[\x21-\x7e])?$/.test(value);
	return valid ? { value } : { invalid: true };
}

// The request's sign-in id (see $lib/server/proxy-sessions, FE-11); none for a session signed
// in before sign-in ids (or a cookie that is not one).
function signInOf(cookies: Pick<Cookies, 'get'>): string | undefined {
	const id = cookies.get('session_id');
	return id && SIGN_IN_ID.test(id) ? id : undefined;
}

// The token cookies of a sign-in: each sign-in has its own, so a refresh of an earlier one
// cannot replace them.
const accessCookie = (session: string) => `api_token_${session}`;
const refreshCookie = (session: string) => `refresh_token_${session}`;
const isTokenCookie = (name: string) =>
	name.startsWith('api_token') || name.startsWith('refresh_token_');
// Cookies of sessions from before refresh tokens (X-03): never set any more
const OLD_SESSION_COOKIES = ['session_username', 'session_password'];

const removeCookie = (cookies: Pick<Cookies, 'set'>, name: string) =>
	cookies.set(name, '', { ...COOKIE_OPTIONS, maxAge: 0 });

// Removes the token cookies of sign-ins other than `keep` (from earlier sign-ins, or stored by
// a refresh that finished after a newer sign-in), and the cookies of sessions from before
// refresh tokens. Only cookies the request carries: a response never removes cookies of a
// sign-in that started after its request was sent. `session_id` is left alone for the same
// reason; a sign-in replaces it, a sign-out removes it.
function dropOtherSignIns(cookies: Pick<Cookies, 'getAll' | 'set'>, keep?: string) {
	const kept = keep ? [accessCookie(keep), refreshCookie(keep)] : [];
	for (const { name } of cookies.getAll()) {
		if ((isTokenCookie(name) && !kept.includes(name)) || OLD_SESSION_COOKIES.includes(name))
			removeCookie(cookies, name);
	}
}

// What is left of a lifetime (seconds from `receivedAt`) as cookie maxAge, so a pair given
// out again later does not outlive its tokens; none (a browser-session cookie) without one.
function maxAgeOf(seconds: number | undefined, receivedAt: number) {
	if (!seconds) return {};
	return { maxAge: Math.max(1, seconds - Math.floor((Date.now() - receivedAt) / 1000)) };
}

// Stores a sign-in's tokens (`session_id` is set by the sign-in only: a late refresh answer
// must not replace a newer sign-in's id). The access token cookie lasts as long as the refresh
// token: an expired access token is still sent (the backend refuses it and the proxy
// refreshes), and it names the user whose requests a workspace switch waits for (FE-05).
// Without a refresh token it lasts as long as the access token.
function storeTokens(cookies: Pick<Cookies, 'set'>, session: string, pair: TokenPair) {
	const lifetime = pair.refresh ? pair.refreshLifetime : pair.accessLifetime;
	cookies.set(accessCookie(session), pair.access, {
		...COOKIE_OPTIONS,
		...maxAgeOf(lifetime, pair.receivedAt)
	});
	if (pair.refresh) {
		cookies.set(refreshCookie(session), pair.refresh, {
			...COOKIE_OPTIONS,
			...maxAgeOf(pair.refreshLifetime, pair.receivedAt)
		});
	} else {
		removeCookie(cookies, refreshCookie(session));
	}
}

// Removes a sign-in's own token cookies (its sign-in is over).
function removeTokens(cookies: Pick<Cookies, 'set'>, session: string) {
	removeCookie(cookies, accessCookie(session));
	removeCookie(cookies, refreshCookie(session));
}

// A write (any request but GET) and a vault read are bound to the sign-in the page's profile
// belongs to: the page names it in SIGN_IN_HEADER, and it must be the request's own `session_id`,
// else another tab's sign-in replaced the cookies and the request would reach that account
// (vault writes F10.2b, the others F11.1). Not bound: other reads, and the sign-in's own requests
// (login, logout and the public paths are answered before this check; token renewals are the
// proxy's own).
const isBoundRequest = (target: ProxyTarget, method: string) =>
	method !== 'GET' || target.path === 'vault' || target.path.startsWith('vault/');

// The answer to a bound request of another sign-in than the request's: nothing is forwarded
const signInChangedResponse = () =>
	json(
		{ error: "This tab's sign-in is no longer the browser's. Please reload the page." },
		{ status: 409, headers: { [SIGN_IN_CHANGED_HEADER]: 'true' } }
	);

const notSignedIn = () => json({ error: 'Session expired, please log in again.' }, { status: 401 });

// The answer to a request whose sign-in ended while its token was renewed: the page drops it
// without signing out (SIGN_IN_ENDED_HEADER).
function signInEndedResponse(error = 'You have signed in again. Please reload the page.') {
	return json({ error }, { status: 409, headers: { [SIGN_IN_ENDED_HEADER]: 'true' } });
}

// The answer to a request that still carried tokens replaced long ago: refused, dropped by
// the page like one of an ended sign-in, and the sign-in's newer cookies stay.
const staleRequestResponse = () =>
	signInEndedResponse('Your session was renewed. Please reload the page.');

// The user an access token names (`preferred_username` with Keycloak, `sub` with the
// backend's own tokens), read without checking the token: it only groups the requests of one
// user around a workspace switch (FE-05, $lib/server/proxy-writes); the backend checks it.
function userOf(token: string | undefined): string | undefined {
	const payload = token?.split('.')[1];
	if (!payload) return undefined;
	try {
		const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
		const name = claims?.preferred_username ?? claims?.sub;
		return typeof name === 'string' && name ? name : undefined;
	} catch {
		return undefined;
	}
}

// The request body did not arrive completely (interrupted or too slow): nothing is forwarded.
class BodyNotReceived extends Error {}

// Reads a JSON body. An empty or non-JSON body is passed on as none, as before; a body that
// fails to arrive in time throws BodyNotReceived, and the rest of the upload is not read.
async function readBody(request: Request): Promise<unknown> {
	const reader = request.body?.getReader();
	if (!reader) return undefined;
	const decoder = new TextDecoder();
	let timer: ReturnType<typeof setTimeout> | undefined;
	const expired = new Promise<never>((_, reject) => {
		timer = setTimeout(() => reject(new BodyNotReceived()), BODY_TIMEOUT_MS);
	});
	expired.catch(() => {});
	let text = '';
	try {
		for (;;) {
			const { done, value } = await Promise.race([reader.read(), expired]);
			if (done) break;
			text += decoder.decode(value, { stream: true });
		}
		text += decoder.decode();
	} catch {
		// Interrupted or too slow: stop reading (and buffering) what is still arriving
		reader.cancel().catch(() => {});
		throw new BodyNotReceived();
	} finally {
		clearTimeout(timer);
	}
	if (!text) return undefined;
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
}

// Why an upstream call gave no usable answer. Messages to the page are generic and logs
// name the path only, never the query or the error text.
type UpstreamFailure = 'timeout' | 'unreachable' | 'invalid' | 'error' | 'unavailable';

class UpstreamError extends Error {
	constructor(public readonly kind: UpstreamFailure) {
		super(kind);
	}
}

// The token endpoint refused the password or the refresh token: the only token failure that
// ends a sign-in.
class CredentialsRejected extends Error {}

const FAILURE_RESPONSES: Record<UpstreamFailure, { status: number; error: string }> = {
	timeout: { status: 504, error: PROXY_FAILURE_MESSAGES.timeout },
	unreachable: { status: 502, error: PROXY_FAILURE_MESSAGES.unreachable },
	invalid: { status: 502, error: PROXY_FAILURE_MESSAGES.invalid },
	error: { status: 502, error: PROXY_FAILURE_MESSAGES.error },
	// The token endpoint's 503: the sign-in service (Keycloak or the token store) is down
	unavailable: { status: 503, error: PROXY_FAILURE_MESSAGES.unavailable }
};

function failureResponse(kind: UpstreamFailure, method: string, path: string) {
	const { status, error } = FAILURE_RESPONSES[kind];
	console.warn(`Proxy ${method} ${path} failed: ${kind} (${status})`);
	return json({ error }, { status });
}

/**
 * Fetches from the backend and reads the whole body within `timeoutMs`; for a status
 * where `skipBody` is true the body is not needed, so it is dropped unread and the answer
 * depends on the status alone. Throws UpstreamError('timeout' | 'unreachable') instead
 * of a raw fetch error.
 */
async function fetchUpstream(
	url: string,
	init: RequestInit,
	timeoutMs: number,
	skipBody: (status: number) => boolean = () => false
) {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), timeoutMs);
	try {
		const res = await fetch(url, { ...init, signal: controller.signal });
		if (skipBody(res.status)) {
			res.body?.cancel().catch(() => {});
			return { status: res.status, ok: res.ok, text: '' };
		}
		const text = await res.text();
		return { status: res.status, ok: res.ok, text };
	} catch {
		throw new UpstreamError(controller.signal.aborted ? 'timeout' : 'unreachable');
	} finally {
		clearTimeout(timer);
	}
}

// The token endpoint's answer to a password it does not accept.
const isCredentialsRejection = (status: number) => status === 401 || status === 403;
// The refresh endpoint's answer to a refresh token it does not accept (401 for an unknown,
// expired, spent or revoked token; 400 and 422 for a cookie that is no token at all).
const isRefreshRejection = (status: number) =>
	status === 400 || status === 401 || status === 403 || status === 422;

const positiveSeconds = (value: unknown) =>
	typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined;

// The tokens of a token endpoint's answer. Throws UpstreamError('invalid') for an answer
// without a usable access token, before any cookie is set.
function tokensOf(text: string): TokenPair {
	let answer: Record<string, unknown>;
	try {
		answer = JSON.parse(text);
	} catch {
		throw new UpstreamError('invalid');
	}
	const access = answer?.access_token;
	if (typeof access !== 'string' || !access) throw new UpstreamError('invalid');
	const refresh = answer.refresh_token;
	return {
		access,
		refresh: typeof refresh === 'string' && refresh ? refresh : undefined,
		accessLifetime: positiveSeconds(answer.expires_in),
		refreshLifetime: positiveSeconds(answer.refresh_expires_in),
		receivedAt: Date.now()
	};
}

// Throws for a token endpoint's answer that gives no tokens: 503 means the sign-in service is
// down; anything else is a backend failure.
function checkTokenAnswer(res: { status: number; ok: boolean }) {
	if (res.status === 503) throw new UpstreamError('unavailable');
	if (!res.ok) throw new UpstreamError('error');
}

// Signs in with the password: the only use of it.
async function signInTokens(username: string, password: string) {
	const res = await fetchUpstream(
		`${API_BASE_URL}/token`,
		{
			method: 'POST',
			headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({ username, password })
		},
		TOKEN_TIMEOUT_MS,
		isCredentialsRejection
	);
	if (isCredentialsRejection(res.status)) throw new CredentialsRejected('Credentials rejected');
	checkTokenAnswer(res);
	return tokensOf(res.text);
}

// The refresh token goes in the JSON body, never in the URL (X-03).
const refreshBody = (refreshToken: string) => ({
	method: 'POST',
	headers: { 'Content-Type': 'application/json' },
	body: JSON.stringify({ refresh_token: refreshToken })
});

// Spends `refreshToken` for a new pair. Only through refreshOnce ($lib/server/proxy-refresh):
// the backend ends the whole sign-in if a spent token is sent again.
async function refreshTokens(refreshToken: string): Promise<RefreshResult> {
	try {
		const res = await fetchUpstream(
			`${API_BASE_URL}/token/refresh`,
			refreshBody(refreshToken),
			TOKEN_TIMEOUT_MS,
			isRefreshRejection
		);
		if (isRefreshRejection(res.status)) return { kind: 'rejected' };
		checkTokenAnswer(res);
		const pair = tokensOf(res.text);
		// A refresh answers a new pair: without a refresh token the answer is incomplete, and
		// the cookies stay as they are
		if (!pair.refresh) throw new UpstreamError('invalid');
		return { kind: 'pair', pair };
	} catch (error) {
		return { kind: 'failed', error };
	}
}

// Ends a sign-in at the backend, so its refresh token no longer works. Failures are logged
// (by path only) and otherwise ignored: the sign-out goes on.
async function endBackendSignIn(refreshToken: string) {
	try {
		const res = await fetchUpstream(
			`${API_BASE_URL}/token/logout`,
			refreshBody(refreshToken),
			TOKEN_TIMEOUT_MS,
			() => true
		);
		if (res.ok) return;
		console.warn(`Proxy sign-out at token/logout failed (${res.status})`);
	} catch (e) {
		const kind = e instanceof UpstreamError ? e.kind : 'error';
		console.warn(`Proxy sign-out at token/logout failed: ${kind}`);
	}
}

async function proxyToBackend({
	target,
	method,
	token,
	body,
	workspace,
	timeoutMs = BACKEND_TIMEOUT_MS,
	withSession = false,
	statusOnly = false
}: {
	target: ProxyTarget;
	method: string;
	token: string;
	body?: unknown;
	workspace?: string;
	timeoutMs?: number;
	withSession?: boolean;
	/** Only the status is used (health checks): the body is dropped unread */
	statusOnly?: boolean;
}) {
	// The path is checked by resolveProxyTarget; the query goes on as the page encoded it,
	// so values (e.g. node URIs with '?' or '&') reach the backend unchanged.
	let url = `${API_BASE_URL}/${target.path}`;
	if (target.query) url += `?${target.query}`;
	const options: RequestInit = {
		method,
		headers: {
			Authorization: `Bearer ${token}`,
			'Content-Type': 'application/json',
			...(workspace === undefined ? {} : { 'X-Workspace': workspace })
		}
	};
	if (body) options.body = JSON.stringify(body);
	// Log the path only: query strings and bodies can carry secrets (e.g. /vault/secret),
	// usernames, node URIs and search terms (FE-45).
	console.log(`Proxying ${method} request to: ${API_BASE_URL}/${target.path}`);
	// With a session, a 401 leads to a token renewal (or a failure) and its body is never used.
	return fetchUpstream(
		url,
		options,
		timeoutMs,
		(status) => statusOnly || (withSession && status === 401)
	);
}

// The backend's answer to an `X-Workspace` header that names none of the caller's workspaces
// (backend B5.5, `UNKNOWN_WORKSPACE`): one status and text whether unknown or another account's.
const UNKNOWN_WORKSPACE = "X-Workspace does not name one of this account's workspaces";

// Passes the backend's JSON answer (or an empty 204/205/304) to the page with its status;
// anything else is not something the pages can read, so it becomes a 502 (FE-09). The
// backend's refusal of the workspace a request named is marked, so the page falls back to the
// default workspace (X-06); other 403s pass unmarked.
function toPageResponse(
	res: { status: number; text: string },
	method: string,
	path: string,
	namedWorkspace = false
) {
	if (res.status === 204 || res.status === 205 || res.status === 304) {
		return new Response(null, { status: res.status });
	}
	let data: unknown;
	try {
		data = JSON.parse(res.text);
	} catch {
		return failureResponse('invalid', method, path);
	}
	const refused =
		namedWorkspace &&
		res.status === 403 &&
		(data as { detail?: unknown } | null)?.detail === UNKNOWN_WORKSPACE;
	return json(data, {
		status: res.status,
		headers: refused ? { [WORKSPACE_REFUSED_HEADER]: 'true' } : undefined
	});
}

async function handleProxy({
	request,
	cookies,
	url,
	method
}: {
	request: Request;
	cookies: Cookies;
	url: URL;
	method: string;
}) {
	// Only known backend paths and methods are forwarded (see $lib/server/proxy-endpoint).
	// The check uses the incoming method: SvelteKit also runs GET for HEAD requests.
	const target = resolveProxyTarget(url, request.method);
	if ('error' in target) return json({ error: target.error }, { status: target.status });

	// Health checks don't require authentication (only these two paths: the resolver
	// rejects anything else under health/)
	if (target.path === 'health/live' || target.path === 'health/ready') {
		try {
			const backendRes = await proxyToBackend({
				target,
				method,
				token: '',
				body: undefined,
				timeoutMs: HEALTH_TIMEOUT_MS,
				statusOnly: true
			});
			// The backend's status alone, as soon as it arrives: 204 when healthy (ready: 503
			// while its database is down). Never from a cache: each poll asks the backend.
			return new Response(null, { status: backendRes.status, headers: HEALTH_HEADERS });
		} catch (e) {
			// Not reachable (502) or too slow (504): not the backend's own 503 (F8.5)
			const timedOut = e instanceof UpstreamError && e.kind === 'timeout';
			return new Response(null, { status: timedOut ? 504 : 502, headers: HEALTH_HEADERS });
		}
	}

	let finished = () => {};
	try {
		if (target.path === 'openapi.json') {
			const backendRes = await proxyToBackend({ target, method, token: '', body: undefined });
			return toPageResponse(backendRes, method, target.path);
		}

		const named = workspaceOf(request);
		if ('invalid' in named) {
			return json({ error: 'The X-Workspace header is not valid.' }, { status: 400 });
		}
		const workspace = named.value;

		// A session from before refresh tokens keeps the password in a cookie: it is signed
		// out, and the user signs in once again (X-03)
		const session = signInOf(cookies);
		const bound = isBoundRequest(target, method);
		// The sign-in the page names: none from a signed-out tab
		const tabSignIn = request.headers.get(SIGN_IN_HEADER);
		// A bound request naming a sign-in while the browser holds none: not the tab's sign-in,
		// rather than a 401, which the page takes for the end of the browser's (shared) sign-in
		if (!session && bound && tabSignIn !== null) {
			return signInChangedResponse();
		}
		if (!session || OLD_SESSION_COOKIES.some((name) => cookies.get(name) !== undefined)) {
			dropOtherSignIns(cookies);
			return notSignedIn();
		}
		// The sign-in's own token cookies (FE-11); none after a sign-out, which keeps `session_id`
		let tokens: SignInCookies = {
			access: cookies.get(accessCookie(session)) || undefined,
			refresh: cookies.get(refreshCookie(session)) || undefined
		};
		const signedOut = !tokens.access && !tokens.refresh;
		// Before any token is used or renewed (F10.2b, F11.1). A signed-out tab names no sign-in:
		// in a browser whose session is signed out too it is not signed in, as without a session
		// (F11.8); one that names another sign-in stays refused, as while the browser holds none
		if (bound && tabSignIn !== session) {
			return tabSignIn === null && signedOut ? notSignedIn() : signInChangedResponse();
		}
		if (signedOut) return notSignedIn();
		// A request still carrying a refresh token this process has just spent uses the newer
		// pair, and never sends the spent token again ($lib/server/proxy-refresh)
		const newer = tokens.refresh ? newerPair(session, tokens.refresh) : undefined;
		if (newer) tokens = { access: newer.access, refresh: newer.refresh, store: newer };
		finished = requestStarted(session);
		// Token cookies of other sign-ins are not used, and do not stay in the browser
		dropOtherSignIns(cookies, session);
		// Requests are ordered per user around a workspace switch: the user this process signed
		// in or refreshed, else the one the access token names
		const user = userOfSignIn(session) ?? userOf(tokens.access);
		// Neither (the proxy restarted and the access token cookie is gone): the request cannot
		// be ordered around a switch of its user, so it is not sent. The proxy only renews the
		// tokens, which name the user; the request fails and the user retries it (decision 24).
		if (!user && !tokens.access && tokens.refresh) {
			return await renewOnly(session, tokens.refresh, cookies);
		}
		// Without a user (a token that is not a JWT) the request is grouped by its sign-in
		const key = user ?? `sign-in ${session}`;

		const forward = async () => {
			let body = undefined;
			if (method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE') {
				body = await readBody(request);
			}
			const res = await forwardWithRefresh(
				target,
				method,
				body,
				workspace,
				session,
				tokens,
				cookies
			);
			// A vault read is of one sign-in: never kept by a cache, so it can't be given to a
			// request that the check above would refuse (F11.1)
			if (bound && method === 'GET') res.headers.set('Cache-Control', 'no-store');
			// The profile names the sign-in it is of, so a page can tell a lookup answered for
			// another sign-in than its own (F10.2b); so does the workspace lookup a restored tab
			// checks its session with (F10.5)
			if ((target.path === 'users/me' || target.path === 'ws/get') && res.ok)
				res.headers.set(SIGN_IN_HEADER, session);
			return res;
		};
		// The user's requests that use the default workspace are ordered around a switch of
		// it (FE-05, see $lib/server/proxy-writes): a switch waits for those writes, those
		// reads wait for a switch in progress, such a write arriving during one is refused; a
		// write counts from its arrival. A request that names its workspace (X-Workspace)
		// reaches that one whatever a switch does, so it takes no part (X-06). Deleting a
		// workspace (F17.4) can change the default too (when it deletes the current one), so it
		// runs as a switch, also when it names a workspace.
		const changesDefault =
			target.path === 'ws/switch' || (method === 'DELETE' && target.path === 'ws/workspace');
		if (changesDefault) return await runSwitch(key, forward);
		if (workspace !== undefined) return await forward();
		if (method !== 'GET') return await runWrite(key, forward);
		await afterSwitch(key);
		return await forward();
	} catch (e) {
		if (e instanceof UpstreamError) return failureResponse(e.kind, method, target.path);
		if (e instanceof SwitchInProgress) {
			return json({ error: PROXY_FAILURE_MESSAGES.switchInProgress }, { status: 409 });
		}
		if (e instanceof BodyNotReceived) {
			return json({ error: PROXY_FAILURE_MESSAGES.bodyNotReceived }, { status: 400 });
		}
		throw e;
	} finally {
		finished();
	}
}

// Renews the tokens of a request whose user is not known, without sending the request: the
// new cookies are set only once the refresh has answered and while the sign-in is active,
// and the answer (503, TOKENS_RENEWED_HEADER) tells the page the request failed; nothing is
// sent again (decision 24).
async function renewOnly(session: string, refresh: string, cookies: Pick<Cookies, 'set'>) {
	const result = await refreshFor(session, refresh, undefined);
	if (hasEnded(session)) return signInEndedResponse();
	if (result.kind === 'stale') return staleRequestResponse();
	if (result.kind === 'rejected') {
		removeTokens(cookies, session);
		return notSignedIn();
	}
	if (result.kind === 'failed') throw result.error;
	storeTokens(cookies, session, result.pair);
	// No request has used the new access token yet: a 401 to its first use is not a reason to
	// rotate again (see forwardWithRefresh)
	issuedUnsent(session, result.pair);
	const user = userOf(result.pair.access);
	if (user) noteUser(session, user);
	return json(
		{ error: SESSION_RENEWED_MESSAGE },
		{ status: 503, headers: { [TOKENS_RENEWED_HEADER]: 'true' } }
	);
}

// New tokens for a request of `session` refused with `access` (see refreshOnce)
function refreshFor(session: string, refresh: string, access: string | undefined) {
	return refreshOnce(session, refresh, access, async (token) => {
		const outcome = await refreshTokens(token);
		// The sign-in ended while it ran (sign-out, or another sign-in in this browser):
		// end the new pair's sign-in at the backend too, as nobody keeps it
		if (outcome.kind === 'pair' && outcome.pair.refresh && hasEnded(session)) {
			void endBackendSignIn(outcome.pair.refresh);
		}
		return outcome;
	});
}

// The tokens a request of a sign-in uses; `store` is a newer pair the browser does not have yet.
type SignInCookies = { access?: string; refresh?: string; store?: TokenPair };

// Sends the request; on a 401 (or without an access token) gets new tokens with the refresh
// token, one refresh at a time per sign-in, and sends it once more
async function forwardWithRefresh(
	target: ProxyTarget,
	method: string,
	body: unknown,
	workspace: string | undefined,
	session: string,
	{ access, refresh, store }: SignInCookies,
	cookies: Pick<Cookies, 'set'>
) {
	// Gives the browser the newest tokens with this answer, unless the sign-in has ended
	// (FE-11): set once the request is over, as the cookies leave with the response
	const keep = (pair: TokenPair | undefined) => {
		if (pair && !hasEnded(session)) storeTokens(cookies, session, pair);
	};
	// The access token of a pair the proxy has just issued without sending its request (a
	// renewal only), not yet used: sent before any answer to it
	const fresh = !!access && isUnanswered(session, access);
	let backendRes;
	try {
		backendRes = access
			? await proxyToBackend({
					target,
					method,
					token: access,
					body,
					workspace,
					withSession: true
				})
			: undefined;
	} finally {
		if (backendRes && access) answered(session, access);
		if (!backendRes || backendRes.status !== 401 || fresh) keep(store);
	}
	if (backendRes && backendRes.status !== 401) {
		// Sent with the newer pair of a sign-in that ended meanwhile: its answer does not reach
		// a page either, as after a refresh (FE-11)
		if (store && hasEnded(session)) return signInEndedResponse();
		return toPageResponse(backendRes, method, target.path, workspace !== undefined);
	}
	if (fresh) {
		// The token service has just issued this token, so a 401 to its first use means the
		// backend cannot check tokens right now, as for the retry below: the pair is kept and
		// not rotated again, and the page keeps its session
		if (hasEnded(session)) return signInEndedResponse();
		return failureResponse('error', method, target.path);
	}

	// Refused (expired) or no access token. A sign-in without a refresh token is over.
	if (!refresh) {
		if (hasEnded(session)) return signInEndedResponse();
		removeTokens(cookies, session);
		return notSignedIn();
	}
	const result = await refreshFor(session, refresh, access);
	// The sign-in this request belongs to ended while the tokens were refreshed: they must
	// not replace the current sign-in's, and a refusal says nothing about it (FE-11)
	if (hasEnded(session)) return signInEndedResponse();
	if (result.kind === 'stale') return staleRequestResponse();
	if (result.kind === 'rejected') {
		removeTokens(cookies, session);
		return notSignedIn();
	}
	if (result.kind === 'failed') {
		// No sign-out for a token service that is down, slow or failing (FE-10)
		keep(store);
		throw result.error;
	}
	const pair = result.pair;
	try {
		backendRes = await proxyToBackend({
			target,
			method,
			token: pair.access,
			body,
			workspace,
			withSession: true
		});
	} finally {
		// The new tokens are kept even if the retry fails: the next request uses them
		keep(pair);
	}
	// Nor does its answer reach a page after the sign-in ended
	if (hasEnded(session)) return signInEndedResponse();
	// The token service has just issued this token, so a second 401 means the backend cannot
	// check tokens right now, not that the session ended: no retry, and the page keeps its
	// session.
	if (backendRes.status === 401) return failureResponse('error', method, target.path);
	return toPageResponse(backendRes, method, target.path, workspace !== undefined);
}

const SIGN_IN_FAILED = 'The sign-in service is not available. Please try again later.';

// Signs in: the password goes to the backend once, and only the tokens are kept
async function signIn(request: Request, cookies: Cookies) {
	const { username, password } = await request.json();
	if (!username || !password) {
		return json({ error: 'Username and password required' }, { status: 400 });
	}
	let tokens: TokenPair;
	try {
		tokens = await signInTokens(username, password);
	} catch (e) {
		if (e instanceof CredentialsRejected) {
			return json({ error: 'Invalid username or password' }, { status: 401 });
		}
		// The service is down, slow or failing: not the user's password
		const kind = e instanceof UpstreamError ? e.kind : 'error';
		console.warn(`Proxy sign-in failed: ${kind}`);
		return json({ error: SIGN_IN_FAILED }, { status: FAILURE_RESPONSES[kind].status });
	}
	// A new sign-in replaces the browser's earlier one: refreshes still running for it must not
	// store their tokens (FE-11), and it ends at the backend too
	const previous = signInOf(cookies);
	const previousRefresh = previous ? newestRefreshToken(cookies, previous) : undefined;
	endSignIn(previous);
	forgetSignInTokens(previous);
	const session = randomUUID();
	dropOtherSignIns(cookies, session);
	cookies.set('session_id', session, COOKIE_OPTIONS);
	storeTokens(cookies, session, tokens);
	signedIn(session, tokens, userOf(tokens.access) ?? username);
	if (previousRefresh) void endBackendSignIn(previousRefresh);
	// The HTTP-only cookies are the only copy of the tokens: page scripts never see them. The
	// page gets the sign-in's id, to bind its vault writes to this sign-in (F10.2b).
	return json({ success: true, signIn: session });
}

// The refresh token to end sign-in `session` with at the backend: the newest one if this
// process has rotated the one in the cookie (also when that one's expiry is not known, e.g.
// the browser missed the renewal's answer after a restart). Only sent to the backend, never
// to the browser.
function newestRefreshToken(cookies: Pick<Cookies, 'get'>, session: string) {
	const refresh = cookies.get(refreshCookie(session)) || undefined;
	return refresh && (successorToRevoke(session, refresh) ?? refresh);
}

// Signs out: ends the sign-in at the backend (a failure there does not stop the sign-out),
// then removes its token cookies. `session_id` stays: the answer may reach the browser after
// a new sign-in there, whose id it must not remove (FE-11); without tokens it signs nobody in.
// A sign-out that names a sign-in (SIGN_IN_HEADER) ends only that one: if the browser's session
// is another (newer) sign-in by now, nothing is ended and the answer says so (`ended: false`)
// (F10.5, owner decision D1 2026-12-14).
async function signOut(request: Request, cookies: Cookies) {
	const session = signInOf(cookies);
	const named = request.headers.get(SIGN_IN_HEADER);
	if (named !== null && named !== session) return json({ success: true, ended: false });
	const refresh = session ? newestRefreshToken(cookies, session) : undefined;
	// Refreshes still running for this sign-in must not store their tokens (FE-11)
	endSignIn(session);
	forgetSignInTokens(session);
	if (refresh) await endBackendSignIn(refresh);
	dropOtherSignIns(cookies);
	return json({ success: true });
}

export async function POST({ request, cookies, url }) {
	const endpoint = url.searchParams.get('endpoint');
	if (endpoint === 'login') return signIn(request, cookies);
	if (endpoint === 'logout') return signOut(request, cookies);
	return handleProxy({ request, cookies, url, method: 'POST' });
}

export async function GET({ request, cookies, url }) {
	return handleProxy({ request, cookies, url, method: 'GET' });
}

export async function PUT({ request, cookies, url }) {
	return handleProxy({ request, cookies, url, method: 'PUT' });
}

export async function DELETE({ request, cookies, url }) {
	return handleProxy({ request, cookies, url, method: 'DELETE' });
}

// You can add other HTTP methods similarly if needed.
