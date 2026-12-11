import { describe, it, expect, vi, beforeEach } from 'vitest';

// F9.1: a failed read says why, like a failed write (F8.3): on a 503 that the service is
// unavailable, else the backend's `detail` when it is text (a 422 list: the fields' messages),
// else the status; never the request's URL. The backend is mocked.

const api = vi.hoisted(() => ({ authenticatedFetch: vi.fn() }));
vi.mock('$lib/api-client', () => api);

import {
	getNode,
	getNodes,
	getNodesByClass,
	getRelationships,
	getRelationshipsByNode
} from '$apis/sindit-backend/kg';
import { getWorkspace, listWorkspaces } from '$apis/sindit-backend/workspace';
import { listSecretPaths } from '$apis/sindit-backend/vault';
import { getDataspaceCatalog, listDataspaces } from '$apis/sindit-backend/dataspace';
import { getAllDataTypes, getAllUnits, searchUnits } from '$apis/sindit-backend/metamodel';
import { getRefreshStatus } from '$apis/sindit-backend/connection';
import { SERVICE_UNAVAILABLE_MESSAGE } from '$apis/sindit-backend/failure';
import {
	ApiError,
	ConfigError,
	NETWORK_FAILURE_MESSAGE,
	NetworkError,
	PROXY_FAILURE_MESSAGES,
	UNEXPECTED_ERROR_MESSAGE,
	failureText,
	loadFailureText
} from '$lib/errors';

const json = (body: unknown, status: number, statusText = '') =>
	new Response(JSON.stringify(body), {
		status,
		statusText,
		headers: { 'Content-Type': 'application/json' }
	});

const reads: Array<[string, () => Promise<unknown>]> = [
	['the nodes', () => getNodes()],
	['a node', () => getNode('ws/pump')],
	['the nodes of a class', () => getNodesByClass('urn:class')],
	['the relationships', () => getRelationships()],
	['the relationships of a node', () => getRelationshipsByNode('ws/pump')],
	['the active workspace', () => getWorkspace()],
	['the workspaces', () => listWorkspaces()],
	['the vault paths', () => listSecretPaths()],
	['the dataspaces', () => listDataspaces()],
	['a dataspace catalog', () => getDataspaceCatalog('ws/edc')],
	['the data types', () => getAllDataTypes()],
	['the units', () => getAllUnits()],
	['a unit search', () => searchUnits('kelvin')],
	['the refresh status', () => getRefreshStatus()]
];

async function failure(read: () => Promise<unknown>): Promise<ApiError> {
	try {
		await read();
	} catch (err) {
		return err as ApiError;
	}
	throw new Error('the read did not fail');
}

beforeEach(() => {
	api.authenticatedFetch.mockReset();
});

describe.each(reads)('a failed read says why: %s', (_name, read) => {
	it('a 503 says the service is unavailable, not the backend’s text or the URL', async () => {
		api.authenticatedFetch.mockResolvedValue(
			json({ detail: 'GraphDB is not reachable' }, 503, 'Service Unavailable')
		);
		const err = await failure(read);
		expect(err).toBeInstanceOf(ApiError);
		expect(err.message).toBe(SERVICE_UNAVAILABLE_MESSAGE);
		expect(err.statusCode).toBe(503);
		expect(failureText(err)).toBe(SERVICE_UNAVAILABLE_MESSAGE);
	});

	it('a text detail is shown as it is', async () => {
		api.authenticatedFetch.mockResolvedValue(
			json({ detail: 'Workspace not found' }, 404, 'Not Found')
		);
		const err = await failure(read);
		expect(err.message).toBe('Workspace not found');
		expect(err.statusCode).toBe(404);
	});

	it('a 422 field list shows the fields’ messages', async () => {
		api.authenticatedFetch.mockResolvedValue(
			json(
				{ detail: [{ type: 'int_parsing', loc: ['query', 'limit'], msg: 'Not an integer' }] },
				422,
				'Unprocessable Entity'
			)
		);
		const err = await failure(read);
		expect(err.message).toBe('limit: Not an integer');
	});

	it('an answer without a reason shows the status, without the URL', async () => {
		api.authenticatedFetch.mockResolvedValue(
			new Response('<html>oops</html>', { status: 500, statusText: 'Internal Server Error' })
		);
		const err = await failure(read);
		expect(err.message).toBe('The request failed (500 Internal Server Error)');
		expect(err.message).not.toMatch(/api\/proxy|endpoint|oops/);
	});
});

describe('a failed read through the proxy', () => {
	it('keeps the proxy’s own 503 message (the sign-in service)', async () => {
		api.authenticatedFetch.mockResolvedValue(
			json({ error: PROXY_FAILURE_MESSAGES.unavailable }, 503, 'Service Unavailable')
		);
		const err = await failure(() => listWorkspaces());
		expect(err.message).toBe(PROXY_FAILURE_MESSAGES.unavailable);
	});

	it('shows the proxy’s message for a backend it could not reach', async () => {
		api.authenticatedFetch.mockResolvedValue(
			json({ error: PROXY_FAILURE_MESSAGES.unreachable }, 502, 'Bad Gateway')
		);
		const err = await failure(() => getNodes());
		expect(err.message).toBe(PROXY_FAILURE_MESSAGES.unreachable);
	});

	it('does not show any other text in a 503’s error field', async () => {
		api.authenticatedFetch.mockResolvedValue(
			json({ error: 'upstream connect error at 10.0.0.5:8000' }, 503, 'Service Unavailable')
		);
		const err = await failure(() => getNodes());
		expect(err.message).toBe(SERVICE_UNAVAILABLE_MESSAGE);
	});
});

describe('loadFailureText (F9.1)', () => {
	it('shows the message of a failed request', () => {
		expect(loadFailureText(new ApiError('Workspace not found', 404))).toBe('Workspace not found');
		expect(loadFailureText(new NetworkError(NETWORK_FAILURE_MESSAGE))).toBe(
			NETWORK_FAILURE_MESSAGE
		);
	});

	it('shows no internal text of other errors', () => {
		expect(loadFailureText(new ConfigError('Set PUBLIC_X in .env'))).toBe(UNEXPECTED_ERROR_MESSAGE);
		expect(loadFailureText(new Error('Unexpected answer from /api/proxy?endpoint=kg'))).toBe(
			UNEXPECTED_ERROR_MESSAGE
		);
		expect(loadFailureText(new TypeError('x.map is not a function'))).toBe(
			UNEXPECTED_ERROR_MESSAGE
		);
	});
});
