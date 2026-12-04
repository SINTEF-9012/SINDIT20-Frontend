import type { getNodesState } from '$lib/components/states/nodes-state.svelte';
import type { getPropertiesState } from '$lib/components/states/properties.svelte';
import type { getConnectionsState } from '$lib/components/states/connections.svelte';
import type {
	AbstractAsset,
	NodeUri,
	PropertyNodeType,
	SINDITKG,
	VisualizableNode
} from '$lib/types';
import { getNodeIdFromBackendUri, getNodeClassTypeFromUri } from '$lib/utils/uri';
import {
	isAssetNodeType,
	isConnectionNodeType,
	isPropertyNodeType,
	isVisualizablePropertyType,
	type BackendNode
} from '$lib/utils/validators';
import { logger } from '$lib/utils/logger';

/**
 * Process and add a single node to appropriate state stores
 */
export function processNode(
	node: BackendNode,
	nodesState: ReturnType<typeof getNodesState>,
	propertiesState: ReturnType<typeof getPropertiesState>,
	connectionsState: ReturnType<typeof getConnectionsState>
): void {
	try {
		const classType = getNodeClassTypeFromUri(node.class_uri);
		const nodeId = getNodeIdFromBackendUri(node.uri);

		if (isAssetNodeType(classType)) {
			processAssetNode(node, nodeId, nodesState);
		} else if (isConnectionNodeType(classType)) {
			processConnectionNode(node, nodeId, connectionsState);
		} else if (isPropertyNodeType(classType)) {
			processPropertyNode(node, nodeId, classType, nodesState, propertiesState);
		} else if (classType === 'SINDITKG') {
			processSINDITKGNode(node, nodeId, nodesState);
		} else {
			logger.warn('Unknown node type encountered', { classType, nodeUri: node.uri });
		}
	} catch (error) {
		logger.error('Error processing node', error, { nodeUri: node.uri });
	}
}

/**
 * The node the canvas stores for a backend node, as the loader builds it, without a position;
 * null for connections and other nodes the canvas doesn't draw.
 */
export function toVisualizableNode(node: BackendNode): VisualizableNode | null {
	const classType = getNodeClassTypeFromUri(node.class_uri);
	const nodeId = getNodeIdFromBackendUri(node.uri);
	if (isAssetNodeType(classType)) return assetNodeObject(node, nodeId);
	if (classType === 'SINDITKG') return sinditKGNodeObject(node, nodeId);
	if (isPropertyNodeType(classType) && isVisualizablePropertyType(classType)) {
		return createPropertyNodeObject(node, nodeId, classType) as unknown as VisualizableNode;
	}
	return null;
}

/**
 * Process an AbstractAsset node
 */
function processAssetNode(
	node: BackendNode,
	nodeId: string,
	nodesState: ReturnType<typeof getNodesState>
): void {
	nodesState.addVisualizableNode(assetNodeObject(node, nodeId));
}

function assetNodeObject(node: BackendNode, nodeId: string): AbstractAsset {
	return {
		id: nodeId,
		nodeName: node.label,
		description: getNodeProperty(node, 'assetDescription', ''),
		nodeType: 'AbstractAsset',
		assetProperties: getNodeProperty<NodeUri[]>(node, 'assetProperties') ?? [],
		assetType: getNodeProperty<string>(node, 'assetType')
	} as AbstractAsset;
}

/**
 * Process a Connection node
 */
function processConnectionNode(
	node: BackendNode,
	nodeId: string,
	connectionsState: ReturnType<typeof getConnectionsState>
): void {
	const description = getNodeProperty(node, 'connectionDescription', '');
	const host = getNodeProperty(node, 'host', '');
	const port = getNodeProperty(node, 'port', 0);
	const type = getNodeProperty(node, 'type', '');
	const isConnected = getNodeProperty(node, 'isConnected', false);

	connectionsState.addConnectionNode(
		nodeId,
		node.label,
		description,
		host,
		port,
		type,
		isConnected
	);
}

/**
 * Process a Property node
 */
function processPropertyNode(
	node: BackendNode,
	nodeId: string,
	classType: PropertyNodeType,
	nodesState: ReturnType<typeof getNodesState>,
	propertiesState: ReturnType<typeof getPropertiesState>
): void {
	// Add to properties state for compatibility; a failure there must not keep the property
	// off the canvas
	try {
		propertiesState.addPropertyNode(classType, node);
	} catch (error) {
		logger.error('Error adding property to the properties state', error, {
			nodeId,
			classType
		});
	}

	// Add visualizable properties to nodes state
	if (isVisualizablePropertyType(classType)) {
		const propertyNode = createPropertyNodeObject(node, nodeId, classType);

		try {
			nodesState.addVisualizableNode(propertyNode);
		} catch (error) {
			logger.error('Error adding visualizable property node', error, {
				nodeId,
				classType
			});
		}
	}
}

/**
 * Process a SINDITKG node
 */
function processSINDITKGNode(
	node: BackendNode,
	nodeId: string,
	nodesState: ReturnType<typeof getNodesState>
): void {
	nodesState.addVisualizableNode(sinditKGNodeObject(node, nodeId));
}

function sinditKGNodeObject(node: BackendNode, nodeId: string): SINDITKG {
	return {
		id: nodeId,
		uri: node.uri,
		label: node.label,
		assets: getNodeProperty<NodeUri[]>(node, 'assets'),
		nodeType: 'SINDITKG'
	};
}

/**
 * Create a property node object for visualization
 */
function createPropertyNodeObject(
	node: BackendNode,
	nodeId: string,
	classType: PropertyNodeType
): Record<string, unknown> {
	// Ensure we always have a propertyName
	const propertyName =
		getNodeProperty(node, 'propertyName') ||
		node.label ||
		nodeId.split('/').pop() ||
		'Unknown Property';

	const propertyNode: Record<string, unknown> = {
		id: nodeId,
		nodeType: classType,
		propertyName,
		description: getNodeProperty(node, 'propertyDescription') ||
		             getNodeProperty(node, 'description', ''),
		propertyDataType: getNodeProperty(node, 'propertyDataType'),
		propertyUnit: getNodeProperty(node, 'propertyUnit'),
		propertySemanticID: getNodeProperty(node, 'propertySemanticID'),
		propertyValue: getNodeProperty(node, 'propertyValue'),
		propertyValueTimestamp: getNodeProperty(node, 'propertyValueTimestamp'),
		propertyConnection: getNodeProperty(node, 'propertyConnection')
	};

	// Add type-specific fields
	if (classType === 'StreamingProperty') {
		propertyNode.streamingTopic = getNodeProperty(node, 'streamingTopic');
		propertyNode.streamingPath = getNodeProperty(node, 'streamingPath');
	} else if (classType === 'DatabaseProperty') {
		propertyNode.query = getNodeProperty(node, 'query');
		propertyNode.propertyIdentifiers = getNodeProperty(node, 'propertyIdentifiers');
	} else if (classType === 'TimeseriesProperty') {
		propertyNode.query = getNodeProperty(node, 'query');
		propertyNode.propertyIdentifiers = getNodeProperty(node, 'propertyIdentifiers');
		propertyNode.timeseriesIdentifiers = getNodeProperty(node, 'timeseriesIdentifiers');
		propertyNode.timeseriesRetrievalMethod = getNodeProperty(node, 'timeseriesRetrievalMethod');
		propertyNode.timeseriesTags = getNodeProperty(node, 'timeseriesTags');
	} else if (classType === 'S3ObjectProperty') {
		propertyNode.bucket = getNodeProperty(node, 'bucket');
		propertyNode.key = getNodeProperty(node, 'key');
		propertyNode.urlMode = getNodeProperty(node, 'urlMode');
	} else if (classType === 'PropertyCollection') {
		propertyNode.collectionProperties = getNodeProperty(node, 'collectionProperties');
	} else if (classType === 'AbstractAssetProperty') {
		propertyNode.propertyValue = getNodeProperty(node, 'propertyValue', '');
	}

	return propertyNode;
}

/**
 * Safely get a property from a node with optional default value
 */
function getNodeProperty<T = unknown>(
	node: BackendNode,
	property: string,
	defaultValue?: T
): T | undefined {
	if (property in node) {
		return node[property] as T;
	}
	return defaultValue;
}
