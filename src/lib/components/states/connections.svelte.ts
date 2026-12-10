import type { Connection, ConnectionType } from '$lib/types';
import { writable, get } from 'svelte/store';
import { getContext, setContext } from 'svelte';
import { getToastState } from '$lib/components/states/toast-state.svelte';
import { nodeClasses } from '$lib/stores';
import { currentScope, isCurrentScope, throwIfStale } from '$lib/session-state';
import { isStaleResponse, StaleResponseError } from '$lib/errors';
import {
	getAllNodesByClass as getAllNodesByClassQuery,
	createConnectionNode as createConnectionNodeQuery
} from '$apis/sindit-backend/kg';
import { getBackendUri, getNodeDisplayName } from '$lib/utils/uri';
import { readConnectionFields } from '$lib/utils/validators';

export class Connections {
	connections = writable<Connection[]>([]); // ConnectionNodes
	private toastState: ReturnType<typeof getToastState>;

	constructor() {
		this.toastState = getToastState();
	}

	destroy() {
		this.deleteAllConnections();
		//this.connections.set([]);
	}

	private connectionNodeObject(
		connectionName: string,
		description: string,
		host: string,
		port: number,
		connectionType: string,
		isConnected: boolean,
		id?: string | null,
		username?: string,
		passwordPath?: string,
		tokenPath?: string,
		configuration?: Record<string, unknown>
	): Connection {
		if (!id) {
			id = crypto.randomUUID();
		}
		return {
			id,
			connectionName,
			description,
			nodeType: 'Connection',
			host,
			port,
			connectionType,
			isConnected,
			username,
			passwordPath,
			tokenPath,
			configuration
		};
	}

	getConnection(id: string) {
		const connections = get(this.connections);
		return connections.find((node) => node.id === id);
	}

	getAllConnectionNodes() {
		return get(this.connections);
	}

	deleteConnection(id: string) {
		this.connections.update((connections) => connections.filter((node) => node.id !== id));
	}

	deleteAllConnections() {
		this.connections.set([]);
	}

	addConnection<T extends Connection>(connection: T) {
		this.connections.update((connections) => [...connections, connection]);
	}

	async updateConnectionsFromBackend() {
		const connections_node_class = nodeClasses['Connection'];
		// Fetch ALL connections using pagination to ensure we get every connection
		const scope = currentScope();
		const backendNodes = await getAllNodesByClassQuery(connections_node_class);
		// Signed out or switched workspace meanwhile: the list belongs to the earlier one
		if (!isCurrentScope(scope)) return;

		// Clear existing connections first
		this.deleteAllConnections();

		// Process each backend node and add to connections state
		// This ensures proper transformation of backend data to Connection interface
		(backendNodes as BackendConnectionNode[]).forEach((node) => {
			if (node.uri) {
				const nodeId = node.uri;
				const { description, host, port, type, isConnected } = readConnectionFields(node);

				this.addConnectionNode(
					nodeId,
					getNodeDisplayName(node),
					description,
					host,
					port,
					type,
					isConnected,
					node.username || undefined,
					node.passwordPath || undefined,
					node.tokenPath || undefined,
					node.configuration || undefined
				);
			}
		});
	}

	updateConnection(id: string, updatedConnection: Connection) {
		const connections = get(this.connections);
		const connId = connections.findIndex((conn) => conn.id === id);
		updatedConnection.id = id;
		this.connections.update((conn) => [
			...conn.slice(0, connId),
			updatedConnection,
			...conn.slice(connId + 1)
		]);
		this.toastState.add('Connection updated', `Connection Node "${id}" updated`, 'info');
	}

	addConnectionNode(
		id: string | null,
		connectionName: string,
		description: string,
		host: string,
		port: number,
		connectionType: string,
		isConnected: boolean,
		username?: string,
		passwordPath?: string,
		tokenPath?: string,
		configuration?: Record<string, unknown>
	) {
		if (id) {
			const existingConnection = this.getConnection(id);
			if (existingConnection) {
				return existingConnection;
			}
		}
		const newConnection = this.connectionNodeObject(
			connectionName,
			description,
			host,
			port,
			connectionType,
			isConnected,
			id,
			username,
			passwordPath,
			tokenPath,
			configuration
		);
		this.addConnection(newConnection);
		return newConnection;
	}

	// Create a new Connection node
	async createConnectionNode(
		nodeName: string,
		description: string,
		host: string,
		port: number,
		connectionType: ConnectionType,
		id?: string,
		username?: string,
		passwordPath?: string,
		tokenPath?: string,
		configuration?: Record<string, unknown>
	) {
		// Known by its full URI from the start, as the loaders will read it back (FE-29)
		const newNode = this.connectionNodeObject(
			nodeName,
			description,
			host,
			port,
			connectionType,
			false,
			getBackendUri(id || crypto.randomUUID()),
			username,
			passwordPath,
			tokenPath,
			configuration
		);
		const scope = currentScope();
		try {
			await createConnectionNodeQuery(
				newNode.id,
				newNode.connectionName,
				newNode.description,
				host,
				port,
				connectionType,
				username,
				passwordPath,
				tokenPath,
				configuration
			);
			throwIfStale(scope, 'connection create');
			this.addConnection(newNode);
			return newNode;
		} catch (error) {
			// Signed out (also by this request's 401) or switched meanwhile: the caller shows
			// and sends nothing more (FE-05)
			if (isStaleResponse(error) || !isCurrentScope(scope)) {
				throw isStaleResponse(error) ? error : new StaleResponseError('connection create');
			}
			// Nothing was added before the request succeeded, so nothing to roll back (an
			// existing connection with the same URI stays). The caller reports the failure; it
			// must not announce a connection not created
			throw error;
		}
	}
}

// A connection node as the backend sends it; it leaves out fields that have no value
type BackendConnectionNode = Record<string, unknown> & {
	uri: string;
	username?: string;
	passwordPath?: string;
	tokenPath?: string;
	configuration?: Record<string, unknown>;
};

// Unique key to store the state in the Svelte context
const KEY = Symbol('Connections');

export function setConnectionsState() {
	const state = new Connections();
	setContext(KEY, state);
	return state;
}

export function getConnectionsState() {
	return getContext<ReturnType<typeof setConnectionsState>>(KEY);
}
