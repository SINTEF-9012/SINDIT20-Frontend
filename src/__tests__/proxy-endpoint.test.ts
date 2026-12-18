import { describe, it, vi, expect, afterEach } from 'vitest';
import { GET, POST, PUT, DELETE } from '../routes/api/proxy/+server';
import * as kg from '$apis/sindit-backend/kg';
import * as connection from '$apis/sindit-backend/connection';
import * as dataspace from '$apis/sindit-backend/dataspace';
import * as metamodel from '$apis/sindit-backend/metamodel';
import * as vault from '$apis/sindit-backend/vault';
import * as workspace from '$apis/sindit-backend/workspace';
import { signInCookies } from './harness/sign-in-cookies';
import { provideTabSignIn } from '$lib/tab-sign-in';

// FE-08: the proxy forwards only known backend paths and methods, after normalising the
// path; the public health exception is exactly health/live and health/ready.
// FE-12: the endpoint's own query reaches the backend as the page encoded it, so node
// URIs holding '?' or '&' are not cut or split.

const BACKEND = 'http://backend.test';

vi.mock('$env/dynamic/public', () => ({
	env: {
		PUBLIC_SINDIT_BACKEND_API: 'http://backend.test',
		PUBLIC_SINDIT_BACKEND_API_BASE_URI: 'http://sindit.test/'
	}
}));

vi.mock('$app/environment', () => ({ browser: false }));

// Enough of a property for the create functions to build their request.
const PROPERTY = {
	id: 'p1',
	propertyName: 'P',
	description: 'd',
	propertyConnection: { id: 'c1', uri: 'http://sindit.test/c1' },
	collectionProperties: []
} as never;

const HANDLERS = { GET, POST, PUT, DELETE } as const;
type Method = keyof typeof HANDLERS;

// A node URI with every character the old proxy mangled: '?', '&', '=', '#', '+', '%' and a space.
const NODE_URI = 'http://example.org/plant/a b?line=1&cell=2+3%25#part';

function jsonResponse(body: unknown, status = 200) {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'Content-Type': 'application/json' }
	});
}

function signedInCookies() {
	const values = signInCookies('alice', { access: 'test-token' });
	return {
		get: (name: string) => values[name],
		getAll: () => Object.entries(values).map(([name, value]) => ({ name, value })),
		set: vi.fn()
	};
}

function signedOutCookies() {
	return { get: () => undefined, getAll: () => [], set: vi.fn() };
}

// Sends a page request (a URL relative to the frontend) through the proxy handler and
// returns the response and the mocked backend fetch.
// Stands for the id of the request's own sign-in in a page request's `x-sindit-sign-in` header
// (writes and vault reads, F10.2b, F11.1): replaced by the cookie's `session_id` when sent through the proxy.
const OWN_SIGN_IN = 'own-sign-in';
// The tab's sign-in, which the API clients name in every request (F11.1)
provideTabSignIn(() => OWN_SIGN_IN);

async function throughProxy(
	method: Method,
	pagePath: string,
	{
		signedIn = true,
		body,
		headers
	}: { signedIn?: boolean; body?: BodyInit | null; headers?: HeadersInit } = {}
) {
	const backendFetch = vi.fn().mockResolvedValue(jsonResponse({ ok: true }));
	vi.stubGlobal('fetch', backendFetch);
	const url = new URL(pagePath, 'http://frontend.test');
	const cookies = signedIn ? signedInCookies() : signedOutCookies();
	const sent = new Headers(headers);
	if (sent.get('x-sindit-sign-in') === OWN_SIGN_IN)
		sent.set('x-sindit-sign-in', cookies.get('session_id') ?? '');
	const request = new Request(url, {
		method,
		headers: sent,
		body: method === 'GET' ? undefined : body
	});
	const res = await HANDLERS[method]({ request, cookies, url } as never);
	return { res, backendFetch };
}

function backendUrl(backendFetch: ReturnType<typeof vi.fn>): string {
	expect(backendFetch).toHaveBeenCalledTimes(1);
	return backendFetch.mock.calls[0][0] as string;
}

// Runs a client function with a mocked page fetch and returns the requests it made.
async function pageRequests(call: () => Promise<unknown>) {
	const pageFetch = vi.fn().mockResolvedValue(jsonResponse([]));
	vi.stubGlobal('fetch', pageFetch);
	await call().catch(() => undefined);
	return pageFetch.mock.calls.map(([url, options]) => ({
		url: url as string,
		method: ((options as RequestInit | undefined)?.method ?? 'GET') as Method,
		body: (options as RequestInit | undefined)?.body ?? null,
		headers: (options as RequestInit | undefined)?.headers
	}));
}

describe('proxy allowlist (FE-08)', () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it.each(['health/live', 'health/ready'])('forwards GET %s without a session', async (path) => {
		const { res, backendFetch } = await throughProxy('GET', `/api/proxy?endpoint=${path}`, {
			signedIn: false
		});
		expect(res.status).toBe(200);
		expect(backendUrl(backendFetch)).toBe(`${BACKEND}/${path}`);
	});

	it('forwards GET openapi.json without a session (backend version before sign-in)', async () => {
		const [{ url }] = await pageRequests(() => connection.getBackendVersion());
		const backendFetch = vi.fn().mockResolvedValue(jsonResponse({ info: { version: '9.8.7' } }));
		vi.stubGlobal('fetch', backendFetch);
		const proxyUrl = new URL(url, 'http://frontend.test');
		const res = await GET({
			request: new Request(proxyUrl),
			cookies: signedOutCookies(),
			url: proxyUrl
		} as never);

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ info: { version: '9.8.7' } });
		expect(backendUrl(backendFetch)).toBe(`${BACKEND}/openapi.json`);
	});

	// SvelteKit answers HEAD with the GET handler when no HEAD handler is exported.
	it.each([
		[false, 'openapi.json'],
		[false, 'health/live'],
		[true, 'kg/nodes']
	])('rejects HEAD (signed in: %s) for %s without calling the backend', async (signedIn, path) => {
		const backendFetch = vi.fn().mockResolvedValue(jsonResponse({}));
		vi.stubGlobal('fetch', backendFetch);
		const url = new URL(`/api/proxy?endpoint=${path}`, 'http://frontend.test');
		const res = await GET({
			request: new Request(url, { method: 'HEAD' }),
			cookies: signedIn ? signedInCookies() : signedOutCookies(),
			url
		} as never);

		expect(res.status).toBe(403);
		expect(backendFetch).not.toHaveBeenCalled();
	});

	it.each([
		'health/../kg/nodes',
		'health%2F..%2Fkg%2Fnodes',
		'health/%2e%2e/kg/nodes',
		'health/../metamodel/unit?uri=x',
		'health/./live',
		'health//live',
		'health/live/'
	])('rejects %s without forwarding it', async (endpoint) => {
		for (const signedIn of [false, true]) {
			const { res, backendFetch } = await throughProxy('GET', `/api/proxy?endpoint=${endpoint}`, {
				signedIn
			});
			expect(res.status).toBe(400);
			expect(backendFetch).not.toHaveBeenCalled();
		}
	});

	it.each(['health/other', 'health', 'healthz/live'])(
		'does not treat %s as a public health check',
		async (endpoint) => {
			const { res, backendFetch } = await throughProxy('GET', `/api/proxy?endpoint=${endpoint}`, {
				signedIn: false
			});
			expect([401, 403]).toContain(res.status);
			expect(backendFetch).not.toHaveBeenCalled();
		}
	);

	it.each([
		'http://evil.test/kg/nodes',
		'http%3A%2F%2Fevil.test%2Fkg%2Fnodes',
		'//evil.test/kg/nodes',
		'kg\\nodes',
		'kg/%2e%2e/token',
		'kg/..%2Ftoken',
		'kg%252F..%252Ftoken',
		'kg/no%00de',
		'kg/no%20de',
		'kg%2Fnode%3Fnode_uri%3Dx'
	])('rejects the malformed path %s', async (endpoint) => {
		const { res, backendFetch } = await throughProxy('GET', `/api/proxy?endpoint=${endpoint}`);
		expect(res.status).toBe(400);
		expect(backendFetch).not.toHaveBeenCalled();
	});

	it('rejects a request without an endpoint', async () => {
		const { res, backendFetch } = await throughProxy('GET', '/api/proxy?depth=1');
		expect(res.status).toBe(400);
		expect(backendFetch).not.toHaveBeenCalled();
	});

	it.each<[Method, string]>([
		['GET', 'ai_deployment/deployments'],
		['POST', 'ai_inference/invoke'],
		['POST', 'token'],
		['POST', 'property/refresh'],
		['GET', 'users/other'],
		['GET', 'kgx/nodes'],
		['GET', 'connections/refresh'],
		['GET', 'connection/refresh'],
		['PUT', 'kg/node'],
		['DELETE', 'ws/switch'],
		['DELETE', 'vault/path'],
		['DELETE', 'vault'],
		['DELETE', 'vault/secret/other'],
		['DELETE', 'ws'],
		['DELETE', 'ws/workspace/other'],
		['DELETE', 'ws/list'],
		['PUT', 'vault/secret'],
		['POST', 'metamodel/search_unit'],
		['POST', 'health/live'],
		['POST', 'openapi.json']
	])('rejects %s %s with a session', async (method, endpoint) => {
		const { res, backendFetch } = await throughProxy(method, `/api/proxy?endpoint=${endpoint}`, {
			body: JSON.stringify({})
		});
		expect(res.status).toBe(403);
		expect(backendFetch).not.toHaveBeenCalled();
	});

	// F9.4: the delete's path is in the body, which reaches the backend; only the path is logged
	it('forwards DELETE vault/secret with its body, logging the path only', async () => {
		const log = vi.spyOn(console, 'log').mockImplementation(() => {});
		const { res, backendFetch } = await throughProxy('DELETE', '/api/proxy?endpoint=vault/secret', {
			body: JSON.stringify({ secret_path: 'made-up/path' }),
			headers: { 'x-sindit-sign-in': OWN_SIGN_IN }
		});

		expect(res.status).toBe(200);
		expect(backendUrl(backendFetch)).toBe(`${BACKEND}/vault/secret`);
		const sent = backendFetch.mock.calls[0][1] as RequestInit;
		expect(sent.method).toBe('DELETE');
		expect(JSON.parse(sent.body as string)).toEqual({ secret_path: 'made-up/path' });
		expect(log.mock.calls.flat().join('\n')).not.toContain('made-up');
		log.mockRestore();
	});

	// F17.4: the workspace to delete is in the body, which reaches the backend; no query is added
	it('forwards DELETE ws/workspace with its body and no query', async () => {
		const { res, backendFetch } = await throughProxy('DELETE', '/api/proxy?endpoint=ws/workspace', {
			body: JSON.stringify({ workspace: 'line-9' }),
			headers: { 'x-sindit-sign-in': OWN_SIGN_IN }
		});

		expect(res.status).toBe(200);
		expect(backendUrl(backendFetch)).toBe(`${BACKEND}/ws/workspace`);
		const sent = backendFetch.mock.calls[0][1] as RequestInit;
		expect(sent.method).toBe('DELETE');
		expect(JSON.parse(sent.body as string)).toEqual({ workspace: 'line-9' });
	});

	it('still asks for a session before forwarding an allowed path', async () => {
		const { res, backendFetch } = await throughProxy('GET', '/api/proxy?endpoint=kg/nodes', {
			signedIn: false
		});
		expect(res.status).toBe(401);
		expect(backendFetch).not.toHaveBeenCalled();
	});
});

describe('proxy forwards every call the frontend makes (FE-08)', () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	// Every API client function, called with simple arguments. Each request it makes must
	// reach the backend at the path the page asked for.
	const clientCalls: [string, () => Promise<unknown>][] = [
		['kg.getNodes', () => kg.getNodes(1, 0, 10)],
		['kg.getNode', () => kg.getNode(NODE_URI)],
		['kg.updateNode', () => kg.updateNode({ uri: NODE_URI })],
		['kg.deleteNode', () => kg.deleteNode(NODE_URI)],
		['kg.getAllNodes', () => kg.getAllNodes(1, 10)],
		['kg.getNodesByClass', () => kg.getNodesByClass('http://example.org/Class')],
		['kg.getAllNodesByClass', () => kg.getAllNodesByClass('http://example.org/Class')],
		['kg.createAbstractNode', () => kg.createAbstractNode('n1', 'Node', 'd')],
		['kg.addPropertyToAssetNode', () => kg.addPropertyToAssetNode('n1', NODE_URI)],
		['kg.createAbstractPropertyNode', () => kg.createAbstractPropertyNode(PROPERTY)],
		['kg.createStreamingPropertyNode', () => kg.createStreamingPropertyNode(PROPERTY)],
		['kg.createTimeseriesPropertyNode', () => kg.createTimeseriesPropertyNode(PROPERTY)],
		['kg.createDatabasePropertyNode', () => kg.createDatabasePropertyNode(PROPERTY)],
		['kg.createS3PropertyNode', () => kg.createS3PropertyNode(PROPERTY)],
		['kg.createSINDITKGNode', () => kg.createSINDITKGNode(NODE_URI, 'KG')],
		['kg.createPropertyCollectionNode', () => kg.createPropertyCollectionNode(PROPERTY)],
		[
			'kg.createConnectionNode',
			() => kg.createConnectionNode('c1', 'C', 'd', 'broker.test', 1883, 'MQTT' as never)
		],
		['kg.getRelationships', () => kg.getRelationships(0, 10)],
		['kg.getAllRelationships', () => kg.getAllRelationships(10)],
		['kg.getRelationshipsByNode', () => kg.getRelationshipsByNode(NODE_URI)],
		['kg.createRelationship', () => kg.createRelationship({} as never)],
		['kg.deleteRelationship', () => kg.deleteRelationship(NODE_URI)],
		['connection.getBackendVersion', () => connection.getBackendVersion()],
		['connection.backendHealthCheck', () => connection.backendHealthCheck()],
		['connection.refreshConnections', () => connection.refreshConnections()],
		['connection.refreshConnectionByUri', () => connection.refreshConnectionByUri(NODE_URI, true)],
		['connection.getRefreshStatus', () => connection.getRefreshStatus()],
		['connection.waitForRefresh', () => connection.waitForRefresh()],
		['dataspace.listDataspaces', () => dataspace.listDataspaces(0, 10)],
		['dataspace.getAllDataspaces', () => dataspace.getAllDataspaces()],
		['dataspace.createDataspaceManagement', () => dataspace.createDataspaceManagement({})],
		['dataspace.deleteDataspaceManagement', () => dataspace.deleteDataspaceManagement(NODE_URI)],
		['dataspace.testDataspaceConnection', () => dataspace.testDataspaceConnection(NODE_URI)],
		['dataspace.syncDataspace', () => dataspace.syncDataspace(NODE_URI)],
		['dataspace.getDataspaceCatalog', () => dataspace.getDataspaceCatalog(NODE_URI)],
		['dataspace.unpublishFromDataspace', () => dataspace.unpublishFromDataspace(NODE_URI, [])],
		['dataspace.publishToDataspace', () => dataspace.publishToDataspace(NODE_URI, [])],
		['metamodel.getAllDataTypes', () => metamodel.getAllDataTypes()],
		['metamodel.getAllUnits', () => metamodel.getAllUnits()],
		['metamodel.searchUnits', () => metamodel.searchUnits('degree & more')],
		['vault.listSecretPaths', () => vault.listSecretPaths()],
		['vault.storeSecret', () => vault.storeSecret('a/b', 'x+y&z', OWN_SIGN_IN)],
		['vault.deleteSecret', () => vault.deleteSecret('a/b', OWN_SIGN_IN)],
		['workspace.getWorkspace', () => workspace.getWorkspace()],
		['workspace.listWorkspaces', () => workspace.listWorkspaces()],
		['workspace.switchWorkspace', () => workspace.switchWorkspace(NODE_URI)],
		['workspace.deleteWorkspace', () => workspace.deleteWorkspace('line-9')]
	];

	it('covers every exported API client function', () => {
		const modules = { kg, connection, dataspace, metamodel, vault, workspace };
		const exported = Object.entries(modules).flatMap(([name, mod]) =>
			Object.entries(mod)
				.filter(([, value]) => typeof value === 'function')
				.map(([fn]) => `${name}.${fn}`)
		);
		expect(clientCalls.map(([name]) => name).sort()).toEqual(exported.sort());
	});

	it.each(clientCalls)('%s', async (_, call) => {
		const requests = await pageRequests(call);
		expect(requests.length).toBeGreaterThan(0);
		for (const { url, method, body, headers } of requests) {
			const asked = new URL(url, 'http://frontend.test').searchParams.get('endpoint') ?? '';
			const { res, backendFetch } = await throughProxy(method, url, { body, headers });
			expect(res.status, `${method} ${url}`).not.toBe(403);
			expect(res.status, `${method} ${url}`).not.toBe(400);
			const backend = new URL(backendUrl(backendFetch));
			expect(backend.origin + backend.pathname).toBe(`${BACKEND}/${asked.split('?')[0]}`);
			expect((backendFetch.mock.calls[0][1] as RequestInit).method).toBe(method);
		}
	});

	// The auth state calls these directly with fetch.
	it.each<[Method, string]>([
		['GET', '/api/proxy?endpoint=users/me'],
		['GET', '/api/proxy?endpoint=ws/get']
	])('auth state: %s %s', async (method, url) => {
		const { res, backendFetch } = await throughProxy(method, url);
		expect(res.status).toBe(200);
		expect(backendUrl(backendFetch)).toBe(
			`${BACKEND}/${new URL(url, 'http://f.test').searchParams.get('endpoint')}`
		);
	});
});

describe('endpoint query passes through unchanged (FE-12)', () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it.each<[string, () => Promise<unknown>, string, Record<string, string>]>([
		['kg.getNode', () => kg.getNode(NODE_URI), '/kg/node', { node_uri: NODE_URI, depth: '1' }],
		['kg.deleteNode', () => kg.deleteNode(NODE_URI), '/kg/node', { node_uri: NODE_URI }],
		[
			'kg.getRelationshipsByNode',
			() => kg.getRelationshipsByNode(NODE_URI),
			'/kg/relationship_by_node',
			{ node_uri: NODE_URI }
		],
		[
			'kg.deleteRelationship',
			() => kg.deleteRelationship(NODE_URI),
			'/kg/relationship',
			{ relationship_uri: NODE_URI }
		],
		[
			'connection.refreshConnectionByUri',
			() => connection.refreshConnectionByUri(NODE_URI, true),
			'/connection/refresh',
			{ connection_uri: NODE_URI, replace: 'true' }
		],
		[
			'dataspace.deleteDataspaceManagement',
			() => dataspace.deleteDataspaceManagement(NODE_URI),
			'/dataspace/management',
			{ uri: NODE_URI }
		],
		[
			'workspace.switchWorkspace',
			() => workspace.switchWorkspace(NODE_URI),
			'/ws/switch',
			{ workspace_name: NODE_URI }
		],
		[
			'kg.getNodesByClass',
			() => kg.getNodesByClass(NODE_URI, 2, 5, 20),
			'/kg/nodes_by_type',
			{ type_uri: NODE_URI, depth: '2', skip: '5', limit: '20' }
		]
	])('%s sends the URI to the backend unchanged', async (_, call, path, params) => {
		const [{ url, method, body, headers }] = await pageRequests(call);
		const { res, backendFetch } = await throughProxy(method, url, { body, headers });

		expect(res.status).toBe(200);
		const backend = new URL(backendUrl(backendFetch));
		expect(backend.origin + backend.pathname).toBe(`${BACKEND}${path}`);
		expect(Object.fromEntries(backend.searchParams)).toEqual(params);
		expect([...backend.searchParams.keys()]).toEqual(Object.keys(params));
	});

	it('forwards the query exactly as the page encoded it', async () => {
		const [{ url }] = await pageRequests(() => kg.getNode(NODE_URI, 3));
		const { backendFetch } = await throughProxy('GET', url);
		expect(backendUrl(backendFetch)).toBe(
			`${BACKEND}/kg/node?node_uri=${encodeURIComponent(NODE_URI)}&depth=3`
		);
	});

	it('keeps an encoded endpoint and its separate parameters (metamodel style)', async () => {
		const term = 'a?b&c=d + e%';
		const query = new URLSearchParams({ endpoint: 'metamodel/search_unit', search_term: term });
		const { backendFetch } = await throughProxy('GET', `/api/proxy?${query}`);
		const backend = new URL(backendUrl(backendFetch));
		expect(backend.pathname).toBe('/metamodel/search_unit');
		expect(backend.searchParams.getAll('search_term')).toEqual([term]);
	});
});
