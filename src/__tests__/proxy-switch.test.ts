import { describe, it, vi, expect, beforeEach, afterEach } from 'vitest';
import { DELETE, GET, POST } from '../routes/api/proxy/+server';
import { runSwitch, runWrite, SwitchInProgress } from '$lib/server/proxy-writes';
import { signInCookies, testAccessToken } from './harness/sign-in-cookies';

// The proxy orders a user's requests around a workspace switch (FE-05): the switch waits for
// the writes it is still handling for that user (from their arrival, including a retry after
// a token renewal, also when the page stopped waiting), and the user's other requests wait
// for a switch in progress. The backend is mocked.

vi.mock('$env/dynamic/public', () => ({
	env: { PUBLIC_SINDIT_BACKEND_API: 'http://backend.test' }
}));

// Each request comes from its own sign-in of `username`; the proxy groups them by the user
// their access token names
function cookies(username: string) {
	const jar = new Map(Object.entries(signInCookies(username)));
	return {
		get: (name: string) => jar.get(name),
		getAll: () => [...jar].map(([name, value]) => ({ name, value })),
		set: vi.fn()
	};
}

function proxyRequest(endpoint: string, username: string, body: BodyInit = '{}') {
	const url = new URL(`http://frontend.test/api/proxy?endpoint=${endpoint}`);
	const jar = cookies(username);
	const request = new Request(url, {
		method: 'POST',
		// The page names its own sign-in (F11.1)
		headers: {
			'Content-Type': 'application/json',
			'x-sindit-sign-in': jar.get('session_id') ?? ''
		},
		body,
		duplex: 'half'
	} as RequestInit);
	return POST({ request, cookies: jar, url } as never);
}

// A delete of a workspace (F17.4), with the tab's workspace header when `workspace` is given
function proxyDelete(username: string, workspace?: string) {
	const url = new URL('http://frontend.test/api/proxy?endpoint=ws/workspace');
	const jar = cookies(username);
	const headers: Record<string, string> = {
		'Content-Type': 'application/json',
		'x-sindit-sign-in': jar.get('session_id') ?? ''
	};
	if (workspace) headers['X-Workspace'] = workspace;
	const request = new Request(url, {
		method: 'DELETE',
		headers,
		body: JSON.stringify({ workspace: 'ws-gone' }),
		duplex: 'half'
	} as RequestInit);
	return DELETE({ request, cookies: jar, url } as never);
}

function proxyGet(endpoint: string, username: string) {
	const url = new URL(`http://frontend.test/api/proxy?endpoint=${endpoint}`);
	return GET({ request: new Request(url), cookies: cookies(username), url } as never);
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
			if (path === '/token/refresh')
				return json({ access_token: testAccessToken('user-a', 2), refresh_token: 'next' });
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

// Deleting the account's current workspace makes DefaultWorkspace the default (F17.4): a
// write sent without a workspace before it must still reach the workspace it was sent to
describe('a workspace delete in the proxy (F17.4)', () => {
	it.each([
		['without a workspace header', undefined],
		['naming the tab\u2019s workspace', 'http://sindit#ws-a']
	])('waits for the user\u2019s earlier write (%s)', async (_, workspace) => {
		const write = deferred<Response>();
		fetchMock.mockImplementation(async (url: string) =>
			new URL(url).pathname === '/kg/node' ? write.promise : json({})
		);

		const pending = proxyRequest('kg/node', 'user-a');
		await vi.waitFor(() => expect(backendPaths()).toContain('/kg/node'));
		const deleting = proxyDelete('user-a', workspace);
		await new Promise((r) => setTimeout(r, 10));
		expect(backendPaths()).not.toContain('/ws/workspace');

		write.resolve(json({}));
		await pending;
		expect((await deleting).status).toBe(200);
		const paths = backendPaths();
		expect(paths.indexOf('/ws/workspace')).toBeGreaterThan(paths.indexOf('/kg/node'));
	});

	it('refuses a write without a workspace that arrives while the delete runs', async () => {
		const deleted = deferred<Response>();
		fetchMock.mockImplementation(async (url: string) =>
			new URL(url).pathname === '/ws/workspace' ? deleted.promise : json({})
		);

		const deleting = proxyDelete('user-a');
		await vi.waitFor(() => expect(backendPaths()).toContain('/ws/workspace'));
		const late = await proxyRequest('kg/node', 'user-a');
		expect(late.status).toBe(409);
		expect(backendPaths()).not.toContain('/kg/node');

		deleted.resolve(json({ name: 'DefaultWorkspace' }));
		await deleting;
	});
});

describe('requests around a switch in the proxy (FE-05)', () => {
	it('holds a lookup of the active workspace until the switch has finished', async () => {
		const switched = deferred<Response>();
		fetchMock.mockImplementation(async (url: string) =>
			new URL(url).pathname === '/ws/switch' ? switched.promise : json({ name: 'ws-b' })
		);

		// The page lost the switch's answer and asks which workspace is active
		const switching = proxyRequest('ws/switch?workspace_name=ws-b', 'user-a');
		await vi.waitFor(() => expect(backendPaths()).toContain('/ws/switch'));
		const lookup = proxyGet('ws/get', 'user-a');
		await new Promise((r) => setTimeout(r, 10));
		expect(backendPaths()).not.toContain('/ws/get');

		switched.resolve(json({}));
		await switching;
		await lookup;
		expect(backendPaths()).toEqual(['/ws/switch', '/ws/get']);
	});

	it('counts a write from its arrival, before its body has been read', async () => {
		fetchMock.mockImplementation(async () => json({}));
		let sendBody!: (text: string) => void;
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				sendBody = (text) => {
					controller.enqueue(new TextEncoder().encode(text));
					controller.close();
				};
			}
		});

		const write = proxyRequest('kg/node', 'user-a', body);
		const switching = proxyRequest('ws/switch?workspace_name=ws-b', 'user-a');
		await new Promise((r) => setTimeout(r, 10));
		expect(backendPaths()).toEqual([]);

		sendBody('{"uri":"http://sindit#ws-a/pump"}');
		await write;
		await switching;
		expect(backendPaths()).toEqual(['/kg/node', '/ws/switch']);
	});
});

describe('the order of a user\u2019s writes and switches', () => {
	it('waits for earlier writes and refuses one that arrives during the switch', async () => {
		const first = deferred<void>();
		const second = deferred<void>();
		const order: string[] = [];
		const one = runWrite('user-a', () => first.promise.then(() => void order.push('write 1')));
		const two = runWrite('user-a', () => second.promise.then(() => void order.push('write 2')));
		const switching = runSwitch('user-a', async () => void order.push('switch'));
		// A write that arrives during the switch (another tab) is refused
		const three = runWrite('user-a', async () => void order.push('write 3'));

		await expect(three).rejects.toBeInstanceOf(SwitchInProgress);
		first.resolve();
		await one;
		await new Promise((r) => setTimeout(r, 0));
		expect(order).toEqual(['write 1']);
		second.resolve();
		await Promise.all([two, switching]);
		expect(order).toEqual(['write 1', 'write 2', 'switch']);
	});
});

describe('writes that would cross a switch in the proxy (FE-05)', () => {
	it('refuses a write that arrives while the user\u2019s switch runs', async () => {
		const write = deferred<Response>();
		fetchMock.mockImplementation(async (url: string) =>
			new URL(url).pathname === '/kg/node' ? write.promise : json({})
		);
		const first = proxyRequest('kg/node', 'user-a');
		await vi.waitFor(() => expect(backendPaths()).toContain('/kg/node'));
		const switching = proxyRequest('ws/switch?workspace_name=ws-b', 'user-a');
		await new Promise((r) => setTimeout(r, 0));

		// Another tab, still showing workspace A, refreshes its connections
		const late = await proxyRequest('connections/refresh', 'user-a');

		expect(late.status).toBe(409);
		expect(backendPaths()).not.toContain('/connections/refresh');
		write.resolve(json({}));
		await first;
		await switching;
		expect(backendPaths()).toEqual(['/kg/node', '/ws/switch']);
	});

	it('forwards nothing of an upload that broke off, and lets the switch go on', async () => {
		fetchMock.mockImplementation(async () => json({}));
		let breakOff!: () => void;
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(new TextEncoder().encode('{"uri":'));
				breakOff = () => controller.error(new Error('connection reset'));
			}
		});

		const write = proxyRequest('kg/node', 'user-a', body);
		const switching = proxyRequest('ws/switch?workspace_name=ws-b', 'user-a');
		breakOff();

		expect((await write).status).toBe(400);
		await switching;
		expect(backendPaths()).toEqual(['/ws/switch']);
	});

	it('stops reading an upload that stays open past the time limit, and lets the switch go on', async () => {
		vi.useFakeTimers();
		try {
			fetchMock.mockImplementation(async () => json({}));
			const cancelled = vi.fn();
			// Sends part of the body, then nothing more, without closing
			const body = new ReadableStream<Uint8Array>({
				start(controller) {
					controller.enqueue(new TextEncoder().encode('{"uri":'));
				},
				cancel: cancelled
			});

			const write = proxyRequest('kg/node', 'user-a', body);
			const switching = proxyRequest('ws/switch?workspace_name=ws-b', 'user-a');
			await vi.advanceTimersByTimeAsync(14_999);
			expect(cancelled).not.toHaveBeenCalled();
			expect(backendPaths()).toEqual([]);

			await vi.advanceTimersByTimeAsync(1);
			expect((await write).status).toBe(400);
			expect(cancelled).toHaveBeenCalledTimes(1);
			await switching;
			expect(backendPaths()).toEqual(['/ws/switch']);
		} finally {
			vi.useRealTimers();
		}
	});
});
