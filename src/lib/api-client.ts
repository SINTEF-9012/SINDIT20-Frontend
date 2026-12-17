import { browser } from '$app/environment';
import { goto } from '$app/navigation';
import { get } from 'svelte/store';
import {
	AuthError,
	NETWORK_FAILURE_MESSAGE,
	NetworkError,
	SessionRenewedError,
	SIGN_IN_CHANGED_HEADER,
	SIGN_IN_ENDED_HEADER,
	SIGN_IN_HEADER,
	SignInChangedError,
	StaleResponseError,
	TOKENS_RENEWED_HEADER,
	WORKSPACE_REFUSED_HEADER,
	WorkspaceSwitchRunningError
} from '$lib/errors';
import { tabWorkspaceUri, WORKSPACE_HEADER, workspaceHeaderValue } from '$lib/tab-workspace';
import { tabSignIn } from '$lib/tab-sign-in';
import {
	currentLogin,
	currentScope,
	isCurrentLogin,
	isCurrentScope,
	isTabLeaving,
	workspaceSwitching,
	workspaceUnconfirmed,
	writeStarted
} from '$lib/session-state';

// The request options with header `name` set to `value`; with `keep`, a value the caller set
// stays
function withHeader(
	options: RequestInit | undefined,
	name: string,
	value: string,
	keep = false
): RequestInit {
	const headers = options?.headers;
	if (headers instanceof Headers || Array.isArray(headers)) {
		const all = new Headers(headers);
		if (!keep || !all.has(name)) all.set(name, value);
		return { ...options, headers: all };
	}
	const lower = name.toLowerCase();
	if (keep && Object.keys(headers ?? {}).some((key) => key.toLowerCase() === lower)) {
		return { ...options };
	}
	return { ...options, headers: { ...headers, [name]: value } };
}

// The request options with the tab's workspace in the `X-Workspace` header
const withWorkspace = (options: RequestInit | undefined, uri: string) =>
	withHeader(options, WORKSPACE_HEADER, workspaceHeaderValue(uri));

/**
 * Authenticated fetch wrapper that handles 401 responses globally.
 * Automatically clears auth state and redirects to home on authentication failures.
 *
 * Every request names the proxy sign-in of the tab's profile (`x-sindit-sign-in`, unless the
 * caller names one), so the proxy forwards writes and vault reads only within the tab's own
 * sign-in (F10.2b, F11.1; `$lib/tab-sign-in`).
 *
 * Every request names the tab's workspace in the `X-Workspace` header, once the tab has one
 * (`$lib/tab-workspace`, X-06); until then the backend uses the default workspace. A 403 the
 * proxy marks as a refusal of that workspace (deleted, or another account signed in) makes the
 * tab fall back to the default (`sindit:workspace-refused`, handled by the root layout).
 *
 * @param url - The URL to fetch
 * @param options - Fetch options
 * @param duringSwitch - The workspace switch itself: sent while a switch runs, and without
 *   `X-Workspace` (it names its workspace in the query and reads none, so a tab workspace that
 *   is gone must not refuse it)
 * @returns Response object
 * @throws {AuthError} When authentication fails (401)
 * @throws {NetworkError} When network request fails
 * @throws {SessionRenewedError} When the proxy did not send the request but only renewed
 *   the sign-in's tokens: the request failed and is not sent again; the user retries it
 * @throws {StaleResponseError} When the answer arrives after the session scope it was
 *   requested in ended (sign-out, workspace switch, the tab's first workspace): the caller
 *   must not use it (FE-05, X-06); also, without sending it, for a request made while the page
 *   is being loaded again for another tab's sign-in or sign-out (F16.1)
 * @throws {SignInChangedError} When the proxy refused a write or a vault read because the
 *   browser's sign-in is not the tab's (another tab signed in or out): nothing was sent, and it
 *   is not sent again (F11.1)
 * @throws {WorkspaceSwitchRunningError} For a write (not GET or HEAD) while a workspace
 *   switch runs, or after one whose outcome is unknown until the active workspace is known
 *   again: the backend may already be in another workspace (FE-05)
 */
export async function authenticatedFetch(
	url: string,
	options?: RequestInit,
	duringSwitch = false
): Promise<Response> {
	// The page is going away: the reload would cut the request off (F16.1)
	if (isTabLeaving()) throw new StaleResponseError(url);
	const method = (options?.method ?? 'GET').toUpperCase();
	const isWrite = method !== 'GET' && method !== 'HEAD';
	if (isWrite && !duringSwitch && (get(workspaceSwitching) || get(workspaceUnconfirmed))) {
		throw new WorkspaceSwitchRunningError(url);
	}
	const scope = currentScope();
	const login = currentLogin();
	const workspace = duringSwitch ? null : tabWorkspaceUri();
	const signIn = tabSignIn();
	const named = signIn ? withHeader(options, SIGN_IN_HEADER, signIn, true) : options;
	try {
		// A switch waits until the writes sent before it are answered
		const finished = isWrite && !duringSwitch ? writeStarted() : () => {};
		let response: Response;
		try {
			response = await fetch(url, workspace ? withWorkspace(named, workspace) : named);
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
			// Clear authentication state. Not from a signed-out tab (it named no sign-in): the
			// browser's profile, pins and session may be another tab's new sign-in by now, which a
			// sign-out here would remove and end; the tab only goes to the start page (F11.8)
			if (browser && signIn) {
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

		// The backend refused the tab's workspace: the tab falls back to the default workspace,
		// which starts a new scope (the layout handles the event at once), so the answer is
		// dropped like any other of the earlier workspace. Not for an answer that arrives after
		// the tab left that scope or workspace (e.g. while a switch waits for the writes sent
		// before it): it says nothing about the workspace the tab has now
		if (
			response.status === 403 &&
			workspace &&
			response.headers.get(WORKSPACE_REFUSED_HEADER) === 'true' &&
			browser &&
			isCurrentScope(scope) &&
			isCurrentLogin(login) &&
			tabWorkspaceUri() === workspace
		) {
			window.dispatchEvent(
				new CustomEvent('sindit:workspace-refused', { detail: { uri: workspace } })
			);
		}

		// Signed out or switched workspace meanwhile (or the tab got its first workspace): the
		// answer belongs to the earlier one
		if (!isCurrentScope(scope)) {
			throw new StaleResponseError(url);
		}
		// The proxy only renewed the sign-in's tokens (it could not tell whose request this is,
		// e.g. after it restarted): the request was not sent and is not sent again, as the
		// workspace or account may have changed meanwhile (decision 24)
		if (response.headers.get(TOKENS_RENEWED_HEADER) === 'true') {
			throw new SessionRenewedError(url);
		}
		// The proxy refused it: the browser's session is another sign-in than the tab's, so it
		// would have reached another account (or none). Not sent again: the page says so, and the
		// tab reloads for the browser's sign-in (F10.5)
		if (response.status === 409 && response.headers.get(SIGN_IN_CHANGED_HEADER) === 'true') {
			throw new SignInChangedError(url);
		}

		return response;
	} catch (error) {
		// Re-throw AuthError, StaleResponseError, SessionRenewedError and SignInChangedError as-is
		if (
			error instanceof AuthError ||
			error instanceof StaleResponseError ||
			error instanceof SessionRenewedError ||
			error instanceof SignInChangedError
		) {
			throw error;
		}
		if (!isCurrentScope(scope)) {
			throw new StaleResponseError(url);
		}

		// Wrap network errors
		// A fixed message: the browser's text is a diagnostic, not for a form (F8.3)
		throw new NetworkError(NETWORK_FAILURE_MESSAGE, { url, originalError: error });
	}
}
