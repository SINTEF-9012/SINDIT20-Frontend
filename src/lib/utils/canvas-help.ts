/** `localStorage` key set once the canvas help has been shown in this browser (one for all users). */
export const CANVAS_HELP_SEEN_KEY = 'sindit_canvas_help_seen';

/** How long the help shown on the first canvas visit stays open by itself. */
export const CANVAS_HELP_AUTO_CLOSE_MS = 10_000;

/**
 * True on the browser's first canvas visit, and marks the help seen so later visits start with
 * it closed. Storage that can't be read or written counts as seen (the help starts closed rather
 * than opening on every visit).
 */
export function firstCanvasHelpVisit(): boolean {
	try {
		if (localStorage.getItem(CANVAS_HELP_SEEN_KEY) !== null) return false;
		localStorage.setItem(CANVAS_HELP_SEEN_KEY, '1');
		return true;
	} catch {
		return false;
	}
}
