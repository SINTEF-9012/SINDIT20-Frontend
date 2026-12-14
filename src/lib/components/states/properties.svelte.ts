import { getContext, setContext } from 'svelte';
import { getBackendUri, getNodeDisplayName, linkedUri } from '$lib/utils/uri';
import { writable, get } from 'svelte/store';
import { getToastState } from './toast-state.svelte';
import { failureText } from '$lib/errors';
import type {
	Property,
	AbstractAssetProperty,
	DatabaseProperty,
	StreamingProperty,
	TimeseriesProperty,
	S3ObjectProperty,
	PropertyCollection,
	PropertyNodeType,
	NodeUri
} from '$lib/types';
import {
	createAbstractPropertyNode as createAbstractAssetPropertyQuery,
	createStreamingPropertyNode as createStreamingPropertyQuery,
	createS3PropertyNode as createS3PropertyQuery,
	addPropertyToAssetNode as addPropertyToAssetNodeQuery,
	updateNode as updateNodeQuery
} from '$apis/sindit-backend/kg';

/**
 * A property node as the loader hands it on. The backend leaves out every field that has no
 * value (all of them are optional in its property models), so only the URI is always there.
 */
type LoadedPropertyNode = LoadedDatabaseProperty & {
	streamingTopic?: string;
	streamingPath?: string;
	bucket?: string;
	key?: string;
	collectionProperties?: PropertyCollection['collectionProperties'];
};

/** The fields the new-property form gives `createProperty`. */
export type NewPropertyInput = {
	propertyName: string;
	description: string;
	propertyDataType: NodeUri;
	propertyUnit: NodeUri;
	propertyConnection: NodeUri;
	streamingTopic: string;
	streamingPath: string;
	propertyValue?: string;
};

/** A database or timeseries property as the backend returns it. */
type LoadedDatabaseProperty = {
	uri: string;
	label?: string;
	propertyName?: string;
	propertyDescription?: string;
	description?: string;
	propertyDataType?: NodeUri | string;
	propertyUnit?: NodeUri | string;
	propertySemanticID?: NodeUri | string;
	propertyConnection?: NodeUri;
	propertyValue?: Property['propertyValue'];
	propertyValueTimestamp?: Property['propertyValueTimestamp'];
	query?: string;
	propertyIdentifiers?: DatabaseProperty['propertyIdentifiers'];
	timeseriesIdentifiers?: TimeseriesProperty['timeseriesIdentifiers'];
	timeseriesRetrievalMethod?: string;
	timeseriesTags?: TimeseriesProperty['timeseriesTags'];
};

/** The description of a loaded property: the backend's field, or the frontend's, or none. */
function loadedDescription(node: LoadedDatabaseProperty): string {
	return node.propertyDescription ?? node.description ?? '';
}

/** The connection reference of a property, left out when the property has none. */
function connectionRef(connectionURI?: string): { propertyConnection?: NodeUri } {
	return connectionURI ? { propertyConnection: { uri: connectionURI } } : {};
}

export class Properties {
	properties = writable<Property[]>([]); // PropertyNodes
	private toastState: ReturnType<typeof getToastState>;

	constructor() {
		this.toastState = getToastState();
	}

	destroy() {
		this.properties.set([]);
		this.toastState.destroy();
	}

	// Streaming functionality removed - the /kg/stream API is experimental

	private propertyObject(
		propertyName: string,
		description: string,
		propertyDataTypeURI?: string,
		propertyUnitURI?: string,
		id?: string,
		propertyValue?: Property['propertyValue'],
		propertyValueTimestamp?: Property['propertyValueTimestamp']
	): Property {
		if (!id) {
			id = crypto.randomUUID();
		}
		return {
			id,
			nodeType: 'Property',
			propertyName,
			description,
			propertyDataType: {
				uri: propertyDataTypeURI ?? ''
			},
			propertyUnit: {
				uri: propertyUnitURI ?? ''
			},
			propertyValue,
			propertyValueTimestamp
		};
	}

	private abstractAssetPropertyObject(
		propertyName: string,
		description: string,
		propertyDataTypeURI: string | undefined,
		propertyUnitURI: string | undefined,
		id?: string,
		propertyValue?: Property['propertyValue'],
		propertyValueTimestamp?: Property['propertyValueTimestamp']
	): AbstractAssetProperty {
		const property = this.propertyObject(
			propertyName,
			description,
			propertyDataTypeURI,
			propertyUnitURI,
			id,
			propertyValue,
			propertyValueTimestamp
		);
		return {
			...property,
			nodeType: 'AbstractAssetProperty',
			propertyValue: propertyValue ?? ''
		};
	}

	private databasePropertyObject(
		query: string | undefined,
		propertyName: string,
		description: string,
		propertyDataTypeURI: string | undefined,
		propertyUnitURI: string | undefined,
		connectionURI: string | undefined,
		id?: string,
		propertyValue?: Property['propertyValue'],
		propertyValueTimestamp?: Property['propertyValueTimestamp'],
		propertyIdentifiers?: DatabaseProperty['propertyIdentifiers']
	): DatabaseProperty {
		const property = this.propertyObject(
			propertyName,
			description,
			propertyDataTypeURI,
			propertyUnitURI,
			id,
			propertyValue,
			propertyValueTimestamp
		);
		return {
			...property,
			nodeType: 'DatabaseProperty',
			...connectionRef(connectionURI),
			query,
			propertyIdentifiers
		};
	}

	private streamingPropertyObject(
		streamingTopic: string,
		streamingPath: string,
		propertyName: string,
		description: string,
		propertyDataTypeURI: string | undefined,
		propertyUnitURI: string | undefined,
		connectionURI: string | undefined,
		id?: string,
		propertyValue?: Property['propertyValue'],
		propertyValueTimestamp?: Property['propertyValueTimestamp']
	): StreamingProperty {
		const property = this.propertyObject(
			propertyName,
			description,
			propertyDataTypeURI,
			propertyUnitURI,
			id,
			propertyValue,
			propertyValueTimestamp
		);
		return {
			...property,
			nodeType: 'StreamingProperty',
			streamingTopic,
			streamingPath,
			...connectionRef(connectionURI)
		};
	}

	private s3PropertyObject(
		bucket: string,
		key: string,
		connectionURI: string | undefined,
		propertyName: string,
		description: string,
		id?: string,
		propertyValue?: Property['propertyValue'],
		propertyValueTimestamp?: Property['propertyValueTimestamp'],
		propertyDataTypeURI?: string,
		propertyUnitURI?: string
	): S3ObjectProperty {
		const property = this.propertyObject(
			propertyName,
			description,
			propertyDataTypeURI,
			propertyUnitURI,
			id,
			propertyValue,
			propertyValueTimestamp
		);
		return {
			...property,
			nodeType: 'S3ObjectProperty',
			...connectionRef(connectionURI),
			bucket,
			key
		};
	}

	getAllProperties() {
		return get(this.properties);
	}

	getProperty(
		id: string
	):
		| Property
		| AbstractAssetProperty
		| DatabaseProperty
		| TimeseriesProperty
		| StreamingProperty
		| S3ObjectProperty
		| undefined {
		const properties = get(this.properties);
		return properties.find((node) => node.id === id);
	}

	updateProperty(new_property: Property) {
		const properties = get(this.properties);
		const property = properties.find((node) => node.id === new_property.id);
		if (!property) {
			throw new Error(`Property with ID '${new_property.id}' not found`);
		} else {
			this.properties.update((properties) =>
				properties.map((node) => (node.id === new_property.id ? new_property : node))
			);
		}
	}

	async updatePropertyBackend(new_property: Property) {
		try {
			// Map frontend-only fields to backend field names before sending.
			// Backend AbstractAssetProperty uses propertyDescription (not description)
			// and does not accept position or nodeType (extra="forbid").
			const { description, position: _position, nodeType: _nodeType, ...rest } = new_property;
			const payload = {
				...rest,
				propertyDescription: description ?? ''
			};
			await updateNodeQuery(payload);
		} catch (error) {
			this.toastState.add('Failed to update property node', failureText(error), 'error');
		}
	}

	deleteAllProperties() {
		this.properties.set([]);
	}

	deleteProperty(id: string) {
		this.properties.update((properties) => properties.filter((node) => node.id !== id));
	}

	addProperty<T extends Property>(property: T) {
		this.properties.update((properties) => [...properties, property]);
	}

	addPropertyNode(class_type: PropertyNodeType, backendNode: Record<string, unknown>) {
		const node = backendNode as LoadedPropertyNode;
		let propertyName = '';
		if (node.propertyName) {
			propertyName = node.propertyName;
		} else {
			propertyName = getNodeDisplayName(node);
		}
		if (class_type === 'AbstractAssetProperty') {
			this.addAbstractAssetProperty(
				node.uri,
				propertyName,
				loadedDescription(node),
				linkedUri(node.propertyDataType),
				linkedUri(node.propertyUnit),
				node.propertyValue,
				node.propertyValueTimestamp,
				node.propertySemanticID
			);
		} else if (class_type === 'StreamingProperty') {
			this.addStreamingProperty(
				node.uri,
				node.streamingTopic,
				node.streamingPath,
				propertyName,
				loadedDescription(node),
				linkedUri(node.propertyDataType),
				linkedUri(node.propertyUnit),
				node.propertyConnection?.uri,
				node.propertyValue,
				node.propertyValueTimestamp,
				node.propertySemanticID
			);
		} else if (class_type === 'DatabaseProperty' || class_type === 'TimeseriesProperty') {
			this.addDatabaseProperty(class_type, node, propertyName);
		} else if (class_type === 'S3ObjectProperty') {
			this.addS3Property(
				node.uri,
				node.bucket,
				node.key,
				propertyName,
				loadedDescription(node),
				node.propertyConnection?.uri,
				node.propertyValue,
				node.propertyValueTimestamp,
				node.propertySemanticID,
				linkedUri(node.propertyDataType),
				linkedUri(node.propertyUnit)
			);
		} else if (class_type === 'PropertyCollection') {
			// Add PropertyCollection to properties state so lookups and UI can resolve labels
			const newProperty = {
				id: node.uri,
				nodeType: 'PropertyCollection',
				propertyName,
				description: node.description || node.propertyDescription || '',
				collectionProperties: node.collectionProperties || []
			} as PropertyCollection;
			const dataType = linkedUri(node.propertyDataType);
			const unit = linkedUri(node.propertyUnit);
			if (dataType) newProperty.propertyDataType = { uri: dataType };
			if (unit) newProperty.propertyUnit = { uri: unit };
			this.addProperty(newProperty);
		} else {
			throw new Error(`Invalid property node type '${class_type}'`);
		}
	}

	createProperty(class_type: PropertyNodeType, assetNodeId: string, node: NewPropertyInput) {
		if (class_type === 'AbstractAssetProperty') {
			return this.createAbstractAssetProperty(
				assetNodeId,
				node.propertyName,
				node.description,
				node.propertyDataType.uri,
				node.propertyUnit.uri,
				node.propertyValue
			);
		} else if (class_type === 'StreamingProperty') {
			return this.createStreamingProperty(
				assetNodeId,
				node.streamingTopic,
				node.streamingPath,
				node.propertyName,
				node.description,
				node.propertyDataType.uri,
				node.propertyUnit.uri,
				node.propertyConnection.uri
			);
		} else {
			throw new Error(`Invalid property node type '${class_type}'`);
		}
	}

	addAbstractAssetProperty(
		id: string,
		propertyName: string,
		description: string | undefined,
		propertyDataTypeURI: string | undefined,
		propertyUnitURI: string | undefined,
		propertyValue?: Property['propertyValue'],
		propertyValueTimestamp?: Property['propertyValueTimestamp'],
		propertySemanticID?: Property['propertySemanticID']
	) {
		const newProperty = this.abstractAssetPropertyObject(
			propertyName,
			description ?? '',
			propertyDataTypeURI,
			propertyUnitURI,
			id,
			propertyValue,
			propertyValueTimestamp
		);
		if (propertySemanticID) newProperty.propertySemanticID = propertySemanticID;
		this.addProperty(newProperty);
	}

	/** Adds a loaded database or timeseries property (`node` as the backend returns it). */
	addDatabaseProperty(
		class_type: 'DatabaseProperty' | 'TimeseriesProperty',
		node: LoadedDatabaseProperty,
		propertyName: string
	) {
		const property = this.databasePropertyObject(
			node.query,
			propertyName,
			loadedDescription(node),
			linkedUri(node.propertyDataType),
			linkedUri(node.propertyUnit),
			node.propertyConnection?.uri,
			node.uri,
			node.propertyValue,
			node.propertyValueTimestamp,
			node.propertyIdentifiers
		);
		if (node.propertySemanticID) property.propertySemanticID = node.propertySemanticID;
		if (class_type === 'DatabaseProperty') {
			this.addProperty(property);
		} else {
			const timeseries: TimeseriesProperty = {
				...property,
				nodeType: 'TimeseriesProperty',
				timeseriesIdentifiers: node.timeseriesIdentifiers,
				timeseriesRetrievalMethod: node.timeseriesRetrievalMethod,
				timeseriesTags: node.timeseriesTags
			};
			this.addProperty(timeseries);
		}
	}

	async addStreamingProperty(
		id: string,
		streamingTopic: string | undefined,
		streamingPath: string | undefined,
		propertyName: string,
		description: string | undefined,
		propertyDataTypeURI: string | undefined,
		propertyUnitURI: string | undefined,
		connectionURI: string | undefined,
		propertyValue?: Property['propertyValue'],
		propertyValueTimestamp?: Property['propertyValueTimestamp'],
		propertySemanticID?: Property['propertySemanticID']
	) {
		const newProperty = this.streamingPropertyObject(
			streamingTopic ?? '',
			streamingPath ?? '',
			propertyName,
			description ?? '',
			propertyDataTypeURI,
			propertyUnitURI,
			connectionURI,
			id,
			propertyValue,
			propertyValueTimestamp
		);
		if (propertySemanticID) newProperty.propertySemanticID = propertySemanticID;
		this.addProperty(newProperty);
		// Streaming functionality removed - the /kg/stream API is experimental
	}

	async addS3Property(
		id: string,
		bucket: string | undefined,
		key: string | undefined,
		propertyName: string,
		description: string | undefined,
		connectionURI: string | undefined,
		propertyValue?: Property['propertyValue'],
		propertyValueTimestamp?: Property['propertyValueTimestamp'],
		propertySemanticID?: Property['propertySemanticID'],
		propertyDataTypeURI?: string,
		propertyUnitURI?: string
	) {
		const newProperty = this.s3PropertyObject(
			bucket ?? '',
			key ?? '',
			connectionURI,
			propertyName,
			description ?? '',
			id,
			propertyValue,
			propertyValueTimestamp,
			propertyDataTypeURI,
			propertyUnitURI
		);
		if (propertySemanticID) newProperty.propertySemanticID = propertySemanticID;
		this.addProperty(newProperty);
	}

	async createAbstractAssetProperty(
		assetNodeId: string,
		propertyName: string,
		description: string,
		propertyDataTypeURI: string,
		propertyUnitURI: string,
		propertyValue?: Property['propertyValue'],
		propertyValueTimestamp?: Property['propertyValueTimestamp']
	) {
		const newProperty = this.abstractAssetPropertyObject(
			propertyName,
			description,
			propertyDataTypeURI,
			propertyUnitURI,
			undefined,
			propertyValue,
			propertyValueTimestamp
		);
		let ok = true;
		try {
			this.addProperty(newProperty);
			await createAbstractAssetPropertyQuery(newProperty);
			await addPropertyToAssetNodeQuery(assetNodeId, newProperty.id);
			// Property needs to be added to the asset node outside this function!
		} catch (error) {
			this.toastState.add('Failed to create property node', failureText(error), 'error');
			this.deleteProperty(newProperty.id);
			ok = false;
		}
		if (ok) return newProperty.id;
		else return undefined;
	}

	async createStreamingProperty(
		assetNodeId: string,
		streamingTopic: string,
		streamingPath: string,
		propertyName: string,
		description: string,
		propertyDataTypeURI: string,
		propertyUnitURI: string,
		connectionURI: string,
		propertyValue?: Property['propertyValue'],
		propertyValueTimestamp?: Property['propertyValueTimestamp']
	) {
		const newProperty = this.streamingPropertyObject(
			streamingTopic,
			streamingPath,
			propertyName,
			description,
			propertyDataTypeURI,
			propertyUnitURI,
			connectionURI,
			undefined,
			propertyValue,
			propertyValueTimestamp
		);
		let ok = true;
		try {
			this.addProperty(newProperty);
			await createStreamingPropertyQuery({
				...newProperty,
				propertyConnection: { uri: connectionURI }
			});
			await addPropertyToAssetNodeQuery(assetNodeId, newProperty.id);
			// Property needs to be added to the asset node outside this function!
		} catch (error) {
			this.toastState.add('Failed to create property node', failureText(error), 'error');
			this.deleteProperty(newProperty.id);
			ok = false;
		}
		if (ok) return newProperty.id;
		else return undefined;
	}

	async createS3Property(
		assetNodeId: string,
		bucket: string,
		key: string,
		propertyName: string,
		description: string,
		connectionURI: string,
		propertyValue?: Property['propertyValue'],
		propertyValueTimestamp?: Property['propertyValueTimestamp']
	) {
		const newProperty = this.s3PropertyObject(
			bucket,
			key,
			connectionURI,
			propertyName,
			description,
			undefined,
			propertyValue,
			propertyValueTimestamp
		);
		let ok = true;
		try {
			this.addProperty(newProperty);
			await createS3PropertyQuery(newProperty);
			await addPropertyToAssetNodeQuery(assetNodeId, newProperty.id);
			// Property needs to be added to the asset node outside this function!
		} catch (error) {
			this.toastState.add('Failed to create property node', failureText(error), 'error');
			this.deleteProperty(newProperty.id);
			ok = false;
		}
		if (ok) return newProperty.id;
		else return undefined;
	}

	// Get properties by their IDs
	getProperties(ids: NodeUri[]): Property[] {
		const properties = get(this.properties);
		// A property matches a reference when both denote the same backend URI: loaded
		// properties are stored under their full URI, others under a short id read relative to
		// the base URI (http://x/p and https://x/p are different nodes)
		const wanted = new Set(ids.map((id) => getBackendUri(id.uri)));
		return properties.filter((property) => wanted.has(getBackendUri(property.id)));
	}
}

// Unique key to store the state in the Svelte context
const KEY = Symbol('PROPERTIES');

export function setPropertiesState() {
	const state = new Properties();
	setContext(KEY, state);
	return state;
}

export function getPropertiesState() {
	return getContext<ReturnType<typeof setPropertiesState>>(KEY);
}
