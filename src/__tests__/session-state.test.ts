import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/svelte';
import { get } from 'svelte/store';
import {
	backendNodesData,
	canvasDataLoadedForWorkspace,
	createLinkMode,
	createNodeMode,
	isWorkspaceSelected,
	nodeClasses,
	rightPanelState,
	selectedLinkId,
	selectedNodeId,
	selectedNodes,
	selectedWorkspace
} from '$lib/stores';
import { addNodesToStates, getCurrentWorkspace } from '$lib/utils';
import {
	currentScope,
	isCurrentScope,
	type SessionState,
	type SessionStates
} from '$lib/session-state';
import type { DataspaceManagement, Relationship } from '$lib/types';
import { AuthError, StaleResponseError } from '$lib/errors';

// Sign-out and workspace switch end the session scope (FE-04): every user- and
// workspace-scoped state is cleared, and answers to requests started before are dropped
// (FE-05). The backend is mocked; each request answers when the test says so.

const backend = vi.hoisted(() => ({
	getNode: vi.fn(),
	getAllNodesByClass: vi.fn(),
	getWorkspace: vi.fn(),
	getAllDataspaces: vi.fn(),
	createDataspaceManagement: vi.fn(),
	deleteDataspaceManagement: vi.fn(),
	createConnectionNode: vi.fn()
}));
vi.mock('$apis/sindit-backend/kg', async (importOriginal) => ({
	...(await importOriginal<typeof import('$apis/sindit-backend/kg')>()),
	getNode: backend.getNode,
	getAllNodesByClass: backend.getAllNodesByClass,
	createConnectionNode: backend.createConnectionNode
}));
vi.mock('$apis/sindit-backend/workspace', async (importOriginal) => ({
	...(await importOriginal<typeof import('$apis/sindit-backend/workspace')>()),
	getWorkspace: backend.getWorkspace
}));
vi.mock('$apis/sindit-backend/dataspace', async (importOriginal) => ({
	...(await importOriginal<typeof import('$apis/sindit-backend/dataspace')>()),
	getAllDataspaces: backend.getAllDataspaces,
	createDataspaceManagement: backend.createDataspaceManagement,
	deleteDataspaceManagement: backend.deleteDataspaceManagement
}));

import SessionHarness from './harness/SessionHarness.svelte';

type States = SessionStates & { session: SessionState };
let states!: States;

const BASE = process.env.PUBLIC_SINDIT_BACKEND_API_BASE_URI ?? 'http://';
const uri = (id: string) => `${BASE}${id}`;

const pump = {
	uri: uri('ws-a/pump'),
	class_uri: nodeClasses.AbstractAsset,
	label: 'Pump',
	assetProperties: [{ uri: uri('ws-a/flow') }]
};
const flow = {
	uri: uri('ws-a/flow'),
	class_uri: nodeClasses.AbstractAssetProperty,
	label: 'flow',
	propertyName: 'Flow',
	propertyValue: 3
};
const broker = {
	uri: uri('ws-a/broker'),
	class_uri: nodeClasses.Connection,
	label: 'Broker',
	host: 'broker.example',
	port: 1883,
	type: 'MQTT'
};
const dataspace = {
	id: 'ds-a',
	nodeType: 'DataspaceManagement',
	label: 'A'
} as DataspaceManagement;
const relationship = { id: 'rel-a', nodeType: 'ConnectedToRelationship' } as Relationship;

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

const flush = () => new Promise((r) => setTimeout(r, 0));

/** Everything a signed-in user of workspace A has on screen. */
async function fillSession() {
	backend.getNode.mockResolvedValue(flow);
	await addNodesToStates(
		[pump],
		states.nodesState,
		states.propertiesState,
		states.connectionsState
	);
	states.connectionsState.addConnectionNode('ws-a/broker', 'Broker', '', 'h', 1883, 'MQTT', false);
	states.linksState.setRelationships([relationship]);
	states.linksState.links.set([
		{
			id: 'l',
			linkDescription: '',
			linkWeight: 1,
			linkDirection: 'none',
			sourceNodeId: 'a',
			targetNodeId: 'b'
		}
	]);
	states.dataspacesState.addDataspace(dataspace);
	selectedWorkspace.set('ws-a');
	isWorkspaceSelected.set(true);
	canvasDataLoadedForWorkspace.set('ws-a');
	selectedNodes.set(['ws-a/pump']);
	selectedNodeId.set('ws-a/pump');
	selectedLinkId.set('rel-a');
	createNodeMode.set(true);
	createLinkMode.set(true);
	rightPanelState.set({ type: 'node', mode: 'update', data: { id: 'ws-a/pump' } });
	states.toastState.add('Node Created', 'AbstractAsset "Pump" has been created.');
	// Filled as a precondition of the tests below
	expect(states.nodesState.getAllVisualizableNodes()).toHaveLength(2);
	expect(get(states.propertiesState.properties)).toHaveLength(1);
}

function expectDataCleared() {
	expect(get(states.nodesState.visualizableNodes)).toEqual([]);
	expect(get(states.nodesState.assets)).toEqual([]);
	expect(get(states.propertiesState.properties)).toEqual([]);
	expect(get(states.connectionsState.connections)).toEqual([]);
	expect(get(states.linksState.relationships)).toEqual([]);
	expect(get(states.linksState.links)).toEqual([]);
	expect(get(states.dataspacesState.dataspaces)).toEqual([]);
	expect(get(backendNodesData)).toEqual([]);
	expect(get(canvasDataLoadedForWorkspace)).toBe('');
	expect(get(selectedNodes)).toEqual([]);
	expect(get(selectedNodeId)).toBe('');
	expect(get(selectedLinkId)).toBe('');
	expect(get(createNodeMode)).toBe(false);
	expect(get(createLinkMode)).toBe(false);
	expect(get(rightPanelState)).toEqual({ type: null, mode: 'create' });
}

beforeEach(() => {
	for (const fn of Object.values(backend)) fn.mockReset();
	selectedWorkspace.set('');
	isWorkspaceSelected.set(false);
	render(SessionHarness, { props: { onStates: (s: States) => (states = s) } });
});

afterEach(() => {
	cleanup();
	rightPanelState.set({ type: null, mode: 'create' });
	selectedNodes.set([]);
	createNodeMode.set(false);
	createLinkMode.set(false);
});

describe('ending the session scope (FE-04)', () => {
	it('clears every state of the session on sign-out', async () => {
		await fillSession();
		const before = currentScope();

		states.session.reset('sign-out');

		expectDataCleared();
		expect(get(selectedWorkspace)).toBe('');
		expect(get(isWorkspaceSelected)).toBe(false);
		expect(get(states.toastState.toasts)).toEqual([]);
		expect(isCurrentScope(before)).toBe(false);
	});

	it('clears the workspace data on a switch and keeps the workspace name and messages', async () => {
		await fillSession();
		const before = currentScope();

		states.session.reset('workspace');

		expectDataCleared();
		// The switch sets the new workspace once the backend has switched
		expect(get(selectedWorkspace)).toBe('ws-a');
		expect(get(states.toastState.toasts)).toHaveLength(1);
		expect(isCurrentScope(before)).toBe(false);
	});
});

describe('answers from an earlier session scope (FE-05)', () => {
	it('drops a workspace answer that arrives after a sign-out', async () => {
		const answer = deferred<{ name: string; uri: string }>();
		backend.getWorkspace.mockReturnValue(answer.promise);
		const loading = getCurrentWorkspace();

		states.session.reset('sign-out');
		answer.resolve({ name: 'ws-a', uri: 'http://sindit#ws-a' });

		expect(await loading).toEqual({ name: '', uri: '' });
		expect(get(selectedWorkspace)).toBe('');
		expect(get(isWorkspaceSelected)).toBe(false);
	});

	it('keeps the new workspace when a failed earlier workspace request answers late', async () => {
		const answer = deferred<{ name: string; uri: string }>();
		backend.getWorkspace.mockReturnValue(answer.promise);
		const loading = getCurrentWorkspace();

		states.session.reset('workspace');
		selectedWorkspace.set('ws-b');
		isWorkspaceSelected.set(true);
		answer.reject(new Error('Gateway Timeout'));
		await loading;

		expect(get(selectedWorkspace)).toBe('ws-b');
		expect(get(isWorkspaceSelected)).toBe(true);
	});

	it('still sets the workspace from an answer in the same scope', async () => {
		backend.getWorkspace.mockResolvedValue({ name: 'ws-a', uri: 'http://sindit#ws-a' });

		await getCurrentWorkspace();

		expect(get(selectedWorkspace)).toBe('ws-a');
	});

	it('stores no nodes when the workspace is switched while their properties load', async () => {
		const property = deferred<typeof flow>();
		backend.getNode.mockReturnValue(property.promise);
		const loading = addNodesToStates(
			[pump],
			states.nodesState,
			states.propertiesState,
			states.connectionsState
		);

		states.session.reset('workspace');
		property.resolve(flow);
		await loading;

		expect(get(states.nodesState.visualizableNodes)).toEqual([]);
		expect(get(states.propertiesState.properties)).toEqual([]);
		expect(get(backendNodesData)).toEqual([]);
	});

	it('stores no nodes when the caller no longer wants them', async () => {
		backend.getNode.mockResolvedValue(flow);

		await addNodesToStates(
			[pump],
			states.nodesState,
			states.propertiesState,
			states.connectionsState,
			() => false
		);

		expect(get(states.nodesState.visualizableNodes)).toEqual([]);
		expect(get(states.propertiesState.properties)).toEqual([]);
	});

	it('drops a connection list that arrives after a sign-out', async () => {
		const answer = deferred<unknown[]>();
		backend.getAllNodesByClass.mockReturnValue(answer.promise);
		const loading = states.connectionsState.updateConnectionsFromBackend();

		states.session.reset('sign-out');
		answer.resolve([broker]);
		await loading;

		expect(get(states.connectionsState.connections)).toEqual([]);
	});

	it('drops a dataspace list that arrives after a workspace switch', async () => {
		const answer = deferred<unknown[]>();
		backend.getAllDataspaces.mockReturnValue(answer.promise);
		const loading = states.dataspacesState.updateDataspacesFromBackend();

		states.session.reset('workspace');
		answer.resolve([{ uri: 'ds-a', label: 'A' }]);
		await loading;
		await flush();

		expect(get(states.dataspacesState.dataspaces)).toEqual([]);
	});
});

describe('writes answered in a later session scope (FE-05)', () => {
	it('does not add a dataspace whose create answers after a sign-out', async () => {
		const answer = deferred<unknown>();
		backend.createDataspaceManagement.mockReturnValue(answer.promise);
		const creating = states.dataspacesState.create({ uri: 'ds-a', label: 'A' });

		states.session.reset('sign-out');
		answer.resolve({ uri: 'ds-a', label: 'A' });

		await expect(creating).rejects.toBeInstanceOf(StaleResponseError);
		expect(get(states.dataspacesState.dataspaces)).toEqual([]);
	});

	it('leaves the new workspace\u2019s dataspace with the same id after a late delete', async () => {
		const answer = deferred<void>();
		backend.deleteDataspaceManagement.mockReturnValue(answer.promise);
		states.dataspacesState.addDataspace(dataspace);
		const deleting = states.dataspacesState.delete('ds-a');

		states.session.reset('workspace');
		const sameId = { ...dataspace, label: 'B' };
		states.dataspacesState.addDataspace(sameId);
		answer.resolve();

		await expect(deleting).rejects.toBeInstanceOf(StaleResponseError);
		expect(get(states.dataspacesState.dataspaces)).toEqual([sameId]);
	});

	it('neither adds nor reports a connection whose create answers after a switch', async () => {
		const answer = deferred<unknown>();
		backend.createConnectionNode.mockReturnValue(answer.promise);
		const creating = states.connectionsState.createConnectionNode(
			'Broker',
			'',
			'broker.example',
			1883,
			'MQTT',
			'ws-a/broker'
		);

		states.session.reset('workspace');
		answer.resolve({});

		await expect(creating).rejects.toBeInstanceOf(StaleResponseError);
		expect(get(states.connectionsState.connections)).toEqual([]);
		expect(get(states.toastState.toasts)).toEqual([]);
	});

	it('rejects a connection create refused by the 401 that signs out, as stale', async () => {
		backend.createConnectionNode.mockImplementation(async () => {
			states.session.reset('sign-out');
			throw new AuthError('Authentication required. Please sign in.');
		});

		await expect(
			states.connectionsState.createConnectionNode('Broker', '', 'h', 1883, 'MQTT', 'ws-a/b')
		).rejects.toBeInstanceOf(StaleResponseError);
		expect(get(states.toastState.toasts)).toEqual([]);
	});

	it('passes a failed connection create on to the caller', async () => {
		backend.createConnectionNode.mockRejectedValue(new Error('Bad Gateway'));

		await expect(
			states.connectionsState.createConnectionNode('Broker', '', 'h', 1883, 'MQTT', 'ws-a/b')
		).rejects.toThrow('Bad Gateway');
		expect(get(states.connectionsState.connections)).toEqual([]);
	});
});
