// The canvas page's panels in narrow windows (F18.12). The tools (280 px, 60 px collapsed) and
// the Data Inspector (380 px) sit beside the canvas; in a narrow window they left it no room,
// and its toolbar with it. A panel is open by default only where the canvas keeps at least
// MIN_CANVAS_WIDTH beside it.

export const TOOLBOX_WIDTH = 280;
export const TOOLBOX_COLLAPSED_WIDTH = 60;
export const INSPECTOR_WIDTH = 380;
/** Edit Node's width beside the canvas (`.right-panel` in RightPanel.svelte). */
export const NODE_EDITOR_WIDTH = 340;
/** The narrowest canvas a panel may leave by default; at 1000 px with both panels it has 340 px. */
export const MIN_CANVAS_WIDTH = 320;

/** The room the canvas keeps beside panels the user opens, and the least a right-hand panel gets. */
export const CANVAS_KEEPS = 200;
export const MIN_PANEL_WIDTH = 240;

/**
 * Whether the right-hand panels (the inspector, Edit Node) lie over the canvas instead of beside
 * it: below the width the expanded tools need, and wherever, beside a canvas of CANVAS_KEEPS, an
 * `open` right-hand panel would get less than MIN_PANEL_WIDTH (owner decisions on !118).
 * `toolsWidth`: what the tools take beside the canvas (280, 60 collapsed, 0 hidden).
 */
export function rightPanelsOverlay(width: number, toolsWidth: number, open: number): boolean {
	if (!(width > 0) || open === 0) return false;
	if (!panelsThatFit(width).toolbox) return true;
	const room = width - toolsWidth - CANVAS_KEEPS;
	if (open === 1) return room < MIN_PANEL_WIDTH;
	// Both open: they shrink in proportion to their widths (flex-shrink 1 on each), so Edit Node,
	// the narrower, gets the smaller share (F18.13)
	const both = NODE_EDITOR_WIDTH + INSPECTOR_WIDTH;
	return Math.min(room, both) * (NODE_EDITOR_WIDTH / both) < MIN_PANEL_WIDTH;
}

/** Which panels fit beside the canvas in a window `width` wide (0: not measured, all fit). */
export function panelsThatFit(width: number): { toolbox: boolean; inspector: boolean } {
	if (!(width > 0)) return { toolbox: true, inspector: true };
	return {
		toolbox: width - TOOLBOX_WIDTH >= MIN_CANVAS_WIDTH,
		inspector: width - TOOLBOX_WIDTH - INSPECTOR_WIDTH >= MIN_CANVAS_WIDTH
	};
}
