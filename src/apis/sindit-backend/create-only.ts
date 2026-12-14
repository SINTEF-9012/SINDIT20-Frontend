import { ApiError, SIGN_IN_CHANGED_HEADER } from '$lib/errors';

// Create routes only create (X-01, backend B3.6): a request for a URI the workspace already
// holds is refused with 409 and nothing is saved, unless it sends `overwrite=true`. A new node
// sends none; a save of an existing node through a create route (the dataspace edit) sends it.

/** The backend's advice in its 409 for API clients; a form's user chooses another URI instead. */
const OVERWRITE_ADVICE = /\s*Send overwrite=true to replace it\.?\s*$/;

/** A create route's 409: a node is already stored under the URI; nothing was saved. */
export class NodeExistsError extends ApiError {
	constructor(message: string, endpoint?: string) {
		super(message, 409, endpoint);
	}
}

/**
 * The NodeExistsError of a create route's 409 answer (its `detail` names the URIs), or
 * undefined for any other answer, also for the proxy's own 409s (they carry `error`).
 */
export async function nodeExistsError(
	response: Response,
	endpoint: string
): Promise<NodeExistsError | undefined> {
	if (response.status !== 409) return undefined;
	let detail: unknown;
	try {
		// A copy: the caller reads the body again for any other answer
		detail = (await response.clone().json())?.detail;
	} catch {
		return undefined;
	}
	if (typeof detail !== 'string' || !detail.trim()) return undefined;
	const message = OVERWRITE_ADVICE.test(detail)
		? `${detail.replace(OVERWRITE_ADVICE, '')} Choose another name or URI.`
		: detail;
	return new NodeExistsError(message, endpoint);
}

/** A create-only save's 409 (backend B8.1): a secret is stored at the path and was kept. */
export class SecretExistsError extends ApiError {
	constructor(message: string, endpoint?: string) {
		super(message, 409, endpoint);
	}
}

/**
 * The SecretExistsError of a create-only save's 409 (the backend's `detail`), or undefined for
 * any other answer, also for the proxy's own 409s (they carry `error`) and its sign-in refusal.
 */
export async function secretExistsError(
	response: Response,
	url: string
): Promise<SecretExistsError | undefined> {
	const detail = await createOnlyConflict(response);
	return detail === undefined ? undefined : new SecretExistsError(detail, url);
}

/** A create-only workspace's 409 (backend B8.2): the account has one of that name; none was made. */
export class WorkspaceExistsError extends ApiError {
	constructor(message: string, endpoint?: string) {
		super(message, 409, endpoint);
	}
}

/**
 * The WorkspaceExistsError of a create-only switch's 409 (the backend's `detail`), or undefined
 * for any other answer, also for the proxy's own 409s (they carry `error`) and its sign-in
 * refusal.
 */
export async function workspaceExistsError(
	response: Response,
	url: string
): Promise<WorkspaceExistsError | undefined> {
	const detail = await createOnlyConflict(response);
	return detail === undefined ? undefined : new WorkspaceExistsError(detail, url);
}

/**
 * The backend's text `detail` of a create-only request's 409, or undefined for any other answer:
 * the proxy's own 409s carry `error`, its sign-in refusal its header.
 */
async function createOnlyConflict(response: Response): Promise<string | undefined> {
	if (response.status !== 409 || response.headers.get(SIGN_IN_CHANGED_HEADER) === 'true') {
		return undefined;
	}
	let detail: unknown;
	try {
		// A copy: the body is read again for any other answer
		detail = (await response.clone().json())?.detail;
	} catch {
		return undefined;
	}
	return typeof detail === 'string' && detail.trim() ? detail.trim() : undefined;
}
