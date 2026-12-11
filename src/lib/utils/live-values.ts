/**
 * Live values of streaming properties on the canvas (F8.2, owner's decision 25): while the
 * canvas is open and the tab visible, the canvas reads the streaming properties' values
 * again every few seconds, in one request through the proxy, and updates them in place
 * (stores and inspector), without a reload or a redraw.
 */

import { nodeClasses } from '$lib/stores';
import type { StoredValue } from '$lib/types';
import { getNodeIdFromBackendUri } from '$lib/utils/uri';

/** How often the canvas reads the values again (owner: every 5 s). */
export const LIVE_VALUES_INTERVAL_MS = 5000;

/** Nodes asked for per request: enough for every streaming property of a workspace. */
export const LIVE_VALUES_PAGE_SIZE = 1000;

const STREAMING_PROPERTY_CLASS: string = nodeClasses.StreamingProperty;

/** A property's value and timestamp as the backend sends them (absent: none). */
export interface LiveValue {
	propertyValue?: StoredValue;
	propertyValueTimestamp?: string | number;
}

/** The values read, by node id (the stores) and by URI (the inspector's backend data). */
export interface LiveValues {
	byId: Map<string, LiveValue>;
	byUri: Map<string, LiveValue>;
}

type BackendRecord = Record<string, unknown>;

function isRecord(value: unknown): value is BackendRecord {
	return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function liveValueOf(node: BackendRecord): LiveValue {
	return {
		propertyValue: node.propertyValue as StoredValue | undefined,
		propertyValueTimestamp: node.propertyValueTimestamp as string | number | undefined
	};
}

/**
 * Reads the values of the streaming properties `wanted` (node ids): one request for a page
 * of streaming properties; the next page only while a wanted property is still missing and
 * the last page was full (backend B3.10 fills every page but the last, so a short page is the
 * end, F8.6, decision 26). `isCurrent` is asked before each request: once it says no, nothing
 * more is sent and the read gives null. Reaching `maxPages` with a wanted property still
 * missing is a failure, not a read.
 */
export async function fetchLiveValues(
	fetchPage: (skip: number, limit: number) => Promise<unknown>,
	wanted: ReadonlySet<string>,
	isCurrent: () => boolean = () => true,
	pageSize = LIVE_VALUES_PAGE_SIZE,
	maxPages = 100
): Promise<LiveValues | null> {
	const values: LiveValues = { byId: new Map(), byUri: new Map() };
	for (let page = 0; page < maxPages; page++) {
		if (!isCurrent()) return null;
		const nodes = await fetchPage(page * pageSize, pageSize);
		if (!Array.isArray(nodes)) throw new Error('Unexpected answer for the live values');
		for (const node of nodes) {
			if (!isRecord(node) || typeof node.uri !== 'string') continue;
			if (node.class_uri !== STREAMING_PROPERTY_CLASS) continue;
			const id = getNodeIdFromBackendUri(node.uri);
			if (!wanted.has(id)) continue;
			const value = liveValueOf(node);
			values.byId.set(id, value);
			values.byUri.set(node.uri, value);
		}
		if (nodes.length < pageSize || values.byId.size >= wanted.size) return values;
	}
	throw new Error(`Live values: more than ${maxPages} pages of streaming properties`);
}

function sameValue(a: unknown, b: unknown): boolean {
	return a === b || JSON.stringify(a) === JSON.stringify(b);
}

function differs(node: BackendRecord, value: LiveValue): boolean {
	return (
		!sameValue(node.propertyValue, value.propertyValue) ||
		!sameValue(node.propertyValueTimestamp, value.propertyValueTimestamp)
	);
}

/**
 * The stored streaming property nodes with their live values: a changed node is replaced by a
 * copy (the redraw scheduler compares node objects); unchanged ones, other nodes and their
 * positions stay as they are. Returns the ids of the nodes that changed (none: the same array).
 */
export function withLiveValues<N extends { id: string; nodeType: string }>(
	nodes: N[],
	values: ReadonlyMap<string, LiveValue>
): { nodes: N[]; changed: Set<string> } {
	const changed = new Set<string>();
	const next = nodes.map((node) => {
		const value = node.nodeType === 'StreamingProperty' ? values.get(node.id) : undefined;
		if (!value || !differs(node as unknown as BackendRecord, value)) return node;
		changed.add(node.id);
		return {
			...node,
			propertyValue: value.propertyValue,
			propertyValueTimestamp: value.propertyValueTimestamp
		};
	});
	return { nodes: changed.size > 0 ? next : nodes, changed };
}

// The fields that hold a property's value: data, never searched for graph nodes
const VALUE_FIELDS = new Set(['propertyValue', 'propertyValueTimestamp']);

/**
 * The backend nodes the inspector shows, with the live values wherever a streaming property
 * appears (also nested, e.g. in an asset's `assetProperties`). Only the objects on the way to
 * a changed value are copied; nothing changed: the same array.
 */
export function backendDataWithLiveValues(
	data: unknown[],
	values: ReadonlyMap<string, LiveValue>
): unknown[] {
	function visit(item: unknown, depth: number): unknown {
		if (depth > 20) return item;
		if (Array.isArray(item)) {
			let copy: unknown[] | null = null;
			item.forEach((entry, i) => {
				const next = visit(entry, depth + 1);
				if (next !== entry) {
					copy ??= [...item];
					copy[i] = next;
				}
			});
			return copy ?? item;
		}
		if (!isRecord(item)) return item;
		let copy: BackendRecord | null = null;
		for (const [key, entry] of Object.entries(item)) {
			// A value is data, not a graph reference: its contents stay as stored
			if (VALUE_FIELDS.has(key) || entry === null || typeof entry !== 'object') continue;
			const next = visit(entry, depth + 1);
			if (next !== entry) {
				copy ??= { ...item };
				copy[key] = next;
			}
		}
		const value =
			item.class_uri === STREAMING_PROPERTY_CLASS && typeof item.uri === 'string'
				? values.get(item.uri)
				: undefined;
		if (value && differs(item, value)) {
			copy ??= { ...item };
			for (const key of ['propertyValue', 'propertyValueTimestamp'] as const) {
				if (value[key] === undefined) delete copy[key];
				else copy[key] = value[key];
			}
		}
		return copy ?? item;
	}
	return visit(data, 0) as unknown[];
}

/** Runs `poll` every `intervalMs` while the tab is visible; see `createLivePoller`. */
export interface LivePoller {
	/** Stop for good: no further polls; an answer on its way is the caller's to drop. */
	stop(): void;
}

/**
 * Calls `poll` `intervalMs` after the last poll ended (never two at once), only while the
 * document is visible. A hidden tab polls no more; once it is visible again it polls at once,
 * then every `intervalMs`. `poll` must not throw (its failures are its own to show).
 */
export function createLivePoller(poll: () => Promise<void>, intervalMs: number): LivePoller {
	let timer: ReturnType<typeof setTimeout> | null = null;
	let running = false;
	let stopped = false;
	const visible = () => document.visibilityState !== 'hidden';

	function schedule() {
		if (stopped || running || timer !== null || !visible()) return;
		timer = setTimeout(run, intervalMs);
	}

	async function run() {
		timer = null;
		if (stopped || running || !visible()) return;
		running = true;
		try {
			await poll();
		} catch {
			// The poll shows its own failures
		} finally {
			running = false;
		}
		schedule();
	}

	function onVisibilityChange() {
		if (stopped) return;
		if (!visible()) {
			if (timer !== null) clearTimeout(timer);
			timer = null;
		} else if (!running && timer === null) {
			void run();
		}
	}

	document.addEventListener('visibilitychange', onVisibilityChange);
	schedule();

	return {
		stop() {
			stopped = true;
			if (timer !== null) clearTimeout(timer);
			timer = null;
			document.removeEventListener('visibilitychange', onVisibilityChange);
		}
	};
}
