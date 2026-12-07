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
 * Svelte action for a dialog: when the dialog goes away, the focus goes back to `opener` (the
 * element that opened it), if that is still shown. Without one it goes back to the element that
 * had the focus when the dialog opened (some browsers don't focus a clicked button, so pass the
 * opener where there is one). Put it before any action that moves the focus into the dialog.
 */
export function returnFocusOnDestroy(_node: HTMLElement, opener: HTMLElement | null = null) {
	let target = opener ?? document.activeElement;
	return {
		update(next: HTMLElement | null) {
			if (next) target = next;
		},
		destroy() {
			if (target instanceof HTMLElement && target.isConnected) target.focus();
		}
	};
}
