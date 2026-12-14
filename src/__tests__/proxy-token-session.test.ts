import { describe, it, vi, expect, beforeEach, afterEach } from 'vitest';
import { GET, POST } from '../routes/api/proxy/+server';
import { rememberedSignIns } from '$lib/server/proxy-sessions';
import { forgetSignInTokens, rememberedRefreshes } from '$lib/server/proxy-refresh';
import { SIGN_IN_ENDED_HEADER, TOKENS_RENEWED_HEADER } from '$lib/errors';
import { testAccessToken } from './harness/sign-in-cookies';

// Sign-in with refresh tokens (X-03, decision 13) and sign-in ids (FE-11). The proxy keeps
// only an access token and a refresh token per sign-in, never the password; the backend
// spends a refresh token on use and ends the whole sign-in if a spent one comes back, so the
// proxy refreshes once at a time per sign-in. A refresh finishes in the response to the
// request that needed it, and the browser stores that response's cookies whenever it
// arrives, so a refresh for an earlier sign-in must not leave its tokens in place of a newer
// sign-in's. The backend is mocked; the browser is a cookie jar that sends the cookies it
// holds when a request starts and stores a response's cookies when it arrives.

vi.mock('$env/dynamic/public', () => ({
	env: { PUBLIC_SINDIT_BACKEND_API: 'http://backend.test' }
}));

type CookieOptions = {
	maxAge?: number;
	httpOnly?: boolean;
	secure?: boolean;
	sameSite?: string;
};

function deferred() {
	let resolve!: () => void;
	const promise = new Promise<void>((res) => (resolve = res));
	return { promise, resolve };
}

const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const PASSWORD = 'not-a-real-password';

function browser(initial: Record<string, string> = {}) {
	const jar = new Map<string, string>(Object.entries(initial));
	const options = new Map<string, CookieOptions>();

	// Sends a request with the cookies held now; its cookies are stored by `arrive()`
	function start(method: 'GET' | 'POST', endpoint: string, body?: unknown) {
		const held = new Map(jar);
		const toStore: Array<[string, string, CookieOptions]> = [];
		const cookies = {
			get: (name: string) => held.get(name),
			getAll: () => [...held].map(([name, value]) => ({ name, value })),
			set: (name: string, value: string, opts: CookieOptions) => toStore.push([name, value, opts])
		};
		const url = new URL(`http://frontend.test/api/proxy?endpoint=${endpoint}`);
		const request = new Request(url, {
			method,
			// The page names the sign-in it holds (F11.1)
			headers: {
				'Content-Type': 'application/json',
				'x-sindit-sign-in': held.get('session_id') ?? ''
			},
			body: body === undefined ? undefined : JSON.stringify(body)
		});
		const handler = method === 'GET' ? GET : POST;
		const response = handler({ request, cookies, url } as never) as Promise<Response>;
		return {
			response,
			// Cookies the response stores (not the ones it removes)
			setCookies: () => toStore.filter(([, , opts]) => opts?.maxAge !== 0).map(([name]) => name),
			arrive() {
				for (const [name, value, opts] of toStore) {
					if (opts?.maxAge === 0) {
						jar.delete(name);
					} else {
						jar.set(name, value);
						options.set(name, opts);
					}
				}
			}
		};
	}

	// Sends a request and stores its cookies as soon as its response arrives
	async function send(method: 'GET' | 'POST', endpoint: string, body?: unknown) {
		const req = start(method, endpoint, body);
		const res = await req.response;
		req.arrive();
		return res;
	}

	const id = () => jar.get('session_id');
	return {
		jar,
		options,
		// The token cookies of the current sign-in
		token: () => jar.get(`api_token_${id()}`),
		refresh: () => jar.get(`refresh_token_${id()}`),
		tokenCookies: () =>
			[...jar.keys()].filter((name) => /^(api_token|refresh_token)/.test(name)).sort(),
		ownTokenCookies: () => [`api_token_${id()}`, `refresh_token_${id()}`].sort(),
		start,
		send,
		signIn: (username: string) => send('POST', 'login', { username, password: PASSWORD }),
		signOut: () => send('POST', 'logout')
	};
}

// The backend. /token issues `testAccessToken(user, n)` with the refresh token
// `<user>-refresh-<n>`; /token/refresh spends a refresh token for the next pair of its
// sign-in, and a spent one sent again ends the whole sign-in (backend decision 34). Access
// tokens in `expired` or of an ended sign-in get 401; other calls answer with the token they
// were sent with.
type BackendSignIn = { user: string; ended: boolean };
let issued: number;
let refreshTokens: Map<string, { signIn: BackendSignIn; spent: boolean }>;
let accessTokens: Map<string, BackendSignIn>;
let expired: Set<string>;
let refreshesSent: string[];
let logoutsSent: string[];
let reusedTokens: string[];
let tokensSent: string[];
let backendUrls: string[];
// Overrides of the token endpoints' answers
let loginAnswer: (() => Response | Promise<Response>) | null;
let refreshAnswer: (() => Response | Promise<Response>) | null;
let logoutAnswer: (() => Response | Promise<Response>) | null;
let withoutRefreshToken: boolean;
let holdRefresh: { requested: ReturnType<typeof deferred>; release: ReturnType<typeof deferred> }[];
let holdRetry: {
	requested: ReturnType<typeof deferred>;
	release: ReturnType<typeof deferred>;
} | null;

function issue(signIn: BackendSignIn) {
	issued += 1;
	const access = testAccessToken(signIn.user, issued);
	accessTokens.set(access, signIn);
	const answer: Record<string, unknown> = {
		access_token: access,
		token_type: 'bearer',
		expires_in: 1800
	};
	if (!withoutRefreshToken) {
		const refresh = `${signIn.user}-refresh-${issued}`;
		refreshTokens.set(refresh, { signIn, spent: false });
		answer.refresh_token = refresh;
		answer.refresh_expires_in = 28800;
	}
	return json(answer);
}

/** Holds the next refresh the backend receives until the test releases it. */
function holdNextRefresh() {
	const hold = { requested: deferred(), release: deferred() };
	holdRefresh.push(hold);
	return hold;
}

beforeEach(() => {
	issued = 0;
	refreshTokens = new Map();
	accessTokens = new Map();
	expired = new Set();
	refreshesSent = [];
	logoutsSent = [];
	reusedTokens = [];
	tokensSent = [];
	backendUrls = [];
	loginAnswer = null;
	refreshAnswer = null;
	logoutAnswer = null;
	withoutRefreshToken = false;
	holdRefresh = [];
	holdRetry = null;
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: string, init?: RequestInit) => {
			backendUrls.push(url);
			const path = new URL(url).pathname;
			if (path === '/token') {
				if (loginAnswer) return loginAnswer();
				const user = new URLSearchParams(String(init?.body)).get('username')!;
				return issue({ user, ended: false });
			}
			if (path === '/token/refresh') {
				const token = JSON.parse(String(init?.body)).refresh_token;
				refreshesSent.push(token);
				const hold = holdRefresh.shift();
				if (hold) hold.requested.resolve();
				const answer = () => {
					if (refreshAnswer) return refreshAnswer();
					const known = refreshTokens.get(token);
					if (!known || known.signIn.ended) return json({ detail: 'refused' }, 401);
					if (known.spent) {
						reusedTokens.push(token);
						known.signIn.ended = true;
						return json({ detail: 'refused' }, 401);
					}
					known.spent = true;
					return issue(known.signIn);
				};
				// A held refresh is answered when the test releases it (a refused one), or
				// decided at once and its answer held (one that is on its way)
				if (hold && refreshAnswer) await hold.release.promise;
				const res = await answer();
				if (hold && !refreshAnswer) await hold.release.promise;
				return res;
			}
			if (path === '/token/logout') {
				logoutsSent.push(JSON.parse(String(init?.body)).refresh_token);
				if (logoutAnswer) return logoutAnswer();
				const known = refreshTokens.get(JSON.parse(String(init?.body)).refresh_token);
				if (known) known.signIn.ended = true;
				return new Response(null, { status: 204 });
			}
			const token = new Headers(init?.headers).get('Authorization')!.replace('Bearer ', '');
			tokensSent.push(token);
			if (expired.has(token) || accessTokens.get(token)?.ended !== false)
				return json({ detail: 'expired' }, 401);
			if (holdRetry && token === testAccessToken('alice', 2)) {
				const hold = holdRetry;
				holdRetry = null;
				hold.requested.resolve();
				await hold.release.promise;
			}
			return json({ token });
		})
	);
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	vi.useRealTimers();
});

const alice = (n: number) => testAccessToken('alice', n);
const bob = (n: number) => testAccessToken('bob', n);

describe('sign-in with refresh tokens (X-03)', () => {
	it('keeps only the tokens, in HTTP-only cookies of the sign-in that last as long as they do', async () => {
		const b = browser();
		const res = await b.signIn('alice');

		expect(res.status).toBe(200);
		expect(b.tokenCookies()).toEqual(b.ownTokenCookies());
		expect(b.token()).toBe(alice(1));
		expect(b.refresh()).toBe('alice-refresh-1');
		for (const name of b.ownTokenCookies()) {
			expect(b.options.get(name)).toMatchObject({
				httpOnly: true,
				secure: true,
				sameSite: 'strict'
			});
		}
		// The access token cookie lasts as long as the refresh token: it names the user (FE-05)
		expect(b.options.get(`api_token_${b.jar.get('session_id')}`)?.maxAge).toBe(28800);
		expect(b.options.get(`refresh_token_${b.jar.get('session_id')}`)?.maxAge).toBe(28800);
		// No password, and no username, in any cookie
		expect([...b.jar.keys()]).not.toContain('session_password');
		expect([...b.jar.keys()]).not.toContain('session_username');
		expect([...b.jar.values()].some((value) => value.includes(PASSWORD))).toBe(false);
	});

	it('refreshes once and sends the request once more after a 401', async () => {
		const b = browser();
		await b.signIn('alice');
		expired.add(alice(1));

		const res = await b.send('GET', 'kg/nodes');

		expect(await res.json()).toEqual({ token: alice(2) });
		expect(refreshesSent).toEqual(['alice-refresh-1']);
		expect(tokensSent).toEqual([alice(1), alice(2)]);
		expect(b.token()).toBe(alice(2));
		expect(b.refresh()).toBe('alice-refresh-2');
	});

	it('refreshes without a request first when the access token cookie has expired', async () => {
		const b = browser();
		await b.signIn('alice');
		b.jar.delete(`api_token_${b.jar.get('session_id')}`);

		const res = await b.send('GET', 'kg/nodes');

		expect(await res.json()).toEqual({ token: alice(2) });
		expect(tokensSent).toEqual([alice(2)]);
	});

	it('sends one refresh for parallel requests of a sign-in, which all use its result', async () => {
		const b = browser();
		await b.signIn('alice');
		expired.add(alice(1));
		const hold = holdNextRefresh();

		const first = b.start('GET', 'kg/nodes');
		await hold.requested.promise;
		const second = b.start('GET', 'kg/relationships');
		const third = b.start('POST', 'kg/node', {});
		await vi.waitFor(() => expect(tokensSent.length).toBe(3));
		hold.release.resolve();

		for (const req of [first, second, third]) {
			const res = await req.response;
			expect(await res.json()).toEqual({ token: alice(2) });
			req.arrive();
		}
		expect(refreshesSent).toEqual(['alice-refresh-1']);
		expect(reusedTokens).toEqual([]);
		expect(b.refresh()).toBe('alice-refresh-2');
	});

	it('never sends the refresh token again for a request that still carries it after the refresh', async () => {
		const b = browser();
		await b.signIn('alice');
		expired.add(alice(1));
		const sentEarlier = Object.fromEntries(b.jar);
		expect((await b.send('GET', 'kg/nodes')).status).toBe(200);

		// A request the page sent before the refresh's cookies arrived reaches the proxy now
		const late = browser(sentEarlier);
		const res = await late.send('GET', 'kg/relationships');

		expect(await res.json()).toEqual({ token: alice(2) });
		expect(refreshesSent).toEqual(['alice-refresh-1']);
		expect(reusedTokens).toEqual([]);
		expect(tokensSent).toEqual([alice(1), alice(2), alice(2)]);
		expect(late.refresh()).toBe('alice-refresh-2');
	});

	it('gives a browser that never got the refresh answer the new tokens', async () => {
		const b = browser();
		await b.signIn('alice');
		expired.add(alice(1));
		// The page stopped waiting: the answer, with its cookies, never reaches the browser
		await b.start('GET', 'kg/nodes').response;
		expect(b.refresh()).toBe('alice-refresh-1');

		const res = await b.send('GET', 'kg/nodes');

		expect(await res.json()).toEqual({ token: alice(2) });
		expect(tokensSent).toEqual([alice(1), alice(2), alice(2)]);
		expect(b.token()).toBe(alice(2));
		expect(b.refresh()).toBe('alice-refresh-2');
		expect(refreshesSent).toEqual(['alice-refresh-1']);
	});

	it('refreshes with the newest token when the newer tokens expired too', async () => {
		const b = browser();
		await b.signIn('alice');
		expired.add(alice(1));
		await b.start('GET', 'kg/nodes').response; // never arrives
		expired.add(alice(2));

		const res = await b.send('GET', 'kg/nodes');

		expect(await res.json()).toEqual({ token: alice(3) });
		expect(refreshesSent).toEqual(['alice-refresh-1', 'alice-refresh-2']);
		expect(reusedTokens).toEqual([]);
		expect(b.refresh()).toBe('alice-refresh-3');
	});

	it('signs out when the refresh token is refused', async () => {
		const b = browser();
		await b.signIn('alice');
		expired.add(alice(1));
		refreshAnswer = () => json({ detail: 'refused' }, 401);

		const res = await b.send('GET', 'kg/nodes');

		expect(res.status).toBe(401);
		expect(b.tokenCookies()).toEqual([]);
		expect(tokensSent).toEqual([alice(1)]);
	});

	it.each([
		['503', () => json({ detail: 'unavailable' }, 503), 503],
		['500', () => json({ detail: 'boom' }, 500), 502],
		[
			'no answer',
			() => {
				throw new TypeError('fetch failed');
			},
			502
		]
	])('keeps the sign-in when the refresh gets %s', async (_, answer, status) => {
		const b = browser();
		await b.signIn('alice');
		expired.add(alice(1));
		refreshAnswer = answer;

		const res = await b.send('GET', 'kg/nodes');

		expect(res.status).toBe(status);
		expect(b.token()).toBe(alice(1));
		expect(b.refresh()).toBe('alice-refresh-1');

		// The token was not spent: the next request refreshes with it
		refreshAnswer = null;
		const next = await b.send('GET', 'kg/nodes');
		expect(await next.json()).toEqual({ token: alice(2) });
	});

	it('signs out a sign-in without a refresh token when its access token is refused', async () => {
		withoutRefreshToken = true;
		const b = browser();
		await b.signIn('alice');
		expect(b.tokenCookies()).toEqual([`api_token_${b.jar.get('session_id')}`]);
		expired.add(alice(1));

		const res = await b.send('GET', 'kg/nodes');

		expect(res.status).toBe(401);
		expect(b.tokenCookies()).toEqual([]);
		expect(refreshesSent).toEqual([]);
	});

	it('signs out a session from before refresh tokens and removes its cookies', async () => {
		const id = '00000000-0000-4000-8000-000000000001';
		const b = browser({
			session_id: id,
			session_username: 'alice',
			session_password: PASSWORD,
			[`api_token_${id}`]: alice(9),
			api_token: alice(8)
		});

		const res = await b.send('GET', 'kg/nodes');

		expect(res.status).toBe(401);
		expect([...b.jar.keys()]).toEqual(['session_id']);
		expect(backendUrls).toEqual([]);
	});

	it('ends the sign-in at the backend and removes its cookies on sign-out', async () => {
		const b = browser();
		await b.signIn('alice');

		expect((await b.signOut()).status).toBe(200);

		expect(logoutsSent).toEqual(['alice-refresh-1']);
		// The id stays (FE-11): without tokens it signs nobody in
		expect([...b.jar.keys()]).toEqual(['session_id']);
		expect((await b.send('GET', 'kg/nodes')).status).toBe(401);
	});

	it.each([
		['answers 503', () => json({ detail: 'unavailable' }, 503)],
		[
			'is not reachable',
			() => {
				throw new TypeError('fetch failed');
			}
		]
	])('signs out also when the backend sign-out %s', async (_, answer) => {
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		const b = browser();
		await b.signIn('alice');
		logoutAnswer = answer;

		expect((await b.signOut()).status).toBe(200);

		expect(logoutsSent).toEqual(['alice-refresh-1']);
		// The id stays (FE-11): without tokens it signs nobody in
		expect([...b.jar.keys()]).toEqual(['session_id']);
		expect((await b.send('GET', 'kg/nodes')).status).toBe(401);
	});

	it('ends the newest refresh token at sign-out when the browser still has a rotated one', async () => {
		const b = browser();
		await b.signIn('alice');
		expired.add(alice(1));
		await b.start('GET', 'kg/nodes').response; // never arrives

		await b.signOut();

		expect(logoutsSent).toEqual(['alice-refresh-2']);
	});

	it('ends the tokens of a refresh that finishes after the sign-out', async () => {
		const b = browser();
		await b.signIn('alice');
		expired.add(alice(1));
		const hold = holdNextRefresh();
		const request = b.start('GET', 'kg/nodes');
		await hold.requested.promise;

		await b.signOut();
		hold.release.resolve();
		const res = await request.response;
		request.arrive();

		expect(res.status).toBe(409);
		expect(request.setCookies()).toEqual([]);
		await vi.waitFor(() => expect(logoutsSent).toEqual(['alice-refresh-1', 'alice-refresh-2']));
	});

	it('ends the earlier sign-in at the backend when another one replaces it', async () => {
		const b = browser();
		await b.signIn('alice');

		await b.signIn('bob');

		await vi.waitFor(() => expect(logoutsSent).toEqual(['alice-refresh-1']));
		expect(b.tokenCookies()).toEqual(b.ownTokenCookies());
		expect(b.token()).toBe(bob(2));
	});

	it.each([
		[503, 503],
		[500, 502]
	])('answers a sign-in the token service fails with %i as unavailable', async (status, answer) => {
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		loginAnswer = () => json({ detail: 'unavailable' }, status);
		const b = browser();

		const res = await b.signIn('alice');

		expect(res.status).toBe(answer);
		expect((await res.json()).error).toBe(
			'The sign-in service is not available. Please try again later.'
		);
		expect([...b.jar.keys()]).toEqual([]);
	});

	it('still answers a refused password with 401', async () => {
		loginAnswer = () => json({ detail: 'refused' }, 401);

		const res = await browser().signIn('alice');

		expect(res.status).toBe(401);
		expect((await res.json()).error).toBe('Invalid username or password');
	});

	it('puts no token or password in backend URLs or logs', async () => {
		const logged: unknown[] = [];
		for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
			vi.spyOn(console, level).mockImplementation((...args) => logged.push(...args));
		}
		const b = browser();
		await b.signIn('alice');
		expired.add(alice(1));
		await b.send('GET', 'kg/nodes');
		refreshAnswer = () => json({ detail: 'unavailable' }, 503);
		expired.add(alice(2));
		await b.send('GET', 'kg/nodes');
		logoutAnswer = () => json({ detail: 'unavailable' }, 503);
		await b.signOut();

		const text = [...backendUrls, ...logged.map(String)].join('\n');
		expect(text).not.toContain(PASSWORD);
		expect(text).not.toMatch(/alice-refresh|test-access/);
	});
});

describe('review round 1 of !38 (X-03)', () => {
	it('gives a running refresh’s result only to requests with that sign-in’s refresh token', async () => {
		const b = browser();
		await b.signIn('alice');
		expired.add(alice(1));
		const hold = holdNextRefresh();
		const own = b.start('GET', 'kg/nodes');
		await hold.requested.promise;

		// Same sign-in id, a refresh token the proxy does not know as the sign-in's
		const id = b.jar.get('session_id')!;
		const other = browser({
			session_id: id,
			[`api_token_${id}`]: alice(1),
			[`refresh_token_${id}`]: 'unknown-refresh'
		});
		const res = await other.send('GET', 'kg/nodes');
		hold.release.resolve();

		expect(res.status).toBe(401);
		expect(tokensSent).not.toContain(alice(2));
		expect(await (await own.response).json()).toEqual({ token: alice(2) });
		own.arrive();
		// The sign-in goes on
		expect((await b.send('GET', 'kg/nodes')).status).toBe(200);
	});

	it('holds a switch for a write of the same user whose access token expired', async () => {
		const first = browser();
		await first.signIn('alice');
		const second = browser();
		await second.signIn('alice');
		expired.add(alice(1));
		const hold = holdNextRefresh();

		const write = first.start('POST', 'kg/node', {});
		await hold.requested.promise;
		const switching = second.start('POST', 'ws/switch?workspace_name=ws-b');
		await new Promise((r) => setTimeout(r, 10));
		expect(backendUrls.some((url) => url.includes('/ws/switch'))).toBe(false);

		hold.release.resolve();
		expect((await write.response).status).toBe(200);
		expect((await switching.response).status).toBe(200);
		const order = backendUrls.map((url) => new URL(url).pathname);
		expect(order.lastIndexOf('/kg/node')).toBeLessThan(order.indexOf('/ws/switch'));
	});

	it('keeps a new sign-in when the answer to an earlier sign-out arrives after it', async () => {
		const b = browser();
		await b.signIn('alice');
		const signOut = b.start('POST', 'logout');
		await signOut.response;
		await b.signIn('bob');
		signOut.arrive();

		const res = await b.send('GET', 'kg/nodes');

		expect(await res.json()).toEqual({ token: bob(2) });
	});

	it('does not answer with a newer pair once its sign-in has ended', async () => {
		const b = browser();
		await b.signIn('alice');
		expired.add(alice(1));
		await b.start('GET', 'kg/nodes').response; // never arrives
		holdRetry = { requested: deferred(), release: deferred() };
		const held = holdRetry;

		const late = b.start('GET', 'kg/relationships');
		await held.requested.promise;
		await b.signIn('bob');
		held.release.resolve();
		const res = await late.response;

		expect(res.status).toBe(409);
		expect(res.headers.get(SIGN_IN_ENDED_HEADER)).toBe('true');
		expect(late.setCookies()).toEqual([]);
	});

	it('ends the newest refresh token of a sign-in another sign-in replaces', async () => {
		const b = browser();
		await b.signIn('alice');
		expired.add(alice(1));
		await b.start('GET', 'kg/nodes').response; // never arrives

		await b.signIn('bob');

		await vi.waitFor(() => expect(logoutsSent).toEqual(['alice-refresh-2']));
	});

	it('gives a newer pair out again with what is left of its lifetimes', async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		const b = browser();
		await b.signIn('alice');
		expired.add(alice(1));
		await b.start('GET', 'kg/nodes').response; // never arrives
		vi.setSystemTime(Date.now() + 100_000);

		await b.send('GET', 'kg/nodes');

		const id = b.jar.get('session_id');
		expect(b.options.get(`refresh_token_${id}`)?.maxAge).toBe(28700);
		expect(b.options.get(`api_token_${id}`)?.maxAge).toBe(28700);
	});
});

describe('review round 2 of !38 (X-03)', () => {
	// A request of alice's sign-in id carrying a refresh token the proxy does not know as hers
	const stranger = (b: ReturnType<typeof browser>) => {
		const id = b.jar.get('session_id')!;
		return browser({
			session_id: id,
			[`api_token_${id}`]: alice(1),
			[`refresh_token_${id}`]: 'unknown-refresh'
		});
	};

	it('keeps an unknown refresh token apart when it arrives first', async () => {
		const b = browser();
		await b.signIn('alice');
		expired.add(alice(1));
		const hold = holdNextRefresh();
		const other = stranger(b).start('GET', 'kg/nodes');
		await hold.requested.promise;

		const own = await b.send('GET', 'kg/nodes');
		hold.release.resolve();

		expect(await own.json()).toEqual({ token: alice(2) });
		expect((await other.response).status).toBe(401);
		expect(refreshesSent.sort()).toEqual(['alice-refresh-1', 'unknown-refresh']);
		expect(reusedTokens).toEqual([]);
	});

	it('sends a refresh token once also for requests the proxy does not know it from', async () => {
		const b = browser();
		await b.signIn('alice');
		expired.add(alice(1));
		const hold = holdNextRefresh();
		const first = stranger(b).start('GET', 'kg/nodes');
		await hold.requested.promise;
		const second = stranger(b).start('GET', 'kg/relationships');
		await vi.waitFor(() => expect(tokensSent.length).toBe(2));
		hold.release.resolve();

		expect((await first.response).status).toBe(401);
		expect((await second.response).status).toBe(401);
		expect(refreshesSent).toEqual(['unknown-refresh']);
	});

	it('holds a switch for a write of the same user whose access token cookie is gone', async () => {
		const first = browser();
		await first.signIn('alice');
		const second = browser();
		await second.signIn('alice');
		first.jar.delete(`api_token_${first.jar.get('session_id')}`);
		const hold = holdNextRefresh();

		const write = first.start('POST', 'kg/node', {});
		await hold.requested.promise;
		const switching = second.start('POST', 'ws/switch?workspace_name=ws-b');
		await new Promise((r) => setTimeout(r, 10));
		expect(backendUrls.some((url) => url.includes('/ws/switch'))).toBe(false);

		hold.release.resolve();
		expect((await write.response).status).toBe(200);
		expect((await switching.response).status).toBe(200);
	});

	it('gives a rotated token nothing after its own expiry, and never sends it again', async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		const b = browser();
		await b.signIn('alice');
		vi.setSystemTime(Date.now() + 28_000_000);
		expired.add(alice(1));
		await b.start('GET', 'kg/nodes').response; // never arrives
		// The first refresh token expired 28800 s after the sign-in; the newer pair lives on
		vi.setSystemTime(Date.now() + 900_000);
		const sentBefore = tokensSent.length;

		const res = await b.send('GET', 'kg/nodes');

		// Refused without signing out (round 3, finding 11)
		expect(res.status).toBe(409);
		expect(res.headers.get(SIGN_IN_ENDED_HEADER)).toBe('true');
		expect(refreshesSent).toEqual(['alice-refresh-1']);
		expect(tokensSent.slice(sentBefore)).toEqual([alice(1)]);
	});
});

describe('review round 3 of !38 (X-03)', () => {
	// The proxy process restarts: it knows nothing of the browser's sign-in
	const restart = (b: ReturnType<typeof browser>) => forgetSignInTokens(b.jar.get('session_id'));

	it('keeps the new cookies when a request past its old token’s expiry is answered after them', async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		const b = browser();
		await b.signIn('alice');
		vi.setSystemTime(Date.now() + 28_000_000);
		expired.add(alice(1));
		const sentEarlier = Object.fromEntries(b.jar);
		// The refresh's answer installs the new cookies
		expect((await b.send('GET', 'kg/nodes')).status).toBe(200);
		vi.setSystemTime(Date.now() + 900_000);

		// A request sent with the old cookies is answered after them
		const late = browser(sentEarlier).start('GET', 'kg/relationships');
		const res = await late.response;

		expect(res.status).toBe(409);
		expect(late.setCookies()).toEqual([]);
		expect(b.token()).toBe(alice(2));
		expect(b.refresh()).toBe('alice-refresh-2');
		expect(await (await b.send('GET', 'kg/nodes')).json()).toEqual({ token: alice(2) });
	});

	it('gives a token first rotated after a restart no newer pair, and never sends it again', async () => {
		const b = browser();
		await b.signIn('alice');
		restart(b);
		expired.add(alice(1));
		await b.start('GET', 'kg/nodes').response; // never arrives

		// Its expiry is not known here: no grace period (round 4, finding 5)
		const late = b.start('GET', 'kg/nodes');
		const res = await late.response;

		expect(res.status).toBe(409);
		expect(res.headers.get(SIGN_IN_ENDED_HEADER)).toBe('true');
		expect(late.setCookies()).toEqual([]);
		expect(refreshesSent).toEqual(['alice-refresh-1']);
		expect(reusedTokens).toEqual([]);
	});
});

describe('review round 4 of !38 (X-03)', () => {
	// The proxy process restarts and the browser no longer has the access token cookie: the
	// proxy cannot tell whose request it is
	const restartWithoutAccess = (b: ReturnType<typeof browser>) => {
		forgetSignInTokens(b.jar.get('session_id'));
		b.jar.delete(`api_token_${b.jar.get('session_id')}`);
	};

	it('only renews the tokens of a request whose user it cannot tell, which the user sends again', async () => {
		const b = browser();
		await b.signIn('alice');
		restartWithoutAccess(b);

		const res = await b.send('POST', 'kg/node', {});

		expect(res.status).toBe(503);
		expect(res.headers.get(TOKENS_RENEWED_HEADER)).toBe('true');
		expect(backendUrls.some((url) => url.includes('/kg/node'))).toBe(false);
		expect(b.token()).toBe(alice(2));
		expect(b.refresh()).toBe('alice-refresh-2');

		// Sent once more by the user, with the new tokens and without another refresh
		expect(await (await b.send('POST', 'kg/node', {})).json()).toEqual({ token: alice(2) });
		expect(refreshesSent).toEqual(['alice-refresh-1']);
		expect(tokensSent).toEqual([alice(2)]);
	});

	it('sends no write whose user it learnt while a switch of that user ran (finding 2)', async () => {
		const first = browser();
		await first.signIn('alice');
		const second = browser();
		await second.signIn('alice');
		restartWithoutAccess(first);
		const hold = holdNextRefresh();

		const write = first.start('POST', 'kg/node', {});
		await hold.requested.promise;
		expect((await second.send('POST', 'ws/switch?workspace_name=ws-b')).status).toBe(200);
		hold.release.resolve();
		const res = await write.response;
		write.arrive();

		expect(res.status).toBe(503);
		expect(backendUrls.some((url) => url.includes('/kg/node'))).toBe(false);
		expect(first.refresh()).toBe('alice-refresh-3');
	});

	it('sets no token cookies when the sign-in ends during the renewal (finding 12)', async () => {
		const b = browser();
		await b.signIn('alice');
		restartWithoutAccess(b);
		const hold = holdNextRefresh();

		const write = b.start('POST', 'kg/node', {});
		await hold.requested.promise;
		await b.signOut();
		hold.release.resolve();
		const res = await write.response;
		write.arrive();

		expect(res.status).toBe(409);
		expect(res.headers.get(SIGN_IN_ENDED_HEADER)).toBe('true');
		expect(write.setCookies()).toEqual([]);
		expect(b.tokenCookies()).toEqual([]);
		expect(backendUrls.some((url) => url.includes('/kg/node'))).toBe(false);
	});
});

describe('review round 5 of !38 (X-03, decision 24)', () => {
	const restartWithoutAccess = (b: ReturnType<typeof browser>) => {
		forgetSignInTokens(b.jar.get('session_id'));
		b.jar.delete(`api_token_${b.jar.get('session_id')}`);
	};

	it('answers a 401 to the first use of a just renewed pair as a backend failure, keeping it (finding 13)', async () => {
		const b = browser();
		await b.signIn('alice');
		restartWithoutAccess(b);
		expect((await b.send('POST', 'kg/node', {})).status).toBe(503);
		expired.add(alice(2));

		const retry = b.start('POST', 'kg/node', {});
		const res = await retry.response;
		retry.arrive();

		expect(res.status).toBe(502);
		expect(retry.setCookies()).toEqual([]);
		expect(refreshesSent).toEqual(['alice-refresh-1']);
		expect(b.token()).toBe(alice(2));
		expect(b.refresh()).toBe('alice-refresh-2');
	});

	it('refreshes as usual when the just renewed access token is past its lifetime (round 6 follow-up)', async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		const b = browser();
		await b.signIn('alice');
		restartWithoutAccess(b);
		expect((await b.send('POST', 'kg/node', {})).status).toBe(503);
		vi.setSystemTime(Date.now() + 1_801_000);
		expired.add(alice(2));

		expect(await (await b.send('POST', 'kg/node', {})).json()).toEqual({ token: alice(3) });
		expect(refreshesSent).toEqual(['alice-refresh-1', 'alice-refresh-2']);
	});

	it('ends the recorded successor at sign-out when the browser missed the renewal after a restart (finding 15)', async () => {
		const b = browser();
		await b.signIn('alice');
		restartWithoutAccess(b);
		await b.start('POST', 'kg/node', {}).response; // never arrives

		const out = b.start('POST', 'logout');
		expect((await out.response).status).toBe(200);
		out.arrive();

		expect(logoutsSent).toEqual(['alice-refresh-2']);
		expect(accessTokens.get(alice(2))?.ended).toBe(true);
		expect(out.setCookies()).toEqual([]);
		expect(b.tokenCookies()).toEqual([]);
	});
});

describe('refresh state of the proxy process (X-03)', () => {
	it('forgets a sign-in’s refresh state when it ends', async () => {
		const before = rememberedRefreshes();
		const b = browser();
		await b.signIn('alice');
		expired.add(alice(1));
		await b.send('GET', 'kg/nodes');
		expect(rememberedRefreshes()).toBe(before + 1);

		await b.signOut();

		expect(rememberedRefreshes()).toBe(before);
	});

	it('forgets it once the newest refresh token has expired', async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		const b = browser();
		await b.signIn('alice');
		expired.add(alice(1));
		await b.send('GET', 'kg/nodes');
		expect(rememberedRefreshes()).toBeGreaterThan(0);

		// Also past what earlier tests left with a clock set ahead
		vi.setSystemTime(Date.now() + 3 * 28_800_000);

		expect(rememberedRefreshes()).toBe(0);
	});
});

describe('token refresh and a newer sign-in (FE-11)', () => {
	it.each([
		['alice signs out and bob signs in', true],
		['bob signs in over alice’s sign-in', false]
	])(
		'a refresh for alice finishing after %s does not replace bob’s tokens',
		async (_, signOutFirst) => {
			const b = browser();
			await b.signIn('alice');
			expired.add(alice(1));
			const refresh = holdNextRefresh();

			const aliceRequest = b.start('GET', 'kg/nodes');
			await refresh.requested.promise;
			if (signOutFirst) await b.signOut();
			expect((await b.signIn('bob')).status).toBe(200);
			refresh.release.resolve();
			const res = await aliceRequest.response;
			aliceRequest.arrive();

			// The page drops this answer without signing out (authenticatedFetch)
			expect(res.status).toBe(409);
			expect(res.headers.get(SIGN_IN_ENDED_HEADER)).toBe('true');
			expect(aliceRequest.setCookies()).toEqual([]);
			expect(b.tokenCookies()).toEqual(b.ownTokenCookies());
			expect(b.token()).toBe(bob(3));

			const next = await b.send('GET', 'kg/nodes');
			expect(await next.json()).toEqual({ token: bob(3) });
			expect(tokensSent).not.toContain(alice(2));
		}
	);

	it('answers a refused refresh after a newer sign-in without a 401', async () => {
		const b = browser();
		await b.signIn('alice');
		expired.add(alice(1));
		const refresh = holdNextRefresh();
		refreshAnswer = () => json({ detail: 'refused' }, 401);

		const aliceRequest = b.start('GET', 'kg/nodes');
		await refresh.requested.promise;
		await b.signIn('bob');
		refresh.release.resolve();
		const res = await aliceRequest.response;

		// A 401 would make a tab that did not see bob's sign-in sign the browser out
		expect(res.status).toBe(409);
		expect(res.headers.get(SIGN_IN_ENDED_HEADER)).toBe('true');
	});

	it('neither stores the new tokens nor answers when the sign-in ends during the retry', async () => {
		const b = browser();
		await b.signIn('alice');
		expired.add(alice(1));
		holdRetry = { requested: deferred(), release: deferred() };
		const retry = holdRetry;

		const aliceRequest = b.start('GET', 'kg/nodes');
		await retry.requested.promise;
		await b.signOut();
		await b.signIn('bob');
		retry.release.resolve();
		const res = await aliceRequest.response;
		aliceRequest.arrive();

		expect(res.status).toBe(409);
		expect(res.headers.get(SIGN_IN_ENDED_HEADER)).toBe('true');
		expect(JSON.stringify(await res.json())).not.toContain('alice');
		expect(aliceRequest.setCookies()).toEqual([]);
		expect(b.token()).toBe(bob(3));
	});

	it('keeps bob’s tokens when a refresh of alice reaches the browser after bob signed in', async () => {
		// The refresh's answer is still on its way (or another proxy process refreshed) when
		// bob signs in, so the proxy could not refuse it
		const b = browser();
		await b.signIn('alice');
		expired.add(alice(1));
		const aliceRequest = b.start('GET', 'kg/nodes');
		expect((await aliceRequest.response).status).toBe(200);
		await b.signIn('bob');
		aliceRequest.arrive();
		expect(b.token()).toBe(bob(3));

		const next = await b.send('GET', 'kg/nodes');

		expect(await next.json()).toEqual({ token: bob(3) });
		// Alice's tokens do not stay in the browser
		expect(b.tokenCookies()).toEqual(b.ownTokenCookies());
	});
});

describe('sign-in ids (FE-11)', () => {
	it('each sign-in gets its own id and token cookies, and sign-out removes the tokens', async () => {
		const b = browser();
		await b.signIn('alice');
		const first = b.jar.get('session_id');
		expect(first).toBeTruthy();
		expect(b.options.get('session_id')).toMatchObject({ httpOnly: true });

		await b.signIn('alice');
		expect(b.jar.get('session_id')).not.toBe(first);
		expect(b.tokenCookies()).toEqual(b.ownTokenCookies());

		await b.signOut();
		expect(b.tokenCookies()).toEqual([]);
	});

	it('remembers only sign-ins with requests in progress', async () => {
		const before = rememberedSignIns();
		const b = browser();
		await b.signIn('alice');
		await b.send('GET', 'kg/nodes');
		expect(rememberedSignIns()).toBe(before);

		await b.signOut();
		await browser({ session_id: '00000000-0000-4000-8000-000000000000' }).signOut();
		expect(rememberedSignIns()).toBe(before);
	});
});
