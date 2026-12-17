import { describe, it, expect, vi, beforeAll, beforeEach, afterAll, afterEach } from 'vitest';
import { render, waitFor, cleanup } from '@testing-library/svelte';
import { get } from 'svelte/store';
import { modeCurrent } from '@skeletonlabs/skeleton';
import { createValueSelection } from 'svelte-jsoneditor';
import {
	backendNodesData,
	canvasDataLoadedForWorkspace,
	nodeClasses,
	rightPanelState,
	selectedNodes,
	selectedWorkspace
} from '$lib/stores';

// F16.4: the canvas's Data Inspector (svelte-jsoneditor) is dark in dark mode, and a node
// selected in the graph is selected in the inspector. The editor is a probe that records the
// page's calls; the selection helpers are svelte-jsoneditor's own.

vi.mock('../routes/canvas/RightPanel.svelte', async () => import('./harness/Empty.svelte'));
vi.mock('svelte-jsoneditor', async (importOriginal) => ({
	...(await importOriginal<typeof import('svelte-jsoneditor')>()),
	JSONEditor: (await import('./harness/JsonEditorCallsProbe.svelte')).default
}));

const backend = vi.hoisted(() => ({
	getAllNodes: vi.fn(),
	getAllRelationships: vi.fn(),
	getNodesByClass: vi.fn()
}));
vi.mock('$apis/sindit-backend/kg', () => backend);

import CanvasPageHarness from './harness/CanvasPageHarness.svelte';
import { editorProbe } from './harness/JsonEditorCallsProbe.svelte';

const BASE = process.env.PUBLIC_SINDIT_BACKEND_API_BASE_URI ?? 'http://';
const asset = (id: string) => ({
	uri: `${BASE}${id}`,
	class_uri: nodeClasses.AbstractAsset,
	label: `Asset ${id}`,
	assetProperties: []
});

let container: HTMLElement;
const inspector = () => container.querySelector('.json-editor-container')!;

async function openCanvas() {
	backend.getAllNodes.mockResolvedValue([asset('ws/a'), asset('ws/b')]);
	selectedWorkspace.set('ws');
	({ container } = render(CanvasPageHarness, { props: { onStates: () => {} } }));
	await waitFor(() => expect(get(canvasDataLoadedForWorkspace)).toBe('ws'));
	await waitFor(() => expect(get(backendNodesData)).toHaveLength(2));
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
	editorProbe.calls.length = 0;
	editorProbe.selectError = null;
	modeCurrent.set(true);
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
	modeCurrent.set(true);
	vi.restoreAllMocks();
});

describe('canvas Data Inspector (F16.4)', () => {
	it("has the class svelte-jsoneditor's dark theme styles in dark mode, and not in light mode", async () => {
		await openCanvas();
		expect(inspector().classList.contains('jse-theme-dark')).toBe(false);
		modeCurrent.set(false); // Skeleton: false is dark
		await waitFor(() => expect(inspector().classList.contains('jse-theme-dark')).toBe(true));
		expect(container.querySelector('.json-editor')!.classList.contains('jse-theme-dark')).toBe(
			true
		);
		modeCurrent.set(true);
		await waitFor(() => expect(container.querySelectorAll('.jse-theme-dark')).toHaveLength(0));
	});

	it('selects the node chosen in the graph with a value selection on its string path', async () => {
		await openCanvas();
		selectedNodes.set([`${BASE}ws/b`]);
		const select = () => editorProbe.calls.find((c) => c.method === 'select');
		await waitFor(() => expect(select()).toBeTruthy());
		// svelte-jsoneditor builds array paths with string indices and matches them with ===, so
		// [1] would select nothing
		expect(select()!.arg).toEqual(createValueSelection(['1']));
		expect(editorProbe.calls).toContainEqual({ method: 'expand', arg: ['1'] });
		expect(editorProbe.calls).toContainEqual({ method: 'collapse', arg: ['0'] });
	});

	it('clears the inspector selection when nothing is selected in the graph any more', async () => {
		await openCanvas();
		selectedNodes.set([`${BASE}ws/b`]);
		// the last step of a selection: scrolling to it after a short delay
		await waitFor(() => expect(editorProbe.calls.map((c) => c.method)).toContain('scrollTo'));
		editorProbe.calls.length = 0;
		selectedNodes.set([]);
		// svelte-jsoneditor ignores select(undefined); collapsing the root clears the selection
		expect(editorProbe.calls).toEqual([
			{ method: 'collapse', arg: [] },
			{ method: 'expand', arg: [] }
		]);
	});

	it('logs a failed selection instead of hiding it', async () => {
		const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
		await openCanvas();
		editorProbe.selectError = new Error('editor gone');
		selectedNodes.set([`${BASE}ws/a`]);
		await waitFor(() =>
			expect(consoleError.mock.calls.flat().join(' ')).toContain(
				'Could not select the node in the Data Inspector'
			)
		);
	});
});
