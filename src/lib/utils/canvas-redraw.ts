/**
 * When the canvas page redraws its D3 graph.
 *
 * The graph is redrawn when what it shows changes: the set of nodes (by id), a node's
 * data (its name, type, description and the other fields its label and tooltip show),
 * or the set of links (id, ends, label, weight). Counts are not compared. Positions
 * and pins (`position`, `fx`, `fy`), which the simulation writes back to the store
 * while it runs, are left out, so they never cause a redraw.
 */

export interface RedrawNode {
	id: string;
}

export interface RedrawLink {
	id: string;
	sourceNodeId: string;
	targetNodeId: string;
}

/** What a drawn graph shows; equal snapshots draw the same graph. */
export interface GraphSnapshot {
	nodeIds: string;
	nodes: string;
	links: string;
}

/**
 * `nodes`: the set of nodes changed (including to empty); `content`: the same nodes,
 * but a node's data or the set of links changed.
 */
export type RedrawKind = 'none' | 'nodes' | 'content';

const LAYOUT_FIELDS = new Set(['position', 'fx', 'fy']);

function nodeData(node: RedrawNode): string {
	return JSON.stringify(node, function (this: unknown, key: string, value: unknown) {
		return this === node && LAYOUT_FIELDS.has(key) ? undefined : value;
	});
}

export function graphSnapshot(
	nodes: readonly RedrawNode[],
	links: readonly RedrawLink[]
): GraphSnapshot {
	return {
		nodeIds: JSON.stringify(nodes.map((n) => n.id).sort()),
		nodes: JSON.stringify(nodes.map(nodeData).sort()),
		links: JSON.stringify(links.map((l) => JSON.stringify(l)).sort())
	};
}

/** What to redraw to go from the drawn graph (`null`: nothing drawn yet) to `next`. */
export function redrawKind(drawn: GraphSnapshot | null, next: GraphSnapshot): RedrawKind {
	if (drawn === null || drawn.nodeIds !== next.nodeIds) return 'nodes';
	if (drawn.nodes !== next.nodes || drawn.links !== next.links) return 'content';
	return 'none';
}

export interface RedrawScheduler {
	/** Report the graph the stores describe now, and whether data is still loading. */
	update(snapshot: GraphSnapshot, loading: boolean): void;
	/** Record what was just drawn (called by every redraw, whatever started it). */
	markDrawn(snapshot: GraphSnapshot): void;
	/** Stop: cancel a pending redraw and ignore later updates. */
	dispose(): void;
}

/**
 * Calls `redraw` once, `delayMs` after the graph first differs from the drawn one,
 * with the latest state. Later changes within the delay don't postpone it, so
 * frequent position updates can't hold a redraw back. While `loading` is true
 * nothing is drawn (a reload empties the stores first); the update that ends
 * loading compares the loaded graph with the drawn one.
 */
export function createRedrawScheduler(options: {
	delayMs: number;
	redraw: (kind: Exclude<RedrawKind, 'none'>) => void;
}): RedrawScheduler {
	let drawn: GraphSnapshot | null = null;
	let latest: GraphSnapshot | null = null;
	let loading = false;
	let disposed = false;
	let timer: ReturnType<typeof setTimeout> | null = null;

	function cancel() {
		if (timer !== null) clearTimeout(timer);
		timer = null;
	}

	function pendingKind(): RedrawKind {
		if (disposed || loading || latest === null) return 'none';
		return redrawKind(drawn, latest);
	}

	function fire() {
		timer = null;
		const kind = pendingKind();
		if (kind !== 'none') options.redraw(kind);
	}

	return {
		update(snapshot, isLoading) {
			latest = snapshot;
			loading = isLoading;
			if (pendingKind() === 'none') cancel();
			else if (timer === null) timer = setTimeout(fire, options.delayMs);
		},
		markDrawn(snapshot) {
			drawn = snapshot;
			if (pendingKind() === 'none') cancel();
		},
		dispose() {
			disposed = true;
			cancel();
		}
	};
}

export interface PositionedNode {
	id: string;
	x?: number;
	y?: number;
	fx?: number | null;
	fy?: number | null;
	isPinned?: boolean;
}

/**
 * Give nodes that were already on screen their drawn position and pin
 * (`fx`/`fy`, `isPinned`), so a redraw for a data change doesn't move them.
 * New nodes keep the positions they were given.
 */
export function keepDrawnPositions(next: PositionedNode[], previous: readonly PositionedNode[]) {
	const drawn = new Map(previous.map((n) => [n.id, n]));
	for (const node of next) {
		const old = drawn.get(node.id);
		if (!old || !Number.isFinite(old.x) || !Number.isFinite(old.y)) continue;
		node.x = old.x;
		node.y = old.y;
		node.fx = old.fx;
		node.fy = old.fy;
		node.isPinned = old.isPinned;
	}
}
