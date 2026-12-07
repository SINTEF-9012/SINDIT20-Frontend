import { describe, it, expect, vi, beforeAll, beforeEach, afterAll, afterEach } from 'vitest';
import { render, waitFor, cleanup, fireEvent } from '@testing-library/svelte';
import { tick } from 'svelte';
import { get, type Writable } from 'svelte/store';
import {
	backendNodesData,
	canvasDataLoadedForWorkspace,
	createLinkMode,
	kgRefreshTrigger,
	nodeClasses,
	rightPanelState,
	selectedWorkspace
} from '$lib/stores';
import type { Relationship } from '$lib/types';

// The canvas page releases its store subscriptions (and the toolbox sidebar's) when it is
// destroyed (FE-25); a load that fails is shown as an error and keeps the graph loaded before
// instead of an empty canvas (FE-26); a refresh that finds no nodes empties the JSON
// inspector (FE-27). The real page and loader run in jsdom; the backend is mocked.

vi.mock('../routes/canvas/RightPanel.svelte', async () => import('./harness/Empty.svelte'));
vi.mock('svelte-jsoneditor', async () => ({
	JSONEditor: (await import('./harness/JsonEditorProbe.svelte')).default
}));

const backend = vi.hoisted(() => ({
	getAllNodes: vi.fn(),
	getAllRelationships: vi.fn(),
	getNode: vi.fn()
}));
vi.mock('$apis/sindit-backend/kg', () => backend);

// The stores the page and the sidebar subscribe to by hand, counting their subscribers
const subscribers = vi.hoisted(() => new Map<string, number>());
vi.mock('$lib/stores', async (importOriginal) => {
	const stores = await importOriginal<typeof import('$lib/stores')>();
	function counted<T>(name: string, store: Writable<T>): Writable<T> {
		return {
			set: store.set,
			update: store.update,
			subscribe(run, invalidate) {
				subscribers.set(name, (subscribers.get(name) ?? 0) + 1);
				const unsubscribe = store.subscribe(run, invalidate);
				let released = false;
				return () => {
					if (!released) subscribers.set(name, (subscribers.get(name) ?? 0) - 1);
					released = true;
					unsubscribe();
				};
			}
		};
	}
	return {
		...stores,
		selectedNodes: counted('selectedNodes', stores.selectedNodes),
		createLinkMode: counted('createLinkMode', stores.createLinkMode),
		modalMetadata: counted('modalMetadata', stores.modalMetadata)
	};
});

import CanvasPageHarness from './harness/CanvasPageHarness.svelte';

const BASE = process.env.PUBLIC_SINDIT_BACKEND_API_BASE_URI ?? 'http://';
const uri = (id: string) => `${BASE}${id}`;

type BackendNode = { uri: string; class_uri: string; label: string; [key: string]: unknown };
const backendAsset = (id: string): BackendNode => ({
	uri: uri(id),
	class_uri: nodeClasses.AbstractAsset,
	label: `Asset ${id}`,
	assetDescription: '',
	assetProperties: []
});

function relationship(id: string, source: string, target: string): Relationship {
	return {
		id,
		uri: uri(id),
		label: id,
		nodeType: 'ConnectedToRelationship',
		relationshipType: 'connectedTo',
		relationshipSource: { uri: uri(source) },
		relationshipTarget: { uri: uri(target) }
	} as unknown as Relationship;
}

type States = {
	nodesState: { visualizableNodes: Writable<Array<{ id: string }>> };
	linksState: { relationships: Writable<Relationship[]> };
};

let container: HTMLElement;
let states: States;

const storedIds = () =>
	get(states.nodesState.visualizableNodes)
		.map((n) => n.id)
		.sort();
const storedRelationshipIds = () => get(states.linksState.relationships).map((r) => r.id);
const drawnNodeIds = () =>
	Array.from(
		container.querySelectorAll('svg.d3-force-graph g.node'),
		(el) => (el as unknown as { __data__: { id: string } }).__data__.id
	).sort();
const alertText = () => container.querySelector('[role="alert"]')?.textContent ?? null;
const showsEmptyState = () => container.textContent?.includes('No nodes yet') ?? false;
const inspector = () =>
	JSON.parse(container.querySelector('[data-testid="inspector"]')?.textContent ?? 'null');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// jsdom has no SVG lengths; d3-zoom reads the SVG's width and height when it zooms to fit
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
	// jsdom has no 2D canvas; the page only uses it for its background
	vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
	localStorage.clear();
	kgRefreshTrigger.set(0);
	canvasDataLoadedForWorkspace.set('');
	selectedWorkspace.set('');
	backendNodesData.set([]);
	createLinkMode.set(false);
	rightPanelState.set({ type: null, mode: 'create' });
	backend.getAllNodes.mockReset();
	backend.getAllRelationships.mockReset().mockResolvedValue([]);
	backend.getNode.mockReset().mockRejectedValue(new Error('not expected'));
	vi.spyOn(console, 'error').mockImplementation(() => {});
	vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

async function openCanvas() {
	selectedWorkspace.set('ws');
	const rendered = render(CanvasPageHarness, {
		props: { onStates: (s: States) => (states = s) }
	});
	container = rendered.container;
	await tick();
	return rendered;
}

const refresh = () => kgRefreshTrigger.update((n) => n + 1);

describe('store subscriptions (FE-25)', () => {
	it('are released when the canvas is destroyed', async () => {
		backend.getAllNodes.mockResolvedValue([backendAsset('ws/a')]);
		const { unmount } = await openCanvas();
		await waitFor(() => expect(storedIds()).toEqual(['ws/a']));
		// The page subscribes to all three, the toolbox sidebar to the selection
		expect(subscribers.get('selectedNodes')).toBeGreaterThanOrEqual(2);
		expect(subscribers.get('createLinkMode')).toBeGreaterThanOrEqual(1);
		expect(subscribers.get('modalMetadata')).toBeGreaterThanOrEqual(1);

		unmount();

		expect(subscribers.get('selectedNodes')).toBe(0);
		expect(subscribers.get('createLinkMode')).toBe(0);
		expect(subscribers.get('modalMetadata')).toBe(0);
	});

	it('leave the link mode to the next canvas once the page is gone', async () => {
		backend.getAllNodes.mockResolvedValue([]);
		const { unmount } = await openCanvas();
		unmount();

		createLinkMode.set(true);

		// A destroyed page no longer turns the link mode into an open panel
		expect(get(createLinkMode)).toBe(true);
		expect(get(rightPanelState).type).toBe(null);
	});
});

describe('a load that fails (FE-26)', () => {
	it('shows an error, not the empty canvas, when the first load fails', async () => {
		backend.getAllNodes.mockRejectedValue(new Error('Bad Gateway'));
		await openCanvas();

		await waitFor(() => expect(alertText()).toContain('could not be loaded'));
		expect(showsEmptyState()).toBe(false);
		expect(get(canvasDataLoadedForWorkspace)).toBe('');
	});

	it('keeps the graph loaded before when a refresh fails, and loads it again on Retry', async () => {
		backend.getAllNodes.mockResolvedValue([backendAsset('ws/a'), backendAsset('ws/b')]);
		backend.getAllRelationships.mockResolvedValue([relationship('ws/r1', 'ws/a', 'ws/b')]);
		await openCanvas();
		await waitFor(() => expect(drawnNodeIds()).toEqual(['ws/a', 'ws/b']));

		backend.getAllNodes.mockRejectedValue(new Error('Bad Gateway'));
		refresh();

		await waitFor(() => expect(alertText()).toContain('could not be loaded'));
		expect(alertText()).toContain('last load that succeeded');
		expect(storedIds()).toEqual(['ws/a', 'ws/b']);
		expect(storedRelationshipIds()).toEqual(['ws/r1']);
		await sleep(150); // past the redraw delay: still drawn
		expect(drawnNodeIds()).toEqual(['ws/a', 'ws/b']);

		backend.getAllNodes.mockResolvedValue([backendAsset('ws/a')]);
		await fireEvent.click(container.querySelector('[role="alert"] button')!);

		await waitFor(() => expect(storedIds()).toEqual(['ws/a']));
		await waitFor(() => expect(alertText()).toBe(null));
		expect(get(canvasDataLoadedForWorkspace)).toBe('ws');
	});

	it('keeps the relationships loaded before when only theirs fail, and says so', async () => {
		backend.getAllNodes.mockResolvedValue([backendAsset('ws/a'), backendAsset('ws/b')]);
		backend.getAllRelationships.mockResolvedValue([relationship('ws/r1', 'ws/a', 'ws/b')]);
		await openCanvas();
		await waitFor(() => expect(storedRelationshipIds()).toEqual(['ws/r1']));

		backend.getAllRelationships.mockRejectedValue(new Error('Bad Gateway'));
		refresh();

		await waitFor(() => expect(alertText()).toContain('relationships could not be loaded'));
		expect(storedRelationshipIds()).toEqual(['ws/r1']);
		expect(storedIds()).toEqual(['ws/a', 'ws/b']);
	});

	it('still shows the empty canvas when the workspace has no nodes', async () => {
		backend.getAllNodes.mockResolvedValue([]);
		await openCanvas();

		await waitFor(() => expect(get(canvasDataLoadedForWorkspace)).toBe('ws'));
		await tick();
		expect(showsEmptyState()).toBe(true);
		expect(alertText()).toBe(null);
	});
});

describe('the JSON inspector (FE-27)', () => {
	it('is emptied by a refresh that finds no nodes', async () => {
		backend.getAllNodes.mockResolvedValue([backendAsset('ws/a')]);
		await openCanvas();
		await waitFor(() =>
			expect(inspector()).toEqual([expect.objectContaining({ uri: uri('ws/a') })])
		);

		// The user deleted the last node
		backend.getAllNodes.mockResolvedValue([]);
		refresh();

		await waitFor(() => expect(get(canvasDataLoadedForWorkspace)).toBe('ws'));
		await waitFor(() => expect(inspector()).toEqual([]));
		expect(get(backendNodesData)).toEqual([]);
	});
});
