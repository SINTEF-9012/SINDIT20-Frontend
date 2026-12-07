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
import type { SessionState, SessionStates } from '$lib/session-state';
import type { AbstractAsset, DataspaceManagement } from '$lib/types';

// Switching the workspace on the workspaces page (FE-04, FE-05): the previous workspace's
// data, edit panel and dataspaces are cleared once the backend has switched; a switch
// answered after a sign-out changes nothing. The workspace API is mocked.

const api = vi.hoisted(() => ({
	listWorkspaces: vi.fn(),
	getWorkspace: vi.fn(),
	switchWorkspace: vi.fn()
}));
vi.mock('$apis/sindit-backend/workspace', () => api);

import SessionHarness from './harness/SessionHarness.svelte';
import WorkspacesPage from '../routes/workspaces/+page.svelte';

type States = SessionStates & { session: SessionState };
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
