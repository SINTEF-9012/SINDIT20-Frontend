import { describe, it, expect, vi, afterEach } from 'vitest';
import { fetchAllPages, PaginationController } from '$lib/pagination';
import {
	getRefreshStatus,
	refreshConnectionByUri,
	refreshConnections,
	waitForRefresh
} from '$apis/sindit-backend/connection';
import { ApiError, RefreshRunningError } from '$lib/errors';

// X-04: the backend pages stored URIs and may return a short page while more follow, so paging
// stops only on an empty page and moves on by the page size. X-05: a refresh runs in the
// backend's background; the frontend reads GET /connections/refresh/status until it is idle
// instead of waiting a fixed time, and a 409 means a refresh is already running.
// The backend is mocked.

/** Pages of `sizes` items (numbered across pages), then empty ones. */
function pagedBackend(sizes: number[]) {
	let next = 0;
	const pages = sizes.map((n) => Array.from({ length: n }, () => next++));
	return vi.fn(async (_depth: number, skip: number, limit: number) => {
		return pages[skip / limit] ?? [];
	});
}

describe('fetchAllPages (X-04)', () => {
	it('does not stop at a short page that is not the last', async () => {
		const fetchFn = pagedBackend([98, 100, 5]);
		const items = await fetchAllPages(fetchFn, 1, 100);
		expect(items).toHaveLength(203);
		expect(fetchFn.mock.calls.map(([, skip]) => skip)).toEqual([0, 100, 200, 300]);
	});

	it('moves on by the page size, not by the items received', async () => {
		const fetchFn = pagedBackend([7, 10]);
		await fetchAllPages(fetchFn, 2, 10);
		expect(fetchFn.mock.calls).toEqual([
			[2, 0, 10],
			[2, 10, 10],
			[2, 20, 10]
		]);
	});

	it('stops at the first empty page', async () => {
		const fetchFn = pagedBackend([]);
		expect(await fetchAllPages(fetchFn, 1, 100)).toEqual([]);
		expect(fetchFn).toHaveBeenCalledTimes(1);
	});
});

describe('PaginationController (X-04)', () => {
	it('loads past a short page that is not the last', async () => {
		const controller = new PaginationController(pagedBackend([18, 20, 3]), { pageSize: 20 });
		expect(await controller.loadAll()).toHaveLength(41);
		expect(controller.getState().hasMore).toBe(false);
	});
});

function jsonResponse(body: unknown, status = 200) {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'Content-Type': 'application/json' }
	});
}

describe('refresh status (X-05)', () => {
	afterEach(() => {
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	const statusFetch = (...running: boolean[]) => {
		const fetchMock = vi.fn();
		for (const r of running) {
			fetchMock.mockResolvedValueOnce(jsonResponse({ status: r ? 'running' : 'idle', running: r }));
		}
		vi.stubGlobal('fetch', fetchMock);
		return fetchMock;
	};

	it('reads GET connections/refresh/status through the proxy', async () => {
		const fetchMock = statusFetch(true);
		expect(await getRefreshStatus()).toBe(true);
		expect(fetchMock.mock.calls[0][0]).toBe('/api/proxy?endpoint=connections/refresh/status');
		expect((fetchMock.mock.calls[0][1] as RequestInit | undefined)?.method ?? 'GET').toBe('GET');
	});

	it('waits until the status says idle', async () => {
		const fetchMock = statusFetch(true, true, false);
		expect(await waitForRefresh({ intervalMs: 0 })).toBe('done');
		expect(fetchMock).toHaveBeenCalledTimes(3);
	});

	it('gives up after the time limit while it still runs', async () => {
		// Fake timers: with real ones a slow run (CI, coverage) read the status only once
		vi.useFakeTimers();
		try {
			const fetchMock = vi.fn(async () => jsonResponse({ status: 'running', running: true }));
			vi.stubGlobal('fetch', fetchMock);
			const wait = waitForRefresh({ intervalMs: 5, limitMs: 12 });
			await vi.advanceTimersByTimeAsync(12);
			expect(await wait).toBe('still-running');
			// Reads at 0, 5 and 10 ms; a fourth (at 15 ms) would end past the limit
			expect(fetchMock).toHaveBeenCalledTimes(3);
		} finally {
			vi.useRealTimers();
		}
	});

	it('says the outcome is unknown when the status cannot be read', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ detail: 'x' }, 502)));
		expect(await waitForRefresh({ intervalMs: 0 })).toEqual({ outcome: 'unknown', reason: 'x' });
	});

	it('stops when told to (the session or workspace ended)', async () => {
		let stopped = false;
		const fetchMock = vi.fn(async () => {
			stopped = true;
			return jsonResponse({ status: 'running', running: true });
		});
		vi.stubGlobal('fetch', fetchMock);
		expect(await waitForRefresh({ intervalMs: 0, stop: () => stopped })).toBe('cancelled');
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it('a 409 to a refresh is a RefreshRunningError, not a generic failure', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => jsonResponse({ detail: 'Refresh is already running' }, 409))
		);
		await expect(refreshConnections()).rejects.toBeInstanceOf(RefreshRunningError);
		await expect(refreshConnectionByUri('http://sindit#ws/broker')).rejects.toBeInstanceOf(
			RefreshRunningError
		);
	});

	it("the proxy's own 409 (a workspace switch) is not a running refresh", async () => {
		const message = 'A workspace switch is in progress. Reload the page and try again.';
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => jsonResponse({ error: message }, 409))
		);
		const err = await refreshConnections().catch((e) => e);
		expect(err).not.toBeInstanceOf(RefreshRunningError);
		expect((err as Error).message).toBe(message);
		const one = await refreshConnectionByUri('http://sindit#ws/broker').catch((e) => e);
		expect(one).not.toBeInstanceOf(RefreshRunningError);
		expect((one as Error).message).toBe(message);
	});

	it('the time limit also ends a status read that does not answer', async () => {
		vi.useFakeTimers();
		try {
			let signal: AbortSignal | undefined;
			vi.stubGlobal(
				'fetch',
				vi.fn((_url: string, init?: RequestInit) => {
					signal = init?.signal ?? undefined;
					return new Promise<Response>(() => {});
				})
			);
			const wait = waitForRefresh({ intervalMs: 1000, limitMs: 5000 });
			await vi.advanceTimersByTimeAsync(5000);
			expect(await wait).toBe('still-running');
			expect(signal?.aborted).toBe(true);
		} finally {
			vi.useRealTimers();
		}
	});

	it('an idle answer arriving after the time limit is not reported as done', async () => {
		vi.useFakeTimers();
		try {
			vi.stubGlobal(
				'fetch',
				vi.fn(
					() =>
						new Promise<Response>((resolve) =>
							setTimeout(() => resolve(jsonResponse({ status: 'idle', running: false })), 8000)
						)
				)
			);
			const wait = waitForRefresh({ limitMs: 5000 });
			await vi.advanceTimersByTimeAsync(9000);
			expect(await wait).toBe('still-running');
		} finally {
			vi.useRealTimers();
		}
	});

	it('an idle answer after the limit is not done, also when the timer runs late', async () => {
		vi.useFakeTimers();
		try {
			// The answer arrives past the limit before the limit's timer ran (a throttled tab)
			vi.stubGlobal(
				'fetch',
				vi.fn(async () => {
					vi.setSystemTime(Date.now() + 6000);
					return jsonResponse({ status: 'idle', running: false });
				})
			);
			expect(await waitForRefresh({ limitMs: 5000 })).toBe('still-running');
		} finally {
			vi.useRealTimers();
		}
	});

	it('does not poll again once the limit has passed, also when the timer runs late', async () => {
		vi.useFakeTimers();
		try {
			const fetchMock = vi.fn(async () => jsonResponse({ status: 'running', running: true }));
			vi.stubGlobal('fetch', fetchMock);
			const wait = waitForRefresh({ intervalMs: 1000, limitMs: 5000 });
			await vi.advanceTimersByTimeAsync(0);
			expect(fetchMock).toHaveBeenCalledTimes(1);
			// The pause between reads ends only after the limit has passed
			vi.setSystemTime(Date.now() + 10_000);
			await vi.advanceTimersByTimeAsync(1000);
			expect(await wait).toBe('still-running');
			expect(fetchMock).toHaveBeenCalledTimes(1);
		} finally {
			vi.useRealTimers();
		}
	});

	it('a 404 to a connection refresh names the missing connection', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => jsonResponse({ detail: 'Connection not found' }, 404))
		);
		const err = await refreshConnectionByUri('http://sindit#ws/gone').catch((e) => e);
		expect(err).toBeInstanceOf(ApiError);
		expect((err as ApiError).statusCode).toBe(404);
		expect((err as Error).message).toContain('not found');
	});
});
