import { describe, it, expect, vi, beforeAll, beforeEach, afterAll, afterEach } from 'vitest';
import { render, waitFor, cleanup, fireEvent } from '@testing-library/svelte';
import { tick } from 'svelte';
import { get, type Writable } from 'svelte/store';
import type { Property } from '$lib/types';
import {
	backendNodesData,
	canvasDataLoadedForWorkspace,
	kgRefreshTrigger,
	nodeClasses,
	rightPanelState,
	selectedNodes,
	selectedWorkspace
} from '$lib/stores';

// BE-72 follow-up (F7.3): the backend deletes an asset or a named property collection with
// the named properties that nothing else refers to. After a delete from the canvas's right
// panel, the canvas and the stores show what the backend kept: the properties it deleted go,
// a property another asset lists stays. The canvas page runs with its real right panel and
// loader; the backend is mocked.

vi.mock('../routes/canvas/ToolboxSidebar.svelte', async () => import('./harness/Empty.svelte'));
vi.mock('svelte-jsoneditor', async () => ({
	JSONEditor: (await import('./harness/Empty.svelte')).default
}));

const backend = vi.hoisted(() => ({
	getAllNodes: vi.fn(),
	getAllRelationships: vi.fn(),
	getNode: vi.fn(),
	deleteNode: vi.fn()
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

import CanvasPageHarness from './harness/CanvasPageHarness.svelte';

const BASE = process.env.PUBLIC_SINDIT_BACKEND_API_BASE_URI ?? 'http://';
const uri = (id: string) => `${BASE}${id}`;
const classUri = (type: string) => `urn:samm:sindit.sintef.no:1.0.0#${type}`;

type BackendNode = { uri: string; class_uri: string; label?: string; [key: string]: unknown };

const asset = (id: string, propertyIds: string[]): BackendNode => ({
	uri: uri(id),
	class_uri: nodeClasses.AbstractAsset,
	label: `Asset ${id}`,
	assetDescription: '',
	assetProperties: propertyIds.map((p) => ({ uri: uri(p) }))
});
const property = (id: string): BackendNode => ({
	uri: uri(id),
	class_uri: classUri('AbstractAssetProperty'),
	label: `label ${id}`,
	propertyName: `Property ${id}`,
	propertyValue: 1
});
const collection = (id: string, memberIds: string[]): BackendNode => ({
	uri: uri(id),
	class_uri: classUri('PropertyCollection'),
	label: `label ${id}`,
	propertyName: `Collection ${id}`,
	collectionProperties: memberIds.map((p) => ({ uri: uri(p) }))
});

type States = {
	nodesState: {
		visualizableNodes: Writable<{ id: string }[]>;
		getNodeById(id: string): unknown;
	};
	propertiesState: { properties: Writable<Property[]> };
};

type Datum = { id: string };
const datum = (el: Element) => (el as unknown as { __data__: Datum }).__data__;

let container: HTMLElement;
let states: States;

const drawnNodes = () => Array.from(container.querySelectorAll('svg.d3-force-graph g.node'));
const drawnNodeIds = () =>
	drawnNodes()
		.map((el) => datum(el).id)
		.sort();
const drawnNode = (id: string) => drawnNodes().find((el) => datum(el).id === id)!;
const storedNodeIds = () =>
	get(states.nodesState.visualizableNodes)
		.map((n) => n.id)
		.sort();
const storedPropertyIds = () =>
	get(states.propertiesState.properties)
		.map((p) => p.id)
		.sort();
const inspectedUris = () => (get(backendNodesData) as { uri: string }[]).map((n) => n.uri).sort();
const button = (text: string) =>
	Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.trim() === text)!;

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
	rightPanelState.set({ type: null, mode: 'create' });
	selectedNodes.set([]);
	backend.getAllNodes.mockReset();
	backend.getAllRelationships.mockReset().mockResolvedValue([]);
	// Every node comes with the node list; nothing is fetched one by one
	backend.getNode.mockReset().mockRejectedValue(new Error('not expected'));
	backend.deleteNode.mockReset();
});

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

/** Opens the canvas on a workspace whose backend holds `nodes`, and waits until it is drawn. */
async function openCanvas(nodes: BackendNode[]) {
	backend.getAllNodes.mockResolvedValue(nodes);
	selectedWorkspace.set('ws');
	({ container } = render(CanvasPageHarness, {
		props: { onStates: (s: States) => (states = s) }
	}));
	await tick();
	const ids = nodes.map((n) => n.uri.slice(BASE.length)).sort();
	await waitFor(() => expect(drawnNodeIds()).toEqual(ids));
}

/**
 * Clicks node `id` on the canvas (which opens it in the right panel), Ctrl-clicks `alsoSelect`
 * and deletes node `id` from the panel; the backend holds `remaining` afterwards.
 */
async function deleteFromPanel(id: string, remaining: BackendNode[], alsoSelect: string[] = []) {
	backend.deleteNode.mockImplementationOnce(async () => {
		backend.getAllNodes.mockResolvedValue(remaining);
		return new Response(JSON.stringify({ result: true }));
	});
	await fireEvent.click(drawnNode(id));
	for (const other of alsoSelect) await fireEvent.click(drawnNode(other), { ctrlKey: true });
	expect(get(selectedNodes)).toEqual([id, ...alsoSelect]);
	await waitFor(() => expect(button('Delete')).toBeDefined());
	await fireEvent.click(button('Delete'));
	await waitFor(() => expect(backend.deleteNode).toHaveBeenCalledWith(id));
}

/** The canvas, the stores and the inspector hold `ids`, and nothing else. */
async function expectShown(ids: string[], propertyIds: string[]) {
	await waitFor(() => expect(drawnNodeIds()).toEqual(ids));
	expect(storedNodeIds()).toEqual(ids);
	expect(storedPropertyIds()).toEqual(propertyIds.map(uri));
	expect(inspectedUris()).toEqual(ids.map(uri).sort());
}

describe('deleting an asset (BE-72)', () => {
	it('drops the properties the backend deleted with it and keeps a shared one', async () => {
		await openCanvas([
			asset('ws/pump', ['ws/own', 'ws/shared']),
			asset('ws/fan', ['ws/shared']),
			property('ws/own'),
			property('ws/shared')
		]);

		await deleteFromPanel('ws/pump', [asset('ws/fan', ['ws/shared']), property('ws/shared')]);

		await expectShown(['ws/fan', 'ws/shared'], ['ws/shared']);
	});

	it('drops the nodes deleted with it from the selection and keeps a selected shared one', async () => {
		await openCanvas([
			asset('ws/pump', ['ws/own', 'ws/shared']),
			asset('ws/fan', ['ws/shared']),
			property('ws/own'),
			property('ws/shared')
		]);

		await deleteFromPanel(
			'ws/pump',
			[asset('ws/fan', ['ws/shared']), property('ws/shared')],
			['ws/own', 'ws/shared']
		);

		await expectShown(['ws/fan', 'ws/shared'], ['ws/shared']);
		expect(get(selectedNodes)).toEqual(['ws/shared']);
	});

	it('keeps the selection when the reload after the delete is partial', async () => {
		await openCanvas([
			asset('ws/pump', ['ws/own']),
			asset('ws/fan', ['ws/missing']),
			property('ws/own'),
			property('ws/missing')
		]);

		// The property the remaining asset lists can't be fetched: it may come back
		backend.getNode.mockRejectedValue(new Error('Bad Gateway'));
		await deleteFromPanel('ws/pump', [asset('ws/fan', ['ws/missing'])], ['ws/missing']);

		await waitFor(() => expect(drawnNodeIds()).toEqual(['ws/fan']));
		// Only the deleted node leaves it
		expect(get(selectedNodes)).toEqual(['ws/missing']);
	});

	it('drops a named collection and its members the backend deleted with it', async () => {
		await openCanvas([
			asset('ws/pump', ['ws/set', 'ws/shared']),
			asset('ws/fan', ['ws/shared']),
			collection('ws/set', ['ws/member']),
			property('ws/member'),
			property('ws/shared')
		]);

		await deleteFromPanel('ws/pump', [asset('ws/fan', ['ws/shared']), property('ws/shared')]);

		await expectShown(['ws/fan', 'ws/shared'], ['ws/shared']);
	});
});

describe('deleting a property collection (BE-72)', () => {
	it('drops its members the backend deleted with it and keeps one an asset lists', async () => {
		await openCanvas([
			asset('ws/pump', ['ws/set', 'ws/listed']),
			collection('ws/set', ['ws/member', 'ws/listed']),
			property('ws/member'),
			property('ws/listed')
		]);

		await deleteFromPanel('ws/set', [asset('ws/pump', ['ws/listed']), property('ws/listed')]);

		await expectShown(['ws/listed', 'ws/pump'], ['ws/listed']);
	});
});
