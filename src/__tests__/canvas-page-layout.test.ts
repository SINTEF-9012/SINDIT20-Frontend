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
import {
	canvasLayoutBounds,
	centringStrengths,
	fitBounds,
	FIT_MARGIN,
	LAYOUT_FILL
} from '$lib/utils/canvas-layout-bounds';
import { pinsKey, startPinsSignIn } from '$lib/utils/canvas-pins';
import { panelsThatFit, rightPanelsOverlay } from '$lib/utils/canvas-panels';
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

/** Nodes whose box is not wholly in the drawing area at the view's zoom (or at `at`). */
function outsideView(at = view()) {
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

// F18.8: with 52 nodes F18.4's layout pushed many nodes onto its bounds' frame (they share the
// outermost x or y) and left the middle sparser.

/** Nodes on the layout's frame: at the outermost x or y of all nodes, as the bounds hold them. */
function onFrame(nodes: { x: number; y: number }[]) {
	const xs = nodes.map((d) => d.x);
	const ys = nodes.map((d) => d.y);
	const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
	return nodes.filter((d) => d.x - x0 < 0.5 || x1 - d.x < 0.5 || d.y - y0 < 0.5 || y1 - d.y < 0.5)
		.length;
}

/** Nodes in the middle quarter of the area the nodes take (half its width, half its height). */
function inMiddle(nodes: { x: number; y: number }[]) {
	const xs = nodes.map((d) => d.x);
	const ys = nodes.map((d) => d.y);
	const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
	return nodes.filter(
		(d) =>
			Math.abs(d.x - (x0 + x1) / 2) < (x1 - x0) / 4 && Math.abs(d.y - (y0 + y1) / 2) < (y1 - y0) / 4
	).length;
}

describe('canvas force layout fills the middle as well as the edges (F18.8)', () => {
	const FIFTY = Array.from({ length: 52 }, (_, i) => `n${String(i).padStart(2, '0')}`);
	const names = Object.fromEntries(
		FIFTY.map((id, i) => [
			id,
			[`Main circulation pump ${i}`, `urn:samm:sindit.sintef.no:1.0.0#Pump${i}`, `Pump ${i}`][i % 3]
		])
	);

	// Fixed starting points scattered over the drawing area, so a failure can be replayed
	let seed = 1;
	const next = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
	const scattered = () => {
		seed = 1;
		return Object.fromEntries(
			FIFTY.map((id) => [id, { x: 100 + next() * 540, y: 100 + next() * 477 }])
		);
	};

	/** Evenly spread, a quarter of the area holds about a quarter of the nodes (13). */
	function expectEvenSpread() {
		const nodes = rendered();
		expect(onFrame(nodes)).toBeLessThanOrEqual(8);
		expect(inMiddle(nodes)).toBeGreaterThanOrEqual(10);
		expect(overlappingBoxes(boxes())).toEqual([]);
	}

	it('spreads 52 nodes evenly: few on the frame, a fair share in the middle, no overlaps', async () => {
		await openCanvas(FIFTY, undefined, scattered(), names);
		await settled();
		await sleep(1500); // a fit-to-view zoom once it settled

		expectEvenSpread();
		expect(outsideView()).toBe(0);
	}, 30000);

	it('spreads them evenly in a drawing area that narrows while the layout runs', async () => {
		await openCanvas(FIFTY, undefined, scattered(), names);
		AREA.width = 400; // e.g. a panel opens beside the canvas
		try {
			await settled();
			expectEvenSpread();
		} finally {
			AREA.width = 740;
		}
	}, 30000);
});

// F18.10: fit-to-view padded the nodes' centres by 15 % of the drawing area's smaller side; on a
// narrow canvas that is less than half a wide label, so labels at the edge were cut off.
describe('fit-to-view keeps every label in view (F18.10)', () => {
	const SIX = ['a', 'b', 'c', 'd', 'e', 'f'];
	// Twelve W's on each line: a label about 144 px wide, wider than twice the padding
	const wide = Object.fromEntries(SIX.map((id) => [id, `WWWWWWWWWWWW WWWWWWWWWWW${id}`]));

	it('fits wide labels into a narrow canvas', async () => {
		AREA.width = 240;
		try {
			await openCanvas(SIX, undefined, {}, wide);
			await settled();
			await sleep(1500); // a fit-to-view zoom once it settled

			expect(textWidth(container.querySelector('.node-label')!)).toBeGreaterThan(130);
			expect(outsideView()).toBe(0);
		} finally {
			AREA.width = 740;
		}
	}, 30000);

	it('fits the view again once the layout settles if a box is outside the first fit', async () => {
		const starts = Object.fromEntries(SIX.map((id, i) => [id, { x: 200 + i * 70, y: 300 }]));
		await openCanvas(SIX, undefined, starts, wide);
		await sleep(1700); // the first fit has zoomed (300 ms, then a 1.2 s zoom)
		const firstFit = view();
		AREA.width = 400; // e.g. a panel opens beside the canvas: the first fit's view is too wide
		try {
			await settled();
			await sleep(1500); // a fit-to-view zoom once it settled

			// The settled boxes: outside the first fit's view, all inside the view now
			expect(outsideView(firstFit)).toBeGreaterThan(0);
			expect(outsideView()).toBe(0);
		} finally {
			AREA.width = 740;
		}
	}, 30000);

	it('zooms out below 30 % when the nodes need it', async () => {
		// Pinned in a row 1500 wide: a 240 px canvas shows them at about 15 %
		const pins = Object.fromEntries(SIX.map((id, i) => [id, { fx: i * 300, fy: 300 }]));
		localStorage.setItem(pinsKey('alice', 'ws'), JSON.stringify({ version: 1, pins }));
		AREA.width = 240;
		try {
			await openCanvas(SIX, 'alice');
			await sleep(1700); // the fit (300 ms, then a 1.2 s zoom)

			expect(outsideView()).toBe(0);
		} finally {
			AREA.width = 740;
		}
	}, 30000);
});

describe('the canvas page in narrow windows (F18.12)', () => {
	// The window's width (jsdom: 1024), and the drawing area's size observers (jsdom has none)
	const width = Object.getOwnPropertyDescriptor(window, 'innerWidth');
	let observed: (() => void)[] = [];
	beforeEach(() => {
		observed = [];
		vi.stubGlobal(
			'ResizeObserver',
			class {
				constructor(callback: () => void) {
					observed.push(callback);
				}
				observe() {}
				disconnect() {}
			}
		);
	});
	afterEach(() => {
		vi.unstubAllGlobals();
		if (width) Object.defineProperty(window, 'innerWidth', width);
		AREA.width = 740;
	});
	function windowWidth(px: number, resize = true) {
		Object.defineProperty(window, 'innerWidth', { value: px, configurable: true, writable: true });
		if (resize) window.dispatchEvent(new Event('resize'));
	}
	/** The drawing area changes size: the observers see it. */
	function drawingArea(px: number) {
		AREA.width = px;
		for (const callback of observed) callback();
	}
	const button = (title: string) => container.querySelector(`button[title="${title}"]`);
	const inspector = () => container.querySelector('.json-editor-scroll');

	it('opens both panels where the canvas keeps room beside them', async () => {
		windowWidth(1400, false);
		await openCanvas(IDS);

		expect(inspector()).not.toBeNull();
		expect(button('Collapse Sidebar')).not.toBeNull();
	});

	it('starts with the inspector hidden and the tools collapsed in a narrow window', async () => {
		windowWidth(500, false);
		await openCanvas(IDS);

		expect(inspector()).toBeNull();
		expect(button('Show Inspector')).not.toBeNull();
		expect(button('Expand Sidebar')).not.toBeNull();
	});

	it('lays the panels opened in a narrow window over the canvas, beside it in a wide one', async () => {
		windowWidth(500, false);
		await openCanvas(IDS);
		(button('Show Inspector') as HTMLButtonElement).click();
		(button('Expand Sidebar') as HTMLButtonElement).click();
		await waitFor(() => expect(inspector()).not.toBeNull());

		expect(container.querySelector('.main-columns')!.classList).toContain('overlay-right');
		expect(inspector()!.classList).toContain('overlay');
		expect(container.querySelector('.toolbox-sidebar-container')!.classList).toContain('overlay');

		windowWidth(1400);
		await waitFor(() =>
			expect(container.querySelector('.main-columns')!.classList).not.toContain('overlay-right')
		);
		expect(inspector()!.classList).not.toContain('overlay');
		expect(container.querySelector('.toolbox-sidebar-container')!.classList).not.toContain(
			'overlay'
		);
	});

	it('closes a panel when the window narrows past its width, not one opened again', async () => {
		windowWidth(1400, false);
		await openCanvas(IDS);

		windowWidth(768);
		await waitFor(() => expect(inspector()).toBeNull());
		expect(button('Collapse Sidebar')).not.toBeNull();

		(button('Show Inspector') as HTMLButtonElement).click();
		await waitFor(() => expect(inspector()).not.toBeNull());
		windowWidth(760);
		windowWidth(500);
		await waitFor(() => expect(button('Expand Sidebar')).not.toBeNull());
		expect(inspector()).not.toBeNull();
	});

	it('fits the view again when the drawing area narrows after the layout settled', async () => {
		const wide = Object.fromEntries(IDS.map((id) => [id, `WWWWWWWWWWWW WWWWWWWWWWW${id}`]));
		await openCanvas(IDS, undefined, {}, wide);
		await settled();
		await sleep(1500); // a fit-to-view zoom once it settled
		expect(outsideView()).toBe(0);

		drawingArea(300);
		expect(outsideView()).toBeGreaterThan(0);
		await sleep(1800); // 150 ms, the fit's 50 ms, then its 1.2 s zoom

		expect(outsideView()).toBe(0);
	}, 30000);

	it('keeps a view the user zoomed to after a resize while the layout ran', async () => {
		const wide = Object.fromEntries(IDS.map((id) => [id, `WWWWWWWWWWWW WWWWWWWWWWW${id}`]));
		const starts = Object.fromEntries(IDS.map((id, i) => [id, { x: 200 + i * 70, y: 300 }]));
		await openCanvas(IDS, undefined, starts, wide);
		await sleep(1700); // the first fit has zoomed (300 ms, then a 1.2 s zoom); the layout runs
		drawingArea(300);
		await sleep(200); // the resize asks for a fit once the layout settles
		const svg = container.querySelector('svg.d3-force-graph')!;
		svg.dispatchEvent(new WheelEvent('wheel', { deltaY: -200, clientX: 100, clientY: 100 }));
		await sleep(200);
		const zoomed = container.querySelector('g.graph-container')!.getAttribute('transform');

		await settled();
		await sleep(1500);

		expect(outsideView()).toBeGreaterThan(0);
		expect(container.querySelector('g.graph-container')!.getAttribute('transform')).toBe(zoomed);
	}, 30000);

	it('keeps the view the user zoomed to', async () => {
		await openCanvas(IDS);
		await settled();
		await sleep(1500);
		const svg = container.querySelector('svg.d3-force-graph')!;
		const fitted = container.querySelector('g.graph-container')!.getAttribute('transform');
		svg.dispatchEvent(new WheelEvent('wheel', { deltaY: -200, clientX: 100, clientY: 100 }));
		await sleep(200);
		const zoomed = container.querySelector('g.graph-container')!.getAttribute('transform');
		expect(zoomed).not.toBe(fitted);

		drawingArea(300);
		await sleep(1800);

		expect(container.querySelector('g.graph-container')!.getAttribute('transform')).toBe(zoomed);
	}, 30000);
});

describe('rightPanelsOverlay', () => {
	it('lays the inspector and Edit Node over the canvas below 600 px', () => {
		expect(rightPanelsOverlay(599, 60, 1)).toBe(true);
		expect(rightPanelsOverlay(360, 60, 2)).toBe(true);
	});

	it('from 600 px, where beside a 200 px canvas they would get less than 240 px each', () => {
		// 600 px, tools expanded: 120 px for the panels
		expect(rightPanelsOverlay(600, 280, 1)).toBe(true);
		// 768 px, tools expanded: 288 px, one panel fits beside, two do not
		expect(rightPanelsOverlay(768, 280, 1)).toBe(false);
		expect(rightPanelsOverlay(768, 280, 2)).toBe(true);
		expect(rightPanelsOverlay(780, 60, 2)).toBe(false); // tools collapsed: 245 and 274 px
		expect(rightPanelsOverlay(1000, 280, 2)).toBe(false);
		expect(rightPanelsOverlay(1400, 280, 2)).toBe(false);
	});

	// Beside each other they shrink in proportion to their widths, 340 and 380 px (F18.13)
	it('counts the narrower Edit Node, not an even split, when both are open', () => {
		// 495 px of room: Edit Node 233.8 px, the inspector 261.2 px (measured in Chromium)
		expect(rightPanelsOverlay(975, 280, 2)).toBe(true);
		// 508 px: Edit Node 239.9 px
		expect(rightPanelsOverlay(768, 60, 2)).toBe(true);
		// 510 px: Edit Node 240.8 px
		expect(rightPanelsOverlay(990, 280, 2)).toBe(false);
		// One panel alone gets all the room up to its width
		expect(rightPanelsOverlay(720, 280, 1)).toBe(false); // 240 px
		expect(rightPanelsOverlay(719, 280, 1)).toBe(true);
	});

	it('has nothing to lay over without an open panel or a measured window', () => {
		expect(rightPanelsOverlay(360, 60, 0)).toBe(false);
		expect(rightPanelsOverlay(0, 280, 2)).toBe(false);
	});
});

describe('panelsThatFit', () => {
	it('keeps a panel open only where the canvas keeps MIN_CANVAS_WIDTH beside it', () => {
		expect(panelsThatFit(1400)).toEqual({ toolbox: true, inspector: true });
		expect(panelsThatFit(1000)).toEqual({ toolbox: true, inspector: true });
		expect(panelsThatFit(768)).toEqual({ toolbox: true, inspector: false });
		expect(panelsThatFit(500)).toEqual({ toolbox: false, inspector: false });
		expect(panelsThatFit(360)).toEqual({ toolbox: false, inspector: false });
	});

	it('opens both while the window is not measured', () => {
		expect(panelsThatFit(0)).toEqual({ toolbox: true, inspector: true });
	});
});

describe('centringStrengths', () => {
	const base = { x: 0.03, y: 0.04 };

	it('keeps the base pull where the nodes would not reach the bounds', () => {
		expect(centringStrengths(canvasLayoutBounds(1000, 800, 30), 600, base)).toEqual(base);
	});

	it('pulls a larger graph to an ellipse the size of the bounds, in their proportions', () => {
		// Bounds of 860 × 660: half-axes 1.1 × 430 and 1.1 × 330
		const b = canvasLayoutBounds(1000, 800, 30);
		const [a, c] = [LAYOUT_FILL * 430, LAYOUT_FILL * 330];
		const k = centringStrengths(b, 52 * 600, base);
		expect(k.x).toBeCloseTo((2 * 52 * 600) / (a * (a + c)));
		expect(k.y).toBeCloseTo((2 * 52 * 600) / (c * (a + c)));
		expect(k.y / k.x).toBeCloseTo(430 / 330);
	});

	it('pulls a circle of radius r with Q / r²', () => {
		const k = centringStrengths({ minX: 0, maxX: 1000, minY: 0, maxY: 1000 }, 1e5, base);
		const r = LAYOUT_FILL * 500;
		expect(k.x).toBeCloseTo(1e5 / r ** 2);
		expect(k.y).toBeCloseTo(1e5 / r ** 2);
	});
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

describe('fitBounds', () => {
	const node = (x: number, y: number, halfWidth = 27, halfHeight = 27) => ({
		x,
		y,
		halfWidth,
		halfHeight
	});

	it('pads the centres where the boxes are smaller than the padding', () => {
		expect(fitBounds([node(0, 0), node(300, 200)], 100)).toEqual({
			minX: -100,
			maxX: 400,
			minY: -100,
			maxY: 300
		});
	});

	it('takes a box wider or taller than the padding, with a margin', () => {
		expect(fitBounds([node(0, 0, 72, 27), node(300, 200, 27, 50)], 36)).toEqual({
			minX: -72 - FIT_MARGIN,
			maxX: 336,
			minY: -36,
			maxY: 250 + FIT_MARGIN
		});
	});

	it('has nothing to fit without nodes', () => {
		expect(fitBounds([], 100)).toBeNull();
	});
});
