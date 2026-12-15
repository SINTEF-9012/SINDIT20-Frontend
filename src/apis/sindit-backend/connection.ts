import { authenticatedFetch } from '$lib/api-client';
import { ApiError, RefreshRunningError, isStaleResponse, loadFailureText } from '$lib/errors';
import { readFailed } from '$apis/sindit-backend/failure';

const API_BASE_URL = '/api/proxy';

export async function getBackendVersion(): Promise<string | null> {
	try {
		const response = await fetch('/api/proxy?endpoint=openapi.json');
		if (!response.ok) return null;
		const data = await response.json();
		return data?.info?.version ?? null;
	} catch {
		return null;
	}
}

/**
 * The backend's state as the footer shows it (F8.5): `healthy` (it and its database answer),
 * `not-ready` (it answers, but its database does not) or `unreachable` (no answer, or one the
 * proxy could not get in time).
 */
export type BackendHealth = 'healthy' | 'not-ready' | 'unreachable';

/**
 * Reads `GET /health/ready` through the proxy: the backend answers 204 when GraphDB answers,
 * else 503. The proxy answers 502 for a backend it cannot reach and 504 for one that is too
 * slow; those, a network failure and any other status count as unreachable.
 */
export async function backendHealthCheck(): Promise<BackendHealth> {
	const url = `${API_BASE_URL}?endpoint=health/ready`;
	try {
		const response = await fetch(url);
		if (response.status === 204) return 'healthy';
		if (response.status === 503) return 'not-ready';
		return 'unreachable';
	} catch (error) {
		console.error(error);
		return 'unreachable';
	}
}

export async function refreshConnections(): Promise<boolean> {
	const url = '/api/proxy?endpoint=connections/refresh';
	console.log('refreshConnections POST:', url);
	const response = await authenticatedFetch(url, {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json'
		}
	});
	if (!response.ok) {
		throw await refreshFailed(response, url);
	}
	return true;
}

/**
 * The error for a refresh that was not started (X-05). The backend's answers carry `detail`: its
 * 409 says one of the user's refreshes runs in this workspace, its 404 that the workspace holds
 * no such connection. The proxy's own answers carry `error` (e.g. its 409 while a workspace
 * switch runs) and keep that message.
 */
async function refreshFailed(response: Response, url: string): Promise<Error> {
	let body: { detail?: unknown; error?: unknown } | undefined;
	try {
		body = await response.json();
	} catch {
		body = undefined;
	}
	const fromBackend = typeof body?.detail === 'string';
	if (response.status === 409 && fromBackend) return new RefreshRunningError(url);
	if (response.status === 404 && fromBackend) {
		return new ApiError('Connection not found in this workspace', 404, url);
	}
	if (typeof body?.error === 'string' && body.error.trim()) {
		return new ApiError(body.error, response.status, url);
	}
	const status = `${response.status} ${response.statusText}`.trim();
	return new ApiError(`The refresh was not started (${status})`, response.status, url);
}

export async function refreshConnectionByUri(
	connectionUri: string,
	replace: boolean = false
): Promise<boolean> {
	const url = `/api/proxy?endpoint=connection/refresh?connection_uri=${encodeURIComponent(connectionUri)}&replace=${replace}`;
	const response = await authenticatedFetch(url, {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json'
		}
	});
	if (!response.ok) {
		throw await refreshFailed(response, url);
	}
	return true;
}

/** How often the refresh status is read while waiting, and how long at most (X-05). */
export const REFRESH_POLL_INTERVAL_MS = 1000;
export const REFRESH_WAIT_LIMIT_MS = 60_000;

/**
 * Whether a refresh of the user's connections and properties in the current workspace is
 * running: `GET /connections/refresh/status`. It runs from the refresh's answer until the
 * connection starts and property updates it queued have ended.
 */
export async function getRefreshStatus(signal?: AbortSignal): Promise<boolean> {
	const url = `${API_BASE_URL}?endpoint=connections/refresh/status`;
	const response = await authenticatedFetch(url, signal ? { signal } : undefined);
	if (!response.ok) {
		throw await readFailed(response, url);
	}
	const body = await response.json();
	if (typeof body?.running !== 'boolean') {
		throw new Error(`Unexpected refresh status from ${url}`);
	}
	return body.running;
}

/**
 * How a wait for a refresh ended: `done` (the status says idle; read the nodes again for the
 * outcome, a connection's `isConnected`), `still-running` (not idle within the time limit),
 * `unknown` (the status could not be read; `RefreshUnknown` says why) or `cancelled` (`stop`
 * said so, or the answer belonged to a session or workspace that ended).
 */
export type RefreshOutcome = 'done' | 'still-running' | RefreshUnknown | 'cancelled';

/** The refresh status could not be read: why, in words a page can show (F10.1). */
export type RefreshUnknown = { outcome: 'unknown'; reason: string };

/**
 * Waits for the refresh started before (by `refreshConnections` or `refreshConnectionByUri`) by
 * polling its status until it is idle, instead of waiting a fixed time (X-05). The time limit
 * also bounds a status read under way: one that hasn't answered by then is aborted.
 */
export async function waitForRefresh(
	options: { stop?: () => boolean; intervalMs?: number; limitMs?: number } = {}
): Promise<RefreshOutcome> {
	const {
		stop = () => false,
		intervalMs = REFRESH_POLL_INTERVAL_MS,
		limitMs = REFRESH_WAIT_LIMIT_MS
	} = options;
	const deadline = Date.now() + limitMs;
	for (;;) {
		if (stop()) return 'cancelled';
		// Checked by the clock as well: a browser may run timers late (a background tab)
		if (Date.now() >= deadline) return 'still-running';
		let running: boolean;
		const controller = new AbortController();
		let timer: ReturnType<typeof setTimeout> | undefined;
		const timedOut = new Promise<'timed-out'>((resolve) => {
			timer = setTimeout(
				() => {
					controller.abort();
					resolve('timed-out');
				},
				Math.max(0, deadline - Date.now())
			);
		});
		try {
			const read = await Promise.race([getRefreshStatus(controller.signal), timedOut]);
			if (read === 'timed-out') return stop() ? 'cancelled' : 'still-running';
			running = read;
		} catch (err) {
			if (isStaleResponse(err) || stop()) return 'cancelled';
			if (controller.signal.aborted) return 'still-running';
			console.error('Error reading the refresh status:', err);
			return { outcome: 'unknown', reason: loadFailureText(err) };
		} finally {
			clearTimeout(timer);
		}
		if (stop()) return 'cancelled';
		// An answer arriving after the limit counts as one that didn't arrive
		if (Date.now() > deadline) return 'still-running';
		if (!running) return 'done';
		if (Date.now() + intervalMs > deadline) return 'still-running';
		await new Promise((resolve) => setTimeout(resolve, intervalMs));
	}
}
