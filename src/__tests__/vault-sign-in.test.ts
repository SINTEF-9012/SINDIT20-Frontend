import { describe, it, vi, expect, beforeEach, afterEach } from 'vitest';
import { GET, POST, DELETE } from '../routes/api/proxy/+server';
import { SIGN_IN_CHANGED_HEADER, SIGN_IN_HEADER, SignInChangedError } from '$lib/errors';
import { testAccessToken, testRefreshToken } from './harness/sign-in-cookies';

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
	if (path === '/token/logout') return new Response(null, { status: 204 });
	const user = userOfToken((init.headers as Record<string, string>).Authorization);
	if (path === '/users/me') {
		if (profileGate) await profileGate;
		return json({ username: user });
	}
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
