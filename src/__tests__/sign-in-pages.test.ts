import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, waitFor, cleanup, fireEvent } from '@testing-library/svelte';
import type { AnyComponent } from './harness/component';
import { selectedWorkspace, isWorkspaceSelected } from '$lib/stores';
import { resetTabWorkspaceForTests } from '$lib/tab-workspace';
import { storedProfile } from './harness/stored-profile';

// Signed out, the pages that show the account's data (workspaces, connections, knowledge graph,
// dataspaces, vault) send no request to the backend and show a hint to sign in instead; the
// start and About pages show as before. After a sign-in they load as before (F14.8). The proxy
// is mocked.

vi.mock('$app/environment', () => ({ browser: true }));
vi.mock('$lib/reload-page', () => ({ reloadPage: vi.fn(), loadPage: vi.fn() }));

import { load } from '../routes/+layout';
import { needsSignIn } from '$lib/sign-in-pages';
import LayoutPageHarness from './harness/LayoutPageHarness.svelte';
import PageProbe from './harness/PageProbe.svelte';
import ConnectionsPage from '../routes/connections/+page.svelte';
import VaultPage from '../routes/vault/+page.svelte';

const KEY = 'sindit_auth_user';
// The proxy's id of the sign-in the test makes (made up)
const SIGN_IN = '00000000-0000-4000-8000-0000000000f8';

let container: HTMLElement;
// Sets the harness's props together, in one update (`$set` is gone in Svelte 5)
let rerender: (props: { page?: AnyComponent; data?: { signInRequired: boolean } }) => Promise<void>;
let fetchMock: ReturnType<typeof vi.fn>;

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}) {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'Content-Type': 'application/json', ...headers }
	});
}

function proxy(url: string): Response {
	if (url.includes('endpoint=health/ready')) return new Response(null, { status: 204 });
	if (url.includes('endpoint=ws/get'))
		return jsonResponse({ name: 'ws-a', uri: 'http://sindit#ws-a' });
	if (url.includes('endpoint=login')) return jsonResponse({ success: true, signIn: SIGN_IN });
	if (url.includes('endpoint=users/me'))
		return jsonResponse({}, 200, { 'x-sindit-sign-in': SIGN_IN });
	if (url.includes('endpoint=vault/path')) return jsonResponse({ secret_paths: ['mqtt/broker'] });
	return jsonResponse([]);
}

/** The endpoints the page asked the proxy for, apart from the footer's public health check. */
function backendCalls(): string[] {
	return fetchMock.mock.calls
		.map(([url]) => new URL(String(url), 'http://localhost').searchParams.get('endpoint') ?? '')
		.filter((endpoint) => endpoint !== 'health/ready');
}

/** The root layout's data for the page of route `routeId`, from its load. */
function layoutData(routeId: string) {
	return load({ route: { id: routeId } } as Parameters<typeof load>[0]) as {
		signInRequired: boolean;
	};
}

function open(routeId: string, pageComponent: AnyComponent = PageProbe) {
	({ container, rerender } = render(LayoutPageHarness, {
		props: { page: pageComponent, data: layoutData(routeId) }
	}));
}

const hint = () => container.querySelector('[data-sign-in-hint]');
const pageMounted = () => document.body.dataset.pageMounted === 'true';

beforeEach(() => {
	localStorage.clear();
	sessionStorage.clear();
	resetTabWorkspaceForTests();
	selectedWorkspace.set('');
	isWorkspaceSelected.set(false);
	delete document.body.dataset.pageMounted;
	fetchMock = vi.fn(async (url: string | URL) => proxy(String(url)));
	vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	localStorage.clear();
});

describe('signed out (F14.8)', () => {
	it.each(['/workspaces', '/connections', '/canvas', '/dataspaces', '/vault'])(
		'%s is not shown: a hint to sign in instead, no backend call',
		async (path) => {
			open(path);
			await waitFor(() => expect(fetchMock).toHaveBeenCalled());
			expect(pageMounted()).toBe(false);
			expect(hint()?.textContent).toContain('Sign in required');
			expect(backendCalls()).toEqual([]);
		}
	);

	it.each(['/', '/about'])('%s is shown as before', async (path) => {
		open(path);
		expect(pageMounted()).toBe(true);
		expect(hint()).toBeNull();
	});

	it('a navigation to a page that needs a sign-in shows the hint before the page is created', async () => {
		// SvelteKit hands the layout its data together with the new page; the `page` store follows
		// only after the update (from the start page, signing out and going Back to the vault)
		open('/');
		await waitFor(() => expect(fetchMock).toHaveBeenCalled());
		await rerender({ page: VaultPage, data: layoutData('/vault') });
		expect(hint()).not.toBeNull();
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(backendCalls()).toEqual([]);
	});

	it('the connections page sends nothing, and loads once the hint’s Sign in has signed in', async () => {
		open('/connections', ConnectionsPage);
		await waitFor(() => expect(fetchMock).toHaveBeenCalled());
		expect(backendCalls()).toEqual([]);
		expect(container.textContent).not.toContain('Loading connections');

		// The hint's button opens the header's sign-in dialog
		await fireEvent.click(hint()!.querySelector('button')!);
		const doc = container.ownerDocument;
		const user = doc.querySelector<HTMLInputElement>('#sign-in-username')!;
		await fireEvent.input(user, { target: { value: 'user-a' } });
		await fireEvent.input(doc.querySelector<HTMLInputElement>('#sign-in-password')!, {
			target: { value: 'not-a-real-password' }
		});
		await fireEvent.submit(user.form!);

		await waitFor(() => expect(container.textContent).toContain('No connections yet'));
		expect(hint()).toBeNull();
		expect(backendCalls()).toContain(
			'kg/nodes_by_type?type_uri=urn:samm:sindit.sintef.no:1.0.0#Connection'
		);
	});
});

describe('which pages need a sign-in (F14.8)', () => {
	it('by the route id, also below the page; not the start page, About or an unknown route', () => {
		for (const id of ['/workspaces', '/connections', '/canvas', '/dataspaces', '/vault'])
			expect(needsSignIn(id)).toBe(true);
		expect(needsSignIn('/vault/[path]')).toBe(true);
		for (const id of ['/', '/about', '/vaults', '/dashboards/[dashboard]', null])
			expect(needsSignIn(id)).toBe(false);
	});
});

describe('signed in (F14.8)', () => {
	it('a restored sign-in shows the vault page and loads it at once, as before', async () => {
		localStorage.setItem(KEY, storedProfile({ username: 'user-a' }));
		open('/vault', VaultPage);
		expect(hint()).toBeNull();
		await waitFor(() => expect(container.textContent).toContain('mqtt/broker'));
		expect(backendCalls()).toContain('vault/path');
	});

	it('the hint replaces the page when the session check finds the sign-in ended', async () => {
		localStorage.setItem(KEY, storedProfile({ username: 'user-a' }));
		fetchMock.mockImplementation(async (url: string | URL) =>
			String(url).includes('endpoint=ws/get')
				? jsonResponse({ detail: 'Authentication required' }, 401)
				: proxy(String(url))
		);
		open('/canvas');
		expect(pageMounted()).toBe(true);
		await waitFor(() => expect(hint()).not.toBeNull());
		expect(localStorage.getItem(KEY)).toBeNull();
	});
});
