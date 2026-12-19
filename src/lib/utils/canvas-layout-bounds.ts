// Where the force layout may place a node that is not pinned (F8.1). The drawing area sits
// between the tools and the inspector, below the header and above the footer, so it needs no
// room for them: only a margin plus the node's radius. A drawing area too small for that
// (a narrow window) gets bounds of a minimum size around its centre instead of collapsing an
// axis to one line; fit-to-view zooms out to show them.
//
// A graph that needs more room than that (`minArea`, from canvas-node-box's layoutArea) gets
// bounds grown around the same centre, in the same proportions, to that area (F18.4): held in
// the drawing area, ~50 nodes would overlap. Fit-to-view zooms out to show them.

export const LAYOUT_MARGIN = 40;
export const MIN_LAYOUT_SPAN = 400;

function span(size: number, radius: number) {
	return Math.max(size - 2 * (LAYOUT_MARGIN + radius), MIN_LAYOUT_SPAN);
}

export function canvasLayoutBounds(width: number, height: number, radius: number, minArea = 0) {
	let sx = span(width, radius);
	let sy = span(height, radius);
	if (sx * sy < minArea) {
		const grow = Math.sqrt(minArea / (sx * sy));
		sx *= grow;
		sy *= grow;
	}
	return {
		minX: width / 2 - sx / 2,
		maxX: width / 2 + sx / 2,
		minY: height / 2 - sy / 2,
		maxY: height / 2 + sy / 2
	};
}

// d3's many-body force pushes two nodes apart by strength / distance, and the x and y forces
// pull each node back by strength × distance. Nodes with a total charge Q (the sum of their
// many-body strengths, as a positive number) settle in such pulls as an evenly filled ellipse
// with half-axes a and b where x = 2Q / (a(a + b)) and y = 2Q / (b(a + b)). With fixed weak
// pulls that ellipse outgrew the bounds of a larger graph, which held many nodes on their frame
// and left the middle sparser (F18.8). centringStrengths sizes it to the bounds instead.

/** The ellipse's half-axes as a share of the bounds' half-spans: a little over 1 fills the corners too. */
export const LAYOUT_FILL = 1.1;

/** The x and y centring strengths that spread nodes of `totalCharge` over `bounds`, at least `base`. */
export function centringStrengths(
	bounds: ReturnType<typeof canvasLayoutBounds>,
	totalCharge: number,
	base: { x: number; y: number }
) {
	const a = (LAYOUT_FILL * (bounds.maxX - bounds.minX)) / 2;
	const b = (LAYOUT_FILL * (bounds.maxY - bounds.minY)) / 2;
	return {
		x: Math.max(base.x, (2 * totalCharge) / (a * (a + b))),
		y: Math.max(base.y, (2 * totalCharge) / (b * (a + b)))
	};
}
