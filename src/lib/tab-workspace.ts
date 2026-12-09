/**
 * The workspace of this browser tab (X-06, decision 12 as changed 2026-12-08). Each tab keeps
 * its own workspace and sends it with every backend request as `X-Workspace`, so switching in
 * one tab no longer changes what another open tab reads or writes. The backend's default
 * workspace (the one `POST /ws/switch` last selected) is what a request without the header
 * uses: a new tab starts there.
 *
 * Kept in the tab's `sessionStorage` (`sindit_tab_workspace`: the workspace URI as the backend
 * gives it), so it survives a reload of the tab; a sign-in and a sign-out forget it. If the
 * storage can't be used, it is kept in memory until the page is reloaded.
 */

const KEY = 'sindit_tab_workspace';

/** The request header that names the request's workspace (backend B5.5). */
export const WORKSPACE_HEADER = 'X-Workspace';

// Used only when `sessionStorage` can't be read or written
let inMemory: string | null = null;

function storage(): Storage | null {
	try {
		return typeof sessionStorage === 'undefined' ? null : sessionStorage;
	} catch {
		return null; // access itself can throw when storage is disabled
	}
}

/** The URI of this tab's workspace; null until the tab has one (it uses the default). */
export function tabWorkspaceUri(): string | null {
	const store = storage();
	if (!store) return inMemory;
	try {
		return store.getItem(KEY) || null;
	} catch {
		return inMemory;
	}
}

/** Makes `uri` this tab's workspace (an empty one forgets it). */
export function setTabWorkspace(uri: string): void {
	if (!uri) {
		clearTabWorkspace();
		return;
	}
	inMemory = uri;
	try {
		storage()?.setItem(KEY, uri);
	} catch {
		// Full or disabled: kept in memory
	}
}

/** Forgets this tab's workspace: its requests use the default again. */
export function clearTabWorkspace(): void {
	inMemory = null;
	try {
		storage()?.removeItem(KEY);
	} catch {
		// Disabled: nothing stored
	}
}

/**
 * The `X-Workspace` value for a workspace URI: as it is if it is printable ASCII, otherwise
 * percent-encoded as UTF-8 (`encodeURIComponent`), as the backend reads it; browsers can't send
 * other characters in a header.
 */
export function workspaceHeaderValue(uri: string): string {
	return /^[\x20-\x7e]*$/.test(uri) ? uri : encodeURIComponent(uri);
}
