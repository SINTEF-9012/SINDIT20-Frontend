import { describe, it, expect, vi, beforeAll, beforeEach, afterAll, afterEach } from 'vitest';
import { render, waitFor, cleanup } from '@testing-library/svelte';
import { get } from 'svelte/store';
import type { AbstractAsset } from '$lib/types';
import {
	canvasDataLoadedForWorkspace,
	kgRefreshLoaded,
	kgRefreshTrigger,
	selectedWorkspace
} from '$lib/stores';
import { canvasLayoutBounds } from '$lib/utils/canvas-layout-bounds';
import { pinsKey, startPinsSignIn } from '$lib/utils/canvas-pins';
import type { AuthState } from '$lib/components/states/auth.svelte';
import { storedProfile } from './harness/stored-profile';

// F8.1: a first load in the force layout spreads the nodes in two dimensions. The canvas
// sits between the tools and the inspector; at 1400 px the drawing area is 740 × 677
// (measured), narrower than the old bounds' paddings for the panels, so every node was held
// on one vertical line.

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
			beforeWrite();
			for (const node of nodes) nodesState.addVisualizableNode({ ...node });
			return { failedProperties: 0 };
		}
	)
}));

import CanvasPageHarness from './harness/CanvasPageHarness.svelte';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function asset(
	id: string,
	position?: { x: number; y: number },
	name = `Asset ${id}`
): AbstractAsset {
	return {
		id,
		...(position ? { position } : {}),
		uri: `http://${id}`,
		nodeName: name,
		description: '',
		nodeType: 'AbstractAsset',
		assetProperties: []
	} as unknown as AbstractAsset;
}

type Datum = { id: string; x?: number; y?: number; fx?: number | null; fy?: number | null };
const datum = (el: Element) => (el as unknown as { __data__: Datum }).__data__;

let container: HTMLElement;
const drawn = () =>
	Array.from(container.querySelectorAll('svg.d3-force-graph g.node')).map((el) => datum(el));
const node = (id: string) => drawn().find((d) => d.id === id)!;
/** Where the nodes are drawn (their `translate` on screen, after the simulation's ticks). */
const rendered = () =>
	Array.from(container.querySelectorAll('svg.d3-force-graph g.node')).map((el) => {
		const m = /translate\(([-\d.e]+),\s*([-\d.e]+)\)/.exec(el.getAttribute('transform') ?? '');
		return { x: Number(m?.[1]), y: Number(m?.[2]) };
	});

// The drawing area at a 1400 × 900 window; jsdom lays nothing out
const AREA = { width: 740, height: 677 };
const svgLength = { get: () => ({ baseVal: { value: 800 } }), configurable: true };

beforeAll(() => {
	Object.defineProperty(Element.prototype, 'clientWidth', {
		get: () => AREA.width,
		configurable: true
	});
	Object.defineProperty(Element.prototype, 'clientHeight', {
		get: () => AREA.height,
		configurable: true
	});
	Object.defineProperty(SVGSVGElement.prototype, 'width', svgLength);
	Object.defineProperty(SVGSVGElement.prototype, 'height', svgLength);
	Object.defineProperty(SVGElement.prototype, 'getBBox', {
		value(this: SVGElement) {
			return { x: 0, y: 0, width: textWidth(this), height: 14 };
		},
		configurable: true
	});
});

afterAll(() => {
	delete (Element.prototype as { clientWidth?: unknown }).clientWidth;
	delete (Element.prototype as { clientHeight?: unknown }).clientHeight;
	delete (SVGSVGElement.prototype as { width?: unknown }).width;
	delete (SVGSVGElement.prototype as { height?: unknown }).height;
	delete (SVGElement.prototype as { getBBox?: unknown }).getBBox;
});

beforeEach(() => {
	vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
	localStorage.clear();
	selectedWorkspace.set('');
	canvasDataLoadedForWorkspace.set('');
	kgRefreshTrigger.set(0);
	kgRefreshLoaded.set(0);
	backend.getAllNodes.mockReset();
	backend.getAllRelationships.mockReset().mockResolvedValue([]);
});

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

/** Opens the canvas on `ids`; signed in as `user` if given (its stored pins apply). */
async function openCanvas(
	ids: string[],
	user?: string,
	starts: Record<string, { x: number; y: number }> = {},
	names: Record<string, string> = {}
) {
	backend.getAllNodes.mockResolvedValue(ids.map((id) => asset(id, starts[id], names[id])));
	selectedWorkspace.set('ws');
	({ container } = render(CanvasPageHarness, {
		props: {
			onStates: (s: { authState: AuthState }) => {
				if (!user) return;
				s.authState.pinsSignIn = startPinsSignIn();
				localStorage.setItem('sindit_auth_user', storedProfile({ username: user }));
				s.authState.user.set({ username: user });
			}
		}
	}));
	await waitFor(() => expect(get(canvasDataLoadedForWorkspace)).toBe('ws'));
	await waitFor(() =>
		expect(
			drawn()
				.map((d) => d.id)
				.sort()
		).toEqual([...ids].sort())
	);
}

function chooseLayout(layout: string) {
	const select = container.querySelector<HTMLSelectElement>('#layout-select')!;
	select.value = layout;
	select.dispatchEvent(new Event('change'));
}

const ASSET_SIZE = 54; // an asset is a 54 px square

/** Pairs of nodes whose squares overlap (apart by less than a square on both axes). */
function overlapping(nodes: { x: number; y: number }[]) {
	const pairs: [number, number][] = [];
	for (let i = 0; i < nodes.length; i++)
		for (let j = i + 1; j < nodes.length; j++)
			if (
				Math.abs(nodes[i].x - nodes[j].x) < ASSET_SIZE &&
				Math.abs(nodes[i].y - nodes[j].y) < ASSET_SIZE
			)
				pairs.push([i, j]);
	return pairs;
}
const IDS = ['a', 'b', 'c', 'd', 'e', 'f'];

describe('canvas force layout spreads the nodes (F8.1)', () => {
	it('spreads a first load in two dimensions without overlap', async () => {
		// Start every node outside the drawing area (left, right, above, below), so only the
		// simulation's ticks can bring them in: a layout that has not ticked fails
		const starts = {
			a: { x: -400, y: 100 },
			b: { x: -100, y: 900 },
			c: { x: 300, y: -300 },
			d: { x: 500, y: 1200 },
			e: { x: 1100, y: 200 },
			f: { x: 1500, y: 600 }
		};
		await openCanvas(IDS, undefined, starts);
		await sleep(1500); // the simulation runs on

		const nodes = rendered();
		for (const { x, y } of nodes) {
			expect(x).toBeGreaterThan(0);
			expect(x).toBeLessThan(AREA.width);
			expect(y).toBeGreaterThan(0);
			expect(y).toBeLessThan(AREA.height);
		}
		expect(new Set(nodes.map((d) => Math.round(d.x))).size).toBeGreaterThan(1);
		expect(new Set(nodes.map((d) => Math.round(d.y))).size).toBeGreaterThan(1);
		expect(overlapping(nodes)).toEqual([]);
	});

	it('keeps the nodes in the drawing area when it is large enough', async () => {
		await openCanvas(['a', 'b']);
		await sleep(500);

		for (const d of drawn()) {
			expect(d.x!).toBeGreaterThan(0);
			expect(d.x!).toBeLessThan(AREA.width);
			expect(d.y!).toBeGreaterThan(0);
			expect(d.y!).toBeLessThan(AREA.height);
		}
	});

	it('leaves a pinned node where it is pinned, outside the bounds too', async () => {
		const pins = { a: { fx: 5, fy: 5 } };
		localStorage.setItem(pinsKey('alice', 'ws'), JSON.stringify({ version: 1, pins }));
		await openCanvas(IDS, 'alice');
		await sleep(300);

		expect(node('a')).toMatchObject({ x: 5, y: 5, fx: 5, fy: 5 });
	});

	it('spreads the nodes again after a fixed layout and back to force', async () => {
		await openCanvas(IDS);
		await sleep(300);
		chooseLayout('grid');
		await sleep(100);
		chooseLayout('force');
		await sleep(1500);

		expect(drawn().every((d) => d.fx == null && d.fy == null)).toBe(true);
		const nodes = rendered();
		expect(new Set(nodes.map((d) => Math.round(d.x))).size).toBeGreaterThan(1);
		expect(overlapping(nodes)).toEqual([]);
	});
});

// F18.4: with about 50 nodes the layout held every node in the drawing area, too small for
// them (a 54 px square and its label, which is wider), so nodes and labels overlapped.

// jsdom measures no text: labels get the widths of a 12 px bold font, a wide "W" included
const GLYPH = (c: string) => (c === 'W' ? 12 : 7);
const textWidth = (el: Element) =>
	Math.max(
		0,
		...Array.from(el.querySelectorAll('tspan'), (t) =>
			Array.from(t.textContent ?? '').reduce((w, c) => w + GLYPH(c), 0)
		)
	);

/** Where each node is drawn and the box around its shape and label (as measured). */
const boxes = () =>
	Array.from(container.querySelectorAll('svg.d3-force-graph g.node')).map((el, i) => {
		const label = el.querySelector('.node-label')!;
		return {
			...rendered()[i],
			w: Math.max(ASSET_SIZE, textWidth(label)),
			h: Math.max(ASSET_SIZE, label.querySelectorAll('tspan').length * 14)
		};
	});

/** The view's zoom: where a point of the graph is drawn in the drawing area. */
function view() {
	const t = container.querySelector('g.graph-container')?.getAttribute('transform') ?? '';
	const tr = /translate\(([-\d.e]+),\s*([-\d.e]+)\)/.exec(t);
	const k = Number(/scale\(([-\d.e]+)\)/.exec(t)?.[1] ?? 1);
	const [tx, ty] = tr ? [Number(tr[1]), Number(tr[2])] : [0, 0];
	return (x: number, y: number) => ({ x: tx + k * x, y: ty + k * y });
}

/** Nodes whose box is not wholly in the drawing area at the view's zoom. */
function outsideView() {
	const at = view();
	return boxes().filter((b) => {
		const a = at(b.x - b.w / 2, b.y - b.h / 2);
		const z = at(b.x + b.w / 2, b.y + b.h / 2);
		return a.x < 0 || a.y < 0 || z.x > AREA.width || z.y > AREA.height;
	}).length;
}

function overlappingBoxes(nodes: { x: number; y: number; w: number; h: number }[]) {
	const pairs: [number, number][] = [];
	for (let i = 0; i < nodes.length; i++)
		for (let j = i + 1; j < nodes.length; j++)
			if (
				Math.abs(nodes[i].x - nodes[j].x) < (nodes[i].w + nodes[j].w) / 2 &&
				Math.abs(nodes[i].y - nodes[j].y) < (nodes[i].h + nodes[j].h) / 2
			)
				pairs.push([i, j]);
	return pairs;
}

/** Waits until no drawn node has moved for 1.5 s (the layout has settled). */
async function settled(timeout = 15000) {
	const deadline = Date.now() + timeout;
	let last = JSON.stringify(rendered());
	let still = 0;
	while (still < 5) {
		if (Date.now() > deadline) throw new Error('the layout did not settle');
		await sleep(300);
		const now = JSON.stringify(rendered());
		still = now === last ? still + 1 : 0;
		last = now;
	}
}

describe('canvas force layout spreads larger graphs (F18.4)', () => {
	const FIFTY = Array.from({ length: 52 }, (_, i) => `n${String(i).padStart(2, '0')}`);
	const fillNames = Object.fromEntries(FIFTY.map((id) => [id, `D1 Fill ${id.slice(1)}`]));

	it('lays out 52 nodes without overlapping boxes once it settles, all in view', async () => {
		// Every node starts near the middle: the first fit, before they spread, zooms in on them
		const middle = Object.fromEntries(
			FIFTY.map((id, i) => [id, { x: 370 + (i % 8) * 4, y: 338 + Math.floor(i / 8) * 4 }])
		);
		await openCanvas(FIFTY, undefined, middle, fillNames);
		await settled();
		await sleep(1500); // a fit-to-view zoom once it settled

		expect(overlappingBoxes(boxes())).toEqual([]);
		expect(outsideView()).toBe(0);
	}, 30000);

	it('keeps wide labels apart by their measured width', async () => {
		const wide = Object.fromEntries(FIFTY.map((id) => [id, `WWWWWWWWW${id.slice(1)}`]));
		await openCanvas(FIFTY, undefined, {}, wide);
		await settled();

		expect(textWidth(container.querySelector('.node-label')!)).toBeGreaterThan(110);
		expect(overlappingBoxes(boxes())).toEqual([]);
	}, 30000);

	it('cuts a long label to two lines with an ellipsis and keeps the whole name for the tooltip', async () => {
		const long = 'Main circulation pump north wing building 7';
		await openCanvas(['a', 'b'], undefined, {}, { a: long });
		await settled();

		const label = (id: string) =>
			Array.from(
				container
					.querySelectorAll('svg.d3-force-graph g.node')
					[drawn().findIndex((d) => d.id === id)].querySelectorAll('.node-label tspan'),
				(t) => t.textContent
			);
		expect(label('a')).toEqual(['Main', 'circulation…']);
		expect(label('b')).toEqual(['Asset b']);

		// Hovering the settled node shows its whole name in the tooltip
		const el = container.querySelectorAll('svg.d3-force-graph g.node')[
			drawn().findIndex((d) => d.id === 'a')
		];
		el.dispatchEvent(new MouseEvent('mouseenter'));
		await waitFor(() =>
			expect(container.querySelector('.graph-tooltip .tooltip-title')?.textContent).toBe(long)
		);
	}, 30000);
});

describe('canvasLayoutBounds', () => {
	it('keeps a margin plus the node radius inside the drawing area', () => {
		expect(canvasLayoutBounds(1000, 800, 30)).toEqual({ minX: 70, maxX: 930, minY: 70, maxY: 730 });
	});

	it('never collapses an axis: a small area gets bounds of a minimum size around its centre', () => {
		const b = canvasLayoutBounds(200, 100, 30);
		expect(b.maxX - b.minX).toBeGreaterThanOrEqual(400);
		expect(b.maxY - b.minY).toBeGreaterThanOrEqual(400);
		expect((b.minX + b.maxX) / 2).toBe(100);
		expect((b.minY + b.maxY) / 2).toBe(50);
	});

	it('grows around the same centre, in the same proportions, to the area a graph needs', () => {
		const plain = canvasLayoutBounds(1000, 800, 30);
		const b = canvasLayoutBounds(1000, 800, 30, 4 * 860 * 660);
		expect(b.maxX - b.minX).toBeCloseTo(2 * 860);
		expect(b.maxY - b.minY).toBeCloseTo(2 * 660);
		expect((b.minX + b.maxX) / 2).toBe(500);
		expect((b.minY + b.maxY) / 2).toBe(400);
		expect(canvasLayoutBounds(1000, 800, 30, 860 * 660 - 1)).toEqual(plain);
	});
});
