import { describe, it, expect, vi, beforeAll, beforeEach, afterAll, afterEach } from 'vitest';
import { render, waitFor, cleanup } from '@testing-library/svelte';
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
// in the tree; the menu's mode buttons use jse-selected too
const highlighted = () =>
	container.querySelectorAll('.json-editor .jse-contents [class*="jse-selected"]').length;

async function openCanvas() {
	backend.getAllNodes.mockResolvedValue([asset('ws/a'), asset('ws/b')]);
	selectedWorkspace.set('ws');
	({ container } = render(CanvasPageHarness, { props: { onStates: () => {} } }));
	await waitFor(() => expect(get(canvasDataLoadedForWorkspace)).toBe('ws'));
	await waitFor(() => expect(get(backendNodesData)).toHaveLength(2));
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
		expect(container.querySelector('.json-editor .jse-contents')!.textContent).toContain(
			'Asset ws/b'
		);
	});
});
