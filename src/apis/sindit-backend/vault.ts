import { authenticatedFetch } from '$lib/api-client';
import { readFailed, requestFailed } from '$apis/sindit-backend/failure';

const API_BASE_URL = '/api/proxy';
const API_BASE_ENDPOINT = `${API_BASE_URL}?endpoint=vault`;

export async function listSecretPaths(): Promise<{ secret_paths: string[] }> {
	const url = `${API_BASE_ENDPOINT}/path`;
	const response = await authenticatedFetch(url);
	if (!response.ok) {
		throw await readFailed(response, url);
	}
	return response.json();
}

export async function storeSecret(
	secretPath: string,
	secretValue: string
): Promise<{ result: boolean }> {
	// Secret goes in the body, never the URL: URLs are written to access logs.
	const url = `${API_BASE_ENDPOINT}/secret`;
	const response = await authenticatedFetch(url, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ secret_path: secretPath, secret_value: secretValue })
	});
	if (!response.ok) {
		throw await requestFailed(response, url);
	}
	return response.json();
}

/**
 * Deletes the secret at `secretPath` from the caller's own vault (backend B6.13). The backend
 * answers 404 when none is stored there, 400 for a path it doesn't accept and 503 when the vault
 * can't be reached; each fails with the backend's reason.
 */
export async function deleteSecret(secretPath: string): Promise<{ result: boolean }> {
	// The path goes in the body, never the URL, as for storeSecret (the backend ignores a query)
	const url = `${API_BASE_ENDPOINT}/secret`;
	const response = await authenticatedFetch(url, {
		method: 'DELETE',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ secret_path: secretPath })
	});
	if (!response.ok) {
		throw await requestFailed(response, url);
	}
	return response.json();
}
