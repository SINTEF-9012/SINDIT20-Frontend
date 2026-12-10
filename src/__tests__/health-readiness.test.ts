import { describe, it, expect, vi, afterEach } from 'vitest';
import { get } from 'svelte/store';
import { backendHealthCheck } from '$apis/sindit-backend/connection';
import { checkBackendRunningStatus } from '$lib/utils';
import { backendHealth, isBackendRunning } from '$lib/stores';

// F8.5: the footer's status reads /health/ready (204 when the backend's database answers, 503
// when it doesn't) instead of /health/live, which always answers 204. Three states: healthy,
// not ready (backend up, database unavailable), unreachable (the proxy's 502/504, no answer).

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	backendHealth.set('unreachable');
	isBackendRunning.set(false);
});

function answering(answer: () => Promise<Response>) {
	const fetchMock = vi.fn(answer);
	vi.stubGlobal('fetch', fetchMock);
	return fetchMock;
}

describe('backendHealthCheck (F8.5)', () => {
	it('reads health/ready through the proxy', async () => {
		const fetchMock = answering(async () => new Response(null, { status: 204 }));

		await backendHealthCheck();

		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(fetchMock).toHaveBeenCalledWith('/api/proxy?endpoint=health/ready');
	});

	it.each([
		['204', 'healthy', () => Promise.resolve(new Response(null, { status: 204 }))],
		['503', 'not-ready', () => Promise.resolve(new Response(null, { status: 503 }))],
		[
			'502 (proxy: backend down)',
			'unreachable',
			() => Promise.resolve(new Response(null, { status: 502 }))
		],
		[
			'504 (proxy: too slow)',
			'unreachable',
			() => Promise.resolve(new Response(null, { status: 504 }))
		],
		['a network failure', 'unreachable', () => Promise.reject(new TypeError('Failed to fetch'))]
	])('%s is %s', async (_, state, answer) => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		answering(answer);

		expect(await backendHealthCheck()).toBe(state);
	});
});

describe('checkBackendRunningStatus (F8.5)', () => {
	async function checked(answer: () => Promise<Response>) {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		answering(answer);
		checkBackendRunningStatus();
		await vi.waitFor(() => expect(get(backendHealth)).not.toBe('unreachable'));
	}

	it('a ready backend is running', async () => {
		await checked(async () => new Response(null, { status: 204 }));

		expect(get(backendHealth)).toBe('healthy');
		expect(get(isBackendRunning)).toBe(true);
	});

	it('a backend without its database is not running, and says so', async () => {
		isBackendRunning.set(true);
		await checked(async () => new Response(null, { status: 503 }));

		expect(get(backendHealth)).toBe('not-ready');
		expect(get(isBackendRunning)).toBe(false);
	});

	it('an unreachable backend is not running', async () => {
		backendHealth.set('healthy');
		isBackendRunning.set(true);
		vi.spyOn(console, 'error').mockImplementation(() => {});
		answering(() => Promise.reject(new TypeError('Failed to fetch')));

		checkBackendRunningStatus();
		await vi.waitFor(() => expect(get(backendHealth)).toBe('unreachable'));

		expect(get(isBackendRunning)).toBe(false);
	});
});
