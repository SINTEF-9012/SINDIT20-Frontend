/**
 * Svelte action: focuses the element when it is mounted, as the `autofocus` attribute did
 * (Svelte focuses an `autofocus` element on mount too), without the a11y-autofocus warning.
 * Used for the first field of a form the user has just opened; `enabled = false` leaves the
 * focus where it is (e.g. a field that appears because the user changed another one).
 */
export function focusOnMount(node: HTMLElement, enabled: boolean = true) {
	if (enabled) node.focus();
}

/**
 * Svelte action for a dialog: when the dialog goes away, the focus goes back to the element
 * that had it when the dialog opened (e.g. the button that opened it), if that is still shown.
 * Put it before any action that moves the focus into the dialog.
 */
export function returnFocusOnDestroy(_node: HTMLElement) {
	const previous = document.activeElement;
	return {
		destroy() {
			if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
		}
	};
}
