import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, waitFor, cleanup, fireEvent } from '@testing-library/svelte';
import { get } from 'svelte/store';
import { nodeClasses, rightPanelState } from '$lib/stores';
import { addNodesToStates } from '$lib/utils';
import { nodeTooltipRows, type TooltipNodeData } from '$lib/utils/canvas-tooltip';

// The canvas edit form (FE-18, FE-19, FE-24, FE-48): the backend's update (POST /kg/node)
// changes only the keys it is sent and clears a key sent as null. The right panel runs with
// states filled by the real loader; the backend is mocked.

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

const pump = {
	uri: uri('ws/pump'),
	class_uri: nodeClasses.AbstractAsset,
	label: 'Pump',
	assetDescription: 'Main pump',
	assetType: 'Centrifugal',
	assetProperties: [{ uri: uri('ws/speed') }]
};
const speed = {
	uri: uri('ws/speed'),
	class_uri: nodeClasses.AbstractAssetProperty,
	label: 'speed',
	propertyName: 'Speed',
	propertyDescription: 'Shaft speed',
	propertyValue: 42,
	propertySemanticID: { uri: 'urn:example:speed' }
};
const settings = {
	uri: uri('ws/settings'),
	class_uri: nodeClasses.AbstractAssetProperty,
	label: 'settings',
	propertyName: 'Settings',
	propertyValue: { mode: 'auto', limit: 3 }
};
const running = {
	uri: uri('ws/running'),
	class_uri: nodeClasses.AbstractAssetProperty,
	label: 'running',
	propertyName: 'Running',
	propertyValue: true,
	propertyConnection: { uri: uri('ws/mqtt') }
};
const flow = {
	uri: uri('ws/flow'),
	class_uri: nodeClasses.TimeseriesProperty,
	label: 'flow',
	propertyName: 'Flow',
	propertyConnection: { uri: uri('ws/influx') },
	timeseriesIdentifiers: { org: 'factory', bucket: 'plant', field: 'flow' },
	timeseriesTags: { site: 'north' }
};
// A timeseries property whose identifiers name no organisation
const volume = {
	uri: uri('ws/volume'),
	class_uri: nodeClasses.TimeseriesProperty,
	label: 'volume',
	propertyName: 'Volume',
	timeseriesIdentifiers: { bucket: 'plant', field: 'volume' }
};
// A timeseries property stored with a blank organisation
const mass = {
	uri: uri('ws/mass'),
	class_uri: nodeClasses.TimeseriesProperty,
	label: 'mass',
	propertyName: 'Mass',
	timeseriesIdentifiers: { bucket: 'plant', org: ' ' }
};
// A streaming property saved without a connection
const level = {
	uri: uri('ws/level'),
	class_uri: nodeClasses.StreamingProperty,
	label: 'level',
	propertyName: 'Level',
	streamingTopic: 'tank/level',
	streamingPath: 'value'
};

// A property saved with a unit and a data type (FE-28)
const pressure = {
	uri: uri('ws/pressure'),
	class_uri: nodeClasses.AbstractAssetProperty,
	label: 'pressure',
	propertyName: 'Pressure',
	propertyValue: 2,
	propertyUnit: { uri: 'urn:example:unit:bar' },
	propertyDataType: { uri: 'urn:example:type:float' }
};
// The same, with the unit and data type stored as plain string literals (F10.4)
const torque = {
	uri: uri('ws/torque'),
	class_uri: nodeClasses.AbstractAssetProperty,
	label: 'torque',
	propertyName: 'Torque',
	propertyValue: 7,
	propertyUnit: 'urn:example:unit:nm',
	propertyDataType: 'urn:example:type:double'
};

let container: HTMLElement;
let states!: {
	nodesState: LoaderStates[1];
	propertiesState: LoaderStates[2];
	connectionsState: LoaderStates[3];
};

beforeEach(async () => {
	for (const fn of Object.values(backend)) fn.mockReset().mockResolvedValue({});
	rightPanelState.set({ type: null, mode: 'create' });
	({ container } = render(RightPanelHarness, { props: { onStates: (s) => (states = s) } }));
	await addNodesToStates(
		[pump, speed, settings, running, flow, volume, mass, level, pressure, torque],
		states.nodesState,
		states.propertiesState,
		states.connectionsState
	);
	// Connections are known by their full URI, as both loaders store them (FE-29)
	states.connectionsState.addConnectionNode(
		uri('ws/influx'),
		'Influx',
		'',
		'h',
		8086,
		'InfluxDB',
		false
	);
	states.connectionsState.addConnectionNode(uri('ws/mqtt'), 'Broker', '', 'h', 1883, 'MQTT', false);
});

afterEach(() => {
	cleanup();
	rightPanelState.set({ type: null, mode: 'create' });
});

const field = <T extends HTMLElement = HTMLInputElement>(id: string) =>
	container.querySelector<T>(`#${id}`)!;

/** Opens the edit form for a stored node, as a click on the canvas does. */
async function edit(id: string) {
	const node = states.nodesState.getNodeById(id);
	expect(node).toBeDefined();
	rightPanelState.set({ type: 'node', mode: 'update', data: node });
	await waitFor(() => expect(field('rp-uri')).not.toBeNull());
}

async function type(id: string, value: string) {
	const input = field(id);
	input.value = value;
	await fireEvent.input(input);
}

async function clickSave() {
	const button = Array.from(container.querySelectorAll('button')).find(
		(b) => b.textContent?.trim() === 'Save Changes'
	)!;
	await fireEvent.click(button);
	return button;
}

async function save() {
	await clickSave();
	await waitFor(() => expect(backend.updateNode).toHaveBeenCalledTimes(1));
	return backend.updateNode.mock.calls[0][0] as Record<string, unknown>;
}

describe('edit form payload (FE-18, FE-19)', () => {
	it('sends null for a cleared optional field and leaves untouched fields out', async () => {
		await edit('ws/pump');
		expect(field('rp-asset-desc').value).toBe('Main pump');
		await type('rp-asset-desc', '');

		const payload = await save();
		// Linked properties unchanged: not sent, so a link added elsewhere meanwhile stays
		expect(payload).toEqual({ uri: 'ws/pump', assetDescription: null });
		// JSON drops undefined; null must reach the backend
		expect(JSON.parse(JSON.stringify(payload))).toHaveProperty('assetDescription', null);
	});

	it('sends the linked properties only when their members changed', async () => {
		await edit('ws/pump');
		const box = Array.from(container.querySelectorAll('.prop-list-item'))
			.find((el) => el.querySelector('.prop-list-name')?.textContent === 'Settings')!
			.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
		await fireEvent.click(box);

		const payload = await save();
		expect(payload).toEqual({
			uri: 'ws/pump',
			assetProperties: [{ uri: uri('ws/speed') }, { uri: uri('ws/settings') }]
		});
	});

	it('clears the connection of a timeseries property with null', async () => {
		await edit('ws/flow');
		const conn = field<HTMLSelectElement>('rp-prop-conn');
		conn.value = '';
		await fireEvent.change(conn);

		const payload = await save();
		expect(payload).toEqual({ uri: 'ws/flow', propertyConnection: null });
	});

	it('saves a streaming property that has no connection', async () => {
		await edit('ws/level');
		await type('rp-prop-desc', 'Tank level');

		const payload = await save();
		expect(payload).toEqual({ uri: 'ws/level', propertyDescription: 'Tank level' });
	});

	it('clears a streaming path with null, and a changed path is sent (F8.4)', async () => {
		await edit('ws/level');
		expect(field('rp-stream-path').value).toBe('value');
		await type('rp-stream-path', '');

		const payload = await save();
		// The backend removes a key sent as null; an empty text would be refused (422)
		expect(payload).toEqual({ uri: 'ws/level', streamingPath: null });

		backend.updateNode.mockClear();
		await edit('ws/level');
		await type('rp-stream-path', 'level/cm');
		expect(await save()).toEqual({ uri: 'ws/level', streamingPath: 'level/cm' });
	});

	it('edits the organisation as org in the identifiers (F8.8)', async () => {
		await edit('ws/flow');
		expect(field('rp-ts-org').value).toBe('factory');
		await type('rp-ts-org', 'plant-org');
		expect(await save()).toEqual({
			uri: 'ws/flow',
			timeseriesIdentifiers: { bucket: 'plant', field: 'flow', org: 'plant-org' }
		});

		backend.updateNode.mockClear();
		await edit('ws/flow');
		await type('rp-ts-org', '');
		expect(await save()).toEqual({
			uri: 'ws/flow',
			timeseriesIdentifiers: { bucket: 'plant', field: 'flow' }
		});
	});

	it('does not send identifiers whose organisation is typed again as it was (F8.8)', async () => {
		await edit('ws/flow');
		await type('rp-ts-org', '');
		await type('rp-ts-org', 'factory');
		await type('rp-prop-desc', 'Flow rate');
		expect(await save()).toEqual({ uri: 'ws/flow', propertyDescription: 'Flow rate' });
	});

	it('leaves a blank org typed in the identifiers JSON out (F8.8)', async () => {
		await edit('ws/flow');
		await type('rp-ts-identifiers', '{"bucket": "plant", "field": "flow", "org": "  "}');
		expect(field('rp-ts-org').value).toBe('  ');
		expect(await save()).toEqual({
			uri: 'ws/flow',
			timeseriesIdentifiers: { bucket: 'plant', field: 'flow' }
		});
	});

	it('does not send identifiers that only gain a blank org (F8.8)', async () => {
		await edit('ws/volume');
		expect(field('rp-ts-org').value).toBe('');
		await type('rp-ts-identifiers', '{"bucket": "plant", "field": "volume", "org": " "}');
		await type('rp-prop-desc', 'Tank volume');
		expect(await save()).toEqual({ uri: 'ws/volume', propertyDescription: 'Tank volume' });
	});

	it('removes a stored blank org, and keeps it out of an untouched save (F8.8)', async () => {
		await edit('ws/mass');
		await type('rp-prop-desc', 'Tank mass');
		expect(await save()).toEqual({ uri: 'ws/mass', propertyDescription: 'Tank mass' });

		backend.updateNode.mockClear();
		await edit('ws/mass');
		await type('rp-ts-identifiers', '{"bucket": "plant"}');
		expect(await save()).toEqual({ uri: 'ws/mass', timeseriesIdentifiers: { bucket: 'plant' } });
	});

	it('cannot edit the organisation while the identifiers are invalid JSON (F8.8)', async () => {
		await edit('ws/flow');
		await type('rp-ts-identifiers', '{bucket:');
		expect(field('rp-ts-org').disabled).toBe(true);
		// It shows no organisation rather than an earlier one
		expect(field('rp-ts-org').value).toBe('');
		await type('rp-ts-identifiers', '{"bucket": "plant", "field": "flow", "org": "lab"}');
		expect(field('rp-ts-org').disabled).toBe(false);
		expect(field('rp-ts-org').value).toBe('lab');
	});

	it('sends null for timeseries tags erased after an invalid entry', async () => {
		await edit('ws/flow');
		const tags = field<HTMLTextAreaElement>('rp-ts-tags');
		tags.value = '{site:';
		await fireEvent.input(tags);
		await clickSave();
		await waitFor(() => expect(container.querySelector('.error-hint')).not.toBeNull());
		expect(backend.updateNode).not.toHaveBeenCalled();

		tags.value = '';
		await fireEvent.input(tags);
		const payload = await save();
		expect(payload).toEqual({ uri: 'ws/flow', timeseriesTags: null });
	});

	it('sends null for a cleared connection', async () => {
		await edit('ws/running');
		const conn = field<HTMLSelectElement>('rp-prop-conn');
		expect(conn.value).toBe(uri('ws/mqtt'));
		conn.value = '';
		await fireEvent.change(conn);

		const payload = await save();
		expect(payload).toEqual({ uri: 'ws/running', propertyConnection: null });
	});

	it('clears a property value and a semantic id with null', async () => {
		await edit('ws/speed');
		await type('rp-prop-val', '');
		await type('rp-prop-semantic', '  ');

		const payload = await save();
		expect(payload).toEqual({
			uri: 'ws/speed',
			propertyValue: null,
			propertySemanticID: null
		});
	});

	it('keeps an untouched number a number when another field is edited', async () => {
		await edit('ws/speed');
		expect(field('rp-prop-val').value).toBe('42');
		await type('rp-prop-desc', 'Shaft speed in rpm');

		const payload = await save();
		expect(payload).toEqual({ uri: 'ws/speed', propertyDescription: 'Shaft speed in rpm' });
	});

	it('sends an edited number, boolean or record in its stored type', async () => {
		await edit('ws/speed');
		await type('rp-prop-val', '43.5');
		expect((await save()).propertyValue).toBe(43.5);

		backend.updateNode.mockClear();
		await edit('ws/running');
		expect(field('rp-prop-val').value).toBe('true');
		await type('rp-prop-val', 'false');
		expect((await save()).propertyValue).toBe(false);

		backend.updateNode.mockClear();
		await edit('ws/settings');
		expect(field('rp-prop-val').value).toBe('{"mode":"auto","limit":3}');
		await type('rp-prop-val', '{"mode":"manual","limit":3}');
		expect((await save()).propertyValue).toEqual({ mode: 'manual', limit: 3 });
	});

	it('does not send a record field as "[object Object]" when the name is edited', async () => {
		await edit('ws/settings');
		expect(field('rp-prop-val').value).not.toContain('[object Object]');
		await type('rp-prop-name', 'Pump settings');

		const payload = await save();
		expect(payload).toEqual({
			uri: 'ws/settings',
			label: 'Pump settings',
			propertyName: 'Pump settings'
		});
	});

	it('rejects invalid JSON for a record value without sending anything', async () => {
		await edit('ws/settings');
		await type('rp-prop-val', '{mode: manual');
		const button = Array.from(container.querySelectorAll('button')).find(
			(b) => b.textContent?.trim() === 'Save Changes'
		)!;
		await fireEvent.click(button);
		await waitFor(() => expect(button.disabled).toBe(false));
		expect(backend.updateNode).not.toHaveBeenCalled();
	});

	it('rejects valid JSON of another shape for a record value', async () => {
		await edit('ws/settings');
		for (const text of ['42', 'null', '[1]']) {
			await type('rp-prop-val', text);
			const button = await clickSave();
			await waitFor(() => expect(button.disabled).toBe(false));
		}
		expect(backend.updateNode).not.toHaveBeenCalled();
	});
});

describe('edit form unit and data type (FE-28)', () => {
	it('shows the saved unit and data type when the form opens', async () => {
		await edit('ws/pressure');
		await waitFor(() => expect(field('rp-prop-unit').value).toBe('urn:example:unit:bar'));
		expect(field('rp-prop-datatype').value).toBe('urn:example:type:float');
	});

	// F10.4: the backend takes them as a plain string literal as well as { uri }
	it('shows a unit and data type stored as plain strings', async () => {
		await edit('ws/torque');
		await waitFor(() => expect(field('rp-prop-unit').value).toBe('urn:example:unit:nm'));
		expect(field('rp-prop-datatype').value).toBe('urn:example:type:double');
	});

	it('keeps plain-string unit and data type when another field is edited', async () => {
		backend.getNode.mockResolvedValue({ ...torque, propertyDescription: 'Shaft torque' });
		await edit('ws/torque');
		await waitFor(() => expect(field('rp-prop-unit').value).toBe('urn:example:unit:nm'));
		await type('rp-prop-desc', 'Shaft torque');

		const payload = await save();
		expect(payload).toEqual({ uri: 'ws/torque', propertyDescription: 'Shaft torque' });
		await waitFor(() =>
			expect(states.nodesState.getNodeById('ws/torque')).toMatchObject({
				description: 'Shaft torque'
			})
		);

		// Opened again from the stored node, the fields still hold them
		rightPanelState.set({ type: null, mode: 'create' });
		await edit('ws/torque');
		await waitFor(() => expect(field('rp-prop-unit').value).toBe('urn:example:unit:nm'));
		expect(field('rp-prop-datatype').value).toBe('urn:example:type:double');
	});

	it('shows plain-string and { uri } unit and data type in the tooltip of the loaded node', () => {
		const rows = (id: string) =>
			nodeTooltipRows({
				id,
				nodeType: 'AbstractAssetProperty',
				originalNode: states.nodesState.getNodeById(id) as unknown as TooltipNodeData
			}).filter((r) => r.label === 'Data Type' || r.label === 'Unit');
		expect(rows('ws/torque')).toEqual([
			{ label: 'Data Type', value: 'urn:example:type:double' },
			{ label: 'Unit', value: 'urn:example:unit:nm' }
		]);
		expect(rows('ws/pressure')).toEqual([
			{ label: 'Data Type', value: 'urn:example:type:float' },
			{ label: 'Unit', value: 'urn:example:unit:bar' }
		]);
	});

	it('sends an edited plain-string unit as { uri }', async () => {
		await edit('ws/torque');
		await waitFor(() => expect(field('rp-prop-unit').value).toBe('urn:example:unit:nm'));
		await type('rp-prop-unit', 'urn:example:unit:knm');

		const payload = await save();
		expect(payload).toEqual({ uri: 'ws/torque', propertyUnit: { uri: 'urn:example:unit:knm' } });
	});
});

describe('edit form type and URI (FE-24)', () => {
	it('disables the type and URI fields in edit mode only', async () => {
		await edit('ws/pump');
		expect(field<HTMLSelectElement>('rp-node-type').disabled).toBe(true);
		expect(field('rp-uri').disabled).toBe(true);

		rightPanelState.set({ type: 'node', mode: 'create' });
		await waitFor(() => expect(field<HTMLSelectElement>('rp-node-type').disabled).toBe(false));
		expect(field('rp-uri').disabled).toBe(false);
	});

	it('offers a timeseries property only connections of its kind', async () => {
		await edit('ws/flow');
		const options = Array.from(field<HTMLSelectElement>('rp-prop-conn').options, (o) => o.value);
		expect(options).toEqual(['', uri('ws/influx')]);
		expect(field<HTMLSelectElement>('rp-node-type').value).toBe('TimeseriesProperty');
	});

	it('keeps a generic property its type when a connection is chosen', async () => {
		await edit('ws/speed');
		const conn = field<HTMLSelectElement>('rp-prop-conn');
		conn.value = uri('ws/mqtt');
		await fireEvent.change(conn);
		expect(field<HTMLSelectElement>('rp-node-type').value).toBe('AbstractAssetProperty');
		expect(field('rp-stream-topic')).toBeNull();

		const payload = await save();
		expect(payload).toEqual({ uri: 'ws/speed', propertyConnection: { uri: uri('ws/mqtt') } });
	});
});

describe('nodes store after an edit (FE-48)', () => {
	it('stores the node as the loader builds it, keeping its place and pin', async () => {
		states.nodesState.updateNodePosition('ws/pump', { x: 10, y: 20, fx: 10, fy: 20 });
		backend.getNode.mockResolvedValue({ ...pump, label: 'Pump 2', assetDescription: 'Spare' });
		await edit('ws/pump');
		await type('rp-asset-label', 'Pump 2');
		await save();

		await waitFor(() =>
			expect(states.nodesState.getNodeById('ws/pump')).toMatchObject({ nodeName: 'Pump 2' })
		);
		const stored = states.nodesState.getNodeById('ws/pump') as unknown as Record<string, unknown>;
		expect(stored).toEqual({
			id: 'ws/pump',
			nodeType: 'AbstractAsset',
			nodeName: 'Pump 2',
			description: 'Spare',
			assetType: 'Centrifugal',
			assetProperties: [{ uri: uri('ws/speed') }],
			position: { x: 10, y: 20 },
			fx: 10,
			fy: 20
		});
		expect(stored).not.toHaveProperty('label');
		expect(stored).not.toHaveProperty('assetDescription');
		expect(get(states.nodesState.assets).find((a) => a.id === 'ws/pump')).toBe(stored);
	});

	it('stores a property node with its typed value', async () => {
		backend.getNode.mockResolvedValue({ ...speed, propertyDescription: 'rpm' });
		await edit('ws/speed');
		await type('rp-prop-desc', 'rpm');
		await save();

		await waitFor(() =>
			expect(states.nodesState.getNodeById('ws/speed')).toMatchObject({
				id: 'ws/speed',
				nodeType: 'AbstractAssetProperty',
				propertyName: 'Speed',
				description: 'rpm',
				propertyValue: 42
			})
		);
	});
});

describe('relationship edit value (FE-18)', () => {
	const rel = (relationshipValue: unknown) => ({
		id: 'rel-1',
		nodeType: 'ConsistOfRelationship',
		relationshipType: 'consistsOf',
		relationshipValue,
		relationshipSource: { uri: uri('ws/pump') },
		relationshipTarget: { uri: uri('ws/speed') }
	});

	async function editRelationship(value: unknown, edits: Record<string, string>) {
		rightPanelState.set({ type: 'relationship', mode: 'update', data: rel(value) });
		await waitFor(() => expect(field('rp-rel-desc')).not.toBeNull());
		for (const [id, text] of Object.entries(edits)) await type(id, text);
		return clickSave();
	}

	it('keeps an untouched value exactly as stored', async () => {
		for (const value of [7, ' spaced ', '', { '@value': '5', '@type': 'xsd:int' }]) {
			backend.createRelationship.mockClear();
			await editRelationship(value, { 'rp-rel-desc': 'Shaft' });
			await waitFor(() => expect(backend.createRelationship).toHaveBeenCalledTimes(1));
			expect(backend.createRelationship.mock.calls[0][0]).toMatchObject({
				relationshipDescription: 'Shaft',
				relationshipValue: value
			});
		}
	});

	it('sends an edited value in the stored type', async () => {
		await editRelationship(7, { 'rp-rel-value': '8' });
		await waitFor(() => expect(backend.createRelationship).toHaveBeenCalledTimes(1));
		expect(backend.createRelationship.mock.calls[0][0].relationshipValue).toBe(8);
	});

	it('keeps the relationship when the edited value is not valid for its datatype', async () => {
		const xsd = (name: string, value: string) => ({
			'@value': value,
			'@type': `http://www.w3.org/2001/XMLSchema#${name}`
		});
		const cases: Array<[unknown, string]> = [
			[xsd('int', '5'), 'abc'],
			[xsd('int', '5'), '1e2'],
			[xsd('unsignedByte', '1'), '256'],
			[xsd('boolean', 'true'), 'TRUE']
		];
		for (const [value, text] of cases) {
			const button = await editRelationship(value, { 'rp-rel-value': text });
			await waitFor(() => expect(button.disabled).toBe(false));
		}
		expect(backend.deleteRelationship).not.toHaveBeenCalled();
		expect(backend.createRelationship).not.toHaveBeenCalled();
	});

	it('sends an xsd:long beyond 2^53 exactly', async () => {
		const long = { '@value': 1, '@type': 'http://www.w3.org/2001/XMLSchema#long' };
		await editRelationship(long, { 'rp-rel-value': '9223372036854775807' });
		await waitFor(() => expect(backend.createRelationship).toHaveBeenCalledTimes(1));
		const body = JSON.stringify(backend.createRelationship.mock.calls[0][0]);
		expect(JSON.parse(body).relationshipValue).toEqual({
			...long,
			'@value': '9223372036854775807'
		});
	});

	it('keeps the relationship when the edited value is not a record', async () => {
		const button = await editRelationship({ a: 1 }, { 'rp-rel-value': '[1]' });
		await waitFor(() => expect(button.disabled).toBe(false));
		expect(backend.deleteRelationship).not.toHaveBeenCalled();
		expect(backend.createRelationship).not.toHaveBeenCalled();
	});
});

describe('live values in the open panel (F8.2)', () => {
	/** A new value for a stored node, as the canvas's live values write it. */
	function liveValue(id: string, propertyValue: number, propertyValueTimestamp: string) {
		states.nodesState.visualizableNodes.update((nodes) =>
			nodes.map((n) =>
				n.id === id ? ({ ...n, propertyValue, propertyValueTimestamp } as typeof n) : n
			)
		);
	}

	it('shows a new value in the open panel, and an edit of another field doesn’t send it', async () => {
		await edit('ws/level');
		expect(field('rp-prop-val').value).toBe('');

		liveValue('ws/level', 21.5, '2026-12-10T10:00:00Z');
		await waitFor(() => expect(field('rp-prop-val').value).toBe('21.5'));
		expect(field('rp-prop-ts').value).toBe('2026-12-10T10:00:00Z');

		await type('rp-prop-desc', 'Tank level');
		const payload = await save();
		expect(payload).toEqual({ uri: 'ws/level', propertyDescription: 'Tank level' });
	});

	it('keeps the user’s edit of the value when a new one arrives', async () => {
		await edit('ws/level');
		await type('rp-prop-val', '7');

		liveValue('ws/level', 21.5, '2026-12-10T10:00:00Z');
		await waitFor(() => expect(field('rp-prop-ts').value).toBe('2026-12-10T10:00:00Z'));

		expect(field('rp-prop-val').value).toBe('7');
		const payload = await save();
		expect(payload).toMatchObject({ uri: 'ws/level', propertyValue: '7' });
		expect(payload).not.toHaveProperty('propertyValueTimestamp');
	});
});

describe("Edit Node's actions (F19.1)", () => {
	// At 360 × 800 the form is taller than the panel; actions at the end of its scrolling body
	// were below the visible part of it
	const actions = () =>
		Array.from(container.querySelectorAll('button')).filter((b) =>
			['Cancel', 'Delete', 'Save Changes'].includes(b.textContent?.trim() ?? '')
		);

	it('lie in a footer of the panel, outside its scrolling body', async () => {
		await edit('ws/pump');

		expect(actions()).toHaveLength(3);
		for (const button of actions()) {
			expect(button.closest('.panel-body')).toBeNull();
			expect(button.closest('.panel-footer')?.parentElement).toBe(
				container.querySelector('.right-panel')
			);
		}
	});

	it('lie in the footer for a relationship too', async () => {
		rightPanelState.set({
			type: 'relationship',
			mode: 'update',
			data: {
				id: 'rel-1',
				nodeType: 'ConsistOfRelationship',
				relationshipType: 'consistsOf',
				relationshipValue: 7,
				relationshipSource: { uri: uri('ws/pump') },
				relationshipTarget: { uri: uri('ws/speed') }
			}
		} as never);
		await waitFor(() => expect(field('rp-rel-desc')).not.toBeNull());

		expect(actions()).toHaveLength(3);
		for (const button of actions()) expect(button.closest('.panel-footer')).not.toBeNull();
	});
});
