// The space a canvas node takes (F18.4): its shape plus its label, which is drawn across the
// shape and can be wider. The force layout keeps the nodes this far apart (collision radius)
// and gives a larger graph more room than the drawing area (layoutArea), so ~50 nodes don't
// overlap. Labels are cut to LABEL_MAX_LINES lines with an ellipsis; the tooltip shows the
// whole name.

export const LABEL_MAX_CHARS = 12;
export const LABEL_MAX_LINES = 2;
export const LABEL_LINE_HEIGHT = 14;
/** A generous width of one character of the 12 px bold label. */
const LABEL_CHAR_WIDTH = 7.5;
/** Room left between two nodes' boxes. */
export const NODE_GAP = 8;
/** Room for n nodes: their squares at the collision distance, plus this much slack. */
const LAYOUT_SLACK = 1.5;

/** The label's lines: words wrapped at LABEL_MAX_CHARS, longer words broken, the rest cut with "…". */
export function nodeLabelLines(name: string): string[] {
	const lines: string[] = [];
	let current = '';
	for (const word of name.split(/\s+/).filter(Boolean)) {
		const testLine = current.length === 0 ? word : current + ' ' + word;
		if (testLine.length <= LABEL_MAX_CHARS) {
			current = testLine;
			continue;
		}
		if (current.length > 0) lines.push(current);
		current = '';
		if (word.length > LABEL_MAX_CHARS) {
			// Hard-break words that exceed the limit on their own
			for (let i = 0; i < word.length; i += LABEL_MAX_CHARS) {
				lines.push(word.substring(i, i + LABEL_MAX_CHARS));
			}
		} else {
			current = word;
		}
	}
	if (current.length > 0) lines.push(current);
	if (lines.length <= LABEL_MAX_LINES) return lines;
	const kept = lines.slice(0, LABEL_MAX_LINES);
	const last = kept[LABEL_MAX_LINES - 1];
	kept[LABEL_MAX_LINES - 1] = last.slice(0, LABEL_MAX_CHARS - 1) + '…';
	return kept;
}

/** Half the width and height of the node's shape (routes/canvas/+page.svelte draws them). */
function shapeHalfSize(type: string) {
	if (type === 'SINDITKG') return { w: 36, h: 36 };
	if (type === 'AbstractAsset') return { w: 27, h: 27 };
	if (type === 'PropertyCollection') return { w: 38, h: 24 };
	return { w: 26, h: 26 };
}

/** Half the width and height of the box around the node's shape and label. */
export function nodeBox(type: string, lines: string[]) {
	const shape = shapeHalfSize(type);
	const longest = Math.max(0, ...lines.map((l) => l.length));
	return {
		halfWidth: Math.max(shape.w, (longest * LABEL_CHAR_WIDTH) / 2),
		halfHeight: Math.max(shape.h, (lines.length * LABEL_LINE_HEIGHT) / 2)
	};
}

/** The collision radius that keeps two nodes' boxes apart: the box's half-diagonal plus a gap. */
export function collisionRadius(type: string, lines: string[]) {
	const { halfWidth, halfHeight } = nodeBox(type, lines);
	return Math.hypot(halfWidth, halfHeight) + NODE_GAP / 2;
}

/** The area the force layout needs for nodes with these collision radii. */
export function layoutArea(radii: number[]) {
	return radii.reduce((sum, r) => sum + (2 * r) ** 2, 0) * LAYOUT_SLACK;
}
