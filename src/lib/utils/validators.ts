import type {
	AssetNodeType,
	ConnectionNodeType,
	PropertyNodeType,
	KGNodeType,
	AllBackendNodeTypes,
	ConnectionType,
	NodeUri
} from '$lib/types';
import { connectionTypes } from '$lib/stores';

/**
 * Type guard to check if a value is a NodeUri
 */
export function isNodeUri(value: unknown): value is NodeUri {
	return (
		typeof value === 'object' &&
		value !== null &&
		'uri' in value &&
		typeof (value as NodeUri).uri === 'string'
	);
}

/**
 * Type guard to check if a node type is an AssetNodeType
 */
export function isAssetNodeType(nodeType: string): nodeType is AssetNodeType {
	return nodeType === 'AbstractAsset';
}

/**
 * Type guard to check if a node type is a ConnectionNodeType
 */
export function isConnectionNodeType(nodeType: string): nodeType is ConnectionNodeType {
	return nodeType === 'Connection';
}

/**
 * Type guard to check if a node type is a PropertyNodeType
 */
export function isPropertyNodeType(nodeType: string): nodeType is PropertyNodeType {
	const propertyTypes: PropertyNodeType[] = [
		'Property',
		'AbstractAssetProperty',
		'DatabaseProperty',
		'StreamingProperty',
		'TimeseriesProperty',
		'S3ObjectProperty',
		'PropertyCollection'
	];
	return propertyTypes.includes(nodeType as PropertyNodeType);
}

/**
 * Type guard to check if a node type is a KGNodeType
 */
export function isKGNodeType(nodeType: string): nodeType is KGNodeType {
	return nodeType === 'SINDITKG';
}

/**
 * Property types the canvas draws as nodes. One list for loading, the implicit links, names
 * and the right panel's choices, so a type the panel can create also survives a reload.
 */
export const VISUALIZABLE_PROPERTY_TYPES = [
	'AbstractAssetProperty',
	'DatabaseProperty',
	'StreamingProperty',
	'TimeseriesProperty',
	'S3ObjectProperty',
	'PropertyCollection'
] as const satisfies readonly PropertyNodeType[];

export type VisualizablePropertyType = (typeof VISUALIZABLE_PROPERTY_TYPES)[number];

/**
 * Type guard to check if a node type is visualizable (can be displayed on canvas)
 */
export function isVisualizablePropertyType(
	nodeType: unknown
): nodeType is VisualizablePropertyType {
	return (VISUALIZABLE_PROPERTY_TYPES as readonly unknown[]).includes(nodeType);
}

/**
 * Type guard for backend node with required fields. The label is optional: the backend leaves
 * out fields that are None (FE-14).
 */
export interface BackendNode {
	uri: string;
	class_uri: string;
	label?: string | null;
	[key: string]: unknown;
}

/**
 * Check if a value is a valid backend node
 */
export function isBackendNode(value: unknown): value is BackendNode {
	return (
		typeof value === 'object' &&
		value !== null &&
		'uri' in value &&
		'class_uri' in value &&
		typeof (value as BackendNode).uri === 'string' &&
		typeof (value as BackendNode).class_uri === 'string' &&
		((value as BackendNode).label == null || typeof (value as BackendNode).label === 'string')
	);
}

/** A connection type the connection forms offer */
export function isConnectionType(value: unknown): value is ConnectionType {
	return typeof value === 'string' && (connectionTypes as string[]).includes(value);
}

/** A connection's fields as both connection loaders keep them */
export interface ConnectionFields {
	description: string;
	host: string;
	port: number;
	type: ConnectionType;
	isConnected: boolean;
}

function readPort(value: unknown): number {
	if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
	if (typeof value === 'string' && value.trim() !== '') {
		const port = Number(value);
		return Number.isFinite(port) ? port : 0;
	}
	return 0;
}

/**
 * Reads a connection's fields from a backend node. A field of the wrong kind gets its default
 * (text '', port 0, isConnected false); a port given as numeric text is read as a number; valid
 * 0 and false are kept. A type the forms don't offer is kept as the backend stored it, so the
 * connection stays listed with its type shown; a missing type is ''.
 */
export function readConnectionFields(node: Record<string, unknown>): ConnectionFields {
	const text = (value: unknown) => (typeof value === 'string' ? value : '');
	return {
		description: text(node.connectionDescription),
		host: text(node.host),
		port: readPort(node.port),
		// Unknown or missing types stay as stored (see above); ConnectionType names only the known ones
		type: text(node.type) as ConnectionType,
		isConnected: typeof node.isConnected === 'boolean' ? node.isConnected : false
	};
}

/**
 * Validate if a string is a valid URI format
 */
export function isValidUri(uri: string): boolean {
	try {
		// Check if it's a valid URL or URN
		return uri.startsWith('http://') || uri.startsWith('https://') || uri.startsWith('urn:');
	} catch {
		return false;
	}
}

/**
 * Assert that a value is defined (not null or undefined)
 */
export function assertDefined<T>(
	value: T | null | undefined,
	message?: string
): asserts value is T {
	if (value === null || value === undefined) {
		throw new Error(message || 'Value is null or undefined');
	}
}

/**
 * Check if an object has a specific property with type checking
 */
export function hasProperty<T extends object, K extends PropertyKey>(
	obj: T,
	key: K
): obj is T & Record<K, unknown> {
	return key in obj;
}
