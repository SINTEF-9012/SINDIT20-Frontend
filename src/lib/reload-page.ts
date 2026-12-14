/** Reloads the page, e.g. when the browser's sign-in changed under it (a module of its own, so
 * tests can replace it). */
export function reloadPage(): void {
	window.location.reload();
}

/** Loads `path` as a new page (a full load, not client-side navigation). */
export function loadPage(path: string): void {
	window.location.assign(path);
}
