/**
 * Svelte action: focuses the element when it is mounted, as the `autofocus` attribute did
 * (Svelte focuses an `autofocus` element on mount too), without the a11y-autofocus warning.
 * Used for the first field of a form the user has just opened.
 */
export function focusOnMount(node: HTMLElement) {
	node.focus();
}
