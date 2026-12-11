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
	selectedNodes,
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
const workspaceApi = vi.hoisted(() => ({ getWorkspace: vi.fn() }));
vi.mock('$apis/sindit-backend/workspace', async (importOriginal) => ({
	...(await importOriginal<typeof import('$apis/sindit-backend/workspace')>()),
	getWorkspace: workspaceApi.getWorkspace
}));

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
import { readFailed, SERVICE_UNAVAILABLE_MESSAGE } from '$apis/sindit-backend/failure';
import { resetSessionState, type SessionStates } from '$lib/session-state';

const BASE = process.env.PUBLIC_SINDIT_BACKEND_API_BASE_URI ?? 'http://';
const uri = (id: string) => `${BASE}${id}`;

type BackendNode = { uri: string; class_uri: string; label: string; [key: string]: unknown };
const backendAsset = (id: string, propertyIds: string[] = []): BackendNode => ({
	uri: uri(id),
	class_uri: nodeClasses.AbstractAsset,
	label: `Asset ${id}`,
	assetDescription: '',
	assetProperties: propertyIds.map((p) => ({ uri: uri(p) }))
});
const backendProperty = (id: string): BackendNode => ({
	uri: uri(id),
	class_uri: 'urn:samm:sindit.sintef.no:1.0.0#AbstractAssetProperty',
	label: `label ${id}`,
	propertyName: `Property ${id}`,
	propertyValue: 1
});

/** A promise the test settles. */
function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (reason: unknown) => void;
	const promise = new Promise<T>((res, rej) => ((resolve = res), (reject = rej)));
	return { promise, resolve, reject };
}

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
	workspaceApi.getWorkspace.mockReset();
	vi.spyOn(console, 'error').mockImplementation(() => {});
	vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

async function openCanvas(workspace = 'ws') {
	selectedWorkspace.set(workspace);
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
		// The page subscribes to the selection and the link mode, the toolbox sidebar to the
		// selection (the page no longer reads the modal metadata)
		expect(subscribers.get('selectedNodes')).toBeGreaterThanOrEqual(2);
		expect(subscribers.get('createLinkMode')).toBeGreaterThanOrEqual(1);

		unmount();

		expect(subscribers.get('selectedNodes')).toBe(0);
		expect(subscribers.get('createLinkMode')).toBe(0);
		expect(subscribers.get('modalMetadata') ?? 0).toBe(0);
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

	it('drops another workspace’s graph found without a reset, also when the load fails', async () => {
		backend.getAllNodes.mockResolvedValue([backendAsset('ws/a'), backendAsset('ws/b')]);
		backend.getAllRelationships.mockResolvedValue([relationship('ws/r1', 'ws/a', 'ws/b')]);
		await openCanvas();
		await waitFor(() => expect(storedRelationshipIds()).toEqual(['ws/r1']));

		// Another tab switched to ws2; this tab learns it from a workspace lookup (no reset)
		backend.getAllNodes.mockRejectedValue(new Error('Bad Gateway'));
		selectedWorkspace.set('ws2');

		await waitFor(() => expect(alertText()).toContain('could not be loaded'));
		expect(storedIds()).toEqual([]);
		expect(storedRelationshipIds()).toEqual([]);
		expect(get(backendNodesData)).toEqual([]);
		expect(alertText()).not.toContain('last load that succeeded');
	});

	it('removes another workspace’s drawing and selection while the new graph loads', async () => {
		backend.getAllNodes.mockResolvedValue([backendAsset('ws/a'), backendAsset('ws/b')]);
		await openCanvas();
		await waitFor(() => expect(drawnNodeIds()).toEqual(['ws/a', 'ws/b']));
		selectedNodes.set(['ws/a']);

		// Another tab switched to ws2; its graph doesn't arrive
		backend.getAllNodes.mockReturnValue(new Promise(() => {}));
		selectedWorkspace.set('ws2');
		await Promise.resolve();
		await tick();

		expect(drawnNodeIds()).toEqual([]);
		expect(get(selectedNodes)).toEqual([]);
		expect(showsEmptyState()).toBe(false);
	});

	it('drops another workspace’s relationships when only the new ones fail', async () => {
		backend.getAllNodes.mockResolvedValue([backendAsset('ws/a'), backendAsset('ws/b')]);
		backend.getAllRelationships.mockResolvedValue([relationship('ws/r1', 'ws/a', 'ws/b')]);
		await openCanvas();
		await waitFor(() => expect(storedRelationshipIds()).toEqual(['ws/r1']));

		backend.getAllNodes.mockResolvedValue([backendAsset('ws2/c')]);
		backend.getAllRelationships.mockRejectedValue(new Error('Bad Gateway'));
		selectedWorkspace.set('ws2');

		await waitFor(() => expect(alertText()).toContain('relationships could not be loaded'));
		expect(storedIds()).toEqual(['ws2/c']);
		expect(storedRelationshipIds()).toEqual([]);
	});

	it('keeps the graph shown while referenced properties load, and says when one failed', async () => {
		backend.getAllNodes.mockResolvedValue([backendAsset('ws/a')]);
		await openCanvas();
		await waitFor(() => expect(storedIds()).toEqual(['ws/a']));

		// The asset now refers to a property that is not in the node list
		const property = deferred<BackendNode>();
		backend.getNode.mockReturnValue(property.promise);
		backend.getAllNodes.mockResolvedValue([backendAsset('ws/a', ['ws/p']), backendAsset('ws/b')]);
		refresh();
		await waitFor(() => expect(backend.getNode).toHaveBeenCalled());
		// Still the graph loaded before while the property loads
		expect(storedIds()).toEqual(['ws/a']);

		property.reject(new Error('Bad Gateway'));

		await waitFor(() => expect(alertText()).toContain('Some properties could not be loaded'));
		expect(storedIds()).toEqual(['ws/a', 'ws/b']);
		// Not marked loaded: the next visit or Retry loads it again
		expect(get(canvasDataLoadedForWorkspace)).toBe('');

		backend.getNode.mockResolvedValue(backendProperty('ws/p'));
		await fireEvent.click(container.querySelector('[role="alert"] button')!);

		await waitFor(() => expect(storedIds()).toEqual(['ws/a', 'ws/b', 'ws/p']));
		await waitFor(() => expect(alertText()).toBe(null));
	});

	it('does not offer to create a first node while the first load runs', async () => {
		const nodes = deferred<BackendNode[]>();
		backend.getAllNodes.mockReturnValue(nodes.promise);
		await openCanvas();
		await sleep(20);

		expect(showsEmptyState()).toBe(false);

		nodes.resolve([]);
		await waitFor(() => expect(showsEmptyState()).toBe(true));
	});

	it('says the active workspace is unknown instead of showing an empty canvas, and looks again on Retry', async () => {
		// The lookup of the active workspace failed: none is selected and nothing loads
		await openCanvas('');

		await waitFor(() => expect(alertText()).toContain('active workspace could not be found'));
		expect(showsEmptyState()).toBe(false);

		const lookup = deferred<{ name: string; uri: string }>();
		workspaceApi.getWorkspace.mockReturnValue(lookup.promise);
		backend.getAllNodes.mockResolvedValue([backendAsset('ws/a')]);
		await fireEvent.click(container.querySelector('[role="alert"] button')!);
		// Not an empty workspace while the lookup runs
		await tick();
		expect(showsEmptyState()).toBe(false);

		lookup.resolve({ name: 'ws', uri: 'http://sindit#ws' });

		await waitFor(() => expect(storedIds()).toEqual(['ws/a']));
		expect(get(selectedWorkspace)).toBe('ws');
		expect(alertText()).toBe(null);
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

// F9.1: the error says why the load failed, as the API client words it (`readFailed`)
describe('a load that fails says why (F9.1)', () => {
	const answer = (body: string, status: number, statusText: string) =>
		readFailed(
			new Response(body, { status, statusText, headers: { 'Content-Type': 'application/json' } }),
			'/api/proxy?endpoint=kg/nodes'
		);

	it('a 503 says the service is unavailable', async () => {
		backend.getAllNodes.mockRejectedValue(
			await answer('{"detail":"GraphDB is down"}', 503, 'Service Unavailable')
		);
		await openCanvas();

		await waitFor(() => expect(alertText()).toContain('could not be loaded'));
		expect(alertText()).toContain(SERVICE_UNAVAILABLE_MESSAGE);
		expect(alertText()).not.toContain('GraphDB is down');
	});

	it('a text detail is shown', async () => {
		backend.getAllNodes.mockRejectedValue(
			await answer('{"detail":"Workspace not found"}', 404, 'Not Found')
		);
		await openCanvas();

		await waitFor(() => expect(alertText()).toContain('Workspace not found'));
		expect(alertText()).not.toContain('api/proxy');
	});

	it('without a reason, the status is shown', async () => {
		backend.getAllNodes.mockRejectedValue(await answer('', 500, 'Internal Server Error'));
		await openCanvas();

		await waitFor(() =>
			expect(alertText()).toContain('The request failed (500 Internal Server Error)')
		);
	});

	it('a failed relationships read says why', async () => {
		backend.getAllNodes.mockResolvedValue([backendAsset('ws/a')]);
		backend.getAllRelationships.mockRejectedValue(await answer('{}', 503, 'Service Unavailable'));
		await openCanvas();

		await waitFor(() => expect(alertText()).toContain('relationships could not be loaded'));
		expect(alertText()).toContain(SERVICE_UNAVAILABLE_MESSAGE);
	});

	it('a property that fails says why, and the graph keeps the nodes that loaded', async () => {
		backend.getAllNodes.mockResolvedValue([backendAsset('ws/a', ['ws/p']), backendAsset('ws/b')]);
		backend.getNode.mockRejectedValue(await answer('{}', 503, 'Service Unavailable'));
		await openCanvas();

		await waitFor(() => expect(alertText()).toContain('Some properties could not be loaded'));
		expect(alertText()).toContain(SERVICE_UNAVAILABLE_MESSAGE);
		expect(storedIds()).toEqual(['ws/a', 'ws/b']);
	});

	it('a failed lookup of the active workspace says why', async () => {
		await openCanvas('');
		await waitFor(() => expect(alertText()).toContain('active workspace could not be found'));

		workspaceApi.getWorkspace.mockRejectedValue(
			await answer('{"detail":"GraphDB is down"}', 503, 'Service Unavailable')
		);
		await fireEvent.click(container.querySelector('[role="alert"] button')!);

		await waitFor(() => expect(alertText()).toContain(SERVICE_UNAVAILABLE_MESSAGE));
		expect(alertText()).toContain('active workspace could not be found');

		// The failed lookup settled; a sign-out ends its scope, and its reason with it
		const lookups = workspaceApi.getWorkspace.mock.calls.length;
		resetSessionState(states as unknown as SessionStates, 'sign-out');
		await tick();

		expect(alertText()).toContain('active workspace could not be found');
		expect(alertText()).not.toContain(SERVICE_UNAVAILABLE_MESSAGE);
		expect(workspaceApi.getWorkspace.mock.calls.length).toBe(lookups);
	});

	it('a runtime error shows no internal text', async () => {
		backend.getAllNodes.mockRejectedValue(new TypeError('x.map is not a function'));
		await openCanvas();

		await waitFor(() => expect(alertText()).toContain('could not be loaded'));
		expect(alertText()).not.toContain('x.map');
	});
});
