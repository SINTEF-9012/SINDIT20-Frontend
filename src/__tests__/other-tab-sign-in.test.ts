import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, waitFor, cleanup, fireEvent } from '@testing-library/svelte';
import { tick } from 'svelte';
import { get } from 'svelte/store';
import { selectedWorkspace, isWorkspaceSelected } from '$lib/stores';
import { loadPage, reloadPage } from '$lib/reload-page';
import { goto } from '$app/navigation';
import { authenticatedFetch } from '$lib/api-client';
import { resetTabWorkspaceForTests, setTabWorkspace, tabWorkspaceUri } from '$lib/tab-workspace';
import type { SessionStates } from '$lib/session-state';
import type { DataspaceManagement } from '$lib/types';

// Another tab's sign-in is noticed (F10.5): when another tab of the browser signs in (also as
// another user) or out, a tab left open loads the page again for the browser's current sign-in,
// as a workspace refusal does for a changed sign-in (owner decision 2026-12-14: a reload, not a
// notice). The stored profile (`sindit_auth_user`, with the proxy's sign-in id) is what changes
// once per sign-in or sign-out; the other tab is simulated by the `storage` events the browser
// sends for its writes. The proxy is mocked.

vi.mock('$app/environment', () => ({ browser: true }));
vi.mock('$lib/reload-page', () => ({ reloadPage: vi.fn(), loadPage: vi.fn() }));
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));

import LayoutHarness from './harness/LayoutHarness.svelte';
import LayoutPageHarness from './harness/LayoutPageHarness.svelte';
import ConnectionsPage from '../routes/connections/+page.svelte';
import DataspacesPage from '../routes/dataspaces/+page.svelte';

const KEY = 'sindit_auth_user';
const MARKER = 'sindit_canvas_pins_signin';
// Proxy sign-in ids (made up)
const ID_A = '00000000-0000-4000-8000-0000000000a1';
const ID_B = '00000000-0000-4000-8000-0000000000b2';
const ID_OWN = '00000000-0000-4000-8000-0000000000c3';
// The entry a sign-in stores (with its marker), or one stored before sign-in ids (no `signIn`)
const entry = (username: string, signIn?: string) =>
	JSON.stringify(signIn ? { username, signIn, marker: `marker-${signIn}` } : { username });

let states!: SessionStates;
let container: HTMLElement;
let fetchMock: ReturnType<typeof vi.fn>;
// The answer to the login request, settled by the test when set
let loginAnswer: Promise<Response> | null = null;

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}) {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'Content-Type': 'application/json', ...headers }
	});
}

function proxy(url: string): Response | Promise<Response> {
	if (url.includes('endpoint=health/ready')) return new Response(null, { status: 204 });
	if (url.includes('endpoint=ws/get'))
		return jsonResponse({ name: 'ws-a', uri: 'http://sindit#ws-a' });
	if (url.includes('endpoint=login'))
		return loginAnswer ?? jsonResponse({ success: true, signIn: ID_OWN });
	if (url.includes('endpoint=users/me'))
		return jsonResponse({}, 200, { 'x-sindit-sign-in': ID_OWN });
	if (url.includes('endpoint=logout')) return jsonResponse({ success: true });
	// The lists of the connections and dataspaces pages
	if (url.includes('endpoint=kg/nodes_by_type') || url.includes('endpoint=dataspace'))
		return jsonResponse([]);
	return jsonResponse({});
}

const button = (label: string) =>
	container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);

function open() {
	({ container } = render(LayoutHarness, {
		props: { onStates: (s: SessionStates) => (states = s) }
	}));
}

/** Opens the tab with the browser signed in as user-a (sign-in `ID_A`). */
async function openSignedIn() {
	localStorage.setItem(KEY, entry('user-a', ID_A));
	open();
	await waitFor(() => expect(get(selectedWorkspace)).toBe('ws-a'));
	states.dataspacesState.addDataspace({ id: 'ds-a' } as DataspaceManagement);
}

/** Another tab writes `value` (null: removes it) at `key`; this tab gets the browser's event. */
function otherTabWrites(key: string | null, value: string | null) {
	const oldValue = key === null ? null : localStorage.getItem(key);
	if (key === null) localStorage.clear();
	else if (value === null) localStorage.removeItem(key);
	else localStorage.setItem(key, value);
	window.dispatchEvent(
		new StorageEvent('storage', { key, oldValue, newValue: value, storageArea: localStorage })
	);
}

/** Starts a sign-in through the layout's form (not waiting for it to end). */
async function submitSignIn(username: string) {
	await fireEvent.click(button('Sign in')!);
	const doc = container.ownerDocument;
	const user = doc.querySelector<HTMLInputElement>('#sign-in-username')!;
	await fireEvent.input(user, { target: { value: username } });
	await fireEvent.input(doc.querySelector<HTMLInputElement>('#sign-in-password')!, {
		target: { value: 'not-a-real-password' }
	});
	await fireEvent.submit(user.form!);
}

function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((res) => (resolve = res));
	return { promise, resolve };
}

beforeEach(() => {
	localStorage.clear();
	sessionStorage.clear();
	resetTabWorkspaceForTests();
	selectedWorkspace.set('');
	isWorkspaceSelected.set(false);
	loginAnswer = null;
	fetchMock = vi.fn(async (url: string | URL) => proxy(String(url)));
	vi.stubGlobal('fetch', fetchMock);
	vi.mocked(reloadPage).mockClear();
	vi.mocked(loadPage).mockClear();
	vi.mocked(goto).mockClear();
});

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	localStorage.clear();
});

describe('another tab signs in or out (F10.5)', () => {
	it('reloads the tab once when another tab signs in as another user', async () => {
		setTabWorkspace('http://sindit#ws-a');
		await openSignedIn();

		otherTabWrites(MARKER, 'attempt-of-the-other-tab');
		expect(reloadPage).not.toHaveBeenCalled();
		otherTabWrites(KEY, entry('user-b', ID_B));
		otherTabWrites(MARKER, 'sign-in-of-the-other-tab');

		expect(reloadPage).toHaveBeenCalledTimes(1);
		// As the refusal path: the tab's workspace and data go, the reload starts at the default
		expect(tabWorkspaceUri()).toBeNull();
		expect(get(states.dataspacesState.dataspaces)).toEqual([]);
	});

	it('reloads the tab when another tab signs in again as the same user', async () => {
		await openSignedIn();
		otherTabWrites(KEY, entry('user-a', ID_B));
		expect(reloadPage).toHaveBeenCalledTimes(1);
	});

	it('loads the start page when another tab signs out, or clears the storage', async () => {
		await openSignedIn();
		otherTabWrites(KEY, null);
		expect(loadPage).toHaveBeenCalledTimes(1);
		expect(loadPage).toHaveBeenCalledWith('/');
		expect(reloadPage).not.toHaveBeenCalled();

		cleanup();
		vi.mocked(loadPage).mockClear();
		await openSignedIn();
		otherTabWrites(null, null);
		expect(loadPage).toHaveBeenCalledWith('/');
		expect(reloadPage).not.toHaveBeenCalled();
	});

	it('lets no answer of its earlier sign-in sign out the new one while it reloads', async () => {
		await openSignedIn();
		// A request of this tab's sign-in, answered with a 401 after another tab signed in
		let answer!: (response: Response) => void;
		fetchMock.mockImplementationOnce(() => new Promise<Response>((res) => (answer = res)));
		const request = authenticatedFetch('/api/proxy?endpoint=kg/nodes');
		otherTabWrites(KEY, entry('user-b', ID_B));
		expect(reloadPage).toHaveBeenCalledTimes(1);

		answer(jsonResponse({ detail: 'Not authenticated' }, 401));
		await expect(request).rejects.toMatchObject({ code: 'STALE_RESPONSE' });
		expect(JSON.parse(localStorage.getItem(KEY)!).signIn).toBe(ID_B);
		expect(fetchMock.mock.calls.filter(([url]) => String(url).includes('endpoint=logout'))).toEqual(
			[]
		);
	});

	it('reloads a signed-out tab when another tab signs in', async () => {
		open();
		await waitFor(() => expect(button('Sign in')).not.toBeNull());
		otherTabWrites(KEY, entry('user-b', ID_B));
		expect(reloadPage).toHaveBeenCalledTimes(1);
	});

	it('does not reload the tab again once it has loaded the new sign-in', async () => {
		localStorage.setItem(KEY, entry('user-b', ID_B));
		open();
		await waitFor(() => expect(get(selectedWorkspace)).toBe('ws-a'));
		// Another tab loading the same sign-in rewrites nothing; an equal write changes nothing
		otherTabWrites(KEY, entry('user-b', ID_B));
		expect(reloadPage).not.toHaveBeenCalled();
	});

	it('does nothing while the stored sign-in is still the tab’s', async () => {
		await openSignedIn();
		// A tab that loads rewrites the entry of the same sign-in (fields of an earlier version
		// dropped); a failed or overtaken sign-in elsewhere changes only the marker
		localStorage.setItem(
			KEY,
			JSON.stringify({ username: 'user-a', signIn: ID_A, marker: `marker-${ID_A}`, token: 'x' })
		);
		otherTabWrites(KEY, entry('user-a', ID_A));
		otherTabWrites(MARKER, 'attempt-that-failed');
		otherTabWrites(MARKER, null);
		otherTabWrites('sindit_canvas_pins:user-a:ws-a', '{}');
		expect(reloadPage).not.toHaveBeenCalled();
	});

	it('takes a profile stored before sign-in ids for none while it shows none (F11.5)', async () => {
		open();
		await waitFor(() => expect(button('Sign in')).not.toBeNull());
		// Another tab that loads removes such a profile; a tab of an earlier version may write one
		localStorage.setItem(KEY, JSON.stringify({ username: 'user-a', token: 'x' }));
		otherTabWrites(KEY, null);
		otherTabWrites(KEY, entry('user-a'));
		otherTabWrites(KEY, JSON.stringify({ username: 'user-a', signIn: ID_A }));
		expect(reloadPage).not.toHaveBeenCalled();
		expect(loadPage).not.toHaveBeenCalled();
		otherTabWrites(KEY, entry('user-a', ID_B));
		expect(reloadPage).toHaveBeenCalledTimes(1);
	});

	it('loads the start page once when a profile stored before sign-in ids replaces the tab’s (F11.5)', async () => {
		await openSignedIn();
		otherTabWrites(KEY, entry('user-b'));
		otherTabWrites(KEY, entry('user-a'));
		expect(loadPage).toHaveBeenCalledTimes(1);
		expect(loadPage).toHaveBeenCalledWith('/');
		expect(reloadPage).not.toHaveBeenCalled();
	});

	it('ignores the tab’s own sign-in and sign-out', async () => {
		open();
		await waitFor(() => expect(button('Sign in')).not.toBeNull());
		await submitSignIn('user-c');
		await waitFor(() => expect(button('Account')).not.toBeNull());
		expect(JSON.parse(localStorage.getItem(KEY)!).signIn).toBe(ID_OWN);
		// What the browser would tell another tab about this write: the same sign-in here
		window.dispatchEvent(
			new StorageEvent('storage', {
				key: KEY,
				oldValue: null,
				newValue: localStorage.getItem(KEY),
				storageArea: localStorage
			})
		);
		expect(reloadPage).not.toHaveBeenCalled();

		await fireEvent.click(button('Account')!);
		await fireEvent.click(
			Array.from(container.ownerDocument.querySelectorAll('button')).find(
				(b) => b.textContent?.trim() === 'Log Out'
			)!
		);
		await waitFor(() => expect(localStorage.getItem(KEY)).toBeNull());
		window.dispatchEvent(
			new StorageEvent('storage', {
				key: KEY,
				oldValue: null,
				newValue: null,
				storageArea: localStorage
			})
		);
		expect(reloadPage).not.toHaveBeenCalled();
	});

	it('waits for the tab’s own sign-in attempt: nothing if it succeeds', async () => {
		open();
		await waitFor(() => expect(button('Sign in')).not.toBeNull());
		const login = deferred<Response>();
		loginAnswer = login.promise;
		await submitSignIn('user-c');
		// Another tab's sign-in completes while this tab's login request is on its way
		otherTabWrites(KEY, entry('user-b', ID_B));
		expect(reloadPage).not.toHaveBeenCalled();

		login.resolve(jsonResponse({ success: true, signIn: ID_OWN }));
		await waitFor(() => expect(JSON.parse(localStorage.getItem(KEY)!).signIn).toBe(ID_OWN));
		expect(reloadPage).not.toHaveBeenCalled();
	});

	it('waits for the tab’s own sign-in attempt: reloads once it has failed', async () => {
		open();
		await waitFor(() => expect(button('Sign in')).not.toBeNull());
		const login = deferred<Response>();
		loginAnswer = login.promise;
		await submitSignIn('user-c');
		otherTabWrites(KEY, entry('user-b', ID_B));
		expect(reloadPage).not.toHaveBeenCalled();

		login.resolve(jsonResponse({ error: 'Invalid username or password' }, 401));
		await waitFor(() => expect(reloadPage).toHaveBeenCalledTimes(1));
	});

	it('stops watching when the layout is gone', async () => {
		await openSignedIn();
		cleanup();
		otherTabWrites(KEY, entry('user-b', ID_B));
		expect(reloadPage).not.toHaveBeenCalled();
	});
});

// The reload starts with a new scope, which pages that load again on a new scope (connections,
// dataspaces) took for a reason to load: their request went out as the tab left, and the reload
// cut it off (F16.1, seen in the 0.4.2 D1 test on /connections)
describe('a tab that sees another tab sign out or in sends nothing before it reloads (F16.1)', () => {
	const calls = () => fetchMock.mock.calls.map(([url]) => String(url));
	const settled = async () => {
		await tick();
		for (let i = 0; i < 3; i++) await new Promise((resolve) => setTimeout(resolve, 0));
	};
	/** Waits until the page has loaded for the tab's workspace, then forgets the requests. */
	async function loaded(endpoint: string) {
		await waitFor(() => expect(get(selectedWorkspace)).toBe('ws-a'));
		await waitFor(() => expect(calls().some((url) => url.includes(endpoint))).toBe(true));
		await settled();
		fetchMock.mockClear();
	}

	it.each([
		['connections', ConnectionsPage, 'kg/nodes_by_type'],
		['dataspaces', DataspacesPage, 'endpoint=dataspace']
	])('sends no request from the %s page', async (_, page, endpoint) => {
		localStorage.setItem(KEY, entry('user-a', ID_A));
		({ container } = render(LayoutPageHarness, {
			props: { page, data: { signInRequired: true } }
		}));
		await loaded(endpoint);

		otherTabWrites(KEY, null);
		expect(loadPage).toHaveBeenCalledWith('/');
		await settled();
		expect(calls()).toEqual([]);

		// As when another tab signs in
		cleanup();
		localStorage.setItem(KEY, entry('user-a', ID_A));
		({ container } = render(LayoutPageHarness, {
			props: { page, data: { signInRequired: true } }
		}));
		await loaded(endpoint);
		otherTabWrites(KEY, entry('user-b', ID_B));
		expect(reloadPage).toHaveBeenCalledTimes(1);
		await settled();
		expect(calls()).toEqual([]);
	});

	it('stops the footer’s health check', async () => {
		vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
		try {
			await openSignedIn();
			fetchMock.mockClear();
			vi.advanceTimersByTime(10_000);
			expect(calls().filter((url) => url.includes('health/ready'))).toHaveLength(1);
			fetchMock.mockClear();

			otherTabWrites(KEY, null);
			vi.advanceTimersByTime(30_000);
			await settled();
			expect(calls()).toEqual([]);
		} finally {
			vi.useRealTimers();
		}
	});

	it('neither signs out nor in once it is leaving', async () => {
		await openSignedIn();
		await fireEvent.click(button('Account')!);
		otherTabWrites(KEY, entry('user-b', ID_B));
		fetchMock.mockClear();
		await fireEvent.click(
			Array.from(container.ownerDocument.querySelectorAll('button')).find(
				(b) => b.textContent?.trim() === 'Log Out'
			)!
		);
		await settled();
		expect(calls()).toEqual([]);
		// The other tab's sign-in stays
		expect(JSON.parse(localStorage.getItem(KEY)!).signIn).toBe(ID_B);

		cleanup();
		localStorage.clear();
		vi.mocked(reloadPage).mockClear();
		open();
		await waitFor(() => expect(button('Sign in')).not.toBeNull());
		otherTabWrites(KEY, entry('user-b', ID_B));
		expect(reloadPage).toHaveBeenCalledTimes(1);
		fetchMock.mockClear();
		await submitSignIn('user-c');
		await settled();
		expect(calls()).toEqual([]);
		expect(JSON.parse(localStorage.getItem(KEY)!).signIn).toBe(ID_B);
	});

	it('loads the page again when the browser shows it from its back-forward cache', async () => {
		await openSignedIn();
		const pageShow = (persisted: boolean) =>
			window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted }));
		// Not before it has left
		pageShow(true);
		expect(reloadPage).not.toHaveBeenCalled();

		otherTabWrites(KEY, null);
		expect(loadPage).toHaveBeenCalledWith('/');
		pageShow(false);
		expect(reloadPage).not.toHaveBeenCalled();
		pageShow(true);
		expect(reloadPage).toHaveBeenCalledTimes(1);
	});
});

// A profile stored before sign-in ids (F10.2b) or markers (F10.5) counts as signed out (F11.5,
// owner decision 2026-12-14): the tab removes it, shows the sign-in dialog on the start page and
// says why; the user signs in once after the update
describe('a profile stored before this version (F11.5)', () => {
	const NOTICE = 'SINDIT was updated, so this browser needs a new sign-in. Please sign in again.';
	const dialog = () => container.ownerDocument.querySelector('[role="dialog"]');

	afterEach(() => window.history.replaceState(null, '', '/'));

	it.each([
		['without a sign-in id or marker', { username: 'user-a', token: 'x' }],
		['without a marker', { username: 'user-a', signIn: ID_A }],
		['without a sign-in id', { username: 'user-a', marker: 'marker-a' }]
	])('shows a tab restored from a profile %s the sign-in dialog, once', async (_, stored) => {
		localStorage.setItem(KEY, JSON.stringify(stored));
		localStorage.setItem(MARKER, 'marker-a');
		open();

		await waitFor(() => expect(dialog()?.textContent).toContain(NOTICE));
		expect(button('Sign in')).not.toBeNull();
		expect(localStorage.getItem(KEY)).toBeNull();
		// One logout ends its proxy session (named by its sign-in id if it has one); no session check
		const sent = fetchMock.mock.calls.filter(([url]) => !String(url).includes('endpoint=health/'));
		expect(sent.map(([url]) => String(url))).toEqual(['/api/proxy?endpoint=logout']);
		const signIn = 'signIn' in stored ? stored.signIn : undefined;
		expect(sent[0][1]?.headers).toEqual(signIn ? { 'x-sindit-sign-in': signIn } : undefined);
		// Already at the start page; nothing reloads, and its removal seen by another tab (here: as
		// this one would see another tab's) reloads nothing either
		otherTabWrites(KEY, null);
		expect(goto).not.toHaveBeenCalled();
		expect(reloadPage).not.toHaveBeenCalled();
		expect(loadPage).not.toHaveBeenCalled();
		expect(fetchMock.mock.calls.filter(([url]) => String(url).includes('logout'))).toHaveLength(1);
	});

	it('shows the sign-in dialog when the logout fails', async () => {
		localStorage.setItem(KEY, entry('user-a'));
		fetchMock.mockImplementation(async (url: string | URL) => {
			if (String(url).includes('endpoint=logout')) throw new TypeError('Failed to fetch');
			return proxy(String(url));
		});
		open();
		await waitFor(() => expect(dialog()?.textContent).toContain(NOTICE));
		expect(localStorage.getItem(KEY)).toBeNull();
	});

	it('sends no logout for a current profile or none', async () => {
		open();
		await waitFor(() => expect(button('Sign in')).not.toBeNull());
		cleanup();
		await openSignedIn();
		expect(fetchMock.mock.calls.filter(([url]) => String(url).includes('logout'))).toEqual([]);
	});

	it('takes a tab on another page to the start page, not mounting that page', async () => {
		window.history.replaceState(null, '', '/vault');
		localStorage.setItem(KEY, entry('user-a'));
		const navigation = deferred<void>();
		vi.mocked(goto).mockReturnValueOnce(navigation.promise);
		const onStates = vi.fn();
		({ container } = render(LayoutHarness, { props: { onStates } }));
		await waitFor(() => expect(dialog()?.textContent).toContain(NOTICE));
		expect(goto).toHaveBeenCalledTimes(1);
		expect(goto).toHaveBeenCalledWith('/', { replaceState: true });
		// The page of the URL the tab loaded doesn't mount (nor send its requests) on the way
		expect(onStates).not.toHaveBeenCalled();

		window.history.replaceState(null, '', '/');
		navigation.resolve();
		await waitFor(() => expect(onStates).toHaveBeenCalledTimes(1));
		expect(dialog()?.textContent).toContain(NOTICE);
		expect(loadPage).not.toHaveBeenCalled();
	});

	it.each([
		['fails', () => Promise.reject(new Error('navigation failed'))],
		['ends elsewhere', () => Promise.resolve()]
	])(
		'loads the start page, still not mounting that page, when the navigation %s',
		async (_, nav) => {
			window.history.replaceState(null, '', '/vault');
			localStorage.setItem(KEY, entry('user-a'));
			vi.mocked(goto).mockImplementationOnce(nav);
			const onStates = vi.fn();
			({ container } = render(LayoutHarness, { props: { onStates } }));
			await waitFor(() => expect(loadPage).toHaveBeenCalledWith('/'));
			expect(loadPage).toHaveBeenCalledTimes(1);
			expect(onStates).not.toHaveBeenCalled();
		}
	);

	it('drops the notice once the sign-in succeeds', async () => {
		localStorage.setItem(KEY, entry('user-a'));
		open();
		await waitFor(() => expect(dialog()?.textContent).toContain(NOTICE));
		const user = container.ownerDocument.querySelector<HTMLInputElement>('#sign-in-username')!;
		await fireEvent.input(user, { target: { value: 'user-a' } });
		await fireEvent.input(
			container.ownerDocument.querySelector<HTMLInputElement>('#sign-in-password')!,
			{ target: { value: 'not-a-real-password' } }
		);
		await fireEvent.submit(user.form!);
		await waitFor(() => expect(button('Account')).not.toBeNull());
		expect(JSON.parse(localStorage.getItem(KEY)!).signIn).toBe(ID_OWN);

		await fireEvent.click(button('Account')!);
		await fireEvent.click(
			Array.from(container.ownerDocument.querySelectorAll('button')).find(
				(b) => b.textContent?.trim() === 'Log Out'
			)!
		);
		await fireEvent.click(button('Sign in')!);
		expect(dialog()?.textContent).not.toContain(NOTICE);
	});

	it('restores a current profile as before, without the dialog', async () => {
		await openSignedIn();
		expect(button('Account')).not.toBeNull();
		expect(dialog()).toBeNull();
		expect(localStorage.getItem(KEY)).toBe(entry('user-a', ID_A));
	});
});
