import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, waitFor, cleanup, fireEvent } from '@testing-library/svelte';
import { get } from 'svelte/store';
import type { ModalStore } from '@skeletonlabs/skeleton';
import { isWorkspaceSelected, selectedWorkspace } from '$lib/stores';
import {
	setWorkspaceUnconfirmed,
	workspaceSwitching,
	type SessionState,
	type SessionStates
} from '$lib/session-state';
import { ApiError } from '$lib/errors';
import { resetTabWorkspaceForTests, tabWorkspaceUri } from '$lib/tab-workspace';
import {
	DELETE_UNSUPPORTED_MESSAGE,
	WorkspaceDeleteUnsupportedError
} from '$apis/sindit-backend/workspace-delete';
import type { AbstractAsset } from '$lib/types';

// F17.4: the Workspaces page deletes a workspace (backend B10.1) after a confirmation that names
// it and what goes. DefaultWorkspace has no delete. Deleting another workspace reads the list
// again and the tab keeps its own; deleting the tab's own moves the tab to the workspace the
// backend answers, as a switch does. A failure says the backend's reason and keeps the list.
// The workspace API is mocked.

const api = vi.hoisted(() => ({
	listWorkspaces: vi.fn(),
	getWorkspace: vi.fn(),
	switchWorkspace: vi.fn(),
	deleteWorkspace: vi.fn()
}));
vi.mock('$apis/sindit-backend/workspace', () => api);

import SessionHarness from './harness/SessionHarness.svelte';
import WorkspacesPage from '../routes/workspaces/+page.svelte';

type States = SessionStates & { session: SessionState; modalStore: ModalStore };
let states!: States;
let container: HTMLElement;

const ws = (name: string) => ({ name, uri: `http://sindit#${name}`, is_default: false });
const listed = ['DefaultWorkspace', 'ws-a', 'ws-b'].map(ws);

const toasts = () => get(states.toastState.toasts);
const deleteButton = (name: string) =>
	container.querySelector<HTMLButtonElement>(`[data-delete-workspace="${name}"]`);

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

const messages = () =>
	toasts()
		.map((t) => t.message)
		.join('\n');

/** Opens the page with ws-a as the tab's workspace and a node of it loaded. */
async function openWorkspaces() {
	({ container } = render(SessionHarness, {
		props: { page: WorkspacesPage, onStates: (s: States) => (states = s) }
	}));
	await waitFor(() => expect(deleteButton('ws-b')).not.toBeNull());
	await waitFor(() => expect(get(selectedWorkspace)).toBe('ws-a'));
	states.nodesState.addVisualizableNode({
		id: 'ws-a/pump',
		nodeType: 'AbstractAsset',
		nodeName: 'Pump',
		description: '',
		assetProperties: [],
		position: { x: 1, y: 1 }
	} as AbstractAsset);
}

/** Clicks a workspace's delete and returns the confirmation it opened. */
async function askToDelete(name: string) {
	await fireEvent.click(deleteButton(name)!);
	const modal = get(states.modalStore)[0];
	expect(modal.type).toBe('confirm');
	return modal;
}

beforeEach(() => {
	for (const fn of Object.values(api)) fn.mockReset();
	api.listWorkspaces.mockResolvedValue(listed);
	api.getWorkspace.mockResolvedValue(ws('ws-a'));
	api.deleteWorkspace.mockResolvedValue({ ...ws('DefaultWorkspace'), is_default: true });
	resetTabWorkspaceForTests();
	selectedWorkspace.set('');
	isWorkspaceSelected.set(false);
	setWorkspaceUnconfirmed(false);
});

afterEach(() => {
	cleanup();
});

describe('deleting a workspace (F17.4)', () => {
	it('offers no delete for DefaultWorkspace', async () => {
		await openWorkspaces();
		expect(deleteButton('DefaultWorkspace')).toBeNull();
		expect(deleteButton('ws-a')).not.toBeNull();
		expect(deleteButton('ws-b')?.getAttribute('aria-label')).toBe('Delete workspace ws-b');
	});

	it('asks first, naming the workspace and what goes; a cancel sends nothing', async () => {
		await openWorkspaces();
		const modal = await askToDelete('ws-b');

		expect(modal.title).toContain('Delete workspace');
		const body = String(modal.body);
		expect(body).toContain('&quot;ws-b&quot;');
		for (const part of [
			'connections, AI models and dataspaces stop',
			'dataspace offers are withdrawn',
			'contract agreements are kept',
			'data is removed',
			'Vault secrets are kept',
			'can&#39;t be undone'
		]) {
			expect(body).toContain(part);
		}

		modal.response!(false);
		expect(api.deleteWorkspace).not.toHaveBeenCalled();
	});

	it('deletes another workspace once confirmed, reads the list again, keeps the tab', async () => {
		await openWorkspaces();
		const lists = api.listWorkspaces.mock.calls.length;
		api.listWorkspaces.mockResolvedValue([ws('DefaultWorkspace'), ws('ws-a')]);

		(await askToDelete('ws-b')).response!(true);

		await waitFor(() => expect(toasts().map((t) => t.title)).toContain('Workspace Deleted'));
		expect(api.deleteWorkspace).toHaveBeenCalledWith('ws-b');
		expect(api.listWorkspaces.mock.calls.length).toBe(lists + 1);
		await waitFor(() => expect(container.querySelector('#workspace-ws-b')).toBeNull());
		expect(get(selectedWorkspace)).toBe('ws-a');
		expect(tabWorkspaceUri()).toBe('http://sindit#ws-a');
		expect(get(states.nodesState.visualizableNodes)).toHaveLength(1);
	});

	it("deleting the tab's own workspace moves the tab to the one answered, as a switch", async () => {
		await openWorkspaces();
		const answer = deferred<unknown>();
		api.deleteWorkspace.mockReturnValue(answer.promise);
		api.listWorkspaces.mockResolvedValue([ws('DefaultWorkspace'), ws('ws-b')]);

		(await askToDelete('ws-a')).response!(true);

		// Sent as a switch's request: no other write goes meanwhile
		await waitFor(() =>
			expect(api.deleteWorkspace).toHaveBeenCalledWith('ws-a', { duringSwitch: true })
		);
		expect(get(workspaceSwitching)).toBe(true);
		answer.resolve({ ...ws('DefaultWorkspace'), is_default: true });

		await waitFor(() => expect(get(selectedWorkspace)).toBe('DefaultWorkspace'));
		expect(tabWorkspaceUri()).toBe('http://sindit#DefaultWorkspace');
		expect(get(isWorkspaceSelected)).toBe(true);
		// The deleted workspace's data is cleared
		expect(get(states.nodesState.visualizableNodes)).toEqual([]);
		await waitFor(() => expect(get(workspaceSwitching)).toBe(false));
		await waitFor(() =>
			expect(toasts().find((t) => t.title === 'Workspace Deleted')?.message).toContain(
				'This tab now uses "DefaultWorkspace"'
			)
		);
		await waitFor(() => expect(container.querySelector('#workspace-ws-a')).toBeNull());
	});

	it.each<[string, ApiError, string]>([
		[
			'a 409',
			new ApiError(
				'A connection refresh of this workspace is running; delete the workspace when it has ended',
				409
			),
			'A connection refresh of this workspace is running'
		],
		[
			'a 503',
			new ApiError('The knowledge graph is not available', 503),
			'delete it again to finish'
		],
		['an older backend', new WorkspaceDeleteUnsupportedError(404), DELETE_UNSUPPORTED_MESSAGE]
	])('%s: says why and keeps the list', async (_, err, said) => {
		await openWorkspaces();
		const lists = api.listWorkspaces.mock.calls.length;
		api.deleteWorkspace.mockRejectedValue(err);
		vi.spyOn(console, 'error').mockImplementation(() => {});

		(await askToDelete('ws-b')).response!(true);

		await waitFor(() =>
			expect(
				toasts()
					.map((t) => t.message)
					.join('\n')
			).toContain(said)
		);
		expect(api.listWorkspaces.mock.calls.length).toBe(lists);
		expect(container.querySelector('#workspace-ws-b')).not.toBeNull();
		expect(get(selectedWorkspace)).toBe('ws-a');
		expect(get(states.nodesState.visualizableNodes)).toHaveLength(1);
		vi.restoreAllMocks();
	});

	it("a 409 to the tab's own workspace keeps the tab, its data and the list", async () => {
		await openWorkspaces();
		const lists = api.listWorkspaces.mock.calls.length;
		api.deleteWorkspace.mockRejectedValue(new ApiError('DefaultWorkspace cannot be deleted', 409));
		vi.spyOn(console, 'error').mockImplementation(() => {});

		(await askToDelete('ws-a')).response!(true);

		await waitFor(() =>
			expect(
				toasts()
					.map((t) => t.message)
					.join('\n')
			).toContain('DefaultWorkspace cannot be deleted')
		);
		await waitFor(() => expect(get(workspaceSwitching)).toBe(false));
		await new Promise((r) => setTimeout(r, 20));
		expect(api.listWorkspaces.mock.calls.length).toBe(lists);
		expect(get(selectedWorkspace)).toBe('ws-a');
		expect(tabWorkspaceUri()).toBe('http://sindit#ws-a');
		expect(get(states.nodesState.visualizableNodes)).toHaveLength(1);
		vi.restoreAllMocks();
	});

	// Round 1 of !101
	it("a 503 of the proxy (not the backend's graph text) says its reason only", async () => {
		await openWorkspaces();
		api.deleteWorkspace.mockRejectedValue(
			new ApiError('The sign-in service is unavailable. Please try again later.', 503)
		);
		vi.spyOn(console, 'error').mockImplementation(() => {});

		(await askToDelete('ws-b')).response!(true);

		await waitFor(() => expect(messages()).toContain('The sign-in service is unavailable'));
		expect(messages()).not.toContain('connections are stopped');
		vi.restoreAllMocks();
	});

	it('switching and creating wait while a delete runs', async () => {
		await openWorkspaces();
		const answer = deferred<unknown>();
		api.deleteWorkspace.mockReturnValue(answer.promise);

		(await askToDelete('ws-b')).response!(true);
		await waitFor(() => expect(api.deleteWorkspace).toHaveBeenCalled());

		const switchToB = container.querySelector<HTMLButtonElement>('#workspace-ws-b button')!;
		expect(switchToB.disabled).toBe(true);
		await fireEvent.click(switchToB);
		expect(api.switchWorkspace).not.toHaveBeenCalled();
		const create = Array.from(container.querySelectorAll('button')).find((b) =>
			b.textContent?.includes('Create Workspace')
		)!;
		expect(create.disabled).toBe(true);

		answer.resolve({ ...ws('DefaultWorkspace'), is_default: true });
		await waitFor(() => expect(switchToB.isConnected && switchToB.disabled).toBe(false));
	});

	it('drops the deleted workspace from the list even if reading the list again fails', async () => {
		await openWorkspaces();
		api.listWorkspaces.mockRejectedValue(new ApiError('Bad Gateway', 502));
		vi.spyOn(console, 'error').mockImplementation(() => {});

		(await askToDelete('ws-b')).response!(true);

		await waitFor(() => expect(container.querySelector('#workspace-ws-b')).toBeNull());
		await waitFor(() => expect(messages()).toContain('Failed to load workspaces'));
		expect(container.querySelector('#workspace-ws-b')).toBeNull();
		vi.restoreAllMocks();
	});

	it('a page opened again while the delete ran reads the list again and drops an older read', async () => {
		await openWorkspaces();
		const answer = deferred<unknown>();
		api.deleteWorkspace.mockReturnValue(answer.promise);
		(await askToDelete('ws-b')).response!(true);
		await waitFor(() => expect(api.deleteWorkspace).toHaveBeenCalled());

		// The user leaves and opens Workspaces again; its first read is still under way
		cleanup();
		const firstRead = deferred<unknown>();
		api.listWorkspaces.mockReturnValueOnce(firstRead.promise);
		api.listWorkspaces.mockResolvedValue([ws('DefaultWorkspace'), ws('ws-a')]);
		({ container } = render(SessionHarness, {
			props: { page: WorkspacesPage, onStates: (s: States) => (states = s) }
		}));
		const reads = api.listWorkspaces.mock.calls.length;

		answer.resolve({ ...ws('DefaultWorkspace'), is_default: true });
		await waitFor(() => expect(api.listWorkspaces.mock.calls.length).toBe(reads + 1));
		await waitFor(() => expect(deleteButton('ws-a')).not.toBeNull());
		// The read sent before the delete was answered still lists it
		firstRead.resolve(listed);
		await new Promise((r) => setTimeout(r, 20));
		expect(container.querySelector('#workspace-ws-b')).toBeNull();
	});

	// Round 2 of !101
	it('a page opened again while the delete runs holds switches, and drops the card when it is answered', async () => {
		await openWorkspaces();
		const answer = deferred<unknown>();
		api.deleteWorkspace.mockReturnValue(answer.promise);
		(await askToDelete('ws-b')).response!(true);
		await waitFor(() => expect(api.deleteWorkspace).toHaveBeenCalled());

		// Opened again: it lists ws-b, read before the delete was answered
		cleanup();
		({ container } = render(SessionHarness, {
			props: { page: WorkspacesPage, onStates: (s: States) => (states = s) }
		}));
		await waitFor(() => expect(deleteButton('ws-b')).not.toBeNull());
		const switchToB = container.querySelector<HTMLButtonElement>('#workspace-ws-b button')!;
		expect(switchToB.disabled).toBe(true);
		await fireEvent.click(switchToB);
		expect(api.switchWorkspace).not.toHaveBeenCalled();

		// Answered; reading the list again fails
		api.listWorkspaces.mockRejectedValue(new ApiError('Bad Gateway', 502));
		vi.spyOn(console, 'error').mockImplementation(() => {});
		answer.resolve({ ...ws('DefaultWorkspace'), is_default: true });

		await waitFor(() => expect(container.querySelector('#workspace-ws-b')).toBeNull());
		await waitFor(() => expect(messages()).toContain('Failed to load workspaces'));
		expect(container.querySelector('#workspace-ws-b')).toBeNull();
		vi.restoreAllMocks();
	});
});
