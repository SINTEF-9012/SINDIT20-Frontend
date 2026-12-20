// The root layout shows one of the header's two navigation copies per breakpoint (F14.6). When
// the window crosses the breakpoint, the copy that had keyboard focus is hidden; the link with
// the same address in the copy now shown takes the focus over. Focus outside them stays put.

/** Tailwind's `xl`: the wide header from here on, where its one row fits (F18.13). */
export const WIDE_HEADER_QUERY = '(min-width: 1280px)';

/** Below 500 px the narrow copy's links are behind the Menu button (F19.3): the media query of
 * the layout's `max-[499px]:` classes, so the script and the styles switch at the same width. */
export const MENU_HEADER_QUERY = '(max-width: 499px)';

/** Moves the focus from a link of one header nav to the same link in the other. `active`: the
 * element that had the focus, if the browser already blurred it as it hid it (F19.3). */
export function keepHeaderNavFocus(doc: Document, active: Element | null = doc.activeElement) {
	const from = active?.closest('nav[data-header-nav]');
	if (!from || !active || active.tagName !== 'A') return;
	const href = active.getAttribute('href');
	const to = Array.from(doc.querySelectorAll('nav[data-header-nav]')).find((nav) => nav !== from);
	const link = Array.from(to?.querySelectorAll<HTMLAnchorElement>('a[href]') ?? []).find(
		(a) => a.getAttribute('href') === href
	);
	link?.focus();
}
