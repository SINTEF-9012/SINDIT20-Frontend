// The canvas page's panels in narrow windows (F18.12). The tools (280 px, 60 px collapsed) and
// the Data Inspector (380 px) sit beside the canvas; in a narrow window they left it no room,
// and its toolbar with it. A panel is open by default only where the canvas keeps at least
// MIN_CANVAS_WIDTH beside it.

export const TOOLBOX_WIDTH = 280;
export const INSPECTOR_WIDTH = 380;
/** The narrowest canvas a panel may leave by default; at 1000 px with both panels it has 340 px. */
export const MIN_CANVAS_WIDTH = 320;

/** Which panels fit beside the canvas in a window `width` wide (0: not measured, all fit). */
export function panelsThatFit(width: number): { toolbox: boolean; inspector: boolean } {
	if (!(width > 0)) return { toolbox: true, inspector: true };
	return {
		toolbox: width - TOOLBOX_WIDTH >= MIN_CANVAS_WIDTH,
		inspector: width - TOOLBOX_WIDTH - INSPECTOR_WIDTH >= MIN_CANVAS_WIDTH
	};
}
