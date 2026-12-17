import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';
import {
	createRedrawScheduler,
	drawableLinks,
	graphSnapshot,
	keepDrawnPositions,
	redrawKind,
	simulationWasRunning,
	storedPin,
	withDrawnPositions,
	type PositionedNode,
	type RedrawLink
} from '$lib/utils/canvas-redraw';

const nodes = (...ids: string[]) => ids.map((id) => ({ id, position: { x: 1, y: 2 } }));
const link = (id: string, sourceNodeId: string, targetNodeId: string): RedrawLink => ({
	id,
	sourceNodeId,
	targetNodeId
});

describe('graphSnapshot / redrawKind', () => {
	const drawn = graphSnapshot(nodes('a', 'b', 'c'), [link('asset-property-a-b', 'a', 'b')]);

	it('draws everything when nothing has been drawn yet', () => {
		expect(redrawKind(null, graphSnapshot([], []))).toBe('nodes');
	});

	it('redraws when relationships arrive after the nodes were drawn', () => {
		const later = graphSnapshot(nodes('a', 'b', 'c'), [
			link('asset-property-a-b', 'a', 'b'),
			link('relationship-r1', 'a', 'c')
		]);
		expect(redrawKind(drawn, later)).toBe('content');
	});

	it('redraws when a link is replaced by another one (same count)', () => {
		const replaced = graphSnapshot(nodes('a', 'b', 'c'), [link('relationship-r2', 'b', 'c')]);
		expect(redrawKind(drawn, replaced)).toBe('content');
	});

	it('redraws when a link keeps its id but connects other nodes', () => {
		const moved = graphSnapshot(nodes('a', 'b', 'c'), [link('asset-property-a-b', 'a', 'c')]);
		expect(redrawKind(drawn, moved)).toBe('content');
	});

	it('redraws when a node is replaced by another one (same count)', () => {
		const replaced = graphSnapshot(nodes('a', 'b', 'd'), [link('asset-property-a-b', 'a', 'b')]);
		expect(redrawKind(drawn, replaced)).toBe('nodes');
	});

	it('redraws (clears) when the graph becomes empty', () => {
		expect(redrawKind(drawn, graphSnapshot([], []))).toBe('nodes');
	});

	it('redraws when a node keeps its id but its data changes (e.g. renamed)', () => {
		const named = (name: string) => {
			const a = { id: 'a', nodeName: name, position: { x: 1, y: 2 } };
			return graphSnapshot([a, ...nodes('b', 'c')], [link('asset-property-a-b', 'a', 'b')]);
		};
		expect(redrawKind(named('Pump'), named('Pump 2'))).toBe('content');
	});

	it('redraws when a link keeps its id and ends but its label changes', () => {
		const labelled = (linkDescription: string) => {
			const r1 = { ...link('relationship-r1', 'a', 'b'), linkDescription };
			return graphSnapshot(nodes('a', 'b'), [r1]);
		};
		expect(redrawKind(labelled('Uses'), labelled('Monitors'))).toBe('content');
	});

	it('does not redraw when only a property value or its timestamp changes (live values, F8.2)', () => {
		const valued = (propertyValue: unknown, propertyValueTimestamp: string) => {
			const property = {
				id: 'p',
				nodeType: 'StreamingProperty',
				propertyName: 'Temperature',
				propertyValue,
				propertyValueTimestamp
			};
			return graphSnapshot([property], []);
		};
		expect(redrawKind(valued(21.5, 't1'), valued(22.1, 't2'))).toBe('none');
		expect(redrawKind(valued({ a: 1 }, 't1'), valued(undefined, 't1'))).toBe('none');
	});

	it('does not redraw for the same nodes and links in another order or with new positions', () => {
		const movedNodes = [
			{ id: 'c', position: { x: 50, y: 60 } },
			{ id: 'a', position: { x: 70, y: 80 }, fx: 70, fy: 80 },
			{ id: 'b', position: { x: 90, y: 10 }, fx: null, fy: null }
		];
		const moved = graphSnapshot(movedNodes, [link('asset-property-a-b', 'a', 'b')]);
		expect(redrawKind(drawn, moved)).toBe('none');
	});

	it('keeps ids with separator characters apart', () => {
		const one = graphSnapshot(nodes('a|b', 'c'), []);
		const other = graphSnapshot(nodes('a', 'b|c'), []);
		expect(redrawKind(one, other)).toBe('nodes');
	});
});

describe('createRedrawScheduler', () => {
	let redraw: Mock<(kind: 'nodes' | 'content') => void>;
	let scheduler: ReturnType<typeof createRedrawScheduler>;

	// Plays the page: every redraw records what the stores describe at that moment.
	let current = graphSnapshot([], []);

	beforeEach(() => {
		vi.useFakeTimers();
		redraw = vi.fn(() => scheduler.markDrawn(current));
		scheduler = createRedrawScheduler({ delayMs: 100, redraw });
		current = graphSnapshot(nodes('a', 'b'), []);
		scheduler.markDrawn(current); // initial draw
	});

	afterEach(() => {
		scheduler.dispose();
		vi.useRealTimers();
	});

	function storesNow(nodeIds: string[], links: RedrawLink[], loading = false) {
		current = graphSnapshot(nodes(...nodeIds), links);
		scheduler.update(current, loading);
	}

	it('redraws once, after the delay, when relationships arrive later', () => {
		storesNow(['a', 'b'], [link('relationship-r1', 'a', 'b')]);
		expect(redraw).not.toHaveBeenCalled();
		vi.advanceTimersByTime(100);
		expect(redraw).toHaveBeenCalledTimes(1);
		expect(redraw).toHaveBeenCalledWith('content');

		vi.advanceTimersByTime(1000);
		expect(redraw).toHaveBeenCalledTimes(1);
	});

	it('redraws when a relationship is replaced by another one', () => {
		storesNow(['a', 'b'], [link('relationship-r1', 'a', 'b')]);
		vi.advanceTimersByTime(100);
		storesNow(['a', 'b'], [link('relationship-r2', 'b', 'a')]);
		vi.advanceTimersByTime(100);
		expect(redraw.mock.calls).toEqual([['content'], ['content']]);
	});

	it('redraws when the graph becomes empty', () => {
		storesNow([], []);
		vi.advanceTimersByTime(100);
		expect(redraw).toHaveBeenCalledWith('nodes');
	});

	it('does not redraw for position updates, so redraws cannot loop', () => {
		for (let i = 0; i < 20; i++) {
			storesNow(['b', 'a'], []);
			vi.advanceTimersByTime(60);
		}
		expect(redraw).not.toHaveBeenCalled();
	});

	it('is not held back by frequent updates while a redraw is pending', () => {
		storesNow(['a', 'b', 'c'], []);
		vi.advanceTimersByTime(60);
		storesNow(['a', 'b', 'c'], []); // e.g. a position update from the simulation
		vi.advanceTimersByTime(40);
		expect(redraw).toHaveBeenCalledTimes(1);
		expect(redraw).toHaveBeenCalledWith('nodes');
	});

	it('draws the latest state when several changes come within the delay', () => {
		storesNow(['a', 'b', 'c'], []);
		storesNow(['a', 'b', 'c'], [link('relationship-r1', 'a', 'c')]);
		vi.advanceTimersByTime(100);
		expect(redraw).toHaveBeenCalledTimes(1);
		expect(redraw).toHaveBeenCalledWith('nodes');
		vi.advanceTimersByTime(1000);
		expect(redraw).toHaveBeenCalledTimes(1);
	});

	it('cancels a pending redraw when the stores return to the drawn graph', () => {
		storesNow(['a'], []);
		storesNow(['a', 'b'], []);
		vi.advanceTimersByTime(1000);
		expect(redraw).not.toHaveBeenCalled();
	});

	it('cancels a pending redraw when another redraw already drew the change', () => {
		storesNow(['a', 'b', 'c'], []);
		scheduler.markDrawn(current); // e.g. a layout switch redrew in between
		vi.advanceTimersByTime(1000);
		expect(redraw).not.toHaveBeenCalled();
	});

	it('waits while data is loading and then compares the loaded graph', () => {
		// A refresh empties the stores, loads nodes, then relationships
		storesNow([], [], true);
		vi.advanceTimersByTime(500);
		storesNow(['a', 'b'], [], true);
		vi.advanceTimersByTime(500);
		storesNow(['a', 'b'], [link('relationship-r1', 'a', 'b')], true);
		vi.advanceTimersByTime(500);
		expect(redraw).not.toHaveBeenCalled();

		storesNow(['a', 'b'], [link('relationship-r1', 'a', 'b')], false);
		vi.advanceTimersByTime(100);
		expect(redraw).toHaveBeenCalledTimes(1);
		expect(redraw).toHaveBeenCalledWith('content');
	});

	it('does not redraw after a reload that brings back the drawn graph', () => {
		storesNow([], [], true);
		vi.advanceTimersByTime(500);
		storesNow(['a', 'b'], [], true);
		storesNow(['a', 'b'], [], false);
		vi.advanceTimersByTime(1000);
		expect(redraw).not.toHaveBeenCalled();
	});

	it('clears the graph when a reload ends empty', () => {
		storesNow([], [], true);
		storesNow([], [], false);
		vi.advanceTimersByTime(100);
		expect(redraw).toHaveBeenCalledWith('nodes');
	});

	it('tells which redraw is due', () => {
		expect(scheduler.pending()).toBe('none');
		storesNow(['a', 'b', 'c'], [], true);
		expect(scheduler.pending()).toBe('none'); // loading
		storesNow(['a', 'b', 'c'], []);
		expect(scheduler.pending()).toBe('nodes');
		vi.advanceTimersByTime(100);
		expect(scheduler.pending()).toBe('none');
	});

	it('does nothing after dispose', () => {
		storesNow(['a', 'b', 'c'], []);
		scheduler.dispose();
		vi.advanceTimersByTime(1000);
		storesNow(['a'], []);
		vi.advanceTimersByTime(1000);
		expect(redraw).not.toHaveBeenCalled();
	});
});

describe('keepDrawnPositions', () => {
	it('keeps drawn positions and pins of nodes already on screen', () => {
		const previous: PositionedNode[] = [
			{ id: 'pinned', x: 10, y: 20, fx: 10, fy: 20, isPinned: true },
			{ id: 'free', x: 30, y: 40, fx: null, fy: null, isPinned: false }
		];
		const next: PositionedNode[] = [
			{ id: 'pinned', x: 500, y: 600, isPinned: false },
			{ id: 'free', x: 700, y: 800 },
			{ id: 'new', x: 1, y: 2 }
		];

		keepDrawnPositions(next, previous);

		expect(next).toEqual([
			{ id: 'pinned', x: 10, y: 20, fx: 10, fy: 20, isPinned: true },
			{ id: 'free', x: 30, y: 40, fx: null, fy: null, isPinned: false },
			{ id: 'new', x: 1, y: 2 }
		]);
	});

	it('ignores drawn nodes without a position', () => {
		const next: PositionedNode[] = [{ id: 'a', x: 5, y: 6 }];
		keepDrawnPositions(next, [{ id: 'a', x: NaN, y: undefined }]);
		expect(next).toEqual([{ id: 'a', x: 5, y: 6 }]);
	});
});

describe('graphSnapshot with store updates', () => {
	it('does not redraw when a position update copies the node, as the store does', () => {
		const a = { id: 'a', nodeName: 'Pump', properties: [{ value: 1 }], position: { x: 1, y: 2 } };
		const drawn = graphSnapshot([a], []);
		const moved = { ...a, position: { x: 5, y: 6 }, fx: 5, fy: 6 };
		expect(redrawKind(drawn, graphSnapshot([moved], []))).toBe('none');
	});

	it('serialises only the node that moved, not the whole graph', () => {
		const many = Array.from({ length: 50 }, (_, i) => ({
			id: `n${i}`,
			properties: [{ value: i }],
			position: { x: i, y: i }
		}));
		const drawn = graphSnapshot(many, []);
		const afterMove = [...many];
		afterMove[7] = { ...many[7], position: { x: 70, y: 70 } };
		const stringify = vi.spyOn(JSON, 'stringify');

		const next = graphSnapshot(afterMove, []);

		// the moved node's data, and the (empty) link list
		expect(stringify).toHaveBeenCalledTimes(2);
		stringify.mockRestore();
		expect(redrawKind(drawn, next)).toBe('none');
	});

	it('does not redraw when a position is changed in place', () => {
		const a = { id: 'a', nodeName: 'Pump', position: { x: 1, y: 2 } };
		const drawn = graphSnapshot([a], []);
		a.position = { x: 9, y: 9 };
		expect(redrawKind(drawn, graphSnapshot([a], []))).toBe('none');
	});
});

describe('drawableLinks', () => {
	it('keeps only links whose two ends are nodes', () => {
		const links = [link('l1', 'a', 'b'), link('l2', 'a', 'gone'), link('l3', 'gone', 'b')];
		expect(drawableLinks(links, nodes('a', 'b')).map((l) => l.id)).toEqual(['l1']);
		expect(drawableLinks(links, [])).toEqual([]);
	});
});

describe('withDrawnPositions', () => {
	it('puts drawn positions, and the pins the user set, back into reloaded store nodes', () => {
		const reloaded = [
			{ id: 'pinned', nodeName: 'P', position: { x: 1, y: 1 } },
			{ id: 'laidOut', position: { x: 2, y: 2 } },
			{ id: 'new', position: { x: 3, y: 3 } }
		];
		const drawn: PositionedNode[] = [
			{ id: 'pinned', x: 10, y: 20, fx: 10, fy: 20, isPinned: true },
			// fixed by a layout, not pinned by the user
			{ id: 'laidOut', x: 30, y: 40, fx: 30, fy: 40, isPinned: false },
			{ id: 'gone', x: 50, y: 60 }
		];

		const result = withDrawnPositions(reloaded, drawn);

		expect(result).toEqual([
			{ id: 'pinned', nodeName: 'P', position: { x: 10, y: 20 }, fx: 10, fy: 20 },
			{ id: 'laidOut', position: { x: 30, y: 40 } },
			{ id: 'new', position: { x: 3, y: 3 } }
		]);
		expect(result[2]).toBe(reloaded[2]);
		expect(reloaded[0].position).toEqual({ x: 1, y: 1 }); // input not changed
	});

	it("stores the user's pin, not the place a fixed layout moved the pinned node to", () => {
		const drawn: PositionedNode[] = [
			{ id: 'a', x: 30, y: 40, fx: 30, fy: 40, isPinned: true, pin: { fx: 1, fy: 2 } }
		];

		expect(withDrawnPositions([{ id: 'a' }], drawn)).toEqual([
			{ id: 'a', position: { x: 30, y: 40 }, fx: 1, fy: 2 }
		]);
	});

	it('ignores drawn nodes without a position', () => {
		const reloaded = [{ id: 'a', position: { x: 1, y: 2 } }];
		expect(withDrawnPositions(reloaded, [{ id: 'a', x: NaN, y: 3 }])).toEqual(reloaded);
	});
});

describe('storedPin', () => {
	it('reads a pin with both coordinates, zero included', () => {
		expect(storedPin({ id: 'a', fx: 0, fy: 0 })).toEqual({ fx: 0, fy: 0 });
		expect(storedPin({ id: 'a', fx: 12, fy: -3 })).toEqual({ fx: 12, fy: -3 });
	});

	it('finds no pin when a coordinate is missing or null', () => {
		expect(storedPin({ id: 'a' })).toBeNull();
		expect(storedPin({ id: 'a', fx: null, fy: null })).toBeNull();
		expect(storedPin({ id: 'a', fx: 5 })).toBeNull();
	});
});

// F5.1 review finding 4: fit-to-view restarts the simulation only if it was still running
describe('simulationWasRunning', () => {
	const ALPHA_MIN = 0.001;

	it('is true while alpha is above alphaMin and the layout is not stable', () => {
		expect(simulationWasRunning(0.3, ALPHA_MIN, false)).toBe(true);
	});

	it('is false once alpha has cooled to alphaMin or below, but not to 0', () => {
		expect(simulationWasRunning(0.0005, ALPHA_MIN, false)).toBe(false);
		expect(simulationWasRunning(ALPHA_MIN, ALPHA_MIN, false)).toBe(false);
	});

	it('is false at alpha 0', () => {
		expect(simulationWasRunning(0, ALPHA_MIN, false)).toBe(false);
	});

	it('is false when the simulation was stopped as stable', () => {
		expect(simulationWasRunning(0.3, ALPHA_MIN, true)).toBe(false);
	});
});
