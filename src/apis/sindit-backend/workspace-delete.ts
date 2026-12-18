import { ApiError } from '$lib/errors';

// Deleting a workspace (F17.4, backend B10.1, `DELETE /ws/workspace`): the backend's fixed texts
// and the error for a backend without the route. Apart from workspace.ts, whose exports are all
// API calls.

/** The backend's 404 when the body names none of the account's workspaces (backend B10.1). */
export const WORKSPACE_NOT_FOUND = "The body does not name one of this account's workspaces";

/** What a delete says when the backend has no `DELETE /ws/workspace` (before backend 2.5.0). */
export const DELETE_UNSUPPORTED_MESSAGE = "The backend doesn't support deleting workspaces yet.";

/** A backend without `DELETE /ws/workspace` answered: nothing was deleted. */
export class WorkspaceDeleteUnsupportedError extends ApiError {
	constructor(status: number, endpoint?: string) {
		super(DELETE_UNSUPPORTED_MESSAGE, status, endpoint);
	}
}

/**
 * The backend's texts for a delete that stopped because the knowledge graph could not be reached
 * (503, 504; backend errors.py): the workspace stays listed with its connections stopped, and
 * deleting it again finishes it.
 */
const GRAPH_UNREACHABLE: ReadonlySet<string> = new Set([
	'The knowledge graph is not available',
	'The knowledge graph did not answer in time'
]);

/** Whether a failed delete stopped part way, as the backend says (see GRAPH_UNREACHABLE). */
export function isPartialDelete(err: unknown): boolean {
	return (
		err instanceof ApiError &&
		(err.statusCode === 503 || err.statusCode === 504) &&
		GRAPH_UNREACHABLE.has(err.message)
	);
}
