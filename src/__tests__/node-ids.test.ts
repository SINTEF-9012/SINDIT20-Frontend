import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, waitFor, cleanup } from '@testing-library/svelte';
import { nodeClasses, rightPanelState } from '$lib/stores';
import { addNodesToStates } from '$lib/utils';
import { getBackendUri, getNodeIdFromBackendUri } from '$lib/utils/uri';
import { toVisualizableNode } from '$lib/utils/node-processor';

// Node ids on the canvas and URIs in the backend (FE-15, FE-29): every backend URI has a node id
// that gives the URI back, whatever the configured base URI, and connections have one id
// whichever loader read them. The backend is mocked.

const backend = vi.hoisted(() => ({
	getAllNodesByClass: vi.fn(),
	createConnectionNode: vi.fn(),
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
// The public environment, owned by this file: each suite sets the base URI it runs with
const env = vi.hoisted(() => ({
	PUBLIC_SINDIT_BACKEND_API: 'http://backend.test',
	PUBLIC_SINDIT_BACKEND_API_BASE_URI: undefined as string | undefined
}));
vi.mock('$env/dynamic/public', () => ({ env }));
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

const BASES = ['http://', 'http://sindit.sintef.no/ws#', 'https://sindit.example.org/kg/'];

function useBase(base: string | undefined) {
	env.PUBLIC_SINDIT_BACKEND_API_BASE_URI = base;
}

afterEach(() => useBase(undefined));

describe.each(BASES)('node ids with base URI %s (FE-15)', (base) => {
	beforeEach(() => useBase(base));

	it.each([
		['the base namespace', `${base}pump`],
		['https', 'https://w3id.org/sindit/pump'],
		['urn', 'urn:sindit:pump:1'],
		['a foreign http namespace', 'http://sindit.sintef.no/2.0#humidity'],
		['a foreign http namespace with a port', 'http://localhost:8000/kg/pump'],
		['another scheme', 'tag:sintef.no,2026:pump'],
		['the base followed by a URI', `${base}urn:sindit:pump`],
		['the base itself', base]
	])('gives a %s URI back unchanged', (_, uri) => {
		const id = getNodeIdFromBackendUri(uri);
		expect(getBackendUri(id)).toBe(uri);
		// The id is the canonical one: converting again changes nothing
		expect(getNodeIdFromBackendUri(getBackendUri(id))).toBe(id);
	});

	it('keeps short ids for nodes in the base namespace', () => {
		expect(getNodeIdFromBackendUri(`${base}ws/pump`)).toBe('ws/pump');
		expect(getBackendUri('ws/pump')).toBe(`${base}ws/pump`);
	});

	it('loads https and urn nodes and links them by their full URI', () => {
		const asset = {
			uri: 'https://w3id.org/sindit/pump',
			class_uri: nodeClasses.AbstractAsset,
			label: 'Pump',
			assetProperties: [{ uri: 'urn:sindit:speed' }]
		};
		const property = {
			uri: 'urn:sindit:speed',
			class_uri: nodeClasses.AbstractAssetProperty,
			label: 'speed',
			propertyName: 'Speed'
		};
		expect(toVisualizableNode(asset)?.id).toBe(asset.uri);
		expect(toVisualizableNode(property)?.id).toBe(property.uri);
	});
});

describe('loaders and the edit panel', () => {
	const BASE = 'http://sindit.example.org/kg#';
	const uri = (id: string) => `${BASE}${id}`;

	const broker = {
		uri: uri('ws/mqtt'),
		class_uri: nodeClasses.Connection,
		label: 'Broker',
		host: 'h',
		port: 1883,
		type: 'MQTT'
	};
	const running = {
		uri: uri('ws/running'),
		class_uri: nodeClasses.AbstractAssetProperty,
		label: 'running',
		propertyName: 'Running',
		propertyConnection: { uri: broker.uri }
	};
	const pump = {
		uri: 'https://w3id.org/sindit/pump',
		class_uri: nodeClasses.AbstractAsset,
		label: 'Pump',
		assetProperties: [{ uri: running.uri }]
	};
	const gauge = {
		uri: 'urn:sindit:gauge',
		class_uri: nodeClasses.AbstractAsset,
		label: 'Gauge'
	};
	const monitors = {
		id: 'rel-1',
		uri: uri('rel-1'),
		relationshipType: 'monitors',
		relationshipSource: { uri: gauge.uri },
		relationshipTarget: { uri: pump.uri }
	};

	let container: HTMLElement;
	let states!: {
		nodesState: LoaderStates[1];
		propertiesState: LoaderStates[2];
		connectionsState: LoaderStates[3];
	};

	beforeEach(async () => {
		useBase(BASE);
		for (const fn of Object.values(backend)) fn.mockReset().mockResolvedValue({});
		backend.getAllNodesByClass.mockResolvedValue([broker]);
		rightPanelState.set({ type: null, mode: 'create' });
		({ container } = render(RightPanelHarness, { props: { onStates: (s) => (states = s) } }));
		await addNodesToStates(
			[broker, running, pump, gauge],
			states.nodesState,
			states.propertiesState,
			states.connectionsState
		);
	});

	afterEach(() => {
		cleanup();
		rightPanelState.set({ type: null, mode: 'create' });
	});

	async function connectionShownFor(id: string) {
		rightPanelState.set({ type: 'node', mode: 'update', data: states.nodesState.getNodeById(id) });
		await waitFor(() => expect(container.querySelector('#rp-prop-conn')).not.toBeNull());
		const select = container.querySelector<HTMLSelectElement>('#rp-prop-conn')!;
		return { value: select.value, label: select.selectedOptions[0]?.textContent?.trim() };
	}

	it('gives a connection the same id in both loaders (FE-29)', async () => {
		const fromCanvas = states.connectionsState.getAllConnectionNodes().map((c) => c.id);
		await states.connectionsState.updateConnectionsFromBackend();
		const fromConnectionsPage = states.connectionsState.getAllConnectionNodes().map((c) => c.id);
		expect(fromCanvas).toEqual([broker.uri]);
		expect(fromConnectionsPage).toEqual(fromCanvas);
	});

	it('preselects the current connection after the connections page loaded them (FE-29)', async () => {
		await states.connectionsState.updateConnectionsFromBackend();
		expect(await connectionShownFor(getNodeIdFromBackendUri(running.uri))).toEqual({
			value: broker.uri,
			label: 'Broker (MQTT)'
		});
	});

	it('preselects the current connection after the canvas loaded them', async () => {
		expect(await connectionShownFor(getNodeIdFromBackendUri(running.uri))).toEqual({
			value: broker.uri,
			label: 'Broker (MQTT)'
		});
	});

	it('stores and sends a connection created under a short id by its full URI (FE-29)', async () => {
		states.connectionsState.deleteAllConnections();
		const created = await states.connectionsState.createConnectionNode(
			'Broker',
			'',
			'h',
			1883,
			'MQTT',
			getNodeIdFromBackendUri(broker.uri)
		);
		expect(created.id).toBe(broker.uri);
		expect(backend.createConnectionNode.mock.calls[0][0]).toBe(broker.uri);
		expect(states.connectionsState.getAllConnectionNodes().map((c) => c.id)).toEqual([broker.uri]);
		// Before either loader runs again
		expect(await connectionShownFor(getNodeIdFromBackendUri(running.uri))).toEqual({
			value: broker.uri,
			label: 'Broker (MQTT)'
		});
	});

	it('keeps a loaded connection when a create under the same URI fails', async () => {
		backend.createConnectionNode.mockRejectedValue(new Error('Conflict'));
		await expect(
			states.connectionsState.createConnectionNode(
				'Broker',
				'',
				'h',
				1883,
				'MQTT',
				getNodeIdFromBackendUri(broker.uri)
			)
		).rejects.toThrow('Conflict');
		expect(states.connectionsState.getAllConnectionNodes().map((c) => c.id)).toEqual([broker.uri]);
	});

	it('does not give a property stored under a short id for a reference with another scheme', () => {
		// With the base http://, the short id example.org/p denotes http://example.org/p
		useBase('http://');
		const property = (id: string) =>
			({ id, nodeType: 'AbstractAssetProperty', propertyName: id, description: '' }) as never;
		states.propertiesState.addProperty(property('example.org/p'));
		const found = (ref: string) =>
			states.propertiesState.getProperties([{ uri: ref }]).map((p) => p.id);

		expect(found('http://example.org/p')).toEqual(['example.org/p']);
		expect(found('https://example.org/p')).toEqual([]);
	});

	it('draws relationships and property links between https and urn nodes (FE-15)', () => {
		const links = states.nodesState.generateImplicitLinks([monitors as never]);
		expect(links.map((l) => [l.sourceNodeId, l.targetNodeId])).toEqual([
			[gauge.uri, pump.uri],
			[pump.uri, getNodeIdFromBackendUri(running.uri)]
		]);
	});
});
