import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, waitFor, cleanup, fireEvent } from '@testing-library/svelte';
import { get } from 'svelte/store';
import {
	backendNodesData,
	canvasDataLoadedForWorkspace,
	isWorkspaceSelected,
	rightPanelState,
	selectedWorkspace
} from '$lib/stores';
import type { ModalStore } from '@skeletonlabs/skeleton';
import { AuthError } from '$lib/errors';
import { authenticatedFetch } from '$lib/api-client';
import { getCurrentWorkspace } from '$lib/utils';
import {
	setWorkspaceUnconfirmed,
	workspaceSwitching,
	workspaceUnconfirmed,
	type SessionState,
	type SessionStates
} from '$lib/session-state';
import {
	ApiError,
	SIGN_IN_CHANGED_MESSAGE,
	SignInChangedError,
	WorkspaceSwitchRunningError
} from '$lib/errors';
import { WorkspaceExistsError } from '$apis/sindit-backend/create-only';
import type { AbstractAsset, DataspaceManagement } from '$lib/types';

// Switching the workspace on the workspaces page (FE-04, FE-05): the previous workspace's
// data, edit panel and dataspaces are cleared once the backend has switched; a switch
// answered after a sign-out changes nothing. The workspace API is mocked.

const api = vi.hoisted(() => ({
	listWorkspaces: vi.fn(),
	getWorkspace: vi.fn(),
	switchWorkspace: vi.fn(),
	getAllDataspaces: vi.fn()
}));
vi.mock('$apis/sindit-backend/workspace', () => api);
vi.mock('$apis/sindit-backend/dataspace', async (importOriginal) => ({
	...(await importOriginal<typeof import('$apis/sindit-backend/dataspace')>()),
	getAllDataspaces: api.getAllDataspaces
}));

import SessionHarness from './harness/SessionHarness.svelte';
import WorkspacesPage from '../routes/workspaces/+page.svelte';

type States = SessionStates & { session: SessionState; modalStore: ModalStore };
let states!: States;
let container: HTMLElement;

const workspaces = ['ws-a', 'ws-b', 'ws-c'].map((name) => ({
	name,
	uri: `http://sindit#${name}`,
	is_default: false
}));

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

/** A mock answer that waits for the test, and settles `requested` once it has been asked for. */
function heldAnswer<T>() {
	const answer = deferred<T>();
	let asked!: () => void;
	const requested = new Promise<void>((r) => (asked = r));
	const reply = () => {
		asked();
		return answer.promise;
	};
	return { ...answer, requested, reply };
}

const toastTitles = () => get(states.toastState.toasts).map((t) => t.title);
const switchButton = (name: string) =>
	container.querySelector<HTMLButtonElement>(`#workspace-${name} button`)!;

/** Opens the workspaces page with workspace A active and its data loaded. */
async function openWorkspaces() {
	({ container } = render(SessionHarness, {
		props: { page: WorkspacesPage, onStates: (s: States) => (states = s) }
	}));
	await waitFor(() => expect(switchButton('ws-b')).not.toBeNull());
	await waitFor(() => expect(get(selectedWorkspace)).toBe('ws-a'));
	states.nodesState.addVisualizableNode({
		id: 'ws-a/pump',
		nodeType: 'AbstractAsset',
		nodeName: 'Pump',
		description: '',
		assetProperties: [],
		position: { x: 1, y: 1 }
	} as AbstractAsset);
	states.dataspacesState.addDataspace({ id: 'ds-a' } as DataspaceManagement);
	backendNodesData.set([{ uri: 'http://sindit#ws-a/pump' }]);
	canvasDataLoadedForWorkspace.set('ws-a');
	// An edit panel left open for a node of workspace A
	rightPanelState.set({ type: 'node', mode: 'update', data: { id: 'ws-a/pump' } });
}

beforeEach(() => {
	for (const fn of Object.values(api)) fn.mockReset();
	api.listWorkspaces.mockResolvedValue(workspaces);
	api.getWorkspace.mockResolvedValue(workspaces[0]);
	api.switchWorkspace.mockResolvedValue({});
	selectedWorkspace.set('');
	isWorkspaceSelected.set(false);
	setWorkspaceUnconfirmed(false);
});

afterEach(() => {
	cleanup();
	rightPanelState.set({ type: null, mode: 'create' });
	backendNodesData.set([]);
	canvasDataLoadedForWorkspace.set('');
});

describe('switching the workspace (FE-04)', () => {
	it('clears the previous workspace and closes its edit panel', async () => {
		await openWorkspaces();

		await fireEvent.click(switchButton('ws-b'));

		await waitFor(() => expect(get(selectedWorkspace)).toBe('ws-b'));
		expect(api.switchWorkspace).toHaveBeenCalledWith('http://sindit#ws-b');
		expect(get(states.nodesState.visualizableNodes)).toEqual([]);
		expect(get(states.dataspacesState.dataspaces)).toEqual([]);
		expect(get(backendNodesData)).toEqual([]);
		expect(get(canvasDataLoadedForWorkspace)).toBe('');
		expect(get(rightPanelState)).toEqual({ type: null, mode: 'create' });
		expect(toastTitles()).toContain('Workspace Switched');
	});

	it('keeps the workspace and its data when the switch fails', async () => {
		await openWorkspaces();
		api.switchWorkspace.mockRejectedValue(new Error('Bad Gateway'));

		await fireEvent.click(switchButton('ws-b'));

		await waitFor(() => expect(toastTitles()).toContain('Error'));
		expect(get(selectedWorkspace)).toBe('ws-a');
		expect(get(states.nodesState.visualizableNodes)).toHaveLength(1);
	});

	it('sends no second switch while one is running', async () => {
		await openWorkspaces();
		const answer = deferred<unknown>();
		api.switchWorkspace.mockReturnValueOnce(answer.promise);

		await fireEvent.click(switchButton('ws-b'));
		await fireEvent.click(switchButton('ws-c'));
		answer.resolve({});

		await waitFor(() => expect(get(selectedWorkspace)).toBe('ws-b'));
		expect(api.switchWorkspace).toHaveBeenCalledTimes(1);
	});
});

describe('a switch answered after a sign-out (FE-05)', () => {
	it('changes nothing', async () => {
		await openWorkspaces();
		const answer = deferred<unknown>();
		api.switchWorkspace.mockReturnValueOnce(answer.promise);

		await fireEvent.click(switchButton('ws-b'));
		states.session.reset('sign-out');
		answer.resolve({});
		await new Promise((r) => setTimeout(r, 10));

		expect(get(selectedWorkspace)).toBe('');
		expect(get(isWorkspaceSelected)).toBe(false);
		expect(toastTitles()).toEqual([]);
	});
});

describe('one switch at a time, from the moment it is sent (FE-05)', () => {
	it('drops an answer to an earlier request that arrives before the switch answers', async () => {
		await openWorkspaces();
		const list = deferred<unknown[]>();
		api.getAllDataspaces.mockReturnValueOnce(list.promise);
		const loading = states.dataspacesState.updateDataspacesFromBackend();
		const answer = deferred<unknown>();
		api.switchWorkspace.mockReturnValueOnce(answer.promise);

		await fireEvent.click(switchButton('ws-b'));
		// The backend has switched already and answers the earlier request from workspace B
		list.resolve([{ uri: 'ds-b', label: 'B' }]);
		await loading;

		expect(get(states.dataspacesState.dataspaces).map((d) => d.id)).toEqual(['ds-a']);
		answer.resolve({});
		await waitFor(() => expect(get(selectedWorkspace)).toBe('ws-b'));
	});

	it('keeps the lock when the page is left and opened again', async () => {
		await openWorkspaces();
		const answer = deferred<unknown>();
		api.switchWorkspace.mockReturnValueOnce(answer.promise);
		await fireEvent.click(switchButton('ws-b'));
		cleanup();

		await openWorkspaces();
		expect(get(workspaceSwitching)).toBe(true);
		await fireEvent.click(switchButton('ws-c'));
		answer.resolve({});

		await waitFor(() => expect(get(workspaceSwitching)).toBe(false));
		expect(api.switchWorkspace).toHaveBeenCalledTimes(1);
	});
});

describe('opening the page and creating a workspace (FE-04, FE-05)', () => {
	it('asks nothing more after the list got a 401', async () => {
		api.listWorkspaces.mockImplementation(async () => {
			// The 401 signs the user out before the list call returns
			states.session.reset('sign-out');
			throw new AuthError('Authentication required. Please sign in.');
		});

		({ container } = render(SessionHarness, {
			props: { page: WorkspacesPage, onStates: (s: States) => (states = s) }
		}));
		await new Promise((r) => setTimeout(r, 10));

		expect(api.getWorkspace).not.toHaveBeenCalled();
	});

	async function createWorkspace(name: string) {
		await openWorkspaces();
		const create = Array.from(container.querySelectorAll('button')).find((b) =>
			b.textContent?.includes('Create Workspace')
		)!;
		await fireEvent.click(create);
		get(states.modalStore)[0].response!({ name });
	}

	it('selects no workspace until the backend names the new one', async () => {
		const active = deferred<{ name: string; uri: string }>();
		api.getWorkspace.mockReturnValueOnce(Promise.resolve(workspaces[0]));
		api.getWorkspace.mockReturnValueOnce(active.promise);

		await createWorkspace('ws-new');
		await waitFor(() => expect(api.getWorkspace).toHaveBeenCalledTimes(2));

		expect(get(selectedWorkspace)).toBe('');
		expect(get(states.nodesState.visualizableNodes)).toEqual([]);
		active.resolve({ name: 'ws-new', uri: 'http://sindit#ws-new' });
		await waitFor(() => expect(get(selectedWorkspace)).toBe('ws-new'));
		await waitFor(() => expect(toastTitles()).toContain('Workspace Active'));
	});

	it('reports a created workspace it could not confirm as active', async () => {
		api.getWorkspace.mockReturnValueOnce(Promise.resolve(workspaces[0]));
		api.getWorkspace.mockReturnValueOnce(Promise.reject(new Error('Bad Gateway')));

		await createWorkspace('ws-new');

		await waitFor(() => expect(toastTitles()).toContain('Error'));
		expect(toastTitles()).not.toContain('Workspace Active');
		expect(get(selectedWorkspace)).toBe('');
		// Which workspace is active is unknown: writes stay refused
		expect(get(workspaceUnconfirmed)).toBe(true);
	});
});

// F11.1: the proxy refused the switch or create for another sign-in than the tab's, before the
// backend; the active workspace of the browser's (other) account must not count as the answer
describe('a switch or create refused for another sign-in', () => {
	const refused = () => new SignInChangedError('/api/proxy?endpoint=ws/switch');
	const messages = () => get(states.toastState.toasts).map((t) => t.message);

	it('a switch: says why, keeps the workspace, no lookup taken for success', async () => {
		await openWorkspaces();
		const lookups = api.getWorkspace.mock.calls.length;
		// The other account's active workspace has the name asked for
		api.getWorkspace.mockResolvedValue(workspaces[1]);
		api.switchWorkspace.mockRejectedValue(refused());

		await fireEvent.click(switchButton('ws-b'));

		await waitFor(() =>
			expect(messages()).toContain(`Failed to switch workspace: ${SIGN_IN_CHANGED_MESSAGE}`)
		);
		expect(toastTitles()).not.toContain('Workspace Switched');
		expect(api.getWorkspace).toHaveBeenCalledTimes(lookups);
		expect(get(selectedWorkspace)).toBe('ws-a');
		expect(get(workspaceUnconfirmed)).toBe(false);
	});

	it('a create: says why, no lookup taken for success', async () => {
		await openWorkspaces();
		const lookups = api.getWorkspace.mock.calls.length;
		api.getWorkspace.mockResolvedValue({ name: 'ws-new', uri: 'http://sindit#ws-new' });
		api.switchWorkspace.mockRejectedValue(refused());
		const create = Array.from(container.querySelectorAll('button')).find((b) =>
			b.textContent?.includes('Create Workspace')
		)!;
		await fireEvent.click(create);
		get(states.modalStore)[0].response!({ name: 'ws-new' });

		await waitFor(() =>
			expect(messages()).toContain(`Failed to create workspace: ${SIGN_IN_CHANGED_MESSAGE}`)
		);
		expect(toastTitles()).not.toContain('Workspace Active');
		expect(api.getWorkspace).toHaveBeenCalledTimes(lookups);
		expect(get(selectedWorkspace)).toBe('ws-a');
	});
});

// F13.2: Create Workspace is create-only (backend B8.2). A 409 says the name is in use and changes
// nothing; a 403 (the account refused) says the backend's reason and changes nothing; neither
// asks the backend which workspace is active. Selecting a workspace sends no option; an older
// backend (it ignores the option and answers 200) behaves as before.
describe('creating a workspace is create-only (F13.2)', () => {
	const messages = () => get(states.toastState.toasts).map((t) => t.message);
	const COLLISION = "This account's username maps to the same workspace graph name as another's.";

	async function submitCreate(name: string) {
		const create = Array.from(container.querySelectorAll('button')).find((b) =>
			b.textContent?.includes('Create Workspace')
		)!;
		await fireEvent.click(create);
		return get(states.modalStore)[0].response!({ name }) as unknown as Promise<boolean>;
	}

	it('sends create_only and reports the active workspace (an older backend answers 200)', async () => {
		await openWorkspaces();
		api.switchWorkspace.mockResolvedValue({ name: 'ws-new', uri: 'http://sindit#ws-new' });

		await expect(submitCreate('ws new')).resolves.toBe(true);

		expect(api.switchWorkspace).toHaveBeenCalledWith('ws new', { createOnly: true });
		await waitFor(() => expect(get(selectedWorkspace)).toBe('ws-new'));
		await waitFor(() => expect(toastTitles()).toContain('Workspace Active'));
	});

	it('a 409: says the name is in use, keeps the workspace and its data, reads the list again', async () => {
		await openWorkspaces();
		const lookups = api.getWorkspace.mock.calls.length;
		const lists = api.listWorkspaces.mock.calls.length;
		api.switchWorkspace.mockRejectedValue(
			new WorkspaceExistsError('A workspace with this name already exists')
		);

		// The dialog stays open
		await expect(submitCreate('ws new')).resolves.toBe(false);

		expect(api.switchWorkspace).toHaveBeenCalledWith('ws new', { createOnly: true });
		expect(messages()).toContain(
			'A workspace named "ws-new" already exists; none was created. Select it in the list to open it.'
		);
		expect(toastTitles()).toContain('Workspace Exists');
		expect(toastTitles()).not.toContain('Workspace Active');
		// The check before the switch, and the list read again after the 409
		await waitFor(() => expect(api.listWorkspaces).toHaveBeenCalledTimes(lists + 2));
		expect(api.getWorkspace).toHaveBeenCalledTimes(lookups);
		expect(get(selectedWorkspace)).toBe('ws-a');
		expect(get(workspaceUnconfirmed)).toBe(false);
		expect(get(workspaceSwitching)).toBe(false);
		expect(get(states.nodesState.visualizableNodes)).toHaveLength(1);
	});

	it('a 409: reports at once and ends the switch, the list read again after it', async () => {
		await openWorkspaces();
		const lists = api.listWorkspaces.mock.calls.length;
		const list = deferred<typeof workspaces>();
		// The check answers; the list read after the 409 is slow
		api.listWorkspaces.mockResolvedValueOnce(workspaces).mockReturnValueOnce(list.promise);
		api.switchWorkspace.mockRejectedValue(
			new WorkspaceExistsError('A workspace with this name already exists')
		);

		await expect(submitCreate('ws new')).resolves.toBe(false);

		expect(toastTitles()).toContain('Workspace Exists');
		expect(get(workspaceSwitching)).toBe(false);
		await waitFor(() => expect(api.listWorkspaces).toHaveBeenCalledTimes(lists + 2));
		list.resolve(workspaces);
	});

	// Round 1 Must fix: an earlier lookup failed (none selected, writes refused); a refused switch
	// or create must not look up the active workspace, select one or allow writes
	for (const [what, refusal] of [
		[
			'a 409 to a create',
			() => new WorkspaceExistsError('A workspace with this name already exists')
		],
		['a 403 to a create', () => new ApiError(COLLISION, 403)],
		['a 403 to a switch', () => new ApiError(COLLISION, 403)]
	] as const) {
		it(`${what} with no workspace confirmed: no lookup, still none selected`, async () => {
			await openWorkspaces();
			selectedWorkspace.set('');
			isWorkspaceSelected.set(false);
			setWorkspaceUnconfirmed(true);
			const lookups = api.getWorkspace.mock.calls.length;
			const lists = api.listWorkspaces.mock.calls.length;
			api.switchWorkspace.mockRejectedValue(refusal());

			if (what.endsWith('switch')) await fireEvent.click(switchButton('ws-b'));
			else await submitCreate('ws new');

			const listed = what.endsWith('switch') ? lists + 1 : lists + 2;
			await waitFor(() => expect(api.listWorkspaces).toHaveBeenCalledTimes(listed));
			await new Promise((r) => setTimeout(r, 10));
			expect(api.getWorkspace).toHaveBeenCalledTimes(lookups);
			expect(get(selectedWorkspace)).toBe('');
			expect(get(workspaceUnconfirmed)).toBe(true);
		});
	}

	it("a 403 to a create: says the backend's reason, keeps the workspace", async () => {
		await openWorkspaces();
		const lookups = api.getWorkspace.mock.calls.length;
		api.switchWorkspace.mockRejectedValue(new ApiError(COLLISION, 403));

		await expect(submitCreate('ws new')).resolves.toBe(false);

		expect(messages()).toContain(`Failed to create workspace: ${COLLISION}`);
		expect(api.getWorkspace).toHaveBeenCalledTimes(lookups);
		expect(get(selectedWorkspace)).toBe('ws-a');
		expect(get(workspaceUnconfirmed)).toBe(false);
		expect(get(states.nodesState.visualizableNodes)).toHaveLength(1);
	});

	it("a 403 to a switch: says the backend's reason, keeps the workspace, sends no create_only", async () => {
		await openWorkspaces();
		const lookups = api.getWorkspace.mock.calls.length;
		api.switchWorkspace.mockRejectedValue(new ApiError(COLLISION, 403));

		await fireEvent.click(switchButton('ws-b'));

		await waitFor(() => expect(messages()).toContain(`Failed to switch workspace: ${COLLISION}`));
		expect(api.switchWorkspace).toHaveBeenCalledWith('http://sindit#ws-b');
		expect(api.getWorkspace).toHaveBeenCalledTimes(lookups);
		expect(get(selectedWorkspace)).toBe('ws-a');
		expect(get(workspaceUnconfirmed)).toBe(false);
		expect(get(states.nodesState.visualizableNodes)).toHaveLength(1);
	});
});

describe('writes and lost answers around a switch (FE-05)', () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it('waits for a write sent before the switch', async () => {
		await openWorkspaces();
		let answerWrite!: (r: Response) => void;
		vi.stubGlobal(
			'fetch',
			vi.fn(() => new Promise<Response>((r) => (answerWrite = r)))
		);
		const write = authenticatedFetch('/api/proxy?endpoint=kg/node', { method: 'POST' });

		await fireEvent.click(switchButton('ws-b'));
		await new Promise((r) => setTimeout(r, 10));
		expect(api.switchWorkspace).not.toHaveBeenCalled();

		answerWrite(new Response('{}', { status: 200 }));
		await write.catch(() => {});
		await waitFor(() => expect(api.switchWorkspace).toHaveBeenCalledTimes(1));
		await waitFor(() => expect(get(selectedWorkspace)).toBe('ws-b'));
	});

	it('applies a switch whose answer was lost when the backend reports it active', async () => {
		await openWorkspaces();
		api.switchWorkspace.mockRejectedValue(new Error('Gateway Timeout'));
		api.getWorkspace.mockResolvedValue(workspaces[1]);

		await fireEvent.click(switchButton('ws-b'));

		await waitFor(() => expect(toastTitles()).toContain('Workspace Switched'));
		expect(get(selectedWorkspace)).toBe('ws-b');
		expect(get(states.nodesState.visualizableNodes)).toEqual([]);
		expect(get(rightPanelState)).toEqual({ type: null, mode: 'create' });
	});

	it('clears the data and selects none when the active workspace is unknown', async () => {
		await openWorkspaces();
		api.switchWorkspace.mockRejectedValue(new Error('Gateway Timeout'));
		api.getWorkspace.mockRejectedValue(new Error('Gateway Timeout'));

		await fireEvent.click(switchButton('ws-b'));

		await waitFor(() => expect(toastTitles()).toContain('Error'));
		expect(get(selectedWorkspace)).toBe('');
		expect(get(states.nodesState.visualizableNodes)).toEqual([]);
	});

	it('loads the list again when the page opened during a switch that finished later', async () => {
		await openWorkspaces();
		const answer = deferred<unknown>();
		api.switchWorkspace.mockReturnValueOnce(answer.promise);
		await fireEvent.click(switchButton('ws-b'));
		cleanup();

		// The page opens again; its list arrives after the switch has finished
		const list = deferred<unknown>();
		api.listWorkspaces.mockReturnValueOnce(list.promise);
		({ container } = render(SessionHarness, {
			props: { page: WorkspacesPage, onStates: (s: States) => (states = s) }
		}));
		answer.resolve({});
		await waitFor(() => expect(get(workspaceSwitching)).toBe(false));
		list.resolve(workspaces);

		await waitFor(() => expect(switchButton('ws-a')).not.toBeNull());
		expect(container.querySelector('#workspace-ws-b')?.textContent).toContain('Active');
	});

	it('refuses writes until the active workspace is known again, and lets the user switch', async () => {
		await openWorkspaces();
		api.switchWorkspace.mockRejectedValueOnce(new Error('Gateway Timeout'));
		api.getWorkspace.mockRejectedValue(new Error('Gateway Timeout'));
		await fireEvent.click(switchButton('ws-b'));
		await waitFor(() => expect(get(workspaceUnconfirmed)).toBe(true));
		const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
		vi.stubGlobal('fetch', fetchMock);

		await expect(
			authenticatedFetch('/api/proxy?endpoint=kg/node', { method: 'POST' })
		).rejects.toBeInstanceOf(WorkspaceSwitchRunningError);
		expect(fetchMock).not.toHaveBeenCalled();

		// The list is still there to recover from; a switch that succeeds confirms the workspace
		api.switchWorkspace.mockResolvedValue({});
		await fireEvent.click(switchButton('ws-c'));
		await waitFor(() => expect(get(selectedWorkspace)).toBe('ws-c'));
		expect(get(workspaceUnconfirmed)).toBe(false);
	});

	it('shows the list to recover from when the page opened during a switch whose outcome is unknown', async () => {
		await openWorkspaces();
		const answer = deferred<unknown>();
		api.switchWorkspace.mockReturnValueOnce(answer.promise);
		api.getWorkspace.mockRejectedValue(new Error('Gateway Timeout'));
		await fireEvent.click(switchButton('ws-b'));
		cleanup();

		const list = deferred<unknown>();
		api.listWorkspaces.mockReturnValueOnce(list.promise);
		({ container } = render(SessionHarness, {
			props: { page: WorkspacesPage, onStates: (s: States) => (states = s) }
		}));
		answer.resolve(Promise.reject(new Error('Gateway Timeout')));
		await waitFor(() => expect(get(workspaceSwitching)).toBe(false));
		list.resolve(workspaces);

		await waitFor(() => expect(switchButton('ws-a')).not.toBeNull());
		expect(get(selectedWorkspace)).toBe('');
	});

	it('reports only that the workspace is active when a create answer was lost', async () => {
		await openWorkspaces();
		api.switchWorkspace.mockRejectedValueOnce(new Error('Gateway Timeout'));
		api.getWorkspace.mockResolvedValue({ name: 'ws-new', uri: 'http://sindit#ws-new' });
		const create = Array.from(container.querySelectorAll('button')).find((b) =>
			b.textContent?.includes('Create Workspace')
		)!;
		await fireEvent.click(create);
		get(states.modalStore)[0].response!({ name: 'ws-new' });

		await waitFor(() => expect(toastTitles()).toContain('Workspace Active'));
		expect(toastTitles()).not.toContain('Error');
		expect(toastTitles().filter((t) => t === 'Workspace Active')).toHaveLength(1);
		expect(get(selectedWorkspace)).toBe('ws-new');
	});

	it('asks nothing more when the reload after a switch signs the user out', async () => {
		await openWorkspaces();
		const answer = deferred<unknown>();
		api.switchWorkspace.mockReturnValueOnce(answer.promise);
		api.getWorkspace.mockRejectedValue(new Error('Gateway Timeout'));
		await fireEvent.click(switchButton('ws-b'));
		api.listWorkspaces.mockImplementation(async () => {
			// The list call gets the 401 that signs the user out
			states.session.reset('sign-out');
			throw new AuthError('Authentication required. Please sign in.');
		});
		const lookups = api.getWorkspace.mock.calls.length;
		answer.resolve(Promise.reject(new Error('Gateway Timeout')));
		await waitFor(() => expect(get(workspaceSwitching)).toBe(false));
		await new Promise((r) => setTimeout(r, 20));

		// One lookup to settle the failed switch; none after the reload signed the user out
		expect(api.getWorkspace.mock.calls.length).toBe(lookups + 1);
	});

	it('keeps a later confirmation when an earlier create\u2019s lookup failed', async () => {
		await openWorkspaces();
		api.getWorkspace.mockRejectedValueOnce(new Error('Gateway Timeout'));
		const list = heldAnswer<unknown>();
		// The name check before the switch reads the list, then the list after it waits
		api.listWorkspaces.mockResolvedValueOnce(workspaces).mockImplementationOnce(list.reply);
		const create = Array.from(container.querySelectorAll('button')).find((b) =>
			b.textContent?.includes('Create Workspace')
		)!;
		await fireEvent.click(create);
		get(states.modalStore)[0].response!({ name: 'ws-new' });
		await list.requested;
		expect(get(workspaceUnconfirmed)).toBe(true);

		// The page opened again meanwhile confirms the active workspace
		api.getWorkspace.mockResolvedValue({ name: 'ws-new', uri: 'http://sindit#ws-new' });
		await getCurrentWorkspace();
		expect(get(workspaceUnconfirmed)).toBe(false);
		list.resolve(workspaces);
		await new Promise((r) => setTimeout(r, 10));

		expect(get(workspaceUnconfirmed)).toBe(false);
		expect(get(selectedWorkspace)).toBe('ws-new');
	});

	it('ignores an earlier create’s lookup that fails after a later one confirmed', async () => {
		await openWorkspaces();
		const createLookup = heldAnswer<unknown>();
		api.getWorkspace.mockImplementationOnce(createLookup.reply);
		const create = Array.from(container.querySelectorAll('button')).find((b) =>
			b.textContent?.includes('Create Workspace')
		)!;
		await fireEvent.click(create);
		get(states.modalStore)[0].response!({ name: 'ws-new' });
		await createLookup.requested;
		expect(get(workspaceUnconfirmed)).toBe(true);
		const toastsBefore = toastTitles().length;

		// The page opened again meanwhile confirms the active workspace
		api.getWorkspace.mockResolvedValue({ name: 'ws-new', uri: 'http://sindit#ws-new' });
		await getCurrentWorkspace();
		expect(get(workspaceUnconfirmed)).toBe(false);
		// The create's lookup fails afterwards: it no longer speaks for the stores
		createLookup.reject(new Error('Gateway Timeout'));
		await waitFor(() => expect(get(workspaceSwitching)).toBe(false));
		await new Promise((r) => setTimeout(r, 10));

		expect(get(selectedWorkspace)).toBe('ws-new');
		expect(get(isWorkspaceSelected)).toBe(true);
		expect(get(workspaceUnconfirmed)).toBe(false);
		// The create reports the workspace the latest lookup named, not an error
		expect(toastTitles().slice(toastsBefore)).toEqual(['Workspace Active']);
	});
});
