import { describe, it, vi, expect, beforeEach, afterEach } from 'vitest';
import { GET, POST, DELETE } from '../routes/api/proxy/+server';
import { SIGN_IN_CHANGED_HEADER, SIGN_IN_HEADER, SignInChangedError } from '$lib/errors';
import { testAccessToken, testRefreshToken } from './harness/sign-in-cookies';
import { get } from 'svelte/store';

// F10.2b: a vault write (store or delete a secret) names the proxy sign-in the tab's profile
// belongs to, and the proxy forwards it only within that sign-in. The page learns the id from
// the login answer and keeps it with the stored profile, so a tab restored while another tab
// signs in as someone else (finding 1 of !59), or a tab whose profile lookup answers after
// another tab's sign-in (finding 5), cannot write to the other account's vault. The backend is
// mocked; the browser is one cookie jar shared by the tabs (AuthState instances), which sends
// the cookies it holds when a request starts and stores a response's cookies when it arrives.

vi.mock('$env/dynamic/public', () => ({
	env: { PUBLIC_SINDIT_BACKEND_API: 'http://backend.test' }
}));
vi.mock('$app/environment', () => ({ browser: true }));
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('$lib/components/states/toast-state.svelte', () => ({
	getToastState: vi.fn().mockReturnValue({ add: vi.fn() })
}));
vi.mock('svelte', async (importOriginal) => ({
	...(await importOriginal<typeof import('svelte')>()),
	setContext: vi.fn(),
	getContext: vi.fn()
}));

import { AuthState } from '$lib/components/states/auth.svelte';
import { deleteSecret, storeSecret } from '$apis/sindit-backend/vault';
import { setWorkspaceUnconfirmed } from '$lib/session-state';

const BACKEND = 'http://backend.test';
const PASSWORD = 'not-a-real-password';

const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function deferred() {
	let resolve!: () => void;
	const promise = new Promise<void>((r) => (resolve = r));
	return { promise, resolve };
}

type CookieOptions = { maxAge?: number };
let jar: Map<string, string>;
// The vault writes that reached the backend: the user of the token they were sent with
let vaultWrites: Array<{ user: string; method: string; body: unknown }>;
let backendCalls: string[];
let issued: number;
// Holds the backend's answers to profile lookups until released
let profileGate: Promise<void> | null;
// Holds the backend's answer to the workspace lookup (a restored tab's session check)
let lookupGate: Promise<void> | null;
// Holds the backend's answer to a logout
let logoutGate: Promise<void> | null;

const handlers = { GET, POST, DELETE } as const;

// The page side: a request to the proxy with the cookies the browser holds now
async function pageFetch(input: string, init?: RequestInit): Promise<Response> {
	const url = new URL(input, 'http://frontend.test');
	const method = (init?.method ?? 'GET').toUpperCase() as keyof typeof handlers;
	const held = new Map(jar);
	const toStore: Array<[string, string, CookieOptions]> = [];
	const cookies = {
		get: (name: string) => held.get(name),
		getAll: () => [...held].map(([name, value]) => ({ name, value })),
		set: (name: string, value: string, opts: CookieOptions) => toStore.push([name, value, opts])
	};
	const request = new Request(url, { method, headers: init?.headers, body: init?.body });
	const res = await handlers[method]({ request, cookies, url } as never);
	for (const [name, value, opts] of toStore) {
		if (opts?.maxAge === 0) jar.delete(name);
		else jar.set(name, value);
	}
	return res;
}

const userOfToken = (auth: string | undefined) => {
	const payload = auth?.replace('Bearer ', '').split('.')[1] ?? '';
	return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')).sub as string;
};

// The backend: /token signs a user in; other calls answer for the user the token names
async function backendFetch(input: string, init: RequestInit): Promise<Response> {
	const path = new URL(input).pathname;
	backendCalls.push(path);
	if (path === '/token') {
		const user = new URLSearchParams(String(init.body)).get('username') ?? '';
		issued += 1;
		return json({
			access_token: testAccessToken(user, issued),
			refresh_token: testRefreshToken(user, issued),
			token_type: 'bearer',
			expires_in: 1800
		});
	}
	if (path === '/token/logout') {
		if (logoutGate) await logoutGate;
		return new Response(null, { status: 204 });
	}
	const user = userOfToken((init.headers as Record<string, string>).Authorization);
	if (path === '/users/me') {
		if (profileGate) await profileGate;
		return json({ username: user });
	}
	if (path === '/ws/get' && lookupGate) await lookupGate;
	if (path === '/vault/secret') {
		vaultWrites.push({ user, method: String(init.method), body: JSON.parse(String(init.body)) });
		return json({ result: true });
	}
	return json({});
}

beforeEach(() => {
	jar = new Map();
	vaultWrites = [];
	backendCalls = [];
	issued = 0;
	profileGate = null;
	lookupGate = null;
	logoutGate = null;
	localStorage.clear();
	vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) =>
		String(input).startsWith(BACKEND)
			? backendFetch(String(input), init ?? {})
			: pageFetch(String(input), init)
	);
	// Writes wait until a lookup names the tab's workspace (FE-05); not what is tested here
	setWorkspaceUnconfirmed(false);
});

afterEach(() => {
	vi.unstubAllGlobals();
	localStorage.clear();
});

// A tab (re)loaded now: it restores the stored profile, as a page load does
function loadTab() {
	const tab = new AuthState();
	setWorkspaceUnconfirmed(false);
	return tab;
}

async function signedInTab(user: string) {
	const tab = new AuthState();
	await tab.signIn(user, PASSWORD);
	setWorkspaceUnconfirmed(false);
	return tab;
}

const store = (tab: AuthState) => storeSecret('mqtt/password', 'made-up', tab.signInId);
const remove = (tab: AuthState) => deleteSecret('mqtt/password', tab.signInId);

describe('the proxy forwards a vault write only within its own sign-in (F10.2b)', () => {
	async function write(method: 'POST' | 'DELETE', header: string | null) {
		const url = new URL('http://frontend.test/api/proxy?endpoint=vault/secret');
		const headers: Record<string, string> = { 'Content-Type': 'application/json' };
		if (header !== null) headers[SIGN_IN_HEADER] = header;
		return pageFetch(url.href, {
			method,
			headers,
			body: JSON.stringify({ secret_path: 'mqtt/password', secret_value: 'made-up' })
		});
	}

	it('gives the sign-in id with the login answer and with the profile', async () => {
		const login = await pageFetch('/api/proxy?endpoint=login', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ username: 'alice', password: PASSWORD })
		});
		const id = jar.get('session_id');
		expect(id).toBeTruthy();
		expect(await login.json()).toEqual({ success: true, signIn: id });

		const me = await pageFetch('/api/proxy?endpoint=users/me');
		expect(me.headers.get(SIGN_IN_HEADER)).toBe(id);
	});

	it.each(['POST', 'DELETE'] as const)('forwards a %s with the own sign-in id', async (method) => {
		await signedInTab('alice');
		const res = await write(method, jar.get('session_id')!);

		expect(res.status).toBe(200);
		expect(vaultWrites).toEqual([{ user: 'alice', method, body: expect.anything() }]);
	});

	it.each([
		['POST', 'missing', null],
		['POST', 'of another sign-in', '00000000-0000-4000-8000-000000000099'],
		['DELETE', 'missing', null],
		['DELETE', 'of another sign-in', '00000000-0000-4000-8000-000000000099']
	] as const)(
		'refuses a %s whose sign-in id is %s, without a backend request',
		async (method, _, header) => {
			await signedInTab('alice');
			backendCalls = [];
			const log = vi.spyOn(console, 'log').mockImplementation(() => {});
			const res = await write(method, header);

			expect(res.status).toBe(409);
			expect(res.headers.get(SIGN_IN_CHANGED_HEADER)).toBe('true');
			expect(backendCalls).toEqual([]);
			// The id is never logged
			expect(log.mock.calls.flat().join('\n')).not.toContain(jar.get('session_id'));
			log.mockRestore();
		}
	);
});

describe("tabs can't write to another account's vault (F10.2b)", () => {
	it('saves and deletes within one sign-in as before', async () => {
		const tab = await signedInTab('alice');
		const reloaded = loadTab();
		expect(reloaded.signInId).toBe(tab.signInId);

		expect(await store(tab)).toEqual({ result: true });
		expect(await remove(reloaded)).toEqual({ result: true });
		expect(vaultWrites.map((w) => [w.user, w.method])).toEqual([
			['alice', 'POST'],
			['alice', 'DELETE']
		]);
	});

	it('refuses a tab restored before another tab signed in as someone else', async () => {
		await signedInTab('alice');
		const restored = loadTab();
		await signedInTab('bob');

		await expect(store(restored)).rejects.toBeInstanceOf(SignInChangedError);
		await expect(remove(restored)).rejects.toBeInstanceOf(SignInChangedError);
		expect(vaultWrites).toEqual([]);
	});

	it("refuses a tab reloaded during another tab's profile lookup (finding 1)", async () => {
		await signedInTab('alice');
		backendCalls = [];
		const gate = deferred();
		profileGate = gate.promise;
		const signingIn = new AuthState();
		const attempt = signingIn.signIn('bob', PASSWORD);
		// The login answer has set bob's session cookie; the profile lookup is pending
		await vi.waitFor(() => expect(backendCalls).toContain('/users/me'));
		const reloaded = loadTab();
		profileGate = null;

		// It restored alice's profile with alice's sign-in, not bob's session
		await expect(store(reloaded)).rejects.toBeInstanceOf(SignInChangedError);
		await expect(remove(reloaded)).rejects.toBeInstanceOf(SignInChangedError);
		gate.resolve();
		await attempt;
		setWorkspaceUnconfirmed(false);
		await expect(store(reloaded)).rejects.toBeInstanceOf(SignInChangedError);
		expect(vaultWrites).toEqual([]);

		// bob's own tab writes to bob's vault
		await store(signingIn);
		expect(vaultWrites.map((w) => w.user)).toEqual(['bob']);
	});

	it('discards a late sign-in after another tab signed in meanwhile, which keeps its own (finding 5)', async () => {
		const gate = deferred();
		profileGate = gate.promise;
		const late = new AuthState();
		const attempt = late.signIn('alice', PASSWORD);
		await vi.waitFor(() => expect(backendCalls).toContain('/users/me'));
		// Another tab signs in as bob while alice's lookup (sent with alice's cookie) is pending
		profileGate = null;
		const other = await signedInTab('bob');
		const bobsMarker = localStorage.getItem('sindit_canvas_pins_signin');
		const bobsProfile = localStorage.getItem('sindit_auth_user');
		gate.resolve();
		await attempt;
		setWorkspaceUnconfirmed(false);

		let authenticated = true;
		late.isAuthenticated.subscribe((v) => (authenticated = v))();
		expect(authenticated).toBe(false);
		await expect(store(late)).rejects.toBeInstanceOf(SignInChangedError);
		await expect(remove(late)).rejects.toBeInstanceOf(SignInChangedError);
		expect(vaultWrites).toEqual([]);
		// bob's marker and profile stay: his tab's page check passes, also after a reload
		expect(localStorage.getItem('sindit_canvas_pins_signin')).toBe(bobsMarker);
		expect(localStorage.getItem('sindit_auth_user')).toBe(bobsProfile);
		expect(other.pinsSignIn).toBe(bobsMarker);
		await store(other);
		const reloaded = loadTab();
		expect(reloaded.pinsSignIn).toBe(bobsMarker);
		expect(reloaded.signInId).toBe(other.signInId);
		await remove(reloaded);
		expect(vaultWrites.map((w) => [w.user, w.method])).toEqual([
			['bob', 'POST'],
			['bob', 'DELETE']
		]);
	});

	it('discards a late sign-in whose profile body arrives after another tab signed in', async () => {
		const body = deferred();
		let headersArrived = false;
		const realFetch = globalThis.fetch;
		// alice's profile answer: its headers arrive at once, its body only when released
		vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
			const res = await realFetch(input, init);
			if (!String(input).includes('endpoint=users/me') || headersArrived) return res;
			headersArrived = true;
			const text = await res.text();
			const stream = new ReadableStream({
				async start(controller) {
					await body.promise;
					controller.enqueue(new TextEncoder().encode(text));
					controller.close();
				}
			});
			return new Response(stream, { status: res.status, headers: res.headers });
		});
		const late = new AuthState();
		const attempt = late.signIn('alice', PASSWORD);
		await vi.waitFor(() => expect(headersArrived).toBe(true));
		const other = await signedInTab('bob');
		const bobsMarker = localStorage.getItem('sindit_canvas_pins_signin');
		const bobsProfile = localStorage.getItem('sindit_auth_user');
		body.resolve();
		await attempt;
		setWorkspaceUnconfirmed(false);

		let authenticated = true;
		late.isAuthenticated.subscribe((v) => (authenticated = v))();
		expect(authenticated).toBe(false);
		expect(localStorage.getItem('sindit_canvas_pins_signin')).toBe(bobsMarker);
		expect(localStorage.getItem('sindit_auth_user')).toBe(bobsProfile);
		const reloaded = loadTab();
		expect(reloaded.signInId).toBe(other.signInId);
		await store(reloaded);
		expect(vaultWrites.map((w) => w.user)).toEqual(['bob']);
	});

	it("discards a sign-in whose profile lookup answered for another tab's newer sign-in", async () => {
		let answerLogin!: () => void;
		const loginHeld = new Promise<void>((r) => (answerLogin = r));
		const realFetch = globalThis.fetch;
		// alice's login answer arrives only after bob's sign-in in another tab has finished
		vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
			const res = await realFetch(input, init);
			if (String(input).includes('endpoint=login') && String(init?.body).includes('"alice"'))
				await loginHeld;
			return res;
		});
		const late = new AuthState();
		const attempt = late.signIn('alice', PASSWORD);
		await vi.waitFor(() => expect(backendCalls).toContain('/token'));
		const other = await signedInTab('bob');
		const bobsMarker = localStorage.getItem('sindit_canvas_pins_signin');
		const bobsProfile = localStorage.getItem('sindit_auth_user');
		answerLogin();
		await attempt;

		let error: string | null = null;
		let authenticated = true;
		late.error.subscribe((v) => (error = v))();
		late.isAuthenticated.subscribe((v) => (authenticated = v))();
		expect(authenticated).toBe(false);
		expect(error).toMatch(/Another sign-in in this browser replaced this one/);
		// bob's sign-in stays the browser's
		expect(localStorage.getItem('sindit_canvas_pins_signin')).toBe(bobsMarker);
		expect(localStorage.getItem('sindit_auth_user')).toBe(bobsProfile);
		setWorkspaceUnconfirmed(false);
		await store(other);
		expect(vaultWrites.map((w) => w.user)).toEqual(['bob']);
	});
});

// Owner decision D1 (2026-12-14, F10.5 round 1 finding 1): a browser session that no tab shows (a
// sign-in overtaken in its tab whose login answer still set the cookies last) signs the browser out.
describe('a browser session no tab shows is signed out (F10.5, decision D1)', () => {
	const MARKER = 'sindit_canvas_pins_signin';
	const PROFILE = 'sindit_auth_user';
	const errorOf = (tab: AuthState) => {
		let error: string | null = null;
		tab.error.subscribe((v) => (error = v))();
		return error;
	};
	const logouts = () => backendCalls.filter((p) => p === '/token/logout').length;
	const tokenCookies = () => [...jar.keys()].filter((name) => /token/.test(name));
	/** Signs in at the proxy as `user` without any tab taking the sign-in (its tab went away). */
	const orphanSignIn = (user: string) =>
		pageFetch('/api/proxy?endpoint=login', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ username: user, password: PASSWORD })
		});

	it('signs out when an overtaken sign-in’s login answer set the cookies last', async () => {
		let releaseLogin!: () => void;
		const loginHeld = new Promise<void>((r) => (releaseLogin = r));
		const realFetch = globalThis.fetch;
		// alice's login reaches the proxy only after bob's sign-in in another tab has finished
		vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
			if (String(input).includes('endpoint=login') && String(init?.body).includes('"alice"'))
				await loginHeld;
			return realFetch(input, init);
		});
		const late = new AuthState();
		const attempt = late.signIn('alice', PASSWORD);
		const other = await signedInTab('bob');
		const bobsMarker = localStorage.getItem(MARKER);
		backendCalls = [];
		releaseLogin();
		await attempt;

		expect(errorOf(late)).toMatch(/the browser was signed out\. Please sign in again/);
		// alice's login ended bob's sign-in at the backend, and the sign-out ends alice's; bob's
		// profile and pins go, so every tab loads the start page; bob's marker stays
		expect(logouts()).toBe(2);
		expect(tokenCookies()).toEqual([]);
		expect(localStorage.getItem(PROFILE)).toBeNull();
		expect(localStorage.getItem(MARKER)).toBe(bobsMarker);
		setWorkspaceUnconfirmed(false);
		await expect(store(other)).rejects.toBeInstanceOf(SignInChangedError);
		expect(vaultWrites).toEqual([]);
		// No loop: a tab loaded now holds no profile and checks nothing
		backendCalls = [];
		loadTab();
		await Promise.resolve();
		expect(backendCalls).toEqual([]);
	});

	it('leaves a newer sign-in that holds the session by then alone', async () => {
		const gate = deferred();
		profileGate = gate.promise;
		const late = new AuthState();
		const attempt = late.signIn('alice', PASSWORD);
		await vi.waitFor(() => expect(backendCalls).toContain('/users/me'));
		profileGate = null;
		const other = await signedInTab('bob');
		const bobsProfile = localStorage.getItem(PROFILE);
		backendCalls = [];
		gate.resolve();
		await attempt;

		// alice's lookup named alice, but the session is bob's now: the proxy ends nothing
		expect(logouts()).toBe(0);
		expect(localStorage.getItem(PROFILE)).toBe(bobsProfile);
		setWorkspaceUnconfirmed(false);
		await store(other);
		expect(vaultWrites.map((w) => w.user)).toEqual(['bob']);
	});

	it('signs out when a restored profile is of another sign-in than the session', async () => {
		await signedInTab('bob');
		await orphanSignIn('alice');
		backendCalls = [];

		const restored = loadTab();
		const changed = vi.fn();
		restored.watchOtherTabs(changed);
		await vi.waitFor(() => expect(localStorage.getItem(PROFILE)).toBeNull());
		expect(restored.signInId).toBeNull();
		// This tab gets no storage event for its own change: it goes where the others go
		await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
		await vi.waitFor(() => expect(logouts()).toBe(1));
		expect(tokenCookies()).toEqual([]);
		expect(localStorage.getItem(MARKER)).toBeNull();

		// No loop: the next load holds no profile and signs nothing out
		backendCalls = [];
		loadTab();
		await Promise.resolve();
		expect(backendCalls).toEqual([]);
	});

	it('keeps a restored profile whose sign-in is the session’s', async () => {
		await signedInTab('bob');
		const profile = localStorage.getItem(PROFILE);
		backendCalls = [];
		loadTab();
		await vi.waitFor(() => expect(backendCalls).toContain('/ws/get'));
		await new Promise((r) => setTimeout(r, 0));
		expect(logouts()).toBe(0);
		expect(localStorage.getItem(PROFILE)).toBe(profile);
	});

	// F11.5 (owner decisions 2026-12-14): a profile stored before sign-in ids or markers can't be
	// checked against the session, so it counts as signed out: removed without a session check, and
	// its proxy session ended (named by the profile's sign-in id if it has one)
	it.each([
		['without a sign-in id or marker', (p: Record<string, unknown>) => ({ username: p.username })],
		[
			'without a marker',
			(p: Record<string, unknown>) => ({ username: p.username, signIn: p.signIn })
		],
		[
			'without a sign-in id',
			(p: Record<string, unknown>) => ({ username: p.username, marker: p.marker })
		]
	])(
		'restores a profile stored %s as signed out and ends its session (F11.5)',
		async (_, older) => {
			await signedInTab('bob');
			const stored = JSON.parse(localStorage.getItem(PROFILE)!);
			localStorage.setItem(PROFILE, JSON.stringify(older(stored)));
			const pins = 'sindit_canvas_pins:bob:ws';
			localStorage.setItem(pins, '{"version":1,"pins":{}}');
			backendCalls = [];
			const restored = loadTab();
			await vi.waitFor(() => expect(logouts()).toBe(1));

			expect(restored.signInAfterUpdate).toBe(true);
			expect(get(restored.user)).toBeNull();
			expect(get(restored.isAuthenticated)).toBe(false);
			expect(restored.signInId).toBeNull();
			expect(localStorage.getItem(PROFILE)).toBeNull();
			// Only the logout, no session check; the pins and the marker stay for the next sign-in
			expect(backendCalls).toEqual(['/token/logout']);
			expect(localStorage.getItem(pins)).not.toBeNull();
			expect(localStorage.getItem(MARKER)).toBe(stored.marker);
			// The session is gone: its token cookies are removed
			await vi.waitFor(() => expect(tokenCookies()).toEqual([]));
		}
	);

	it('names the profile’s sign-in in the logout: a newer sign-in holding the session stays (F11.5)', async () => {
		await signedInTab('bob');
		localStorage.setItem(
			PROFILE,
			JSON.stringify({ username: 'alice', signIn: '00000000-0000-4000-8000-0000000000ee' })
		);
		backendCalls = [];
		const logout = vi.fn();
		const pageFetchBefore = globalThis.fetch;
		vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
			if (String(input).includes('endpoint=logout')) logout(init);
			return pageFetchBefore(input, init);
		});
		loadTab();
		await vi.waitFor(() => expect(logout).toHaveBeenCalledTimes(1));
		expect(logout.mock.calls[0][0].headers).toEqual({
			[SIGN_IN_HEADER]: '00000000-0000-4000-8000-0000000000ee'
		});
		await new Promise((r) => setTimeout(r, 0));
		expect(logouts()).toBe(0);
	});

	it('sends no unnamed logout once another tab has stored a current profile (F11.5)', async () => {
		await signedInTab('bob');
		const current = localStorage.getItem(PROFILE)!;
		localStorage.setItem(PROFILE, JSON.stringify({ username: 'bob' }));
		// Another tab's sign-in stores its profile right after this tab removed the older one
		const removeItem = Storage.prototype.removeItem;
		const removed = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(function (
			this: Storage,
			key: string
		) {
			removeItem.call(this, key);
			if (key === PROFILE) localStorage.setItem(PROFILE, current);
		});
		backendCalls = [];
		try {
			const restored = loadTab();
			expect(restored.signInAfterUpdate).toBe(true);
		} finally {
			removed.mockRestore();
		}
		await new Promise((r) => setTimeout(r, 0));
		expect(logouts()).toBe(0);
		expect(localStorage.getItem(PROFILE)).toBe(current);
	});

	it('ends the proxy sign-in when its marker cannot be stored after the login (F11.5)', async () => {
		const setItem = Storage.prototype.setItem;
		let markerWrites = 0;
		const refused = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
			this: Storage,
			key: string,
			value: string
		) {
			// The marker written before the login is stored; the one after it is refused
			if (key === MARKER && ++markerWrites === 2) throw new Error('QuotaExceededError');
			setItem.call(this, key, value);
		});
		let tab!: AuthState;
		try {
			tab = new AuthState();
			await tab.signIn('bob', PASSWORD);
		} finally {
			refused.mockRestore();
		}
		expect(get(tab.isAuthenticated)).toBe(false);
		expect(errorOf(tab)).toMatch(/could not store the sign-in/);
		expect(localStorage.getItem(PROFILE)).toBeNull();
		// The proxy's sign-in made by the login is ended, named by its id: no session is left
		expect(logouts()).toBe(1);
		expect(tokenCookies()).toEqual([]);
	});

	it('restores a current profile without asking to sign in again (F11.5)', async () => {
		await signedInTab('bob');
		const restored = loadTab();
		expect(restored.signInAfterUpdate).toBe(false);
		expect(get(restored.user)).toEqual({ username: 'bob' });
		await vi.waitFor(() => expect(get(restored.isAuthenticated)).toBe(true));
	});

	it('does not sign out when another tab starts a sign-in during the check', async () => {
		await signedInTab('bob');
		await orphanSignIn('alice');
		const gate = deferred();
		lookupGate = gate.promise;
		backendCalls = [];
		const restored = loadTab();
		await vi.waitFor(() => expect(backendCalls).toContain('/ws/get'));
		// Another tab's sign-in writes its marker; it stores its own profile when it is done
		localStorage.setItem(MARKER, 'attempt-of-another-tab');
		gate.resolve();
		await new Promise((r) => setTimeout(r, 0));
		await new Promise((r) => setTimeout(r, 0));
		expect(logouts()).toBe(0);
		expect(localStorage.getItem(PROFILE)).not.toBeNull();
		// ... but the profile the proxy contradicted is not taken as signed in
		let authenticated = true;
		restored.isAuthenticated.subscribe((v) => (authenticated = v))();
		expect(authenticated).toBe(false);
		expect(restored.signInId).toBeNull();
	});

	it('sends both tabs to the start page when two find the session at once', async () => {
		await signedInTab('bob');
		await orphanSignIn('alice');
		const gate = deferred();
		lookupGate = gate.promise;
		const first = loadTab();
		const second = loadTab();
		const changed = [vi.fn(), vi.fn()];
		first.watchOtherTabs(changed[0]);
		second.watchOtherTabs(changed[1]);
		lookupGate = null;
		gate.resolve();

		await vi.waitFor(() => expect(changed[0]).toHaveBeenCalledTimes(1));
		await vi.waitFor(() => expect(changed[1]).toHaveBeenCalledTimes(1));
		expect(localStorage.getItem(PROFILE)).toBeNull();
		expect(tokenCookies()).toEqual([]);
	});

	it('sends a tab to the start page that finds the session after another tab signed out', async () => {
		await signedInTab('bob');
		await orphanSignIn('alice');
		const gate = deferred();
		let lookups = 0;
		const realFetch = globalThis.fetch;
		// The second tab's session check is answered only after the first tab's cleanup
		vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
			const res = await realFetch(input, init);
			if (String(input).includes('endpoint=ws/get') && ++lookups === 2) await gate.promise;
			return res;
		});
		const first = loadTab();
		const second = loadTab();
		const changed = [vi.fn(), vi.fn()];
		first.watchOtherTabs(changed[0]);
		second.watchOtherTabs(changed[1]);
		await vi.waitFor(() => expect(changed[0]).toHaveBeenCalledTimes(1));
		expect(localStorage.getItem(PROFILE)).toBeNull();
		gate.resolve();

		await vi.waitFor(() => expect(changed[1]).toHaveBeenCalledTimes(1));
		expect(second.signInId).toBeNull();
	});

	it('leaves a sign-in stored by another tab while the logout was on its way', async () => {
		await signedInTab('bob');
		await orphanSignIn('alice');
		const gate = deferred();
		logoutGate = gate.promise;
		backendCalls = [];
		loadTab();
		await vi.waitFor(() => expect(backendCalls).toContain('/token/logout'));
		logoutGate = null;
		const carol = await signedInTab('carol');
		const carolsProfile = localStorage.getItem(PROFILE);
		const carolsMarker = localStorage.getItem(MARKER);
		gate.resolve();
		await new Promise((r) => setTimeout(r, 0));
		await new Promise((r) => setTimeout(r, 0));

		expect(localStorage.getItem(PROFILE)).toBe(carolsProfile);
		expect(localStorage.getItem(MARKER)).toBe(carolsMarker);
		setWorkspaceUnconfirmed(false);
		await store(carol);
		expect(vaultWrites.map((w) => w.user)).toEqual(['carol']);
	});
});

describe('a sign-out that names a sign-in (F10.5, decision D1)', () => {
	it('ends nothing when the browser’s session is another sign-in', async () => {
		const bob = await signedInTab('bob');
		const res = await pageFetch('/api/proxy?endpoint=logout', {
			method: 'POST',
			headers: { [SIGN_IN_HEADER]: '00000000-0000-4000-8000-0000000000ff' }
		});
		expect(await res.json()).toEqual({ success: true, ended: false });
		expect(backendCalls).not.toContain('/token/logout');
		setWorkspaceUnconfirmed(false);
		await store(bob);
		expect(vaultWrites.map((w) => w.user)).toEqual(['bob']);
	});

	it('names the session in the workspace lookup', async () => {
		const bob = await signedInTab('bob');
		const res = await pageFetch('/api/proxy?endpoint=ws/get');
		expect(res.headers.get(SIGN_IN_HEADER)).toBe(bob.signInId);
	});
});
