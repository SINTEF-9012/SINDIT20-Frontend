import { describe, it, expect, vi, beforeEach } from 'vitest';

// FE-20, FE-21: what the kg API client sends for asset links and created nodes. The backend is
// a small in-memory stand-in for the endpoints used here, following backend develop:
// POST /kg/asset replaces the whole node (save_node); POST /kg/node is the partial update
// (update_node), which touches only the keys sent and, with overwrite=false, adds list members.

const api = vi.hoisted(() => ({ authenticatedFetch: vi.fn() }));
vi.mock('$lib/api-client', () => api);

import {
	addPropertyToAssetNode,
	createAbstractNode,
	createAbstractPropertyNode,
	createPropertyCollectionNode,
	updateNode
} from '$apis/sindit-backend/kg';
import type { NewPropertyCollection } from '$apis/sindit-backend/kg';
import type { AbstractAssetProperty } from '$lib/types';

const BASE = process.env.PUBLIC_SINDIT_BACKEND_API_BASE_URI ?? 'http://';
const uri = (id: string) => `${BASE}${id}`;

type Stored = Record<string, unknown> & { uri: string };
let graph: Map<string, Stored>;
let requests: Array<{
	method: string;
	path: string;
	query: URLSearchParams;
	body?: Record<string, unknown>;
}>;

const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), {
		status,
		headers: { 'Content-Type': 'application/json' }
	});

/** Handles a request when it is made, so the order of calls is the order of writes. */
function backend(url: string, init: RequestInit = {}): Response {
	// `/api/proxy?endpoint=<path>?<query>`: everything after the path is the backend's query
	const endpoint = url.slice(url.indexOf('endpoint=') + 'endpoint='.length);
	const cut = endpoint.indexOf('?');
	const path = cut < 0 ? endpoint : endpoint.slice(0, cut);
	const query = new URLSearchParams(cut < 0 ? '' : endpoint.slice(cut + 1));
	const method = init.method ?? 'GET';
	const body = init.body ? JSON.parse(String(init.body)) : undefined;
	requests.push({ method, path, query, body });

	if (method === 'GET' && path === 'kg/node') {
		const node = graph.get(query.get('node_uri') ?? '');
		return node ? json(structuredClone(node)) : json({ detail: 'not found' }, 404);
	}
	if (
		method === 'POST' &&
		(path === 'kg/asset' || path === 'kg/asset_property' || path === 'kg/property_collection')
	) {
		graph.set(body.uri, structuredClone(body));
		return json({ result: true });
	}
	if (method === 'POST' && path === 'kg/node') {
		const node = graph.get(body.uri);
		if (!node) return json({ detail: 'not found' }, 500);
		const overwrite = query.get('overwrite') !== 'false';
		for (const [key, value] of Object.entries(body)) {
			if (key === 'uri') continue;
			if (value === null) delete node[key];
			else if (!overwrite && Array.isArray(value)) {
				const old = (node[key] as Array<{ uri: string }>) ?? [];
				const added = (value as Array<{ uri: string }>).filter(
					(v) => !old.some((o) => o.uri === v.uri)
				);
				node[key] = [...old, ...added];
			} else node[key] = value;
		}
		return json({ result: true });
	}
	return json({ detail: `unexpected ${method} ${path}` }, 500);
}

beforeEach(() => {
	graph = new Map();
	requests = [];
	api.authenticatedFetch.mockReset().mockImplementation(async (url, init) => backend(url, init));
	graph.set(uri('ws/pump'), {
		uri: uri('ws/pump'),
		label: 'Pump',
		assetDescription: 'Main pump',
		assetProperties: [{ uri: uri('ws/speed') }]
	});
});

describe('attaching a property to an asset (FE-20)', () => {
	it('sends only the link, as a partial update that adds to the list', async () => {
		await addPropertyToAssetNode('ws/pump', 'ws/flow');

		expect(requests).toHaveLength(1);
		const [request] = requests;
		expect(request.method).toBe('POST');
		expect(request.path).toBe('kg/node');
		expect(request.query.get('overwrite')).toBe('false');
		expect(request.body).toEqual({
			uri: uri('ws/pump'),
			assetProperties: [{ uri: uri('ws/flow') }]
		});
	});

	it('does not overwrite an asset edit made while the link is written', async () => {
		const attach = addPropertyToAssetNode('ws/pump', 'ws/flow');
		// Another save of the asset reaches the backend in the meantime
		const edit = updateNode({ uri: 'ws/pump', label: 'Pump 2', assetDescription: null });
		await Promise.all([attach, edit]);

		expect(graph.get(uri('ws/pump'))).toEqual({
			uri: uri('ws/pump'),
			label: 'Pump 2',
			assetProperties: [{ uri: uri('ws/speed') }, { uri: uri('ws/flow') }]
		});
	});

	it('keeps both links when two properties are attached at once', async () => {
		await Promise.all([
			addPropertyToAssetNode('ws/pump', 'ws/flow'),
			addPropertyToAssetNode('ws/pump', 'ws/level')
		]);

		expect(graph.get(uri('ws/pump'))?.assetProperties).toEqual([
			{ uri: uri('ws/speed') },
			{ uri: uri('ws/flow') },
			{ uri: uri('ws/level') }
		]);
	});

	it('rejects when the backend refuses the link', async () => {
		await expect(addPropertyToAssetNode('ws/missing', 'ws/flow')).rejects.toThrow();
	});

	it('names the status of a refused link without a reason phrase', async () => {
		api.authenticatedFetch.mockResolvedValueOnce(new Response('{}', { status: 422 }));
		await expect(addPropertyToAssetNode('ws/pump', 'ws/flow')).rejects.toThrow(/\b422\b/);
	});
});

describe('create helpers keep the asset type and the connection (FE-21)', () => {
	it('sends the asset type of a new asset', async () => {
		await createAbstractNode('ws/motor', 'Motor', 'Drive', 'Centrifugal');

		expect(requests[0].path).toBe('kg/asset');
		expect(requests[0].body).toEqual({
			uri: uri('ws/motor'),
			label: 'Motor',
			assetDescription: 'Drive',
			assetType: 'Centrifugal',
			assetProperties: []
		});
	});

	it('leaves the asset type out when there is none', async () => {
		await createAbstractNode('ws/motor', 'Motor', 'Drive');
		await createAbstractNode('ws/fan', 'Fan', '', '');

		expect(requests.map((r) => r.body)).not.toContainEqual(
			expect.objectContaining({ assetType: expect.anything() })
		);
	});

	it('sends the connection of a generic property', async () => {
		const property: AbstractAssetProperty = {
			id: 'ws/running',
			nodeType: 'AbstractAssetProperty',
			propertyName: 'Running',
			description: '',
			propertyValue: true,
			propertyConnection: { uri: 'ws/mqtt' }
		};
		await createAbstractPropertyNode(property);

		expect(requests[0].path).toBe('kg/asset_property');
		expect(requests[0].body?.propertyConnection).toEqual({ uri: uri('ws/mqtt') });
	});

	it('leaves the connection out of a generic property without one', async () => {
		await createAbstractPropertyNode({
			id: 'ws/note',
			nodeType: 'AbstractAssetProperty',
			propertyName: 'Note',
			description: '',
			propertyValue: 'x'
		});

		expect(requests[0].body).not.toHaveProperty('propertyConnection');
	});
});

describe('a property collection lists its members as references (F6.4)', () => {
	it('sends a plain string entry as a reference instead of throwing', async () => {
		const collection: NewPropertyCollection = {
			id: 'ws/readings',
			nodeType: 'PropertyCollection',
			propertyName: 'Readings',
			description: '',
			collectionProperties: [
				'ws/speed',
				'https://other.example/flow',
				{ uri: uri('ws/level') },
				{ id: 'ws/temp', nodeType: 'AbstractAssetProperty', propertyName: 'T', description: '' }
			]
		};

		await createPropertyCollectionNode(collection);

		expect(requests[0].path).toBe('kg/property_collection');
		expect(requests[0].body?.collectionProperties).toEqual([
			{ uri: uri('ws/speed') },
			{ uri: 'https://other.example/flow' },
			{ uri: uri('ws/level') },
			{ uri: uri('ws/temp') }
		]);
	});
});
