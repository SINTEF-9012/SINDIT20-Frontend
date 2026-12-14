// Frontend specifics

export type Workspace = {
	name: string;
	uri: string;
	is_default?: boolean;
};

// Toast messages
export type Toast = {
	id: string;
	title: string;
	message: string;
	logLevel: LogLevel;
};

export type LogLevel = 'debug' | 'info' | 'warning' | 'error';

// 3D Model

export type GLTFModel = { name: string; path: string };

// Backend node types
export type AssetNodeType = 'AbstractAsset';
export type ConnectionNodeType = 'Connection';
export type PropertyNodeType =
	| 'Property'
	| 'AbstractAssetProperty'
	| 'DatabaseProperty'
	| 'StreamingProperty'
	| 'TimeseriesProperty'
	| 'S3ObjectProperty'
	| 'PropertyCollection';
export type KGNodeType = 'SINDITKG';
export type RelationshipNodeType =
	| 'AbstractRelationship'
	| 'ConsistOfRelationship'
	| 'PartOfRelationship'
	| 'ConnectedToRelationship'
	| 'DependsOnRelationship'
	| 'DerivedFromRelationship'
	| 'MonitorsRelationship'
	| 'ControlsRelationship'
	| 'SimulatesRelationship'
	| 'UsesRelationship'
	| 'CommunicatesWithRelationship'
	| 'IsTypeOfRelationship';
export type AllBackendNodeTypes =
	| AssetNodeType
	| ConnectionNodeType
	| PropertyNodeType
	| KGNodeType
	| RelationshipNodeType;

// Connection types
export type ConnectionType = 'MQTT' | 'InfluxDB' | 'S3' | 'PostgreSQL';

// Backend node uris
export type NodeUri = { uri: string };

// Internal position type
type Position = {
	x: number;
	y: number;
};

// Nodes (Assets)
export interface Node {
	id: string;
	nodeName: string;
	description: string;
	position: Position;
}

export interface AbstractAsset extends Node {
	assetProperties?: NodeUri[];
	assetType?: string;
	nodeType: 'AbstractAsset';
}

// A stored property value as the backend returns it: text, a number, a boolean, or a JSON
// record or list
export type StoredValue = string | number | boolean | Record<string, unknown> | unknown[];

export interface Property {
	id: string;
	nodeType: PropertyNodeType;
	propertyName: string;
	description: string;
	propertyDataType?: NodeUri | string;
	propertyUnit?: NodeUri | string;
	propertySemanticID?: NodeUri | string;
	propertyValue?: StoredValue;
	propertyValueTimestamp?: string | number;
	propertyConnection?: NodeUri;
	position?: Position; // Add position for visualization
}

export interface AbstractAssetProperty extends Property {
	nodeType: 'AbstractAssetProperty';
	propertyValue: StoredValue;
}

// A property's connection is optional in the backend; loaded properties may have none.
export interface DatabaseProperty extends Property {
	nodeType: 'DatabaseProperty';
	query?: string;
	propertyIdentifiers?: Record<string, unknown>;
}

export interface StreamingProperty extends Property {
	nodeType: 'StreamingProperty';
	streamingTopic: string;
	streamingPath: string;
	position?: Position; // Add position for visualization
}

export interface TimeseriesProperty extends Omit<DatabaseProperty, 'nodeType'> {
	nodeType: 'TimeseriesProperty';
	timeseriesIdentifiers?: Record<string, unknown>;
	timeseriesRetrievalMethod?: string;
	timeseriesTags?: Record<string, unknown>;
	position?: Position; // Add position for visualization
}

export interface S3ObjectProperty extends Property {
	nodeType: 'S3ObjectProperty';
	bucket: string;
	key: string;
	urlMode?: string; // "upload" or "download"
	position?: Position; // Add position for visualization
}

export interface PropertyCollection extends Property {
	nodeType: 'PropertyCollection';
	collectionProperties: Property[] | NodeUri[];
	position?: Position; // Add position for visualization
}

export interface SINDITKG {
	id: string;
	uri: string;
	label: string;
	assets?: NodeUri[];
	dataConnections?: NodeUri[];
	nodeType: 'SINDITKG';
	position?: Position; // Add position for visualization
}

// Union type for all visualizable nodes (excludes Connection)
export type VisualizableNode =
	| AbstractAsset
	| AbstractAssetProperty
	| DatabaseProperty
	| StreamingProperty
	| TimeseriesProperty
	| S3ObjectProperty
	| PropertyCollection
	| SINDITKG;

export interface Connection {
	id: string;
	nodeType: 'Connection';
	connectionName: string;
	description: string;
	host: string;
	port: number;
	// As the backend stores it: one of the ConnectionTypes the forms offer, or another type
	// (or '') a connection was stored with, kept so the connection stays listed
	connectionType: string;
	isConnected: boolean;
	username?: string;
	passwordPath?: string;
	tokenPath?: string;
	configuration?: Record<string, unknown>;
}

export interface DataspaceManagement {
	id: string;
	nodeType: 'DataspaceManagement';
	label?: string;
	endpoint: string;
	dataspaceDescription?: string;
	authenticationType?: string;
	authenticationKeyPath?: string;
	isActive?: boolean;
	sinditApiBaseUrl?: string;
	sinditWorkspaceUri?: string;
	sinditCallbackKeyPath?: string;
	dataspaceAssets?: NodeUri[];
}

// Links
export interface Link {
	id: string;
	sourceNodeId: string;
	targetNodeId: string;
	linkDirection: LinkDirection;
	linkDescription: string;
	linkWeight: number;
}

export type LinkDirection = 'left' | 'right' | 'none';

// Relationships
export interface AbstractRelationship {
	id: string;
	nodeType: RelationshipNodeType;
	relationshipType: string;
	relationshipDescription?: string;
	relationshipValue?: unknown;
	relationshipUnit?: NodeUri;
	relationshipSemanticID?: NodeUri | string;
	relationshipSource: NodeUri;
	relationshipTarget: NodeUri;
}

export interface ConsistOfRelationship extends AbstractRelationship {
	nodeType: 'ConsistOfRelationship';
	relationshipType: 'consistsOf';
}

export interface PartOfRelationship extends AbstractRelationship {
	nodeType: 'PartOfRelationship';
	relationshipType: 'partOf';
}

export interface ConnectedToRelationship extends AbstractRelationship {
	nodeType: 'ConnectedToRelationship';
	relationshipType: 'connectedTo';
}

export interface DependsOnRelationship extends AbstractRelationship {
	nodeType: 'DependsOnRelationship';
	relationshipType: 'dependsOn';
}

export interface DerivedFromRelationship extends AbstractRelationship {
	nodeType: 'DerivedFromRelationship';
	relationshipType: 'derivedFrom';
}

export interface MonitorsRelationship extends AbstractRelationship {
	nodeType: 'MonitorsRelationship';
	relationshipType: 'monitors';
}

export interface ControlsRelationship extends AbstractRelationship {
	nodeType: 'ControlsRelationship';
	relationshipType: 'controls';
}

export interface SimulatesRelationship extends AbstractRelationship {
	nodeType: 'SimulatesRelationship';
	relationshipType: 'simulates';
}

export interface UsesRelationship extends AbstractRelationship {
	nodeType: 'UsesRelationship';
	relationshipType: 'uses';
}

export interface CommunicatesWithRelationship extends AbstractRelationship {
	nodeType: 'CommunicatesWithRelationship';
	relationshipType: 'communicatesWith';
}

export interface IsTypeOfRelationship extends AbstractRelationship {
	nodeType: 'IsTypeOfRelationship';
	relationshipType: 'isTypeOf';
}

export type Relationship =
	| AbstractRelationship
	| ConsistOfRelationship
	| PartOfRelationship
	| ConnectedToRelationship
	| DependsOnRelationship
	| DerivedFromRelationship
	| MonitorsRelationship
	| ControlsRelationship
	| SimulatesRelationship
	| UsesRelationship
	| CommunicatesWithRelationship
	| IsTypeOfRelationship;

// APIs

// APIs // sindit-backend

// APIs // sindit-backend // metamodel

export type ReturnedDataTypeAllUnits = {
	uri: string;
	prefName: string;
	code: string;
};

export type ReturnedDataTypeSearchUnits = {
	uri: string;
	prefName: string;
	symbol: string;
	code: string;
};

export type ReturnedDataTypeAllDataTypes = {
	uri: string;
	label: string;
};
