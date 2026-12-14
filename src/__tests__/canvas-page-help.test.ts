import { describe, it, expect, vi, beforeAll, beforeEach, afterAll, afterEach } from 'vitest';
import { render, waitFor, cleanup, fireEvent, screen } from '@testing-library/svelte';
import { get } from 'svelte/store';
import type { AbstractAsset } from '$lib/types';
import { canvasDataLoadedForWorkspace, rightPanelState, selectedWorkspace } from '$lib/stores';

// F10.5b: the canvas page shows its help behind a "?" button; on the first visit it is open
// and a drag, zoom or click in the graph closes it.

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

const asset = (id: string) =>
	({
		id,
		uri: `http://${id}`,
		nodeName: `Asset ${id}`,
		description: '',
		nodeType: 'AbstractAsset',
		assetProperties: []
	}) as unknown as AbstractAsset;

let container: HTMLElement;
const helpBox = () => container.querySelector<HTMLElement>('#canvas-help')!;

async function openCanvas() {
	backend.getAllNodes.mockResolvedValue([asset('a'), asset('b')]);
	selectedWorkspace.set('ws');
	({ container } = render(CanvasPageHarness, { props: { onStates: () => {} } }));
	await waitFor(() => expect(get(canvasDataLoadedForWorkspace)).toBe('ws'));
	await waitFor(() => expect(container.querySelectorAll('svg g.node')).toHaveLength(2));
}

// d3's zoom reads the svg's size, which jsdom doesn't lay out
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
	localStorage.clear();
	selectedWorkspace.set('');
	canvasDataLoadedForWorkspace.set('');
	rightPanelState.set({ type: null, mode: 'create' });
	backend.getAllNodes.mockReset();
	backend.getAllRelationships.mockReset().mockResolvedValue([]);
});

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

describe('canvas page help (F10.5b)', () => {
	it('is open on the first visit and closes at a press on a node', async () => {
		await openCanvas();
		expect(helpBox().hidden).toBe(false);
		expect(helpBox().textContent).toContain('Drag pinned node');
		const node = container.querySelector('svg g.node')!;
		// A browser sends pointerdown before d3's drag sees the mousedown (jsdom can't give d3
		// the view it needs for the mousedown)
		await fireEvent.pointerDown(node);
		expect(helpBox().hidden).toBe(true);
	});

	it('closes on the first visit at a zoom in the graph', async () => {
		await openCanvas();
		await fireEvent.wheel(container.querySelector('svg.d3-force-graph')!, { deltaY: 100 });
		expect(helpBox().hidden).toBe(true);
	});

	it('starts closed on a later visit and opens with the "?" button', async () => {
		localStorage.setItem('sindit_canvas_help_seen', '1');
		await openCanvas();
		expect(helpBox().hidden).toBe(true);
		const toggle = screen.getByRole('button', { name: 'Canvas help' });
		await fireEvent.click(toggle);
		expect(helpBox().hidden).toBe(false);
		expect(toggle.getAttribute('aria-expanded')).toBe('true');
	});

	it('a click on the empty canvas closes the side panel, as its help line says', async () => {
		localStorage.setItem('sindit_canvas_help_seen', '1');
		await openCanvas();
		expect(container.querySelector('#canvas-help')!.textContent).toContain('Close side panel');
		rightPanelState.set({ type: 'node', mode: 'create' } as never);
		await fireEvent.click(container.querySelector('.d3-container')!);
		expect(get(rightPanelState).type).toBeNull();
	});

	it('Escape on the page closes the help and the side panel, as it closed the panel before', async () => {
		await openCanvas();
		rightPanelState.set({ type: 'node', mode: 'create' } as never);
		await fireEvent.keyDown(document.body, { key: 'Escape' });
		expect(helpBox().hidden).toBe(true);
		expect(get(rightPanelState).type).toBeNull();
	});
});
