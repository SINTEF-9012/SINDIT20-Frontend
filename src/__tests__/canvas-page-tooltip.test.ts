import { describe, it, expect, vi, beforeAll, beforeEach, afterAll, afterEach } from 'vitest';
import { render, waitFor, cleanup } from '@testing-library/svelte';
import { tick } from 'svelte';
import { canvasDataLoadedForWorkspace, kgRefreshTrigger, selectedWorkspace } from '$lib/stores';

// FE-01 on the canvas page: hovering a node shows its tooltip, and markup in the graph's
// fields (label, description, value) is shown as text, never parsed into elements.
// `canvas-tooltip.test.ts` covers the tooltip builder; this hovers the drawn nodes.
// Child components the graph doesn't need are replaced; the backend is mocked.

vi.mock('../routes/canvas/RightPanel.svelte', async () => import('./harness/Empty.svelte'));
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

import CanvasPageHarness from './harness/CanvasPageHarness.svelte';

const BASE = process.env.PUBLIC_SINDIT_BACKEND_API_BASE_URI ?? 'http://';
const uri = (id: string) => `${BASE}${id}`;

// Markup that would add elements (and run a handler) if it were parsed as HTML
const IMG = '<img src=x onerror="window.__tooltipXss = true">';
const BOLD = '<b>bold</b>';

const asset = {
	uri: uri('ws/pump'),
	class_uri: 'urn:samm:sindit.sintef.no:1.0.0#AbstractAsset',
	label: `Pump ${IMG}`,
	assetDescription: `About ${BOLD}`,
	assetProperties: [{ uri: uri('ws/temp') }]
};
const property = {
	uri: uri('ws/temp'),
	class_uri: 'urn:samm:sindit.sintef.no:1.0.0#DatabaseProperty',
	label: `label ${BOLD}`,
	propertyName: `Temperature ${IMG}`,
	propertyDescription: `Measured ${BOLD}`,
	propertyValue: `21 ${IMG}`,
	query: 'SELECT 1'
};

type Datum = { id: string };
const datum = (el: Element) => (el as unknown as { __data__: Datum }).__data__;

let container: HTMLElement;

const drawnNodes = () => Array.from(container.querySelectorAll('svg.d3-force-graph g.node'));
const drawnNode = (id: string) => drawnNodes().find((el) => datum(el).id === id)!;
const tooltip = () => container.querySelector<HTMLElement>('.graph-tooltip')!;

/** The tooltip's lines as text: title, type, then one per row. */
const tooltipLines = () =>
	Array.from(
		tooltip().querySelectorAll('.tooltip-title, .tooltip-type, .tooltip-body > div'),
		(el) => el.textContent
	);

/**
 * Hovers the drawn node until the page fills the tooltip (it shows none while the graph moves).
 * Polled by hand: a hover changes the DOM, so `waitFor` would call it again at once, forever.
 */
async function hover(id: string) {
	const deadline = Date.now() + 9000;
	tooltip().replaceChildren();
	while (tooltip().childElementCount === 0) {
		if (Date.now() > deadline) throw new Error(`no tooltip for ${id}`);
		drawnNode(id).dispatchEvent(new MouseEvent('mouseenter'));
		await new Promise((r) => setTimeout(r, 100));
	}
	// ...and shows it (it fades in)
	await waitFor(() => expect(Number(tooltip().style.opacity)).toBeGreaterThan(0));
}

/** Every element in the tooltip is one the tooltip builds, none from the data. */
function expectNoElementsFromData() {
	const tags = Array.from(tooltip().querySelectorAll('*'), (el) => el.tagName.toLowerCase());
	expect(new Set(tags)).toEqual(new Set(['div', 'strong']));
	expect((window as { __tooltipXss?: boolean }).__tooltipXss).toBeUndefined();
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

beforeEach(async () => {
	// jsdom has no 2D canvas; the page only uses it for its background
	vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
	localStorage.clear();
	kgRefreshTrigger.set(0);
	canvasDataLoadedForWorkspace.set('');
	backend.getAllNodes.mockReset().mockResolvedValue([asset, property]);
	backend.getAllRelationships.mockReset().mockResolvedValue([]);
	backend.getNode.mockReset().mockRejectedValue(new Error('not expected'));
	selectedWorkspace.set('ws');
	({ container } = render(CanvasPageHarness, { props: { onStates: () => {} } }));
	await tick();
	await waitFor(() => expect(drawnNodes()).toHaveLength(2));
});

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
	selectedWorkspace.set('');
});

describe('canvas tooltip on hover (FE-01)', () => {
	it("shows an asset's name and description with markup as text", async () => {
		await hover('ws/pump');

		expect(tooltipLines()).toEqual([
			`Pump ${IMG}`,
			'AbstractAsset',
			'ID: ws/pump',
			`Description: About ${BOLD}`,
			'Properties: 1'
		]);
		expectNoElementsFromData();
	}, 15000);

	it("shows a property's name, value and description with markup as text", async () => {
		await hover('ws/temp');

		expect(tooltipLines()).toEqual([
			`Temperature ${IMG}`,
			'DatabaseProperty',
			'ID: ws/temp',
			`Value: 21 ${IMG}`,
			'Query: SELECT 1',
			`Description: Measured ${BOLD}`
		]);
		expectNoElementsFromData();
	}, 15000);
});
