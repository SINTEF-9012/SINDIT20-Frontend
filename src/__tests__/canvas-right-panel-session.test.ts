import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, waitFor, cleanup, fireEvent } from '@testing-library/svelte';
import { tick } from 'svelte';
import { get, writable } from 'svelte/store';
import { kgRefreshTrigger, nodeClasses, rightPanelState } from '$lib/stores';
import { addNodesToStates } from '$lib/utils';
import {
	beginWorkspaceSwitch,
	endWorkspaceSwitch,
	resetSessionState,
	type SessionStates
} from '$lib/session-state';
import { AuthError } from '$lib/errors';
import type { DataspacesState } from '$lib/components/states/dataspace-state.svelte';
import type { Relationship } from '$lib/types';

// Writes from the canvas's right panel answered after a sign-out or a workspace switch
// (FE-05): what follows them belongs to the earlier session or workspace, so nothing more is
// sent, stored or shown. The kg API is mocked; each write answers when the test says so.

const backend = vi.hoisted(() => ({
	createRelationship: vi.fn(),
	deleteRelationship: vi.fn(),
	deleteNode: vi.fn(),
	addPropertyToAssetNode: vi.fn(),
	createAbstractNode: vi.fn(),
	createAbstractPropertyNode: vi.fn(),
	createSINDITKGNode: vi.fn(),
	createDatabasePropertyNode: vi.fn(),
	createStreamingPropertyNode: vi.fn(),
	createTimeseriesPropertyNode: vi.fn(),
	createS3PropertyNode: vi.fn(),
	createPropertyCollectionNode: vi.fn(),
	updateNode: vi.fn(),
	getNode: vi.fn()
}));
vi.mock('$apis/sindit-backend/kg', () => backend);
vi.mock('$apis/sindit-backend/workspace', () => ({
	getWorkspace: vi.fn(async () => ({ uri: 'http://ws#' }))
}));
vi.mock('$apis/sindit-backend/metamodel', () => ({
	getAllDataTypes: vi.fn(async () => []),
	getAllUnits: vi.fn(async () => []),
	searchUnits: vi.fn(async () => [])
}));

import RightPanelHarness from './harness/RightPanelHarness.svelte';

type States = Omit<SessionStates, 'dataspacesState'>;
let states!: States;
let container: HTMLElement;

const BASE = process.env.PUBLIC_SINDIT_BACKEND_API_BASE_URI ?? 'http://';
const uri = (id: string) => `${BASE}${id}`;

const pump = {
	uri: uri('ws/pump'),
	class_uri: nodeClasses.AbstractAsset,
	label: 'Pump',
	assetProperties: []
};
const speed = {
	uri: uri('ws/speed'),
	class_uri: nodeClasses.AbstractAssetProperty,
	label: 'speed',
	propertyName: 'Speed',
	propertyValue: 42
};
const original = {
	id: 'rel-1',
	nodeType: 'ConsistOfRelationship',
	relationshipType: 'consistsOf',
	relationshipDescription: 'Shaft',
	relationshipSource: { uri: uri('ws/pump') },
	relationshipTarget: { uri: uri('ws/speed') }
} as Relationship;

/** A write the test answers. */
function pending() {
	let answer!: () => void;
	const promise = new Promise<object>((resolve) => (answer = () => resolve({})));
	return { promise, answer };
}

/** Opens the original relationship for editing and saves a new description. */
async function editRelationship(description: string) {
	rightPanelState.set({ type: 'relationship', mode: 'update', data: original });
	await waitFor(() => expect(field('rp-rel-desc')).not.toBeNull());
	field('rp-rel-desc').value = description;
	await fireEvent.input(field('rp-rel-desc'));
	await fireEvent.click(button('Save Changes'));
}

/** Ends the session scope as the layout (sign-out) or the workspaces page (switch) does. */
function endScope(end: 'sign-out' | 'workspace') {
	const dataspacesState = { dataspaces: writable([]) } as unknown as DataspacesState;
	resetSessionState({ ...states, dataspacesState }, end);
}

const field = <T extends HTMLElement = HTMLInputElement>(id: string) =>
	container.querySelector<T>(`#${id}`)!;
const button = (text: string) =>
	Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.trim() === text)!;
const toastTitles = () => get(states.toastState.toasts).map((t) => t.title);
const settle = () => new Promise((r) => setTimeout(r, 10));

beforeEach(async () => {
	for (const fn of Object.values(backend)) fn.mockReset().mockResolvedValue({});
	rightPanelState.set({ type: null, mode: 'create' });
	kgRefreshTrigger.set(0);
	({ container } = render(RightPanelHarness, { props: { onStates: (s) => (states = s) } }));
	await addNodesToStates(
		[pump, speed],
		states.nodesState,
		states.propertiesState,
		states.connectionsState
	);
	states.linksState.setRelationships([original]);
});

afterEach(() => {
	cleanup();
	rightPanelState.set({ type: null, mode: 'create' });
	kgRefreshTrigger.set(0);
});

describe('right panel writes answered in a later session scope (FE-05)', () => {
	it('does not delete the original relationship after a workspace switch', async () => {
		const create = pending();
		backend.createRelationship.mockReturnValueOnce(create.promise);
		rightPanelState.set({ type: 'relationship', mode: 'update', data: original });
		await waitFor(() => expect(field('rp-rel-desc')).not.toBeNull());
		field('rp-rel-desc').value = 'Drive shaft';
		await fireEvent.input(field('rp-rel-desc'));
		await fireEvent.click(button('Save Changes'));
		await waitFor(() => expect(backend.createRelationship).toHaveBeenCalledTimes(1));

		// The backend's active workspace changes before the create answers: the same URI may
		// name a relationship of the new workspace
		endScope('workspace');
		states.linksState.setRelationships([original]);
		create.answer();
		await settle();

		expect(backend.deleteRelationship).not.toHaveBeenCalled();
		expect(get(states.linksState.relationships)).toEqual([original]);
		expect(get(kgRefreshTrigger)).toBe(0);
		expect(toastTitles()).toEqual([]);
	});

	it('links, stores and shows nothing of an asset created before a sign-out', async () => {
		const create = pending();
		backend.createAbstractNode.mockReturnValueOnce(create.promise);
		rightPanelState.set({ type: 'node', mode: 'create' });
		await waitFor(() => expect(field('rp-asset-label')).not.toBeNull());
		const speedItem = Array.from(container.querySelectorAll('.prop-list-item')).find(
			(el) => el.querySelector('.prop-list-name')?.textContent === 'Speed'
		)!;
		await fireEvent.click(speedItem.querySelector('input[type="checkbox"]')!);
		field('rp-asset-label').value = 'Motor';
		await fireEvent.input(field('rp-asset-label'));
		await tick();
		await fireEvent.click(button('Create Node'));
		await waitFor(() => expect(backend.createAbstractNode).toHaveBeenCalledTimes(1));

		endScope('sign-out');
		create.answer();
		await settle();

		expect(backend.addPropertyToAssetNode).not.toHaveBeenCalled();
		expect(backend.getNode).not.toHaveBeenCalled();
		expect(states.nodesState.getAllVisualizableNodes()).toEqual([]);
		expect(get(kgRefreshTrigger)).toBe(0);
		expect(toastTitles()).toEqual([]);
	});

	it('leaves a node of the new workspace with the same id in place', async () => {
		const remove = pending();
		backend.deleteNode.mockReturnValueOnce(remove.promise);
		rightPanelState.set({
			type: 'node',
			mode: 'update',
			data: states.nodesState.getNodeById('ws/pump')
		});
		await waitFor(() => expect(field('rp-asset-label').value).toBe('Pump'));
		await fireEvent.click(button('Delete'));
		await waitFor(() => expect(backend.deleteNode).toHaveBeenCalledTimes(1));

		endScope('workspace');
		await addNodesToStates(
			[{ ...pump, label: 'Pump in workspace B' }],
			states.nodesState,
			states.propertiesState,
			states.connectionsState
		);
		remove.answer();
		await settle();

		expect(states.nodesState.getNodeById('ws/pump')).toMatchObject({
			nodeName: 'Pump in workspace B'
		});
		expect(toastTitles()).toEqual([]);
	});

	it('adds no warning when the delete of the original is refused by the 401 that signs out', async () => {
		backend.deleteRelationship.mockImplementation(async () => {
			// The 401 signs the user out before the delete call returns
			endScope('sign-out');
			throw new AuthError('Authentication required. Please sign in.');
		});
		await editRelationship('Drive shaft');

		await waitFor(() => expect(backend.deleteRelationship).toHaveBeenCalledTimes(1));
		await settle();

		expect(toastTitles()).toEqual([]);
		expect(get(states.linksState.relationships)).toEqual([]);
		expect(get(kgRefreshTrigger)).toBe(0);
	});

	it('sends no write while a workspace switch runs', async () => {
		const token = beginWorkspaceSwitch();
		try {
			await editRelationship('Drive shaft');
			await settle();

			expect(backend.createRelationship).not.toHaveBeenCalled();
			expect(toastTitles()).toEqual(['Workspace Switch Running']);
		} finally {
			endWorkspaceSwitch(token);
		}
	});
});
