import { describe, it, vi, expect, beforeEach, afterEach } from 'vitest';
import { GET, POST } from '../routes/api/proxy/+server';
import { rememberedSignIns } from '$lib/server/proxy-sessions';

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
			setCookies: () => toStore.map(([name]) => name),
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

			// The page of the earlier sign-in ignores this 401 (authenticatedFetch, FE-04)
			expect(res.status).toBe(401);
			expect(aliceRequest.setCookies()).not.toContain('api_token');
			expect(b.jar.get('api_token')).toBe('bob-token-1');

			const next = await b.send('GET', 'kg/nodes');
			expect(await next.json()).toEqual({ token: 'bob-token-1' });
			expect(tokensSent.filter((t) => t.startsWith('alice'))).toEqual(['alice-token-1']);
		}
	);

	it('does not set the renewed token when the sign-in ends during the retry', async () => {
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
		await aliceRequest.response;
		aliceRequest.arrive();

		expect(aliceRequest.setCookies()).not.toContain('api_token');
		expect(b.jar.get('api_token')).toBe('bob-token-1');
	});

	it('does not use a token of an earlier sign-in that reached the browser after the new one', async () => {
		// The renewal's answer is still on its way (or another proxy process renewed) when
		// bob signs in, so the proxy could not refuse it
		const b = browser();
		await b.signIn('alice');
		expired.add('alice-token-1');
		const aliceRequest = b.start('GET', 'kg/nodes');
		expect((await aliceRequest.response).status).toBe(200);
		await b.signIn('bob');
		aliceRequest.arrive();
		expect(b.jar.get('api_token')).toBe('alice-token-2');

		const next = await b.send('GET', 'kg/nodes');

		expect(await next.json()).toEqual({ token: 'bob-token-2' });
		expect(tokensSent.slice(-1)).toEqual(['bob-token-2']);
		expect(b.jar.get('api_token')).toBe('bob-token-2');
		expect(b.jar.get('api_token_session')).toBe(b.jar.get('session_id'));
	});

	it('keeps renewing for the same sign-in as before', async () => {
		const b = browser();
		await b.signIn('alice');
		expired.add('alice-token-1');

		const res = await b.send('GET', 'kg/nodes');

		expect(await res.json()).toEqual({ token: 'alice-token-2' });
		expect(b.jar.get('api_token')).toBe('alice-token-2');
		expect(b.jar.get('api_token_session')).toBe(b.jar.get('session_id'));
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

	it('marks a renewed token of such a session as belonging to no sign-in', async () => {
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

		expect(await next.json()).toEqual({ token: 'bob-token-2' });
	});
});

describe('sign-in ids (FE-11)', () => {
	it('each sign-in gets its own id in an HTTP-only cookie, and sign-out removes it', async () => {
		const b = browser();
		await b.signIn('alice');
		const first = b.jar.get('session_id');
		expect(first).toBeTruthy();
		expect(b.options.get('session_id')).toMatchObject({ httpOnly: true });
		expect(b.jar.get('api_token_session')).toBe(first);

		await b.signIn('alice');
		expect(b.jar.get('session_id')).not.toBe(first);

		await b.signOut();
		expect(b.jar.has('session_id')).toBe(false);
		expect(b.jar.has('api_token_session')).toBe(false);
		expect(b.jar.has('api_token')).toBe(false);
	});

	it('forgets a sign-in after its requests, and an ended one after a while', async () => {
		vi.useFakeTimers();
		const before = rememberedSignIns();
		const b = browser();
		await b.signIn('alice');
		await b.send('GET', 'kg/nodes');
		expect(rememberedSignIns()).toBe(before);

		await b.signOut();
		expect(rememberedSignIns()).toBe(before + 1);
		await vi.advanceTimersByTimeAsync(120_000);
		expect(rememberedSignIns()).toBe(before);
	});
});
