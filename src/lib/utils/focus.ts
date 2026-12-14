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

// Elements Tab can reach (those with a negative tabindex are filtered out after the query)
const TABBABLE =
	'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]';

/**
 * Svelte action for a dialog that can hold the focus itself (`tabindex="-1"`, e.g. after a click
 * on its text): Tab from the dialog goes to its first control and Shift+Tab to its last, so the
 * focus doesn't leave it before Skeleton's `focusTrap` (which only acts on the first and last
 * control) takes over.
 */
export function tabFromDialog(node: HTMLElement) {
	function onKeydown(event: KeyboardEvent) {
		if (event.key !== 'Tab' || event.target !== node) return;
		const controls = Array.from(node.querySelectorAll<HTMLElement>(TABBABLE)).filter(
			(el) => el.tabIndex >= 0
		);
		if (!controls.length) return;
		event.preventDefault();
		(event.shiftKey ? controls[controls.length - 1] : controls[0]).focus();
	}
	node.addEventListener('keydown', onKeydown);
	return {
		destroy() {
			node.removeEventListener('keydown', onKeydown);
		}
	};
}
