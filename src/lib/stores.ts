import { writable } from 'svelte/store';
import type { BackendHealth } from '$apis/sindit-backend/connection';
import type {
	GLTFModel,
	AssetNodeType,
	ConnectionNodeType,
	PropertyNodeType,
	KGNodeType,
	ConnectionType
} from '$lib/types';

// Backend running status: true once the backend and its database answer (`/health/ready`)
export const isBackendRunning = writable(false);
// The backend's state for the footer and the About page (F8.5)
export const backendHealth = writable<BackendHealth>('unreachable');

// workspace
export const selectedWorkspace = writable('');
export const isWorkspaceSelected = writable(false);

// node types
export const assetNodeTypes: AssetNodeType[] = ['AbstractAsset'];
export const connectionNodeTypes: ConnectionNodeType[] = ['Connection'];
export const propertyNodeTypes: PropertyNodeType[] = [
	'AbstractAssetProperty',
	'DatabaseProperty',
	'StreamingProperty',
	'TimeseriesProperty',
	'S3ObjectProperty',
	'PropertyCollection'
];
export const kgNodeTypes: KGNodeType[] = ['SINDITKG'];
export const nodeClasses = {
	AbstractAsset: 'urn:samm:sindit.sintef.no:1.0.0#AbstractAsset',
	Connection: 'urn:samm:sindit.sintef.no:1.0.0#Connection',
	AbstractAssetProperty: 'urn:samm:sindit.sintef.no:1.0.0#AbstractAssetProperty',
	DatabaseProperty: 'urn:samm:sindit.sintef.no:1.0.0#DatabaseProperty',
	StreamingProperty: 'urn:samm:sindit.sintef.no:1.0.0#StreamingProperty',
	TimeseriesProperty: 'urn:samm:sindit.sintef.no:1.0.0#TimeseriesProperty',
	S3ObjectProperty: 'urn:samm:sindit.sintef.no:1.0.0#S3ObjectProperty',
	SINDITKG: 'urn:samm:sindit.sintef.no:1.0.0#SINDITKG'
} as const;

// node
export const selectedNodes = writable<string[]>([]);
export const createNodeMode = writable(false);
export const backendNodesData = writable<unknown[]>([]);
// Track whether canvas data has been loaded for the current workspace
export const canvasDataLoadedForWorkspace = writable<string>('');
// Increment to trigger a full KG reload (used by RightPanel after create/update/delete)
export const kgRefreshTrigger = writable<number>(0);
// The kgRefreshTrigger value the stored graph was loaded after: a request made while no canvas
// was open is still due when the canvas opens again
export const kgRefreshLoaded = writable<number>(0);
// links
export const createLinkMode = writable(false);

// connections
export const createConnectionMode = writable(false);
export const connectionTypes: ConnectionType[] = ['MQTT', 'InfluxDB', 'S3', 'PostgreSQL'];

// modals
export const modalMetadata = writable({ toolName: '', operationMode: '' });

// 3D model
export const selected3DModel = writable<GLTFModel>({ name: '', path: '' });

// Right panel (create/update node or relationship)
export type RightPanelType = 'node' | 'relationship' | null;
export type RightPanelMode = 'create' | 'update';

export interface RightPanelState {
	type: RightPanelType;
	mode: RightPanelMode;
	position?: { x: number; y: number };
	data?: unknown;
}

export const rightPanelState = writable<RightPanelState>({ type: null, mode: 'create' });
