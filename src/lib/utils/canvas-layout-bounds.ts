// Where the force layout may place a node that is not pinned (F8.1). The drawing area sits
// between the tools and the inspector, below the header and above the footer, so it needs no
// room for them: only a margin plus the node's radius. A drawing area too small for that
// (a narrow window) gets bounds of a minimum size around its centre instead of collapsing an
// axis to one line; fit-to-view zooms out to show them.

export const LAYOUT_MARGIN = 40;
export const MIN_LAYOUT_SPAN = 400;

function axis(size: number, radius: number) {
	const inset = LAYOUT_MARGIN + radius;
	const span = Math.max(size - 2 * inset, MIN_LAYOUT_SPAN);
	const centre = size / 2;
	return { min: centre - span / 2, max: centre + span / 2 };
}

export function canvasLayoutBounds(width: number, height: number, radius: number) {
	const x = axis(width, radius);
	const y = axis(height, radius);
	return { minX: x.min, maxX: x.max, minY: y.min, maxY: y.max };
}
