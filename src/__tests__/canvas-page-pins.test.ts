import { describe, it, expect, vi, beforeAll, beforeEach, afterAll, afterEach } from 'vitest';
import { render, waitFor, cleanup } from '@testing-library/svelte';
import { get } from 'svelte/store';
import type { AbstractAsset } from '$lib/types';
import {
	canvasDataLoadedForWorkspace,
	kgRefreshLoaded,
	kgRefreshTrigger,
	selectedWorkspace
} from '$lib/stores';
import { resetSessionState, type SessionStates } from '$lib/session-state';
import { clearStoredPins, pinsKey, readStoredPins, startPinsSignIn } from '$lib/utils/canvas-pins';
import type { AuthState } from '$lib/components/states/auth.svelte';
import { storedProfile } from './harness/stored-profile';

// F6.3: the user's canvas pins survive a browser reload (localStorage, per user and
// workspace). A "reload" here opens the page again on fresh states, which load the graph
// from the (mocked) backend. Child components the graph doesn't need are replaced.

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
// How many nodes' properties the next loads fail to fetch (a partial load)
const partial = vi.hoisted(() => ({ failedProperties: 0 }));

// Loading backend nodes into the states is not under test: add them as they are.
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
			return { failedProperties: partial.failedProperties };
		}
	)
}));

import CanvasPageHarness from './harness/CanvasPageHarness.svelte';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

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

type Datum = {
	id: string;
	x?: number;
	y?: number;
	fx?: number | null;
	fy?: number | null;
	isPinned?: boolean;
};
const datum = (el: Element) => (el as unknown as { __data__: Datum }).__data__;

let container: HTMLElement;
let states: SessionStates & { authState: AuthState };

const drawnNodes = () => Array.from(container.querySelectorAll('svg.d3-force-graph g.node'));
const drawnNodeIds = () =>
	drawnNodes()
		.map((el) => datum(el).id)
		.sort();
const drawnNode = (id: string) => drawnNodes().find((el) => datum(el).id === id)!;
const nodeDatum = (id: string) => datum(drawnNode(id));

// jsdom has no SVG lengths (d3-zoom) nor SVG geometry (d3-drag maps the pointer with it;
// identity here, so a drag moves a node by the pointer's offset)
const svgLength = { get: () => ({ baseVal: { value: 800 } }), configurable: true };

beforeAll(() => {
	Object.defineProperty(SVGSVGElement.prototype, 'width', svgLength);
	Object.defineProperty(SVGSVGElement.prototype, 'height', svgLength);
	Object.defineProperty(SVGSVGElement.prototype, 'createSVGPoint', {
		value: () => ({
			x: 0,
			y: 0,
			matrixTransform(this: { x: number; y: number }) {
				return { x: this.x, y: this.y };
			}
		}),
		configurable: true
	});
	Object.defineProperty(SVGElement.prototype, 'getScreenCTM', {
		value: () => ({ inverse: () => ({}) }),
		configurable: true
	});
});

afterAll(() => {
	delete (SVGSVGElement.prototype as { width?: unknown }).width;
	delete (SVGSVGElement.prototype as { height?: unknown }).height;
	delete (SVGSVGElement.prototype as { createSVGPoint?: unknown }).createSVGPoint;
	delete (SVGElement.prototype as { getScreenCTM?: unknown }).getScreenCTM;
});

beforeEach(() => {
	vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
	localStorage.clear();
	selectedWorkspace.set('');
	canvasDataLoadedForWorkspace.set('');
	kgRefreshTrigger.set(0);
	kgRefreshLoaded.set(0);
	backend.getAllNodes.mockReset();
	backend.getAllRelationships.mockReset().mockResolvedValue([]);
	partial.failedProperties = 0;
});

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

/**
 * Opens the canvas as `user` (null: signed out) in `workspace`, as after a browser reload:
 * fresh states, the graph (`ids`) loaded from the backend.
 */
async function openCanvas(
	user: string | null,
	workspace: string,
	ids: string[],
	{ complete = true } = {}
) {
	cleanup();
	backend.getAllNodes.mockResolvedValue(ids.map(asset));
	canvasDataLoadedForWorkspace.set('');
	selectedWorkspace.set(workspace);
	({ container } = render(CanvasPageHarness, {
		props: {
			onStates: (s: typeof states) => {
				states = s;
				if (user) signIn(s, user);
			}
		}
	}));
	if (complete) await waitFor(() => expect(get(canvasDataLoadedForWorkspace)).toBe(workspace));
	await waitFor(() => expect(drawnNodeIds()).toEqual([...ids].sort()));
}

const PROFILE_KEY = 'sindit_auth_user';
const pinKeys = () => Object.keys(localStorage).filter((k) => k.startsWith('sindit_canvas_pins:'));

/** Signed in, as the browser keeps it (all its tabs share it) and as the page's state has it. */
function signIn(s: typeof states, user: string) {
	s.authState.pinsSignIn = startPinsSignIn();
	localStorage.setItem(PROFILE_KEY, storedProfile({ username: user }));
	s.authState.user.set({ username: user });
}

/** Drags a drawn node by (dx, dy) with the mouse, holding Shift if `shift` (pins it). */
function drag(id: string, dx: number, dy: number, shift = false) {
	const view = document.defaultView!;
	const mouse = (type: string, x: number, y: number) => {
		const e = new MouseEvent(type, {
			bubbles: true,
			button: 0,
			clientX: x,
			clientY: y,
			shiftKey: shift
		});
		Object.defineProperty(e, 'view', { value: view });
		return e;
	};
	drawnNode(id).dispatchEvent(mouse('mousedown', 0, 0));
	drawnNode(id).dispatchEvent(mouse('mousemove', dx, dy));
	drawnNode(id).dispatchEvent(mouse('mouseup', dx, dy));
}

function doubleClick(id: string) {
	drawnNode(id)
		.querySelector('circle, rect')!
		.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
}

function storePins(user: string, workspace: string, pins: Record<string, [number, number]>) {
	const entries = Object.fromEntries(
		Object.entries(pins).map(([id, [fx, fy]]) => [id, { fx, fy }])
	);
	localStorage.setItem(pinsKey(user, workspace), JSON.stringify({ version: 1, pins: entries }));
}

const storedPins = (user: string, workspace: string) =>
	Object.fromEntries(readStoredPins(user, workspace));

describe('canvas pins survive a browser reload (F6.3)', () => {
	it('pins a node at the same place after a reload', async () => {
		await openCanvas('alice', 'ws', ['a', 'b']);
		const start = { x: nodeDatum('a').x!, y: nodeDatum('a').y! };
		drag('a', 10, 20, true);
		const pinned = { fx: start.x + 10, fy: start.y + 20 };
		expect(storedPins('alice', 'ws')).toEqual({ a: pinned });

		await openCanvas('alice', 'ws', ['a', 'b']);

		expect(nodeDatum('a')).toMatchObject({ ...pinned, isPinned: true });
		expect(drawnNode('a').querySelector('.pin-indicator')).not.toBeNull();
		expect(nodeDatum('b')).toMatchObject({ isPinned: false });
		expect(nodeDatum('b').fx ?? null).toBeNull();
	});

	it('restores a pin at its place under a fixed layout', async () => {
		localStorage.setItem('canvasLayoutType', 'grid');
		storePins('alice', 'ws', { a: [123, 45] });

		await openCanvas('alice', 'ws', ['a', 'b']);
		await sleep(50);

		const pinned = { fx: 123, fy: 45, x: 123, y: 45 };
		expect(nodeDatum('a')).toMatchObject({ ...pinned, isPinned: true });
		expect(storedPins('alice', 'ws')).toEqual({ a: { fx: 123, fy: 45 } });
	});

	it('keeps a pin dragged away from its grid cell there after a reload', async () => {
		localStorage.setItem('canvasLayoutType', 'grid');
		await openCanvas('alice', 'ws', ['a', 'b']);
		await waitFor(() => expect(nodeDatum('a').fx).not.toBeNull()); // in its grid cell
		const cell = { x: nodeDatum('a').x!, y: nodeDatum('a').y! };
		drag('a', 30, 40, true);
		const pinned = { fx: cell.x + 30, fy: cell.y + 40 };
		expect(storedPins('alice', 'ws')).toEqual({ a: pinned });

		await openCanvas('alice', 'ws', ['a', 'b']);
		await sleep(50);

		expect(nodeDatum('a')).toMatchObject({ ...pinned, x: pinned.fx, y: pinned.fy });
		expect(nodeDatum('b').fx).not.toBeNull(); // b keeps its grid cell
	});

	it('restores the pins when a refresh retries a first load that failed', async () => {
		storePins('alice', 'ws', { a: [10, 20] });
		backend.getAllNodes.mockRejectedValueOnce(new Error('Bad Gateway'));
		selectedWorkspace.set('ws');
		({ container } = render(CanvasPageHarness, {
			props: {
				onStates: (s: typeof states) => {
					states = s;
					signIn(s, 'alice');
				}
			}
		}));
		await waitFor(() => expect(backend.getAllNodes).toHaveBeenCalledTimes(1));
		await sleep(20);
		expect(storedPins('alice', 'ws')).toEqual({ a: { fx: 10, fy: 20 } });

		backend.getAllNodes.mockResolvedValue([asset('a')]);
		kgRefreshTrigger.update((n) => n + 1); // as Retry does

		await waitFor(() => expect(drawnNodeIds()).toEqual(['a']));
		expect(nodeDatum('a')).toMatchObject({ fx: 10, fy: 20, isPinned: true });
		expect(storedPins('alice', 'ws')).toEqual({ a: { fx: 10, fy: 20 } });
	});

	it('keeps the pins of nodes a partial load left out', async () => {
		storePins('alice', 'ws', { a: [10, 20], missing: [30, 40] });
		partial.failedProperties = 1;

		await openCanvas('alice', 'ws', ['a'], { complete: false });
		const both = { a: { fx: 10, fy: 20 }, missing: { fx: 30, fy: 40 } };
		expect(storedPins('alice', 'ws')).toEqual(both);

		doubleClick('a'); // unpin a visible node
		expect(storedPins('alice', 'ws')).toEqual({ missing: { fx: 30, fy: 40 } });
	});

	it('stores nothing once another tab signed out', async () => {
		await openCanvas('alice', 'ws', ['a']);
		localStorage.removeItem(PROFILE_KEY); // signed out in another tab

		drag('a', 10, 10, true);

		expect(nodeDatum('a')).toMatchObject({ isPinned: true });
		expect(pinKeys()).toEqual([]);
	});

	it('stores nothing once another tab signed out and in again as the same user', async () => {
		await openCanvas('alice', 'ws', ['a']);
		// Another tab: sign-out (removes the pins), then a new sign-in as alice
		clearStoredPins();
		localStorage.removeItem(PROFILE_KEY);
		startPinsSignIn();
		localStorage.setItem(PROFILE_KEY, storedProfile({ username: 'alice' }));

		drag('a', 10, 10, true);

		expect(nodeDatum('a')).toMatchObject({ isPinned: true });
		expect(pinKeys()).toEqual([]);
	});

	it('reads an entry of another shape as no pins', () => {
		localStorage.setItem(pinsKey('alice', 'ws'), '{"version":1,"pins":[{"fx":1,"fy":2}]}');
		expect(storedPins('alice', 'ws')).toEqual({});
		localStorage.setItem(pinsKey('alice', 'ws'), '{"version":2,"pins":{"a":{"fx":1,"fy":2}}}');
		expect(storedPins('alice', 'ws')).toEqual({});
	});

	it("does not apply another workspace's or another user's pins", async () => {
		storePins('bob', 'ws', { a: [1, 2] });
		storePins('alice', 'other', { a: [3, 4] });

		await openCanvas('alice', 'ws', ['a']);

		expect(nodeDatum('a')).toMatchObject({ isPinned: false });
		expect(nodeDatum('a').fx ?? null).toBeNull();
		expect(storedPins('bob', 'ws')).toEqual({ a: { fx: 1, fy: 2 } });
		expect(storedPins('alice', 'other')).toEqual({ a: { fx: 3, fy: 4 } });
	});

	it('stores no pins while no user is signed in', async () => {
		await openCanvas(null, 'ws', ['a']);
		drag('a', 10, 10, true);

		expect(nodeDatum('a')).toMatchObject({ isPinned: true });
		expect(pinKeys()).toEqual([]);
	});

	it('drops stored pins of nodes that no longer exist', async () => {
		storePins('alice', 'ws', { a: [10, 20], gone: [30, 40] });

		await openCanvas('alice', 'ws', ['a', 'b']);

		expect(storedPins('alice', 'ws')).toEqual({ a: { fx: 10, fy: 20 } });
	});

	it('removes the stored pin when the node is unpinned by double-click', async () => {
		storePins('alice', 'ws', { a: [10, 20], b: [30, 40] });
		await openCanvas('alice', 'ws', ['a', 'b']);

		doubleClick('a');
		expect(storedPins('alice', 'ws')).toEqual({ b: { fx: 30, fy: 40 } });

		doubleClick('b');
		expect(localStorage.getItem(pinsKey('alice', 'ws'))).toBeNull();
	});

	it('stores a pin made by double-click and its new place after a drag', async () => {
		await openCanvas('alice', 'ws', ['a']);
		doubleClick('a');
		const { x, y } = nodeDatum('a');
		expect(storedPins('alice', 'ws')).toEqual({ a: { fx: x, fy: y } });

		drag('a', 5, 5);

		expect(storedPins('alice', 'ws')).toEqual({ a: { fx: x! + 5, fy: y! + 5 } });
	});

	it('clears every stored pin on sign-out, and nothing else', async () => {
		localStorage.setItem('canvasLayoutType', 'force');
		storePins('alice', 'ws', { a: [10, 20] });
		storePins('bob', 'ws', { a: [1, 2] });
		await openCanvas('alice', 'ws', ['a']);

		resetSessionState(states, 'sign-out');

		expect(pinKeys()).toEqual([]);
		expect(localStorage.getItem('canvasLayoutType')).toBe('force');
	});

	it('keeps the stored pins on a workspace switch', async () => {
		storePins('alice', 'ws', { a: [10, 20] });
		await openCanvas('alice', 'ws', ['a']);

		resetSessionState(states, 'workspace');

		expect(storedPins('alice', 'ws')).toEqual({ a: { fx: 10, fy: 20 } });
	});

	it('treats storage that fails or holds something else as no stored pins', async () => {
		localStorage.setItem(pinsKey('alice', 'ws'), 'not json');
		await openCanvas('alice', 'ws', ['a']);
		expect(nodeDatum('a')).toMatchObject({ isPinned: false });

		// Only the pins' entries fail: the rest of the app reads its own entries as before
		const read = Storage.prototype.getItem;
		const write = Storage.prototype.setItem;
		vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, key) {
			if (key.startsWith('sindit_canvas_pins')) throw new Error('disabled');
			return read.call(this, key);
		});
		vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
			if (key.startsWith('sindit_canvas_pins')) throw new Error('quota');
			write.call(this, key, value);
		});
		await openCanvas('alice', 'ws', ['a']);
		drag('a', 10, 10, true); // pinned in memory; storing it fails quietly

		expect(nodeDatum('a')).toMatchObject({ isPinned: true });
	});
});
