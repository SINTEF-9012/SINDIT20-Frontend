import { describe, it, expect, vi, beforeAll, beforeEach, afterAll, afterEach } from 'vitest';
import { render, waitFor, cleanup } from '@testing-library/svelte';
import { tick } from 'svelte';
import { get, type Writable } from 'svelte/store';
import type { Property } from '$lib/types';
import {
	canvasDataLoadedForWorkspace,
	kgRefreshTrigger,
	nodeClasses,
	propertyNodeTypes,
	selectedWorkspace
} from '$lib/stores';
import { isVisualizablePropertyType } from '$lib/utils/validators';

// FE-03, FE-23: property nodes loaded from the backend reach the canvas, through the real
// loader; FE-14: so do nodes without a label, shown by their node id (`addNodesToStates` → `processNode` → the states), on the canvas page.
// Child components the graph doesn't need are replaced; the backend is mocked.

vi.mock('../routes/canvas/RightPanel.svelte', async () => import('./harness/Empty.svelte'));
vi.mock('../routes/canvas/ToolboxSidebar.svelte', async () => import('./harness/Empty.svelte'));
vi.mock('svelte-jsoneditor', async () => ({
	JSONEditor: (await import('./harness/Empty.svelte')).default
}));

const backend = vi.hoisted(() => ({
	getAllNodes: vi.fn(),
	getAllRelationships: vi.fn(),
	getNode: vi.fn()
}));
vi.mock('$apis/sindit-backend/kg', () => backend);

import CanvasPageHarness from './harness/CanvasPageHarness.svelte';

// Node URIs as the backend returns them; with `PUBLIC_SINDIT_BACKEND_API_BASE_URI=http://`
// (as in `.env.example`) a node's id is its URI without `http://`.
const BASE = process.env.PUBLIC_SINDIT_BACKEND_API_BASE_URI ?? 'http://';
const uri = (id: string) => `${BASE}${id}`;
const classUri = (type: string) => `urn:samm:sindit.sintef.no:1.0.0#${type}`;

type BackendNode = { uri: string; class_uri: string; label?: string; [key: string]: unknown };

function backendAsset(id: string, propertyIds: string[]): BackendNode {
	return {
		uri: uri(id),
		class_uri: nodeClasses.AbstractAsset,
		label: `Asset ${id}`,
		assetDescription: '',
		assetProperties: propertyIds.map((p) => ({ uri: uri(p) }))
	};
}

function backendProperty(id: string, type: string, fields: Record<string, unknown> = {}) {
	return {
		uri: uri(id),
		class_uri: classUri(type),
		label: `label ${id}`,
		propertyName: `Property ${id}`,
		propertyDescription: `About ${id}`,
		...fields
	} as BackendNode;
}

// A database and a timeseries property, as the backend returns them after they were created
const databaseProperty = backendProperty('ws/db', 'DatabaseProperty', {
	propertyConnection: { uri: uri('ws/postgres') },
	propertySemanticID: { uri: 'https://example.org/temperature' },
	query: 'SELECT value FROM readings'
});
const timeseriesProperty = backendProperty('ws/ts', 'TimeseriesProperty', {
	propertyConnection: { uri: uri('ws/influx') },
	query: 'from(bucket: "b")',
	timeseriesRetrievalMethod: 'query',
	timeseriesTags: { site: 'a' }
});
// Properties saved with "None" as connection: the backend leaves `propertyConnection` out
const s3WithoutConnection = backendProperty('ws/s3', 'S3ObjectProperty', {
	bucket: 'bucket',
	key: 'key'
});
const streamingWithoutConnection = backendProperty('ws/stream', 'StreamingProperty', {
	streamingTopic: 'topic',
	streamingPath: 'path'
});
const databaseWithoutConnection = backendProperty('ws/db2', 'DatabaseProperty', {
	query: 'SELECT 1'
});

type States = {
	nodesState: {
		visualizableNodes: Writable<unknown[]>;
		addVisualizableNode(n: unknown): void;
	};
	propertiesState: {
		properties: Writable<Property[]>;
		getProperties(ids: { uri: string }[]): Property[];
		addProperty(p: Property): void;
	};
	connectionsState: { getAllConnectionNodes(): { id: string; connectionName: string }[] };
};

type Datum = { id: string; name?: string };
const datum = (el: Element) => (el as unknown as { __data__: Datum }).__data__;

let container: HTMLElement;
let states: States;

const drawnNodes = () => Array.from(container.querySelectorAll('svg.d3-force-graph g.node'));
const drawnNodeIds = () =>
	drawnNodes()
		.map((el) => datum(el).id)
		.sort();
const drawnLinkIds = () =>
	Array.from(container.querySelectorAll('svg.d3-force-graph g.link'), (el) => datum(el).id).sort();
const drawnName = (id: string) =>
	drawnNodes()
		.map(datum)
		.find((d) => d.id === id)?.name;
const storedProperty = (id: string) =>
	get(states.propertiesState.properties).find((p) => p.id === uri(id));

// jsdom has no SVG lengths; d3-zoom reads the SVG's width and height when it zooms to fit
const svgLength = { get: () => ({ baseVal: { value: 800 } }), configurable: true };

beforeAll(() => {
	Object.defineProperty(SVGSVGElement.prototype, 'width', svgLength);
	Object.defineProperty(SVGSVGElement.prototype, 'height', svgLength);
});

afterAll(() => {
	delete (SVGSVGElement.prototype as { width?: unknown }).width;
	delete (SVGSVGElement.prototype as { height?: unknown }).height;
});

beforeEach(() => {
	// jsdom has no 2D canvas; the page only uses it for its background
	vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
	localStorage.clear();
	kgRefreshTrigger.set(0);
	canvasDataLoadedForWorkspace.set('');
	selectedWorkspace.set('');
	backend.getAllNodes.mockReset();
	backend.getAllRelationships.mockReset().mockResolvedValue([]);
	// Every property the tests use comes with the node list; nothing is fetched one by one
	backend.getNode.mockReset().mockRejectedValue(new Error('not expected'));
});

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

/** Opens the canvas for a workspace whose backend holds `nodes`. */
async function openCanvas(nodes: BackendNode[]) {
	backend.getAllNodes.mockResolvedValue(nodes);
	selectedWorkspace.set('ws');
	({ container } = render(CanvasPageHarness, {
		props: { onStates: (s: States) => (states = s) }
	}));
	await tick();
}

describe('database and timeseries properties on the canvas (FE-03)', () => {
	const nodes = [backendAsset('ws/pump', ['ws/db', 'ws/ts']), databaseProperty, timeseriesProperty];

	it('draws them, linked to their asset, when the canvas loads', async () => {
		await openCanvas(nodes);

		await waitFor(() => expect(drawnNodeIds()).toEqual(['ws/db', 'ws/pump', 'ws/ts']));
		await waitFor(() =>
			expect(drawnLinkIds()).toEqual([
				'asset-property-ws/pump-ws/db',
				'asset-property-ws/pump-ws/ts'
			])
		);
		expect(drawnName('ws/db')).toBe('Property ws/db');
		expect(drawnName('ws/ts')).toBe('Property ws/ts');
		const db = drawnNodes().find((el) => datum(el).id === 'ws/db')!;
		expect(db.querySelector('.node-circle')?.getAttribute('fill')).not.toBe('#95a5a6'); // not "unknown"
	});

	it('keeps a database property created on the canvas after the reload that follows', async () => {
		await openCanvas([backendAsset('ws/pump', [])]);
		await waitFor(() => expect(drawnNodeIds()).toEqual(['ws/pump']));

		// The right panel adds the new property to the store, saves it and triggers a refresh
		states.nodesState.addVisualizableNode({
			id: 'ws/db',
			nodeType: 'DatabaseProperty',
			propertyName: 'Property ws/db',
			description: '',
			propertyConnection: { uri: 'ws/postgres' },
			query: 'SELECT value FROM readings',
			position: { x: 100, y: 100 }
		});
		await waitFor(() => expect(drawnNodeIds()).toEqual(['ws/db', 'ws/pump']));
		backend.getAllNodes.mockResolvedValue([backendAsset('ws/pump', ['ws/db']), databaseProperty]);
		kgRefreshTrigger.update((n) => n + 1);

		await waitFor(() => expect(drawnLinkIds()).toEqual(['asset-property-ws/pump-ws/db']));
		expect(drawnNodeIds()).toEqual(['ws/db', 'ws/pump']);
	});

	it('still draws them after a reload', async () => {
		await openCanvas(nodes);
		await waitFor(() => expect(drawnNodeIds()).toEqual(['ws/db', 'ws/pump', 'ws/ts']));

		const loads = backend.getAllRelationships.mock.calls.length;
		kgRefreshTrigger.update((n) => n + 1);
		await waitFor(() =>
			expect(backend.getAllRelationships.mock.calls.length).toBeGreaterThan(loads)
		);
		await new Promise((r) => setTimeout(r, 300)); // past the redraw delay

		expect(drawnNodeIds()).toEqual(['ws/db', 'ws/pump', 'ws/ts']);
		expect(drawnLinkIds()).toEqual([
			'asset-property-ws/pump-ws/db',
			'asset-property-ws/pump-ws/ts'
		]);
		const stored = get(states.nodesState.visualizableNodes) as Record<string, unknown>[];
		expect(stored.find((n) => n.id === 'ws/db')).toMatchObject({
			nodeType: 'DatabaseProperty',
			query: 'SELECT value FROM readings',
			propertyConnection: { uri: uri('ws/postgres') }
		});
		expect(stored.find((n) => n.id === 'ws/ts')).toMatchObject({
			nodeType: 'TimeseriesProperty',
			timeseriesRetrievalMethod: 'query'
		});
	});

	it('adds them to the properties state as well', async () => {
		await openCanvas(nodes);
		await waitFor(() => expect(drawnNodeIds()).toEqual(['ws/db', 'ws/pump', 'ws/ts']));

		expect(storedProperty('ws/db')).toMatchObject({
			nodeType: 'DatabaseProperty',
			propertyName: 'Property ws/db',
			description: 'About ws/db',
			propertyConnection: { uri: uri('ws/postgres') },
			propertySemanticID: { uri: 'https://example.org/temperature' },
			query: 'SELECT value FROM readings'
		});
		expect(storedProperty('ws/ts')).toMatchObject({
			nodeType: 'TimeseriesProperty',
			propertyConnection: { uri: uri('ws/influx') },
			timeseriesRetrievalMethod: 'query',
			timeseriesTags: { site: 'a' }
		});
		// The canvas node keeps the semantic ID too
		const stored = get(states.nodesState.visualizableNodes) as Record<string, unknown>[];
		expect(stored.find((n) => n.id === 'ws/db')).toMatchObject({
			propertySemanticID: { uri: 'https://example.org/temperature' }
		});
	});

	it("finds them by the loaded asset's property references", async () => {
		await openCanvas(nodes);
		await waitFor(() => expect(drawnNodeIds()).toEqual(['ws/db', 'ws/pump', 'ws/ts']));

		const stored = get(states.nodesState.visualizableNodes) as {
			id: string;
			assetProperties?: { uri: string }[];
		}[];
		const pump = stored.find((n) => n.id === 'ws/pump')!;
		const found = states.propertiesState.getProperties(pump.assetProperties!);

		expect(found.map((p) => p.nodeType).sort()).toEqual(['DatabaseProperty', 'TimeseriesProperty']);
	});

	it('matches a stored full URI exactly and a short id by the shortened reference', async () => {
		await openCanvas(nodes);
		await waitFor(() => expect(drawnNodeIds()).toEqual(['ws/db', 'ws/pump', 'ws/ts']));
		const other = (id: string) =>
			({ id, nodeType: 'AbstractAssetProperty', propertyName: id, description: '' }) as Property;
		// Two nodes whose URIs differ only in their scheme (whatever the configured base)
		states.propertiesState.addProperty(other('http://example.org/p'));
		states.propertiesState.addProperty(other('https://example.org/p'));
		// A property stored under a short id, as properties created in the app are
		states.propertiesState.addProperty(other('ws/local'));

		const found = states.propertiesState.getProperties([
			{ uri: uri('ws/db') },
			{ uri: 'http://example.org/p' },
			{ uri: uri('ws/local') }
		]);

		expect(found.map((p) => p.id).sort()).toEqual(
			[uri('ws/db'), 'http://example.org/p', 'ws/local'].sort()
		);
	});
});

describe('properties without a connection (FE-23)', () => {
	const nodes = [
		backendAsset('ws/pump', ['ws/s3', 'ws/stream', 'ws/db2']),
		s3WithoutConnection,
		streamingWithoutConnection,
		databaseWithoutConnection
	];

	it('draws them and keeps them in the properties state without a connection', async () => {
		await openCanvas(nodes);

		await waitFor(() =>
			expect(drawnNodeIds()).toEqual(['ws/db2', 'ws/pump', 'ws/s3', 'ws/stream'])
		);
		for (const id of ['ws/s3', 'ws/stream', 'ws/db2']) {
			const property = storedProperty(id);
			expect(property).toBeDefined();
			expect(property).not.toHaveProperty('propertyConnection');
		}
	});
});

describe('nodes without a label (FE-14)', () => {
	// The backend leaves out fields that are None, a missing label among them
	const unlabelled = (node: BackendNode): BackendNode => {
		const rest = { ...node };
		delete rest.label;
		return rest;
	};
	const foreignAsset = {
		uri: 'urn:example:plant:pump',
		class_uri: nodeClasses.AbstractAsset,
		assetDescription: '',
		assetProperties: []
	};
	const nodes = [
		unlabelled(backendAsset('ws/pump', ['ws/plain'])),
		foreignAsset,
		unlabelled(backendProperty('ws/plain', 'AbstractAssetProperty', { propertyName: undefined })),
		// A blank label counts as none
		backendProperty('ws/group', 'PropertyCollection', { label: '  ', propertyName: undefined }),
		{
			uri: uri('ws/broker'),
			class_uri: nodeClasses.Connection,
			host: 'broker.example',
			port: 1883,
			type: 'MQTT'
		}
	].map((n) => JSON.parse(JSON.stringify(n)) as BackendNode);

	it('draws them, named by their node id', async () => {
		await openCanvas(nodes);

		await waitFor(() =>
			expect(drawnNodeIds()).toEqual(['urn:example:plant:pump', 'ws/group', 'ws/plain', 'ws/pump'])
		);
		expect(drawnName('ws/group')).toBe('ws/group');
		expect(drawnName('ws/pump')).toBe('ws/pump');
		expect(drawnName('ws/plain')).toBe('ws/plain');
		expect(drawnName('urn:example:plant:pump')).toBe('urn:example:plant:pump');
		await waitFor(() => expect(drawnLinkIds()).toEqual(['asset-property-ws/pump-ws/plain']));
	});

	it('keeps an unlabelled connection, named by its URI', async () => {
		await openCanvas(nodes);
		await waitFor(() => expect(drawnNodeIds()).toHaveLength(4));

		expect(states.connectionsState.getAllConnectionNodes()).toEqual([
			expect.objectContaining({ id: uri('ws/broker'), connectionName: 'ws/broker' })
		]);
		expect(storedProperty('ws/plain')).toMatchObject({ propertyName: 'ws/plain' });
		// The properties state names them as the canvas does
		expect(storedProperty('ws/group')).toMatchObject({ propertyName: 'ws/group' });
	});
});

describe('one list of property types', () => {
	it('draws every property type the app offers', () => {
		for (const type of propertyNodeTypes) expect(isVisualizablePropertyType(type)).toBe(true);
	});
});
