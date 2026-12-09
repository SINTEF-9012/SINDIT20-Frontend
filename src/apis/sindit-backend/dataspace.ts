import type { DataspaceManagement } from '$lib/types';
import { authenticatedFetch } from '$lib/api-client';
import { fetchAllPages } from '$lib/pagination';
import { nodeExistsError } from '$apis/sindit-backend/create-only';

const API_BASE_URL = '/api/proxy';
const API_BASE_ENDPOINT = `${API_BASE_URL}?endpoint=dataspace`;

export async function listDataspaces(
	skip: number = 0,
	limit: number = 100
): Promise<DataspaceManagement[]> {
	const url = `${API_BASE_ENDPOINT}&skip=${skip}&limit=${limit}`;
	const response = await authenticatedFetch(url);
	if (!response.ok) {
		throw new Error(`Error performing GET request ${url}`);
	}
	return response.json();
}

export async function getAllDataspaces(): Promise<DataspaceManagement[]> {
	return fetchAllPages<DataspaceManagement>(
		(_depth, skip, limit) => listDataspaces(skip, limit),
		1,
		100
	);
}

/**
 * The backend's create (or update) answer: whether it saved the node, not the node (FE-52);
 * the list holds it as stored, with the values the server sets (e.g. `isActive`).
 */
export type DataspaceSaveResult = { result: boolean };

/**
 * Creates a dataspace; with `overwrite`, saves one stored under the URI (the edit). Without it,
 * a URI the workspace holds is refused: NodeExistsError, nothing saved (X-01).
 */
export async function createDataspaceManagement(
	node: Partial<DataspaceManagement> & { uri?: string },
	overwrite: boolean = false
): Promise<DataspaceSaveResult> {
	const url = `${API_BASE_ENDPOINT}/management${overwrite ? '?overwrite=true' : ''}`;
	const response = await authenticatedFetch(url, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify(node)
	});
	if (!response.ok) {
		throw (
			(await nodeExistsError(response, url)) ??
			// The status too: a proxied answer may have no reason phrase
			new Error(
				`Error performing POST request ${url}: ${`${response.status} ${response.statusText}`.trim()}`
			)
		);
	}
	return response.json();
}

export async function deleteDataspaceManagement(nodeUri: string): Promise<void> {
	const url = `${API_BASE_ENDPOINT}/management?uri=${encodeURIComponent(nodeUri)}`;
	const response = await authenticatedFetch(url, {
		method: 'DELETE',
		headers: { 'Content-Type': 'application/json' }
	});
	if (!response.ok) {
		throw new Error(`Error performing DELETE request ${url}: ${response.statusText}`);
	}
}

/** The backend's test answer: `healthy` false (with a `reason`, when it has one) is a failed test. */
export type DataspaceTestResult = { healthy: boolean; reason?: string };

export async function testDataspaceConnection(nodeUri: string): Promise<DataspaceTestResult> {
	const url = `${API_BASE_ENDPOINT}/test_connection?uri=${encodeURIComponent(nodeUri)}`;
	const response = await authenticatedFetch(url, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' }
	});
	if (!response.ok) {
		throw new Error(`Error performing POST request ${url}: ${response.statusText}`);
	}
	return response.json();
}

/**
 * What a push did (the backend's `/dataspace/sync`): of the `local` nodes listed, `published`
 * were offered again; `removed` offers the connector held but the dataspace no longer lists.
 */
export type DataspacePushResult = {
	local: number;
	remote: number;
	published: number;
	removed: number;
};

export async function syncDataspace(nodeUri: string): Promise<DataspacePushResult> {
	const url = `${API_BASE_ENDPOINT}/sync?uri=${encodeURIComponent(nodeUri)}`;
	const response = await authenticatedFetch(url, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' }
	});
	if (!response.ok) {
		throw new Error(`Error performing POST request ${url}: ${response.statusText}`);
	}
	return response.json();
}

export async function getDataspaceCatalog(nodeUri: string): Promise<unknown[]> {
	const url = `${API_BASE_ENDPOINT}/catalog?uri=${encodeURIComponent(nodeUri)}`;
	const response = await authenticatedFetch(url);
	if (!response.ok) {
		throw new Error(`Error performing GET request ${url}: ${response.statusText}`);
	}
	return response.json();
}

/** The URIs asked for, and those the dataspace connector confirmed removing. */
export type DataspaceUnpublishResult = { requested: string[]; unpublished: string[] };

export async function unpublishFromDataspace(
	dataspaceUri: string,
	nodeUris: string[]
): Promise<DataspaceUnpublishResult> {
	const url = `${API_BASE_ENDPOINT}/publish?uri=${encodeURIComponent(dataspaceUri)}`;
	const response = await authenticatedFetch(url, {
		method: 'DELETE',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ node_uris: nodeUris })
	});
	if (!response.ok) {
		throw new Error(`Error performing DELETE request ${url}: ${response.statusText}`);
	}
	return response.json();
}

/** The URIs asked for, and those the dataspace connector confirmed publishing. */
export type DataspacePublishResult = { requested: string[]; published: string[] };

export async function publishToDataspace(
	dataspaceUri: string,
	nodeUris: string[]
): Promise<DataspacePublishResult> {
	const url = `${API_BASE_ENDPOINT}/publish?uri=${encodeURIComponent(dataspaceUri)}`;
	const response = await authenticatedFetch(url, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ node_uris: nodeUris })
	});
	if (!response.ok) {
		throw new Error(`Error performing POST request ${url}: ${response.statusText}`);
	}
	return response.json();
}
