import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, waitFor, cleanup, fireEvent } from '@testing-library/svelte';
import { get } from 'svelte/store';
import { isWorkspaceSelected, selectedWorkspace } from '$lib/stores';
import { authenticatedFetch } from '$lib/api-client';
import { getCurrentWorkspace } from '$lib/utils';
import { switchWorkspace } from '$apis/sindit-backend/workspace';
import { setTabWorkspace, tabWorkspaceUri } from '$lib/tab-workspace';
import { setWorkspaceUnconfirmed, type SessionStates } from '$lib/session-state';
import { WORKSPACE_REFUSED_HEADER } from '$lib/errors';

// A workspace per browser tab (X-06, decision 12 as changed 2026-12-08): each tab keeps its
// workspace in its own session storage and sends it with every request as `X-Workspace`; a
// new tab starts at the default; a switch in one tab leaves the other tabs' workspace alone;
// a workspace the backend refuses falls back to the default with a message. The proxy is
// mocked; a tab is its session storage.

vi.mock('$app/environment', () => ({ browser: true }));

import SessionHarness from './harness/SessionHarness.svelte';
import LayoutHarness from './harness/LayoutHarness.svelte';
import WorkspacesPage from '../routes/workspaces/+page.svelte';

/** The session storage of one tab. */
class TabStorage implements Storage {
	private items = new Map<string, string>();
	get length() {
		return this.items.size;
	}
	clear() {
		this.items.clear();
	}
	getItem(key: string) {
		return this.items.get(key) ?? null;
	}
	key(index: number) {
		return [...this.items.keys()][index] ?? null;
	}
	removeItem(key: string) {
		this.items.delete(key);
	}
	setItem(key: string, value: string) {
		this.items.set(key, String(value));
	}
}

/** Makes `tab` the tab the code runs in. */
const inTab = (tab: Storage) => vi.stubGlobal('sessionStorage', tab);

const uri = (name: string) => `http://sindit#${name}`;
const workspaces = ['ws-a', 'ws-b'].map((name) => ({ name, uri: uri(name), is_default: false }));

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}) {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'Content-Type': 'application/json', ...headers }
	});
}

let fetchMock: ReturnType<typeof vi.fn>;
// The backend's default workspace (the last one switched to)
let defaultWorkspace = 'ws-a';
// Workspaces the backend refuses (deleted, or another account's)
let refused: string[] = [];

const headerOf = (init?: RequestInit) => new Headers(init?.headers).get('x-workspace');
/** The X-Workspace header of each request to `endpoint`. */
const headersTo = (endpoint: string) =>
	fetchMock.mock.calls
		.filter(([url]) => String(url).includes(`endpoint=${endpoint}`))
		.map(([, init]) => headerOf(init));

function proxy(url: string, init?: RequestInit): Response {
	const named = headerOf(init);
	if (named !== null && refused.includes(named)) {
		return jsonResponse({ detail: 'refused' }, 403, { [WORKSPACE_REFUSED_HEADER]: 'true' });
	}
	if (url.includes('endpoint=health/live')) return new Response(null, { status: 204 });
	if (url.includes('endpoint=ws/get')) {
		const name = named ? named.split('#')[1] : defaultWorkspace;
		return jsonResponse({ name, uri: uri(name) });
	}
	if (url.includes('endpoint=ws/list')) return jsonResponse(workspaces);
	if (url.includes('endpoint=ws/switch')) {
		const name = decodeURIComponent(url.split('workspace_name=')[1]).split('#')[1];
		defaultWorkspace = name;
		return jsonResponse({ name, uri: uri(name) });
	}
	if (url.includes('endpoint=users/me')) return jsonResponse({});
	return jsonResponse({});
}

beforeEach(() => {
	localStorage.clear();
	defaultWorkspace = 'ws-a';
	refused = [];
	selectedWorkspace.set('');
	isWorkspaceSelected.set(false);
	fetchMock = vi.fn(async (url: string, init?: RequestInit) => proxy(String(url), init));
	vi.stubGlobal('fetch', fetchMock);
	inTab(new TabStorage());
	setWorkspaceUnconfirmed(false);
});

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

describe('the X-Workspace header of a tab (X-06)', () => {
	it('sends each tab’s own workspace', async () => {
		const tabA = new TabStorage();
		const tabB = new TabStorage();
		inTab(tabA);
		setTabWorkspace(uri('ws-a'));
		inTab(tabB);
		setTabWorkspace(uri('ws-b'));

		inTab(tabA);
		await authenticatedFetch('/api/proxy?endpoint=kg/nodes');
		await authenticatedFetch('/api/proxy?endpoint=kg/node', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: '{}'
		});
		inTab(tabB);
		await authenticatedFetch('/api/proxy?endpoint=kg/nodes');

		expect(headersTo('kg/nodes')).toEqual([uri('ws-a'), uri('ws-b')]);
		const write = fetchMock.mock.calls.find(([url]) => String(url).endsWith('kg/node'))!;
		expect(new Headers(write[1].headers).get('content-type')).toBe('application/json');
		expect(headerOf(write[1])).toBe(uri('ws-a'));
	});

	it('sends none before the tab has a workspace, and none with the switch itself', async () => {
		await authenticatedFetch('/api/proxy?endpoint=kg/nodes');
		setTabWorkspace(uri('ws-a'));
		await switchWorkspace(uri('ws-b'));

		expect(headersTo('kg/nodes')).toEqual([null]);
		expect(headersTo('ws/switch')).toEqual([null]);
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
});

describe('switching in one tab (X-06)', () => {
	it('changes that tab and the default, not another open tab', async () => {
		const tabA = new TabStorage();
		const tabB = new TabStorage();
		inTab(tabB);
		setTabWorkspace(uri('ws-a'));
		inTab(tabA);
		render(SessionHarness, { props: { page: WorkspacesPage, onStates: () => {} } });
		await waitFor(() => expect(get(selectedWorkspace)).toBe('ws-a'));
		const button = () => document.querySelector<HTMLButtonElement>('#workspace-ws-b button')!;
		await waitFor(() => expect(button()).not.toBeNull());

		await fireEvent.click(button());
		await waitFor(() => expect(get(selectedWorkspace)).toBe('ws-b'));

		expect(defaultWorkspace).toBe('ws-b');
		expect(tabA.getItem('sindit_tab_workspace')).toBe(uri('ws-b'));
		expect(tabB.getItem('sindit_tab_workspace')).toBe(uri('ws-a'));
		fetchMock.mockClear();
		await authenticatedFetch('/api/proxy?endpoint=kg/nodes');
		inTab(tabB);
		await authenticatedFetch('/api/proxy?endpoint=kg/nodes');
		expect(headersTo('kg/nodes')).toEqual([uri('ws-b'), uri('ws-a')]);
	});
});

describe('a workspace the backend refuses (X-06)', () => {
	let states!: SessionStates;

	async function openSignedIn() {
		localStorage.setItem('sindit_auth_user', JSON.stringify({ username: 'user-a' }));
		render(LayoutHarness, { props: { onStates: (s: SessionStates) => (states = s) } });
	}

	it('falls back to the default workspace with a message', async () => {
		// The tab's workspace was deleted in another tab, or another account signed in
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
});
