import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';
import { render, waitFor, cleanup, fireEvent } from '@testing-library/svelte';
import { get } from 'svelte/store';
import { GET, POST, DELETE } from '../routes/api/proxy/+server';
import { signInCookies } from './harness/sign-in-cookies';
import { provideTabSignIn } from '$lib/tab-sign-in';
import { authenticatedFetch } from '$lib/api-client';
import {
	SIGN_IN_CHANGED_HEADER,
	SIGN_IN_CHANGED_MESSAGE,
	SIGN_IN_HEADER,
	AuthError,
	SignInChangedError,
	loadFailureText
} from '$lib/errors';
import { goto } from '$app/navigation';
import { isWorkspaceSelected, selectedWorkspace } from '$lib/stores';
import type { ToastState } from '$lib/components/states/toast-state.svelte';
import ModalHarness from './harness/ModalHarness.svelte';
import CreateNewConnection from '$lib/modals/create-new-connection.svelte';
import SessionHarness from './harness/SessionHarness.svelte';
import VaultPage from '../routes/vault/+page.svelte';

// F11.1: besides vault writes (F10.2b), every other write (any method but GET) and every vault
// read is bound to the tab's sign-in: the page names the proxy's id of its sign-in in
// `x-sindit-sign-in`, and the proxy forwards the request only when that is the request's own
// `session_id`; otherwise it answers 409 with `x-sindit-sign-in-changed` before any token is read
// or renewed, without calling the backend. Login, logout, the public paths and other reads don't
// need it. A page shows the refusal and sends nothing again. The backend is mocked; ids are made
// up.

vi.mock('$env/dynamic/public', () => ({
	env: { PUBLIC_SINDIT_BACKEND_API: 'http://backend.test' }
}));
// A 401 sends the page to the start page
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));

const BACKEND = 'http://backend.test';
const OTHER_SIGN_IN = '00000000-0000-4000-8000-00000000000b';

const HANDLERS = { GET, POST, DELETE } as const;
type Method = keyof typeof HANDLERS;

function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((r) => (resolve = r));
	return { promise, resolve };
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
	new Response(JSON.stringify(body), {
		status,
		headers: { 'Content-Type': 'application/json', ...headers }
	});

let backendFetch: Mock<(url: string, init?: RequestInit) => Promise<Response>>;

// A request of the page through the proxy, with the cookies of one sign-in; `signIn` is what the
// page names: 'own' (the cookie's id), another sign-in's id, or none. `expired`: the access token
// cookie is gone, so the proxy would have to renew the tokens first.
async function throughProxy(
	method: Method,
	endpoint: string,
	signIn: 'own' | 'other' | 'none',
	{ expired = false }: { expired?: boolean } = {}
) {
	const values = signInCookies('alice', expired ? { access: null } : {});
	const cookies = {
		get: (name: string) => values[name],
		getAll: () => Object.entries(values).map(([name, value]) => ({ name, value })),
		set: vi.fn()
	};
	const headers: Record<string, string> = { 'Content-Type': 'application/json' };
	if (signIn !== 'none')
		headers[SIGN_IN_HEADER] = signIn === 'own' ? values.session_id : OTHER_SIGN_IN;
	const url = new URL(`http://frontend.test/api/proxy?endpoint=${endpoint}`);
	const request = new Request(url, {
		method,
		headers,
		body: method === 'GET' ? undefined : JSON.stringify({ label: 'made-up' })
	});
	const res = await HANDLERS[method]({ request, cookies, url } as never);
	return { res, cookies };
}

beforeEach(() => {
	// The backend, and the proxy for the page's requests (relative URLs)
	backendFetch = vi.fn(async (url: string) => {
		const path = new URL(url, 'http://frontend.test').pathname;
		if (path === '/token') return json({ access_token: 'a.b.c', refresh_token: 'r' });
		if (path === '/token/refresh') return json({ access_token: 'a.b.c', refresh_token: 'r2' });
		return json({ ok: true });
	});
	vi.stubGlobal('fetch', backendFetch);
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

// One request per prefix the pages write to, and the vault list read
const BOUND: Array<[Method, string]> = [
	['POST', 'kg/node'],
	['DELETE', 'kg/node?node_uri=made-up'],
	['POST', 'dataspace/management'],
	['DELETE', 'dataspace/management?node_uri=made-up'],
	['POST', 'connection/refresh?node_uri=made-up'],
	['POST', 'connections/refresh'],
	['POST', 'ws/switch?workspace_name=made-up'],
	['POST', 'vault/secret'],
	['DELETE', 'vault/secret'],
	['GET', 'vault/path']
];

describe('the proxy binds writes and vault reads to the request’s sign-in (F11.1)', () => {
	it.each(BOUND)('forwards %s %s with the request’s own sign-in id', async (method, endpoint) => {
		const { res } = await throughProxy(method, endpoint, 'own');
		expect(res.status).toBe(200);
		expect(backendFetch).toHaveBeenCalledTimes(1);
		expect(new URL(backendFetch.mock.calls[0][0]).pathname).toBe(`/${endpoint.split('?')[0]}`);
	});

	it.each(BOUND.flatMap(([m, e]) => [[m, e, 'none'] as const, [m, e, 'other'] as const]))(
		'refuses %s %s with %s sign-in id (409), calling no backend',
		async (method, endpoint, signIn) => {
			const { res } = await throughProxy(method, endpoint, signIn);
			expect(res.status).toBe(409);
			expect(res.headers.get(SIGN_IN_CHANGED_HEADER)).toBe('true');
			expect(backendFetch).not.toHaveBeenCalled();
		}
	);

	it('a vault read is never kept by a cache', async () => {
		const { res } = await throughProxy('GET', 'vault/path', 'own');
		expect(res.status).toBe(200);
		expect(res.headers.get('Cache-Control')).toBe('no-store');
	});

	it.each<[Method, string]>([
		['POST', 'kg/node'],
		['GET', 'vault/path']
	])(
		'refuses %s %s naming a sign-in while the browser holds none (409, not 401)',
		async (method, endpoint) => {
			const url = new URL(`http://frontend.test/api/proxy?endpoint=${endpoint}`);
			const cookies = { get: () => undefined, getAll: () => [], set: vi.fn() };
			const request = (headers: Record<string, string>) =>
				new Request(url, { method, headers, body: method === 'GET' ? undefined : '{}' });
			const named = await HANDLERS[method]({
				request: request({ [SIGN_IN_HEADER]: OTHER_SIGN_IN }),
				cookies,
				url
			} as never);
			expect(named.status).toBe(409);
			expect(named.headers.get(SIGN_IN_CHANGED_HEADER)).toBe('true');
			// A signed-out tab names none: signed out, as before
			const unnamed = await HANDLERS[method]({ request: request({}), cookies, url } as never);
			expect(unnamed.status).toBe(401);
			expect(backendFetch).not.toHaveBeenCalled();
		}
	);

	it('refuses before renewing the tokens: no refresh is spent, no cookie set', async () => {
		const { res, cookies } = await throughProxy('POST', 'kg/node', 'other', { expired: true });
		expect(res.status).toBe(409);
		expect(backendFetch).not.toHaveBeenCalled();
		expect(cookies.set).not.toHaveBeenCalled();
	});

	it.each<[Method, string]>([
		['GET', 'kg/nodes'],
		['GET', 'users/me'],
		['GET', 'ws/get'],
		['GET', 'metamodel/get_data_type'],
		['GET', 'connections/refresh/status']
	])('forwards the read %s %s without a sign-in id', async (method, endpoint) => {
		const { res } = await throughProxy(method, endpoint, 'none');
		expect(res.status).toBe(200);
		expect(backendFetch).toHaveBeenCalledTimes(1);
	});

	it.each(['health/live', 'health/ready', 'openapi.json'])(
		'forwards the public GET %s without a session or sign-in id',
		async (endpoint) => {
			const url = new URL(`http://frontend.test/api/proxy?endpoint=${endpoint}`);
			const cookies = { get: () => undefined, getAll: () => [], set: vi.fn() };
			const res = await GET({ request: new Request(url), cookies, url } as never);
			expect(res.status).toBe(200);
			expect(backendFetch.mock.calls[0][0]).toBe(`${BACKEND}/${endpoint}`);
		}
	);

	it('signs in and out without a sign-in id', async () => {
		const set = new Map<string, string>();
		const cookies = {
			get: (name: string) => set.get(name),
			getAll: () => [...set].map(([name, value]) => ({ name, value })),
			set: (name: string, value: string) => set.set(name, value)
		};
		const loginUrl = new URL('http://frontend.test/api/proxy?endpoint=login');
		const login = await POST({
			request: new Request(loginUrl, {
				method: 'POST',
				body: JSON.stringify({ username: 'alice', password: 'not-a-real-password' })
			}),
			cookies,
			url: loginUrl
		} as never);
		expect(login.status).toBe(200);
		expect((await login.json()).signIn).toBe(set.get('session_id'));

		const logoutUrl = new URL('http://frontend.test/api/proxy?endpoint=logout');
		const logout = await POST({
			request: new Request(logoutUrl, { method: 'POST' }),
			cookies,
			url: logoutUrl
		} as never);
		expect(logout.status).toBe(200);
		expect(await logout.json()).toEqual({ success: true });
		expect(backendFetch.mock.calls.map(([url]) => new URL(url).pathname)).toEqual([
			'/token',
			'/token/logout'
		]);
	});
});

// F11.8: a sign-out removes the sign-in's token cookies and keeps `session_id` (FE-11). A
// signed-out tab names no sign-in: in such a browser it is not signed in (401, as before F11.1),
// not refused as another sign-in's tab; with a live session the refusal stays.
describe('a signed-out tab is asked to sign in (F11.8)', () => {
	// The browser's cookies: set by the proxy's answers, removed by a maxAge of 0
	function cookieJar() {
		const jar = new Map<string, string>();
		return {
			jar,
			get: (name: string) => jar.get(name),
			getAll: () => [...jar].map(([name, value]) => ({ name, value })),
			set: (name: string, value: string, options?: { maxAge?: number }) => {
				if (options?.maxAge === 0) jar.delete(name);
				else jar.set(name, value);
			}
		};
	}
	type Jar = ReturnType<typeof cookieJar>;

	async function send(
		method: Method,
		endpoint: string,
		cookies: Jar,
		headers: Record<string, string> = {}
	) {
		const url = new URL(`http://frontend.test/api/proxy?endpoint=${endpoint}`);
		const body =
			endpoint === 'login'
				? JSON.stringify({ username: 'alice', password: 'not-a-real-password' })
				: method === 'GET'
					? undefined
					: '{}';
		return HANDLERS[method]({
			request: new Request(url, { method, headers, body }),
			cookies,
			url
		} as never);
	}

	// Signs in, then out: by the Log Out button (a logout by the cookies alone), or as F11.5 ends
	// an old profile's session (a logout naming its sign-in)
	async function signedOut(logout: 'unnamed' | 'named') {
		const cookies = cookieJar();
		expect((await send('POST', 'login', cookies)).status).toBe(200);
		const signIn = cookies.get('session_id')!;
		const named: Record<string, string> = logout === 'named' ? { [SIGN_IN_HEADER]: signIn } : {};
		expect(await (await send('POST', 'logout', cookies, named)).json()).toEqual({
			success: true
		});
		// `session_id` stays, its token cookies are gone
		expect([...cookies.jar.keys()]).toEqual(['session_id']);
		backendFetch.mockClear();
		return { cookies, signIn };
	}

	const READ_AND_WRITE: Array<[Method, string]> = [
		['GET', 'vault/path'],
		['POST', 'kg/node']
	];
	const CASES = READ_AND_WRITE.flatMap(([m, e]) => [
		[m, e, 'unnamed'] as const,
		[m, e, 'named'] as const
	]);

	it.each(CASES)(
		'answers %s %s without a sign-in id after a sign-out (%s logout) with 401',
		async (method, endpoint, logout) => {
			const { cookies } = await signedOut(logout);
			const res = await send(method, endpoint, cookies);
			expect(res.status).toBe(401);
			expect(res.headers.get(SIGN_IN_CHANGED_HEADER)).toBeNull();
			expect(backendFetch).not.toHaveBeenCalled();
		}
	);

	it.each(CASES)(
		'refuses %s %s naming another sign-in after a sign-out (%s logout): 409, as F11.1',
		async (method, endpoint, logout) => {
			const { cookies } = await signedOut(logout);
			const res = await send(method, endpoint, cookies, { [SIGN_IN_HEADER]: OTHER_SIGN_IN });
			expect(res.status).toBe(409);
			expect(res.headers.get(SIGN_IN_CHANGED_HEADER)).toBe('true');
			expect(backendFetch).not.toHaveBeenCalled();
		}
	);

	it.each(CASES)(
		'answers %s %s naming the ended sign-in itself (%s logout) with 401',
		async (method, endpoint, logout) => {
			const { cookies, signIn } = await signedOut(logout);
			const res = await send(method, endpoint, cookies, { [SIGN_IN_HEADER]: signIn });
			expect(res.status).toBe(401);
			expect(backendFetch).not.toHaveBeenCalled();
		}
	);

	it.each(READ_AND_WRITE)(
		'still refuses %s %s without a sign-in id while the session has only its refresh token',
		async (method, endpoint) => {
			const { res, cookies } = await throughProxy(method, endpoint, 'none', { expired: true });
			expect(res.status).toBe(409);
			expect(res.headers.get(SIGN_IN_CHANGED_HEADER)).toBe('true');
			expect(backendFetch).not.toHaveBeenCalled();
			expect(cookies.set).not.toHaveBeenCalled();
		}
	);

	it('a signed-out tab’s 401 arriving after another tab’s sign-in leaves that sign-in alone', async () => {
		const { cookies } = await signedOut('unnamed');
		// The layout's handler: a 401 signs the browser out (a logout by the cookies alone)
		const logouts: number[] = [];
		const unauthorized = async () => {
			logouts.push((await send('POST', 'logout', cookies)).status);
		};
		window.addEventListener('sindit:unauthorized', unauthorized);
		// The signed-out tab's vault read is answered by the cookies it was sent with ...
		const answer = await send('GET', 'vault/path', cookies);
		const held = deferred<Response>();
		const backend = backendFetch;
		vi.stubGlobal(
			'fetch',
			vi.fn((url: string, init?: RequestInit) =>
				url.startsWith('/api/proxy') ? held.promise : backend(url, init)
			)
		);
		const request = authenticatedFetch('/api/proxy?endpoint=vault/path').catch((e) => e);
		// ... and reaches it only after another tab has signed in and stored its profile and pins
		expect((await send('POST', 'login', cookies)).status).toBe(200);
		const newSignIn = cookies.get('session_id')!;
		localStorage.setItem('sindit_auth_user', '{"made-up":"profile of the new sign-in"}');
		localStorage.setItem('sindit_canvas_pins_signin', 'new-sign-in-marker');
		localStorage.setItem('sindit_canvas_pins:alice:ws-a', '{"version":1,"pins":{}}');
		held.resolve(answer);

		expect(answer.status).toBe(401);
		expect(await request).toBeInstanceOf(AuthError);
		await new Promise((r) => setTimeout(r, 0));
		window.removeEventListener('sindit:unauthorized', unauthorized);
		expect(logouts).toEqual([]);
		expect(cookies.get(`api_token_${newSignIn}`)).toBeDefined();
		expect(localStorage.getItem('sindit_auth_user')).not.toBeNull();
		expect(localStorage.getItem('sindit_canvas_pins_signin')).toBe('new-sign-in-marker');
		expect(localStorage.getItem('sindit_canvas_pins:alice:ws-a')).not.toBeNull();
		// The tab goes to the start page
		expect(goto).toHaveBeenCalledWith('/');
		localStorage.clear();
	});

	it('the signed-out vault page does not say the sign-in changed', async () => {
		const { cookies } = await signedOut('unnamed');
		const answers: number[] = [];
		vi.stubGlobal(
			'fetch',
			vi.fn(async (input: string, init: RequestInit = {}) => {
				const url = new URL(input, 'http://frontend.test');
				const res = await HANDLERS[(init.method ?? 'GET') as Method]({
					request: new Request(url, init),
					cookies,
					url
				} as never);
				answers.push(res.status);
				return res;
			})
		);
		let toastState!: ToastState;
		const { container } = render(SessionHarness, {
			props: {
				page: VaultPage,
				onStates: (s: { toastState: ToastState }) => (toastState = s.toastState)
			}
		});
		await waitFor(() => expect(answers).toHaveLength(1));
		await new Promise((r) => setTimeout(r, 0));
		const shown = [
			container.textContent ?? '',
			...get(toastState.toasts).map((t) => `${t.title} ${t.message}`)
		].join('\n');
		expect(shown).not.toContain('could not be confirmed');
		expect(shown).not.toContain(SIGN_IN_CHANGED_MESSAGE);
		// The list read was answered as signed out
		expect(answers).toEqual([401]);
		cleanup();
	});
});

describe('the page names the tab’s sign-in and takes the refusal (F11.1)', () => {
	const TAB_SIGN_IN = '00000000-0000-4000-8000-00000000000a';
	let tabSignIn: string | null;
	let stop: () => void;

	beforeEach(() => {
		tabSignIn = TAB_SIGN_IN;
		stop = provideTabSignIn(() => tabSignIn);
	});
	afterEach(() => stop());

	const sentSignIn = (call = 0) =>
		new Headers((backendFetch.mock.calls[call][1] as RequestInit | undefined)?.headers).get(
			SIGN_IN_HEADER
		);

	it('names the tab’s current sign-in in every request', async () => {
		await authenticatedFetch('/api/proxy?endpoint=kg/node', { method: 'POST', body: '{}' });
		await authenticatedFetch('/api/proxy?endpoint=vault/path');
		tabSignIn = null;
		await authenticatedFetch('/api/proxy?endpoint=kg/node', { method: 'POST', body: '{}' });

		expect(sentSignIn(0)).toBe(TAB_SIGN_IN);
		expect(sentSignIn(1)).toBe(TAB_SIGN_IN);
		// Signed out: none is named, and the proxy refuses a write or vault read
		expect(sentSignIn(2)).toBeNull();
	});

	it('keeps the sign-in a caller names, and the other headers', async () => {
		await authenticatedFetch('/api/proxy?endpoint=vault/secret', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', [SIGN_IN_HEADER]: OTHER_SIGN_IN },
			body: '{}'
		});
		const headers = new Headers((backendFetch.mock.calls[0][1] as RequestInit).headers);
		expect(headers.get(SIGN_IN_HEADER)).toBe(OTHER_SIGN_IN);
		expect(headers.get('Content-Type')).toBe('application/json');
	});

	it('throws SignInChangedError for the refusal, whose text a page shows', async () => {
		backendFetch.mockResolvedValue(
			json({ error: 'refused' }, 409, { [SIGN_IN_CHANGED_HEADER]: 'true' })
		);
		const err = await authenticatedFetch('/api/proxy?endpoint=vault/path').catch((e) => e);
		expect(err).toBeInstanceOf(SignInChangedError);
		expect(err.message).toBe(SIGN_IN_CHANGED_MESSAGE);
		expect(loadFailureText(err)).toBe(SIGN_IN_CHANGED_MESSAGE);
		expect(backendFetch).toHaveBeenCalledTimes(1);
	});

	it('another 409 stays an answer', async () => {
		backendFetch.mockResolvedValue(json({ error: 'switch' }, 409));
		const res = await authenticatedFetch('/api/proxy?endpoint=kg/node', { method: 'POST' });
		expect(res.status).toBe(409);
	});

	describe('a dialog shows the refusal and sends nothing again', () => {
		beforeEach(() => {
			selectedWorkspace.set('ws-a');
			isWorkspaceSelected.set(true);
			vi.spyOn(console, 'error').mockImplementation(() => {});
			backendFetch.mockImplementation(async (url: string, init: RequestInit = {}) => {
				if (url.includes('endpoint=ws/get')) {
					return json({ name: 'ws-a', uri: 'http://sindit#ws-a' });
				}
				if (url.includes('endpoint=vault/path')) return json({ secret_paths: [] });
				if (url.includes('endpoint=kg/connection') && init.method === 'POST') {
					return json({ error: 'refused' }, 409, { [SIGN_IN_CHANGED_HEADER]: 'true' });
				}
				return json({ detail: 'Not found' }, 404);
			});
		});

		afterEach(() => {
			cleanup();
			selectedWorkspace.set('');
			isWorkspaceSelected.set(false);
		});

		it('the connection dialog', async () => {
			let toastState!: ToastState;
			const { container } = render(ModalHarness, {
				props: {
					modal: CreateNewConnection,
					settings: { type: 'component', component: 'createNewConnection' },
					onStates: (s: { toastState: ToastState }) => (toastState = s.toastState)
				}
			});
			await waitFor(() => expect(container.querySelector('#conn-label')).not.toBeNull());
			const input = (id: string, value: string) =>
				fireEvent.input(container.querySelector(id)!, { target: { value } });
			await input('#conn-label', 'Broker');
			await fireEvent.change(container.querySelector('#conn-type')!, {
				target: { value: 'MQTT' }
			});
			await input('#conn-host', 'broker.example');
			await input('#conn-port', '1883');
			const create = Array.from(container.querySelectorAll('button')).find((b) =>
				b.textContent?.trim().startsWith('Create')
			)!;
			await fireEvent.click(create);

			await waitFor(() => expect(get(toastState.toasts)).toHaveLength(1));
			expect(get(toastState.toasts)[0].message).toBe(
				`Failed to create connection: ${SIGN_IN_CHANGED_MESSAGE}`
			);
			const writes = backendFetch.mock.calls.filter(
				([url, init]) => String(url).includes('endpoint=kg/connection') && init?.method === 'POST'
			);
			expect(writes).toHaveLength(1);
			expect(new Headers(writes[0][1]?.headers).get(SIGN_IN_HEADER)).toBe(TAB_SIGN_IN);
		});
	});
});
