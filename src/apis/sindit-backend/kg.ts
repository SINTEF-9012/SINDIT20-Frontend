import type {
	ConnectionType,
	AbstractAssetProperty,
	DatabaseProperty,
	StreamingProperty,
	TimeseriesProperty,
	S3ObjectProperty,
	Property,
	PropertyCollection,
	NodeUri,
	Relationship,
	RelationshipNodeType,
	StoredValue
} from '$lib/types';
import {
	getBackendUri,
	getNodeIdFromBackendUri,
	getNodeClassTypeFromBackendClassUri
} from '$lib/utils';
import { authenticatedFetch } from '$lib/api-client';
import { linkedUri } from '$lib/utils/uri';
import { fetchAllPages } from '$lib/pagination';
import { nodeExistsError } from '$apis/sindit-backend/create-only';
import { readFailed, requestFailed } from '$apis/sindit-backend/failure';

const API_BASE_URL = '/api/proxy';
const API_BASE_ENDPOINT = `${API_BASE_URL}?endpoint=kg`;

// The fields of a node update, named by the node's URI (or, from older callers, its id)
type NodeUpdate = Record<string, unknown> &
	({ uri: string; id?: string } | { uri?: undefined; id: string });

// A relationship as the backend sends it: `uri` and `class_uri` instead of `id` and `nodeType`
type BackendRelationship = Omit<Relationship, 'id' | 'nodeType'> & {
	uri: string;
	class_uri: string;
};

// A create route's failure: its 409 as a NodeExistsError (X-01), any other with the backend's
// reason or its status (F8.3)
async function createFailed(response: Response, url: string): Promise<Error> {
	return (await nodeExistsError(response, url)) ?? (await requestFailed(response, url));
}

export async function getNodes(depth: number = 1, skip: number = 0, limit: number = 10) {
	const endpoint = 'nodes';
	const url = `${API_BASE_ENDPOINT}/${endpoint}?depth=${depth}&skip=${skip}&limit=${limit}`;
	const response = await authenticatedFetch(url);
	if (!response.ok) {
		throw await readFailed(response, url);
	}
	return response.json();
}

export async function getNode(nodeId: string, depth: number = 1) {
	const endpoint = 'node';
	const uri = getBackendUri(nodeId);
	const url = `${API_BASE_ENDPOINT}/${endpoint}?node_uri=${encodeURIComponent(uri)}&depth=${depth}`;
	const response = await authenticatedFetch(url);
	if (!response.ok) {
		throw await readFailed(response, url);
	}
	return response.json();
}

export async function updateNode(node: NodeUpdate, overwrite: boolean = true) {
	const endpoint = 'node';
	let doOverwrite = 'false';
	if (overwrite) {
		doOverwrite = 'true';
	} else {
		doOverwrite = 'false';
	}
	const url = `${API_BASE_ENDPOINT}/${endpoint}?overwrite=${doOverwrite}`;
	// Resolve URI — prefer node.uri, fall back to node.id for backwards compat
	const resolvedUri = getBackendUri(node.uri ?? node.id);
	// Strip frontend-only fields that backend models don't accept
	const {
		id: _id,
		nodeType: _nodeType,
		position: _position,
		description: _description,
		...nodePayload
	} = node;
	nodePayload.uri = resolvedUri;
	const response = await authenticatedFetch(url, {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json'
		},
		body: JSON.stringify(nodePayload)
	});
	if (!response.ok) {
		throw await requestFailed(response, url);
	}
	return response.json();
}

export async function deleteNode(nodeId: string): Promise<Response> {
	const endpoint = 'node';
	const uri = getBackendUri(nodeId);
	const url = `${API_BASE_ENDPOINT}/${endpoint}?node_uri=${encodeURIComponent(uri)}`;
	const response = await authenticatedFetch(url, {
		method: 'DELETE',
		headers: {
			'Content-Type': 'application/json'
		}
	});
	if (!response.ok) {
		throw await requestFailed(response, url);
	}
	return response;
}

export async function getNodesByClass(
	nodeClass: string,
	depth: number = 1,
	skip: number = 0,
	limit: number = 10
) {
	const endpoint = 'nodes_by_type';
	const url = `${API_BASE_ENDPOINT}/${endpoint}?type_uri=${encodeURIComponent(nodeClass)}&depth=${depth}&skip=${skip}&limit=${limit}`;
	const response = await authenticatedFetch(url);
	if (!response.ok) {
		throw await readFailed(response, url);
	}
	return response.json();
}

/**
 * Fetch ALL nodes from the knowledge graph by automatically handling pagination.
 * This will make multiple requests until all nodes are retrieved.
 *
 * @param depth - Depth of node relations to fetch (default: 1)
 * @param pageSize - Number of nodes to fetch per request (default: 100)
 * @returns Promise resolving to array of all nodes
 */
export async function getAllNodes(depth: number = 1, pageSize: number = 100) {
	// Backend B3.10 fills every page but the last (F8.6)
	return fetchAllPages((d, skip, limit) => getNodes(d, skip, limit), depth, pageSize, {
		shortPageEnds: true
	});
}

/**
 * Fetch ALL nodes of a specific type by automatically handling pagination.
 * This will make multiple requests until all nodes of the type are retrieved.
 *
 * @param nodeClass - The class/type URI of nodes to fetch
 * @param depth - Depth of node relations to fetch (default: 1)
 * @param pageSize - Number of nodes to fetch per request (default: 100)
 * @returns Promise resolving to array of all nodes of the specified type
 */
export async function getAllNodesByClass(
	nodeClass: string,
	depth: number = 1,
	pageSize: number = 100
) {
	return fetchAllPages(
		(d, skip, limit) => getNodesByClass(nodeClass, d, skip, limit),
		depth,
		pageSize,
		{ shortPageEnds: true }
	);
}

export async function createAbstractNode(
	nodeId: string,
	nodeName: string,
	description: string,
	assetType?: string
) {
	const endpoint = 'asset';
	const url = `${API_BASE_ENDPOINT}/${endpoint}`;
	const data: {
		uri: string;
		label: string;
		assetDescription: string;
		assetType?: string;
		assetProperties: NodeUri[];
	} = {
		uri: getBackendUri(nodeId),
		label: nodeName,
		assetDescription: description,
		assetProperties: []
	};
	if (assetType) data.assetType = assetType;
	const response = await authenticatedFetch(url, {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json'
		},
		body: JSON.stringify(data)
	});
	if (!response.ok) {
		throw await createFailed(response, url);
	}
	return response.json();
}

/**
 * Links a property to an asset. Sends only the link, as a partial update that adds it to the
 * asset's properties (`POST /kg/node?overwrite=false`), so the asset's other fields and links
 * written meanwhile stay as stored.
 */
export async function addPropertyToAssetNode(nodeId: string, propertyURI: string) {
	return updateNode({ uri: nodeId, assetProperties: [{ uri: getBackendUri(propertyURI) }] }, false);
}

// A value to send: 0 and false are values; only a missing or empty one is left out
function isPresent(value: unknown): boolean {
	return value !== undefined && value !== null && value !== '';
}

export async function createAbstractPropertyNode(newProperty: AbstractAssetProperty) {
	const endpoint = 'asset_property';
	const url = `${API_BASE_ENDPOINT}/${endpoint}`;
	const data: {
		uri: string;
		label: string;
		propertyName: string;
		propertyDescription: string;
		propertyValue?: StoredValue;
		propertyValueTimestamp?: string | number;
		propertySemanticID?: { uri: string };
		propertyDataType?: { uri: string };
		propertyUnit?: { uri: string };
		propertyConnection?: { uri: string };
	} = {
		uri: getBackendUri(newProperty.id),
		label: newProperty.propertyName,
		propertyName: newProperty.propertyName,
		propertyDescription: newProperty.description
	};
	if (newProperty.propertyConnection?.uri) {
		data.propertyConnection = { uri: getBackendUri(newProperty.propertyConnection.uri) };
	}
	if (isPresent(newProperty.propertyValue)) {
		data.propertyValue = newProperty.propertyValue;
	}
	if (isPresent(newProperty.propertyValueTimestamp)) {
		data.propertyValueTimestamp = newProperty.propertyValueTimestamp;
	}
	if (newProperty.propertySemanticID) {
		const semId = newProperty.propertySemanticID;
		data.propertySemanticID = { uri: typeof semId === 'string' ? semId : semId.uri };
	}
	if (newProperty.propertyDataType) {
		data.propertyDataType = {
			uri: linkedUri(newProperty.propertyDataType)
		};
	}
	if (newProperty.propertyUnit) {
		data.propertyUnit = {
			uri: linkedUri(newProperty.propertyUnit)
		};
	}
	const response = await authenticatedFetch(url, {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json'
		},
		body: JSON.stringify(data)
	});
	if (!response.ok) {
		throw await createFailed(response, url);
	}
	return response.json();
}

// The create form requires a connection for streaming and timeseries properties. The path is
// optional (a message that is a plain number is the value): an empty or blank one is left out,
// as the backend refuses it
export async function createStreamingPropertyNode(
	newProperty: StreamingProperty & { propertyConnection: NodeUri }
) {
	const endpoint = 'streaming_property';
	const url = `${API_BASE_ENDPOINT}/${endpoint}`;
	const data: {
		uri: string;
		label: string;
		propertyName: string;
		propertyDescription: string;
		propertyConnection: { uri: string };
		streamingPath?: string;
		streamingTopic: string;
		propertyValue?: StoredValue;
		propertyValueTimestamp?: string | number;
		propertySemanticID?: { uri: string };
		propertyDataType?: { uri: string };
		propertyUnit?: { uri: string };
	} = {
		uri: getBackendUri(newProperty.id),
		label: newProperty.propertyName,
		propertyName: newProperty.propertyName,
		propertyDescription: newProperty.description,
		propertyConnection: { uri: getBackendUri(newProperty.propertyConnection.uri) },
		streamingTopic: newProperty.streamingTopic
	};
	if (newProperty.streamingPath?.trim()) data.streamingPath = newProperty.streamingPath;
	if (isPresent(newProperty.propertyValue)) data.propertyValue = newProperty.propertyValue;
	if (isPresent(newProperty.propertyValueTimestamp))
		data.propertyValueTimestamp = newProperty.propertyValueTimestamp;
	if (newProperty.propertySemanticID) {
		const semId = newProperty.propertySemanticID;
		data.propertySemanticID = { uri: typeof semId === 'string' ? semId : semId.uri };
	}
	if (newProperty.propertyDataType) {
		data.propertyDataType = {
			uri: linkedUri(newProperty.propertyDataType)
		};
	}
	if (newProperty.propertyUnit) {
		data.propertyUnit = {
			uri: linkedUri(newProperty.propertyUnit)
		};
	}
	const response = await authenticatedFetch(url, {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json'
		},
		body: JSON.stringify(data)
	});
	if (!response.ok) {
		throw await createFailed(response, url);
	}
	return response.json();
}

export async function createTimeseriesPropertyNode(
	newProperty: TimeseriesProperty & { propertyConnection: NodeUri }
) {
	const endpoint = 'timeseries_property';
	const url = `${API_BASE_ENDPOINT}/${endpoint}`;
	const data: {
		uri: string;
		label: string;
		propertyName: string;
		propertyDescription: string;
		propertyConnection: { uri: string };
		query?: string;
		propertyIdentifiers?: Record<string, unknown>;
		timeseriesIdentifiers?: Record<string, unknown>;
		timeseriesRetrievalMethod?: string;
		timeseriesTags?: Record<string, unknown>;
		propertyValue?: StoredValue;
		propertyValueTimestamp?: string | number;
		propertySemanticID?: { uri: string };
		propertyDataType?: { uri: string };
		propertyUnit?: { uri: string };
	} = {
		uri: getBackendUri(newProperty.id),
		label: newProperty.propertyName,
		propertyName: newProperty.propertyName,
		propertyDescription: newProperty.description,
		propertyConnection: { uri: getBackendUri(newProperty.propertyConnection.uri) }
	};
	if (newProperty.query) {
		data.query = newProperty.query;
	}
	if (newProperty.timeseriesIdentifiers) {
		data.timeseriesIdentifiers = newProperty.timeseriesIdentifiers;
	}
	if (newProperty.timeseriesRetrievalMethod) {
		data.timeseriesRetrievalMethod = newProperty.timeseriesRetrievalMethod;
	}
	if (newProperty.timeseriesTags) {
		data.timeseriesTags = newProperty.timeseriesTags;
	}
	if (isPresent(newProperty.propertyValue)) data.propertyValue = newProperty.propertyValue;
	if (isPresent(newProperty.propertyValueTimestamp))
		data.propertyValueTimestamp = newProperty.propertyValueTimestamp;
	if (newProperty.propertySemanticID) {
		const semId = newProperty.propertySemanticID;
		data.propertySemanticID = { uri: typeof semId === 'string' ? semId : semId.uri };
	}
	if (newProperty.propertyDataType) {
		data.propertyDataType = {
			uri: linkedUri(newProperty.propertyDataType)
		};
	}
	if (newProperty.propertyUnit) {
		data.propertyUnit = {
			uri: linkedUri(newProperty.propertyUnit)
		};
	}
	const response = await authenticatedFetch(url, {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json'
		},
		body: JSON.stringify(data)
	});
	if (!response.ok) {
		throw await createFailed(response, url);
	}
	return response.json();
}

export async function createDatabasePropertyNode(newProperty: DatabaseProperty) {
	const endpoint = 'database_property';
	const url = `${API_BASE_ENDPOINT}/${endpoint}`;
	const data: {
		uri: string;
		label: string;
		propertyName: string;
		propertyDescription: string;
		query?: string;
		propertyIdentifiers?: Record<string, unknown>;
		propertyConnection?: { uri: string };
		propertyValue?: StoredValue;
		propertyValueTimestamp?: string | number;
		propertySemanticID?: { uri: string };
		propertyDataType?: { uri: string };
		propertyUnit?: { uri: string };
	} = {
		uri: getBackendUri(newProperty.id),
		label: newProperty.propertyName,
		propertyName: newProperty.propertyName,
		propertyDescription: newProperty.description
	};
	if (newProperty.query) data.query = newProperty.query;
	if (newProperty.propertyIdentifiers) data.propertyIdentifiers = newProperty.propertyIdentifiers;
	if (newProperty.propertyConnection?.uri) {
		data.propertyConnection = { uri: getBackendUri(newProperty.propertyConnection.uri) };
	}
	if (isPresent(newProperty.propertyValue)) data.propertyValue = newProperty.propertyValue;
	if (isPresent(newProperty.propertyValueTimestamp))
		data.propertyValueTimestamp = newProperty.propertyValueTimestamp;
	if (newProperty.propertySemanticID) {
		const semId = newProperty.propertySemanticID;
		data.propertySemanticID = { uri: typeof semId === 'string' ? semId : semId.uri };
	}
	if (newProperty.propertyDataType)
		data.propertyDataType = { uri: linkedUri(newProperty.propertyDataType) };
	if (newProperty.propertyUnit) data.propertyUnit = { uri: linkedUri(newProperty.propertyUnit) };
	const response = await authenticatedFetch(url, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify(data)
	});
	if (!response.ok) {
		throw await createFailed(response, url);
	}
	return response.json();
}

export async function createS3PropertyNode(newProperty: S3ObjectProperty) {
	const endpoint = 's3_object';
	const url = `${API_BASE_ENDPOINT}/${endpoint}`;
	const data: {
		uri: string;
		label: string;
		propertyName: string;
		propertyDescription: string;
		bucket: string;
		key: string;
		urlMode?: string;
		propertyConnection?: { uri: string };
		propertyValue?: StoredValue;
		propertyValueTimestamp?: string | number;
		propertySemanticID?: { uri: string };
		propertyDataType?: { uri: string };
		propertyUnit?: { uri: string };
	} = {
		uri: getBackendUri(newProperty.id),
		label: newProperty.propertyName,
		propertyName: newProperty.propertyName,
		propertyDescription: newProperty.description,
		bucket: newProperty.bucket,
		key: newProperty.key
	};
	if (newProperty.urlMode) data.urlMode = newProperty.urlMode;
	if (newProperty.propertyConnection?.uri) {
		data.propertyConnection = { uri: getBackendUri(newProperty.propertyConnection.uri) };
	}
	if (isPresent(newProperty.propertyValue)) data.propertyValue = newProperty.propertyValue;
	if (isPresent(newProperty.propertyValueTimestamp))
		data.propertyValueTimestamp = newProperty.propertyValueTimestamp;
	if (newProperty.propertySemanticID) {
		const semId = newProperty.propertySemanticID;
		data.propertySemanticID = { uri: typeof semId === 'string' ? semId : semId.uri };
	}
	if (newProperty.propertyDataType)
		data.propertyDataType = { uri: linkedUri(newProperty.propertyDataType) };
	if (newProperty.propertyUnit) data.propertyUnit = { uri: linkedUri(newProperty.propertyUnit) };
	const response = await authenticatedFetch(url, {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json'
		},
		body: JSON.stringify(data)
	});
	if (!response.ok) {
		throw await createFailed(response, url);
	}
	return response.json();
}

export async function createSINDITKGNode(
	uri: string,
	label: string,
	assetIds?: string[],
	connectionIds?: string[]
) {
	const endpoint = 'sindit_kg';
	const url = `${API_BASE_ENDPOINT}/${endpoint}`;
	const data: {
		uri: string;
		label: string;
		assets?: NodeUri[];
		dataConnections?: NodeUri[];
	} = {
		uri: getBackendUri(uri),
		label
	};
	if (assetIds && assetIds.length > 0) {
		data.assets = assetIds.map((id) => ({ uri: getBackendUri(id) }));
	}
	if (connectionIds && connectionIds.length > 0) {
		data.dataConnections = connectionIds.map((id) => ({ uri: getBackendUri(id) }));
	}
	const response = await authenticatedFetch(url, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify(data)
	});
	if (!response.ok) {
		throw await createFailed(response, url);
	}
	return response.json();
}

/** A collection to create; an entry is a reference, a property, or a plain id or URI string. */
export type NewPropertyCollection = Omit<PropertyCollection, 'collectionProperties'> & {
	collectionProperties?: (Property | NodeUri | string)[];
};

export async function createPropertyCollectionNode(newProperty: NewPropertyCollection) {
	const endpoint = 'property_collection';
	const url = `${API_BASE_ENDPOINT}/${endpoint}`;
	const data: {
		uri: string;
		label: string;
		propertyName: string;
		propertyDescription: string;
		collectionProperties: (Property | NodeUri)[];
		propertyValue?: StoredValue;
		propertyValueTimestamp?: string | number;
		propertySemanticID?: { uri: string };
		propertyDataType?: { uri: string };
		propertyUnit?: { uri: string };
	} = {
		uri: getBackendUri(newProperty.id),
		label: newProperty.propertyName,
		propertyName: newProperty.propertyName,
		propertyDescription: newProperty.description,
		collectionProperties: newProperty.collectionProperties
			? newProperty.collectionProperties.map((p) =>
					typeof p === 'string'
						? { uri: getBackendUri(p) }
						: 'uri' in p
							? p
							: { uri: getBackendUri(p.id) }
				)
			: []
	};
	if (isPresent(newProperty.propertyValue)) data.propertyValue = newProperty.propertyValue;
	if (isPresent(newProperty.propertyValueTimestamp))
		data.propertyValueTimestamp = newProperty.propertyValueTimestamp;
	if (newProperty.propertySemanticID) {
		const semId = newProperty.propertySemanticID;
		data.propertySemanticID = { uri: typeof semId === 'string' ? semId : semId.uri };
	}
	if (newProperty.propertyDataType)
		data.propertyDataType = { uri: linkedUri(newProperty.propertyDataType) };
	if (newProperty.propertyUnit) data.propertyUnit = { uri: linkedUri(newProperty.propertyUnit) };
	const response = await authenticatedFetch(url, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify(data)
	});
	if (!response.ok) {
		throw await createFailed(response, url);
	}
	return response.json();
}

export async function createConnectionNode(
	id: string,
	connectionName: string,
	description: string,
	host: string,
	port: number,
	connectionType: ConnectionType,
	username?: string,
	passwordPath?: string,
	tokenPath?: string,
	configuration?: Record<string, unknown>
) {
	const endpoint = 'connection';
	const url = `${API_BASE_ENDPOINT}/${endpoint}`;
	const data: Record<string, unknown> = {
		uri: getBackendUri(id),
		label: connectionName,
		connectionDescription: description,
		host: host,
		port: port,
		type: connectionType
	};
	if (username) data.username = username;
	if (passwordPath) data.passwordPath = passwordPath;
	if (tokenPath) data.tokenPath = tokenPath;
	if (configuration && Object.keys(configuration).length > 0) data.configuration = configuration;
	const response = await authenticatedFetch(url, {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json'
		},
		body: JSON.stringify(data)
	});
	if (!response.ok) {
		throw await createFailed(response, url);
	}
	return response.json();
}

// Relationship APIs

/**
 * Fetch relationships with pagination.
 *
 * @param skip - Number of relationships to skip (default: 0)
 * @param limit - Number of relationships to fetch (default: 10)
 * @returns Promise resolving to paginated relationships
 */
export async function getRelationships(skip: number = 0, limit: number = 10) {
	const endpoint = 'relationship';
	const url = `${API_BASE_ENDPOINT}/${endpoint}?skip=${skip}&limit=${limit}`;
	const response = await authenticatedFetch(url);
	if (!response.ok) {
		throw await readFailed(response, url);
	}
	return response.json();
}

/**
 * Fetch ALL relationships by automatically handling pagination.
 * This will make multiple requests until all relationships are retrieved.
 *
 * @param pageSize - Number of relationships to fetch per request (default: 100)
 * @returns Promise resolving to array of all relationships
 */
export async function getAllRelationships(pageSize: number = 100): Promise<Relationship[]> {
	const raw = await fetchAllPages(
		(d, skip, limit) => getRelationships(skip, limit),
		1, // depth is not used for relationships, pass dummy value
		pageSize,
		{ shortPageEnds: true }
	);
	// Map backend fields (uri, class_uri) to frontend fields (id, nodeType)
	return (raw as BackendRelationship[]).map((rel) => ({
		...rel,
		id: getNodeIdFromBackendUri(rel.uri),
		nodeType: getNodeClassTypeFromBackendClassUri(rel.class_uri) as RelationshipNodeType
	}));
}

/**
 * Fetch relationships for a specific node.
 *
 * @param nodeId - The node ID to fetch relationships for
 * @returns Promise resolving to array of relationships
 */
export async function getRelationshipsByNode(nodeId: string): Promise<Relationship[]> {
	const endpoint = 'relationship_by_node';
	const uri = getBackendUri(nodeId);
	const url = `${API_BASE_ENDPOINT}/${endpoint}?node_uri=${encodeURIComponent(uri)}`;
	const response = await authenticatedFetch(url);
	if (!response.ok) {
		throw await readFailed(response, url);
	}
	return response.json();
}

/**
 * Create a new relationship between two assets.
 *
 * @param relationship - The relationship object to create
 * @returns Promise resolving to the created relationship
 */
export async function createRelationship(relationship: Relationship) {
	const endpoint = 'relationship';
	const url = `${API_BASE_ENDPOINT}/${endpoint}`;
	// Transform payload to match backend RDFModel: use uri instead of id, strip frontend-only fields
	const {
		id,
		nodeType: _nodeType,
		class_uri: _classUri,
		...fields
	} = relationship as Relationship & { class_uri?: string };
	const relPayload: Record<string, unknown> = fields;
	if (id) relPayload.uri = getBackendUri(id);
	// Do NOT send class_uri — backend sets it from AbstractRelationship.CLASS_URI automatically
	const response = await authenticatedFetch(url, {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json'
		},
		body: JSON.stringify(relPayload)
	});
	if (!response.ok) {
		throw await requestFailed(response, url);
	}
	return response.json();
}

export async function deleteRelationship(relationshipId: string): Promise<void> {
	const endpoint = 'relationship';
	const uri = getBackendUri(relationshipId);
	const url = `${API_BASE_ENDPOINT}/${endpoint}?relationship_uri=${encodeURIComponent(uri)}`;
	const response = await authenticatedFetch(url, { method: 'DELETE' });
	if (!response.ok) {
		throw await requestFailed(response, url);
	}
}

// Experimental /kg/stream API - REMOVED
// The streaming API endpoint is experimental and has been removed from the frontend
