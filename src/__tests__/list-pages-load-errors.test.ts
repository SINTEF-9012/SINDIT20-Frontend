import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, waitFor, cleanup, fireEvent } from '@testing-library/svelte';
import type { AnyComponent } from './harness/component';
import { nodeClasses, selectedWorkspace } from '$lib/stores';

// A list page whose load fails says so, with a Retry, instead of "create your first ...",
// and keeps the list it loaded before (FE-26). APIs are mocked.

const api = vi.hoisted(() => ({
	getAllNodesByClass: vi.fn(),
	getAllDataspaces: vi.fn(),
	listWorkspaces: vi.fn(),
	getWorkspace: vi.fn(),
	listSecretPaths: vi.fn(),
	refreshConnections: vi.fn(),
	waitForRefresh: vi.fn()
}));
vi.mock('$apis/sindit-backend/connection', async (importOriginal) => ({
	...(await importOriginal<typeof import('$apis/sindit-backend/connection')>()),
	refreshConnections: api.refreshConnections,
	waitForRefresh: api.waitForRefresh
}));
vi.mock('$apis/sindit-backend/kg', async (importOriginal) => ({
	...(await importOriginal<typeof import('$apis/sindit-backend/kg')>()),
	getAllNodesByClass: api.getAllNodesByClass
}));
vi.mock('$apis/sindit-backend/dataspace', async (importOriginal) => ({
	...(await importOriginal<typeof import('$apis/sindit-backend/dataspace')>()),
	getAllDataspaces: api.getAllDataspaces
}));
vi.mock('$apis/sindit-backend/workspace', async (importOriginal) => ({
	...(await importOriginal<typeof import('$apis/sindit-backend/workspace')>()),
	listWorkspaces: api.listWorkspaces,
	getWorkspace: api.getWorkspace
}));
vi.mock('$apis/sindit-backend/vault', async (importOriginal) => ({
	...(await importOriginal<typeof import('$apis/sindit-backend/vault')>()),
	listSecretPaths: api.listSecretPaths
}));

import { readFailed, SERVICE_UNAVAILABLE_MESSAGE } from '$apis/sindit-backend/failure';
import { ConfigError, UNEXPECTED_ERROR_MESSAGE } from '$lib/errors';
import SessionHarness from './harness/SessionHarness.svelte';
import ConnectionsPage from '../routes/connections/+page.svelte';
import DataspacesPage from '../routes/dataspaces/+page.svelte';
import WorkspacesPage from '../routes/workspaces/+page.svelte';
import VaultPage from '../routes/vault/+page.svelte';

let container: HTMLElement;

function open(page: AnyComponent) {
	({ container } = render(SessionHarness, { props: { page, onStates: () => {} } }));
}

const alertText = () => container.querySelector('[role="alert"]')?.textContent ?? null;
const retryButton = () => container.querySelector('[role="alert"] button') as HTMLButtonElement;
const showsEmptyState = () => /your first|yet|No secrets stored/.test(container.textContent ?? '');

const connection = {
	uri: 'http://sindit#ws-a/broker',
	class_uri: nodeClasses.Connection,
	label: 'Broker A',
	host: 'broker.example',
	port: 1883,
	type: 'MQTT'
};

beforeEach(() => {
	for (const fn of Object.values(api)) fn.mockReset();
	api.getWorkspace.mockResolvedValue({ name: 'ws-a', uri: 'http://sindit#ws-a' });
	selectedWorkspace.set('ws-a');
	vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
	selectedWorkspace.set('');
});

describe('a list page whose load fails (FE-26)', () => {
	const pages: Array<{
		name: string;
		page: AnyComponent;
		fail: () => void;
		succeed: () => void;
		shown: string;
	}> = [
		{
			name: 'Connections',
			page: ConnectionsPage,
			fail: () => api.getAllNodesByClass.mockRejectedValue(new Error('Bad Gateway')),
			succeed: () => api.getAllNodesByClass.mockResolvedValue([connection]),
			shown: 'Broker A'
		},
		{
			name: 'Dataspaces',
			page: DataspacesPage,
			fail: () => api.getAllDataspaces.mockRejectedValue(new Error('Bad Gateway')),
			succeed: () =>
				api.getAllDataspaces.mockResolvedValue([
					{ uri: 'ds-a', label: 'Dataspace A', endpoint: 'e' }
				]),
			shown: 'Dataspace A'
		},
		{
			name: 'Workspaces',
			page: WorkspacesPage,
			fail: () => api.listWorkspaces.mockRejectedValue(new Error('Bad Gateway')),
			succeed: () =>
				api.listWorkspaces.mockResolvedValue([{ name: 'ws-a', uri: 'http://sindit#ws-a' }]),
			shown: 'ws-a'
		},
		{
			name: 'Vault',
			page: VaultPage,
			fail: () => api.listSecretPaths.mockRejectedValue(new Error('Bad Gateway')),
			succeed: () => api.listSecretPaths.mockResolvedValue({ secret_paths: ['mqtt/broker'] }),
			shown: 'mqtt/broker'
		}
	];

	for (const { name, page, fail, succeed, shown } of pages) {
		it(`${name}: shows an error instead of the empty state, and loads on Retry`, async () => {
			fail();
			open(page);

			await waitFor(() => expect(alertText()).toContain('could not be loaded'));
			expect(showsEmptyState()).toBe(false);

			succeed();
			await fireEvent.click(retryButton());

			await waitFor(() => expect(container.textContent).toContain(shown));
			expect(alertText()).toBe(null);
		});
	}

	it('Connections: the empty state stays for a list that loaded empty', async () => {
		api.getAllNodesByClass.mockResolvedValue([]);
		open(ConnectionsPage);

		await waitFor(() => expect(api.getAllNodesByClass).toHaveBeenCalled());
		await waitFor(() =>
			expect(container.textContent).toContain('Create your first data connection')
		);
		expect(alertText()).toBe(null);
	});

	it('Connections: a list read that fails after Refresh is shown as a load error', async () => {
		api.getAllNodesByClass.mockResolvedValue([]);
		api.refreshConnections.mockResolvedValue({});
		api.waitForRefresh.mockResolvedValue('done');
		open(ConnectionsPage);
		await waitFor(() =>
			expect(container.textContent).toContain('Create your first data connection')
		);

		api.getAllNodesByClass.mockRejectedValue(new Error('Bad Gateway'));
		await fireEvent.click(container.querySelector('button[title="Refresh Connections"]')!);

		// The page reads the list once the refresh status says the refresh ended
		await waitFor(() => expect(alertText()).toContain('could not be loaded'));
		expect(api.waitForRefresh).toHaveBeenCalledTimes(1);
		expect(showsEmptyState()).toBe(false);
	});

	for (const { name, page, request } of [
		{ name: 'Connections', page: ConnectionsPage, request: api.getAllNodesByClass },
		{ name: 'Dataspaces', page: DataspacesPage, request: api.getAllDataspaces },
		{ name: 'Workspaces', page: WorkspacesPage, request: api.listWorkspaces },
		{ name: 'Vault', page: VaultPage, request: api.listSecretPaths }
	]) {
		it(`${name}: does not offer to create a first one while the list loads`, async () => {
			request.mockReturnValue(new Promise(() => {}));
			open(page);
			await waitFor(() => expect(request).toHaveBeenCalled());

			expect(container.textContent).toContain('Loading');
			expect(showsEmptyState()).toBe(false);
		});
	}

	it('Vault: keeps the list loaded before when a reload fails', async () => {
		api.listSecretPaths.mockResolvedValue({ secret_paths: ['mqtt/broker'] });
		open(VaultPage);
		await waitFor(() => expect(container.textContent).toContain('mqtt/broker'));

		api.listSecretPaths.mockRejectedValue(new Error('Bad Gateway'));
		await fireEvent.click(container.querySelector('button[title="Refresh"]')!);

		await waitFor(() => expect(alertText()).toContain('could not be loaded'));
		expect(container.textContent).toContain('mqtt/broker');
	});
});

// F9.1: the error says why the load failed, as the API client words it (`readFailed`)
const answer = (body: string, status: number, statusText: string) =>
	readFailed(
		new Response(body, { status, statusText, headers: { 'Content-Type': 'application/json' } }),
		'/api/proxy?endpoint=test'
	);

describe('a list page whose load fails says why (F9.1)', () => {
	const pages: Array<[string, AnyComponent, ReturnType<typeof vi.fn>]> = [
		['Connections', ConnectionsPage, api.getAllNodesByClass],
		['Dataspaces', DataspacesPage, api.getAllDataspaces],
		['Workspaces', WorkspacesPage, api.listWorkspaces],
		['Vault', VaultPage, api.listSecretPaths]
	];
	const failures: Array<[string, () => Promise<Error>, string]> = [
		[
			'a 503 says the service is unavailable',
			() => answer('{"detail":"GraphDB is down"}', 503, 'Service Unavailable'),
			SERVICE_UNAVAILABLE_MESSAGE
		],
		[
			'a text detail is shown',
			() => answer('{"detail":"Workspace not found"}', 404, 'Not Found'),
			'Workspace not found'
		],
		[
			'without a reason, the status is shown',
			() => answer('', 500, 'Internal Server Error'),
			'The request failed (500 Internal Server Error)'
		]
	];

	for (const [name, page, request] of pages) {
		for (const [what, error, shown] of failures) {
			it(`${name}: ${what}`, async () => {
				request.mockRejectedValue(await error());
				open(page);

				await waitFor(() => expect(alertText()).toContain('could not be loaded'));
				expect(alertText()).toContain(shown);
				expect(alertText()).not.toContain('api/proxy');
			});
		}

		it(`${name}: an error that is not a request's shows no internal text`, async () => {
			request.mockRejectedValue(
				new ConfigError('PUBLIC_SINDIT_BACKEND_API_BASE_URI is not set in .env', 'URI')
			);
			open(page);

			await waitFor(() => expect(alertText()).toContain('could not be loaded'));
			expect(alertText()).toContain(UNEXPECTED_ERROR_MESSAGE);
			expect(container.textContent).not.toContain('PUBLIC_SINDIT');
		});
	}
});
