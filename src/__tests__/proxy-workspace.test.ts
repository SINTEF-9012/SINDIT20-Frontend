import { describe, it, vi, expect, beforeEach, afterEach } from 'vitest';
import { GET, POST } from '../routes/api/proxy/+server';
import { WORKSPACE_REFUSED_HEADER } from '$lib/errors';
import { signInCookies, testAccessToken } from './harness/sign-in-cookies';

// The proxy and a tab's workspace (X-06, decision 12 as changed 2026-12-08): it forwards the
// page's `X-Workspace` header, and no other header of the page; a request that names its
// workspace reaches that one whatever a switch does, so it takes no part in the ordering
// around a switch (FE-05); the backend's 403 to such a request is marked for the page. The
// backend is mocked.

vi.mock('$env/dynamic/public', () => ({
	env: { PUBLIC_SINDIT_BACKEND_API: 'http://backend.test' }
}));

function cookies(username: string) {
	const jar = new Map(Object.entries(signInCookies(username)));
	return {
		get: (name: string) => jar.get(name),
		getAll: () => [...jar].map(([name, value]) => ({ name, value })),
		set: vi.fn()
	};
}

function proxyPost(endpoint: string, headers: Record<string, string> = {}, user = 'user-a') {
	const url = new URL(`http://frontend.test/api/proxy?endpoint=${endpoint}`);
	const jar = cookies(user);
	const request = new Request(url, {
		method: 'POST',
		// The page names its own sign-in (F11.1)
		headers: {
			'Content-Type': 'application/json',
			'x-sindit-sign-in': jar.get('session_id') ?? '',
			...headers
		},
		body: '{}'
	});
	return POST({ request, cookies: jar, url } as never);
}

function proxyGet(endpoint: string, headers: Record<string, string> = {}, user = 'user-a') {
	const url = new URL(`http://frontend.test/api/proxy?endpoint=${endpoint}`);
	const jar = cookies(user);
	// The page names its own sign-in (F11.1)
	const named = { 'x-sindit-sign-in': jar.get('session_id') ?? '', ...headers };
	return GET({ request: new Request(url, { headers: named }), cookies: jar, url } as never);
}

function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((res) => (resolve = res));
	return { promise, resolve };
}

const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

let fetchMock: ReturnType<typeof vi.fn>;
const backendPaths = () => fetchMock.mock.calls.map(([url]) => new URL(String(url)).pathname);
const sentHeaders = (i: number) => new Headers(fetchMock.mock.calls[i][1].headers);

beforeEach(() => {
	fetchMock = vi.fn(async () => json({}));
	vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('the X-Workspace header in the proxy (X-06)', () => {
	it('forwards X-Workspace and drops other headers of the page', async () => {
		const res = await proxyGet('kg/nodes', {
			'X-Workspace': 'http://sindit#ws-b',
			'X-Other': 'not forwarded'
		});

		expect(res.status).toBe(200);
		const headers = sentHeaders(0);
		expect(headers.get('x-workspace')).toBe('http://sindit#ws-b');
		expect(headers.get('x-other')).toBeNull();
		expect([...headers.keys()].sort()).toEqual(['authorization', 'content-type', 'x-workspace']);
	});

	it('sends no X-Workspace for a request without one', async () => {
		await proxyGet('kg/nodes', { 'X-Other': 'not forwarded' });

		expect([...sentHeaders(0).keys()].sort()).toEqual(['authorization', 'content-type']);
	});

	it('forwards a percent-encoded name as the page sent it', async () => {
		await proxyGet('kg/nodes', { 'X-Workspace': encodeURIComponent('Ærø værksted') });

		expect(sentHeaders(0).get('x-workspace')).toBe('%C3%86r%C3%B8%20v%C3%A6rksted');
	});

	it.each([
		['empty', ''],
		['blank', '   '],
		['too long', 'x'.repeat(2049)],
		['not printable ASCII', 'wsæ']
	])('refuses an X-Workspace header that is %s (400), sending nothing', async (_, value) => {
		const url = new URL('http://frontend.test/api/proxy?endpoint=kg/nodes');
		const headers = new Headers();
		// Latin-1 values can be set on a Headers object (the browser's fetch would send them)
		headers.set('X-Workspace', value);
		const res = await GET({
			request: new Request(url, { headers }),
			cookies: cookies('user-a'),
			url
		} as never);

		expect(res.status).toBe(400);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it('sends X-Workspace with the retry after a token renewal', async () => {
		fetchMock.mockImplementation(async (url: string) => {
			const path = new URL(url).pathname;
			if (path === '/token/refresh')
				return json({ access_token: testAccessToken('user-a', 2), refresh_token: 'next' });
			return backendPaths().filter((p) => p === '/kg/node').length === 1
				? new Response(null, { status: 401 })
				: json({});
		});

		const res = await proxyPost('kg/node', { 'X-Workspace': 'http://sindit#ws-b' });

		expect(res.status).toBe(200);
		expect(backendPaths()).toEqual(['/kg/node', '/token/refresh', '/kg/node']);
		expect(sentHeaders(0).get('x-workspace')).toBe('http://sindit#ws-b');
		expect(sentHeaders(1).get('x-workspace')).toBeNull();
		expect(sentHeaders(2).get('x-workspace')).toBe('http://sindit#ws-b');
	});

	it('marks the backend’s refusal of the workspace a request named, and no other 403', async () => {
		const refusal = "X-Workspace does not name one of this account's workspaces";
		fetchMock.mockImplementation(async (url: string) =>
			json({ detail: new URL(url).pathname === '/kg/nodes' ? refusal : 'Not allowed' }, 403)
		);

		const named = await proxyGet('kg/nodes', { 'X-Workspace': 'http://sindit#gone' });
		const unnamed = await proxyGet('kg/nodes');
		const other = await proxyGet('vault/list', { 'X-Workspace': 'http://sindit#ws-a' });

		expect(named.status).toBe(403);
		expect(named.headers.get(WORKSPACE_REFUSED_HEADER)).toBe('true');
		expect(unnamed.status).toBe(403);
		expect(unnamed.headers.get(WORKSPACE_REFUSED_HEADER)).toBeNull();
		expect(other.status).toBe(403);
		expect(other.headers.get(WORKSPACE_REFUSED_HEADER)).toBeNull();
		expect(await other.json()).toEqual({ detail: 'Not allowed' });
	});
});

describe('requests that name their workspace around a switch (X-06, FE-05)', () => {
	it('sends a write naming its workspace while a switch of the same user runs', async () => {
		const switched = deferred<Response>();
		fetchMock.mockImplementation(async (url: string) =>
			new URL(url).pathname === '/ws/switch' ? switched.promise : json({ ok: true })
		);

		const switching = proxyPost('ws/switch?workspace_name=ws-b');
		await vi.waitFor(() => expect(backendPaths()).toContain('/ws/switch'));
		// Another tab, still in workspace A, writes there
		const write = await proxyPost('kg/node', { 'X-Workspace': 'http://sindit#ws-a' });
		const read = await proxyGet('kg/nodes', { 'X-Workspace': 'http://sindit#ws-a' });

		expect(write.status).toBe(200);
		expect(read.status).toBe(200);
		expect(backendPaths()).toEqual(['/ws/switch', '/kg/node', '/kg/nodes']);
		switched.resolve(json({}));
		await switching;
	});

	it('does not hold a switch for a write that names its workspace', async () => {
		const write = deferred<Response>();
		fetchMock.mockImplementation(async (url: string) =>
			new URL(url).pathname === '/kg/node' ? write.promise : json({})
		);

		const pending = proxyPost('kg/node', { 'X-Workspace': 'http://sindit#ws-a' });
		await vi.waitFor(() => expect(backendPaths()).toContain('/kg/node'));
		await proxyPost('ws/switch?workspace_name=ws-b');

		expect(backendPaths()).toEqual(['/kg/node', '/ws/switch']);
		write.resolve(json({}));
		await pending;
	});

	it('still refuses a write without X-Workspace while a switch runs (409)', async () => {
		const switched = deferred<Response>();
		fetchMock.mockImplementation(async (url: string) =>
			new URL(url).pathname === '/ws/switch' ? switched.promise : json({})
		);

		const switching = proxyPost('ws/switch?workspace_name=ws-b');
		await vi.waitFor(() => expect(backendPaths()).toContain('/ws/switch'));
		const write = await proxyPost('kg/node');

		expect(write.status).toBe(409);
		switched.resolve(json({}));
		await switching;
	});
});
