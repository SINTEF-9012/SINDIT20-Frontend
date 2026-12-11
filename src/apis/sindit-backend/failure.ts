import { ApiError, PROXY_FAILURE_MESSAGES } from '$lib/errors';

// Why a write or read failed, in words a form or page can show (F8.3, F9.1). The backend answers
// a failure with `{"detail": "<fixed text>"}`, or with FastAPI's 422 list `{"detail": [{"loc":
// [...], "msg": "..."}, ...]}` (BE-32); the proxy answers its own failures with `{"error":
// "<fixed text>"}`, one of PROXY_FAILURE_MESSAGES (any other `error` may come from elsewhere and
// is not shown). Anything else is told by its status. The request's URL is never part of the
// message.

/** The status for a message: the code, and the reason phrase when there is one. */
export function statusOf(response: Response): string {
	return `${response.status} ${response.statusText}`.trim();
}

const PROXY_MESSAGES: ReadonlySet<string> = new Set(Object.values(PROXY_FAILURE_MESSAGES));

// At most this many fields of a 422 list are named; the rest are counted
const MAX_FIELDS = 5;
// The part of a 422 field's location that says where the request carried it
const REQUEST_PARTS = new Set(['body', 'query', 'path', 'header', 'cookie']);

function fieldMessage(item: unknown): string | undefined {
	if (!item || typeof item !== 'object') return undefined;
	const { loc, msg } = item as { loc?: unknown; msg?: unknown };
	if (typeof msg !== 'string' || !msg.trim()) return undefined;
	const path = Array.isArray(loc)
		? loc.filter((part, i) => !(i === 0 && REQUEST_PARTS.has(String(part)))).map(String)
		: [];
	return path.length > 0 ? `${path.join('.')}: ${msg.trim()}` : msg.trim();
}

/**
 * The reason an error answer's body gives: the backend's `detail` when it is text, the fields'
 * messages of a 422 list, or the proxy's own `error` message; undefined when it gives none.
 */
export function answerReason(body: unknown): string | undefined {
	if (!body || typeof body !== 'object') return undefined;
	const { detail, error } = body as { detail?: unknown; error?: unknown };
	if (typeof detail === 'string' && detail.trim()) return detail.trim();
	if (Array.isArray(detail)) {
		const fields = detail.map(fieldMessage).filter((m): m is string => m !== undefined);
		if (fields.length === 0) return undefined;
		const more = fields.length - MAX_FIELDS;
		const shown = fields.slice(0, MAX_FIELDS).join('; ');
		return more > 0 ? `${shown}; and ${more} more` : shown;
	}
	if (typeof error === 'string' && PROXY_MESSAGES.has(error)) return error;
	return undefined;
}

/**
 * The error for a failed write: an ApiError whose message is the answer's reason, else its
 * status. Reads a copy of the body, so the caller may still read it.
 */
export async function requestFailed(response: Response, endpoint: string): Promise<ApiError> {
	let body: unknown;
	try {
		body = await response.clone().json();
	} catch {
		body = undefined;
	}
	const message = answerReason(body) ?? `The request failed (${statusOf(response)})`;
	return new ApiError(message, response.status, endpoint);
}

/** What a failed read says for a 503: the backend or a service it needs is down for now (F9.1). */
export const SERVICE_UNAVAILABLE_MESSAGE = 'The service is unavailable. Please try again later.';

/**
 * The error for a failed read (F9.1): on a 503, that the service is unavailable (the proxy's
 * own 503 keeps its message), else as `requestFailed` says. A 401 never gets here: the API
 * client signs out on it.
 */
export async function readFailed(response: Response, endpoint: string): Promise<ApiError> {
	if (response.status !== 503) return requestFailed(response, endpoint);
	let body: unknown;
	try {
		body = await response.clone().json();
	} catch {
		body = undefined;
	}
	const proxyError = (body as { error?: unknown } | undefined)?.error;
	const message =
		typeof proxyError === 'string' && PROXY_MESSAGES.has(proxyError)
			? proxyError
			: SERVICE_UNAVAILABLE_MESSAGE;
	return new ApiError(message, 503, endpoint);
}
