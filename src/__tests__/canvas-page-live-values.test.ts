import { describe, it, expect, vi, beforeAll, beforeEach, afterAll, afterEach } from 'vitest';
import { render, waitFor, cleanup, fireEvent } from '@testing-library/svelte';
import { tick } from 'svelte';
import { get, type Writable } from 'svelte/store';
import {
	backendNodesData,
	canvasDataLoadedForWorkspace,
	kgRefreshTrigger,
	nodeClasses,
	rightPanelState,
	selectedWorkspace
} from '$lib/stores';
import { resetSessionState, type SessionStates } from '$lib/session-state';
import { SessionRenewedError } from '$lib/errors';

// Live values on the canvas (F8.2, decision 25): while the canvas is open and the tab visible,
// the streaming properties' values are read again (one request) and shown in the stores, the
// inspector and the panel without Refresh, without a reload or a redraw; reads stop when the
// canvas closes, the tab is hidden, the workspace switches or the user signs out; a failed
// read is a quiet notice, never a sign-out. The real page and loader run in jsdom; the
// backend is mocked, and the interval is shortened.

vi.mock('../routes/canvas/RightPanel.svelte', async () => import('./harness/Empty.svelte'));
vi.mock('svelte-jsoneditor', async () => ({
	JSONEditor: (await import('./harness/JsonEditorProbe.svelte')).default
}));
vi.mock('$lib/utils/live-values', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/utils/live-values')>()),
	LIVE_VALUES_INTERVAL_MS: 40
}));

const backend = vi.hoisted(() => ({
	getAllNodes: vi.fn(),
	getAllRelationships: vi.fn(),
	getNode: vi.fn(),
	getNodesByClass: vi.fn()
}));
vi.mock('$apis/sindit-backend/kg', () => backend);

import CanvasPageHarness from './harness/CanvasPageHarness.svelte';

const BASE = process.env.PUBLIC_SINDIT_BACKEND_API_BASE_URI ?? 'http://';
const uri = (id: string) => `${BASE}${id}`;

type BackendNode = { uri: string; class_uri: string; label: string; [key: string]: unknown };
const streaming = (
	id: string,
	propertyValue: unknown,
	propertyValueTimestamp = 't1'
): BackendNode => ({
	uri: uri(id),
	class_uri: nodeClasses.StreamingProperty,
	label: `Property ${id}`,
	propertyValue,
	propertyValueTimestamp,
	streamingTopic: 'demo/topic'
});
const asset = (id: string, properties: BackendNode[]): BackendNode => ({
	uri: uri(id),
	class_uri: nodeClasses.AbstractAsset,
	label: `Asset ${id}`,
	assetProperties: properties
});

function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (reason: unknown) => void;
	const promise = new Promise<T>((res, rej) => ((resolve = res), (reject = rej)));
	return { promise, resolve, reject };
}

type StoredNode = { id: string; propertyValue?: unknown; propertyValueTimestamp?: unknown };
type States = SessionStates & {
	nodesState: { visualizableNodes: Writable<StoredNode[]> };
};

let container: HTMLElement;
let states: States;
let visibility: DocumentVisibilityState;

const storedValue = (id: string) =>
	get(states.nodesState.visualizableNodes).find((n) => n.id === id)?.propertyValue;
const storedIds = () =>
	get(states.nodesState.visualizableNodes)
		.map((n) => n.id)
		.sort();
const drawnNodes = () => Array.from(container.querySelectorAll('svg.d3-force-graph g.node'));
const drawnNode = (id: string) =>
	drawnNodes().find((el) => (el as unknown as { __data__: { id: string } }).__data__.id === id);
const inspector = () =>
	JSON.parse(container.querySelector('[data-testid="inspector"]')?.textContent ?? 'null');
const notice = () => container.querySelector('.live-values-notice')?.textContent?.trim() ?? null;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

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
	visibility = 'visible';
	vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
	localStorage.clear();
	kgRefreshTrigger.set(0);
	canvasDataLoadedForWorkspace.set('');
	selectedWorkspace.set('');
	backendNodesData.set([]);
	rightPanelState.set({ type: null, mode: 'create' });
	backend.getAllNodes.mockReset();
	backend.getAllRelationships.mockReset().mockResolvedValue([]);
	backend.getNode.mockReset().mockRejectedValue(new Error('not expected'));
	backend.getNodesByClass.mockReset().mockResolvedValue([]);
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

async function openWithTemperature(value: unknown = 21.5) {
	const property = streaming('ws/temp', value);
	backend.getAllNodes.mockResolvedValue([property, asset('ws/machine', [{ ...property }])]);
	backend.getNodesByClass.mockResolvedValue([streaming('ws/temp', value)]);
	const rendered = await openCanvas();
	await waitFor(() => expect(drawnNode('ws/temp')).toBeTruthy());
	return rendered;
}

describe('live values on the canvas (F8.2)', () => {
	it('shows a changed value without Refresh, in one request, without reloading or redrawing', async () => {
		await openWithTemperature(21.5);
		const drawn = drawnNodes();

		backend.getNodesByClass.mockResolvedValue([streaming('ws/temp', 22.25, 't2')]);

		await waitFor(() => expect(storedValue('ws/temp')).toBe(22.25));
		// One request for all streaming properties, their values only
		expect(backend.getNodesByClass).toHaveBeenCalledWith(nodeClasses.StreamingProperty, 0, 0, 1000);
		// The inspector shows it, nested in the asset too
		await waitFor(() => {
			const data = inspector() as BackendNode[];
			expect(data[0]).toMatchObject({ propertyValue: 22.25, propertyValueTimestamp: 't2' });
			expect((data[1].assetProperties as BackendNode[])[0].propertyValue).toBe(22.25);
		});
		// The panel opens with it
		await fireEvent.click(drawnNode('ws/temp')!);
		expect(get(rightPanelState).data).toMatchObject({ propertyValue: 22.25 });
		// Nothing loaded again, nothing redrawn (a redraw replaces the node elements)
		await sleep(150);
		expect(backend.getAllNodes).toHaveBeenCalledTimes(1);
		expect(drawnNodes()).toEqual(drawn);
		expect(drawnNodes().every((el) => el.isConnected)).toBe(true);
	});

	it('sends no request without streaming properties', async () => {
		backend.getAllNodes.mockResolvedValue([asset('ws/machine', [])]);
		await openCanvas();
		await waitFor(() => expect(drawnNode('ws/machine')).toBeTruthy());
		await sleep(150);
		expect(backend.getNodesByClass).not.toHaveBeenCalled();
	});

	it('stops when the canvas closes', async () => {
		const { unmount } = await openWithTemperature();
		await waitFor(() => expect(backend.getNodesByClass).toHaveBeenCalled());

		unmount();
		const calls = backend.getNodesByClass.mock.calls.length;
		await sleep(150);
		expect(backend.getNodesByClass).toHaveBeenCalledTimes(calls);
	});

	it('stops while the tab is hidden and reads again once it is visible', async () => {
		await openWithTemperature(21.5);
		await waitFor(() => expect(backend.getNodesByClass).toHaveBeenCalled());

		visibility = 'hidden';
		document.dispatchEvent(new Event('visibilitychange'));
		await sleep(60); // a read on its way may still end
		const calls = backend.getNodesByClass.mock.calls.length;
		backend.getNodesByClass.mockResolvedValue([streaming('ws/temp', 30)]);
		await sleep(150);
		expect(backend.getNodesByClass).toHaveBeenCalledTimes(calls);
		expect(storedValue('ws/temp')).toBe(21.5);

		visibility = 'visible';
		document.dispatchEvent(new Event('visibilitychange'));
		await waitFor(() => expect(storedValue('ws/temp')).toBe(30));
	});

	it('drops the old workspace’s values after a switch and reads the new one’s', async () => {
		await openWithTemperature(21.5);
		await waitFor(() => expect(backend.getNodesByClass).toHaveBeenCalled());
		const oldAnswer = deferred<BackendNode[]>();
		backend.getNodesByClass.mockReturnValue(oldAnswer.promise);
		const calls = backend.getNodesByClass.mock.calls.length;
		await waitFor(() => expect(backend.getNodesByClass.mock.calls.length).toBeGreaterThan(calls));

		// The switch to workspace B while A's values are on their way; B has a property with
		// the same id (the answer must not reach it)
		backend.getAllNodes.mockResolvedValue([streaming('ws/temp', 'b-value'), streaming('ws/b', 1)]);
		resetSessionState(states, 'workspace');
		selectedWorkspace.set('ws-b');
		await waitFor(() => expect(storedIds()).toEqual(['ws/b', 'ws/temp']));
		backend.getNodesByClass.mockResolvedValue([streaming('ws/b', 2)]);
		oldAnswer.resolve([streaming('ws/temp', 99)]);
		await sleep(20);
		expect(storedValue('ws/temp')).toBe('b-value');

		// B's values are read from then on
		await waitFor(() => expect(storedValue('ws/b')).toBe(2));
		expect(storedValue('ws/temp')).toBe('b-value');
	});

	it('stops after a sign-out', async () => {
		await openWithTemperature();
		await waitFor(() => expect(backend.getNodesByClass).toHaveBeenCalled());

		resetSessionState(states, 'sign-out');
		await sleep(60);
		const calls = backend.getNodesByClass.mock.calls.length;
		await sleep(150);
		expect(backend.getNodesByClass).toHaveBeenCalledTimes(calls);
		expect(storedIds()).toEqual([]);
	});

	it('drops values read before a refresh that loaded newer ones', async () => {
		await openWithTemperature(21.5);
		await waitFor(() => expect(backend.getNodesByClass).toHaveBeenCalled());
		const oldAnswer = deferred<BackendNode[]>();
		backend.getNodesByClass.mockReturnValue(oldAnswer.promise);
		const calls = backend.getNodesByClass.mock.calls.length;
		await waitFor(() => expect(backend.getNodesByClass.mock.calls.length).toBeGreaterThan(calls));

		backend.getAllNodes.mockResolvedValue([streaming('ws/temp', 25)]);
		kgRefreshTrigger.update((n) => n + 1);
		await waitFor(() => expect(storedValue('ws/temp')).toBe(25));
		oldAnswer.resolve([streaming('ws/temp', 22)]);
		await sleep(20);
		expect(storedValue('ws/temp')).toBe(25);
	});

	it('shows a quiet notice when a read fails, never a sign-out, until a read succeeds', async () => {
		const unauthorized = vi.fn();
		window.addEventListener('sindit:unauthorized', unauthorized);
		try {
			await openWithTemperature(21.5);
			backend.getNodesByClass.mockRejectedValue(new SessionRenewedError('/api/proxy'));

			await waitFor(() => expect(notice()).toContain('Live values could not be updated'));
			expect(container.querySelector('.live-values-notice')?.getAttribute('role')).toBe('status');
			expect(container.querySelector('[role="alert"]')).toBe(null);
			expect(unauthorized).not.toHaveBeenCalled();
			expect(get(selectedWorkspace)).toBe('ws');
			expect(storedValue('ws/temp')).toBe(21.5);

			backend.getNodesByClass.mockResolvedValue([streaming('ws/temp', 23)]);
			await waitFor(() => expect(storedValue('ws/temp')).toBe(23));
			expect(notice()).toBe(null);
		} finally {
			window.removeEventListener('sindit:unauthorized', unauthorized);
		}
	});
});
