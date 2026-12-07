import { describe, it, expect, vi, beforeAll, beforeEach, afterAll, afterEach } from 'vitest';
import { render, waitFor, cleanup } from '@testing-library/svelte';
import { tick } from 'svelte';
import { get } from 'svelte/store';
import type { AbstractAsset, Relationship } from '$lib/types';
import {
	canvasDataLoadedForWorkspace,
	kgRefreshLoaded,
	kgRefreshTrigger,
	selectedWorkspace
} from '$lib/stores';
import {
	beginWorkspaceSwitch,
	endWorkspaceSwitch,
	resetSessionState,
	type SessionStates
} from '$lib/session-state';

// Loading the canvas: answers that belong to an earlier session, workspace or a destroyed
// page are dropped (FE-05); refreshes run one after another and end in the latest state
// (FE-06); the refresh trigger is released with the page and its value when the page opens
// is not a request (F2.1 follow-up). The real page runs in jsdom; the backend is mocked.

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

// Turning backend nodes into canvas nodes is not under test: add them as they are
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
			beforeWrite(); // the page clears the graph it showed here
			for (const node of nodes) nodesState.addVisualizableNode({ ...node });
			return { failedProperties: 0 };
		}
	)
}));

import CanvasPageHarness from './harness/CanvasPageHarness.svelte';

let container: HTMLElement;
let states!: SessionStates;

function asset(id: string): AbstractAsset {
	return {
		id,
		uri: `http://${id}`,
		nodeName: `Asset ${id}`,
		description: '',
		nodeType: 'AbstractAsset',
		assetProperties: []
	} as unknown as AbstractAsset;
}

function relationship(id: string, source: string, target: string): Relationship {
	return {
		id,
		uri: `http://${id}`,
		label: id,
		nodeType: 'ConnectedToRelationship',
		relationshipType: 'connectedTo',
		relationshipSource: { uri: `http://${source}` },
		relationshipTarget: { uri: `http://${target}` }
	} as unknown as Relationship;
}

/** A promise the test settles. */
function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((res) => (resolve = res));
	return { promise, resolve };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Lets the page handle a scope change (a microtask, then Svelte's update), no timers. */
async function flushScopeChange() {
	await Promise.resolve();
	await Promise.resolve();
	await tick();
}

const storedIds = () =>
	(get(states.nodesState.visualizableNodes) as Array<{ id: string }>).map((n) => n.id).sort();
const storedRelationshipIds = () => get(states.linksState.relationships).map((r) => r.id);
const drawnNodeIds = () =>
	Array.from(
		container.querySelectorAll('svg.d3-force-graph g.node'),
		(el) => (el as unknown as { __data__: { id: string } }).__data__.id
	).sort();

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
	kgRefreshLoaded.set(0);
	canvasDataLoadedForWorkspace.set('');
	selectedWorkspace.set('');
	backend.getAllNodes.mockReset();
	backend.getAllRelationships.mockReset().mockResolvedValue([]);
});

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

/**
 * Opens the canvas for workspace `workspace` (none: no load starts); `cached` nodes are in
 * the store before it opens (as kept from an earlier visit).
 */
async function openCanvas(workspace = 'ws-a', cached: string[] = []) {
	selectedWorkspace.set(workspace);
	const rendered = render(CanvasPageHarness, {
		props: {
			onStates: (s: SessionStates) => {
				states = s;
				for (const id of cached) s.nodesState.addVisualizableNode(asset(id));
			}
		}
	});
	container = rendered.container;
	await tick();
	return rendered;
}

describe('the refresh trigger (F2.1 follow-up)', () => {
	it('opens the canvas while the trigger holds an earlier request', async () => {
		// A change made on an earlier visit of the canvas left the trigger above 0
		kgRefreshTrigger.set(3);
		backend.getAllNodes.mockResolvedValue([asset('a')]);
		// A refresh started while the page is set up fails without a caller to report to
		const failures: unknown[] = [];
		const onFailure = (reason: unknown) => failures.push(reason);
		process.on('unhandledRejection', onFailure);

		try {
			await openCanvas();

			await waitFor(() => expect(storedIds()).toEqual(['a']));
			// One load for opening the page; the trigger's old value asks for nothing more
			await sleep(20);
			expect(failures).toEqual([]);
			expect(backend.getAllNodes).toHaveBeenCalledTimes(1);
		} finally {
			process.off('unhandledRejection', onFailure);
		}
	});

	it('still refreshes on a request made while the page is open', async () => {
		kgRefreshTrigger.set(3);
		backend.getAllNodes.mockResolvedValue([asset('a')]);
		await openCanvas();
		await waitFor(() => expect(storedIds()).toEqual(['a']));

		backend.getAllNodes.mockResolvedValue([asset('a'), asset('b')]);
		kgRefreshTrigger.update((n) => n + 1);

		await waitFor(() => expect(storedIds()).toEqual(['a', 'b']));
	});

	it('stops listening when the page is destroyed', async () => {
		backend.getAllNodes.mockResolvedValue([asset('a')]);
		const { unmount } = await openCanvas();
		await waitFor(() => expect(backend.getAllNodes).toHaveBeenCalledTimes(1));
		unmount();

		kgRefreshTrigger.update((n) => n + 1);
		await sleep(20);

		expect(backend.getAllNodes).toHaveBeenCalledTimes(1);
	});
});

describe('loading one request after another (FE-06)', () => {
	it('loads once when the page opens', async () => {
		backend.getAllNodes.mockResolvedValue([asset('a')]);

		await openCanvas();
		await waitFor(() => expect(get(canvasDataLoadedForWorkspace)).toBe('ws-a'));
		await sleep(20);

		expect(backend.getAllNodes).toHaveBeenCalledTimes(1);
	});

	it('ends two refreshes in quick succession in the latest state', async () => {
		backend.getAllNodes.mockResolvedValue([asset('a')]);
		await openCanvas();
		await waitFor(() => expect(drawnNodeIds()).toEqual(['a']));

		// A first change, then a second one while the first refresh is still loading
		const first = deferred<AbstractAsset[]>();
		backend.getAllNodes.mockReturnValueOnce(first.promise);
		kgRefreshTrigger.update((n) => n + 1);
		await waitFor(() => expect(backend.getAllNodes).toHaveBeenCalledTimes(2));
		backend.getAllNodes.mockResolvedValue([asset('a'), asset('b'), asset('c')]);
		backend.getAllRelationships.mockResolvedValue([relationship('r1', 'b', 'c')]);
		kgRefreshTrigger.update((n) => n + 1);
		// The backend answers the first refresh with the state after the first change
		first.resolve([asset('a'), asset('b')]);

		await waitFor(() => expect(backend.getAllNodes).toHaveBeenCalledTimes(3));
		await waitFor(() => expect(storedIds()).toEqual(['a', 'b', 'c']));
		expect(storedRelationshipIds()).toEqual(['r1']);
		await waitFor(() => expect(drawnNodeIds()).toEqual(['a', 'b', 'c']));
	});

	it('runs a refresh requested during the first load after it', async () => {
		const opening = deferred<AbstractAsset[]>();
		backend.getAllNodes.mockReturnValueOnce(opening.promise);
		await openCanvas();
		await waitFor(() => expect(backend.getAllNodes).toHaveBeenCalledTimes(1));

		backend.getAllNodes.mockResolvedValue([asset('a'), asset('b')]);
		kgRefreshTrigger.update((n) => n + 1);
		expect(backend.getAllNodes).toHaveBeenCalledTimes(1);
		opening.resolve([asset('a')]);

		await waitFor(() => expect(storedIds()).toEqual(['a', 'b']));
		expect(backend.getAllNodes).toHaveBeenCalledTimes(2);
	});
});

describe('answers that belong to something gone (FE-05)', () => {
	it('drops the old workspace’s answer after a switch', async () => {
		const oldAnswer = deferred<AbstractAsset[]>();
		backend.getAllNodes.mockReturnValueOnce(oldAnswer.promise);
		await openCanvas('ws-a');
		await waitFor(() => expect(backend.getAllNodes).toHaveBeenCalledTimes(1));

		// The workspace changes while workspace A's nodes are on their way
		backend.getAllNodes.mockResolvedValue([asset('b1')]);
		resetSessionState(states, 'workspace');
		selectedWorkspace.set('ws-b');

		// Workspace B loads without waiting for A's answer
		await waitFor(() => expect(storedIds()).toEqual(['b1']));
		oldAnswer.resolve([asset('a1'), asset('a2')]);
		await sleep(20);

		expect(storedIds()).toEqual(['b1']);
		expect(get(canvasDataLoadedForWorkspace)).toBe('ws-b');
		await waitFor(() => expect(drawnNodeIds()).toEqual(['b1']));
	});

	it('shows nothing of the previous session after a forced sign-out', async () => {
		backend.getAllNodes.mockResolvedValue([asset('a1')]);
		const relationships = deferred<Relationship[]>();
		backend.getAllRelationships.mockReturnValueOnce(relationships.promise);
		await openCanvas('ws-a');
		await waitFor(() => expect(storedIds()).toEqual(['a1']));

		// A 401 signs the user out while the relationships are on their way
		resetSessionState(states, 'sign-out');
		relationships.resolve([relationship('r1', 'a1', 'a1')]);
		await sleep(20);

		expect(storedIds()).toEqual([]);
		expect(storedRelationshipIds()).toEqual([]);
		expect(get(canvasDataLoadedForWorkspace)).toBe('');
		await waitFor(() => expect(drawnNodeIds()).toEqual([]));
	});

	it('drops the answers of a canvas that was closed meanwhile', async () => {
		const answer = deferred<AbstractAsset[]>();
		backend.getAllNodes.mockReturnValueOnce(answer.promise);
		const { unmount } = await openCanvas('ws-a');
		await waitFor(() => expect(backend.getAllNodes).toHaveBeenCalledTimes(1));

		unmount();
		answer.resolve([asset('a1')]);
		await sleep(20);

		expect(storedIds()).toEqual([]);
		// Not marked as loaded: the next visit loads the workspace
		expect(get(canvasDataLoadedForWorkspace)).toBe('');
		expect(backend.getAllRelationships).not.toHaveBeenCalled();
	});
});

describe('scope changes, closed pages and queued requests', () => {
	it('removes the old drawing at once when the scope ends during a refresh', async () => {
		backend.getAllNodes.mockResolvedValue([asset('a1')]);
		await openCanvas('ws-a');
		await waitFor(() => expect(drawnNodeIds()).toEqual(['a1']));

		backend.getAllNodes.mockReturnValueOnce(new Promise(() => {}));
		kgRefreshTrigger.update((n) => n + 1);
		await sleep(150);
		// Within the scope the drawing stays while the refresh loads
		expect(drawnNodeIds()).toEqual(['a1']);

		resetSessionState(states, 'workspace');

		// Gone once the scope change has been handled, before the 100 ms redraw timer
		await flushScopeChange();
		expect(drawnNodeIds()).toEqual([]);
	});

	it('loads again when the page closed during a refresh', async () => {
		backend.getAllNodes.mockResolvedValue([asset('a')]);
		backend.getAllRelationships.mockResolvedValue([relationship('r1', 'a', 'a')]);
		const first = await openCanvas('ws-a');
		await waitFor(() => expect(storedRelationshipIds()).toEqual(['r1']));

		// The page closes after the refresh refilled the nodes, before the relationships
		backend.getAllRelationships.mockReturnValueOnce(new Promise(() => {}));
		kgRefreshTrigger.update((n) => n + 1);
		await waitFor(() => expect(backend.getAllRelationships).toHaveBeenCalledTimes(2));
		first.unmount();
		expect(get(canvasDataLoadedForWorkspace)).toBe('');

		// The next visit finds the nodes in the store, but loads again
		await openCanvas('ws-a', ['a']);

		await waitFor(() => expect(storedRelationshipIds()).toEqual(['r1']));
		expect(backend.getAllNodes).toHaveBeenCalledTimes(3);
	});

	it('refreshes on opening after a change asked for it while no canvas was open', async () => {
		backend.getAllNodes.mockResolvedValue([asset('a'), asset('b')]);
		const first = await openCanvas('ws-a');
		await waitFor(() => expect(get(canvasDataLoadedForWorkspace)).toBe('ws-a'));
		first.unmount();

		// A delete saved after the page closed removes b and asks for a refresh
		backend.getAllNodes.mockResolvedValue([asset('a')]);
		kgRefreshTrigger.update((n) => n + 1);
		await openCanvas('ws-a', ['a']);

		await waitFor(() => expect(backend.getAllNodes).toHaveBeenCalledTimes(2));
		await waitFor(() => expect(storedIds()).toEqual(['a']));
	});

	it('opens without reloading when no change is pending', async () => {
		backend.getAllNodes.mockResolvedValue([asset('a')]);
		const first = await openCanvas('ws-a');
		await waitFor(() => expect(get(canvasDataLoadedForWorkspace)).toBe('ws-a'));
		first.unmount();

		await openCanvas('ws-a', ['a']);
		await sleep(20);

		expect(backend.getAllNodes).toHaveBeenCalledTimes(1);
	});

	it('drops a refresh queued before a sign-out', async () => {
		backend.getAllNodes.mockResolvedValue([asset('a')]);
		await openCanvas('ws-a');
		await waitFor(() => expect(get(canvasDataLoadedForWorkspace)).toBe('ws-a'));

		const first = deferred<AbstractAsset[]>();
		backend.getAllNodes.mockReturnValueOnce(first.promise);
		kgRefreshTrigger.update((n) => n + 1);
		await waitFor(() => expect(backend.getAllNodes).toHaveBeenCalledTimes(2));
		kgRefreshTrigger.update((n) => n + 1);

		resetSessionState(states, 'sign-out');
		first.resolve([asset('a')]);
		await sleep(20);

		expect(backend.getAllNodes).toHaveBeenCalledTimes(2);
		expect(storedIds()).toEqual([]);
	});

	it('removes the old drawing once a switch selects another workspace whose load is pending', async () => {
		backend.getAllNodes.mockResolvedValue([asset('a1'), asset('a2')]);
		await openCanvas('ws-a');
		await waitFor(() => expect(drawnNodeIds()).toEqual(['a1', 'a2']));

		// A refresh is loading when the workspaces page switches to B; B's nodes are slow too
		backend.getAllNodes.mockReturnValue(new Promise(() => {}));
		kgRefreshTrigger.update((n) => n + 1);
		await waitFor(() => expect(backend.getAllNodes).toHaveBeenCalledTimes(2));
		const token = beginWorkspaceSwitch();
		resetSessionState(states, 'workspace');
		selectedWorkspace.set('ws-b');
		endWorkspaceSwitch(token);

		// Gone once the scope change has been handled, before the 100 ms redraw timer
		await flushScopeChange();
		expect(drawnNodeIds()).toEqual([]);
		await waitFor(() => expect(backend.getAllNodes).toHaveBeenCalledTimes(3));
	});

	it('loads again on the next visit when the relationships failed to load', async () => {
		backend.getAllNodes.mockResolvedValue([asset('a')]);
		backend.getAllRelationships.mockRejectedValueOnce(new Error('Bad Gateway'));
		const first = await openCanvas('ws-a');
		await waitFor(() => expect(storedIds()).toEqual(['a']));
		await sleep(20);
		expect(get(canvasDataLoadedForWorkspace)).toBe('');
		// A failed run is not repeated on its own
		expect(backend.getAllNodes).toHaveBeenCalledTimes(1);
		first.unmount();

		backend.getAllRelationships.mockResolvedValue([relationship('r1', 'a', 'a')]);
		await openCanvas('ws-a', ['a']);

		await waitFor(() => expect(storedRelationshipIds()).toEqual(['r1']));
		expect(get(canvasDataLoadedForWorkspace)).toBe('ws-a');
	});
});
