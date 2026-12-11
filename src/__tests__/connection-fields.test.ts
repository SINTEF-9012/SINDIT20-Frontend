import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/svelte';
import { nodeClasses } from '$lib/stores';
import { addNodesToStates } from '$lib/utils';

// F5.1 review finding 2: both loaders check the connection fields the backend returns instead
// of storing whatever they hold. Valid 0 and false are kept; a connection type the frontend
// doesn't know keeps the connection, with its type as stored. The backend is mocked.

const backend = vi.hoisted(() => ({
	getAllNodesByClass: vi.fn(),
	createConnectionNode: vi.fn(),
	createAbstractNode: vi.fn()
}));
vi.mock('$apis/sindit-backend/kg', () => backend);
vi.mock('$apis/sindit-backend/workspace', () => ({
	getWorkspace: vi.fn(async () => ({ uri: 'http://ws#' }))
}));
vi.mock('$apis/sindit-backend/metamodel', () => ({
	getAllDataTypes: vi.fn(async () => []),
	getAllUnits: vi.fn(async () => []),
	searchUnits: vi.fn(async () => [])
}));

import RightPanelHarness from './harness/RightPanelHarness.svelte';

type LoaderStates = Parameters<typeof addNodesToStates>;

const malformed = {
	uri: 'urn:sindit:conn:malformed',
	class_uri: nodeClasses.Connection,
	label: 'Malformed',
	connectionDescription: 42,
	host: null,
	port: null,
	isConnected: 'yes'
};
const stringPort = {
	uri: 'urn:sindit:conn:string-port',
	class_uri: nodeClasses.Connection,
	label: 'String port',
	host: 5,
	port: '1883',
	type: 'MQTT',
	isConnected: true
};
const zeroPort = {
	uri: 'urn:sindit:conn:zero',
	class_uri: nodeClasses.Connection,
	label: 'Zero',
	connectionDescription: 'kept',
	host: 'h',
	port: 0,
	type: 'S3',
	isConnected: false
};
const unknownType = {
	uri: 'urn:sindit:conn:opcua',
	class_uri: nodeClasses.Connection,
	label: 'OPC UA',
	host: 'plc',
	port: 4840,
	type: 'OPC-UA',
	isConnected: true
};
// The optional fields an edit starts from (F8.8: the InfluxDB form edits configuration.org)
const influx = {
	uri: 'urn:sindit:conn:influx',
	class_uri: nodeClasses.Connection,
	label: 'Influx',
	host: 'influx.local',
	port: 8086,
	type: 'InfluxDB',
	isConnected: false,
	tokenPath: 'influx-token',
	configuration: { org: 'factory', timeout: 5 }
};
const NODES = [malformed, stringPort, zeroPort, unknownType, influx];

let connectionsState!: LoaderStates[3];
let states!: { nodesState: LoaderStates[1]; propertiesState: LoaderStates[2] };

beforeEach(() => {
	for (const fn of Object.values(backend)) fn.mockReset().mockResolvedValue({});
	backend.getAllNodesByClass.mockResolvedValue(NODES);
	render(RightPanelHarness, {
		props: {
			onStates: (s) => {
				connectionsState = s.connectionsState;
				states = s;
			}
		}
	});
});

afterEach(() => cleanup());

function fieldsOf(uri: string) {
	const c = connectionsState.getAllConnectionNodes().find((conn) => conn.id === uri);
	return (
		c && {
			description: c.description,
			host: c.host,
			port: c.port,
			connectionType: c.connectionType,
			isConnected: c.isConnected
		}
	);
}

const loaders: [string, () => Promise<unknown>][] = [
	[
		'canvas loader',
		() => addNodesToStates(NODES, states.nodesState, states.propertiesState, connectionsState)
	],
	['connections page loader', () => connectionsState.updateConnectionsFromBackend()]
];

describe.each(loaders)('connection fields from the %s', (_, load) => {
	it('replaces fields of the wrong kind by their defaults', async () => {
		await load();
		expect(fieldsOf(malformed.uri)).toEqual({
			description: '',
			host: '',
			port: 0,
			connectionType: '',
			isConnected: false
		});
	});

	it('reads a numeric port given as text and drops a host that is not text', async () => {
		await load();
		expect(fieldsOf(stringPort.uri)).toEqual({
			description: '',
			host: '',
			port: 1883,
			connectionType: 'MQTT',
			isConnected: true
		});
	});

	it('keeps a valid port 0 and isConnected false', async () => {
		await load();
		expect(fieldsOf(zeroPort.uri)).toEqual({
			description: 'kept',
			host: 'h',
			port: 0,
			connectionType: 'S3',
			isConnected: false
		});
	});

	it('keeps a connection of an unknown type with the type as stored', async () => {
		await load();
		expect(fieldsOf(unknownType.uri)).toEqual({
			description: '',
			host: 'plc',
			port: 4840,
			connectionType: 'OPC-UA',
			isConnected: true
		});
	});
});

describe.each(loaders)('optional connection fields from the %s (F8.8)', (_, load) => {
	it('keeps the token path and the configuration', async () => {
		await load();
		const c = connectionsState.getAllConnectionNodes().find((conn) => conn.id === influx.uri);
		expect(c).toMatchObject({
			tokenPath: 'influx-token',
			configuration: { org: 'factory', timeout: 5 }
		});
	});
});

describe('a created connection (F8.8)', () => {
	it('keeps the configuration it was created with', async () => {
		const created = await connectionsState.createConnectionNode(
			'Influx',
			'',
			'influx.local',
			8086,
			'InfluxDB',
			'urn:sindit:conn:new',
			undefined,
			undefined,
			'influx-token',
			{ org: 'factory' }
		);
		expect(created).toMatchObject({ tokenPath: 'influx-token', configuration: { org: 'factory' } });
		expect(
			connectionsState.getAllConnectionNodes().find((conn) => conn.id === created.id)
		).toMatchObject({ configuration: { org: 'factory' } });
	});
});
