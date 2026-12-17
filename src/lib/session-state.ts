import { getContext, setContext } from 'svelte';
import { writable, type Readable } from 'svelte/store';
import { StaleResponseError } from '$lib/errors';
import { clearStoredPins } from '$lib/utils/canvas-pins';
import { clearTabWorkspace } from '$lib/tab-workspace';
import type { Nodes } from '$lib/components/states/nodes-state.svelte';
import type { Properties } from '$lib/components/states/properties.svelte';
import type { Connections } from '$lib/components/states/connections.svelte';
import type { Links } from '$lib/components/states/links-state.svelte';
import type { DataspacesState } from '$lib/components/states/dataspace-state.svelte';
import type { ToastState } from '$lib/components/states/toast-state.svelte';
import {
	backendNodesData,
	canvasDataLoadedForWorkspace,
	createLinkMode,
	isWorkspaceSelected,
	rightPanelState,
	selectedNodes,
	selectedWorkspace
} from '$lib/stores';

// The data the page shows belongs to one signed-in session and one active workspace: its
// scope. Every sign-out (also a forced one after a 401), the start of a workspace switch and
// its success start a new scope (FE-04, FE-05). Code that writes an answer into the shared
// stores notes the scope before the request and drops the answer if the scope changed since;
// `authenticatedFetch` does so for every API call (`StaleResponseError`).
let scope = 0;
const scopeStore = writable(0);

function nextScope() {
	scope++;
	scopeStore.set(scope);
}

/** The current scope; note it before a request whose answer is written into the stores. */
export function currentScope(): number {
	return scope;
}

/** Whether `noted` (from `currentScope()`) is still the current scope. */
export function isCurrentScope(noted: number): boolean {
	return noted === scope;
}

/**
 * Throws `StaleResponseError` if the scope noted before a request has ended: for code that
 * reads an answer after `authenticatedFetch` returned it (body, follow-up steps).
 */
export function throwIfStale(noted: number, what: string): void {
	if (!isCurrentScope(noted)) throw new StaleResponseError(what);
}

/**
 * Called when the tab gets its first workspace (a lookup named the default): requests it sent
 * before went without `X-Workspace`, to the default, which another tab may have changed since,
 * so what they loaded is cleared (as at a switch), their late answers are dropped, and pages
 * load again (X-06).
 */
export function beginTabWorkspaceScope(): void {
	if (layoutSession) layoutSession.reset('workspace');
	else nextScope();
	tabScopes.add(scope);
}

// The root layout's session, for `beginTabWorkspaceScope`
let layoutSession: SessionState | null = null;

// The scopes begun by `beginTabWorkspaceScope`
const tabScopes = new Set<number>();

/**
 * Whether `noted` is the current scope, or only the tab's first workspace began a scope since:
 * for the workspace lookups, which set that workspace themselves.
 */
export function isCurrentOrTabScope(noted: number): boolean {
	for (let n = noted + 1; n <= scope; n++) if (!tabScopes.has(n)) return false;
	return noted <= scope;
}

/** The current scope as a store, for pages that reload when it changes. */
export const sessionScope: Readable<number> = { subscribe: scopeStore.subscribe };

// The sign-in a request belongs to: a 401 to a request of an earlier sign-in says nothing
// about the current one, so it doesn't sign the current user out.
let login = 0;

/** The current sign-in; note it before a request. */
export function currentLogin(): number {
	return login;
}

/** Whether `noted` (from `currentLogin()`) is still the current sign-in. */
export function isCurrentLogin(noted: number): boolean {
	return noted === login;
}

/**
 * Called when a sign-in succeeds: requests of earlier sign-ins no longer speak for it, the tab
 * starts at the account's default workspace, and writes wait until a lookup names the tab's
 * workspace (`setWorkspaceUnconfirmed`).
 */
export function startLogin(): void {
	login++;
	clearTabWorkspace();
	setWorkspaceUnconfirmed(true);
}

// The page is being loaded again for another tab's sign-in or sign-out (`endLogin`): until it
// goes, the tab sends no request (F16.1). A new root layout is a newly loaded page.
let leaving = false;

/**
 * Called when the browser's sign-in changed under the tab (another tab signed in or out) and
 * the page is about to be loaded again: answers to the tab's requests, a 401 too, no longer
 * speak for the browser's sign-in, so none of them signs the new one out (F10.5); and no new
 * request is sent, as the reload would cut it off (F16.1).
 */
export function endLogin(): void {
	login++;
	leaving = true;
}

/** Whether the page is being loaded again for another tab's sign-in (`endLogin`). */
export function isTabLeaving(): boolean {
	return leaving;
}

/**
 * Called when a sign-in is restored on page load: which workspace is active is unknown (a
 * switch may have been under way, or its outcome not saved), so writes wait until a lookup
 * names it.
 */
export function restoreLogin(): void {
	setWorkspaceUnconfirmed(true);
}

// A workspace switch (or a create, which switches) is running in this tab: one at a time, as
// the answers to two switches could arrive in either order. The tab's writes wait for it: they
// name the tab's workspace (X-Workspace), which changes when the switch succeeds.
const switching = writable(false);
let switchToken = 0;

/** Whether a workspace switch is running. */
export const workspaceSwitching: Readable<boolean> = { subscribe: switching.subscribe };

/**
 * Starts a workspace switch, before its request is sent: a new scope begins, so answers to
 * requests sent before are dropped even if the backend switches before the switch answers,
 * and no new write is sent; wait for `writesSettled()` before sending the switch.
 * The data shown stays until the switch succeeds (then `reset('workspace')`).
 * @returns the token for `endWorkspaceSwitch`
 */
export function beginWorkspaceSwitch(): number {
	nextScope();
	switching.set(true);
	return ++switchToken;
}

// Writes sent and not yet answered, by the sign-in they were sent in: a switch waits for the
// current sign-in's writes before it is sent, so their answers still belong to the workspace
// shown. Each write names its workspace (X-Workspace), so it reaches that one whenever the
// switch runs; writes without one (before the tab knew its workspace) use the default, and the
// proxy holds the switch until those have finished (FE-05). Writes of an earlier sign-in
// belong to another user and don't hold a switch.
const pendingWrites = new Map<number, number>();
let whenWritesSettle: Array<{ login: number; resolve: () => void }> = [];

/** Called by `authenticatedFetch` when it sends a write; call the result once answered. */
export function writeStarted(): () => void {
	const sentIn = login;
	pendingWrites.set(sentIn, (pendingWrites.get(sentIn) ?? 0) + 1);
	let finished = false;
	return () => {
		if (finished) return;
		finished = true;
		const left = (pendingWrites.get(sentIn) ?? 1) - 1;
		if (left > 0) {
			pendingWrites.set(sentIn, left);
			return;
		}
		pendingWrites.delete(sentIn);
		const waiting = whenWritesSettle.filter((w) => w.login === sentIn);
		whenWritesSettle = whenWritesSettle.filter((w) => w.login !== sentIn);
		for (const w of waiting) w.resolve();
	};
}

/** Resolves once every write the current sign-in has sent so far has been answered. */
export function writesSettled(): Promise<void> {
	if (!pendingWrites.has(login)) return Promise.resolve();
	const current = login;
	return new Promise((resolve) => whenWritesSettle.push({ login: current, resolve }));
}

// At the start of a session (a sign-in, or one restored on page load) and after a switch
// whose outcome the backend couldn't confirm, which workspace is active is unknown: no write
// is sent until it is known (a switch, or a lookup of the active workspace that names one,
// confirms it). Reads, and the switch itself, still go. Kept in the tab's session storage;
// a sign-out lifts it.
const UNCONFIRMED_KEY = 'sindit_workspace_unconfirmed';

function storedUnconfirmed(): boolean {
	try {
		return typeof sessionStorage !== 'undefined' && sessionStorage.getItem(UNCONFIRMED_KEY) === '1';
	} catch {
		return false;
	}
}

const unconfirmed = writable(storedUnconfirmed());

/** Whether the active workspace is unknown after a failed switch. */
export const workspaceUnconfirmed: Readable<boolean> = { subscribe: unconfirmed.subscribe };

/** Marks the active workspace as unknown (true) or known again (false). */
export function setWorkspaceUnconfirmed(value: boolean): void {
	unconfirmed.set(value);
	try {
		if (typeof sessionStorage === 'undefined') return;
		if (value) sessionStorage.setItem(UNCONFIRMED_KEY, '1');
		else sessionStorage.removeItem(UNCONFIRMED_KEY);
	} catch {
		// Storage not available: the refusal holds until the page is reloaded
	}
}

/** Ends the switch started with `token` (unless a sign-out already ended it). */
export function endWorkspaceSwitch(token: number): void {
	if (token === switchToken) switching.set(false);
}

/** The layout-level states that hold data of the session and workspace. */
export interface SessionStates {
	nodesState: Nodes;
	propertiesState: Properties;
	connectionsState: Connections;
	linksState: Links;
	dataspacesState: DataspacesState;
	toastState: ToastState;
}

/**
 * Why the scope ends: `sign-out` also forgets the sign-in, the tab's workspace, a running
 * switch, the messages shown and the canvas pins stored in the browser; `workspace` keeps the
 * messages (the switch sets the new workspace).
 */
export type ScopeEnd = 'sign-out' | 'workspace';

/**
 * Starts a new scope and clears everything the previous one left: graph, properties,
 * connections, links, dataspaces, the inspector data, the load marker, selections, the
 * right panel and pending create modes. Answers to requests started before are dropped.
 */
export function resetSessionState(states: SessionStates, end: ScopeEnd): void {
	nextScope();
	states.nodesState.deleteAllNodes();
	states.propertiesState.deleteAllProperties();
	states.connectionsState.deleteAllConnections();
	states.linksState.links.set([]);
	states.linksState.relationships.set([]);
	states.dataspacesState.dataspaces.set([]);
	backendNodesData.set([]);
	canvasDataLoadedForWorkspace.set('');
	selectedNodes.set([]);
	createLinkMode.set(false);
	rightPanelState.set({ type: null, mode: 'create' });
	if (end === 'sign-out') {
		login++;
		switchToken++;
		switching.set(false);
		setWorkspaceUnconfirmed(false);
		selectedWorkspace.set('');
		isWorkspaceSelected.set(false);
		clearTabWorkspace();
		states.toastState.clear();
		// The canvas pins kept in the browser belong to the user signing out
		clearStoredPins();
	}
}

/** What the layout hands to pages: ending the scope, plus the layout's own clean-up. */
export interface SessionState {
	reset(end: ScopeEnd): void;
}

const KEY = Symbol('SessionState');

/**
 * Called by the root layout with its states; `onReset` closes what only the layout holds
 * (drawers, modals, the sign-in form).
 */
export function setSessionState(states: SessionStates, onReset: () => void = () => {}) {
	const session: SessionState = {
		reset(end) {
			resetSessionState(states, end);
			onReset();
		}
	};
	setContext(KEY, session);
	layoutSession = session;
	leaving = false;
	return session;
}

export function getSessionState(): SessionState {
	return getContext<SessionState>(KEY);
}
