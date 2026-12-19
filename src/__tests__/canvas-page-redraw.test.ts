import { describe, it, expect, vi, beforeAll, beforeEach, afterAll, afterEach } from 'vitest';
import { render, waitFor, cleanup } from '@testing-library/svelte';
import { tick } from 'svelte';
import { readdirSync, readFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { get } from 'svelte/store';
import type { StoredNode } from '$lib/utils/canvas-redraw';
import type { AbstractAsset, Link, Relationship } from '$lib/types';
import { resetSessionState } from '$lib/session-state';
import {
	canvasDataLoadedForWorkspace,
	kgRefreshLoaded,
	kgRefreshTrigger,
	selectedNodes,
	selectedWorkspace
} from '$lib/stores';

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
		async (
			nodes: AbstractAsset[],
			nodesState: { addVisualizableNode(n: AbstractAsset): void },
			_properties: unknown,
			_connections: unknown,
			_isCurrent: unknown,
			beforeWrite: () => void = () => {}
		) => {
			beforeWrite(); // the page clears the graph it showed here
			for (const node of nodes) nodesState.addVisualizableNode({ ...node });
			return { failedProperties: 0 };
		}
	)
}));

import CanvasPageHarness from './harness/CanvasPageHarness.svelte';

type States = {
	nodesState: {
		visualizableNodes: import('svelte/store').Writable<unknown[]>;
		deleteAllNodes(): void;
	} & {
		addVisualizableNode(n: AbstractAsset): void;
		updateNode(id: string, n: AbstractAsset): void;
		addPropertyToAbstractAssetNode(id: string, propertyUri: string): Promise<void>;
		deleteNode(id: string): void;
		updateNodePosition(
			id: string,
			p: { x: number; y: number; fx?: number | null; fy?: number | null }
		): void;
	};
	linksState: {
		setRelationships(r: Relationship[]): void;
		links: import('svelte/store').Writable<Link[]>;
	};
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

type Datum = {
	id: string;
	x?: number;
	y?: number;
	fx?: number | null;
	fy?: number | null;
	originalNode?: unknown;
};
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

// ...nor SVG geometry; d3-drag maps the pointer into the graph's coordinates with it
// (identity here: the drag moves a node by the pointer's offset)
const svgGeometry = {
	createSVGPoint: () => ({
		x: 0,
		y: 0,
		matrixTransform(this: { x: number; y: number }) {
			return { x: this.x, y: this.y };
		}
	}),
	getScreenCTM: () => ({ inverse: () => ({}) })
};

beforeAll(() => {
	Object.defineProperty(SVGSVGElement.prototype, 'width', svgLength);
	Object.defineProperty(SVGSVGElement.prototype, 'height', svgLength);
	Object.defineProperty(SVGSVGElement.prototype, 'createSVGPoint', {
		value: svgGeometry.createSVGPoint,
		configurable: true
	});
	Object.defineProperty(SVGElement.prototype, 'getScreenCTM', {
		value: svgGeometry.getScreenCTM,
		configurable: true
	});
});

afterAll(() => {
	delete (SVGSVGElement.prototype as { width?: unknown }).width;
	delete (SVGSVGElement.prototype as { height?: unknown }).height;
	delete (SVGSVGElement.prototype as { createSVGPoint?: unknown }).createSVGPoint;
	delete (SVGElement.prototype as { getScreenCTM?: unknown }).getScreenCTM;
});

beforeEach(() => {
	// jsdom has no 2D canvas; the page only uses it for its background
	vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
	localStorage.clear();
	selectedWorkspace.set('');
	canvasDataLoadedForWorkspace.set('');
	kgRefreshTrigger.set(0);
	kgRefreshLoaded.set(0);
	backend.getAllNodes.mockReset();
	backend.getAllRelationships.mockReset();
});

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

/** Mounts the page; `cached` nodes are in the store before it mounts (as after a visit). */
async function mountCanvas(...cached: string[]) {
	// No workspace when the page opens, so it loads nothing itself
	selectedWorkspace.set('');
	canvasDataLoadedForWorkspace.set('');
	({ container } = render(CanvasPageHarness, {
		props: {
			onStates: (s: States) => {
				states = s;
				for (const id of cached) s.nodesState.addVisualizableNode(asset(id));
			}
		}
	}));
	await tick();
	// A workspace whose graph the canvas holds (the tests fill the stores themselves), so a
	// refresh has a workspace to load (F3.1: none is loaded without one)
	canvasDataLoadedForWorkspace.set('ws');
	selectedWorkspace.set('ws');
	await tick();
}

async function addNodes(...ids: string[]) {
	for (const id of ids) states.nodesState.addVisualizableNode(asset(id));
	await waitFor(() => expect(drawnNodeIds()).toEqual([...ids].sort()));
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Refresh as the right panel does after a change; the backend answers with `nodes`/`rels`. */
async function refreshWith(nodes: AbstractAsset[], rels: Relationship[]) {
	backend.getAllNodes.mockResolvedValue(nodes);
	backend.getAllRelationships.mockResolvedValue(rels);
	kgRefreshTrigger.update((n) => n + 1);
}

const storedNode = (id: string) =>
	(get(states.nodesState.visualizableNodes) as StoredNode[]).find((n) => n.id === id);

/**
 * Drags a drawn node by (dx, dy) with the mouse, holding Shift if `shift`; the pointer's
 * moves happen over node `over` (default: the dragged node). (0, 0) is a click.
 */
function drag(id: string, dx: number, dy: number, shift = false, over = id) {
	const view = document.defaultView!;
	const mouse = (type: string, x: number, y: number) => {
		const init = { bubbles: true, button: 0, clientX: x, clientY: y, shiftKey: shift };
		const e = new MouseEvent(type, init);
		// d3-drag listens for the rest of the gesture on `event.view`, which jsdom won't take
		// in the constructor from this realm
		Object.defineProperty(e, 'view', { value: view });
		return e;
	};
	// The pointer's events bubble from the node under it to the window
	drawnNode(id).dispatchEvent(mouse('mousedown', 0, 0));
	if (dx !== 0 || dy !== 0) drawnNode(over).dispatchEvent(mouse('mousemove', dx, dy));
	drawnNode(over).dispatchEvent(mouse('mouseup', dx, dy));
}

/** A touch event for touch point `identifier` at (x, y), sent to drawn node `id`. */
function touch(type: string, id: string, identifier: number, x: number, y: number) {
	const e = new Event(type, { bubbles: true, cancelable: true });
	Object.defineProperty(e, 'view', { value: document.defaultView });
	Object.defineProperty(e, 'changedTouches', {
		value: [{ identifier, clientX: x, clientY: y }]
	});
	drawnNode(id).dispatchEvent(e);
}

function chooseLayout(layout: string) {
	const select = container.querySelector<HTMLSelectElement>('#layout-select')!;
	select.value = layout;
	select.dispatchEvent(new Event('change'));
}

/** Pins a drawn node at (x, y) as the page does when the user pins it. */
function pin(id: string, x: number, y: number) {
	const d = nodeDatum(id) as Datum & { isPinned?: boolean; pin?: { fx: number; fy: number } };
	d.fx = d.x = x;
	d.fy = d.y = y;
	d.isPinned = true;
	d.pin = { fx: x, fy: y };
}

/** Holds the backend's next node list until the test gives it; relationships: none. */
function holdNodes() {
	let finish!: (nodes: AbstractAsset[]) => void;
	backend.getAllNodes.mockReturnValue(new Promise((r) => (finish = r)));
	backend.getAllRelationships.mockResolvedValue([]);
	return (nodes: AbstractAsset[]) => finish(nodes);
}

describe('canvas page redraws when the graph changes (FE-02)', () => {
	beforeEach(async () => {
		await mountCanvas();
		await addNodes('a', 'b', 'c');
	});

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

	it('keeps positions and pins in the store after a refresh that changes nothing', async () => {
		pin('a', 123, 45);
		const before = drawnNodes();

		await refreshWith([asset('a'), asset('b'), asset('c')], []);
		await waitFor(() => expect(backend.getAllRelationships).toHaveBeenCalled());
		await sleep(300);

		expect(drawnNodes()).toEqual(before); // nothing to redraw
		expect(storedNode('a')).toMatchObject({ position: { x: 123, y: 45 }, fx: 123, fy: 45 });
		for (const id of ['b', 'c']) {
			expect(storedNode(id)?.position).toBeDefined();
			expect(storedNode(id)?.fx ?? null).toBeNull(); // not pinned
		}
	});

	it('keeps a pin made while a refresh is loading', async () => {
		let finishNodes!: (nodes: AbstractAsset[]) => void;
		backend.getAllNodes.mockReturnValue(new Promise((r) => (finishNodes = r)));
		backend.getAllRelationships.mockResolvedValue([]);

		kgRefreshTrigger.update((n) => n + 1);
		await sleep(150);
		pin('a', 321, 654); // the graph stays interactive while the request is pending
		finishNodes([asset('a'), asset('b'), asset('c')]);
		await waitFor(() => expect(backend.getAllRelationships).toHaveBeenCalled());
		await sleep(300);

		expect(storedNode('a')).toMatchObject({ position: { x: 321, y: 654 }, fx: 321, fy: 654 });
		expect(nodeDatum('a')).toMatchObject({ fx: 321, fy: 654 });
	});

	it('redraws a node whose properties the store adds to', async () => {
		const before = drawnNode('a');

		// The property is not on the canvas, so no link appears: only the node's data changes
		await states.nodesState.addPropertyToAbstractAssetNode('a', 'http://p1');

		await waitFor(() => expect(drawnNode('a')).not.toBe(before));
		expect(nodeDatum('a')).toMatchObject({
			originalNode: { assetProperties: [{ uri: 'http://p1' }] }
		});
	});

	it('keeps a node pinned at (0, 0) pinned, with its marker', async () => {
		states.nodesState.updateNodePosition('a', { x: 0, y: 0, fx: 0, fy: 0 });

		chooseLayout('force'); // redraws from the store
		await sleep(50);

		expect(nodeDatum('a')).toMatchObject({ fx: 0, fy: 0, isPinned: true });
		expect(drawnNode('a').querySelector('.pin-indicator')).not.toBeNull();
	});

	it('keeps a pin when the pinned node is clicked in a fixed layout', async () => {
		const start = { x: nodeDatum('a').x!, y: nodeDatum('a').y! };
		drag('a', 10, 10, true); // pin a in the force layout
		const pinned = { fx: start.x + 10, fy: start.y + 10 };
		expect(storedNode('a')).toMatchObject(pinned);

		chooseLayout('grid');
		await sleep(50);
		drag('a', 0, 0); // a click (to open its panel): d3 reports a drag without movement
		expect(storedNode('a')).toMatchObject(pinned);

		chooseLayout('force');
		await sleep(50);
		expect(nodeDatum('a')).toMatchObject({ ...pinned, isPinned: true });
	});

	it('marks only the dragged node as pinned, whatever the pointer passes over', async () => {
		drag('a', 10, 10, true); // pin a
		drag('a', 30, 30, false, 'b'); // drag a further; the pointer is over b meanwhile

		expect(drawnNode('a').querySelector('.pin-indicator')).not.toBeNull();
		expect(drawnNode('b').querySelector('.pin-indicator')).toBeNull();
	});

	it('clears an explicit link whose nodes are gone', async () => {
		const feeds: Link = {
			id: 'l1',
			linkDescription: 'feeds',
			linkWeight: 2,
			linkDirection: 'right',
			sourceNodeId: 'a',
			targetNodeId: 'b'
		};
		states.linksState.links.set([feeds]);
		await waitFor(() => expect(drawnLinkIds()).toHaveLength(1));

		states.nodesState.deleteAllNodes(); // the explicit link stays in its store

		await waitFor(() => {
			expect(drawnNodeIds()).toEqual([]);
			expect(drawnLinkIds()).toEqual([]);
		});
	});

	it('hides the tooltip when the graph is redrawn', async () => {
		const tooltip = container.querySelector<HTMLElement>('.graph-tooltip')!;
		tooltip.style.opacity = '0.95'; // as while a node is hovered

		states.nodesState.deleteAllNodes();

		await waitFor(() => expect(drawnNodeIds()).toEqual([]));
		expect(tooltip.style.opacity).toBe('0');
	});
});

// Every component's and style sheet's source: a global style in any of them applies to the
// whole app. Read from disk: the tests' module loader returns style sheets empty.
const srcDir = join(process.cwd(), 'src'); // vitest runs from the repository root
const styleSources = Object.fromEntries(
	readdirSync(srcDir, { recursive: true, encoding: 'utf8' })
		.filter((file) => /\.(svelte|css|postcss)$/.test(file))
		.map((file) => [`/src/${file.split(sep).join('/')}`, readFileSync(join(srcDir, file), 'utf8')])
);

describe('canvas link colours (FE-44)', () => {
	it('draws each link in its relationship type colour', async () => {
		await mountCanvas();
		await addNodes('a', 'b', 'c');
		const dependsOn = { ...relationship('r2', 'b', 'c'), relationshipType: 'dependsOn' };
		states.linksState.setRelationships([relationship('r1', 'a', 'b'), dependsOn]);
		await waitFor(() => expect(drawnLinkIds()).toEqual(['relationship-r1', 'relationship-r2']));

		const stroke = (id: string) =>
			Array.from(container.querySelectorAll('g.link'))
				.find((el) => datum(el).id === id)!
				.querySelector('.link-line')!
				.getAttribute('stroke');
		expect(stroke('relationship-r1')).toBe('#34d399'); // connectedTo
		expect(stroke('relationship-r2')).toBe('#f87171'); // dependsOn
	});

	// The legacy `svg/link.svelte` styled every `.link-line` (one grey stroke, opacity 0.8):
	// CSS wins over SVG attributes, so the colours per type and the highlight dimming were lost.
	// The tests don't load component CSS, hence a check of the sources.
	it('has no style that sets the stroke or opacity of every link line', () => {
		// `.link-line` or `:global(.link-line)` alone as a selector (not e.g. under `:hover`)
		const rule = /(?:^|[(,}])\s*\.link-line\)?\s*\{[^}]*(?<![-\w])(stroke|opacity)\s*:/m;
		const overriding = Object.entries(styleSources)
			.filter(([, source]) => rule.test(source))
			.map(([file]) => file);
		expect(Object.keys(styleSources)).toContain('/src/app.postcss');
		expect(overriding).toEqual([]);
	});
});

describe('canvas page teardown', () => {
	it('does not zoom to fit after the page is gone', async () => {
		await mountCanvas();
		await sleep(600); // past the fit the page schedules on mount
		const svg = container.querySelector('svg.d3-force-graph') as unknown as { __zoom: object };

		states.nodesState.addVisualizableNode(asset('a'));
		states.nodesState.addVisualizableNode(asset('b'));
		await waitFor(() => expect(drawnNodeIds()).toEqual(['a', 'b'])); // fit due 300 ms later
		cleanup();
		await sleep(1800);

		expect(String(svg.__zoom)).toBe('translate(0,0) scale(1)');
	});

	it('stops a fit-to-view zoom that is under way when the page goes', async () => {
		await mountCanvas();
		await sleep(600);
		const svg = container.querySelector('svg.d3-force-graph') as unknown as { __zoom: object };
		states.nodesState.addVisualizableNode(asset('a'));
		states.nodesState.addVisualizableNode(asset('b'));
		await waitFor(() => expect(String(svg.__zoom)).not.toBe('translate(0,0) scale(1)'), {
			timeout: 2000,
			interval: 10
		});

		cleanup(); // the 1.2 s zoom transition has just started
		const atUnmount = String(svg.__zoom);
		await sleep(500);

		expect(String(svg.__zoom)).toBe(atUnmount);
	});
});

describe('canvas page with a fixed layout (grid)', () => {
	beforeEach(async () => {
		localStorage.setItem('canvasLayoutType', 'grid');
		await mountCanvas();
	});

	const allFixed = () => drawnNodes().every((el) => datum(el).fx != null && datum(el).fy != null);

	it('lays out nodes that are in the store when the page mounts', async () => {
		cleanup();
		await mountCanvas('a', 'b', 'c');

		await sleep(200);
		expect(drawnNodeIds()).toEqual(['a', 'b', 'c']);
		expect(allFixed()).toBe(true);
	});

	it('keeps a node moved after a fast first load (layout applied once)', async () => {
		await addNodes('a', 'b', 'c'); // drawn well before 500 ms after mounting
		await waitFor(() => expect(allFixed()).toBe(true));
		pin('a', 777, 888);

		await sleep(700);

		expect(nodeDatum('a')).toMatchObject({ x: 777, y: 888, fx: 777, fy: 888 });
	});

	it('keeps a pin when the layout is switched to force while a refresh loads', async () => {
		await addNodes('a', 'b', 'c');
		await waitFor(() => expect(allFixed()).toBe(true));
		pin('a', 777, 888);
		let finishNodes!: (nodes: AbstractAsset[]) => void;
		backend.getAllNodes.mockReturnValue(new Promise((r) => (finishNodes = r)));
		backend.getAllRelationships.mockResolvedValue([]);

		kgRefreshTrigger.update((n) => n + 1);
		await sleep(150);
		chooseLayout('force');
		await sleep(100);
		expect(nodeDatum('a')).toMatchObject({ fx: 777, fy: 888 }); // not switched while loading

		finishNodes([asset('a'), asset('b'), asset('c')]);
		await waitFor(() => expect(backend.getAllRelationships).toHaveBeenCalled());
		await sleep(300);

		expect(storedNode('a')).toMatchObject({ position: { x: 777, y: 888 }, fx: 777, fy: 888 });
		expect(nodeDatum('a')).toMatchObject({ fx: 777, fy: 888 }); // still pinned under force
		expect(nodeDatum('b').fx ?? null).toBeNull(); // the grid no longer fixes the others
	});

	it('keeps a pin through an ordinary drag and stores its new place', async () => {
		await addNodes('a', 'b', 'c');
		await waitFor(() => expect(allFixed()).toBe(true));
		const start = { x: nodeDatum('a').x!, y: nodeDatum('a').y! };

		drag('a', 10, 10, true); // Shift-drag pins
		expect(storedNode('a')).toMatchObject({ fx: start.x + 10, fy: start.y + 10 });
		drag('a', 20, 20); // an ordinary drag moves the pin
		const moved = { fx: start.x + 30, fy: start.y + 30 };
		expect(storedNode('a')).toMatchObject(moved);

		chooseLayout('force'); // redraws from the store
		await sleep(50);

		expect(nodeDatum('a')).toMatchObject({ ...moved, isPinned: true });
		expect(storedNode('b')?.fx ?? null).toBeNull(); // grid places are not stored as pins
	});

	it('stores the new place of each pinned node when two touch drags overlap', async () => {
		await addNodes('a', 'b', 'c');
		await waitFor(() => expect(allFixed()).toBe(true));
		drag('a', 0, 0, true); // Shift-clicks pin both where they are
		drag('b', 0, 0, true);
		const a = { x: nodeDatum('a').x!, y: nodeDatum('a').y! };
		const b = { x: nodeDatum('b').x!, y: nodeDatum('b').y! };

		touch('touchstart', 'a', 1, 0, 0);
		touch('touchmove', 'a', 1, 40, 30); // the first finger moves a
		touch('touchstart', 'b', 2, 0, 0); // a second finger takes b
		touch('touchend', 'a', 1, 40, 30); // the first lets go without moving again
		touch('touchmove', 'b', 2, -20, 10);
		touch('touchend', 'b', 2, -20, 10);

		expect(storedNode('a')).toMatchObject({ fx: a.x + 40, fy: a.y + 30 });
		expect(storedNode('b')).toMatchObject({ fx: b.x - 20, fy: b.y + 10 });
	});

	it('leaves a stored pin as it is after a touch that does not move', async () => {
		cleanup();
		localStorage.setItem('canvasLayoutType', 'force');
		await mountCanvas();
		await addNodes('a', 'b', 'c');
		await sleep(300);
		drag('a', 10, 10, true); // pinned under force
		const pinned = { fx: storedNode('a')!.fx, fy: storedNode('a')!.fy };
		chooseLayout('grid'); // the grid moves a, its stored pin stays
		await waitFor(() => expect(allFixed()).toBe(true));
		expect(nodeDatum('a').fx).not.toBe(pinned.fx);

		touch('touchstart', 'a', 1, 0, 0);
		touch('touchmove', 'a', 1, 0, 0); // reported as a drag, but nothing moved
		touch('touchend', 'a', 1, 0, 0);

		expect(storedNode('a')).toMatchObject(pinned);
	});

	it('does not redraw for a layout chosen during a refresh once a newer choice is drawn', async () => {
		await addNodes('a', 'b');
		await waitFor(() => expect(allFixed()).toBe(true));
		const finishNodes = holdNodes();
		kgRefreshTrigger.update((n) => n + 1);
		await sleep(150);
		chooseLayout('circular'); // waits for the refresh
		const timers = vi.spyOn(globalThis, 'setTimeout');

		finishNodes([asset('a'), asset('b'), asset('c')]);
		// The refresh has ended: circular waits for the redraw for {a, b, c} (150 ms fallback)
		await waitFor(() => expect(timers.mock.calls.some(([, ms]) => ms === 150)).toBe(true), {
			interval: 2
		});
		expect(drawnNodeIds()).toEqual(['a', 'b']); // that redraw has not run yet
		chooseLayout('force'); // drawn at once; the redraw is no longer due
		const forceDrawn = drawnNodes();
		expect(forceDrawn).toHaveLength(3);
		await sleep(300); // past circular's 150 ms fallback

		expect(drawnNodes()).toEqual(forceDrawn);
		forceDrawn.forEach((el, i) => expect(drawnNodes()[i]).toBe(el)); // the same elements
	});

	it('applies only the newer of two layouts chosen during successive refreshes, once', async () => {
		await addNodes('a', 'b');
		await waitFor(() => expect(allFixed()).toBe(true));
		let finishNodes = holdNodes();
		kgRefreshTrigger.update((n) => n + 1);
		await sleep(150);
		chooseLayout('circular');
		const timers = vi.spyOn(globalThis, 'setTimeout');
		const fallbacks = () => timers.mock.calls.filter(([, ms]) => ms === 150).length;
		const fits = () => timers.mock.calls.filter(([, ms]) => ms === 300).length;

		finishNodes([asset('a'), asset('b'), asset('c')]);
		await waitFor(() => expect(fallbacks()).toBe(1), { interval: 2 }); // circular waits
		finishNodes = holdNodes();
		kgRefreshTrigger.update((n) => n + 1); // a second refresh before the redraw
		await waitFor(() => expect(backend.getAllNodes).toHaveBeenCalledTimes(2), { interval: 2 });
		chooseLayout('radial');
		await sleep(70); // circular's fallback is now due before the redraw for this refresh
		finishNodes([asset('a'), asset('b'), asset('c'), asset('d')]);
		await waitFor(() => expect(fallbacks()).toBe(2), { interval: 2 }); // radial waits
		const fitsBefore = fits();
		await sleep(400);

		expect(drawnNodeIds()).toEqual(['a', 'b', 'c', 'd']);
		expect(allFixed()).toBe(true);
		// applyLayout schedules one fit-to-view (300 ms) each time it runs: radial ran once
		expect(fits() - fitsBefore).toBe(1);
	});

	it('applies a layout chosen during a refresh once, to the loaded nodes', async () => {
		await addNodes('a', 'b');
		await waitFor(() => expect(allFixed()).toBe(true));
		let finishNodes!: (nodes: AbstractAsset[]) => void;
		backend.getAllNodes.mockReturnValue(new Promise((r) => (finishNodes = r)));
		backend.getAllRelationships.mockResolvedValue([]);
		kgRefreshTrigger.update((n) => n + 1);
		await sleep(150);
		chooseLayout('circular');
		const timers = vi.spyOn(globalThis, 'setTimeout');

		finishNodes([asset('a'), asset('b'), asset('c')]);
		await waitFor(() => expect(drawnNodeIds()).toEqual(['a', 'b', 'c']));
		await sleep(100);

		expect(allFixed()).toBe(true);
		// applyLayout schedules one fit-to-view (300 ms) each time it runs
		expect(timers.mock.calls.filter(([, ms]) => ms === 300)).toHaveLength(1);
	});

	it('applies a layout chosen during a refresh when the redraw it waited for is cancelled', async () => {
		await addNodes('a', 'b');
		await waitFor(() => expect(allFixed()).toBe(true));
		const gridPlace = nodeDatum('a').fx;
		let finishNodes!: (nodes: AbstractAsset[]) => void;
		backend.getAllNodes.mockReturnValue(new Promise((r) => (finishNodes = r)));
		backend.getAllRelationships.mockResolvedValue([]);
		kgRefreshTrigger.update((n) => n + 1);
		await sleep(150);
		chooseLayout('circular');

		finishNodes([asset('a'), asset('b'), asset('c')]);
		await waitFor(() => expect(storedNode('c')).toBeDefined());
		await sleep(20); // the refresh has ended; the redraw for {a, b, c} is due
		states.nodesState.deleteNode('c'); // back to the drawn {a, b}: that redraw is cancelled
		await sleep(400);

		expect(drawnNodeIds()).toEqual(['a', 'b']);
		expect(allFixed()).toBe(true);
		expect(nodeDatum('a').fx).not.toBe(gridPlace); // circular now, not the grid
	});

	it('lays out nodes that arrive after the layout was first applied', async () => {
		await sleep(600); // the page applies the saved layout 500 ms after mounting

		await addNodes('a', 'b', 'c');

		await waitFor(() => expect(allFixed()).toBe(true));
	});

	it('keeps a moved node and the zoom after a refresh that only adds a relationship', async () => {
		await sleep(600); // past the layout the page applies 500 ms after mounting
		await addNodes('a', 'b', 'c');
		await waitFor(() => expect(allFixed()).toBe(true));
		const svg = container.querySelector('svg.d3-force-graph') as unknown as { __zoom: object };
		// Let the fit-to-view zoom finish: the transform has moved and stays put for 300 ms
		let seen = '';
		for (let waited = 0; waited < 4000; waited += 300) {
			await sleep(300);
			const now = String(svg.__zoom);
			if (now === seen && now !== 'translate(0,0) scale(1)') break;
			seen = now;
		}
		pin('a', 777, 888);
		const zoomBefore = String(svg.__zoom);

		await refreshWith([asset('a'), asset('b'), asset('c')], [relationship('r1', 'a', 'b')]);
		await waitFor(() => expect(drawnLinkIds()).toEqual(['relationship-r1']));
		await sleep(700); // past the 500 ms after which a refresh used to apply the layout again

		expect(nodeDatum('a')).toMatchObject({ x: 777, y: 888, fx: 777, fy: 888 });
		expect(String(svg.__zoom)).toBe(zoomBefore);
	});
});

describe('canvas page switching back to the force layout', () => {
	beforeEach(async () => {
		await mountCanvas();
	});

	const place = (id: string) => ({ x: nodeDatum(id).x, y: nodeDatum(id).y });
	const gridPlace = (id: string) => ({ x: nodeDatum(id).fx, y: nodeDatum(id).fy });

	it("starts from the force layout's places, not the fixed layout's", async () => {
		await addNodes('a', 'b', 'c');
		await sleep(300);
		const forcePlaces = { a: place('a'), b: place('b'), c: place('c') };
		chooseLayout('grid'); // remembers where the force layout had the nodes
		await addNodes('a', 'b', 'c', 'd'); // d arrives under the grid
		await waitFor(() => expect(nodeDatum('d').fx).not.toBeNull());
		const grid = { a: gridPlace('a'), d: gridPlace('d') };
		expect(grid.a).not.toEqual(forcePlaces.a);
		// The grid's places reach the store as the nodes' positions
		await waitFor(() => expect(storedNode('a')?.position).toEqual(grid.a));

		chooseLayout('force');

		for (const id of ['a', 'b', 'c'] as const) {
			expect(place(id)).toEqual(forcePlaces[id]);
			expect(nodeDatum(id).fx ?? null).toBeNull();
		}
		// A node the force layout never placed starts somewhere new, not on its grid place
		expect(place('d')).not.toEqual(grid.d);
	});

	it('forgets the force places of a previous workspace', async () => {
		await addNodes('a', 'b');
		await sleep(300);
		const forcePlace = place('a');
		chooseLayout('grid');
		await waitFor(() => expect(nodeDatum('a').fx).not.toBeNull());

		// Another workspace, whose nodes have the same ids
		backend.getAllNodes.mockResolvedValue([asset('a'), asset('b')]);
		backend.getAllRelationships.mockResolvedValue([]);
		resetSessionState(states as never, 'workspace');
		await waitFor(() => expect(drawnNodeIds()).toEqual(['a', 'b']));
		await waitFor(() => expect(nodeDatum('a').fx).not.toBeNull());
		chooseLayout('force');

		expect(place('a')).not.toEqual(forcePlace);
	});

	it('keeps a pin made under force when force is chosen again during a refresh', async () => {
		await addNodes('a', 'b', 'c');
		await sleep(300);
		drag('a', 15, 25, true); // pinned under force
		const pinned = { fx: storedNode('a')!.fx, fy: storedNode('a')!.fy };
		chooseLayout('grid'); // moves a to a grid place
		await waitFor(() => expect(nodeDatum('a').fx).not.toBe(pinned.fx));
		const finishNodes = holdNodes();
		kgRefreshTrigger.update((n) => n + 1);
		await sleep(150);
		chooseLayout('force'); // waits for the refresh

		finishNodes([asset('a'), asset('b'), asset('c')]);
		await waitFor(() => expect(nodeDatum('a').fx).toBe(pinned.fx));

		expect(storedNode('a')).toMatchObject(pinned);
		expect(nodeDatum('a')).toMatchObject(pinned);
	});

	it('keeps where a pinned node is being dragged when force is drawn before the drag ends', async () => {
		await addNodes('a', 'b', 'c');
		await sleep(300);
		drag('a', 15, 25, true); // pinned under force
		chooseLayout('grid');
		await waitFor(() => expect(nodeDatum('c').fx).not.toBeNull());
		const finishNodes = holdNodes();
		kgRefreshTrigger.update((n) => n + 1);
		await sleep(150);
		chooseLayout('force'); // waits for the refresh
		const cell = { x: nodeDatum('a').x!, y: nodeDatum('a').y! };
		const dragged = drawnNode('a');
		touch('touchstart', 'a', 1, 0, 0);
		touch('touchmove', 'a', 1, 30, 20);
		const moved = { fx: cell.x + 30, fy: cell.y + 20 };

		finishNodes([asset('a'), asset('b'), asset('c')]); // force is drawn mid-drag
		await waitFor(() => expect(drawnNode('a')).not.toBe(dragged));

		expect(storedNode('a')).toMatchObject(moved);
		expect(nodeDatum('a')).toMatchObject(moved);
		dragged.dispatchEvent(
			Object.assign(new Event('touchend', { bubbles: true }), {
				changedTouches: [{ identifier: 1, clientX: 30, clientY: 20 }]
			})
		);
	});

	it('keeps a pinned node where it is pinned', async () => {
		await addNodes('a', 'b');
		await sleep(300);
		chooseLayout('grid');
		await waitFor(() => expect(nodeDatum('a').fx).not.toBeNull());
		drag('a', 15, 25, true); // Shift-drag pins a under the grid
		const pinned = { fx: storedNode('a')!.fx, fy: storedNode('a')!.fy };

		chooseLayout('force');

		expect(nodeDatum('a')).toMatchObject({ ...pinned, x: pinned.fx, y: pinned.fy });
	});
});

describe('canvas page pins by double-click (FE-30)', () => {
	beforeEach(async () => {
		await mountCanvas();
		await addNodes('a', 'b');
		await sleep(50);
	});

	/** Double-clicks the shape of a drawn node (the event bubbles to the node's group). */
	function doubleClick(id: string) {
		const shape = drawnNode(id).querySelector('circle, rect')!;
		shape.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
	}

	it('pins a node on its first double-click and unpins it on the next', async () => {
		doubleClick('a');
		const { x, y } = nodeDatum('a');
		expect(nodeDatum('a')).toMatchObject({ fx: x, fy: y, isPinned: true });
		expect(storedNode('a')).toMatchObject({ fx: x, fy: y });
		expect(drawnNode('a').querySelector('.pin-indicator')).not.toBeNull();

		doubleClick('a');
		expect(nodeDatum('a')).toMatchObject({ fx: null, fy: null, isPinned: false });
		expect(storedNode('a')).toMatchObject({ fx: null, fy: null });
		expect(drawnNode('a').querySelector('.pin-indicator')).toBeNull();
	});

	it('keeps a node pinned by double-click after a reload of the graph', async () => {
		doubleClick('a');
		const pinned = { fx: nodeDatum('a').fx, fy: nodeDatum('a').fy };

		await refreshWith([asset('a'), asset('b')], [relationship('r1', 'a', 'b')]);
		await waitFor(() => expect(drawnLinkIds()).toEqual(['relationship-r1']));

		expect(storedNode('a')).toMatchObject(pinned);
		expect(nodeDatum('a')).toMatchObject({ ...pinned, isPinned: true });
		expect(drawnNode('a').querySelector('.pin-indicator')).not.toBeNull();
		expect(nodeDatum('b').fx ?? null).toBeNull();
	});

	it('restores a pinned node when the page is opened again', async () => {
		doubleClick('a');
		const kept = get(states.nodesState.visualizableNodes);
		const pinned = { fx: storedNode('a')!.fx, fy: storedNode('a')!.fy };
		cleanup();

		// The states outlive the page (the root layout holds them): open it on the same nodes
		({ container } = render(CanvasPageHarness, {
			props: {
				onStates: (s: States) => {
					states = s;
					s.nodesState.visualizableNodes.set(kept);
				}
			}
		}));
		await waitFor(() => expect(drawnNodeIds()).toEqual(['a', 'b']));

		expect(nodeDatum('a')).toMatchObject({ ...pinned, isPinned: true });
		expect(drawnNode('a').querySelector('.pin-indicator')).not.toBeNull();
	});

	it('pins a node a fixed layout holds and keeps the pin under force', async () => {
		chooseLayout('grid');
		await sleep(50);
		doubleClick('a');
		const pinned = { fx: nodeDatum('a').fx, fy: nodeDatum('a').fy };
		expect(nodeDatum('a')).toMatchObject({ ...pinned, isPinned: true });
		expect(storedNode('a')).toMatchObject(pinned);
		expect(storedNode('b')?.fx ?? null).toBeNull();

		chooseLayout('force');
		await waitFor(() => expect(nodeDatum('b').fx ?? null).toBeNull());
		expect(nodeDatum('a')).toMatchObject({ ...pinned, isPinned: true });
	});

	it('unpins a node in a fixed layout without letting the layout go', async () => {
		chooseLayout('grid');
		await sleep(50);
		doubleClick('a');
		const held = { fx: nodeDatum('a').fx, fy: nodeDatum('a').fy };
		doubleClick('a');

		expect(nodeDatum('a')).toMatchObject({ ...held, isPinned: false });
		expect(storedNode('a')).toMatchObject({ fx: null, fy: null });
	});
});

describe('canvas page selection highlight (F18.11)', () => {
	beforeEach(async () => {
		selectedNodes.set([]);
		await mountCanvas();
		await addNodes('a', 'b');
	});

	afterEach(() => selectedNodes.set([]));

	/** The stroke of a drawn node's shape: colour, width, opacity. */
	const stroke = (id: string) => {
		const shape = drawnNode(id).querySelector('.node-circle')!;
		return ['stroke', 'stroke-width', 'stroke-opacity'].map((a) => shape.getAttribute(a));
	};
	const gold = ['#ffd700', '5', '1'];
	const plain = ['#ffffff', '1.5', '0.6'];

	it('draws a node that stays selected gold when the page is opened again', async () => {
		selectedNodes.set(['a']);
		expect(stroke('a')).toEqual(gold);
		const kept = get(states.nodesState.visualizableNodes);
		cleanup();

		// In-app navigation: the states and the selection outlive the page
		({ container } = render(CanvasPageHarness, {
			props: {
				onStates: (s: States) => {
					states = s;
					s.nodesState.visualizableNodes.set(kept);
				}
			}
		}));
		await waitFor(() => expect(drawnNodeIds()).toEqual(['a', 'b']));

		expect(get(selectedNodes)).toEqual(['a']);
		expect(stroke('a')).toEqual(gold);
		expect(stroke('b')).toEqual(plain);
	});

	it('draws a node that stays selected gold after a refresh redraws the graph', async () => {
		selectedNodes.set(['b']);
		await refreshWith([asset('a'), asset('b')], [relationship('r1', 'a', 'b')]);
		await waitFor(() => expect(drawnLinkIds()).toEqual(['relationship-r1']));

		expect(get(selectedNodes)).toEqual(['b']);
		expect(stroke('b')).toEqual(gold);
		expect(stroke('a')).toEqual(plain);
	});
});
