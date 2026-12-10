import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, waitFor, cleanup, fireEvent } from '@testing-library/svelte';
import { tick } from 'svelte';
import { get } from 'svelte/store';
import { nodeClasses, rightPanelState } from '$lib/stores';
import { addNodesToStates } from '$lib/utils';
import type { Relationship } from '$lib/types';
import type { setLinksState } from '$lib/components/states/links-state.svelte';
import type { setToastState } from '$lib/components/states/toast-state.svelte';
import { NodeExistsError } from '$apis/sindit-backend/create-only';

// Relationship and property writes from the canvas's right panel (FE-17, FE-21, FE-22), and a
// create under a URI that exists (X-01). The right panel runs with states filled by the real
// loader; the kg API is mocked.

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
type States = {
	nodesState: LoaderStates[1];
	propertiesState: LoaderStates[2];
	connectionsState: LoaderStates[3];
	linksState: ReturnType<typeof setLinksState>;
	toastState: ReturnType<typeof setToastState>;
};

const BASE = process.env.PUBLIC_SINDIT_BACKEND_API_BASE_URI ?? 'http://';
const uri = (id: string) => `${BASE}${id}`;

const pump = {
	uri: uri('ws/pump'),
	class_uri: nodeClasses.AbstractAsset,
	label: 'Pump',
	assetProperties: [{ uri: uri('ws/flow') }]
};
const speed = {
	uri: uri('ws/speed'),
	class_uri: nodeClasses.AbstractAssetProperty,
	label: 'speed',
	propertyName: 'Speed',
	propertyValue: 42
};
const flow = {
	uri: uri('ws/flow'),
	class_uri: nodeClasses.AbstractAssetProperty,
	label: 'flow',
	propertyName: 'Flow',
	propertyValue: 3
};

const original = {
	id: 'rel-1',
	nodeType: 'ConsistOfRelationship',
	relationshipType: 'consistsOf',
	relationshipDescription: 'Shaft',
	relationshipSource: { uri: uri('ws/pump') },
	relationshipTarget: { uri: uri('ws/speed') }
} as Relationship;

let container: HTMLElement;
let states!: States;

beforeEach(async () => {
	for (const fn of Object.values(backend)) fn.mockReset().mockResolvedValue({});
	rightPanelState.set({ type: null, mode: 'create' });
	({ container } = render(RightPanelHarness, { props: { onStates: (s) => (states = s) } }));
	await addNodesToStates(
		[pump, speed, flow],
		states.nodesState,
		states.propertiesState,
		states.connectionsState
	);
	states.connectionsState.addConnectionNode(uri('ws/mqtt'), 'Broker', '', 'h', 1883, 'MQTT', false);
	states.linksState.setRelationships([original]);
});

afterEach(() => {
	cleanup();
	rightPanelState.set({ type: null, mode: 'create' });
});

const field = <T extends HTMLElement = HTMLInputElement>(id: string) =>
	container.querySelector<T>(`#${id}`)!;

async function type(id: string, value: string) {
	const input = field(id);
	input.value = value;
	await fireEvent.input(input);
}

const button = (text: string) =>
	Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.trim() === text)!;

const toasts = () => get(states.toastState.toasts);
const errors = () => toasts().filter((t) => t.logLevel === 'error');
const relationships = () => get(states.linksState.relationships);

describe('relationship edit (FE-17)', () => {
	async function editDescription(text: string) {
		rightPanelState.set({ type: 'relationship', mode: 'update', data: original });
		await waitFor(() => expect(field('rp-rel-desc')).not.toBeNull());
		await type('rp-rel-desc', text);
		await fireEvent.click(button('Save Changes'));
	}

	it('keeps the relationship when creating its replacement fails', async () => {
		backend.createRelationship.mockRejectedValue(new Error('Bad Gateway'));
		await editDescription('Drive shaft');

		await waitFor(() => expect(errors()).toHaveLength(1));
		expect(errors()[0].message).toContain('Bad Gateway');
		expect(backend.deleteRelationship).not.toHaveBeenCalled();
		expect(relationships()).toEqual([original]);
		// The form stays open, so the edit can be saved again
		expect(field('rp-rel-desc').value).toBe('Drive shaft');
	});

	it('creates the replacement before it deletes the relationship', async () => {
		await editDescription('Drive shaft');

		await waitFor(() => expect(backend.deleteRelationship).toHaveBeenCalledWith('rel-1'));
		const created = backend.createRelationship.mock.calls[0][0];
		expect(created).toMatchObject({ relationshipDescription: 'Drive shaft' });
		expect(created.id).not.toBe('rel-1');
		expect(backend.createRelationship.mock.invocationCallOrder[0]).toBeLessThan(
			backend.deleteRelationship.mock.invocationCallOrder[0]
		);
		await waitFor(() => expect(relationships()).toEqual([created]));
		expect(errors()).toEqual([]);
	});

	it('reports a relationship it could not delete and shows both', async () => {
		backend.deleteRelationship.mockRejectedValue(new Error('Bad Gateway'));
		await editDescription('Drive shaft');

		await waitFor(() => expect(errors()).toHaveLength(1));
		expect(errors()[0].message).toMatch(
			/removing the previous relationship could not be confirmed/i
		);
		const created = backend.createRelationship.mock.calls[0][0];
		expect(relationships()).toEqual([original, created]);
	});

	it('reuses the replacement URI when the edit is saved again', async () => {
		// The first create may have been stored although its answer was lost
		backend.createRelationship.mockRejectedValueOnce(new Error('Gateway Timeout'));
		await editDescription('Drive shaft');
		await waitFor(() => expect(errors()).toHaveLength(1));

		await fireEvent.click(button('Save Changes'));
		await waitFor(() => expect(backend.deleteRelationship).toHaveBeenCalledWith('rel-1'));
		const [first, second] = backend.createRelationship.mock.calls.map((c) => c[0]);
		expect(second.id).toBe(first.id);
		expect(relationships()).toEqual([second]);
	});

	it('replaces an earlier replacement shown after a failed delete when saved again', async () => {
		backend.deleteRelationship.mockRejectedValueOnce(new Error('Gateway Timeout'));
		await editDescription('Drive shaft');
		await waitFor(() => expect(errors()).toHaveLength(1));
		const first = backend.createRelationship.mock.calls[0][0];

		await editDescription('Main shaft');
		await waitFor(() => expect(backend.deleteRelationship).toHaveBeenCalledTimes(2));
		const second = backend.createRelationship.mock.calls[1][0];
		expect(second.id).toBe(first.id);
		await waitFor(() => expect(relationships()).toEqual([second]));
	});

	it('uses a new replacement URI after the relationship was deleted by hand', async () => {
		// The first create may have been stored although its answer was lost
		backend.createRelationship.mockRejectedValueOnce(new Error('Gateway Timeout'));
		await editDescription('Drive shaft');
		await waitFor(() => expect(errors()).toHaveLength(1));
		const first = backend.createRelationship.mock.calls[0][0];

		// The user deletes the relationship from the open form instead
		await fireEvent.click(button('Delete'));
		await waitFor(() => expect(backend.deleteRelationship).toHaveBeenCalledWith('rel-1'));
		await waitFor(() => expect(relationships()).toEqual([]));

		// A relationship stored again under that URI is edited later
		states.linksState.setRelationships([original]);
		await editDescription('Main shaft');
		await waitFor(() => expect(backend.createRelationship).toHaveBeenCalledTimes(2));
		expect(backend.createRelationship.mock.calls[1][0].id).not.toBe(first.id);
	});
});

describe('asset creation (FE-21, FE-22)', () => {
	async function createAsset(fields: Record<string, string>, linked: string[] = []) {
		rightPanelState.set({ type: 'node', mode: 'create' });
		await waitFor(() => expect(field('rp-asset-label')).not.toBeNull());
		expect(document.activeElement).toBe(field('rp-asset-label')); // as with autofocus (F6.2)
		for (const name of linked) {
			const item = Array.from(container.querySelectorAll('.prop-list-item')).find(
				(el) => el.querySelector('.prop-list-name')?.textContent === name
			)!;
			await fireEvent.click(item.querySelector('input[type="checkbox"]')!);
		}
		for (const [id, text] of Object.entries(fields)) await type(id, text);
		await tick();
		await fireEvent.click(button('Create Node'));
	}

	it('sends the asset type', async () => {
		await createAsset({ 'rp-asset-label': 'Motor', 'rp-asset-type': ' Centrifugal ' });

		await waitFor(() => expect(backend.createAbstractNode).toHaveBeenCalledTimes(1));
		const [, label, , assetType] = backend.createAbstractNode.mock.calls[0];
		expect(label).toBe('Motor');
		expect(assetType).toBe('Centrifugal');
	});

	it('reports a property it could not link and keeps only the links written', async () => {
		backend.addPropertyToAssetNode.mockImplementation(async (_asset: string, property: string) => {
			if (property === 'ws/speed') throw new Error('Bad Gateway');
			return {};
		});
		await createAsset({ 'rp-asset-label': 'Motor' }, ['Speed', 'Flow']);

		await waitFor(() => expect(errors()).toHaveLength(1));
		expect(errors()[0].message).toContain('Speed');
		expect(errors()[0].message).not.toContain('Flow');
		expect(backend.addPropertyToAssetNode).toHaveBeenCalledTimes(2);
		const motor = states.nodesState
			.getAllVisualizableNodes()
			.find((n) => n.nodeType === 'AbstractAsset' && n.nodeName === 'Motor');
		expect(motor).toMatchObject({ assetProperties: [{ uri: uri('ws/flow') }] });
	});

	it('links the properties to the URI the asset was created under', async () => {
		await createAsset({ 'rp-asset-label': 'Motor' }, ['Speed']);

		await waitFor(() => expect(backend.getNode).toHaveBeenCalledTimes(1));
		const [created] = backend.createAbstractNode.mock.calls[0];
		expect(backend.addPropertyToAssetNode.mock.calls).toEqual([[created, 'ws/speed']]);
		expect(backend.getNode).toHaveBeenCalledWith(created);
	});

	it('writes what was submitted when the panel shows another node meanwhile', async () => {
		let created!: () => void;
		backend.createAbstractNode.mockImplementation(
			() => new Promise<void>((resolve) => (created = resolve))
		);
		await createAsset({ 'rp-asset-label': 'Motor', 'rp-asset-type': 'Electric' }, ['Speed']);
		await waitFor(() => expect(backend.createAbstractNode).toHaveBeenCalledTimes(1));

		// The user opens the pump, linked to Flow, before the create has answered
		const editPump = {
			type: 'node' as const,
			mode: 'update' as const,
			data: states.nodesState.getNodeById('ws/pump')
		};
		rightPanelState.set(editPump);
		await waitFor(() => expect(field('rp-asset-label').value).toBe('Pump'));
		created();

		await waitFor(() => expect(toasts().some((t) => t.title === 'Node Created')).toBe(true));
		expect(backend.addPropertyToAssetNode.mock.calls.map((c) => c[1])).toEqual(['ws/speed']);
		const motor = states.nodesState
			.getAllVisualizableNodes()
			.find((n) => n.nodeType === 'AbstractAsset' && n.nodeName === 'Motor');
		expect(motor).toMatchObject({
			assetType: 'Electric',
			assetProperties: [{ uri: uri('ws/speed') }]
		});
		expect(toasts().find((t) => t.title === 'Node Created')?.message).toContain('"Motor"');
		// The pump's panel stays open
		expect(get(rightPanelState)).toBe(editPump);
	});

	it('a URI that exists is refused: the error names it and the form stays (X-01)', async () => {
		const exists = `A node with this URI already exists: ${uri('ws/motor')}. Choose another name or URI.`;
		backend.createAbstractNode.mockRejectedValue(new NodeExistsError(exists));
		await createAsset({ 'rp-asset-label': 'Motor' }, ['Speed']);

		await waitFor(() => expect(errors()).toHaveLength(1));
		expect(errors()[0].message).toContain(exists);
		expect(toasts().some((t) => t.title === 'Node Created')).toBe(false);
		expect(backend.addPropertyToAssetNode).not.toHaveBeenCalled();
		expect(
			states.nodesState
				.getAllVisualizableNodes()
				.some((n) => n.nodeType === 'AbstractAsset' && n.nodeName === 'Motor')
		).toBe(false);
		// The form stays open with what was entered, to choose another name or URI
		expect(get(rightPanelState)).toMatchObject({ type: 'node', mode: 'create' });
		expect(field('rp-asset-label').value).toBe('Motor');
		expect(button('Create Node').disabled).toBe(false);
	});

	it('links every chosen property without an error when all succeed', async () => {
		await createAsset({ 'rp-asset-label': 'Motor' }, ['Speed', 'Flow']);

		await waitFor(() => expect(backend.addPropertyToAssetNode).toHaveBeenCalledTimes(2));
		await waitFor(() => expect(toasts().some((t) => t.title === 'Node Created')).toBe(true));
		expect(errors()).toEqual([]);
	});
});

describe('generic property creation (FE-21)', () => {
	it('keeps the generic type and sends the chosen connection', async () => {
		rightPanelState.set({ type: 'node', mode: 'create' });
		await waitFor(() => expect(field('rp-node-type')).not.toBeNull());
		const nodeType = field<HTMLSelectElement>('rp-node-type');
		nodeType.focus();
		nodeType.value = 'AbstractAssetProperty';
		await fireEvent.change(nodeType);
		await waitFor(() => expect(field('rp-prop-name')).not.toBeNull());
		// The type selector keeps the focus (e.g. for the next arrow key), F6.2
		expect(document.activeElement).toBe(nodeType);
		await type('rp-prop-name', 'Running');
		const connection = field<HTMLSelectElement>('rp-prop-conn');
		connection.value = uri('ws/mqtt');
		await fireEvent.change(connection);
		await tick();

		expect(field<HTMLSelectElement>('rp-node-type').value).toBe('AbstractAssetProperty');
		expect(field('rp-stream-topic')).toBeNull();
		await fireEvent.click(button('Create Node'));
		await waitFor(() => expect(backend.createAbstractPropertyNode).toHaveBeenCalledTimes(1));
		expect(backend.createAbstractPropertyNode.mock.calls[0][0]).toMatchObject({
			nodeType: 'AbstractAssetProperty',
			propertyName: 'Running',
			propertyConnection: { uri: uri('ws/mqtt') }
		});
		expect(backend.createStreamingPropertyNode).not.toHaveBeenCalled();
	});
});

describe('streaming property creation (F8.4)', () => {
	async function createStreaming(path: string) {
		rightPanelState.set({ type: 'node', mode: 'create' });
		await waitFor(() => expect(field('rp-node-type')).not.toBeNull());
		const nodeType = field<HTMLSelectElement>('rp-node-type');
		nodeType.value = 'StreamingProperty';
		await fireEvent.change(nodeType);
		await waitFor(() => expect(field('rp-stream-path')).not.toBeNull());
		await type('rp-prop-name', 'Temperature');
		const connection = field<HTMLSelectElement>('rp-prop-conn');
		connection.value = uri('ws/mqtt');
		await fireEvent.change(connection);
		await type('rp-stream-topic', 'sensors/temperature');
		await type('rp-stream-path', path);
		await tick();
	}

	it('creates a property without a path, and says when one is needed', async () => {
		await createStreaming('');
		expect(field('rp-stream-path').getAttribute('aria-describedby')).toBe('rp-stream-path-help');
		expect(field('rp-stream-path-help').textContent).toMatch(/JSON messages/);
		const create = button('Create Node');
		expect(create.disabled).toBe(false);

		await fireEvent.click(create);
		await waitFor(() => expect(backend.createStreamingPropertyNode).toHaveBeenCalledTimes(1));
		expect(backend.createStreamingPropertyNode.mock.calls[0][0]).toMatchObject({
			nodeType: 'StreamingProperty',
			streamingTopic: 'sensors/temperature',
			streamingPath: ''
		});
	});

	it('sends a path that is given', async () => {
		await createStreaming(' sensor/value ');
		await fireEvent.click(button('Create Node'));
		await waitFor(() => expect(backend.createStreamingPropertyNode).toHaveBeenCalledTimes(1));
		expect(backend.createStreamingPropertyNode.mock.calls[0][0]).toMatchObject({
			streamingPath: 'sensor/value'
		});
	});
});

describe('timeseries property organisation (F8.8)', () => {
	/** Fills the form, runs `before` while it is open, creates, and returns the identifiers sent. */
	async function createTimeseries(identifiers: string, org?: string, before?: () => void) {
		states.connectionsState.addConnectionNode(
			uri('ws/influx'),
			'Influx',
			'',
			'h',
			8086,
			'InfluxDB',
			false
		);
		rightPanelState.set({ type: 'node', mode: 'create' });
		await waitFor(() => expect(field('rp-node-type')).not.toBeNull());
		const nodeType = field<HTMLSelectElement>('rp-node-type');
		nodeType.value = 'TimeseriesProperty';
		await fireEvent.change(nodeType);
		await waitFor(() => expect(field('rp-ts-org')).not.toBeNull());
		await type('rp-prop-name', 'Flow');
		const connection = field<HTMLSelectElement>('rp-prop-conn');
		connection.value = uri('ws/influx');
		await fireEvent.change(connection);
		await type('rp-ts-identifiers', identifiers);
		if (org !== undefined) await type('rp-ts-org', org);
		await tick();
		before?.();
		await fireEvent.click(button('Create Node'));
		await waitFor(() => expect(backend.createTimeseriesPropertyNode).toHaveBeenCalledTimes(1));
		return backend.createTimeseriesPropertyNode.mock.calls[0][0].timeseriesIdentifiers;
	}

	it('sends a filled organisation as org in the identifiers', async () => {
		// The identifiers JSON shows what is sent
		const shown = () =>
			expect(JSON.parse(field<HTMLTextAreaElement>('rp-ts-identifiers').value)).toHaveProperty(
				'org',
				'factory'
			);
		expect(
			await createTimeseries('{"bucket": "plant", "field": "flow"}', ' factory ', shown)
		).toEqual({ bucket: 'plant', field: 'flow', org: 'factory' });
	});

	it('leaves an empty organisation out', async () => {
		expect(await createTimeseries('{"bucket": "plant", "field": "flow"}', '  ')).toEqual({
			bucket: 'plant',
			field: 'flow'
		});
	});

	it('shows an org typed in the identifiers JSON in the field', async () => {
		const sent = await createTimeseries(
			'{"bucket": "plant", "field": "flow", "org": "lab"}',
			undefined,
			() => expect(field('rp-ts-org').value).toBe('lab')
		);
		expect(sent).toEqual({ bucket: 'plant', field: 'flow', org: 'lab' });
	});

	it('leaves a blank org typed in the identifiers JSON out', async () => {
		expect(await createTimeseries('{"bucket": "plant", "field": "flow", "org": " "}')).toEqual({
			bucket: 'plant',
			field: 'flow'
		});
	});
});
