import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';
import { authenticatedFetch } from '$lib/api-client';
import { provideTabSignIn } from '$lib/tab-sign-in';
import {
	AuthError,
	SessionRenewedError,
	SIGN_IN_ENDED_HEADER,
	StaleResponseError,
	TOKENS_RENEWED_HEADER,
	WorkspaceSwitchRunningError
} from '$lib/errors';
import {
	beginWorkspaceSwitch,
	endWorkspaceSwitch,
	resetSessionState,
	setWorkspaceUnconfirmed,
	startLogin,
	writesSettled,
	type SessionStates
} from '$lib/session-state';
import { writable } from 'svelte/store';
import { storedProfile } from './harness/stored-profile';

// Every API call goes through authenticatedFetch, which ties its answer to the session scope
// and the sign-in it was sent in (FE-04, FE-05): an answer from an earlier scope is not
// handed to the caller, a 401 to an earlier sign-in doesn't sign the current user out, and
// no write is sent while a workspace switch runs. `fetch` is mocked.

vi.mock('$app/environment', () => ({ browser: true }));

const STORAGE_KEY = 'sindit_auth_user';

/** A promise the test settles. */
function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (error: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

/** Ends the scope with stand-ins for the layout's states (only their stores are touched). */
function endScope(end: 'sign-out' | 'workspace') {
	const list = () => ({ set: () => {} });
	const states = {
		nodesState: { deleteAllNodes: () => {} },
		propertiesState: { deleteAllProperties: () => {} },
		connectionsState: { deleteAllConnections: () => {} },
		linksState: { links: list(), relationships: list() },
		dataspacesState: { dataspaces: writable([]) },
		toastState: { clear: () => {} }
	} as unknown as SessionStates;
	resetSessionState(states, end);
}

let fetchMock: ReturnType<typeof vi.fn>;
let unauthorized: Mock<(event: Event) => void>;

beforeEach(() => {
	fetchMock = vi.fn();
	vi.stubGlobal('fetch', fetchMock);
	unauthorized = vi.fn();
	window.addEventListener('sindit:unauthorized', unauthorized);
	localStorage.setItem(STORAGE_KEY, storedProfile({ username: 'user-b' }));
	// A sign-in (`startLogin`) leaves the workspace unconfirmed until a lookup; these tests
	// start with it confirmed
	setWorkspaceUnconfirmed(false);
});

afterEach(() => {
	window.removeEventListener('sindit:unauthorized', unauthorized);
	vi.unstubAllGlobals();
	localStorage.clear();
});

describe('answers from an earlier session scope (FE-05)', () => {
	it('rejects an answer that arrives after a workspace switch', async () => {
		const answer = deferred<Response>();
		fetchMock.mockReturnValue(answer.promise);
		const request = authenticatedFetch('/api/proxy?endpoint=kg/nodes');

		endScope('workspace');
		answer.resolve(new Response('[]', { status: 200 }));

		await expect(request).rejects.toBeInstanceOf(StaleResponseError);
	});

	it('rejects a failure that arrives after a sign-out as stale', async () => {
		const answer = deferred<Response>();
		fetchMock.mockReturnValue(answer.promise);
		const request = authenticatedFetch('/api/proxy?endpoint=kg/nodes');

		endScope('sign-out');
		answer.reject(new TypeError('Failed to fetch'));

		await expect(request).rejects.toBeInstanceOf(StaleResponseError);
	});

	it('hands over an answer in the same scope', async () => {
		fetchMock.mockResolvedValue(new Response('[]', { status: 200 }));

		const response = await authenticatedFetch('/api/proxy?endpoint=kg/nodes');

		expect(response.status).toBe(200);
	});
});

describe('a 401 and the sign-in it belongs to (FE-04)', () => {
	it('does not sign out the next user for a 401 to the previous sign-in', async () => {
		const answer = deferred<Response>();
		fetchMock.mockReturnValue(answer.promise);
		const request = authenticatedFetch('/api/proxy?endpoint=kg/nodes');

		// The user is signed out, and the next one signs in, before the answer arrives
		endScope('sign-out');
		startLogin();
		answer.resolve(new Response(null, { status: 401 }));

		await expect(request).rejects.toBeInstanceOf(StaleResponseError);
		expect(unauthorized).not.toHaveBeenCalled();
		expect(localStorage.getItem(STORAGE_KEY)).not.toBeNull();
	});

	it('signs out for a 401 to the current sign-in', async () => {
		fetchMock.mockResolvedValue(new Response(null, { status: 401 }));
		// The tab is signed in (made-up id)
		const stop = provideTabSignIn(() => '00000000-0000-4000-8000-00000000000a');

		await expect(authenticatedFetch('/api/proxy?endpoint=kg/nodes')).rejects.toBeInstanceOf(
			AuthError
		);
		stop();

		expect(unauthorized).toHaveBeenCalledTimes(1);
		expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
	});

	it('a 401 to a signed-out tab signs nobody out: the browser may hold a new sign-in (F11.8)', async () => {
		fetchMock.mockResolvedValue(new Response(null, { status: 401 }));

		await expect(authenticatedFetch('/api/proxy?endpoint=vault/path')).rejects.toBeInstanceOf(
			AuthError
		);

		expect(unauthorized).not.toHaveBeenCalled();
		expect(localStorage.getItem(STORAGE_KEY)).not.toBeNull();
	});

	it('does not sign out when the proxy says the request’s sign-in ended (FE-11)', async () => {
		// Another tab signed in again: this tab's own sign-in counter has not changed, and
		// signing out here would end the newer sign-in the tabs share
		fetchMock.mockResolvedValue(
			new Response(JSON.stringify({ error: 'signed in again' }), {
				status: 409,
				headers: { [SIGN_IN_ENDED_HEADER]: 'true' }
			})
		);

		await expect(authenticatedFetch('/api/proxy?endpoint=kg/nodes')).rejects.toBeInstanceOf(
			StaleResponseError
		);

		expect(unauthorized).not.toHaveBeenCalled();
		expect(localStorage.getItem(STORAGE_KEY)).not.toBeNull();
	});
});

describe('writes while a workspace switch runs (FE-05)', () => {
	it('sends no write while a switch runs, and reads and the switch itself', async () => {
		fetchMock.mockImplementation(async () => new Response('{}', { status: 200 }));
		const token = beginWorkspaceSwitch();
		try {
			await expect(
				authenticatedFetch('/api/proxy?endpoint=kg/node', { method: 'POST' })
			).rejects.toBeInstanceOf(WorkspaceSwitchRunningError);
			expect(fetchMock).not.toHaveBeenCalled();

			await authenticatedFetch('/api/proxy?endpoint=kg/nodes');
			await authenticatedFetch('/api/proxy?endpoint=ws/switch', { method: 'POST' }, true);
			expect(fetchMock).toHaveBeenCalledTimes(2);
		} finally {
			endWorkspaceSwitch(token);
		}

		await authenticatedFetch('/api/proxy?endpoint=kg/node', { method: 'POST' });
		expect(fetchMock).toHaveBeenCalledTimes(3);
	});
});

describe('writes a switch waits for (FE-05)', () => {
	it('waits for a write of the current sign-in', async () => {
		const answer = deferred<Response>();
		fetchMock.mockReturnValue(answer.promise);
		const write = authenticatedFetch('/api/proxy?endpoint=kg/node', { method: 'POST' });
		let settled = false;
		const waiting = writesSettled().then(() => (settled = true));

		await new Promise((r) => setTimeout(r, 0));
		expect(settled).toBe(false);
		answer.resolve(new Response('{}', { status: 200 }));
		await write;
		await waiting;
		expect(settled).toBe(true);
	});

	it('does not wait for a write of an earlier sign-in', async () => {
		const answer = deferred<Response>();
		fetchMock.mockReturnValue(answer.promise);
		const write = authenticatedFetch('/api/proxy?endpoint=kg/node', { method: 'POST' }).catch(
			() => {}
		);

		// The user signs out with the write pending; the next one signs in
		endScope('sign-out');
		startLogin();

		await writesSettled();
		answer.resolve(new Response('{}', { status: 200 }));
		await write;
	});
});

describe('an unconfirmed workspace across a reload (FE-05)', () => {
	it('keeps writes refused after the page is loaded again, until a sign-out', async () => {
		const first = await import('$lib/session-state');
		first.setWorkspaceUnconfirmed(true);

		// A reload starts the modules afresh; the tab's session storage stays
		vi.resetModules();
		const reloaded = await import('$lib/session-state');
		const { get } = await import('svelte/store');
		expect(get(reloaded.workspaceUnconfirmed)).toBe(true);

		const list = () => ({ set: () => {} });
		reloaded.resetSessionState(
			{
				nodesState: { deleteAllNodes: () => {} },
				propertiesState: { deleteAllProperties: () => {} },
				connectionsState: { deleteAllConnections: () => {} },
				linksState: { links: list(), relationships: list() },
				dataspacesState: { dataspaces: writable([]) },
				toastState: { clear: () => {} }
			} as unknown as SessionStates,
			'sign-out'
		);
		expect(get(reloaded.workspaceUnconfirmed)).toBe(false);
		expect(sessionStorage.length).toBe(0);
	});
});

describe('a request the proxy did not send, renewing the tokens only (X-03, decision 24)', () => {
	const renewed = () =>
		new Response(JSON.stringify({ error: 'renewed' }), {
			status: 503,
			headers: { [TOKENS_RENEWED_HEADER]: 'true' }
		});

	it('fails the request with "Session renewed, please try again" and sends nothing again (decision 24)', async () => {
		fetchMock.mockResolvedValueOnce(renewed()).mockResolvedValueOnce(new Response('{}'));
		const options = { method: 'POST', body: JSON.stringify({ label: 'a' }) };

		const request = authenticatedFetch('/api/proxy?endpoint=kg/node', options);

		await expect(request).rejects.toBeInstanceOf(SessionRenewedError);
		await expect(request).rejects.toThrow('Session renewed, please try again.');
		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(localStorage.getItem(STORAGE_KEY)).not.toBeNull();
	});

	it('does not send it again after a sign-out', async () => {
		const answer = deferred<Response>();
		fetchMock.mockReturnValueOnce(answer.promise);
		const request = authenticatedFetch('/api/proxy?endpoint=kg/node', { method: 'POST' });

		endScope('sign-out');
		answer.resolve(renewed());

		await expect(request).rejects.toBeInstanceOf(StaleResponseError);
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});
});
