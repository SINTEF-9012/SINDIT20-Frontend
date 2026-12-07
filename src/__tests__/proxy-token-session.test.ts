import { describe, it, vi, expect, beforeEach, afterEach } from 'vitest';
import { GET, POST } from '../routes/api/proxy/+server';
import { rememberedSignIns } from '$lib/server/proxy-sessions';
import { SIGN_IN_ENDED_HEADER } from '$lib/errors';

// FE-11: a token renewal finishes in the response to the request that needed it, and the
// browser stores that response's cookies whenever it arrives. A renewal for an earlier
// sign-in must not leave its account's token in place of a newer sign-in's. The backend is
// mocked; the browser is a cookie jar that sends the cookies it holds when a request starts
// and stores a response's cookies when it arrives.

vi.mock('$env/dynamic/public', () => ({
	env: { PUBLIC_SINDIT_BACKEND_API: 'http://backend.test' }
}));

type CookieOptions = { maxAge?: number; httpOnly?: boolean };

function deferred() {
	let resolve!: () => void;
	const promise = new Promise<void>((res) => (resolve = res));
	return { promise, resolve };
}

const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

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
			headers: { 'Content-Type': 'application/json' },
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

	return {
		jar,
		options,
		// The token cookie of the current sign-in
		token: () => jar.get(`api_token_${jar.get('session_id')}`),
		tokenCookies: () => [...jar.keys()].filter((name) => name.startsWith('api_token')),
		start,
		send,
		signIn: (username: string) =>
			send('POST', 'login', { username, password: 'not-a-real-password' }),
		signOut: () => send('POST', 'logout')
	};
}

// The backend: /token issues `<user>-token-<n>`; tokens in `expired` get 401; other calls
// answer with the token they were sent with. `holdToken(user)` holds that user's next renewal.
let issued: Record<string, number>;
let expired: Set<string>;
let held: Map<
	string,
	{ requested: ReturnType<typeof deferred>; release: ReturnType<typeof deferred> }
>;
let holdRetry: {
	requested: ReturnType<typeof deferred>;
	release: ReturnType<typeof deferred>;
} | null;
let tokensSent: string[];
let rejectToken: Set<string>;

function holdToken(user: string) {
	const hold = { requested: deferred(), release: deferred() };
	held.set(user, hold);
	return hold;
}

beforeEach(() => {
	issued = {};
	expired = new Set();
	held = new Map();
	holdRetry = null;
	tokensSent = [];
	rejectToken = new Set();
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: string, init?: RequestInit) => {
			const path = new URL(url).pathname;
			if (path === '/token') {
				const user = new URLSearchParams(String(init?.body)).get('username')!;
				const hold = held.get(user);
				if (hold) {
					held.delete(user);
					hold.requested.resolve();
					await hold.release.promise;
				}
				if (rejectToken.has(user)) {
					rejectToken.delete(user);
					return json({ detail: 'rejected' }, 401);
				}
				issued[user] = (issued[user] ?? 0) + 1;
				return json({ access_token: `${user}-token-${issued[user]}`, token_type: 'bearer' });
			}
			const token = new Headers(init?.headers).get('Authorization')!.replace('Bearer ', '');
			tokensSent.push(token);
			if (expired.has(token)) return json({ detail: 'expired' }, 401);
			if (holdRetry && token.endsWith('-token-2')) {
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
	vi.useRealTimers();
});

describe('token renewal and a newer sign-in (FE-11)', () => {
	it.each([
		['alice signs out and bob signs in', true],
		['bob signs in over alice’s sign-in', false]
	])(
		'a renewal for alice finishing after %s does not replace bob’s token',
		async (_, signOutFirst) => {
			const b = browser();
			await b.signIn('alice');
			expired.add('alice-token-1');
			const renewal = holdToken('alice');

			const aliceRequest = b.start('GET', 'kg/nodes');
			await renewal.requested.promise;
			if (signOutFirst) await b.signOut();
			expect((await b.signIn('bob')).status).toBe(200);
			renewal.release.resolve();
			const res = await aliceRequest.response;
			aliceRequest.arrive();

			// The page drops this answer without signing out (authenticatedFetch)
			expect(res.status).toBe(409);
			expect(res.headers.get(SIGN_IN_ENDED_HEADER)).toBe('true');
			expect(aliceRequest.setCookies()).toEqual([]);
			expect(b.tokenCookies()).toEqual([`api_token_${b.jar.get('session_id')}`]);
			expect(b.token()).toBe('bob-token-1');

			const next = await b.send('GET', 'kg/nodes');
			expect(await next.json()).toEqual({ token: 'bob-token-1' });
			expect(issued.bob).toBe(1);
			expect(tokensSent.filter((t) => t.startsWith('alice'))).toEqual(['alice-token-1']);
		}
	);

	it('answers a credential rejection after a newer sign-in without a 401', async () => {
		const b = browser();
		await b.signIn('alice');
		expired.add('alice-token-1');
		const renewal = holdToken('alice');
		rejectToken.add('alice');

		const aliceRequest = b.start('GET', 'kg/nodes');
		await renewal.requested.promise;
		await b.signIn('bob');
		renewal.release.resolve();
		const res = await aliceRequest.response;

		// A 401 would make a tab that did not see bob's sign-in sign the browser out
		expect(res.status).toBe(409);
		expect(res.headers.get(SIGN_IN_ENDED_HEADER)).toBe('true');
	});

	it('neither stores the renewed token nor answers when the sign-in ends during the retry', async () => {
		const b = browser();
		await b.signIn('alice');
		expired.add('alice-token-1');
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
		expect(b.token()).toBe('bob-token-1');
	});

	it('keeps bob’s token when a renewal of alice reaches the browser after bob signed in', async () => {
		// The renewal's answer is still on its way (or another proxy process renewed) when
		// bob signs in, so the proxy could not refuse it
		const b = browser();
		await b.signIn('alice');
		expired.add('alice-token-1');
		const aliceRequest = b.start('GET', 'kg/nodes');
		expect((await aliceRequest.response).status).toBe(200);
		await b.signIn('bob');
		aliceRequest.arrive();
		expect(b.token()).toBe('bob-token-1');

		const next = await b.send('GET', 'kg/nodes');

		expect(await next.json()).toEqual({ token: 'bob-token-1' });
		expect(issued.bob).toBe(1);
		// Alice's token does not stay in the browser
		expect(b.tokenCookies()).toEqual([`api_token_${b.jar.get('session_id')}`]);
	});

	it('keeps bob’s token when a renewal by an earlier version of the proxy arrives late', async () => {
		// An earlier version stores renewed tokens in `api_token`
		const b = browser();
		await b.signIn('bob');
		b.jar.set('api_token', 'alice-token-9');

		const next = await b.send('GET', 'kg/nodes');

		expect(await next.json()).toEqual({ token: 'bob-token-1' });
		expect(b.jar.has('api_token')).toBe(false);
	});

	it('keeps renewing for the same sign-in as before', async () => {
		const b = browser();
		await b.signIn('alice');
		expired.add('alice-token-1');

		const res = await b.send('GET', 'kg/nodes');

		expect(await res.json()).toEqual({ token: 'alice-token-2' });
		expect(b.token()).toBe('alice-token-2');
		expect(tokensSent).toEqual(['alice-token-1', 'alice-token-2']);
	});

	it('keeps using the token of a session signed in before sign-in ids', async () => {
		const b = browser({
			session_username: 'alice',
			session_password: 'not-a-real-password',
			api_token: 'alice-token-0'
		});

		const res = await b.send('GET', 'kg/nodes');

		expect(await res.json()).toEqual({ token: 'alice-token-0' });
	});

	it('keeps bob’s token when a renewal of such a session arrives after bob signed in', async () => {
		const b = browser({
			session_username: 'alice',
			session_password: 'not-a-real-password',
			api_token: 'alice-token-0'
		});
		expired.add('alice-token-0');
		const aliceRequest = b.start('GET', 'kg/nodes');
		await aliceRequest.response;
		await b.signIn('bob');
		aliceRequest.arrive();

		const next = await b.send('GET', 'kg/nodes');

		expect(await next.json()).toEqual({ token: 'bob-token-1' });
	});
});

describe('sign-in ids (FE-11)', () => {
	it('each sign-in gets its own id and token cookie, and sign-out removes them', async () => {
		const b = browser();
		await b.signIn('alice');
		const first = b.jar.get('session_id');
		expect(first).toBeTruthy();
		expect(b.options.get('session_id')).toMatchObject({ httpOnly: true });
		expect(b.options.get(`api_token_${first}`)).toMatchObject({ httpOnly: true });
		expect(b.token()).toBe('alice-token-1');

		await b.signIn('alice');
		expect(b.jar.get('session_id')).not.toBe(first);
		expect(b.tokenCookies()).toEqual([`api_token_${b.jar.get('session_id')}`]);

		await b.signOut();
		expect(b.jar.has('session_id')).toBe(false);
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
