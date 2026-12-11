import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ApiError } from '$lib/errors';

// F9.4: deleteSecret sends DELETE /vault/secret with the path in the JSON body, never in the URL
// (backend B6.13 ignores a query and answers 422 without the body); its failures say the
// backend's reason. The backend is mocked; the path is made up.

const api = vi.hoisted(() => ({ authenticatedFetch: vi.fn() }));
vi.mock('$lib/api-client', () => api);

import { deleteSecret } from '$apis/sindit-backend/vault';

const PATH = 'made-up/path with spaces & more';

const json = (body: unknown, status: number) =>
	new Response(JSON.stringify(body), {
		status,
		headers: { 'Content-Type': 'application/json' }
	});

beforeEach(() => {
	api.authenticatedFetch.mockReset();
});

describe('deleteSecret (F9.4)', () => {
	it('sends DELETE with the path in the JSON body and no query', async () => {
		api.authenticatedFetch.mockResolvedValue(json({ result: true }, 200));

		expect(await deleteSecret(PATH)).toEqual({ result: true });

		expect(api.authenticatedFetch).toHaveBeenCalledTimes(1);
		const [url, init] = api.authenticatedFetch.mock.calls[0] as [string, RequestInit];
		expect(url).toBe('/api/proxy?endpoint=vault/secret');
		expect(init.method).toBe('DELETE');
		expect(new Headers(init.headers).get('Content-Type')).toBe('application/json');
		expect(JSON.parse(init.body as string)).toEqual({ secret_path: PATH });
		expect(url).not.toContain('made-up');
	});

	it.each([
		[404, 'Secret not found'],
		[400, 'A secret path has an empty segment'],
		[503, 'A service the backend uses is not available']
	])("a %s fails with the backend's detail", async (status, detail) => {
		api.authenticatedFetch.mockResolvedValue(json({ detail }, status));

		const err = await deleteSecret(PATH).catch((e) => e);

		expect(err).toBeInstanceOf(ApiError);
		expect(err.message).toBe(detail);
		expect(err.statusCode).toBe(status);
	});
});
