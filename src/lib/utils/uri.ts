import { env } from '$env/dynamic/public';
import { ConfigError } from '$lib/errors';
import type { NodeUri } from '$lib/types';

/**
 * Get the API base URI from environment configuration.
 * @throws {ConfigError} When API_BASE_URI is not configured
 */
export function getApiBaseUri(): string {
	const apiBaseUri = env.PUBLIC_SINDIT_BACKEND_API_BASE_URI;
	if (!apiBaseUri) {
		throw new ConfigError(
			"API_BASE_URI is undefined. Add PUBLIC_SINDIT_BACKEND_API_BASE_URI variable to '.env'",
			'PUBLIC_SINDIT_BACKEND_API_BASE_URI'
		);
	}
	return apiBaseUri;
}

/**
 * Whether a string is an absolute URI, i.e. starts with a scheme (`http:`, `https:`, `urn:`,
 * `tag:`, ...). Node ids that are absolute URIs are their own backend URI.
 */
export function isAbsoluteUri(value: string): boolean {
	return /^[A-Za-z][A-Za-z0-9+.-]*:/.test(value);
}

/**
 * Convert a node ID to a full backend URI: an absolute URI is returned as is, anything else is
 * read relative to the API base URI.
 * @param nodeId - The node ID to convert
 * @returns Full backend URI
 */
export function getBackendUri(nodeId: string): string {
	if (isAbsoluteUri(nodeId)) {
		return nodeId;
	}
	const apiBaseUri = getApiBaseUri();
	return `${apiBaseUri}${nodeId}`;
}

/**
 * The node ID of a backend URI, such that `getBackendUri` gives the URI back: the part after the
 * API base URI when the URI starts with it, otherwise the URI itself (https:, urn: and http URIs
 * of other namespaces). The URI is kept whole when the part after the base would itself read as
 * an absolute URI, or is empty. A string without a scheme is already a node ID and is returned
 * unchanged.
 * @param uri - The backend URI
 * @returns The node ID for the URI
 */
export function getNodeIdFromBackendUri(uri: string): string {
	const apiBaseUri = getApiBaseUri();
	if (uri.startsWith(apiBaseUri)) {
		const rest = uri.slice(apiBaseUri.length);
		if (rest && !isAbsoluteUri(rest)) return rest;
	}
	return uri;
}

/**
 * The URI of a reference the backend may give as a plain string or as `{ uri }` (linked nodes,
 * semantic ids, data types and units); '' when there is none.
 */
export function linkedUri(link: unknown): string {
	if (typeof link === 'string') return link;
	const uri = (link as Partial<NodeUri> | null | undefined)?.uri;
	return typeof uri === 'string' ? uri : '';
}

/**
 * The name to show for a backend node: its label, or, when it has none (the backend leaves out
 * fields that are None), its node ID, i.e. the part after the API base URI or the full URI
 * (FE-14).
 * @param node - The backend node
 * @returns The label, or the node ID when the label is missing or blank
 */
export function getNodeDisplayName(node: { uri: string; label?: unknown }): string {
	return typeof node.label === 'string' && node.label.trim()
		? node.label
		: getNodeIdFromBackendUri(node.uri);
}

/**
 * Extract node class type from a backend class URI.
 * @param classUri - The class URI (e.g., "urn:samm:sindit.sintef.no:1.0.0#AbstractAsset")
 * @returns The class type name (e.g., "AbstractAsset")
 */
export function getNodeClassTypeFromUri(classUri: string): string {
	const parts = classUri.split('#');
	if (parts.length < 2) {
		throw new ConfigError(`Invalid class URI format: ${classUri}`);
	}
	return parts[1];
}

/**
 * Extract workspace name from a workspace URI.
 * @param workspaceUri - The workspace URI
 * @returns Workspace name
 */
export function getWorkspaceNameFromUri(workspaceUri: string): string {
	const parts = workspaceUri.split('#');
	const workspaceName = parts[1];

	if (!workspaceName) {
		return workspaceUri;
	}

	return workspaceName;
}
