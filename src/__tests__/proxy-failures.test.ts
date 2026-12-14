import { describe, it, vi, expect, beforeEach, afterEach } from 'vitest';
import { GET, POST, DELETE } from '../routes/api/proxy/+server';
import { authenticatedFetch } from '$lib/api-client';
import { provideTabSignIn } from '$lib/tab-sign-in';
import { get, type Readable } from 'svelte/store';
import { signInCookies } from './harness/sign-in-cookies';
import { storedProfile } from './harness/stored-profile';

// FE-09: backend outages, timeouts and answers that are not JSON give the page a 502/504
// with a generic message instead of an unhandled error or a request that never ends.
// FE-10: only a 401 ends the session; a failing or slow token service during renewal and
// a failing session check keep the user signed in.
// FE-45: proxy logs name the path, never the query.

const BACKEND = 'http://backend.test';
const STORAGE_KEY = 'sindit_auth_user';
// A proxy sign-in id (made up, F10.2b)
const SIGN_IN_ID = '00000000-0000-4000-8000-0000000000a1';

vi.mock('$env/dynamic/public', () => ({
	env: { PUBLIC_SINDIT_BACKEND_API: 'http://backend.test' }
}));

vi.mock('$app/environment', () => ({ browser: true }));
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));

vi.mock('$lib/components/states/toast-state.svelte', () => ({
	// A plain function: restoreAllMocks() in afterEach must not reset it
	getToastState: () => ({ add: () => {} })
}));

vi.mock('svelte', async (importOriginal) => ({
	...(await importOriginal<typeof import('svelte')>()),
	setContext: vi.fn(),
	getContext: vi.fn()
}));

function jsonResponse(body: unknown, status = 200) {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'Content-Type': 'application/json' }
	});
}

function htmlResponse(status: number) {
	return new Response('<html><body>Bad Gateway</body></html>', {
		status,
		headers: { 'Content-Type': 'text/html' }
	});
}

// A sign-in of alice whose access token is `old-token`
function cookieJar() {
	const jar = new Map(
		Object.entries(signInCookies('alice', { access: 'old-token', refresh: 'test-refresh' }))
	);
	const id = jar.get('session_id');
	return {
		jar,
		access: () => jar.get(`api_token_${id}`),
		refresh: () => jar.get(`refresh_token_${id}`),
		get: (name: string) => jar.get(name),
		getAll: () => [...jar].map(([name, value]) => ({ name, value })),
		set: vi.fn((name: string, value: string, options?: { maxAge?: number }) => {
			if (options?.maxAge === 0) jar.delete(name);
			else jar.set(name, value);
		})
	};
}

// A fetch that only settles when its request is aborted, like a backend that never answers.
function hangingFetch() {
	return vi.fn(
		(_url: string, init?: RequestInit) =>
			new Promise<Response>((_, reject) => {
				init?.signal?.addEventListener('abort', () =>
					reject(new DOMException('This operation was aborted', 'AbortError'))
				);
			})
	);
}

// A response whose headers arrive but whose body never finishes (it fails only when
// the request is aborted).
function stalledBodyResponse(status: number, init?: RequestInit) {
	const body = new ReadableStream({
		start(controller) {
			init?.signal?.addEventListener('abort', () =>
				controller.error(new DOMException('This operation was aborted', 'AbortError'))
			);
		}
	});
	return new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
}

const HANDLERS = { GET, POST, DELETE } as const;

async function callProxy(
	method: keyof typeof HANDLERS,
	pagePath: string,
	cookies = cookieJar(),
	body?: string
) {
	const url = new URL(pagePath, 'http://frontend.test');
	// The page names its own sign-in (F11.1)
	const headers = { 'x-sindit-sign-in': cookies.get('session_id') ?? '' };
	const request = new Request(url, { method, body, headers });
	return HANDLERS[method]({ request, cookies, url } as never);
}

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe('proxy upstream failures (FE-09)', () => {
	it('returns 502 with a generic message when the backend is down', async () => {
		vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed')));

		const res = await callProxy('GET', '/api/proxy?endpoint=kg/nodes');

		expect(res.status).toBe(502);
		const text = await res.text();
		expect(JSON.parse(text).error).toMatch(/not reachable/);
		expect(text).not.toContain(BACKEND);
		expect(text).not.toContain('fetch failed');
	});

	it.each([200, 500])(
		'returns 502 when the backend answers %i with an HTML page',
		async (status) => {
			vi.stubGlobal('fetch', vi.fn().mockResolvedValue(htmlResponse(status)));

			const res = await callProxy('GET', '/api/proxy?endpoint=kg/nodes');

			expect(res.status).toBe(502);
			const text = await res.text();
			expect(JSON.parse(text).error).toMatch(/invalid response/);
			expect(text).not.toContain('<html>');
		}
	);

	it('passes a 204 without a body through', async () => {
		const backendFetch = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
		vi.stubGlobal('fetch', backendFetch);

		const res = await callProxy(
			'DELETE',
			'/api/proxy?endpoint=kg/node?node_uri=http%3A%2F%2Fx.test%2Fn'
		);

		expect(res.status).toBe(204);
		expect(await res.text()).toBe('');
		expect(backendFetch).toHaveBeenCalledTimes(1);
	});

	it('passes a JSON error answer through with its status', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ detail: 'missing' }, 404)));

		const res = await callProxy('GET', '/api/proxy?endpoint=kg/nodes');

		expect(res.status).toBe(404);
		expect(await res.json()).toEqual({ detail: 'missing' });
	});

	it('returns 504 when the backend does not answer within the time limit', async () => {
		vi.useFakeTimers();
		vi.stubGlobal('fetch', hangingFetch());

		const pending = callProxy('GET', '/api/proxy?endpoint=kg/nodes');
		await vi.advanceTimersByTimeAsync(60_000);
		const res = await pending;

		expect(res.status).toBe(504);
		expect((await res.json()).error).toMatch(/did not respond in time/);
	});

	it('returns 504 when the backend sends headers but the body does not finish in time', async () => {
		vi.useFakeTimers();
		vi.stubGlobal(
			'fetch',
			vi.fn(async (_url: string, init?: RequestInit) => ({
				status: 200,
				ok: true,
				text: () =>
					new Promise<string>((_, reject) => {
						init?.signal?.addEventListener('abort', () =>
							reject(new DOMException('This operation was aborted', 'AbortError'))
						);
					})
			}))
		);

		const pending = callProxy('GET', '/api/proxy?endpoint=kg/nodes');
		await vi.advanceTimersByTimeAsync(60_000);
		const res = await pending;

		expect(res.status).toBe(504);
	});

	// Not 503, which is the backend's own answer for a database that is down (F8.5)
	it.each(['health/live', 'health/ready'])(
		'answers 504 for a %s check the backend does not answer in time',
		async (path) => {
			vi.useFakeTimers();
			vi.stubGlobal('fetch', hangingFetch());
			const cookies = { get: () => undefined, set: vi.fn() };

			const pending = callProxy('GET', `/api/proxy?endpoint=${path}`, cookies as never);
			await vi.advanceTimersByTimeAsync(5_000);
			const res = await pending;

			expect(res.status).toBe(504);
		}
	);

	it.each(['health/live', 'health/ready'])(
		'answers 502 for a %s check when the backend is down',
		async (path) => {
			vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed')));
			const cookies = { get: () => undefined, set: vi.fn() };

			const res = await callProxy('GET', `/api/proxy?endpoint=${path}`, cookies as never);

			expect(res.status).toBe(502);
		}
	);

	it('passes a 503 on without waiting for a body that never finishes', async () => {
		vi.useFakeTimers();
		vi.stubGlobal(
			'fetch',
			vi.fn(async (_url: string, init?: RequestInit) => stalledBodyResponse(503, init))
		);
		const cookies = { get: () => undefined, set: vi.fn() };

		let res: Response | undefined;
		void callProxy('GET', '/api/proxy?endpoint=health/ready', cookies as never).then(
			(r) => (res = r)
		);
		await vi.advanceTimersByTimeAsync(0);

		expect(res?.status).toBe(503);
	});

	it.each([
		['health/ready', () => Promise.resolve(new Response(null, { status: 204 }))],
		['health/ready', () => Promise.reject(new TypeError('fetch failed'))],
		['health/live', () => Promise.resolve(new Response(null, { status: 204 }))]
	])('answers %s with Cache-Control: no-store', async (path, answer) => {
		vi.stubGlobal('fetch', vi.fn(answer));
		const cookies = { get: () => undefined, set: vi.fn() };

		const res = await callProxy('GET', `/api/proxy?endpoint=${path}`, cookies as never);

		expect(res.headers.get('Cache-Control')).toBe('no-store');
	});

	it.each([204, 503])("passes the backend's %i to health/ready on", async (status) => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status })));
		const cookies = { get: () => undefined, set: vi.fn() };

		const res = await callProxy('GET', '/api/proxy?endpoint=health/ready', cookies as never);

		expect(res.status).toBe(status);
	});

	it('returns 502 for openapi.json when the backend is down', async () => {
		vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed')));
		const cookies = { get: () => undefined, set: vi.fn() };

		const res = await callProxy('GET', '/api/proxy?endpoint=openapi.json', cookies as never);

		expect(res.status).toBe(502);
	});

	it('returns 502 when a POST body cannot be delivered', async () => {
		vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed')));

		const res = await callProxy(
			'POST',
			'/api/proxy?endpoint=kg/asset',
			cookieJar(),
			JSON.stringify({ uri: 'http://x.test/a' })
		);

		expect(res.status).toBe(502);
	});
});

describe('token renewal failures (FE-10)', () => {
	// The backend rejects the old token; `token` decides how the token endpoint answers.
	function backendWithExpiredToken(token: () => Promise<Response>) {
		return vi.fn(async (url: string, init?: RequestInit) => {
			if (url === `${BACKEND}/token/refresh`) return token();
			const auth = new Headers(init?.headers).get('Authorization');
			if (auth === 'Bearer old-token') return jsonResponse({ detail: 'expired' }, 401);
			return jsonResponse([{ uri: 'n1' }]);
		});
	}

	it.each([
		['answers 500', () => Promise.resolve(jsonResponse({ detail: 'boom' }, 500)), 502],
		['answers 503', () => Promise.resolve(jsonResponse({ detail: 'unavailable' }, 503)), 503],
		['answers 503 with an HTML page', () => Promise.resolve(htmlResponse(503)), 503],
		['is unreachable', () => Promise.reject(new TypeError('fetch failed')), 502],
		[
			'answers 200 without a token',
			() => Promise.resolve(jsonResponse({ token_type: 'bearer' })),
			502
		],
		[
			'answers 200 without a refresh token',
			() => Promise.resolve(jsonResponse({ access_token: 'new-token', token_type: 'bearer' })),
			502
		]
	])('keeps the session when the refresh endpoint %s', async (_, token, status) => {
		vi.stubGlobal('fetch', backendWithExpiredToken(token));
		const cookies = cookieJar();

		const res = await callProxy('GET', '/api/proxy?endpoint=kg/nodes', cookies);

		expect(res.status).toBe(status);
		expect(cookies.set).not.toHaveBeenCalled();
		expect(cookies.access()).toBe('old-token');
	});

	it('returns 504 and keeps the session when the refresh endpoint does not answer in time', async () => {
		vi.useFakeTimers();
		const hanging = hangingFetch();
		vi.stubGlobal(
			'fetch',
			vi.fn((url: string, init?: RequestInit) =>
				url === `${BACKEND}/token/refresh`
					? hanging(url, init)
					: Promise.resolve(jsonResponse({ detail: 'expired' }, 401))
			)
		);
		const cookies = cookieJar();

		const pending = callProxy('GET', '/api/proxy?endpoint=kg/nodes', cookies);
		await vi.advanceTimersByTimeAsync(15_000);
		const res = await pending;

		expect(res.status).toBe(504);
		expect(cookies.set).not.toHaveBeenCalled();
	});

	it('ends the session when the refresh endpoint rejects the refresh token', async () => {
		vi.stubGlobal(
			'fetch',
			backendWithExpiredToken(() => Promise.resolve(jsonResponse({ detail: 'no' }, 401)))
		);
		const cookies = cookieJar();

		const res = await callProxy('GET', '/api/proxy?endpoint=kg/nodes', cookies);

		expect(res.status).toBe(401);
		expect(cookies.access()).toBeUndefined();
		expect(cookies.refresh()).toBeUndefined();
	});

	it('renews the token and retries as before', async () => {
		const backend = backendWithExpiredToken(() =>
			Promise.resolve(
				jsonResponse({
					access_token: 'new-token',
					refresh_token: 'next-refresh',
					token_type: 'bearer'
				})
			)
		);
		vi.stubGlobal('fetch', backend);
		const cookies = cookieJar();

		const res = await callProxy('GET', '/api/proxy?endpoint=kg/nodes', cookies);

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual([{ uri: 'n1' }]);
		expect(cookies.access()).toBe('new-token');
		expect(backend).toHaveBeenCalledTimes(3);
	});

	it('returns 502 when the backend goes down between renewal and retry', async () => {
		let calls = 0;
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string) => {
				if (url === `${BACKEND}/token/refresh`) {
					return jsonResponse({
						access_token: 'new-token',
						refresh_token: 'next-refresh',
						token_type: 'bearer'
					});
				}
				calls += 1;
				if (calls === 1) return jsonResponse({ detail: 'expired' }, 401);
				throw new TypeError('fetch failed');
			})
		);

		const cookies = cookieJar();

		const res = await callProxy('GET', '/api/proxy?endpoint=kg/nodes', cookies);

		expect(res.status).toBe(502);
		// The renewal itself succeeded: its token is kept for the next request.
		expect(cookies.access()).toBe('new-token');
	});

	it('returns 502 without another retry when the backend rejects the renewed token too', async () => {
		const backend = vi.fn(async (url: string) =>
			url === `${BACKEND}/token/refresh`
				? jsonResponse({
						access_token: 'new-token',
						refresh_token: 'next-refresh',
						token_type: 'bearer'
					})
				: jsonResponse({ detail: 'Could not validate credentials' }, 401)
		);
		vi.stubGlobal('fetch', backend);

		const res = await callProxy('GET', '/api/proxy?endpoint=kg/nodes');

		expect(res.status).toBe(502);
		expect(backend).toHaveBeenCalledTimes(3);
	});

	it('ends the session on a 403 from the refresh endpoint even if its body never finishes', async () => {
		vi.useFakeTimers();
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string, init?: RequestInit) =>
				url === `${BACKEND}/token/refresh`
					? stalledBodyResponse(403, init)
					: jsonResponse({ detail: 'expired' }, 401)
			)
		);
		const cookies = cookieJar();

		const pending = callProxy('GET', '/api/proxy?endpoint=kg/nodes', cookies);
		await vi.advanceTimersByTimeAsync(15_000);
		const res = await pending;

		expect(res.status).toBe(401);
		expect(cookies.access()).toBeUndefined();
	});

	it('renews the token on a backend 401 even if its body never finishes', async () => {
		vi.useFakeTimers();
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string, init?: RequestInit) => {
				if (url === `${BACKEND}/token/refresh`) {
					return jsonResponse({
						access_token: 'new-token',
						refresh_token: 'next-refresh',
						token_type: 'bearer'
					});
				}
				const auth = new Headers(init?.headers).get('Authorization');
				return auth === 'Bearer old-token'
					? stalledBodyResponse(401, init)
					: jsonResponse([{ uri: 'n1' }]);
			})
		);

		const pending = callProxy('GET', '/api/proxy?endpoint=kg/nodes');
		await vi.advanceTimersByTimeAsync(60_000);
		const res = await pending;

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual([{ uri: 'n1' }]);
	});

	describe('seen from the page (authenticatedFetch through the proxy)', () => {
		// Page requests to /api/proxy go to the proxy handler; the proxy's own requests go
		// to `backend`.
		function wire(backend: (url: string, init?: RequestInit) => Promise<Response>) {
			const cookies = cookieJar();
			vi.stubGlobal(
				'fetch',
				vi.fn(async (input: string, init?: RequestInit) => {
					if (input.startsWith('/api/proxy')) {
						return callProxy('GET', input, cookies);
					}
					return backend(input, init);
				})
			);
			const unauthorized = vi.fn();
			window.addEventListener('sindit:unauthorized', unauthorized);
			return { cookies, unauthorized };
		}

		beforeEach(() => {
			localStorage.setItem(STORAGE_KEY, storedProfile({ username: 'alice' }));
		});

		afterEach(() => {
			localStorage.clear();
		});

		it('a 500 during renewal keeps the session', async () => {
			const { unauthorized } = wire(
				backendWithExpiredToken(() => Promise.resolve(jsonResponse({ detail: 'boom' }, 500)))
			);

			const res = await authenticatedFetch('/api/proxy?endpoint=kg/nodes');

			expect(res.status).toBe(502);
			expect(unauthorized).not.toHaveBeenCalled();
			expect(localStorage.getItem(STORAGE_KEY)).not.toBeNull();
			window.removeEventListener('sindit:unauthorized', unauthorized);
		});

		it('a backend that rejects the renewed token does not sign out', async () => {
			const { unauthorized } = wire(async (url: string) =>
				url === `${BACKEND}/token/refresh`
					? jsonResponse({
							access_token: 'new-token',
							refresh_token: 'next-refresh',
							token_type: 'bearer'
						})
					: jsonResponse({ detail: 'Could not validate credentials' }, 401)
			);

			const res = await authenticatedFetch('/api/proxy?endpoint=kg/nodes');

			expect(res.status).toBe(502);
			expect(unauthorized).not.toHaveBeenCalled();
			expect(localStorage.getItem(STORAGE_KEY)).not.toBeNull();
			window.removeEventListener('sindit:unauthorized', unauthorized);
		});

		it('rejected credentials during renewal still sign out', async () => {
			const { unauthorized } = wire(
				backendWithExpiredToken(() => Promise.resolve(jsonResponse({ detail: 'no' }, 401)))
			);
			// The tab is signed in (made-up id; a signed-out tab's 401 signs nobody out, F11.8)
			const stop = provideTabSignIn(() => '00000000-0000-4000-8000-00000000000a');

			await expect(authenticatedFetch('/api/proxy?endpoint=kg/nodes')).rejects.toThrow(
				/Authentication required/
			);
			stop();
			expect(unauthorized).toHaveBeenCalledTimes(1);
			expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
			window.removeEventListener('sindit:unauthorized', unauthorized);
		});
	});
});

// A 503 is an outage (e.g. the backend's database is down), never a sign-out (F8.5)
describe('a 503 from a data route keeps the sign-in (F8.5)', () => {
	const unavailable = () => jsonResponse({ detail: 'The database is not available' }, 503);

	afterEach(() => {
		localStorage.clear();
	});

	it('the proxy passes it on without renewing or removing the tokens', async () => {
		const backend = vi.fn(async () => unavailable());
		vi.stubGlobal('fetch', backend);
		const cookies = cookieJar();
		const before = new Map(cookies.jar);

		const res = await callProxy('GET', '/api/proxy?endpoint=kg/nodes', cookies);

		expect(res.status).toBe(503);
		expect(await res.json()).toEqual({ detail: 'The database is not available' });
		expect(backend).toHaveBeenCalledTimes(1);
		expect(cookies.jar).toEqual(before);
	});

	it.each([
		['GET', 'kg/nodes'],
		['POST', 'kg/node']
	] as const)('the page stays signed in after a %s %s answered 503', async (method, path) => {
		const cookies = cookieJar();
		const before = new Map(cookies.jar);
		vi.stubGlobal(
			'fetch',
			vi.fn(async (input: string, init?: RequestInit) =>
				input.startsWith('/api/proxy')
					? callProxy(method, input, cookies, init?.body as string | undefined)
					: unavailable()
			)
		);
		localStorage.setItem(STORAGE_KEY, storedProfile({ username: 'alice' }));
		const unauthorized = vi.fn();
		window.addEventListener('sindit:unauthorized', unauthorized);
		try {
			const body = method === 'POST' ? JSON.stringify({ label: 'a' }) : undefined;
			const res = await authenticatedFetch(`/api/proxy?endpoint=${path}`, { method, body });

			expect(res.status).toBe(503);
			expect(unauthorized).not.toHaveBeenCalled();
			expect(localStorage.getItem(STORAGE_KEY)).not.toBeNull();
			expect(cookies.jar).toEqual(before);
		} finally {
			window.removeEventListener('sindit:unauthorized', unauthorized);
		}
	});
});

describe('session check on page load (FE-10)', () => {
	beforeEach(() => {
		localStorage.clear();
		vi.resetModules();
		localStorage.setItem(STORAGE_KEY, storedProfile({ username: 'alice' }));
	});

	afterEach(() => {
		localStorage.clear();
	});

	// Lets pending promise callbacks (the constructor's session check) run.
	const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

	function read(auth: { isAuthenticated: Readable<boolean>; user: Readable<unknown> }) {
		return { isAuthenticated: get(auth.isAuthenticated), user: get(auth.user) };
	}

	// Constructs the auth state with a saved profile; the constructor starts the check.
	async function checkedAuthState(pageFetch: ReturnType<typeof vi.fn>) {
		vi.stubGlobal('fetch', pageFetch);
		const { AuthState } = await import('$lib/components/states/auth.svelte');
		const auth = new AuthState();
		await settle();
		expect(pageFetch).toHaveBeenCalledTimes(1);
		return read(auth);
	}

	// A page fetch whose session check (ws/get) answers only when `answer` is called.
	// `loginAccepted: false` makes the proxy login reject the password.
	function deferredCheck({ loginAccepted = true } = {}) {
		let answer: (res: Response | Error) => void = () => {};
		const check = new Promise<Response>((resolve, reject) => {
			answer = (res) => (res instanceof Error ? reject(res) : resolve(res));
		});
		const pageFetch = vi.fn(async (input: string) => {
			if (input.includes('endpoint=ws/get')) return check;
			if (input.includes('endpoint=login')) {
				return loginAccepted
					? jsonResponse({ success: true, signIn: SIGN_IN_ID })
					: jsonResponse({ error: 'Invalid username or password' }, 401);
			}
			if (input.includes('endpoint=users/me')) return jsonResponse({ username: 'bob' });
			return jsonResponse({ success: true });
		});
		return { pageFetch, answer: (res: Response | Error) => answer(res) };
	}

	it('a check that fails after a sign-out does not sign the user back in', async () => {
		const { pageFetch, answer } = deferredCheck();
		vi.stubGlobal('fetch', pageFetch);
		const { AuthState } = await import('$lib/components/states/auth.svelte');
		const auth = new AuthState();

		// e.g. another request got a 401 and the layout signed out (sindit:unauthorized)
		await auth.signOut();
		answer(new TypeError('Failed to fetch'));
		await settle();

		expect(read(auth)).toEqual({ isAuthenticated: false, user: null });
		expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
	});

	it('a 401 from a check that started before a failed sign-in still signs out', async () => {
		const { pageFetch, answer } = deferredCheck({ loginAccepted: false });
		vi.stubGlobal('fetch', pageFetch);
		const { AuthState } = await import('$lib/components/states/auth.svelte');
		const auth = new AuthState();

		await auth.signIn('alice', 'wrong');
		answer(jsonResponse({ error: 'Not authenticated' }, 401));
		await settle();

		expect(read(auth)).toEqual({ isAuthenticated: false, user: null });
		expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
	});

	it('a 401 from a check that started before a new sign-in does not sign out', async () => {
		const { pageFetch, answer } = deferredCheck();
		vi.stubGlobal('fetch', pageFetch);
		const { AuthState } = await import('$lib/components/states/auth.svelte');
		const auth = new AuthState();

		await auth.signIn('bob', 'pw');
		answer(jsonResponse({ error: 'Not authenticated' }, 401));
		await settle();

		expect(read(auth)).toEqual({ isAuthenticated: true, user: { username: 'bob' } });
		expect(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}')).toEqual({
			username: 'bob',
			signIn: SIGN_IN_ID,
			marker: localStorage.getItem('sindit_canvas_pins_signin')
		});
	});

	it.each([500, 502, 503, 504])('stays signed in when the check answers %i', async (status) => {
		const state = await checkedAuthState(
			vi.fn().mockResolvedValue(jsonResponse({ error: 'unavailable' }, status))
		);

		expect(state.isAuthenticated).toBe(true);
		expect(state.user).toEqual({ username: 'alice' });
		expect(localStorage.getItem(STORAGE_KEY)).not.toBeNull();
	});

	it('stays signed in when the check gets no answer at all', async () => {
		const state = await checkedAuthState(
			vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
		);

		expect(state.isAuthenticated).toBe(true);
		expect(state.user).toEqual({ username: 'alice' });
		expect(localStorage.getItem(STORAGE_KEY)).not.toBeNull();
	});

	it('signs out when the check answers 401', async () => {
		const state = await checkedAuthState(
			vi.fn().mockResolvedValue(jsonResponse({ error: 'Not authenticated' }, 401))
		);

		expect(state.isAuthenticated).toBe(false);
		expect(state.user).toBeNull();
		expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
	});

	it('is signed in when the check succeeds', async () => {
		const state = await checkedAuthState(vi.fn().mockResolvedValue(jsonResponse({ name: 'ws' })));

		expect(state.isAuthenticated).toBe(true);
	});
});

describe('proxy logs (FE-45)', () => {
	const SECRET_TERM = 'private-search-term';
	const NODE_URI = 'http://example.org/plant/user-alice';

	function loggedText() {
		const spies = [
			vi.spyOn(console, 'log').mockImplementation(() => {}),
			vi.spyOn(console, 'info').mockImplementation(() => {}),
			vi.spyOn(console, 'warn').mockImplementation(() => {}),
			vi.spyOn(console, 'error').mockImplementation(() => {}),
			vi.spyOn(console, 'debug').mockImplementation(() => {})
		];
		return () =>
			spies
				.flatMap((spy) => spy.mock.calls.flat())
				.map((arg) => (arg instanceof URL ? arg.href : String(arg)))
				.join('\n');
	}

	const PAGE_PATHS = [
		`/api/proxy?endpoint=metamodel/search_unit&search_term=${SECRET_TERM}`,
		`/api/proxy?endpoint=kg/node?node_uri=${encodeURIComponent(NODE_URI)}&depth=1`
	];

	it.each(PAGE_PATHS)('logs the path only for GET %s', async (pagePath) => {
		const logs = loggedText();
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({})));

		await callProxy('GET', pagePath);

		const text = logs();
		expect(text).toContain(`${BACKEND}/`);
		expect(text).not.toContain(SECRET_TERM);
		expect(text).not.toContain('user-alice');
		expect(text).not.toContain('?');
	});

	it.each(PAGE_PATHS)('logs the path only when the backend fails for %s', async (pagePath) => {
		const logs = loggedText();
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(htmlResponse(500)));

		const res = await callProxy('GET', pagePath);

		expect(res.status).toBe(502);
		const text = logs();
		expect(text).toMatch(/failed: invalid/);
		expect(text).not.toContain(SECRET_TERM);
		expect(text).not.toContain('user-alice');
		expect(text).not.toContain('?');
	});
});
