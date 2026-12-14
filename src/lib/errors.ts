/**
 * Custom error classes for the SINDIT frontend application.
 * These provide better error handling and type safety throughout the app.
 */

/**
 * Base error class for all SINDIT errors
 */
export class SinditError extends Error {
	constructor(
		message: string,
		public readonly code?: string,
		public readonly details?: unknown
	) {
		super(message);
		this.name = this.constructor.name;
		Object.setPrototypeOf(this, new.target.prototype);
	}
}

/**
 * Error thrown when API requests fail
 */
export class ApiError extends SinditError {
	constructor(
		message: string,
		public readonly statusCode?: number,
		public readonly endpoint?: string,
		details?: unknown
	) {
		super(message, 'API_ERROR', details);
	}
}

/**
 * Error thrown when authentication fails
 */
export class AuthError extends SinditError {
	constructor(message: string, details?: unknown) {
		super(message, 'AUTH_ERROR', details);
	}
}

/**
 * Error thrown when data validation fails
 */
export class ValidationError extends SinditError {
	constructor(
		message: string,
		public readonly field?: string,
		details?: unknown
	) {
		super(message, 'VALIDATION_ERROR', details);
	}
}

/**
 * Error thrown when required configuration is missing
 */
export class ConfigError extends SinditError {
	constructor(
		message: string,
		public readonly configKey?: string
	) {
		super(message, 'CONFIG_ERROR', { configKey });
	}
}

/** The message of a request that got no answer (the browser's own text stays in `details`). */
export const NETWORK_FAILURE_MESSAGE =
	'The server could not be reached. Check the network connection and try again.';

/**
 * Error thrown when a network request fails
 */
export class NetworkError extends SinditError {
	constructor(message: string, details?: unknown) {
		super(message, 'NETWORK_ERROR', details);
	}
}

/**
 * Thrown instead of an answer that arrived after the session scope it was requested in
 * ended (sign-out, workspace switch): the caller writes, shows and sends nothing more.
 */
export class StaleResponseError extends SinditError {
	constructor(url: string) {
		super('The answer belongs to an earlier session or workspace', 'STALE_RESPONSE', { url });
	}
}

/**
 * Header of the proxy's answer to a request whose sign-in ended while the proxy renewed its
 * token (FE-11): the page drops the answer and does not sign out, since the browser may
 * already hold a newer sign-in (also when another tab made it).
 */
export const SIGN_IN_ENDED_HEADER = 'x-sindit-sign-in-ended';

/**
 * Header of the proxy's 503 to a request it did not send because it first had to renew the
 * sign-in's tokens to learn whose request it is (X-03): the answer carries the new token
 * cookies. The request has failed and is not sent again (decision 24): the user retries it.
 */
export const TOKENS_RENEWED_HEADER = 'x-sindit-tokens-renewed';

/**
 * Header the proxy adds to the backend's 403 for a request that named its workspace
 * (`X-Workspace`): that workspace is not one of the account's (deleted, or another account
 * signed in meanwhile), and the tab falls back to the default workspace (X-06).
 */
export const WORKSPACE_REFUSED_HEADER = 'x-sindit-workspace-refused';

/**
 * Header of a page request naming the proxy sign-in the tab's profile belongs to (the login
 * answer's `signIn`); the proxy forwards a write (any method but GET) or a vault read only if it
 * is the sign-in of the request's own session cookie (vault writes F10.2b, the others F11.1).
 * Never in a URL or a log.
 */
export const SIGN_IN_HEADER = 'x-sindit-sign-in';

/**
 * Header of the proxy's 409 to a write or vault read whose `SIGN_IN_HEADER` is missing or names
 * another sign-in than the browser's session cookie (another tab signed in since): nothing was
 * sent.
 */
export const SIGN_IN_CHANGED_HEADER = 'x-sindit-sign-in-changed';

/** What a page says for a request not sent because the browser's sign-in is not the tab's. */
export const SIGN_IN_CHANGED_MESSAGE =
	"This tab's sign-in could not be confirmed (another tab may have signed in). Reload the page and try again.";

/**
 * Thrown for a write or vault read the proxy refused because the browser's sign-in is not the
 * tab's (F10.2b, F11.1): nothing was sent.
 */
export class SignInChangedError extends SinditError {
	constructor(url: string) {
		super(SIGN_IN_CHANGED_MESSAGE, 'SIGN_IN_CHANGED', { url });
	}
}

/**
 * The proxy's own answers to a request it could not complete (`{"error": <message>}`), shared
 * with the pages: a failed write shows one of these as its reason, but no other `error` text, as
 * the proxy passes the backend's answers on as they are (F8.3).
 */
export const PROXY_FAILURE_MESSAGES = {
	timeout: 'The backend did not respond in time. Please try again.',
	unreachable: 'The backend is not reachable. Please try again.',
	invalid: 'The backend sent an invalid response. Please try again.',
	error: 'The backend could not complete the request. Please try again.',
	unavailable: 'The sign-in service is not available. Please try again later.',
	switchInProgress: 'A workspace switch is in progress. Reload the page and try again.',
	bodyNotReceived: 'The request did not arrive completely. Please try again.'
} as const;

/** The message for a request the proxy did not send, renewing the tokens only. */
export const SESSION_RENEWED_MESSAGE = 'Session renewed, please try again.';

/**
 * Thrown for a request the proxy did not send because it renewed the sign-in's tokens only
 * (TOKENS_RENEWED_HEADER): a plain failure of that request, nothing is sent again.
 */
export class SessionRenewedError extends SinditError {
	constructor(url: string) {
		super(SESSION_RENEWED_MESSAGE, 'SESSION_RENEWED', { url });
	}
}

/** Whether `error` is an answer dropped because its session scope ended. */
export function isStaleResponse(error: unknown): error is StaleResponseError {
	return error instanceof StaleResponseError;
}

/**
 * Thrown instead of sending a write while a workspace switch runs: the backend may already be
 * in the new workspace, so a write meant for the previous one could change the new one.
 */
export class WorkspaceSwitchRunningError extends SinditError {
	constructor(url: string) {
		super(
			'A workspace switch is running or unconfirmed: try again when the active workspace is known',
			'SWITCH_RUNNING',
			{
				url
			}
		);
	}
}

/**
 * A refresh of the user's connections and properties in this workspace is running already: the
 * backend answers another one with 409 (X-05). Not a failure: the page says so and the user can
 * start it again when the running one has ended.
 */
export class RefreshRunningError extends SinditError {
	constructor(url: string) {
		super('A refresh is already running', 'REFRESH_RUNNING', { url });
	}
}

/** What a failure message says when the error's own text is not for the user. */
export const UNEXPECTED_ERROR_MESSAGE = 'An unexpected error occurred.';

/**
 * Why something failed, for a failure message (F8.3): the message of this app's errors (an API
 * client's says the backend's reason or the status) and of plain `Error`s (the forms' own
 * checks); never the text of a runtime error (a TypeError or SyntaxError quotes the code).
 */
export function failureText(error: unknown): string {
	const ownText =
		error instanceof SinditError ||
		(error instanceof Error && Object.getPrototypeOf(error) === Error.prototype);
	if (ownText && (error as Error).message.trim()) return (error as Error).message;
	return UNEXPECTED_ERROR_MESSAGE;
}

/**
 * Why a load failed, for a page or panel (F9.1): the message of a failed request (an API
 * client's says the backend's reason, that it is unavailable, or the status; or that the server
 * could not be reached, the session was renewed, or the tab's sign-in is no longer the browser's);
 * anything else, such as a configuration or
 * processing error, has a fixed message.
 */
export function loadFailureText(error: unknown): string {
	const fromRequest =
		error instanceof ApiError ||
		error instanceof NetworkError ||
		error instanceof SessionRenewedError ||
		error instanceof SignInChangedError ||
		error instanceof AuthError;
	if (fromRequest && error.message.trim()) return error.message;
	return UNEXPECTED_ERROR_MESSAGE;
}

/**
 * Why a suggestion list (data types, units, vault paths) could not be loaded, for a quiet hint
 * under its field (F10.1), as `loadFailureText` says; null when nothing is to be said: the
 * answer belongs to an ended session or workspace, or a 401 signs out.
 */
export function lookupFailureText(error: unknown): string | null {
	if (isStaleResponse(error) || error instanceof AuthError) return null;
	return loadFailureText(error);
}
