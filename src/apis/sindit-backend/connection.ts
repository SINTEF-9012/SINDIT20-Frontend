import { authenticatedFetch } from '$lib/api-client';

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
		throw new Error(`Error performing POST request ${url}`);
	}
	return true;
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
		throw new Error(`Error performing POST request ${url}`);
	}
	return true;
}
