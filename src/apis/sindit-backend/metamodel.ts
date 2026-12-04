import type {
	ReturnedDataTypeAllDataTypes,
	ReturnedDataTypeAllUnits,
	ReturnedDataTypeSearchUnits
} from '$lib/types';
import { authenticatedFetch } from '$lib/api-client';

// Metamodel - SINDIT API endpoints, reached through the server-side proxy like
// the other clients (the proxy adds the token; the backend URL may be internal).
const API_BASE_URL = '/api/proxy';
const API_BASE_ENDPOINT = 'metamodel';

// Builds `/api/proxy?endpoint=metamodel/<path>&<params>`. The endpoint carries no
// query string of its own: parameters are separate proxy parameters, encoded once
// here and forwarded to the backend as they are.
function proxyUrl(path: string, params: Record<string, string> = {}): string {
	const query = new URLSearchParams({ endpoint: `${API_BASE_ENDPOINT}/${path}`, ...params });
	return `${API_BASE_URL}?${query.toString()}`;
}

export async function getAllDataTypes(): Promise<ReturnedDataTypeAllDataTypes[]> {
	// Get all data types
	const url = proxyUrl('get_data_type');
	const response = await authenticatedFetch(url);
	if (!response.ok) {
		throw new Error(`Error performing GET request ${url}`);
	}
	return response.json();
}

export async function getAllUnits(): Promise<ReturnedDataTypeAllUnits[]> {
	// Get all units
	const url = proxyUrl('get_all_units');
	const response = await authenticatedFetch(url);
	if (!response.ok) {
		throw new Error(`Error performing GET request ${url}`);
	}
	return response.json();
}

export async function searchUnits(query: string): Promise<ReturnedDataTypeSearchUnits[]> {
	// Search for units
	const url = proxyUrl('search_unit', { search_term: query });
	const response = await authenticatedFetch(url, {
		method: 'GET',
		headers: {
			'Content-Type': 'application/json'
		}
	});
	if (!response.ok) {
		throw new Error(`Error performing GET request ${url} ${response.statusText}`);
	}
	return response.json();
}
