/** Reloads the page, e.g. when the browser's sign-in changed under it (a module of its own, so
 * tests can replace it). */
export function reloadPage(): void {
	window.location.reload();
}
