import { authenticatedFetch } from '$lib/api-client';
import { readFailed, requestFailed } from '$apis/sindit-backend/failure';
import { workspaceExistsError } from '$apis/sindit-backend/create-only';

// Workspaces - SINDIT API endpoints
const API_BASE_URL = '/api/proxy';
const API_BASE_ENDPOINT = `${API_BASE_URL}?endpoint=ws`;

export async function getWorkspace(): Promise<{ workspace_uri: string }> {
	const endpoint = 'get';
	const url = `${API_BASE_ENDPOINT}/${endpoint}`;
	const response = await authenticatedFetch(url);
	if (!response.ok) {
		throw await readFailed(response, url);
	}
	return response.json();
}

export async function listWorkspaces() {
	const endpoint = 'list';
	const url = `${API_BASE_ENDPOINT}/${endpoint}`;
	const response = await authenticatedFetch(url);
	if (!response.ok) {
		throw await readFailed(response, url);
	}
	return response.json();
}

/**
 * Makes the workspace the active one, creating it if the account has none of that name. With
 * `createOnly` (F13.2, backend B8.2) a name in use is not opened: the backend answers 409, thrown
 * as WorkspaceExistsError, and nothing changes. A backend before B8.2 ignores the option and
 * opens it. A 403 (the account refused, e.g. a username collision) is thrown as an ApiError with
 * the backend's reason; nothing was switched.
 */
export async function switchWorkspace(
	workspaceUri: string,
	options: { createOnly?: boolean } = {}
) {
	const endpoint = 'switch';
	const base_url = `${API_BASE_ENDPOINT}/${endpoint}`;
	const url =
		`${base_url}?workspace_name=${encodeURIComponent(workspaceUri)}` +
		(options.createOnly ? '&create_only=true' : '');
	// The switch itself is the one write sent while a switch runs
	const response = await authenticatedFetch(
		url,
		{
			method: 'POST',
			headers: {
				'Content-Type': 'application/json'
			}
		},
		true
	);
	if (!response.ok) {
		if (options.createOnly) {
			const exists = await workspaceExistsError(response, url);
			if (exists) throw exists;
		}
		throw await requestFailed(response, url);
	}
	return response.json();
}
