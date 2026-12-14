/**
 * The proxy sign-in this tab's profile belongs to (F10.2b): `authenticatedFetch` names it in
 * every request's `x-sindit-sign-in` header, and the proxy refuses a write or a vault read whose
 * id is missing or is not the browser's session (F11.1). The tab's AuthState provides it
 * (`setAuthState`); it is read when a request starts, so it is always the tab's current one.
 */

let read: (() => string | null) | null = null;

/** Makes `source` the tab's sign-in; the returned function undoes it (if still the one). */
export function provideTabSignIn(source: () => string | null): () => void {
	read = source;
	return () => {
		if (read === source) read = null;
	};
}

/** The proxy's id of the tab's sign-in, or null when the tab has none (signed out). */
export function tabSignIn(): string | null {
	return read?.() ?? null;
}
