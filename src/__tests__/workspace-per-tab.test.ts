import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, waitFor, cleanup, fireEvent } from '@testing-library/svelte';
import { get } from 'svelte/store';
import { isWorkspaceSelected, selectedWorkspace } from '$lib/stores';
import { authenticatedFetch } from '$lib/api-client';
import { getCurrentWorkspace } from '$lib/utils';
import { switchWorkspace } from '$apis/sindit-backend/workspace';
import { reloadPage } from '$lib/reload-page';
import { resetTabWorkspaceForTests, setTabWorkspace, tabWorkspaceUri } from '$lib/tab-workspace';
import {
	currentScope,
	isCurrentScope,
	resetSessionState,
	setWorkspaceUnconfirmed,
	type SessionStates
} from '$lib/session-state';
import { WORKSPACE_REFUSED_HEADER } from '$lib/errors';
import { storedProfile } from './harness/stored-profile';

// A workspace per browser tab (X-06, decision 12 as changed 2026-12-08): each tab keeps its
// workspace and sends it with every request as `X-Workspace`; a new tab starts at the default;
// a switch in one tab leaves the other tabs' workspace alone; a workspace the backend refuses
// falls back to the default with a message. The proxy is mocked. A second tab is a second
// copy of the page's modules.

vi.mock('$app/environment', () => ({ browser: true }));
vi.mock('$lib/reload-page', () => ({ reloadPage: vi.fn(), loadPage: vi.fn() }));

import SessionHarness from './harness/SessionHarness.svelte';
import LayoutHarness from './harness/LayoutHarness.svelte';
import WorkspacesPage from '../routes/workspaces/+page.svelte';

const KEY = 'sindit_tab_workspace';
const uri = (name: string) => `http://sindit#${name}`;
const workspaces = ['ws-a', 'ws-b'].map((name) => ({ name, uri: uri(name), is_default: false }));

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}) {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'Content-Type': 'application/json', ...headers }
	});
}

function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((res) => (resolve = res));
	return { promise, resolve };
}

/** Another open tab: its own copy of the page's modules. */
async function otherTab() {
	vi.resetModules();
	const tab = await import('$lib/tab-workspace');
	const client = await import('$lib/api-client');
	return { ...tab, authenticatedFetch: client.authenticatedFetch };
}

let fetchMock: ReturnType<typeof vi.fn>;
// The backend's default workspace (the last one switched to)
let defaultWorkspace = 'ws-a';
// Workspaces the backend refuses (deleted, or another account's)
let refused: string[] = [];
// Answers the test settles, by endpoint
let held: Record<string, Promise<Response>> = {};

const headerOf = (init?: RequestInit) => new Headers(init?.headers).get('x-workspace');
/** The X-Workspace header of each request to `endpoint`. */
const headersTo = (endpoint: string) =>
	fetchMock.mock.calls
		.filter(([url]) => String(url).includes(`endpoint=${endpoint}`))
		.map(([, init]) => headerOf(init));

const refusal = () =>
	jsonResponse({ detail: 'refused' }, 403, { [WORKSPACE_REFUSED_HEADER]: 'true' });

async function proxy(url: string, init?: RequestInit): Promise<Response> {
	const endpoint = new URL(url, 'http://frontend.test').searchParams.get('endpoint') ?? '';
	if (endpoint in held) {
		// Once: a request sent again is answered as usual
		const answer = held[endpoint];
		delete held[endpoint];
		return answer;
	}
	const named = headerOf(init);
	if (named !== null && refused.includes(named)) return refusal();
	if (endpoint === 'health/ready') return new Response(null, { status: 204 });
	if (endpoint === 'ws/get') {
		const name = named ? named.split('#')[1] : defaultWorkspace;
		return jsonResponse({ name, uri: uri(name) });
	}
	if (endpoint === 'ws/list') return jsonResponse(workspaces);
	if (endpoint.startsWith('ws/switch')) {
		const name = decodeURIComponent(url.split('workspace_name=')[1]).split('#')[1];
		defaultWorkspace = name;
		return jsonResponse({ name, uri: uri(name) });
	}
	return jsonResponse({});
}

beforeEach(() => {
	localStorage.clear();
	sessionStorage.clear();
	resetTabWorkspaceForTests();
	defaultWorkspace = 'ws-a';
	refused = [];
	held = {};
	selectedWorkspace.set('');
	isWorkspaceSelected.set(false);
	fetchMock = vi.fn(async (url: string, init?: RequestInit) => proxy(String(url), init));
	vi.stubGlobal('fetch', fetchMock);
	setWorkspaceUnconfirmed(false);
	vi.mocked(reloadPage).mockClear();
});

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

describe('the X-Workspace header of a tab (X-06)', () => {
	it('sends each tab’s own workspace', async () => {
		const tabB = await otherTab();
		setTabWorkspace(uri('ws-a'));
		tabB.setTabWorkspace(uri('ws-b'));

		await authenticatedFetch('/api/proxy?endpoint=kg/nodes');
		await tabB.authenticatedFetch('/api/proxy?endpoint=kg/nodes');
		await authenticatedFetch('/api/proxy?endpoint=kg/node', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: '{}'
		});

		expect(headersTo('kg/nodes')).toEqual([uri('ws-a'), uri('ws-b')]);
		const [, write] = fetchMock.mock.calls.find(([url]) => String(url).endsWith('kg/node'))!;
		expect(new Headers(write.headers).get('content-type')).toBe('application/json');
		expect(headerOf(write)).toBe(uri('ws-a'));
	});

	it('sends none before the tab has a workspace, and none with the switch itself', async () => {
		await authenticatedFetch('/api/proxy?endpoint=kg/nodes');
		setTabWorkspace(uri('ws-a'));
		await switchWorkspace(uri('ws-b'));

		expect(headersTo('kg/nodes')).toEqual([null]);
		expect(headersTo('ws/switch?workspace_name=')).toEqual([null]);
	});

	it("takes the switch's 403 (an account refused, F13.2) for no refusal of the tab's workspace", async () => {
		const refusedEvents = vi.fn();
		window.addEventListener('sindit:workspace-refused', refusedEvents);
		setTabWorkspace(uri('ws-a'));
		fetchMock.mockImplementationOnce(async () =>
			jsonResponse({ detail: 'The account is refused.' }, 403)
		);

		await expect(switchWorkspace('ws new', { createOnly: true })).rejects.toMatchObject({
			statusCode: 403,
			message: 'The account is refused.'
		});

		expect(refusedEvents).not.toHaveBeenCalled();
		expect(tabWorkspaceUri()).toBe(uri('ws-a'));
		window.removeEventListener('sindit:workspace-refused', refusedEvents);
	});

	it('percent-encodes a workspace that is not printable ASCII', async () => {
		setTabWorkspace('http://sindit#værksted');
		await authenticatedFetch('/api/proxy?endpoint=kg/nodes');

		expect(headersTo('kg/nodes')).toEqual([encodeURIComponent('http://sindit#værksted')]);
	});

	it('starts a new tab at the default workspace and keeps it as the tab’s', async () => {
		defaultWorkspace = 'ws-b';

		const workspace = await getCurrentWorkspace();

		expect(workspace.name).toBe('ws-b');
		expect(headersTo('ws/get')).toEqual([null]);
		expect(tabWorkspaceUri()).toBe(uri('ws-b'));
		// The default changes (another tab switched): this tab stays where it is
		defaultWorkspace = 'ws-a';
		expect((await getCurrentWorkspace()).name).toBe('ws-b');
		expect(headersTo('ws/get')).toEqual([null, uri('ws-b')]);
	});

	it('drops what was read before the tab had its workspace, also once its body is read', async () => {
		// e.g. a list a page loads on opening, sent to the default, which another tab changes
		const scope = currentScope();
		const early = await authenticatedFetch('/api/proxy?endpoint=dataspace/list');
		defaultWorkspace = 'ws-b';
		await getCurrentWorkspace();
		await early.json();

		// The loaders check the scope after reading the body: this answer is dropped
		expect(isCurrentScope(scope)).toBe(false);
		expect(get(selectedWorkspace)).toBe('ws-b');
	});

	it('clears what was shown before the tab had its workspace', async () => {
		let states!: SessionStates;
		render(SessionHarness, { props: { page: null, onStates: (s: SessionStates) => (states = s) } });
		// A list loaded from the default before the lookup, which another tab changed since
		states.dataspacesState.dataspaces.set([{ id: 'ds-a' } as never]);
		defaultWorkspace = 'ws-b';

		await getCurrentWorkspace();

		expect(get(states.dataspacesState.dataspaces)).toEqual([]);
		expect(get(selectedWorkspace)).toBe('ws-b');
	});

	it('confirms no workspace from an answer without a URI it can send', async () => {
		setWorkspaceUnconfirmed(true);
		fetchMock.mockImplementation(async () => jsonResponse({ name: 'ws-b', uri: '' }));

		const workspace = await getCurrentWorkspace();

		expect(workspace.name).toBe('');
		expect(get(selectedWorkspace)).toBe('');
		expect(tabWorkspaceUri()).toBeNull();
		await expect(
			authenticatedFetch('/api/proxy?endpoint=kg/node', { method: 'POST' })
		).rejects.toMatchObject({ code: 'SWITCH_RUNNING' });
	});
});

describe('a reload and a copy of the tab (X-06)', () => {
	it('keeps the workspace over a reload of the tab', async () => {
		setTabWorkspace(uri('ws-b'));
		window.dispatchEvent(new Event('pagehide'));

		resetTabWorkspaceForTests(); // the page loads again
		expect(tabWorkspaceUri()).toBe(uri('ws-b'));
	});

	it('gives a tab copied from an open tab no workspace: it starts at the default', async () => {
		// Stored by the tab's previous page, taken by the page now open
		sessionStorage.setItem(KEY, uri('ws-b'));
		expect(tabWorkspaceUri()).toBe(uri('ws-b'));

		// A duplicated tab, or a window a script opens, gets a copy of the session storage
		const copy = sessionStorage.getItem(KEY);
		expect(copy).toBeNull();
	});

	it('starts at the default when the stored workspace can not be sent', async () => {
		sessionStorage.setItem(KEY, `http://sindit#${'x'.repeat(2100)}`);

		expect(tabWorkspaceUri()).toBeNull();
		expect((await getCurrentWorkspace()).name).toBe('ws-a');
		expect(headersTo('ws/get')).toEqual([null]);
	});

	it('uses the workspace chosen even when the session storage refuses writes', async () => {
		sessionStorage.setItem(KEY, uri('ws-a'));
		vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
			throw new Error('QuotaExceededError');
		});
		vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
			throw new Error('SecurityError');
		});
		try {
			expect(tabWorkspaceUri()).toBe(uri('ws-a'));
			setTabWorkspace(uri('ws-b'));
			window.dispatchEvent(new Event('pagehide'));
			await authenticatedFetch('/api/proxy?endpoint=kg/nodes');

			expect(headersTo('kg/nodes')).toEqual([uri('ws-b')]);
		} finally {
			vi.restoreAllMocks();
		}
	});
});

describe('switching in one tab (X-06)', () => {
	const button = (name: string) =>
		document.querySelector<HTMLButtonElement>(`#workspace-${name} button`)!;

	async function openWorkspaces() {
		render(SessionHarness, { props: { page: WorkspacesPage, onStates: () => {} } });
		await waitFor(() => expect(get(selectedWorkspace)).toBe('ws-a'));
		await waitFor(() => expect(button('ws-b')).not.toBeNull());
	}

	it('changes that tab and the default, not another open tab', async () => {
		const tabB = await otherTab();
		tabB.setTabWorkspace(uri('ws-a'));
		await openWorkspaces();

		await fireEvent.click(button('ws-b'));
		await waitFor(() => expect(get(selectedWorkspace)).toBe('ws-b'));

		expect(defaultWorkspace).toBe('ws-b');
		fetchMock.mockClear();
		await authenticatedFetch('/api/proxy?endpoint=kg/nodes');
		await tabB.authenticatedFetch('/api/proxy?endpoint=kg/nodes');
		expect(headersTo('kg/nodes')).toEqual([uri('ws-b'), uri('ws-a')]);
	});

	it('switches when a write sent before the switch is refused after it began', async () => {
		const refusedEvents = vi.fn();
		window.addEventListener('sindit:workspace-refused', refusedEvents);
		await openWorkspaces();
		const write = deferred<Response>();
		held['kg/node'] = write.promise;
		const pending = authenticatedFetch('/api/proxy?endpoint=kg/node', { method: 'POST' });

		await fireEvent.click(button('ws-b'));
		// The switch waits for the write; its refusal arrives meanwhile
		write.resolve(refusal());

		await expect(pending).rejects.toMatchObject({ code: 'STALE_RESPONSE' });
		await waitFor(() => expect(get(selectedWorkspace)).toBe('ws-b'));
		expect(tabWorkspaceUri()).toBe(uri('ws-b'));
		expect(refusedEvents).not.toHaveBeenCalled();
		window.removeEventListener('sindit:workspace-refused', refusedEvents);
	});

	it('shows the list in a new tab whose workspace was looked up before the list arrived', async () => {
		const list = deferred<Response>();
		held['ws/list'] = list.promise;
		render(SessionHarness, { props: { page: WorkspacesPage, onStates: () => {} } });
		await waitFor(() => expect(headersTo('ws/list')).toHaveLength(1));
		// The layout's lookup answers first
		await getCurrentWorkspace();

		list.resolve(jsonResponse(workspaces));

		await waitFor(() => expect(button('ws-b')).not.toBeNull());
		expect(get(selectedWorkspace)).toBe('ws-a');
	});

	it('does not switch to a workspace whose URI is too long for the header', async () => {
		const long = { name: 'ws-long', uri: `http://sindit#${'x'.repeat(2100)}`, is_default: false };
		fetchMock.mockImplementation(async (url: string, init?: RequestInit) =>
			String(url).includes('endpoint=ws/list')
				? jsonResponse([...workspaces, long])
				: proxy(String(url), init)
		);
		await openWorkspaces();

		await fireEvent.click(button('ws-long'));

		expect(headersTo('ws/switch?workspace_name=')).toEqual([]);
		expect(get(selectedWorkspace)).toBe('ws-a');
		expect(tabWorkspaceUri()).toBe(uri('ws-a'));
	});
});

describe('a workspace the backend refuses (X-06)', () => {
	let states!: SessionStates;

	async function openSignedIn() {
		localStorage.setItem('sindit_auth_user', storedProfile({ username: 'user-a' }));
		render(LayoutHarness, { props: { onStates: (s: SessionStates) => (states = s) } });
	}

	it('falls back to the default workspace with a message', async () => {
		// The tab's workspace was deleted in another tab
		setTabWorkspace(uri('ws-gone'));
		refused = [uri('ws-gone')];

		await openSignedIn();

		await waitFor(() => expect(get(selectedWorkspace)).toBe('ws-a'));
		expect(tabWorkspaceUri()).toBe(uri('ws-a'));
		// Asked for the tab's workspace, then (refused) for the default
		const lookups = headersTo('ws/get');
		expect(lookups.indexOf(uri('ws-gone'))).toBeGreaterThanOrEqual(0);
		expect(lookups.lastIndexOf(null)).toBeGreaterThan(lookups.indexOf(uri('ws-gone')));
		const toasts = get(states.toastState.toasts);
		expect(toasts.map((t) => t.title)).toContain('Workspace not available');
		expect(reloadPage).not.toHaveBeenCalled();
		// Its next requests name the default
		fetchMock.mockClear();
		await authenticatedFetch('/api/proxy?endpoint=kg/nodes');
		expect(headersTo('kg/nodes')).toEqual([uri('ws-a')]);
	});

	it('drops the refused answer and the data shown for that workspace', async () => {
		setTabWorkspace(uri('ws-b'));
		await openSignedIn();
		await waitFor(() => expect(get(selectedWorkspace)).toBe('ws-b'));
		states.dataspacesState.dataspaces.set([{ id: 'ds-b' } as never]);
		refused = [uri('ws-b')];

		// Two requests refused with it: one fallback
		const answers = await Promise.allSettled([
			authenticatedFetch('/api/proxy?endpoint=kg/nodes'),
			authenticatedFetch('/api/proxy?endpoint=dataspace/list')
		]);

		for (const answer of answers) {
			expect(answer).toMatchObject({ status: 'rejected', reason: { code: 'STALE_RESPONSE' } });
		}
		expect(get(states.dataspacesState.dataspaces)).toEqual([]);
		await waitFor(() => expect(get(selectedWorkspace)).toBe('ws-a'));
		expect(tabWorkspaceUri()).toBe(uri('ws-a'));
		const titles = get(states.toastState.toasts).map((t) => t.title);
		expect(titles.filter((t) => t === 'Workspace not available')).toHaveLength(1);
	});

	// F17.6: one wording whether the refusal comes on the tab's next request or after a reload
	const fallbackText = () =>
		get(states.toastState.toasts)
			.filter((t) => t.title === 'Workspace not available')
			.map((t) => t.message);
	const notAvailable = (gone: string) =>
		`${gone} is no longer available (deleted, or another account signed in). This tab now uses "ws-a".`;

	it('names the refused workspace and the one the tab moved to, on its next request', async () => {
		setTabWorkspace(uri('ws-b'));
		await openSignedIn();
		await waitFor(() => expect(get(selectedWorkspace)).toBe('ws-b'));
		refused = [uri('ws-b')];

		await authenticatedFetch('/api/proxy?endpoint=kg/nodes').catch(() => {});

		await waitFor(() => expect(fallbackText()).toEqual([notAvailable('The workspace "ws-b"')]));
	});

	it('says the same after a reload, naming the workspace the tab moved to', async () => {
		// Reloaded: the tab has its workspace's URI only
		setTabWorkspace(uri('ws-gone'));
		refused = [uri('ws-gone')];

		await openSignedIn();

		await waitFor(() =>
			expect(fallbackText()).toEqual([notAvailable('The workspace of this tab')])
		);
	});

	it('does not say the tab moved when the lookup of the default fails', async () => {
		setTabWorkspace(uri('ws-b'));
		await openSignedIn();
		await waitFor(() => expect(get(selectedWorkspace)).toBe('ws-b'));
		refused = [uri('ws-b')];
		held['ws/get'] = Promise.resolve(jsonResponse({ detail: 'unavailable' }, 503));

		await authenticatedFetch('/api/proxy?endpoint=kg/nodes').catch(() => {});

		await waitFor(() =>
			expect(fallbackText()).toEqual([
				'The workspace "ws-b" is no longer available (deleted, or another account signed in). This tab moves to your default workspace, which could not be confirmed yet.'
			])
		);
		expect(get(selectedWorkspace)).toBe('');
	});

	it('says nothing once the session ended while the default was looked up', async () => {
		setTabWorkspace(uri('ws-b'));
		await openSignedIn();
		await waitFor(() => expect(get(selectedWorkspace)).toBe('ws-b'));
		refused = [uri('ws-b')];
		const lookup = deferred<Response>();
		held['ws/get'] = lookup.promise;

		await authenticatedFetch('/api/proxy?endpoint=kg/nodes').catch(() => {});
		await waitFor(() => expect(headersTo('ws/get').at(-1)).toBeNull());
		// Signed out (and, as far as the page can tell, another sign-in begun) meanwhile
		resetSessionState(states, 'sign-out');
		lookup.resolve(jsonResponse({ name: 'ws-a', uri: uri('ws-a') }));
		await new Promise((resolve) => setTimeout(resolve, 50));

		expect(fallbackText()).toEqual([]);
	});

	it('loads the page again when another account signed in in the browser', async () => {
		setTabWorkspace(uri('ws-b'));
		await openSignedIn();
		await waitFor(() => expect(get(selectedWorkspace)).toBe('ws-b'));
		states.dataspacesState.dataspaces.set([{ id: 'ds-b' } as never]);
		// Another tab signed in (as another account): the browser's sign-in id changed
		localStorage.setItem('sindit_canvas_pins_signin', 'another-sign-in');
		refused = [uri('ws-b')];

		await expect(authenticatedFetch('/api/proxy?endpoint=kg/nodes')).rejects.toMatchObject({
			code: 'STALE_RESPONSE'
		});

		expect(reloadPage).toHaveBeenCalledTimes(1);
		expect(get(states.dataspacesState.dataspaces)).toEqual([]);
		expect(tabWorkspaceUri()).toBeNull();
	});
});
