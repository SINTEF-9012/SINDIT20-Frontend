import type { Workspace } from '$lib/types';
import type { getNodesState } from '$lib/components/states/nodes-state.svelte';
import type { getPropertiesState } from '$lib/components/states/properties.svelte';
import type { getConnectionsState } from './components/states/connections.svelte';
import { getWorkspace } from '$apis/sindit-backend/workspace';
import {
	selectedWorkspace,
	isWorkspaceSelected,
	backendNodesData,
	backendHealth,
	isBackendRunning
} from '$lib/stores';
import { backendHealthCheck as backendHealthCheckQuery } from '$apis/sindit-backend/connection';
import { PropertyFetcher } from '$lib/utils/property-fetcher';
import { processNode } from '$lib/utils/node-processor';
import { getWorkspaceNameFromUri } from '$lib/utils/uri';
import { isBackendNode, type BackendNode } from '$lib/utils/validators';
import { logger } from '$lib/utils/logger';
import { loadFailureText } from '$lib/errors';
import {
	beginTabWorkspaceScope,
	currentScope,
	isCurrentOrTabScope,
	isCurrentScope,
	sessionScope,
	setWorkspaceUnconfirmed
} from '$lib/session-state';
import { fitsHeader, setTabWorkspace, tabWorkspaceUri } from '$lib/tab-workspace';
import { derived, writable, type Readable } from 'svelte/store';

// Re-export URI utilities for backward compatibility
export {
	getBackendUri,
	getNodeIdFromBackendUri,
	getNodeClassTypeFromUri as getNodeClassTypeFromBackendClassUri
} from '$lib/utils/uri';

/**
 * Add nodes from backend to application state stores
 * @param nodes - Raw nodes from backend API
 * @param nodesState - Nodes state store
 * @param propertiesState - Properties state store
 * @param connectionsState - Connections state store
 * @param isCurrent - Whether the caller still wants the nodes; checked, together with the
 *   session scope, after the property fetch: if either changed meanwhile, nothing more is
 *   written (FE-05)
 * @param beforeWrite - Called once the nodes are ready, right before they are written to the
 *   states (e.g. to clear the graph shown until then, FE-26)
 * @returns How many referenced properties could not be fetched (the nodes are written
 *   without them)
 */
export async function addNodesToStates(
	nodes: unknown[],
	nodesState: ReturnType<typeof getNodesState>,
	propertiesState: ReturnType<typeof getPropertiesState>,
	connectionsState: ReturnType<typeof getConnectionsState>,
	isCurrent: () => boolean = () => true,
	beforeWrite: () => void = () => {}
): Promise<{ failedProperties: number; failureReason: string }> {
	const scope = currentScope();
	// Validate and filter to backend nodes only
	const validNodes = nodes.filter(isBackendNode);

	if (validNodes.length === 0) {
		logger.warn('No valid backend nodes to process');
		beforeWrite();
		// An empty graph is data too: the inspector must not keep showing the last one (FE-27)
		backendNodesData.set([]);
		return { failedProperties: 0, failureReason: '' };
	}

	logger.info('Processing nodes from backend', { count: validNodes.length });

	// Populate cache with all loaded nodes to avoid redundant fetches
	const propertyFetcher = new PropertyFetcher({ maxIterations: 3, depth: 1 });
	propertyFetcher.populateCache(validNodes);

	// Only fetch properties that aren't already in the loaded nodes
	const fetchedProperties = await propertyFetcher.fetchAllProperties(validNodes);
	// Signed out, switched workspace or no longer wanted while the properties loaded
	if (!isCurrentScope(scope) || !isCurrent()) return { failedProperties: 0, failureReason: '' };
	beforeWrite();

	// Deduplicate by URI: create a map of all nodes
	const nodeMap = new Map<string, BackendNode>();
	for (const node of validNodes) {
		nodeMap.set(node.uri, node);
	}
	for (const node of fetchedProperties) {
		if (!nodeMap.has(node.uri)) {
			nodeMap.set(node.uri, node);
		}
	}

	// Convert map back to array
	const allNodes = Array.from(nodeMap.values());
	backendNodesData.set(allNodes);

	logger.info('Processing all nodes including fetched properties', {
		total: allNodes.length,
		fetched: fetchedProperties.length
	});

	// Process each node and add to appropriate state
	allNodes.forEach((node) => {
		processNode(node, nodesState, propertiesState, connectionsState);
	});
	return {
		failedProperties: propertyFetcher.failedCount,
		failureReason: propertyFetcher.failureReason
	};
}

/**
 * Convert workspace URI to Workspace object
 * @param workspaceUri - Workspace URI (string or object with uri field)
 * @returns Workspace object with name and uri
 */
export function getWorkspaceDictFromUri(
	workspaceUri: string | { uri: string } | unknown
): Workspace {
	// Handle case where workspaceUri might be an object instead of a string
	const uriString =
		typeof workspaceUri === 'string'
			? workspaceUri
			: workspaceUri && typeof workspaceUri === 'object' && 'uri' in workspaceUri
				? (workspaceUri as { uri: string }).uri
				: String(workspaceUri);

	const workspaceName = getWorkspaceNameFromUri(uriString);
	return {
		name: workspaceName,
		uri: uriString
	};
}

// Lookups of the active workspace, numbered: only the latest one writes the stores, so an
// older answer (or failure) can't overwrite a newer one
let workspaceLookups = 0;
let latestWorkspaceLookup: Promise<Workspace> = Promise.resolve({ name: '', uri: '' });

/**
 * Get this tab's workspace from the backend (`GET /ws/get` with the tab's `X-Workspace`; a tab
 * without one gets the default workspace, which becomes its own) and update stores
 * @returns Current workspace object; an empty one, with the stores left as they are, if the
 *   session scope changed (sign-out, workspace switch) while the request ran. A lookup that a
 *   later one superseded leaves the stores to it and returns its result.
 */
export function getCurrentWorkspace(): Promise<Workspace> {
	const id = ++workspaceLookups;
	lookupRunning.set(true);
	const lookup = lookUpCurrentWorkspace(id);
	latestWorkspaceLookup = lookup;
	const settled = () => {
		if (id === workspaceLookups) lookupRunning.set(false);
	};
	lookup.then(settled, settled);
	return lookup;
}

const lookupRunning = writable(false);
/** Whether a lookup of the active workspace is running (until the latest one settles). */
export const workspaceLookupRunning: Readable<boolean> = { subscribe: lookupRunning.subscribe };

// The reason with the session scope it was found in: a new scope (sign-out, workspace switch)
// has not failed yet
const lookupFailure = writable({ scope: -1, reason: '' });
/**
 * Why the latest lookup of the active workspace in this session scope failed (F9.1); '' when it
 * answered (also when the answer named no workspace), or none ran since the scope began.
 */
export const workspaceLookupFailure: Readable<string> = derived(
	[lookupFailure, sessionScope],
	([failure, scope]) => (failure.scope === scope ? failure.reason : '')
);

async function lookUpCurrentWorkspace(id: number): Promise<Workspace> {
	const scope = currentScope();
	// Without a workspace the lookup reads the default, which becomes the tab's
	const first = tabWorkspaceUri() === null;
	try {
		const response = await getWorkspace();
		// An answer for an earlier session or workspace: the stores belong to the new one
		if (!isCurrentOrTabScope(scope)) return { name: '', uri: '' };
		// A later lookup speaks for the stores (it never rejects)
		if (id !== workspaceLookups) return latestWorkspaceLookup;
		lookupFailure.set({ scope: currentScope(), reason: '' });

		// A workspace object with name and uri, or the legacy format with workspace_uri
		const named =
			response && typeof response === 'object' && 'name' in response && 'uri' in response
				? (response as Workspace)
				: response?.workspace_uri
					? getWorkspaceDictFromUri(response.workspace_uri)
					: null;
		const name = typeof named?.name === 'string' ? named.name : '';
		const uri = typeof named?.uri === 'string' ? named.uri : '';
		// The tab's workspace from now on (the one it named, or the default for a tab without
		// one); only with a name and a URI the tab can send (X-06)
		if (!name || !fitsHeader(uri)) {
			// No workspace confirmed: a refusal of writes after an unconfirmed switch stays
			selectedWorkspace.set('');
			isWorkspaceSelected.set(false);
			logger.warn('No workspace selected');
			return { name: '', uri: '' };
		}
		// The tab's first workspace: answers to what it sent without one are dropped (a new
		// scope; pages load again). The lookup's own caller gets the workspace
		if (first && tabWorkspaceUri() === null) beginTabWorkspaceScope();
		setTabWorkspace(uri);
		selectedWorkspace.set(name);
		isWorkspaceSelected.set(true);
		// The active workspace is known again (after a switch whose outcome was unknown)
		setWorkspaceUnconfirmed(false);
		logger.info('Current workspace loaded', { workspaceName: name });
		return { ...named, name, uri } as Workspace;
	} catch (error) {
		if (!isCurrentOrTabScope(scope)) return { name: '', uri: '' };
		if (id !== workspaceLookups) return latestWorkspaceLookup;
		logger.error('Failed to get current workspace', error);
		lookupFailure.set({ scope: currentScope(), reason: loadFailureText(error) });
		selectedWorkspace.set('');
		isWorkspaceSelected.set(false);
		return { name: '', uri: '' };
	}
}

/**
 * Update a specific node in the backend nodes data store
 * @param node2update - Node with updates to apply
 */
export async function updateBackendNodesData(node2update: BackendNode): Promise<void> {
	backendNodesData.update((nodes) => {
		return nodes.map((node) => {
			if (isBackendNode(node) && node.uri === node2update.uri) {
				return node2update;
			}
			return node;
		});
	});
}

/**
 * Check backend readiness and update its status: running only when the backend and its
 * database answer (F8.5)
 */
export function checkBackendRunningStatus(): void {
	backendHealthCheckQuery()
		.catch(() => 'unreachable' as const)
		.then((health) => {
			backendHealth.set(health);
			isBackendRunning.set(health === 'healthy');
		});
}
