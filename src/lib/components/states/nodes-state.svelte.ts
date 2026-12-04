import type {
	AbstractAsset,
	StreamingProperty,
	SINDITKG,
	VisualizableNode,
	NodeUri,
	Relationship
} from '$lib/types';
import { getContext, setContext } from 'svelte';
import { getToastState } from '$lib/components/states/toast-state.svelte';
import { writable, get } from 'svelte/store';
import { getNodeIdFromBackendUri as utilsGetNodeIdFromBackendUri } from '$lib/utils';
import { createAbstractNode as createAbstractNodeQuery } from '$apis/sindit-backend/kg';

export class Nodes {
	// Store for all visualizable nodes (excludes Connection)
	visualizableNodes = writable<VisualizableNode[]>([]);
	// Keep backward compatibility
	assets = writable<AbstractAsset[]>([]);

	private toastState: ReturnType<typeof getToastState>;

	constructor() {
		this.toastState = getToastState();
	}

	destroy() {
		this.deleteAllNodes();
	}

	// Generate random position for new nodes - using wider range for better initial spread
	private generateRandomPosition(): { x: number; y: number } {
		return { x: Math.random() * 800 + 100, y: Math.random() * 600 + 100 };
	}

	private abstractAssetNodeObject(
		nodeName: string,
		description: string,
		assetProperties: NodeUri[] = [],
		position?: { x: number; y: number },
		id?: string,
		assetType?: string
	): AbstractAsset {
		if (!id) {
			id = crypto.randomUUID();
		}
		if (!position) {
			position = this.generateRandomPosition();
		}
		return {
			id,
			nodeName,
			description,
			position,
			nodeType: 'AbstractAsset',
			assetProperties,
			assetType
		};
	}

	private streamingPropertyNodeObject(
		id: string,
		propertyName: string,
		description: string,
		streamingTopic: string,
		streamingPath: string,
		propertyConnection: NodeUri,
		propertyDataType?: NodeUri,
		propertyUnit?: NodeUri,
		propertyValue?: string,
		propertyValueTimestamp?: string,
		position?: { x: number; y: number }
	): StreamingProperty {
		if (!position) {
			position = this.generateRandomPosition();
		}
		return {
			id,
			nodeType: 'StreamingProperty',
			propertyName,
			description,
			streamingTopic,
			streamingPath,
			propertyConnection,
			propertyDataType,
			propertyUnit,
			propertyValue,
			propertyValueTimestamp,
			position
		};
	}

	private sinditKGNodeObject(
		id: string,
		label: string,
		uri: string,
		assets?: NodeUri[],
		position?: { x: number; y: number }
	): SINDITKG {
		if (!position) {
			position = this.generateRandomPosition();
		}
		return {
			id,
			uri,
			label,
			assets,
			nodeType: 'SINDITKG',
			position
		};
	}

	// Get all visualizable nodes
	getAllVisualizableNodes(): VisualizableNode[] {
		return get(this.visualizableNodes);
	}

	// Keep backward compatibility
	getAllAbstractAssetNodes(): AbstractAsset[] {
		const allNodes = get(this.visualizableNodes);
		return allNodes.filter((node) => node.nodeType === 'AbstractAsset') as AbstractAsset[];
	}

	// Add a visualizable node
	addVisualizableNode(node: VisualizableNode) {
		// Ensure the node has a valid position
		if (
			!node.position ||
			node.position.x === undefined ||
			node.position.y === undefined ||
			isNaN(node.position.x) ||
			isNaN(node.position.y)
		) {
			node.position = this.generateRandomPosition();
		}

		this.visualizableNodes.update((nodes) => {
			// Skip if a node with the same id already exists (prevents duplicates on concurrent reloads)
			if (nodes.some((n) => n.id === node.id)) return nodes;
			return [...nodes, node];
		});

		// Keep assets in sync for backward compatibility
		if (node.nodeType === 'AbstractAsset') {
			this.assets.update((assets) => {
				if (assets.some((a) => a.id === node.id)) return assets;
				return [...assets, node as AbstractAsset];
			});
		}
	}

	// Get a node by id
	getNodeById(id: string): VisualizableNode | undefined {
		const nodes = get(this.visualizableNodes);
		return nodes.find((node) => node.id === id);
	}

	// Get AbstractAsset node by id (backward compatibility)
	getAbstractAssetNode(id: string): AbstractAsset | undefined {
		const node = this.getNodeById(id);
		return node && node.nodeType === 'AbstractAsset' ? (node as AbstractAsset) : undefined;
	}

	// Update a node by id
	updateNode(id: string, updatedNode: VisualizableNode) {
		this.visualizableNodes.update((nodes) => {
			const index = nodes.findIndex((node) => node.id === id);
			if (index !== -1) {
				updatedNode.id = id;
				nodes[index] = updatedNode;
			}
			return [...nodes];
		});

		// Keep assets in sync for backward compatibility
		if (updatedNode.nodeType === 'AbstractAsset') {
			this.assets.update((assets) => {
				const index = assets.findIndex((asset) => asset.id === id);
				if (index !== -1) {
					assets[index] = updatedNode as AbstractAsset;
				}
				return [...assets];
			});
		}
	}

	// Update a node's position (used by D3 force layout)
	updateNodePosition(
		id: string,
		position: { x: number; y: number; fx?: number | null; fy?: number | null }
	) {
		const node = this.getNodeById(id);
		if (node) {
			this.visualizableNodes.update((nodes) => {
				const index = nodes.findIndex((n) => n.id === id);
				if (index !== -1) {
					nodes[index] = {
						...nodes[index],
						position: { x: position.x, y: position.y },
						// If fx/fy are provided, store them as well to remember pinned state
						fx: position.fx !== undefined ? position.fx : nodes[index].fx,
						fy: position.fy !== undefined ? position.fy : nodes[index].fy
					};
				}
				return [...nodes];
			});
		}
	}

	// Delete a node by id
	deleteNode(id: string) {
		const nodes = get(this.visualizableNodes);
		const nodeToDelete = nodes.find((node) => node.id === id);

		if (!nodeToDelete) {
			this.toastState.add('Node not found', `Node "${id}" not found`, 'error');
			return;
		}

		this.visualizableNodes.update((nodes) => nodes.filter((node) => node.id !== id));

		// Keep assets in sync for backward compatibility
		if (nodeToDelete.nodeType === 'AbstractAsset') {
			this.assets.update((assets) => assets.filter((asset) => asset.id !== id));
		}

		this.toastState.add(
			'Node deleted',
			`${nodeToDelete.nodeType} Node "${id}" has been deleted`,
			'info'
		);
	}

	deleteAllAbstractAssets() {
		this.assets.set([]);
		// Also remove from visualizable nodes
		this.visualizableNodes.update((nodes) =>
			nodes.filter((node) => node.nodeType !== 'AbstractAsset')
		);
	}

	deleteAllNodes() {
		this.visualizableNodes.set([]);
		this.assets.set([]);
	}

	// Add nodes from backend data
	addStreamingPropertyNode(
		id: string,
		propertyName: string,
		description: string,
		streamingTopic: string,
		streamingPath: string,
		propertyConnection: NodeUri,
		propertyDataType?: NodeUri,
		propertyUnit?: NodeUri,
		propertyValue?: string,
		propertyValueTimestamp?: string
	): StreamingProperty {
		const newNode = this.streamingPropertyNodeObject(
			id,
			propertyName,
			description,
			streamingTopic,
			streamingPath,
			propertyConnection,
			propertyDataType,
			propertyUnit,
			propertyValue,
			propertyValueTimestamp
		);
		this.addVisualizableNode(newNode);
		return newNode;
	}

	addSINDITKGNode(id: string, label: string, uri: string, assets?: NodeUri[]): SINDITKG {
		const newNode = this.sinditKGNodeObject(id, label, uri, assets);
		this.addVisualizableNode(newNode);
		return newNode;
	}

	// Add a new asset node to the state (backward compatibility)
	addAsset<T extends AbstractAsset>(asset: T) {
		this.addVisualizableNode(asset);
	}

	// Add a new AbstractAsset node (backward compatibility)
	addAbstractAssetNode(
		id: string,
		nodeName: string,
		description: string,
		assetProperties: NodeUri[],
		assetType?: string
	): AbstractAsset {
		const newAsset = this.abstractAssetNodeObject(
			nodeName,
			description,
			assetProperties,
			undefined,
			id,
			assetType
		);
		this.addVisualizableNode(newAsset);
		return newAsset;
	}

	// Add a property to an AbstractAsset node (backward compatibility)
	async addPropertyToAbstractAssetNode(id: string, property_uri: string) {
		const asset = this.getAbstractAssetNode(id);
		if (!asset) {
			this.toastState.add('Node not found', `Node "${id}" not found`, 'error');
			return;
		}
		// A new object, not the stored one changed in place: the canvas compares node objects
		this.updateAbstractAssetNode(id, {
			...asset,
			assetProperties: [...(asset.assetProperties ?? []), { uri: property_uri }]
		});
	}

	// Create a new AbstractAsset node (frontend and backend)
	async createAbstractAssetNode(
		nodeName: string,
		description: string,
		position: { x: number; y: number },
		uri?: string
	) {
		// If a full URI is supplied, extract the local id portion; otherwise use a random UUID
		const localId = uri ? utilsGetNodeIdFromBackendUri(uri) : crypto.randomUUID();
		// assume assetProperties is empty
		const newNode = this.abstractAssetNodeObject(nodeName, description, [], position, localId);
		this.addVisualizableNode(newNode);
		try {
			// API call to create a new AbstractNode in the backend
			await createAbstractNodeQuery(newNode.id, newNode.nodeName, newNode.description);
		} catch (error) {
			this.toastState.add('Error creating AbstractAsset node', error as string, 'error');
			this.deleteAbstractAssetNode(newNode.id);
		}
	}

	// Update an AbstractAsset node by id (backward compatibility)
	updateAbstractAssetNode(id: string, updatedAsset: AbstractAsset) {
		this.updateNode(id, updatedAsset);
		this.toastState.add('Node updated', `AbstractAsset Node "${id}" updated`, 'info');
	}

	// Delete an AbstractAsset node by id (backward compatibility)
	deleteAbstractAssetNode(id: string) {
		this.deleteNode(id);
	}

	// Generate implicit links between nodes based on their relationships
	generateImplicitLinks(relationships: Relationship[] = []): Array<{
		id: string;
		sourceNodeId: string;
		targetNodeId: string;
		linkDescription: string;
		linkWeight: number;
		linkDirection: 'left' | 'right' | 'none';
	}> {
		const links: Array<{
			id: string;
			sourceNodeId: string;
			targetNodeId: string;
			linkDescription: string;
			linkWeight: number;
			linkDirection: 'left' | 'right' | 'none';
		}> = [];

		const allNodes = get(this.visualizableNodes);

		// First, create links from explicit relationships
		relationships.forEach((relationship) => {
			// Skip relationships with missing source or target
			if (!relationship.relationshipSource || !relationship.relationshipTarget) {
				console.warn('Skipping relationship with missing source or target:', relationship);
				return;
			}

			const sourceId = utilsGetNodeIdFromBackendUri(relationship.relationshipSource.uri);
			const targetId = utilsGetNodeIdFromBackendUri(relationship.relationshipTarget.uri);

			// Check if both nodes exist in the graph
			const sourceNode = allNodes.find((n) => n.id === sourceId);
			const targetNode = allNodes.find((n) => n.id === targetId);

			if (sourceNode && targetNode) {
				// Map relationship type to link weight (higher weight = more important)
				const weightMap: Record<string, number> = {
					consistsOf: 4,
					partOf: 4,
					connectedTo: 3,
					dependsOn: 3,
					monitors: 3,
					controls: 3,
					derivedFrom: 2,
					simulates: 2,
					uses: 2,
					communicatesWith: 2,
					isTypeOf: 2
				};

				const weight = weightMap[relationship.relationshipType] || 2;

				// Human-readable labels for relationship types
				const labelMap: Record<string, string> = {
					consistsOf: 'Consists Of',
					partOf: 'Part Of',
					connectedTo: 'Connected To',
					dependsOn: 'Depends On',
					monitors: 'Monitors',
					controls: 'Controls',
					derivedFrom: 'Derived From',
					simulates: 'Simulates',
					uses: 'Uses',
					communicatesWith: 'Communicates With',
					isTypeOf: 'Is Type Of'
				};

				links.push({
					id: `relationship-${relationship.id}`,
					sourceNodeId: sourceId,
					targetNodeId: targetId,
					linkDescription: labelMap[relationship.relationshipType] || relationship.relationshipType,
					linkWeight: weight,
					linkDirection: 'right'
				});
			}
		});

		// Create links between AbstractAssets and their properties
		allNodes.forEach((node) => {
			if (node.nodeType === 'AbstractAsset' && node.assetProperties) {
				node.assetProperties.forEach((propertyRef) => {
					// Find the corresponding property node (support all property types)
					const propertyId = utilsGetNodeIdFromBackendUri(propertyRef.uri);
					const propertyNode = allNodes.find(
						(n) =>
							(n.nodeType === 'AbstractAssetProperty' ||
								n.nodeType === 'StreamingProperty' ||
								n.nodeType === 'TimeseriesProperty' ||
								n.nodeType === 'S3ObjectProperty' ||
								n.nodeType === 'PropertyCollection') &&
							n.id === propertyId
					);

					if (propertyNode) {
						links.push({
							id: `asset-property-${node.id}-${propertyNode.id}`,
							sourceNodeId: node.id,
							targetNodeId: propertyNode.id,
							linkDescription: 'has property',
							linkWeight: 2,
							linkDirection: 'right'
						});
					} else {
						console.log(`Property node not found for ID ${propertyId} from URI ${propertyRef.uri}`);
					}
				});
			}

			// Create links between SINDITKG and its assets
			if (node.nodeType === 'SINDITKG' && node.assets) {
				node.assets.forEach((assetRef) => {
					// Find the corresponding asset node
					const assetId = utilsGetNodeIdFromBackendUri(assetRef.uri);
					const assetNode = allNodes.find(
						(n) => n.nodeType === 'AbstractAsset' && n.id === assetId
					);

					if (assetNode) {
						links.push({
							id: `kg-asset-${node.id}-${assetNode.id}`,
							sourceNodeId: node.id,
							targetNodeId: assetNode.id,
							linkDescription: 'contains asset',
							linkWeight: 3,
							linkDirection: 'right'
						});
					} else {
						console.log(`Asset node not found for ID ${assetId} from URI ${assetRef.uri}`);
					}
				});
			}

			// Create links between PropertyCollection and its contained properties
			if (node.nodeType === 'PropertyCollection' && node.collectionProperties) {
				node.collectionProperties.forEach((propertyRef, index) => {
					// Handle both Property objects and NodeUri references
					let propertyId: string | null = null;

					// Check if it's a NodeUri or a Property object
					if ('uri' in propertyRef) {
						// It's a NodeUri reference
						propertyId = utilsGetNodeIdFromBackendUri(propertyRef.uri);
					} else if ('id' in propertyRef) {
						// It's a Property object with direct id
						propertyId = propertyRef.id;
					} else {
					}

					if (propertyId) {
						const propertyNode = allNodes.find(
							(n) =>
								(n.nodeType === 'AbstractAssetProperty' ||
									n.nodeType === 'StreamingProperty' ||
									n.nodeType === 'TimeseriesProperty' ||
									n.nodeType === 'S3ObjectProperty' ||
									n.nodeType === 'PropertyCollection') &&
								n.id === propertyId
						);

						if (propertyNode) {
							links.push({
								id: `collection-property-${node.id}-${propertyNode.id}`,
								sourceNodeId: node.id,
								targetNodeId: propertyNode.id,
								linkDescription: 'contains property',
								linkWeight: 2,
								linkDirection: 'right'
							});
						} else {
							allNodes
								.filter(
									(n) =>
										n.nodeType === 'AbstractAssetProperty' ||
										n.nodeType === 'StreamingProperty' ||
										n.nodeType === 'TimeseriesProperty' ||
										n.nodeType === 'S3ObjectProperty' ||
										n.nodeType === 'PropertyCollection'
								)
								.forEach((n) => {});
						}
					} else {
					}
				});
			}
		});

		return links;
	}

	// Initialize node positions for D3 force layout
	public ensureNodePositions() {
		const nodes = get(this.visualizableNodes);
		let hasChanges = false;

		// Only set initial positions for nodes that don't have one
		nodes.forEach((node) => {
			if (
				!node.position ||
				node.position.x === undefined ||
				node.position.y === undefined ||
				isNaN(node.position.x) ||
				isNaN(node.position.y)
			) {
				// Initialize with random positions - D3 force simulation will handle the layout
				node.position = this.generateRandomPosition();
				hasChanges = true;
			}

			// Restore pinned state if fx/fy are set
			if (node.fx !== undefined && node.fx !== null && node.fy !== undefined && node.fy !== null) {
				// Ensure position matches fixed position for consistency
				node.position = { x: node.fx, y: node.fy };
				hasChanges = true;
			}
		});

		if (hasChanges) {
			this.visualizableNodes.set([...nodes]); // Create new array to ensure reactivity
		}

		return nodes; // Return the nodes for convenience
	}

	// Placeholder for force re-layout - This will be handled by D3 in the component
	forceReLayout() {
		// Empty implementation - D3 will handle layout
	}
}

// Unique key to store the state in the Svelte context
const KEY = Symbol('NODES');

export function setNodesState() {
	const nodeState = new Nodes();
	setContext(KEY, nodeState);
	return nodeState;
}

export function getNodesState() {
	return getContext<ReturnType<typeof setNodesState>>(KEY);
}
