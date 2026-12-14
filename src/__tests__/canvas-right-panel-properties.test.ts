import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, waitFor, cleanup, fireEvent } from '@testing-library/svelte';
import { tick } from 'svelte';
import { get, type Readable } from 'svelte/store';
import { SIGN_IN_CHANGED_MESSAGE, SignInChangedError } from '$lib/errors';
import { nodeClasses, rightPanelState } from '$lib/stores';
import { addNodesToStates } from '$lib/utils';

// FE-03: the right panel offers loaded database and timeseries properties for linking, as it
// does the other property types. The states are filled by the real loader; the backend is mocked.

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

type LoaderStates = Parameters<typeof addNodesToStates>;

const BASE = process.env.PUBLIC_SINDIT_BACKEND_API_BASE_URI ?? 'http://';
const uri = (id: string) => `${BASE}${id}`;
const classUri = (type: string) => `urn:samm:sindit.sintef.no:1.0.0#${type}`;

// An asset with a database and a timeseries property, as the backend returns them
const loaded = [
	{
		uri: uri('ws/pump'),
		class_uri: nodeClasses.AbstractAsset,
		label: 'Pump',
		assetProperties: [{ uri: uri('ws/db') }, { uri: uri('ws/ts') }]
	},
	{
		uri: uri('ws/db'),
		class_uri: classUri('DatabaseProperty'),
		label: 'db',
		propertyName: 'Temperature',
		query: 'SELECT value FROM readings'
	},
	{
		uri: uri('ws/ts'),
		class_uri: classUri('TimeseriesProperty'),
		label: 'ts',
		propertyName: 'Flow',
		propertyConnection: { uri: uri('ws/influx') }
	}
];

let container: HTMLElement;
let toasts: () => Array<{ title: string; message: string }>;

beforeEach(async () => {
	for (const fn of Object.values(backend)) fn.mockReset().mockResolvedValue({});
	rightPanelState.set({ type: null, mode: 'create' });
	let states!: {
		nodesState: LoaderStates[1];
		propertiesState: LoaderStates[2];
		connectionsState: LoaderStates[3];
		toastState: { toasts: Readable<Array<{ title: string; message: string }>> };
	};
	({ container } = render(RightPanelHarness, { props: { onStates: (s) => (states = s) } }));
	toasts = () => get(states.toastState.toasts);
	await addNodesToStates(
		loaded,
		states.nodesState,
		states.propertiesState,
		states.connectionsState
	);
});

afterEach(() => {
	cleanup();
	rightPanelState.set({ type: null, mode: 'create' });
});

/** The property list items the open form shows, as "name type". */
const listedProperties = () =>
	Array.from(container.querySelectorAll('.prop-list-item'), (el) =>
		[
			el.querySelector('.prop-list-name')?.textContent,
			el.querySelector('.prop-list-type')?.textContent
		].join(' ')
	);
const checkbox = (type: string) =>
	Array.from(container.querySelectorAll('.prop-list-item'))
		.find((el) => el.querySelector('.prop-list-type')?.textContent === type)!
		.querySelector<HTMLInputElement>('input[type="checkbox"]')!;

describe('right panel property choices (FE-03)', () => {
	it('lets a new asset link a loaded database or timeseries property', async () => {
		rightPanelState.set({ type: 'node', mode: 'create' });
		await waitFor(() =>
			expect(listedProperties()).toEqual([
				'Temperature DatabaseProperty',
				'Flow TimeseriesProperty'
			])
		);

		await fireEvent.click(checkbox('DatabaseProperty'));
		await fireEvent.click(checkbox('TimeseriesProperty'));
		const label = container.querySelector<HTMLInputElement>('#rp-asset-label')!;
		label.value = 'Pump 2';
		await fireEvent.input(label);
		await tick();
		const create = Array.from(container.querySelectorAll('button')).find(
			(b) => b.textContent?.trim() === 'Create Node'
		)!;
		await fireEvent.click(create);

		await waitFor(() => expect(backend.addPropertyToAssetNode).toHaveBeenCalledTimes(2));
		expect(backend.addPropertyToAssetNode.mock.calls.map((c) => c[1])).toEqual(['ws/db', 'ws/ts']);
	});

	// F11.1: the proxy refused a link for another sign-in than the tab's
	it('stops linking at a refused link, says so once and reads nothing', async () => {
		backend.addPropertyToAssetNode.mockRejectedValue(
			new SignInChangedError('/api/proxy?endpoint=kg/asset_property')
		);
		rightPanelState.set({ type: 'node', mode: 'create' });
		await waitFor(() => expect(listedProperties()).toHaveLength(2));
		await fireEvent.click(checkbox('DatabaseProperty'));
		await fireEvent.click(checkbox('TimeseriesProperty'));
		const label = container.querySelector<HTMLInputElement>('#rp-asset-label')!;
		label.value = 'Pump 2';
		await fireEvent.input(label);
		await tick();
		const create = Array.from(container.querySelectorAll('button')).find(
			(b) => b.textContent?.trim() === 'Create Node'
		)!;
		await fireEvent.click(create);

		await waitFor(() => expect(toasts()).toHaveLength(1));
		expect(toasts()[0]).toMatchObject({
			title: 'Properties Not Linked',
			message: `Asset "Pump 2" was created, but linking its properties stopped: ${SIGN_IN_CHANGED_MESSAGE}`
		});
		expect(backend.addPropertyToAssetNode).toHaveBeenCalledTimes(1);
		expect(backend.getNode).not.toHaveBeenCalled();
	});

	it('offers them to a property collection', async () => {
		rightPanelState.set({ type: 'node', mode: 'create' });
		await waitFor(() => expect(container.querySelector('#rp-node-type')).not.toBeNull());
		const type = container.querySelector<HTMLSelectElement>('#rp-node-type')!;
		type.value = 'PropertyCollection';
		await fireEvent.change(type);

		await waitFor(() =>
			expect(listedProperties()).toEqual([
				'Temperature DatabaseProperty',
				'Flow TimeseriesProperty'
			])
		);
		await fireEvent.click(checkbox('DatabaseProperty'));
		expect(checkbox('DatabaseProperty').checked).toBe(true);
	});
});
