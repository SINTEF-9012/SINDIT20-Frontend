import { describe, it, expect, vi, beforeAll, beforeEach, afterAll, afterEach } from 'vitest';
import { render, waitFor, cleanup } from '@testing-library/svelte';
import { tick } from 'svelte';
import { get } from 'svelte/store';
import type { AbstractAsset } from '$lib/types';
import {
	canvasDataLoadedForWorkspace,
	kgRefreshLoaded,
	kgRefreshTrigger,
	selectedWorkspace
} from '$lib/stores';
import type { SessionStates } from '$lib/session-state';

// F8.6: a canvas load read `kg/nodes` twice (the second an empty page after a short one,
// F4.4's end-of-list check) and `kg/relationship` once. The knowledge-graph lists backend
// B3.10 fills return full pages until the last, so a short page ends them (decision 26); other
// lists keep the empty-page end. The real kg client and pager run; the backend is mocked at
// `authenticatedFetch`.

const api = vi.hoisted(() => ({ authenticatedFetch: vi.fn() }));
vi.mock('$lib/api-client', () => api);

vi.mock('../routes/canvas/RightPanel.svelte', async () => import('./harness/Empty.svelte'));
vi.mock('../routes/canvas/ToolboxSidebar.svelte', async () => import('./harness/Empty.svelte'));
vi.mock('svelte-jsoneditor', async () => ({
	JSONEditor: (await import('./harness/Empty.svelte')).default
}));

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
			beforeWrite();
			for (const node of nodes) nodesState.addVisualizableNode({ ...node });
			return { failedProperties: 0 };
		}
	)
}));

import { getAllNodes, getAllNodesByClass, getAllRelationships } from '$apis/sindit-backend/kg';
import { getAllDataspaces } from '$apis/sindit-backend/dataspace';
import { fetchAllPages } from '$lib/pagination';
import CanvasPageHarness from './harness/CanvasPageHarness.svelte';

function asset(n: number) {
	return {
		id: `a${n}`,
		uri: `http://a${n}`,
		nodeName: `Asset ${n}`,
		description: '',
		nodeType: 'AbstractAsset',
		assetProperties: []
	};
}

function relationship(n: number) {
	return {
		uri: `http://r${n}`,
		class_uri: 'urn:samm:sindit.sintef.no:1.0.0#ConnectedToRelationship',
		label: `r${n}`,
		relationshipSource: { uri: 'http://a0' },
		relationshipTarget: { uri: 'http://a1' }
	};
}

/** The backend: `total` items of each list, paged by `skip` and `limit` as B3.10 does. */
function backendOf(total: number) {
	api.authenticatedFetch.mockImplementation(async (url: string) => {
		const params = new URLSearchParams(url.slice(url.lastIndexOf('?') + 1));
		const skip = Number(params.get('skip') ?? 0);
		const limit = Number(params.get('limit') ?? 10);
		const count = Math.max(0, Math.min(limit, total - skip));
		const make = url.includes('kg/relationship') ? relationship : asset;
		const items = Array.from({ length: count }, (_, i) => make(skip + i));
		return new Response(JSON.stringify(items), { status: 200 });
	});
}

/** The list reads sent so far, as `<endpoint> skip=<n>`. */
function reads(endpoint: string) {
	return api.authenticatedFetch.mock.calls
		.map(([url]) => String(url))
		.filter((url) => url.includes(`endpoint=${endpoint}?`))
		.map((url) => `${endpoint} skip=${new URLSearchParams(url.split('?').pop()).get('skip')}`);
}

beforeEach(() => {
	api.authenticatedFetch.mockReset();
});

describe('fetchAllPages with shortPageEnds (F8.6)', () => {
	const pages = (sizes: number[]) =>
		vi.fn(async (_depth: number, skip: number, limit: number) =>
			Array.from({ length: sizes[skip / limit] ?? 0 }, (_, i) => skip + i)
		);

	it('ends at a short page', async () => {
		const fetchFn = pages([100, 40]);
		expect(await fetchAllPages(fetchFn, 1, 100, { shortPageEnds: true })).toHaveLength(140);
		expect(fetchFn.mock.calls.map(([, skip]) => skip)).toEqual([0, 100]);
	});

	it('reads one empty page after a full last one', async () => {
		const fetchFn = pages([100, 100]);
		expect(await fetchAllPages(fetchFn, 1, 100, { shortPageEnds: true })).toHaveLength(200);
		expect(fetchFn.mock.calls.map(([, skip]) => skip)).toEqual([0, 100, 200]);
	});

	it('without it still reads on to an empty page (X-04)', async () => {
		const fetchFn = pages([40]);
		await fetchAllPages(fetchFn, 1, 100);
		expect(fetchFn.mock.calls.map(([, skip]) => skip)).toEqual([0, 100]);
	});
});

describe('the knowledge-graph lists end at a short page (F8.6)', () => {
	it('reads the node list of a short workspace in one request', async () => {
		backendOf(6);
		expect(await getAllNodes()).toHaveLength(6);
		expect(reads('kg/nodes')).toEqual(['kg/nodes skip=0']);
	});

	it('reads every page of a longer one', async () => {
		backendOf(250);
		expect(await getAllNodes()).toHaveLength(250);
		expect(reads('kg/nodes')).toEqual([
			'kg/nodes skip=0',
			'kg/nodes skip=100',
			'kg/nodes skip=200'
		]);
	});

	it('reads nodes by type and relationships in one request each', async () => {
		backendOf(3);
		expect(await getAllNodesByClass('urn:x#T')).toHaveLength(3);
		expect(await getAllRelationships()).toHaveLength(3);
		expect(reads('kg/nodes_by_type')).toEqual(['kg/nodes_by_type skip=0']);
		expect(reads('kg/relationship')).toEqual(['kg/relationship skip=0']);
	});

	it('leaves other lists with the empty-page end', async () => {
		backendOf(2);
		await getAllDataspaces();
		const calls = api.authenticatedFetch.mock.calls.map(([url]) => String(url));
		expect(calls).toHaveLength(2);
	});
});

describe('a canvas load (F8.6)', () => {
	let states!: SessionStates;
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
		kgRefreshLoaded.set(0);
		canvasDataLoadedForWorkspace.set('');
		selectedWorkspace.set('');
	});

	afterEach(() => {
		cleanup();
		vi.restoreAllMocks();
	});

	it('sends one node-list read and one relationship read; a reload reads again', async () => {
		backendOf(6);
		selectedWorkspace.set('ws-a');
		render(CanvasPageHarness, { props: { onStates: (s: SessionStates) => (states = s) } });
		await tick();
		await waitFor(() => expect(get(canvasDataLoadedForWorkspace)).toBe('ws-a'));
		expect(get(states.nodesState.visualizableNodes)).toHaveLength(6);

		expect(reads('kg/nodes')).toEqual(['kg/nodes skip=0']);
		expect(reads('kg/relationship')).toEqual(['kg/relationship skip=0']);

		// A refresh reads again, once each, and completes
		kgRefreshTrigger.update((n) => n + 1);
		const revision = get(kgRefreshTrigger);
		await waitFor(() => expect(get(kgRefreshLoaded)).toBe(revision));
		await new Promise((r) => setTimeout(r, 20));
		expect(reads('kg/nodes')).toEqual(['kg/nodes skip=0', 'kg/nodes skip=0']);
		expect(reads('kg/relationship')).toEqual(['kg/relationship skip=0', 'kg/relationship skip=0']);
	});
});
