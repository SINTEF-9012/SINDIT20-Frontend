import { describe, it, expect, vi, beforeEach } from 'vitest';

// X-01: create routes only create (backend B3.6). A URI the workspace holds is refused with 409
// and a `detail` naming it, unless the request sends overwrite=true. The kg and dataspace clients
// turn that 409 into a NodeExistsError a form can show, and only the dataspace edit sends
// overwrite=true. The backend is a stand-in following backend develop; the values are made up.

const api = vi.hoisted(() => ({ authenticatedFetch: vi.fn() }));
vi.mock('$lib/api-client', () => api);

import {
	createAbstractNode,
	createAbstractPropertyNode,
	createConnectionNode,
	createDatabasePropertyNode,
	createPropertyCollectionNode,
	createS3PropertyNode,
	createSINDITKGNode,
	createStreamingPropertyNode,
	createTimeseriesPropertyNode
} from '$apis/sindit-backend/kg';
import { createDataspaceManagement } from '$apis/sindit-backend/dataspace';
import { NodeExistsError } from '$apis/sindit-backend/create-only';

const BASE = process.env.PUBLIC_SINDIT_BACKEND_API_BASE_URI ?? 'http://';
const uri = (id: string) => `${BASE}${id}`;
const TAKEN = uri('ws/pump');

let stored: Set<string>;
let requests: Array<{ path: string; query: URLSearchParams }>;

const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function backend(url: string, init: RequestInit = {}): Response {
	const endpoint = url.slice(url.indexOf('endpoint=') + 'endpoint='.length);
	const cut = endpoint.indexOf('?');
	const path = cut < 0 ? endpoint : endpoint.slice(0, cut);
	const query = new URLSearchParams(cut < 0 ? '' : endpoint.slice(cut + 1));
	requests.push({ path, query });
	const body = JSON.parse(String(init.body));
	if (stored.has(body.uri) && query.get('overwrite') !== 'true') {
		return json(
			{
				detail: `A node with this URI already exists: ${body.uri}. Send overwrite=true to replace it.`
			},
			409
		);
	}
	stored.add(body.uri);
	return json({ result: true });
}

beforeEach(() => {
	stored = new Set([TAKEN]);
	requests = [];
	api.authenticatedFetch.mockReset().mockImplementation(async (url, init) => backend(url, init));
});

const property = { id: 'ws/pump', propertyName: 'Pump', description: '', propertyValue: '' };
const connection = { propertyConnection: { uri: 'ws/mqtt' } };
const creates: Array<[string, () => Promise<unknown>]> = [
	['asset', () => createAbstractNode('ws/pump', 'Pump', '')],
	[
		'asset_property',
		() => createAbstractPropertyNode({ ...property, nodeType: 'AbstractAssetProperty' })
	],
	[
		'streaming_property',
		() =>
			createStreamingPropertyNode({
				...property,
				...connection,
				nodeType: 'StreamingProperty',
				streamingTopic: 't',
				streamingPath: 'p'
			})
	],
	[
		'timeseries_property',
		() =>
			createTimeseriesPropertyNode({ ...property, ...connection, nodeType: 'TimeseriesProperty' })
	],
	[
		'database_property',
		() => createDatabasePropertyNode({ ...property, nodeType: 'DatabaseProperty' })
	],
	[
		's3_object',
		() => createS3PropertyNode({ ...property, nodeType: 'S3ObjectProperty', bucket: 'b', key: 'k' })
	],
	['sindit_kg', () => createSINDITKGNode(TAKEN, 'Plant')],
	[
		'property_collection',
		() =>
			createPropertyCollectionNode({
				...property,
				nodeType: 'PropertyCollection',
				collectionProperties: []
			})
	],
	['connection', () => createConnectionNode('ws/pump', 'Broker', '', 'h', 1883, 'MQTT')]
];

describe('kg create routes refuse an existing URI (X-01)', () => {
	it.each(creates)('%s: the 409 is a NodeExistsError naming the URI', async (path, create) => {
		const error = await create().then(
			() => undefined,
			(e: Error) => e
		);

		expect(error).toBeInstanceOf(NodeExistsError);
		expect(error?.message).toBe(
			`A node with this URI already exists: ${TAKEN}. Choose another name or URI.`
		);
		expect(requests).toHaveLength(1);
		expect(requests[0].path).toBe(`kg/${path}`);
		// A new node never asks to replace one
		expect(requests[0].query.has('overwrite')).toBe(false);
	});

	it('shows the backend message as it is when the URI holds a node of another class', async () => {
		const detail = `A node with this URI already exists: ${TAKEN}. It is a node of another class: choose another URI.`;
		api.authenticatedFetch.mockResolvedValueOnce(json({ detail }, 409));

		const error = await createAbstractNode('ws/pump', 'Pump', '').catch((e) => e);
		expect(error).toBeInstanceOf(NodeExistsError);
		expect(error.message).toBe(detail);
	});

	it("keeps the proxy's own 409 a plain failure with its message (F8.3)", async () => {
		api.authenticatedFetch.mockResolvedValueOnce(
			json({ error: 'A workspace switch is in progress. Reload the page and try again.' }, 409)
		);

		const error = await createAbstractNode('ws/motor', 'Motor', '').catch((e) => e);
		expect(error).not.toBeInstanceOf(NodeExistsError);
		expect(error.message).toBe('A workspace switch is in progress. Reload the page and try again.');
		expect(error.statusCode).toBe(409);
	});

	it('creates a node under a free URI', async () => {
		await expect(createAbstractNode('ws/motor', 'Motor', '')).resolves.toEqual({ result: true });
	});
});

describe('dataspace create and edit (X-01)', () => {
	it('a new dataspace under a held URI is refused, without overwrite', async () => {
		const error = await createDataspaceManagement({ uri: TAKEN, label: 'EDC' }).catch((e) => e);

		expect(error).toBeInstanceOf(NodeExistsError);
		expect(error.message).toContain('already exists');
		expect(requests[0].path).toBe('dataspace/management');
		expect(requests[0].query.has('overwrite')).toBe(false);
	});

	it("keeps the proxy's own 409 a plain failure with its message (F8.3)", async () => {
		api.authenticatedFetch.mockResolvedValueOnce(
			json({ error: 'A workspace switch is in progress. Reload the page and try again.' }, 409)
		);

		const error = await createDataspaceManagement({ uri: uri('ws/edc'), label: 'EDC' }).then(
			() => undefined,
			(e: Error) => e
		);
		expect(error).not.toBeInstanceOf(NodeExistsError);
		expect(error?.message).toBe(
			'A workspace switch is in progress. Reload the page and try again.'
		);
	});

	it('the edit sends overwrite=true and saves the stored dataspace', async () => {
		await expect(createDataspaceManagement({ uri: TAKEN, label: 'EDC' }, true)).resolves.toEqual({
			result: true
		});
		expect(requests[0].path).toBe('dataspace/management');
		expect(requests[0].query.get('overwrite')).toBe('true');
	});

	// F9.2 (backend B6.10): overwrite never replaces a node of another class (replaceable=false)
	it("the edit's 409 over a node of another class says the backend's reason", async () => {
		const detail = 'It is a node of another class: choose another URI.';
		api.authenticatedFetch.mockResolvedValueOnce(json({ detail }, 409));

		const error = await createDataspaceManagement({ uri: TAKEN, label: 'EDC' }, true).catch(
			(e) => e
		);
		expect(error.message).toBe(detail);
		expect(error.statusCode).toBe(409);
	});

	it('a 409 without a detail says its status (F9.2)', async () => {
		api.authenticatedFetch.mockResolvedValueOnce(
			new Response('{}', { status: 409, statusText: 'Conflict' })
		);

		const error = await createDataspaceManagement({ uri: TAKEN, label: 'EDC' }, true).catch(
			(e) => e
		);
		expect(error).not.toBeInstanceOf(NodeExistsError);
		expect(error.message).toBe('The request failed (409 Conflict)');
		expect(error.statusCode).toBe(409);
	});
});
