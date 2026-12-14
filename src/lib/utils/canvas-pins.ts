/**
 * The user's canvas pins, kept in the browser's `localStorage` so they survive a reload
 * (owner, 2026-12-07: in the browser only, no backend change).
 *
 * One entry per user and workspace (node ids repeat across workspaces):
 * key `sindit_canvas_pins:<user>:<workspace>` (both URI-encoded), value
 * `{"version":1,"pins":{"<node id>":{"fx":<number>,"fy":<number>}}}`. A workspace without pins
 * has no entry. A sign-out (also a session found expired on page load) removes every entry.
 * Storage that can't be read or written (disabled, full, an entry that isn't this shape)
 * counts as no stored pins.
 *
 * `sindit_canvas_pins_signin` holds a random id of the browser's current sign-in, new at each
 * sign-in and removed with the pins: a tab writes pins only while it holds the same id, so a
 * tab left open over a sign-out and a new sign-in in another tab writes nothing back.
 */
import { storedPin } from './canvas-redraw';

export interface Pin {
	fx: number;
	fy: number;
}

const PREFIX = 'sindit_canvas_pins:';
const VERSION = 1;

/** The `localStorage` key of a user's pins in a workspace. */
export function pinsKey(user: string, workspace: string): string {
	return `${PREFIX}${encodeURIComponent(user)}:${encodeURIComponent(workspace)}`;
}

function storage(): Storage | null {
	try {
		return typeof localStorage === 'undefined' ? null : localStorage;
	} catch {
		return null; // access itself can throw when storage is disabled
	}
}

/** The pins the user stored for the workspace, by node id (none if storage fails). */
export function readStoredPins(user: string, workspace: string): Map<string, Pin> {
	const pins = new Map<string, Pin>();
	try {
		const raw = storage()?.getItem(pinsKey(user, workspace));
		if (!raw) return pins;
		const parsed = JSON.parse(raw) as { version?: unknown; pins?: unknown };
		const valid =
			parsed?.version === VERSION &&
			!!parsed.pins &&
			typeof parsed.pins === 'object' &&
			!Array.isArray(parsed.pins);
		if (!valid) return pins;
		for (const [id, value] of Object.entries(parsed.pins as Record<string, unknown>)) {
			const { fx, fy } = (value ?? {}) as { fx?: unknown; fy?: unknown };
			if (Number.isFinite(fx) && Number.isFinite(fy)) {
				pins.set(id, { fx: fx as number, fy: fy as number });
			}
		}
	} catch {
		// Not readable or not JSON: no stored pins
	}
	return pins;
}

/** Stores the user's pins for the workspace, replacing the entry (none: the entry goes). */
export function writeStoredPins(
	user: string,
	workspace: string,
	pins: ReadonlyMap<string, Pin>
): void {
	const store = storage();
	if (!store) return;
	const key = pinsKey(user, workspace);
	try {
		if (pins.size === 0) store.removeItem(key);
		else store.setItem(key, JSON.stringify({ version: VERSION, pins: Object.fromEntries(pins) }));
	} catch {
		// Full or disabled: the pins stay in memory only
	}
}

const SIGN_IN_KEY = 'sindit_canvas_pins_signin';

/** The id of the browser's current sign-in (shared by its tabs), or null. */
export function storedPinsSignIn(): string | null {
	try {
		return storage()?.getItem(SIGN_IN_KEY) ?? null;
	} catch {
		return null;
	}
}

function newId(): string {
	return typeof crypto !== 'undefined' && 'randomUUID' in crypto
		? crypto.randomUUID()
		: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

/**
 * Starts a new sign-in id (on sign-in); null if storage fails (no pins are written then, and
 * the earlier id is removed: no tab takes the new sign-in for the one it started with).
 */
export function startPinsSignIn(): string | null {
	const id = newId();
	const store = storage();
	if (!store) return null;
	try {
		store.setItem(SIGN_IN_KEY, id);
		return id;
	} catch {
		try {
			store.removeItem(SIGN_IN_KEY);
		} catch {
			// Storage not usable at all
		}
		return null;
	}
}

/** The current sign-in id, started if there is none (a session restored on page load). */
export function ensurePinsSignIn(): string | null {
	return storedPinsSignIn() ?? startPinsSignIn();
}

/**
 * Removes every user's stored pins and the sign-in id (on sign-out); `keepSignIn` leaves the id,
 * e.g. of another tab's sign-in under way.
 */
export function clearStoredPins(keepSignIn = false): void {
	const store = storage();
	if (!store) return;
	try {
		if (!keepSignIn) store.removeItem(SIGN_IN_KEY);
		const keys: string[] = [];
		for (let i = 0; i < store.length; i++) {
			const key = store.key(i);
			if (key?.startsWith(PREFIX)) keys.push(key);
		}
		for (const key of keys) store.removeItem(key);
	} catch {
		// Storage not available: nothing could have been stored
	}
}

/** The nodes, each node with a stored pin pinned there (`fx`/`fy`, as the canvas stores a pin). */
export function withStoredPins<N extends { id: string }>(
	nodes: readonly N[],
	pins: ReadonlyMap<string, Pin>
): N[] {
	return nodes.map((node) => {
		const pin = pins.get(node.id);
		return pin ? { ...node, fx: pin.fx, fy: pin.fy } : node;
	});
}

/** The pins the stored nodes carry, by node id. */
export function pinsOf(nodes: readonly { id: string }[]): Map<string, Pin> {
	const pins = new Map<string, Pin>();
	for (const node of nodes) {
		const pin = storedPin(node);
		if (pin) pins.set(node.id, pin);
	}
	return pins;
}
