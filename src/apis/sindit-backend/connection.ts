import { authenticatedFetch } from '$lib/api-client';
import { ApiError, RefreshRunningError, isStaleResponse } from '$lib/errors';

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

export async function backendHealthCheck(): Promise<boolean> {
	const url = `${API_BASE_URL}?endpoint=health/live`;
	try {
		const response = await fetch(url);
		// Health endpoint returns 204 No Content when healthy
		if (response.status === 204) {
			return true;
		} else {
			return false;
		}
	} catch (error) {
		console.error(error);
		return false;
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
		throw refreshFailed(response, url);
	}
	return true;
}

/**
 * The error for a refresh the backend did not start: 409 while one of the user's refreshes runs
 * in this workspace, 404 for a connection the workspace doesn't hold (X-05).
 */
function refreshFailed(response: Response, url: string): Error {
	if (response.status === 409) return new RefreshRunningError(url);
	if (response.status === 404) {
		return new ApiError('Connection not found in this workspace', 404, url);
	}
	return new Error(`Error performing POST request ${url}`);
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
		throw refreshFailed(response, url);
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
export async function getRefreshStatus(): Promise<boolean> {
	const url = `${API_BASE_URL}?endpoint=connections/refresh/status`;
	const response = await authenticatedFetch(url);
	if (!response.ok) {
		throw new Error(`Error performing GET request ${url}`);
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
 * `unknown` (the status could not be read) or `cancelled` (`stop` said so, or the answer
 * belonged to a session or workspace that ended).
 */
export type RefreshOutcome = 'done' | 'still-running' | 'unknown' | 'cancelled';

/**
 * Waits for the refresh started before (by `refreshConnections` or `refreshConnectionByUri`) by
 * polling its status until it is idle, instead of waiting a fixed time (X-05).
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
		let running: boolean;
		try {
			running = await getRefreshStatus();
		} catch (err) {
			if (isStaleResponse(err) || stop()) return 'cancelled';
			console.error('Error reading the refresh status:', err);
			return 'unknown';
		}
		if (stop()) return 'cancelled';
		if (!running) return 'done';
		if (Date.now() + intervalMs > deadline) return 'still-running';
		await new Promise((resolve) => setTimeout(resolve, intervalMs));
	}
}
