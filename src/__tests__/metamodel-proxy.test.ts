import { describe, it, vi, expect, afterEach } from 'vitest';
import { getAllDataTypes, getAllUnits, searchUnits } from '$apis/sindit-backend/metamodel';
import { GET } from '../routes/api/proxy/+server';
import { AuthError } from '$lib/errors';
import { signInCookies } from './harness/sign-in-cookies';

// FE-13: the metamodel client goes through the server-side proxy like the other
// clients (the backend URL may only be reachable from the frontend server, and the
// proxy adds the token), and the search term is encoded exactly once on its way
// from the page to the backend.

const BACKEND = 'http://backend.test';

vi.mock('$env/dynamic/public', () => ({
	env: { PUBLIC_SINDIT_BACKEND_API: 'http://backend.test' }
}));

vi.mock('$app/environment', () => ({ browser: false }));

const TERM = 'degree Celsius & m/s² + 50%';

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

// The URL the page asked for, resolved against the frontend's origin.
function pageUrl(fetchMock: ReturnType<typeof vi.fn>, call = 0): URL {
	const requested = fetchMock.mock.calls[call][0] as string;
	expect(requested.startsWith('/api/proxy?')).toBe(true);
	return new URL(requested, 'http://frontend.test');
}

describe('metamodel client (FE-13)', () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it('sends the search term to the proxy as its own encoded parameter', async () => {
		const units = [{ uri: 'http://qudt.org/vocab/unit/DEG_C', prefName: 'degree Celsius' }];
		const pageFetch = vi.fn().mockResolvedValue(jsonResponse(units));
		vi.stubGlobal('fetch', pageFetch);

		const result = await searchUnits(TERM);

		expect(result).toEqual(units);
		expect(pageFetch).toHaveBeenCalledTimes(1);
		const requested = pageFetch.mock.calls[0][0] as string;
		expect(requested).not.toContain(BACKEND);
		// Spaces and '&' must not appear raw, or the term would be cut at the '&'.
		expect(requested).not.toMatch(/[ ]/);
		const url = pageUrl(pageFetch);
		expect(url.searchParams.get('endpoint')).toBe('metamodel/search_unit');
		expect(url.searchParams.getAll('search_term')).toEqual([TERM]);
		expect([...url.searchParams.keys()].sort()).toEqual(['endpoint', 'search_term']);
	});

	it.each([
		['getAllDataTypes', getAllDataTypes, 'metamodel/get_data_type'],
		['getAllUnits', getAllUnits, 'metamodel/get_all_units']
	])('%s goes through the proxy', async (_, call, endpoint) => {
		const pageFetch = vi.fn().mockResolvedValue(jsonResponse([{ uri: 'u', label: 'l' }]));
		vi.stubGlobal('fetch', pageFetch);

		await expect(call()).resolves.toEqual([{ uri: 'u', label: 'l' }]);

		const requested = pageFetch.mock.calls[0][0] as string;
		expect(requested).not.toContain(BACKEND);
		const url = pageUrl(pageFetch);
		expect(url.searchParams.get('endpoint')).toBe(endpoint);
		expect([...url.searchParams.keys()]).toEqual(['endpoint']);
	});

	it('still throws when the request fails', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ detail: 'x' }, 500)));

		await expect(searchUnits('kelvin')).rejects.toMatchObject({ message: 'x', statusCode: 500 });
		await expect(getAllUnits()).rejects.toMatchObject({ message: 'x', statusCode: 500 });
		await expect(getAllDataTypes()).rejects.toMatchObject({ message: 'x', statusCode: 500 });
	});

	it.each([
		['searchUnits', () => searchUnits('kelvin')],
		['getAllUnits', getAllUnits],
		['getAllDataTypes', getAllDataTypes]
	])('%s hands a proxy 401 to the shared sign-out handling', async (_, call) => {
		vi.stubGlobal(
			'fetch',
			vi.fn().mockResolvedValue(jsonResponse({ error: 'Not authenticated' }, 401))
		);

		await expect(call()).rejects.toBeInstanceOf(AuthError);
	});
});

describe('metamodel through the proxy to the backend (FE-13)', () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it('forwards the search term to the backend encoded once, with the token', async () => {
		// Page side: capture the proxy URL searchUnits asks for.
		const pageFetch = vi.fn().mockResolvedValue(jsonResponse([]));
		vi.stubGlobal('fetch', pageFetch);
		await searchUnits(TERM);
		const url = pageUrl(pageFetch);

		// Server side: hand that URL to the proxy and capture the backend request.
		const backendFetch = vi.fn().mockResolvedValue(jsonResponse([{ uri: 'u' }]));
		vi.stubGlobal('fetch', backendFetch);
		const request = new Request(url, { method: 'GET' });
		const res = await GET({ request, cookies: signedInCookies(), url } as never);

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual([{ uri: 'u' }]);
		expect(backendFetch).toHaveBeenCalledTimes(1);
		const [backendUrl, options] = backendFetch.mock.calls[0] as [string, RequestInit];
		const backend = new URL(backendUrl);
		expect(backend.origin + backend.pathname).toBe(`${BACKEND}/metamodel/search_unit`);
		expect(backend.searchParams.getAll('search_term')).toEqual([TERM]);
		expect([...backend.searchParams.keys()]).toEqual(['search_term']);
		expect(options.method).toBe('GET');
		expect((options.headers as Record<string, string>).Authorization).toBe('Bearer test-token');
	});

	it.each(['metamodel/get_data_type', 'metamodel/get_all_units'])(
		'forwards GET %s with the token',
		async (endpoint) => {
			const backendFetch = vi.fn().mockResolvedValue(jsonResponse([]));
			vi.stubGlobal('fetch', backendFetch);
			const url = new URL(
				`http://frontend.test/api/proxy?${new URLSearchParams({ endpoint }).toString()}`
			);
			const request = new Request(url, { method: 'GET' });

			const res = await GET({ request, cookies: signedInCookies(), url } as never);

			expect(res.status).toBe(200);
			const [backendUrl, options] = backendFetch.mock.calls[0] as [string, RequestInit];
			expect(backendUrl).toBe(`${BACKEND}/${endpoint}`);
			expect((options.headers as Record<string, string>).Authorization).toBe('Bearer test-token');
		}
	);
});
