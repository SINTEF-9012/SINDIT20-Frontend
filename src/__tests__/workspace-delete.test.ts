import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ApiError, PROXY_FAILURE_MESSAGES } from '$lib/errors';

// F17.4: deleteWorkspace sends DELETE /ws/workspace with the workspace in the JSON body, never in
// the URL (backend B10.1 answers 422 for a query). Its failures carry the backend's fixed texts;
// a backend without the route (2.4.1: 404 without B10.1's text, or 405) says it can't delete
// workspaces yet. The backend is mocked; names are made up.

const api = vi.hoisted(() => ({ authenticatedFetch: vi.fn() }));
vi.mock('$lib/api-client', () => api);

import { deleteWorkspace } from '$apis/sindit-backend/workspace';
import {
	isPartialDelete,
	DELETE_UNSUPPORTED_MESSAGE,
	WORKSPACE_NOT_FOUND,
	WorkspaceDeleteUnsupportedError
} from '$apis/sindit-backend/workspace-delete';

// The backend's fixed texts (sindit src/sindit/api/workspace_endpoints.py and errors.py)
const DEFAULT_KEPT = 'DefaultWorkspace cannot be deleted';
const GRAPH_SHARED =
	"This workspace's graph is not used by this workspace alone, so it is not deleted";
const REFRESH_RUNNING =
	'A connection refresh of this workspace is running; delete the workspace when it has ended';
const KG_UNAVAILABLE = 'The knowledge graph is not available';
const KG_TIMEOUT = 'The knowledge graph did not answer in time';

const json = (body: unknown, status: number) =>
	new Response(JSON.stringify(body), {
		status,
		headers: { 'Content-Type': 'application/json' }
	});

async function failure(promise: Promise<unknown>): Promise<ApiError> {
	try {
		await promise;
	} catch (err) {
		expect(err).toBeInstanceOf(ApiError);
		return err as ApiError;
	}
	throw new Error('expected the delete to fail');
}

beforeEach(() => {
	api.authenticatedFetch
		.mockReset()
		.mockResolvedValue(
			json(
				{ name: 'DefaultWorkspace', uri: 'http://sindit#DefaultWorkspace', is_default: true },
				200
			)
		);
});

describe('deleteWorkspace (F17.4)', () => {
	it('sends DELETE with the workspace in the JSON body and no query', async () => {
		await deleteWorkspace('line 9 & more');

		expect(api.authenticatedFetch).toHaveBeenCalledTimes(1);
		const [url, init, duringSwitch] = api.authenticatedFetch.mock.calls[0] as [
			string,
			RequestInit,
			boolean
		];
		expect(url).toBe('/api/proxy?endpoint=ws/workspace');
		expect(init.method).toBe('DELETE');
		expect(new Headers(init.headers).get('Content-Type')).toBe('application/json');
		expect(JSON.parse(init.body as string)).toEqual({ workspace: 'line 9 & more' });
		// An ordinary write: sent with the tab's workspace header, not while a switch runs
		expect(duringSwitch).toBe(false);
	});

	it("sends the tab's own workspace as a switch's request", async () => {
		await deleteWorkspace('line-9', { duringSwitch: true });
		expect(api.authenticatedFetch.mock.calls[0][2]).toBe(true);
	});

	it("answers the account's current workspace", async () => {
		await expect(deleteWorkspace('line-9')).resolves.toEqual({
			name: 'DefaultWorkspace',
			uri: 'http://sindit#DefaultWorkspace',
			is_default: true
		});
	});

	it.each<[number, string]>([
		[404, WORKSPACE_NOT_FOUND],
		[409, DEFAULT_KEPT],
		[409, GRAPH_SHARED],
		[409, REFRESH_RUNNING],
		[503, KG_UNAVAILABLE],
		[504, KG_TIMEOUT]
	])("a %i fails with the backend's text: %s", async (status, detail) => {
		api.authenticatedFetch.mockResolvedValue(json({ detail }, status));
		const err = await failure(deleteWorkspace('line-9'));
		expect(err).not.toBeInstanceOf(WorkspaceDeleteUnsupportedError);
		expect(err.statusCode).toBe(status);
		expect(err.message).toBe(detail);
	});

	it("keeps the proxy's own failure text", async () => {
		api.authenticatedFetch.mockResolvedValue(
			json({ error: PROXY_FAILURE_MESSAGES.switchInProgress }, 409)
		);
		const err = await failure(deleteWorkspace('line-9'));
		expect(err).not.toBeInstanceOf(WorkspaceDeleteUnsupportedError);
		expect(err.message).toBe(PROXY_FAILURE_MESSAGES.switchInProgress);
	});

	it.each<[string, Response]>([
		['404 Not Found', json({ detail: 'Not Found' }, 404)],
		['404 without a body', new Response(null, { status: 404 })],
		['405 Method Not Allowed', json({ detail: 'Method Not Allowed' }, 405)]
	])('an older backend without the route (%s) says it is not supported', async (_, response) => {
		api.authenticatedFetch.mockResolvedValue(response);
		const err = await failure(deleteWorkspace('line-9'));
		expect(err).toBeInstanceOf(WorkspaceDeleteUnsupportedError);
		expect(err.message).toBe(DELETE_UNSUPPORTED_MESSAGE);
	});
});

describe('isPartialDelete (F17.4)', () => {
	it.each<[string, unknown, boolean]>([
		['the backend: graph not available (503)', new ApiError(KG_UNAVAILABLE, 503), true],
		['the backend: graph timed out (504)', new ApiError(KG_TIMEOUT, 504), true],
		[
			'the proxy: backend timed out (504)',
			new ApiError(PROXY_FAILURE_MESSAGES.timeout, 504),
			false
		],
		[
			'another 503',
			new ApiError('The service is unavailable. Please try again later.', 503),
			false
		],
		['a 409', new ApiError(REFRESH_RUNNING, 409), false],
		['no ApiError', new Error(KG_UNAVAILABLE), false]
	])('%s', (_, err, partial) => {
		expect(isPartialDelete(err)).toBe(partial);
	});
});
