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

// Store updates replace a node object when its data changes (position writes copy it
// too), so a node's serialised data is kept per object: a position update serialises
// only the node that moved. `ensureNodePositions` changes `position` in place, which
// is not part of the data.
const nodeDataCache = new WeakMap<object, string>();

function nodeData(node: RedrawNode): string {
	let data = nodeDataCache.get(node);
	if (data === undefined) {
		data = JSON.stringify(node, function (this: unknown, key: string, value: unknown) {
			return this === node && LAYOUT_FIELDS.has(key) ? undefined : value;
		});
		nodeDataCache.set(node, data);
	}
	return data;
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

/** The links whose two ends are among `nodes` (D3's link force fails on a missing end). */
export function drawableLinks<L extends RedrawLink>(
	links: readonly L[],
	nodes: readonly RedrawNode[]
): L[] {
	const ids = new Set(nodes.map((n) => n.id));
	return links.filter((l) => ids.has(l.sourceNodeId) && ids.has(l.targetNodeId));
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

export interface StoredNode {
	id: string;
	position?: { x: number; y: number };
	fx?: number | null;
	fy?: number | null;
}

/**
 * The store's nodes after a reload, with the drawn position of every node that was on
 * screen and the pin (`fx`/`fy`) of every node the user pinned. Nodes that were not
 * drawn, and nodes without a drawn position, are returned unchanged.
 */
export function withDrawnPositions<N extends StoredNode>(
	nodes: readonly N[],
	drawn: readonly PositionedNode[]
): N[] {
	const byId = new Map(drawn.map((n) => [n.id, n]));
	return nodes.map((node) => {
		const d = byId.get(node.id);
		if (!d || !Number.isFinite(d.x) || !Number.isFinite(d.y)) return node;
		const kept: N = { ...node, position: { x: d.x as number, y: d.y as number } };
		if (d.isPinned && d.fx != null && d.fy != null) {
			kept.fx = d.fx;
			kept.fy = d.fy;
		}
		return kept;
	});
}
