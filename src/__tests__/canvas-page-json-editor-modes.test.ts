import { describe, it, expect, vi, beforeAll, beforeEach, afterAll, afterEach } from 'vitest';
import { render, waitFor, cleanup, fireEvent } from '@testing-library/svelte';
import { get, type Writable } from 'svelte/store';
import {
	backendNodesData,
	canvasDataLoadedForWorkspace,
	nodeClasses,
	rightPanelState,
	selectedNodes,
	selectedWorkspace
} from '$lib/stores';

// F17.1 and F17.2: the canvas's Data Inspector in table mode, and after a switch between its
// modes. The inspector is svelte-jsoneditor's real JSONEditor (a stand-in that records calls
// can't tell whether the editor honours them).

vi.mock('../routes/canvas/RightPanel.svelte', async () => import('./harness/Empty.svelte'));

const backend = vi.hoisted(() => ({
	getAllNodes: vi.fn(),
	getAllRelationships: vi.fn(),
	getNodesByClass: vi.fn()
}));
vi.mock('$apis/sindit-backend/kg', () => backend);

import CanvasPageHarness from './harness/CanvasPageHarness.svelte';

const BASE = process.env.PUBLIC_SINDIT_BACKEND_API_BASE_URI ?? 'http://';
// small (under svelte-jsoneditor's 10 KB, below which a tree mounted with it expands it all),
// with a nested object and array in every item
const asset = (id: string) => ({
	uri: `${BASE}${id}`,
	class_uri: nodeClasses.AbstractAsset,
	label: `Asset ${id}`,
	assetProperties: [],
	meta: { owner: 'o', tags: ['t'] }
});

let container: HTMLElement;
// The loaded nodes the root layout's states hold, which outlive the page
let keptNodes: unknown[] = [];
const inspector = () => container.querySelector('.json-editor .jse-contents')!;
// the gutter numbers of the table rows with a highlighted cell
const highlightedRows = () =>
	[...inspector().querySelectorAll('.jse-table-row')]
		.filter((row) => row.querySelector('.jse-selected-value'))
		.map((row) => row.querySelector('.jse-table-cell-gutter')!.textContent!.trim());
// the uri shown in each table row with a highlighted cell
const highlightedUris = () =>
	[...inspector().querySelectorAll('.jse-table-row')]
		.filter((row) => row.querySelector('.jse-selected-value'))
		.map((row) => row.querySelector('td.jse-table-cell')!.textContent!.trim());
const sortBy = async (column: string) => {
	const header = [...inspector().querySelectorAll<HTMLElement>('.jse-column-header')].find((h) =>
		h.textContent!.trim().startsWith(column)
	)!;
	await fireEvent.click(header);
};
const highlighted = () => inspector().querySelectorAll('[class*="jse-selected"]').length;
// the JSON pointers of the tree's expanded objects and arrays
const expanded = () =>
	[...inspector().querySelectorAll('.jse-json-node.jse-expanded')].map((node) =>
		decodeURIComponent(node.getAttribute('data-path')!)
	);
const showMode = async (mode: 'tree' | 'table') => {
	const button = [...container.querySelectorAll<HTMLButtonElement>('.json-editor button')].find(
		(b) => b.textContent!.trim() === mode
	)!;
	await fireEvent.click(button);
	await waitFor(() =>
		expect(container.querySelector(`.json-editor .jse-${mode}-mode`)).toBeTruthy()
	);
};

async function openCanvas(ids = ['ws/a', 'ws/b', 'ws/c']) {
	backend.getAllNodes.mockResolvedValue(ids.map(asset));
	selectedWorkspace.set('ws');
	({ container } = render(CanvasPageHarness, {
		props: {
			onStates: (s: States) => {
				nodesState = s.nodesState;
			}
		}
	}));
	await waitFor(() => expect(get(canvasDataLoadedForWorkspace)).toBe('ws'));
	await waitFor(() => expect(get(backendNodesData)).toHaveLength(ids.length));
	await waitFor(() => expect(container.querySelector('.json-editor .jse-tree-mode')).toBeTruthy());
}

type States = { nodesState: { visualizableNodes: Writable<unknown[]> } };
let nodesState: States['nodesState'];

// Leave the canvas and come back by in-app navigation: the stores still hold the graph, so the
// page opens without loading it again
async function reopenCanvas() {
	keptNodes = get(nodesState.visualizableNodes);
	cleanup();
	({ container } = render(CanvasPageHarness, {
		props: {
			onStates: (s: States) => {
				nodesState = s.nodesState;
				s.nodesState.visualizableNodes.set(keptNodes);
			}
		}
	}));
	await waitFor(() => expect(container.querySelector('.json-editor .jse-tree-mode')).toBeTruthy());
}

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
	vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
	// jsdom has none; table mode measures its rows with one
	vi.stubGlobal(
		'ResizeObserver',
		class {
			observe() {}
			unobserve() {}
			disconnect() {}
		}
	);
	localStorage.clear();
	selectedNodes.set([]);
	selectedWorkspace.set('');
	canvasDataLoadedForWorkspace.set('');
	backendNodesData.set([]);
	rightPanelState.set({ type: null, mode: 'create' });
	backend.getAllNodes.mockReset();
	backend.getAllRelationships.mockReset().mockResolvedValue([]);
	backend.getNodesByClass.mockReset().mockResolvedValue([]);
});

afterEach(() => {
	cleanup();
	selectedNodes.set([]);
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe('canvas Data Inspector in table mode, real editor (F17.1)', () => {
	it("highlights the selected node's row, and nothing once it is deselected", async () => {
		await openCanvas();
		await showMode('table');
		expect(highlightedRows()).toEqual([]);
		selectedNodes.set([`${BASE}ws/b`]);
		await waitFor(() => expect(highlightedRows()).toEqual(['1']));
		selectedNodes.set([]);
		await waitFor(() => expect(highlighted()).toBe(0));
	});

	it('highlights the node selected, not the row at its index, once the table is sorted', async () => {
		// jsdom has none; the table scrolls to the top after sorting
		Element.prototype.scrollTo ??= () => {};
		await openCanvas(['ws/c', 'ws/a', 'ws/b']);
		await showMode('table');
		await sortBy('label');
		await waitFor(() => expect(inspector().textContent).toMatch(/ws\/a.*ws\/b.*ws\/c/s));
		selectedNodes.set([`${BASE}ws/b`]);
		await waitFor(() => expect(highlightedUris()).toEqual([`${BASE}ws/b`]));
		// and the tree shown next opens that node, now at index 1
		await showMode('tree');
		await waitFor(() => expect(expanded()).toEqual(['', '/1']));
	});

	it('finds the node past an entry that is not a node (an edit in the inspector)', async () => {
		await openCanvas();
		await showMode('table');
		backendNodesData.set([null, ...get(backendNodesData)]);
		await waitFor(() => expect(inspector().querySelectorAll('.jse-table-row').length).toBe(5));
		selectedNodes.set([`${BASE}ws/b`]);
		await waitFor(() => expect(highlightedUris()).toEqual([`${BASE}ws/b`]));
	});

	it('highlights the row of a node selected before the table is shown', async () => {
		await openCanvas();
		selectedNodes.set([`${BASE}ws/c`]);
		await waitFor(() => expect(highlighted()).toBeGreaterThan(0));
		await showMode('table');
		await waitFor(() => expect(highlightedRows()).toEqual(['2']));
	});
});

describe('canvas Data Inspector after a switch from table to tree, real editor (F17.2)', () => {
	it("expands only the selected node's path", async () => {
		await openCanvas();
		selectedNodes.set([`${BASE}ws/b`]);
		await waitFor(() => expect(expanded()).toEqual(['', '/1']));
		await showMode('table');
		await showMode('tree');
		await waitFor(() => expect(expanded()).toEqual(['', '/1']));
		// and still highlights it
		expect(highlighted()).toBeGreaterThan(0);
	});

	it('shows a selected node past the first 100', async () => {
		await openCanvas(Array.from({ length: 101 }, (_, i) => `ws/n${i}`));
		selectedNodes.set([`${BASE}ws/n100`]);
		await waitFor(() => expect(expanded()).toEqual(['', '/100']));
		await showMode('table');
		await showMode('tree');
		await waitFor(() => expect(expanded()).toEqual(['', '/100']));
		expect(inspector().textContent).toContain('Asset ws/n100');
		expect(highlighted()).toBeGreaterThan(0);
	});

	it('keeps the tree collapsed when a node was deselected in the table just before', async () => {
		await openCanvas();
		await showMode('table');
		selectedNodes.set([`${BASE}ws/b`]);
		selectedNodes.set([]);
		await showMode('tree');
		// past the page's delayed scroll to a selection (100 ms)
		await new Promise((resolve) => setTimeout(resolve, 300));
		expect(expanded()).toEqual(['']);
	});

	it('expands no item when nothing is selected', async () => {
		await openCanvas();
		expect(expanded()).toEqual(['']);
		await showMode('table');
		await showMode('tree');
		await waitFor(() => expect(expanded()).toEqual(['']));
	});
});

describe('canvas Data Inspector when the canvas is opened again (F18.6)', () => {
	it('shows only the top level, as on a full load', async () => {
		await openCanvas();
		expect(expanded()).toEqual(['']);
		await reopenCanvas();
		await waitFor(() => expect(expanded()).toEqual(['']));
		expect(backend.getAllNodes).toHaveBeenCalledTimes(1);
	});

	it('opens only the path to the selected node', async () => {
		await openCanvas();
		selectedNodes.set([`${BASE}ws/b`]);
		await waitFor(() => expect(expanded()).toEqual(['', '/1']));
		await reopenCanvas();
		await waitFor(() => expect(expanded()).toEqual(['', '/1']));
		expect(highlighted()).toBeGreaterThan(0);
	});

	it('shows only the top level when the inspector is closed and opened again', async () => {
		await openCanvas();
		await fireEvent.click(container.querySelector<HTMLElement>('[title="Hide Inspector"]')!);
		await waitFor(() => expect(container.querySelector('.json-editor')).toBeNull());
		await fireEvent.click(container.querySelector<HTMLElement>('[title="Show Inspector"]')!);
		await waitFor(() =>
			expect(container.querySelector('.json-editor .jse-tree-mode')).toBeTruthy()
		);
		await waitFor(() => expect(expanded()).toEqual(['']));
	});
});

describe('canvas Data Inspector in table mode, horizontal scroll (F17.7)', () => {
	// jsdom lays nothing out and keeps no scroll position: the table's viewport is 300 px wide,
	// its uri cells start right of it, and the viewport keeps the scroll it is given
	function layOut(contents: Element) {
		const scroll = { left: 0, top: 0 };
		Object.defineProperties(contents, {
			scrollLeft: { get: () => scroll.left, set: (v: number) => (scroll.left = v) },
			scrollTop: { get: () => scroll.top, set: (v: number) => (scroll.top = v) }
		});
		(contents as HTMLElement).scrollTo = ((x: number, y: number) => {
			scroll.left = x;
			scroll.top = y;
		}) as never;
		const box = (left: number, right: number, top: number, bottom: number) =>
			({ left, right, top, bottom, width: right - left, height: bottom - top }) as DOMRect;
		const rect = Element.prototype.getBoundingClientRect;
		vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
			this: Element
		) {
			if (this === contents) return box(0, 300, 0, 400);
			// a uri cell: the row's index from its path ("/25/uri"), rows 20 px high
			const path = decodeURIComponent(this.getAttribute('data-path') ?? '');
			const row = Number(path.match(/^\/(\d+)\/uri$/)?.[1]);
			if (!isNaN(row)) return box(500, 900, row * 20 - scroll.top, row * 20 + 20 - scroll.top);
			return rect.call(this);
		});
		return scroll;
	}

	it('scrolls to the selected row without scrolling the table sideways', async () => {
		await openCanvas(Array.from({ length: 30 }, (_, i) => `ws/n${i}`));
		await showMode('table');
		const scroll = layOut(inspector());

		selectedNodes.set([`${BASE}ws/n25`]);

		await waitFor(() => expect(highlightedUris()).toEqual([`${BASE}ws/n25`]));
		// the page's delayed scroll (100 ms), then the editor's animated one (300 ms)
		await new Promise((resolve) => setTimeout(resolve, 800));
		// the row in the 400 px high viewport, below the table's header row
		const cell = [...inspector().querySelectorAll('td[data-path]')].find(
			(td) => decodeURIComponent(td.getAttribute('data-path')!) === '/25/uri'
		)!;
		const { top, bottom } = cell.getBoundingClientRect();
		expect(top).toBeGreaterThan(0);
		expect(bottom).toBeLessThanOrEqual(400);
		expect(scroll.left).toBe(0);
	});
});
