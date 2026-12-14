import { describe, it, vi, expect, beforeEach, afterEach } from 'vitest';
import { POST } from '../routes/api/proxy/+server';
import { get } from 'svelte/store';
import { storedProfile } from './harness/stored-profile';

// FE-07: the access token lives only in the HTTP-only `api_token_<sign-in>` cookie set by
// the proxy. The proxy login must not return it, and the auth state must not keep
// it where page scripts can read it (localStorage).

vi.mock('$app/environment', () => ({ browser: true }));

vi.mock('$lib/components/states/toast-state.svelte', () => ({
	getToastState: vi.fn().mockReturnValue({ add: vi.fn() })
}));

vi.mock('svelte', async (importOriginal) => ({
	...(await importOriginal<typeof import('svelte')>()),
	setContext: vi.fn(),
	getContext: vi.fn()
}));

const TOKEN = 'header.payload.signature-test-token';
const STORAGE_KEY = 'sindit_auth_user';
// A proxy sign-in id (made up)
const SIGN_IN_ID = '00000000-0000-4000-8000-0000000000a1';

function jsonResponse(body: unknown, status = 200) {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'Content-Type': 'application/json' }
	});
}

function cookieJar() {
	const jar = new Map<string, { value: string; options: Record<string, unknown> }>();
	return {
		jar,
		get: (name: string) => jar.get(name)?.value,
		getAll: () => [...jar].map(([name, { value }]) => ({ name, value })),
		set: (name: string, value: string, options: Record<string, unknown>) => {
			jar.set(name, { value, options });
		}
	};
}

function loginRequest(username: string, password: string) {
	const url = new URL('http://frontend.test/api/proxy?endpoint=login');
	const request = new Request(url, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ username, password })
	});
	return { url, request };
}

function storedValues(): string[] {
	const values: string[] = [];
	for (let i = 0; i < localStorage.length; i++) {
		const key = localStorage.key(i);
		if (key !== null) values.push(localStorage.getItem(key) ?? '');
	}
	return values;
}

describe('proxy login (FE-07)', () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it('sets the token as an HTTP-only cookie and does not return it', async () => {
		const backendFetch = vi
			.fn()
			.mockResolvedValue(jsonResponse({ access_token: TOKEN, token_type: 'bearer' }));
		vi.stubGlobal('fetch', backendFetch);
		const cookies = cookieJar();
		const { url, request } = loginRequest('alice', 'pw');

		const res = await POST({ request, cookies, url } as never);

		expect(res.status).toBe(200);
		const text = await res.text();
		expect(text).not.toContain(TOKEN);
		const body = JSON.parse(text);
		// The sign-in's id, for the page to bind its vault writes to (F10.2b)
		expect(body).toEqual({ success: true, signIn: cookies.get('session_id') });
		expect(body).not.toHaveProperty('access_token');
		expect(body).not.toHaveProperty('token');

		// The token cookie belongs to the sign-in (FE-11)
		const tokenCookie = cookies.jar.get(`api_token_${cookies.get('session_id')}`);
		expect(tokenCookie?.value).toBe(TOKEN);
		expect(tokenCookie?.options).toMatchObject({ httpOnly: true });
	});

	it.each([
		['no token field', { token_type: 'bearer' }],
		['an empty token', { access_token: '', token_type: 'bearer' }]
	])('rejects a backend success response with %s and sets no cookie', async (_, payload) => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(payload)));
		const cookies = cookieJar();
		const { url, request } = loginRequest('alice', 'pw');

		const res = await POST({ request, cookies, url } as never);

		// Not a wrong password: the backend's answer is unusable (X-03)
		expect(res.status).toBe(502);
		expect(cookies.jar.size).toBe(0);
	});

	it('still rejects wrong credentials without a token', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ detail: 'no' }, 401)));
		const cookies = cookieJar();
		const { url, request } = loginRequest('alice', 'wrong');

		const res = await POST({ request, cookies, url } as never);

		expect(res.status).toBe(401);
		expect([...cookies.jar.keys()].some((name) => name.startsWith('api_token'))).toBe(false);
	});
});

describe('AuthState (FE-07)', () => {
	beforeEach(() => {
		localStorage.clear();
		vi.resetModules();
	});

	afterEach(() => {
		vi.unstubAllGlobals();
		localStorage.clear();
	});

	async function newAuthState() {
		const { AuthState } = await import('$lib/components/states/auth.svelte');
		return new AuthState();
	}

	it('keeps no token in the page after sign-in, even if the proxy sends one', async () => {
		// An older proxy still returning the token must not get it stored either.
		const pageFetch = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes('endpoint=login')) {
				return jsonResponse({ success: true, access_token: TOKEN, signIn: SIGN_IN_ID });
			}
			if (url.includes('endpoint=users/me')) {
				const res = jsonResponse({ username: 'alice', email: 'a@example.test', full_name: 'A' });
				res.headers.set('x-sindit-sign-in', SIGN_IN_ID);
				return res;
			}
			return jsonResponse({}, 404);
		});
		vi.stubGlobal('fetch', pageFetch);
		const setItem = vi.spyOn(Storage.prototype, 'setItem');

		const auth = await newAuthState();
		await auth.signIn('alice', 'pw');

		let isAuthenticated = false;
		let user: unknown = null;
		auth.isAuthenticated.subscribe((v) => (isAuthenticated = v))();
		auth.user.subscribe((v) => (user = v))();
		expect(isAuthenticated).toBe(true);
		expect(user).toEqual({ username: 'alice', email: 'a@example.test', full_name: 'A' });
		expect(JSON.stringify(user)).not.toContain(TOKEN);

		for (const [, value] of setItem.mock.calls) {
			expect(value).not.toContain(TOKEN);
		}
		for (const value of storedValues()) {
			expect(value).not.toContain(TOKEN);
		}
		const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}');
		expect(Object.keys(saved).sort()).toEqual([
			'email',
			'full_name',
			'marker',
			'signIn',
			'username'
		]);
		expect(saved.signIn).toBe(SIGN_IN_ID);
		setItem.mockRestore();
	});

	it('signs in when the login response has no token', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async (input: RequestInfo | URL) =>
				String(input).includes('endpoint=login')
					? jsonResponse({ success: true, signIn: SIGN_IN_ID })
					: jsonResponse({}, 404)
			)
		);

		const auth = await newAuthState();
		await auth.signIn('alice', 'pw');

		let isAuthenticated = false;
		let error: string | null = 'unset';
		auth.isAuthenticated.subscribe((v) => (isAuthenticated = v))();
		auth.error.subscribe((v) => (error = v))();
		expect(error).toBeNull();
		expect(isAuthenticated).toBe(true);
		expect(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}')).toEqual({
			username: 'alice',
			signIn: SIGN_IN_ID,
			marker: localStorage.getItem('sindit_canvas_pins_signin')
		});
	});

	it.each([
		['no sign-in id', { success: true }],
		['a sign-in id that is not one', { success: true, signIn: 'not-an-id' }]
	])('stays signed out when the login acknowledgement has %s (F10.2b)', async (_, answer) => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async (input: RequestInfo | URL) =>
				String(input).includes('endpoint=login') ? jsonResponse(answer) : jsonResponse({}, 503)
			)
		);

		const auth = await newAuthState();
		await auth.signIn('alice', 'pw');

		let isAuthenticated = true;
		auth.isAuthenticated.subscribe((v) => (isAuthenticated = v))();
		expect(isAuthenticated).toBe(false);
		expect(auth.signInId).toBeNull();
		expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
	});

	it('stays signed out when the login answer is not the proxy acknowledgement', async () => {
		// e.g. a redirect that ends at an HTML page with status 200
		vi.stubGlobal(
			'fetch',
			vi.fn(async (input: RequestInfo | URL) =>
				String(input).includes('endpoint=login')
					? new Response('<html>sign in</html>', {
							status: 200,
							headers: { 'Content-Type': 'text/html' }
						})
					: jsonResponse({ username: 'alice' })
			)
		);

		const auth = await newAuthState();
		await auth.signIn('alice', 'pw');

		let isAuthenticated = true;
		let user: unknown = 'unset';
		let error: string | null = null;
		auth.isAuthenticated.subscribe((v) => (isAuthenticated = v))();
		auth.user.subscribe((v) => (user = v))();
		auth.error.subscribe((v) => (error = v))();
		expect(isAuthenticated).toBe(false);
		expect(user).toBeNull();
		expect(error).toBe('Sign-in failed');
		expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
	});

	it('drops a token saved by an earlier version when the page loads', async () => {
		localStorage.setItem(
			STORAGE_KEY,
			storedProfile({ username: 'alice', token: TOKEN, full_name: 'A' })
		);
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse([])));

		const auth = await newAuthState();

		for (const value of storedValues()) {
			expect(value).not.toContain(TOKEN);
		}
		expect(localStorage.getItem(STORAGE_KEY)).toBe(
			storedProfile({ username: 'alice', full_name: 'A' })
		);
		let user: unknown = null;
		auth.user.subscribe((v) => (user = v))();
		expect(user).toEqual({ username: 'alice', full_name: 'A' });
	});

	it('does not rewrite a saved profile that has no token', async () => {
		localStorage.setItem(STORAGE_KEY, storedProfile({ username: 'alice', full_name: 'A' }));
		const pageFetch = vi.fn().mockResolvedValue(jsonResponse([]));
		vi.stubGlobal('fetch', pageFetch);
		const setItem = vi.spyOn(Storage.prototype, 'setItem');

		await newAuthState();

		// (the only write is the session's unconfirmed-workspace marker, FE-05)
		expect(setItem).not.toHaveBeenCalledWith(STORAGE_KEY, expect.anything());
		expect(pageFetch).toHaveBeenCalledWith('/api/proxy?endpoint=ws/get', { method: 'GET' });
		setItem.mockRestore();
	});

	it('removes a legacy entry it cannot rewrite and still validates the session', async () => {
		localStorage.setItem(STORAGE_KEY, storedProfile({ username: 'alice', token: TOKEN }));
		const pageFetch = vi.fn().mockResolvedValue(jsonResponse([]));
		vi.stubGlobal('fetch', pageFetch);
		const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
			throw new Error('QuotaExceededError');
		});

		const auth = await newAuthState();
		setItem.mockRestore();

		expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
		let user: unknown = null;
		auth.user.subscribe((v) => (user = v))();
		expect(user).toEqual({ username: 'alice' });
		expect(pageFetch).toHaveBeenCalledWith('/api/proxy?endpoint=ws/get', { method: 'GET' });
	});

	it('removes the stored canvas pins when the session restored on load has expired (F6.3)', async () => {
		localStorage.setItem(STORAGE_KEY, storedProfile({ username: 'alice' }));
		localStorage.setItem('sindit_canvas_pins:alice:ws', '{"version":1,"pins":{}}');
		localStorage.setItem('canvasLayoutType', 'grid');
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({}, 401)));

		const auth = await newAuthState();
		await vi.waitFor(() => expect(localStorage.getItem(STORAGE_KEY)).toBeNull());

		let user: unknown = 'not checked';
		auth.user.subscribe((v) => (user = v))();
		expect(user).toBeNull();
		expect(Object.keys(localStorage)).toEqual(['canvasLayoutType']);
	});

	it('writes the new sign-in marker before the login request, the cookie changes after (F10.2)', async () => {
		localStorage.setItem('sindit_canvas_pins_signin', 'older');
		let markerAtLogin: string | null = 'not sent';
		vi.stubGlobal(
			'fetch',
			vi.fn(async (input: RequestInfo | URL) => {
				if (!String(input).includes('endpoint=login')) return jsonResponse({}, 404);
				markerAtLogin = localStorage.getItem('sindit_canvas_pins_signin');
				return jsonResponse({ success: true, signIn: SIGN_IN_ID });
			})
		);

		const auth = await newAuthState();
		await auth.signIn('alice', 'pw');

		expect(markerAtLogin).not.toBe('older');
		expect(markerAtLogin).not.toBeNull();
		// The tab's sign-in is a fresh marker written when the answer came
		expect(auth.pinsSignIn).not.toBeNull();
		expect(auth.pinsSignIn).not.toBe(markerAtLogin);
		expect(localStorage.getItem('sindit_canvas_pins_signin')).toBe(auth.pinsSignIn);
	});

	it('gives a tab loaded during the login request no sign-in id of the new session (F10.2)', async () => {
		localStorage.setItem(STORAGE_KEY, storedProfile({ username: 'alice' }));
		localStorage.setItem('sindit_canvas_pins_signin', 'older');
		let answerLogin!: (r: Response) => void;
		vi.stubGlobal(
			'fetch',
			vi.fn((input: RequestInfo | URL) =>
				String(input).includes('endpoint=login')
					? new Promise<Response>((r) => (answerLogin = r))
					: Promise.resolve(jsonResponse({}, 200))
			)
		);
		const { AuthState } = await import('$lib/components/states/auth.svelte');
		const signingIn = new AuthState();
		const attempt = signingIn.signIn('bob', 'pw');

		// Another tab is loaded now: it restores the stored session and takes the pending id
		const loaded = new AuthState();
		expect(loaded.pinsSignIn).toBe(localStorage.getItem('sindit_canvas_pins_signin'));
		answerLogin(jsonResponse({ success: true, signIn: SIGN_IN_ID }));
		await attempt;

		expect(localStorage.getItem('sindit_canvas_pins_signin')).toBe(signingIn.pinsSignIn);
		expect(loaded.pinsSignIn).not.toBe(signingIn.pinsSignIn);
	});

	it('gives a tab loaded during the profile lookup no sign-in id of the new session (F10.2)', async () => {
		localStorage.setItem(STORAGE_KEY, storedProfile({ username: 'alice' }));
		localStorage.setItem('sindit_canvas_pins_signin', 'older');
		let answerProfile!: (r: Response) => void;
		vi.stubGlobal(
			'fetch',
			vi.fn((input: RequestInfo | URL) => {
				const url = String(input);
				if (url.includes('endpoint=login'))
					return Promise.resolve(jsonResponse({ success: true, signIn: SIGN_IN_ID }));
				if (url.includes('endpoint=users/me'))
					return new Promise<Response>((r) => (answerProfile = r));
				return Promise.resolve(jsonResponse({}, 200));
			})
		);
		const { AuthState } = await import('$lib/components/states/auth.svelte');
		const signingIn = new AuthState();
		const attempt = signingIn.signIn('bob', 'pw');
		await vi.waitFor(() => expect(answerProfile).toBeDefined());

		// The new cookie is set; another tab is loaded now and restores the earlier profile
		const loaded = new AuthState();
		answerProfile(jsonResponse({ username: 'bob' }));
		await attempt;

		expect(localStorage.getItem('sindit_canvas_pins_signin')).toBe(signingIn.pinsSignIn);
		expect(loaded.pinsSignIn).not.toBe(signingIn.pinsSignIn);
	});

	it("leaves another tab's sign-in alone when a refusal answers later, also with a deferred cleanup (F10.2)", async () => {
		localStorage.setItem(STORAGE_KEY, storedProfile({ username: 'alice' }));
		localStorage.setItem('sindit_canvas_pins_signin', 'older');
		let answerCheck!: (r: Response) => void;
		let answerLogin!: (r: Response) => void;
		vi.stubGlobal(
			'fetch',
			vi.fn((input: RequestInfo | URL) => {
				const url = String(input);
				if (url.includes('endpoint=ws/get')) return new Promise<Response>((r) => (answerCheck = r));
				if (url.includes('endpoint=login')) return new Promise<Response>((r) => (answerLogin = r));
				return Promise.resolve(jsonResponse({}, 404));
			})
		);
		const auth = await newAuthState(); // the session check starts
		const attempt = auth.signIn('alice', 'wrong');
		answerCheck(jsonResponse({}, 401)); // deferred: the attempt runs
		await new Promise((r) => setTimeout(r, 0));
		// Meanwhile another tab signs in as bob and pins a node
		localStorage.setItem('sindit_canvas_pins_signin', 'bob-sign-in');
		localStorage.setItem(STORAGE_KEY, storedProfile({ username: 'bob' }));
		localStorage.setItem('sindit_canvas_pins:bob:ws', '{"version":1,"pins":{}}');
		answerLogin(jsonResponse({ error: 'Sign-in failed' }, 401));
		await attempt;

		expect(localStorage.getItem('sindit_canvas_pins_signin')).toBe('bob-sign-in');
		expect(localStorage.getItem(STORAGE_KEY)).toBe(storedProfile({ username: 'bob' }));
		expect(localStorage.getItem('sindit_canvas_pins:bob:ws')).not.toBeNull();
	});

	it('removes the earlier marker and sends no login when the new one cannot be written (F10.2, F11.5)', async () => {
		localStorage.setItem('sindit_canvas_pins_signin', 'older');
		const setItem = Storage.prototype.setItem;
		const refused = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
			this: Storage,
			key: string,
			value: string
		) {
			if (key === 'sindit_canvas_pins_signin') throw new Error('QuotaExceededError');
			setItem.call(this, key, value);
		});
		let markerAtLogin: string | null = 'not sent';
		vi.stubGlobal(
			'fetch',
			vi.fn(async (input: RequestInfo | URL) => {
				if (String(input).includes('endpoint=login'))
					markerAtLogin = localStorage.getItem('sindit_canvas_pins_signin');
				return jsonResponse({ success: true, signIn: SIGN_IN_ID });
			})
		);

		try {
			const auth = await newAuthState();
			await auth.signIn('alice', 'pw');

			// No login: its profile could not be stored with a marker
			expect(markerAtLogin).toBe('not sent');
			expect(localStorage.getItem('sindit_canvas_pins_signin')).toBeNull();
			expect(auth.pinsSignIn).toBeNull();
			// A profile without its marker would count as signed out (F11.5): the sign-in fails
			// and stores none
			expect(get(auth.isAuthenticated)).toBe(false);
			expect(get(auth.user)).toBeNull();
			expect(auth.signInId).toBeNull();
			expect(get(auth.error)).toMatch(/could not store the sign-in/);
			expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
		} finally {
			refused.mockRestore();
		}
	});

	it.each([
		['succeeds', true],
		['fails', false]
	])(
		"defers a session check's 401 cleanup while the tab's sign-in attempt runs, which then %s (F10.2)",
		async (_, accepted) => {
			localStorage.setItem(STORAGE_KEY, storedProfile({ username: 'alice' }));
			localStorage.setItem('sindit_canvas_pins_signin', 'older');
			localStorage.setItem('sindit_canvas_pins:alice:ws', '{"version":1,"pins":{}}');
			let answerCheck!: (r: Response) => void;
			let answerLogin!: (r: Response) => void;
			vi.stubGlobal(
				'fetch',
				vi.fn((input: RequestInfo | URL) => {
					const url = String(input);
					if (url.includes('endpoint=ws/get'))
						return new Promise<Response>((r) => (answerCheck = r));
					if (url.includes('endpoint=login'))
						return new Promise<Response>((r) => (answerLogin = r));
					return Promise.resolve(jsonResponse({}, 404));
				})
			);
			const auth = await newAuthState(); // the session check starts
			const attempt = auth.signIn('bob', 'pw');
			answerCheck(jsonResponse({}, 401));
			await new Promise((r) => setTimeout(r, 0));
			// Nothing removed while the attempt runs
			expect(localStorage.getItem('sindit_canvas_pins_signin')).not.toBeNull();
			expect(localStorage.getItem('sindit_canvas_pins:alice:ws')).not.toBeNull();

			answerLogin(
				accepted
					? jsonResponse({ success: true, signIn: SIGN_IN_ID })
					: jsonResponse({ error: 'Sign-in failed' }, 401)
			);
			await attempt;

			if (accepted) {
				expect(auth.pinsSignIn).not.toBeNull();
				expect(localStorage.getItem('sindit_canvas_pins_signin')).toBe(auth.pinsSignIn);
				expect(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}')).toEqual({
					username: 'bob',
					signIn: SIGN_IN_ID,
					marker: localStorage.getItem('sindit_canvas_pins_signin')
				});
			} else {
				// As a 401 without the attempt: the browser's profile, pins and id go
				expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
				expect(localStorage.getItem('sindit_canvas_pins:alice:ws')).toBeNull();
				expect(localStorage.getItem('sindit_canvas_pins_signin')).toBeNull();
			}
		}
	);

	it('leaves the new marker after a failed sign-in, and the tab signed out (F10.2)', async () => {
		localStorage.setItem('sindit_canvas_pins_signin', 'older');
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => jsonResponse({ error: 'Sign-in failed' }, 401))
		);

		const auth = await newAuthState();
		await auth.signIn('alice', 'wrong');

		// Other signed-in tabs refuse vault writes and store no pins until reloaded
		expect(localStorage.getItem('sindit_canvas_pins_signin')).not.toBe('older');
		expect(auth.pinsSignIn).toBeNull();
	});

	it("leaves a newer sign-in's profile and pins when an old session check gets a 401 (F6.3)", async () => {
		localStorage.setItem(STORAGE_KEY, storedProfile({ username: 'alice' }));
		let answer!: (r: Response) => void;
		vi.stubGlobal('fetch', vi.fn().mockReturnValue(new Promise((r) => (answer = r))));

		const auth = await newAuthState(); // the check starts
		// Meanwhile another tab signs out and in again, and pins a node
		localStorage.setItem('sindit_canvas_pins_signin', 'newer');
		localStorage.setItem('sindit_canvas_pins:alice:ws', '{"version":1,"pins":{}}');
		answer(jsonResponse({}, 401));
		await vi.waitFor(() => {
			let user: unknown = 'not checked';
			auth.user.subscribe((v) => (user = v))();
			expect(user).toBeNull(); // this tab is signed out
		});

		expect(localStorage.getItem(STORAGE_KEY)).not.toBeNull();
		expect(localStorage.getItem('sindit_canvas_pins:alice:ws')).not.toBeNull();
		expect(localStorage.getItem('sindit_canvas_pins_signin')).toBe('newer');
	});
});
