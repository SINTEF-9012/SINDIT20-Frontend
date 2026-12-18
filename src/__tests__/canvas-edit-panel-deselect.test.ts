import { describe, it, expect, vi, beforeAll, beforeEach, afterAll, afterEach } from 'vitest';
import { render, waitFor, cleanup, fireEvent } from '@testing-library/svelte';
import { tick } from 'svelte';
import { get } from 'svelte/store';
import {
	canvasDataLoadedForWorkspace,
	kgRefreshTrigger,
	nodeClasses,
	rightPanelState,
	selectedNodes,
	selectedWorkspace
} from '$lib/stores';

// F17.3: Ctrl+click on the node shown in Edit Node deselects it, and the panel closes, unless
// its form has unsaved edits (owner's decision: then it stays open). Ctrl+click on another
// node, to add it to the selection or take it out, leaves the panel as it is. The canvas page
// runs with its real right panel; the backend is mocked.

vi.mock('../routes/canvas/ToolboxSidebar.svelte', async () => import('./harness/Empty.svelte'));
vi.mock('svelte-jsoneditor', async () => ({
	JSONEditor: (await import('./harness/Empty.svelte')).default
}));

const backend = vi.hoisted(() => ({
	getAllNodes: vi.fn(),
	getAllRelationships: vi.fn(),
	getNode: vi.fn()
}));
vi.mock('$apis/sindit-backend/kg', () => backend);
vi.mock('$apis/sindit-backend/workspace', () => ({
	getWorkspace: vi.fn(async () => ({ uri: 'http://ws#' }))
}));
vi.mock('$apis/sindit-backend/metamodel', () => ({
	getAllDataTypes: vi.fn(async () => []),
	getAllUnits: vi.fn(async () => []),
	searchUnits: vi.fn(async () => [])
}));

import CanvasPageHarness from './harness/CanvasPageHarness.svelte';

const BASE = process.env.PUBLIC_SINDIT_BACKEND_API_BASE_URI ?? 'http://';
const uri = (id: string) => `${BASE}${id}`;
const asset = (id: string, propertyIds: string[] = []) => ({
	uri: uri(id),
	class_uri: nodeClasses.AbstractAsset,
	label: `Asset ${id}`,
	assetDescription: '',
	assetProperties: propertyIds.map((p) => ({ uri: uri(p) }))
});
const property = (id: string) => ({
	uri: uri(id),
	class_uri: 'urn:samm:sindit.sintef.no:1.0.0#AbstractAssetProperty',
	label: `label ${id}`,
	propertyName: `Property ${id}`,
	propertyValue: 1,
	propertyDataType: { uri: 'urn:example:float' },
	propertyUnit: { uri: 'urn:example:metre' }
});

// Its organisation isn't the identifiers' last key
const timeseries = (id: string) => ({
	uri: uri(id),
	class_uri: nodeClasses.TimeseriesProperty,
	label: `label ${id}`,
	propertyName: `Timeseries ${id}`,
	timeseriesIdentifiers: { org: 'factory', bucket: 'plant', field: 'flow' }
});

type Datum = { id: string };
const datum = (el: Element) => (el as unknown as { __data__: Datum }).__data__;

let container: HTMLElement;
const drawnNodes = () => Array.from(container.querySelectorAll('svg.d3-force-graph g.node'));
const drawnNode = (id: string) => drawnNodes().find((el) => datum(el).id === id)!;
const panelTitle = () => container.querySelector('.panel-title')?.textContent?.trim() ?? null;
const labelField = () => container.querySelector<HTMLInputElement>('#rp-asset-label')!;
const editedId = () => (get(rightPanelState).data as Datum | undefined)?.id;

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
	kgRefreshTrigger.set(0);
	canvasDataLoadedForWorkspace.set('');
	selectedWorkspace.set('');
	rightPanelState.set({ type: null, mode: 'create' });
	selectedNodes.set([]);
	backend.getAllNodes.mockReset();
	backend.getAllRelationships.mockReset().mockResolvedValue([]);
	backend.getNode.mockReset().mockRejectedValue(new Error('not expected'));
});

afterEach(() => {
	cleanup();
	selectedNodes.set([]);
	vi.restoreAllMocks();
});

async function openCanvas(ids = ['ws/a', 'ws/b'], properties: string[] = []) {
	await openCanvasWith([...ids.map((id) => asset(id)), ...properties.map(property)]);
}

async function openCanvasWith(nodes: { uri: string }[]) {
	backend.getAllNodes.mockResolvedValue(nodes);
	selectedWorkspace.set('ws');
	({ container } = render(CanvasPageHarness, { props: { onStates: () => {} } }));
	await tick();
	await waitFor(() => expect(drawnNodes()).toHaveLength(nodes.length));
}

/** Clicks node `id`, which selects it alone and opens it in Edit Node. */
async function editNode(id: string) {
	await fireEvent.click(drawnNode(id));
	await waitFor(() => expect(panelTitle()).toBe('Edit Node'));
	expect(editedId()).toBe(id);
	await waitFor(() => expect(labelField().value).toBe(`Asset ${id}`));
}

describe('Edit Node and the selection (F17.3)', () => {
	it('closes when its node is deselected with Ctrl+click', async () => {
		await openCanvas();
		await editNode('ws/a');

		await fireEvent.click(drawnNode('ws/a'), { ctrlKey: true });

		expect(get(selectedNodes)).toEqual([]);
		expect(get(rightPanelState)).toEqual({ type: null, mode: 'create' });
		await waitFor(() => expect(panelTitle()).toBeNull());
	});

	it('stays as it is when another node is added to the selection and taken out again', async () => {
		await openCanvas();
		await editNode('ws/a');
		const panel = get(rightPanelState);

		await fireEvent.click(drawnNode('ws/b'), { ctrlKey: true });
		expect(get(selectedNodes)).toEqual(['ws/a', 'ws/b']);
		expect(get(rightPanelState)).toBe(panel);

		await fireEvent.click(drawnNode('ws/b'), { ctrlKey: true });
		expect(get(selectedNodes)).toEqual(['ws/a']);
		expect(get(rightPanelState)).toBe(panel);
		expect(panelTitle()).toBe('Edit Node');
	});

	it('closes when its node is deselected while another stays selected', async () => {
		await openCanvas();
		await editNode('ws/a');
		await fireEvent.click(drawnNode('ws/b'), { ctrlKey: true });

		await fireEvent.click(drawnNode('ws/a'), { ctrlKey: true });

		expect(get(selectedNodes)).toEqual(['ws/b']);
		expect(get(rightPanelState).type).toBeNull();
	});

	it('stays open with an unsaved edit, which it keeps', async () => {
		await openCanvas();
		await editNode('ws/a');
		await fireEvent.input(labelField(), { target: { value: 'Renamed' } });

		await fireEvent.click(drawnNode('ws/a'), { ctrlKey: true });

		expect(get(selectedNodes)).toEqual([]);
		expect(panelTitle()).toBe('Edit Node');
		expect(editedId()).toBe('ws/a');
		expect(labelField().value).toBe('Renamed');
	});

	it('closes when an edit was typed and then undone', async () => {
		await openCanvas();
		await editNode('ws/a');
		await fireEvent.input(labelField(), { target: { value: 'Renamed' } });
		await fireEvent.input(labelField(), { target: { value: 'Asset ws/a' } });

		await fireEvent.click(drawnNode('ws/a'), { ctrlKey: true });

		expect(get(rightPanelState).type).toBeNull();
	});

	it('closes for a property opened without edits', async () => {
		await openCanvas(['ws/a'], ['ws/p']);
		await fireEvent.click(drawnNode('ws/p'));
		await waitFor(() => expect(panelTitle()).toBe('Edit Node'));
		await waitFor(() =>
			expect(container.querySelector<HTMLInputElement>('#rp-prop-unit')?.value).toBe(
				'urn:example:metre'
			)
		);

		await fireEvent.click(drawnNode('ws/p'), { ctrlKey: true });

		expect(get(rightPanelState).type).toBeNull();
	});

	it('stays open with an unsaved change of the linked properties, which it keeps', async () => {
		await openCanvasWith([asset('ws/a', ['ws/p']), property('ws/p')]);
		await editNode('ws/a');
		const linked = () => container.querySelector<HTMLInputElement>('.prop-list input')!;
		await waitFor(() => expect(linked().checked).toBe(true));
		await fireEvent.click(linked());
		expect(linked().checked).toBe(false);

		await fireEvent.click(drawnNode('ws/a'), { ctrlKey: true });

		expect(get(selectedNodes)).toEqual([]);
		expect(panelTitle()).toBe('Edit Node');
		expect(linked().checked).toBe(false);
	});

	it('closes when an organisation was cleared and typed again (its key moved, no change)', async () => {
		await openCanvasWith([timeseries('ws/t')]);
		await fireEvent.click(drawnNode('ws/t'));
		await waitFor(() => expect(panelTitle()).toBe('Edit Node'));
		const org = () => container.querySelector<HTMLInputElement>('#rp-ts-org')!;
		const identifiers = () => container.querySelector<HTMLTextAreaElement>('#rp-ts-identifiers')!;
		await waitFor(() => expect(org().value).toBe('factory'));
		const stored = identifiers().value;
		await fireEvent.input(org(), { target: { value: '' } });
		await fireEvent.input(org(), { target: { value: 'factory' } });
		// the same identifiers, in another order
		expect(identifiers().value).not.toBe(stored);
		expect(JSON.parse(identifiers().value)).toEqual(JSON.parse(stored));

		await fireEvent.click(drawnNode('ws/t'), { ctrlKey: true });

		expect(get(rightPanelState).type).toBeNull();
	});
});
