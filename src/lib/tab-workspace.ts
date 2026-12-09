/**
 * The workspace of this browser tab (X-06, decision 12 as changed 2026-12-08). Each tab keeps
 * its own workspace and sends it with every backend request as `X-Workspace`, so switching in
 * one tab no longer changes what another open tab reads or writes. The backend's default
 * workspace (the one `POST /ws/switch` last selected) is what a request without the header
 * uses: a new tab starts there.
 *
 * The page holds the workspace in memory. Only to survive a reload of the tab is it put in the
 * tab's `sessionStorage` (`sindit_tab_workspace`, the workspace URI) when the page is left
 * (`pagehide`), and taken out again when the page loads: a tab the browser opens with a copy of
 * this tab's session storage while this page is open (a duplicated tab, a window opened by a
 * script) finds none and starts at the default. A sign-in and a sign-out forget it.
 */

const KEY = 'sindit_tab_workspace';

/** The request header that names the request's workspace (backend B5.5). */
export const WORKSPACE_HEADER = 'X-Workspace';

/** The longest `X-Workspace` value the proxy forwards. */
export const WORKSPACE_HEADER_MAX = 2048;

let current: string | null = null;
let loaded = false;

const inBrowser = () => typeof window !== 'undefined';

function storage(): Storage | null {
	try {
		return typeof sessionStorage === 'undefined' ? null : sessionStorage;
	} catch {
		return null; // access itself can throw when storage is disabled
	}
}

// Puts the workspace where the reloaded page finds it
function save() {
	try {
		if (current) storage()?.setItem(KEY, current);
		else storage()?.removeItem(KEY);
	} catch {
		// Full or disabled: the reloaded tab starts at the default
	}
}

// Takes the workspace out of the storage, so a copy of it made while the page is open has none
function takeStored() {
	try {
		storage()?.removeItem(KEY);
	} catch {
		// Disabled: nothing stored
	}
}

// Back from the browser's page cache: the page goes on with what it holds in memory
function onPageShow(event: Event) {
	if ((event as PageTransitionEvent).persisted) takeStored();
}

// On first use in the page: the workspace the tab had before a reload
function load() {
	if (loaded || !inBrowser()) return;
	loaded = true;
	try {
		const stored = storage()?.getItem(KEY) || null;
		// A value that can't be sent (e.g. stored by an earlier version): the default instead
		current = stored && fitsHeader(stored) ? stored : null;
	} catch {
		current = null;
	}
	takeStored();
	window.addEventListener('pagehide', save);
	window.addEventListener('pageshow', onPageShow);
}

/** The URI of this tab's workspace; null until the tab has one (it uses the default). */
export function tabWorkspaceUri(): string | null {
	load();
	return current;
}

/**
 * Makes `uri` this tab's workspace. False, and the tab keeps none (it uses the default), for a
 * URI that is empty or too long to send in the header.
 */
export function setTabWorkspace(uri: string): boolean {
	load();
	if (!inBrowser()) return false;
	if (!fitsHeader(uri)) {
		current = null;
		return false;
	}
	current = uri;
	return true;
}

/** Forgets this tab's workspace: its requests use the default again. */
export function clearTabWorkspace(): void {
	load();
	current = null;
}

/**
 * The `X-Workspace` value for a workspace URI: as it is if it is printable ASCII, otherwise
 * percent-encoded as UTF-8 (`encodeURIComponent`), as the backend reads it; browsers can't send
 * other characters in a header.
 */
export function workspaceHeaderValue(uri: string): string {
	return /^[\x20-\x7e]*$/.test(uri) ? uri : encodeURIComponent(uri);
}

/** Whether a workspace URI can be sent in the header (not empty, not too long). */
export function fitsHeader(uri: string): boolean {
	const value = workspaceHeaderValue(uri).trim();
	return value.length > 0 && value.length <= WORKSPACE_HEADER_MAX;
}

/** For tests: forgets what the page holds, as a newly loaded page. */
export function resetTabWorkspaceForTests(): void {
	if (loaded && inBrowser()) {
		window.removeEventListener('pagehide', save);
		window.removeEventListener('pageshow', onPageShow);
	}
	loaded = false;
	current = null;
}
