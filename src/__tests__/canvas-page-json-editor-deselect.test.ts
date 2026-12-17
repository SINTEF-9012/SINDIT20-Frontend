import { describe, it, expect, vi, beforeAll, beforeEach, afterAll, afterEach } from 'vitest';
import { render, waitFor, cleanup, fireEvent } from '@testing-library/svelte';
import { get } from 'svelte/store';
import {
	backendNodesData,
	canvasDataLoadedForWorkspace,
	nodeClasses,
	rightPanelState,
	selectedNodes,
	selectedWorkspace
} from '$lib/stores';

// F16.5: deselecting the node in the graph clears its highlight in the canvas's Data Inspector.
// The inspector is svelte-jsoneditor's real JSONEditor (a stand-in that records calls can't
// tell whether the editor honours them).

vi.mock('../routes/canvas/RightPanel.svelte', async () => import('./harness/Empty.svelte'));

const backend = vi.hoisted(() => ({
	getAllNodes: vi.fn(),
	getAllRelationships: vi.fn(),
	getNodesByClass: vi.fn()
}));
vi.mock('$apis/sindit-backend/kg', () => backend);

import CanvasPageHarness from './harness/CanvasPageHarness.svelte';

const BASE = process.env.PUBLIC_SINDIT_BACKEND_API_BASE_URI ?? 'http://';
const asset = (id: string) => ({
	uri: `${BASE}${id}`,
	class_uri: nodeClasses.AbstractAsset,
	label: `Asset ${id}`,
	assetProperties: []
});

let container: HTMLElement;
// in the tree or the table; the menu's mode buttons use jse-selected too
const highlighted = () =>
	container.querySelectorAll('.json-editor .jse-contents [class*="jse-selected"]').length;
const contents = () => container.querySelector('.json-editor .jse-contents')!.textContent;
const showMode = async (mode: 'tree' | 'table') => {
	const button = [...container.querySelectorAll<HTMLButtonElement>('.json-editor button')].find(
		(b) => b.textContent!.trim() === mode
	)!;
	await fireEvent.click(button);
	await waitFor(() =>
		expect(container.querySelector(`.json-editor .jse-${mode}-mode`)).toBeTruthy()
	);
};

async function openCanvas(ids = ['ws/a', 'ws/b']) {
	backend.getAllNodes.mockResolvedValue(ids.map(asset));
	selectedWorkspace.set('ws');
	({ container } = render(CanvasPageHarness, { props: { onStates: () => {} } }));
	await waitFor(() => expect(get(canvasDataLoadedForWorkspace)).toBe('ws'));
	await waitFor(() => expect(get(backendNodesData)).toHaveLength(ids.length));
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

describe('canvas Data Inspector, real editor (F16.5)', () => {
	it('highlights the node selected in the graph, and nothing once it is deselected', async () => {
		await openCanvas();
		expect(highlighted()).toBe(0);
		selectedNodes.set([`${BASE}ws/b`]);
		await waitFor(() => expect(highlighted()).toBeGreaterThan(0));
		selectedNodes.set([]);
		await waitFor(() => expect(highlighted()).toBe(0));
		// the tree stays as it was: the root and the deselected node are still expanded
		expect(contents()).toContain('Asset ws/b');
	});

	it('keeps a node past the first 100 shown when it is deselected', async () => {
		const ids = Array.from({ length: 101 }, (_, i) => `ws/n${i}`);
		await openCanvas(ids);
		selectedNodes.set([`${BASE}ws/n100`]);
		await waitFor(() => expect(highlighted()).toBeGreaterThan(0));
		expect(contents()).toContain('Asset ws/n100');
		selectedNodes.set([]);
		await waitFor(() => expect(highlighted()).toBe(0));
		expect(contents()).toContain('Asset ws/n100');
	});

	it('shows no selection in the tree after a deselect in table mode', async () => {
		// jsdom has none; table mode measures its rows with one
		vi.stubGlobal(
			'ResizeObserver',
			class {
				observe() {}
				unobserve() {}
				disconnect() {}
			}
		);
		await openCanvas();
		await showMode('table');
		// a selection made in table mode carries over to the tree shown next
		selectedNodes.set([`${BASE}ws/b`]);
		await showMode('tree');
		await waitFor(() => expect(highlighted()).toBeGreaterThan(0));
		await showMode('table');
		selectedNodes.set([]);
		await showMode('tree');
		expect(highlighted()).toBe(0);
	});
});
