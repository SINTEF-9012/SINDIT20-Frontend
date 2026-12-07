import { describe, it, vi, expect, beforeEach, afterEach } from 'vitest';
import { POST } from '../routes/api/proxy/+server';
import { trackWrite, writesDone } from '$lib/server/proxy-writes';

// The proxy holds a user's workspace switch until the writes it is still handling for that
// user have finished, including a retry after a token renewal, also when the page's
// connection to the proxy broke and the page stopped waiting (FE-05). The backend is mocked.

vi.mock('$env/dynamic/public', () => ({
	env: { PUBLIC_SINDIT_BACKEND_API: 'http://backend.test' }
}));

function cookies(username: string) {
	const jar = new Map<string, string>([
		['session_username', username],
		['session_password', 'not-a-real-password'],
		['api_token', 'old-token']
	]);
	return { get: (name: string) => jar.get(name), set: vi.fn() };
}

function proxyRequest(endpoint: string, username: string) {
	const url = new URL(`http://frontend.test/api/proxy?endpoint=${endpoint}`);
	const request = new Request(url, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: '{}'
	});
	return POST({ request, cookies: cookies(username), url } as never);
}

/** A promise the test settles. */
function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((res) => (resolve = res));
	return { promise, resolve };
}

const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

let fetchMock: ReturnType<typeof vi.fn>;
const backendPaths = () => fetchMock.mock.calls.map(([url]) => new URL(String(url)).pathname);

beforeEach(() => {
	fetchMock = vi.fn();
	vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('a workspace switch in the proxy (FE-05)', () => {
	it('waits for the user’s write, including its retry after a token renewal', async () => {
		const firstTry = deferred<Response>();
		fetchMock.mockImplementation(async (url: string) => {
			const path = new URL(url).pathname;
			if (path === '/kg/node' && !fetchMock.mock.calls.some(([u]) => String(u).includes('/token')))
				return firstTry.promise;
			if (path.endsWith('/token')) return json({ access_token: 'new-token' });
			return json({});
		});

		// The page's write is under way; the page may have stopped waiting for it
		const write = proxyRequest('kg/node', 'user-a');
		await vi.waitFor(() => expect(backendPaths()).toContain('/kg/node'));
		const switching = proxyRequest('ws/switch?workspace_name=ws-b', 'user-a');
		await new Promise((r) => setTimeout(r, 10));
		expect(backendPaths()).not.toContain('/ws/switch');

		// The token had expired: the proxy renews it and sends the write again
		firstTry.resolve(new Response(null, { status: 401 }));
		await write;
		await switching;

		const paths = backendPaths();
		expect(paths.filter((p) => p === '/kg/node')).toHaveLength(2);
		expect(paths.indexOf('/ws/switch')).toBeGreaterThan(paths.lastIndexOf('/kg/node'));
	});

	it('does not hold another user’s switch', async () => {
		const write = deferred<Response>();
		fetchMock.mockImplementation(async (url: string) =>
			new URL(url).pathname === '/kg/node' ? write.promise : json({})
		);

		const pending = proxyRequest('kg/node', 'user-a');
		await vi.waitFor(() => expect(backendPaths()).toContain('/kg/node'));
		await proxyRequest('ws/switch?workspace_name=ws-b', 'user-b');

		expect(backendPaths()).toContain('/ws/switch');
		write.resolve(json({}));
		await pending;
	});
});

describe('write tracking', () => {
	it('waits for writes that start while it waits', async () => {
		const first = deferred<void>();
		const second = deferred<void>();
		const one = trackWrite('user-a', () => first.promise);
		let done = false;
		const waiting = writesDone('user-a').then(() => (done = true));
		const two = trackWrite('user-a', () => second.promise);

		first.resolve();
		await one;
		await new Promise((r) => setTimeout(r, 0));
		expect(done).toBe(false);
		second.resolve();
		await two;
		await waiting;
		expect(done).toBe(true);
	});
});
