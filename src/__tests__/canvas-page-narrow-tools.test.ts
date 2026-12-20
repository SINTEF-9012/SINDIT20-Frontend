import { describe, it, expect, vi, beforeAll, beforeEach, afterAll, afterEach } from 'vitest';
import { render, waitFor, cleanup, fireEvent } from '@testing-library/svelte';
import { get } from 'svelte/store';
import {
	backendNodesData,
	canvasDataLoadedForWorkspace,
	nodeClasses,
	rightPanelState,
	selectedWorkspace
} from '$lib/stores';

// F19.2: at 360 px the inspector lies over the canvas and its toolbar, the only place the
// collapsed tools could be expanded from; the collapsed tools strip beside it gets its own
// expand button. The tools are the real component.

vi.mock(
	'../routes/canvas/RightPanel.svelte',
	async () => import('./harness/RightPanelActionsStub.svelte')
);
vi.mock('svelte-jsoneditor', async () => ({
	JSONEditor: (await import('./harness/Empty.svelte')).default
}));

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
const button = (title: string) =>
	container.querySelector<HTMLButtonElement>(`button[title="${title}"]`);
const strip = () => container.querySelector('.toolbox-sidebar-container')!;

const width = Object.getOwnPropertyDescriptor(window, 'innerWidth');
function windowWidth(px: number) {
	Object.defineProperty(window, 'innerWidth', { value: px, configurable: true, writable: true });
}

async function openCanvas(px: number) {
	windowWidth(px);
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
	if (width) Object.defineProperty(window, 'innerWidth', width);
	vi.restoreAllMocks();
});

describe('the canvas tools in a phone-width window (F19.2)', () => {
	for (const px of [360, 500]) {
		it(`can be expanded from their strip with the inspector open at ${px} px`, async () => {
			await openCanvas(px);
			await fireEvent.click(button('Show Inspector')!);
			await waitFor(() =>
				expect(container.querySelector('.json-editor-scroll.overlay')).not.toBeNull()
			);

			const expand = strip().querySelector<HTMLButtonElement>('button[title="Expand Tools"]');
			expect(expand).not.toBeNull();
			await fireEvent.click(expand!);

			await waitFor(() => expect(button('Collapse Tools')).not.toBeNull());
			expect(strip().classList).toContain('overlay');
			// each panel still closes with its own button
			await fireEvent.click(button('Collapse Tools')!);
			await waitFor(() => expect(button('Expand Tools')).not.toBeNull());
			await fireEvent.click(button('Close Inspector')!);
			await waitFor(() => expect(container.querySelector('.json-editor-scroll')).toBeNull());
		});
	}

	it('can be collapsed by their own button at 600 px while Edit Node and the inspector overlay', async () => {
		await openCanvas(600);
		await fireEvent.click(button('Show Inspector')!);
		rightPanelState.set({ type: 'node', mode: 'create' });
		await waitFor(() =>
			expect(container.querySelector('.main-columns.overlay-right')).not.toBeNull()
		);

		await fireEvent.click(button('Collapse Tools')!);

		await waitFor(() => expect(button('Expand Tools')).not.toBeNull());
		await fireEvent.click(button('Expand Tools')!);
		await waitFor(() => expect(button('Collapse Tools')).not.toBeNull());
	});

	it("leave room at the end of their scroll area for Edit Node's actions lying over them", async () => {
		await openCanvas(360);
		await fireEvent.click(strip().querySelector('button[title="Expand Tools"]')!);
		await waitFor(() => expect(button('Collapse Tools')).not.toBeNull());
		const room = () => (strip() as HTMLElement).style.getPropertyValue('--edit-actions-height');
		expect(room()).toBe('');

		rightPanelState.set({ type: 'node', mode: 'create' });
		await waitFor(() => expect(room()).toBe('64px'));

		rightPanelState.set({ type: null, mode: 'create' });
		await waitFor(() => expect(room()).toBe(''));
	});

	it('has no expand button on the strip in a wide window', async () => {
		await openCanvas(1400);
		await fireEvent.click(button('Collapse Sidebar')!);
		await waitFor(() => expect(button('Expand Sidebar')).not.toBeNull());

		expect(button('Expand Tools')).toBeNull();
	});
});
