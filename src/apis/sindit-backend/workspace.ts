import { authenticatedFetch } from '$lib/api-client';
import { readFailed, requestFailed } from '$apis/sindit-backend/failure';
import { workspaceExistsError } from '$apis/sindit-backend/create-only';
import {
	WORKSPACE_NOT_FOUND,
	WorkspaceDeleteUnsupportedError
} from '$apis/sindit-backend/workspace-delete';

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

/** The account's current workspace after a delete, as the backend answers it. */
export type DeletedWorkspaceAnswer = { name?: unknown; uri?: unknown; is_default?: unknown };

/**
 * Deletes one of the account's workspaces (backend B10.1): its connections, AI models and
 * dataspaces stop, its offers are withdrawn and its graph is removed; vault secrets are kept.
 * The workspace (its name, or URI) goes in the JSON body, never in the URL. Answers the
 * account's current workspace afterwards (DefaultWorkspace if the deleted one was current).
 * Failures are ApiErrors with the backend's reason: 404 (none of the account's), 409
 * (DefaultWorkspace, a shared graph, a refresh running), 503/504 (the graph could not be
 * reached; deleting again finishes it). A backend without the route (a 404 without that
 * reason, or 405) throws WorkspaceDeleteUnsupportedError.
 *
 * @param duringSwitch - Sent as a workspace switch's own request (the tab's own workspace is
 *   deleted): while the switch runs, and without `X-Workspace`
 */
export async function deleteWorkspace(
	workspace: string,
	options: { duringSwitch?: boolean } = {}
): Promise<DeletedWorkspaceAnswer> {
	const url = `${API_BASE_ENDPOINT}/workspace`;
	const response = await authenticatedFetch(
		url,
		{
			method: 'DELETE',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ workspace })
		},
		options.duringSwitch ?? false
	);
	if (!response.ok) {
		const failed = await requestFailed(response, url);
		const missingRoute =
			response.status === 405 ||
			(response.status === 404 && failed.message !== WORKSPACE_NOT_FOUND);
		if (missingRoute) throw new WorkspaceDeleteUnsupportedError(response.status, url);
		throw failed;
	}
	return response.json();
}
