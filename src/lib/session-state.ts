import { getContext, setContext } from 'svelte';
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
	createNodeMode,
	isWorkspaceSelected,
	rightPanelState,
	selectedLinkId,
	selectedNodeId,
	selectedNodes,
	selectedWorkspace
} from '$lib/stores';

// The data the page shows belongs to one signed-in session and one active workspace: its
// scope. Every sign-out (also a forced one after a 401) and every workspace switch starts a
// new scope (FE-04, FE-05). Code that writes an answer into the shared stores after an await
// notes the scope before the request and drops the answer if the scope has changed since.
let scope = 0;

/** The current scope; note it before a request whose answer is written into the stores. */
export function currentScope(): number {
	return scope;
}

/** Whether `noted` (from `currentScope()`) is still the current scope. */
export function isCurrentScope(noted: number): boolean {
	return noted === scope;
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
 * Why the scope ends: `sign-out` also forgets the active workspace and the messages shown;
 * `workspace` keeps both (the switch sets the new workspace once the backend has switched).
 */
export type ScopeEnd = 'sign-out' | 'workspace';

/**
 * Starts a new scope and clears everything the previous one left: graph, properties,
 * connections, links, dataspaces, the inspector data, the load marker, selections, the
 * right panel and pending create modes. Answers to requests started before are dropped.
 */
export function resetSessionState(states: SessionStates, end: ScopeEnd): void {
	scope++;
	states.nodesState.deleteAllNodes();
	states.propertiesState.deleteAllProperties();
	states.connectionsState.deleteAllConnections();
	states.linksState.links.set([]);
	states.linksState.relationships.set([]);
	states.dataspacesState.dataspaces.set([]);
	backendNodesData.set([]);
	canvasDataLoadedForWorkspace.set('');
	selectedNodes.set([]);
	selectedNodeId.set('');
	selectedLinkId.set('');
	createNodeMode.set(false);
	createLinkMode.set(false);
	rightPanelState.set({ type: null, mode: 'create' });
	if (end === 'sign-out') {
		selectedWorkspace.set('');
		isWorkspaceSelected.set(false);
		states.toastState.clear();
	}
}

/** What the layout hands to pages: ending the scope, plus the layout's own clean-up. */
export interface SessionState {
	reset(end: ScopeEnd): void;
}

const KEY = Symbol('SessionState');

/**
 * Called by the root layout with its states; `onReset` closes what only the layout holds
 * (drawers, modals).
 */
export function setSessionState(states: SessionStates, onReset: () => void = () => {}) {
	const session: SessionState = {
		reset(end) {
			resetSessionState(states, end);
			onReset();
		}
	};
	setContext(KEY, session);
	return session;
}

export function getSessionState(): SessionState {
	return getContext<SessionState>(KEY);
}
