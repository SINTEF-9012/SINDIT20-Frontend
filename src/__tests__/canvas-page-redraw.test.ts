import { describe, it, expect, vi, beforeAll, beforeEach, afterAll, afterEach } from 'vitest';
import { render, waitFor, cleanup } from '@testing-library/svelte';
import { tick } from 'svelte';
import type { AbstractAsset, Relationship } from '$lib/types';
import { kgRefreshTrigger, selectedWorkspace } from '$lib/stores';

// Page-level check of FE-02: the canvas page's D3 graph follows the node and link stores.
// Child components the graph doesn't need are replaced; the backend is mocked.

vi.mock('../routes/canvas/RightPanel.svelte', async () => import('./harness/Empty.svelte'));
vi.mock('../routes/canvas/ToolboxSidebar.svelte', async () => import('./harness/Empty.svelte'));
vi.mock('svelte-jsoneditor', async () => ({
	JSONEditor: (await import('./harness/Empty.svelte')).default
}));

const backend = vi.hoisted(() => ({
	getAllNodes: vi.fn(),
	getAllRelationships: vi.fn()
}));
vi.mock('$apis/sindit-backend/kg', () => backend);

// Loading backend nodes into the states is not under test: add them as they are.
vi.mock('$lib/utils', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/utils')>()),
	addNodesToStates: vi.fn(
		async (nodes: AbstractAsset[], nodesState: { addVisualizableNode(n: AbstractAsset): void }) => {
			for (const node of nodes) nodesState.addVisualizableNode({ ...node });
		}
	)
}));

import CanvasPageHarness from './harness/CanvasPageHarness.svelte';

type States = {
	nodesState: { visualizableNodes: { set(v: unknown[]): void }; deleteAllNodes(): void } & {
		addVisualizableNode(n: AbstractAsset): void;
		updateNode(id: string, n: AbstractAsset): void;
		updateNodePosition(
			id: string,
			p: { x: number; y: number; fx?: number | null; fy?: number | null }
		): void;
	};
	linksState: { setRelationships(r: Relationship[]): void };
};

function asset(id: string): AbstractAsset {
	return {
		id,
		uri: `http://${id}`,
		nodeName: `Asset ${id}`,
		description: '',
		nodeType: 'AbstractAsset',
		assetProperties: []
	} as unknown as AbstractAsset;
}

function relationship(id: string, source: string, target: string): Relationship {
	return {
		id,
		uri: `http://${id}`,
		label: id,
		nodeType: 'ConnectedToRelationship',
		relationshipType: 'connectedTo',
		relationshipSource: { uri: `http://${source}` },
		relationshipTarget: { uri: `http://${target}` }
	} as unknown as Relationship;
}

type Datum = { id: string; x?: number; y?: number; fx?: number | null; fy?: number | null };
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
const drawnNode = (id: string) => drawnNodes().find((el) => datum(el).id === id)!;
const nodeDatum = (id: string) => datum(drawnNode(id));
const nodeLabel = (id: string) => drawnNode(id).querySelector('.node-label')?.textContent;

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

beforeEach(async () => {
	// jsdom has no 2D canvas; the page only uses it for its background
	vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
	localStorage.clear();
	selectedWorkspace.set('');
	kgRefreshTrigger.set(0);
	backend.getAllNodes.mockReset();
	backend.getAllRelationships.mockReset();

	({ container } = render(CanvasPageHarness, {
		props: { onStates: (s: States) => (states = s) }
	}));
	await tick();

	states.nodesState.addVisualizableNode(asset('a'));
	states.nodesState.addVisualizableNode(asset('b'));
	states.nodesState.addVisualizableNode(asset('c'));
	await waitFor(() => expect(drawnNodeIds()).toEqual(['a', 'b', 'c']));
});

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

describe('canvas page redraws when the graph changes (FE-02)', () => {
	it('draws relationships that arrive after the nodes', async () => {
		expect(drawnLinkIds()).toEqual([]);

		states.linksState.setRelationships([relationship('r1', 'a', 'b')]);

		await waitFor(() => expect(drawnLinkIds()).toEqual(['relationship-r1']));
	});

	it('draws a relationship that replaces another one (same count)', async () => {
		states.linksState.setRelationships([relationship('r1', 'a', 'b')]);
		await waitFor(() => expect(drawnLinkIds()).toEqual(['relationship-r1']));

		states.linksState.setRelationships([relationship('r2', 'b', 'c')]);

		await waitFor(() => expect(drawnLinkIds()).toEqual(['relationship-r2']));
	});

	it('keeps drawn and pinned positions when links change', async () => {
		const a = nodeDatum('a');
		a.fx = a.x = 123;
		a.fy = a.y = 45;

		states.linksState.setRelationships([relationship('r1', 'a', 'b')]);
		await waitFor(() => expect(drawnLinkIds()).toEqual(['relationship-r1']));

		expect(nodeDatum('a')).toMatchObject({ x: 123, y: 45, fx: 123, fy: 45 });
	});

	it('shows no nodes once the graph is emptied', async () => {
		states.linksState.setRelationships([relationship('r1', 'a', 'b')]);
		await waitFor(() => expect(drawnLinkIds()).toEqual(['relationship-r1']));

		states.nodesState.deleteAllNodes();
		states.linksState.setRelationships([]);

		await waitFor(() => {
			expect(drawnNodeIds()).toEqual([]);
			expect(drawnLinkIds()).toEqual([]);
		});
	});

	it('shows a renamed node under its new name, where it was', async () => {
		const a = nodeDatum('a');
		a.fx = a.x = 123;
		a.fy = a.y = 45;

		states.nodesState.updateNode('a', { ...asset('a'), nodeName: 'Pump' });

		await waitFor(() => expect(nodeLabel('a')).toBe('Pump'));
		expect(nodeDatum('a')).toMatchObject({ x: 123, y: 45, fx: 123, fy: 45 });
	});

	it('does not redraw for position and pin updates written back to the store', async () => {
		const before = drawnNodes();

		// What the simulation's tick, a drag and a pin write back to the store
		for (let i = 0; i < 5; i++) {
			states.nodesState.updateNodePosition('a', { x: 10 * i, y: 20 * i });
			await new Promise((r) => setTimeout(r, 50));
		}
		states.nodesState.updateNodePosition('b', { x: 5, y: 6, fx: 5, fy: 6 });
		await new Promise((r) => setTimeout(r, 400));

		expect(drawnNodes()).toEqual(before);
		expect(before.every((el) => el.isConnected)).toBe(true);
	});

	it('redraws after a refresh with the new data and the old positions', async () => {
		const a = nodeDatum('a');
		a.fx = a.x = 123;
		a.fy = a.y = 45;
		let finishNodes!: (nodes: AbstractAsset[]) => void;
		backend.getAllNodes.mockReturnValue(new Promise((r) => (finishNodes = r)));
		backend.getAllRelationships.mockResolvedValue([relationship('r1', 'a', 'c')]);

		kgRefreshTrigger.set(1);
		await new Promise((r) => setTimeout(r, 300));
		// The stores are empty while the refresh loads; the graph stays on screen
		expect(drawnNodeIds()).toEqual(['a', 'b', 'c']);

		finishNodes([asset('a'), { ...asset('b'), nodeName: 'Pump' }, asset('c')]);

		await waitFor(() => expect(drawnLinkIds()).toEqual(['relationship-r1']));
		expect(drawnNodeIds()).toEqual(['a', 'b', 'c']);
		expect(nodeLabel('b')).toBe('Pump');
		expect(nodeDatum('a')).toMatchObject({ x: 123, y: 45, fx: 123, fy: 45 });
	});
});
