import { browser } from '$app/environment';
import { goto } from '$app/navigation';
import { get } from 'svelte/store';
import {
	AuthError,
	NetworkError,
	SessionRenewedError,
	SIGN_IN_ENDED_HEADER,
	StaleResponseError,
	TOKENS_RENEWED_HEADER,
	WorkspaceSwitchRunningError
} from '$lib/errors';
import {
	currentLogin,
	currentScope,
	isCurrentLogin,
	isCurrentScope,
	workspaceSwitching,
	workspaceUnconfirmed,
	writeStarted
} from '$lib/session-state';

/**
 * Authenticated fetch wrapper that handles 401 responses globally.
 * Automatically clears auth state and redirects to home on authentication failures.
 *
 * @param url - The URL to fetch
 * @param options - Fetch options
 * @param duringSwitch - Send a write while a workspace switch runs (only the switch itself)
 * @returns Response object
 * @throws {AuthError} When authentication fails (401)
 * @throws {NetworkError} When network request fails
 * @throws {SessionRenewedError} When the proxy did not send the request but only renewed
 *   the sign-in's tokens: the request failed and is not sent again; the user retries it
 * @throws {StaleResponseError} When the answer arrives after the session scope it was
 *   requested in ended (sign-out, workspace switch): the caller must not use it (FE-05)
 * @throws {WorkspaceSwitchRunningError} For a write (not GET or HEAD) while a workspace
 *   switch runs, or after one whose outcome is unknown until the active workspace is known
 *   again: the backend may already be in another workspace (FE-05)
 */
export async function authenticatedFetch(
	url: string,
	options?: RequestInit,
	duringSwitch = false
): Promise<Response> {
	const method = (options?.method ?? 'GET').toUpperCase();
	const isWrite = method !== 'GET' && method !== 'HEAD';
	if (isWrite && !duringSwitch && (get(workspaceSwitching) || get(workspaceUnconfirmed))) {
		throw new WorkspaceSwitchRunningError(url);
	}
	const scope = currentScope();
	const login = currentLogin();
	try {
		// A switch waits until the writes sent before it are answered
		const finished = isWrite && !duringSwitch ? writeStarted() : () => {};
		let response: Response;
		try {
			response = await fetch(url, options);
		} finally {
			finished();
		}

		// A 401 to a request of an earlier sign-in says nothing about the current one: it
		// doesn't sign the current user out (FE-04). Nor does the proxy's answer to a request
		// whose sign-in ended during a token renewal, also when this tab did not see the newer
		// sign-in (it was made in another tab) (FE-11).
		if (response.headers.get(SIGN_IN_ENDED_HEADER) === 'true') {
			throw new StaleResponseError(url);
		}
		if (response.status === 401 && !isCurrentLogin(login)) {
			throw new StaleResponseError(url);
		}

		if (response.status === 401) {
			// Clear authentication state
			if (browser) {
				localStorage.removeItem('sindit_auth_user');
				// Notify the app to force sign-out (e.g. after backend restart)
				window.dispatchEvent(new CustomEvent('sindit:unauthorized'));
			}

			// Redirect to home page
			if (browser) {
				goto('/');
			}

			throw new AuthError('Authentication required. Please sign in.', {
				statusCode: 401,
				url
			});
		}

		// Signed out or switched workspace meanwhile: the answer belongs to the earlier one
		if (!isCurrentScope(scope)) {
			throw new StaleResponseError(url);
		}
		// The proxy only renewed the sign-in's tokens (it could not tell whose request this is,
		// e.g. after it restarted): the request was not sent and is not sent again, as the
		// workspace or account may have changed meanwhile (decision 24)
		if (response.headers.get(TOKENS_RENEWED_HEADER) === 'true') {
			throw new SessionRenewedError(url);
		}

		return response;
	} catch (error) {
		// Re-throw AuthError, StaleResponseError and SessionRenewedError as-is
		if (
			error instanceof AuthError ||
			error instanceof StaleResponseError ||
			error instanceof SessionRenewedError
		) {
			throw error;
		}
		if (!isCurrentScope(scope)) {
			throw new StaleResponseError(url);
		}

		// Wrap network errors
		throw new NetworkError(
			`Network request failed: ${error instanceof Error ? error.message : 'Unknown error'}`,
			{ url, originalError: error }
		);
	}
}
