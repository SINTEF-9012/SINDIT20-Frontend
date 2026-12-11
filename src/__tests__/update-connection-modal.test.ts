import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, waitFor, cleanup, fireEvent } from '@testing-library/svelte';
import type { Connection } from '$lib/types';

// FE-19: the update-connection modal sends null for an optional field the user cleared (the
// backend's update leaves a missing key as stored) and leaves untouched optional fields out.

const api = vi.hoisted(() => ({
	updateNode: vi.fn(),
	refreshConnectionByUri: vi.fn(),
	waitForRefresh: vi.fn(),
	listSecretPaths: vi.fn()
}));
vi.mock('$apis/sindit-backend/kg', () => ({ updateNode: api.updateNode }));
vi.mock('$apis/sindit-backend/connection', () => ({
	refreshConnectionByUri: api.refreshConnectionByUri,
	waitForRefresh: api.waitForRefresh
}));
vi.mock('$apis/sindit-backend/vault', () => ({ listSecretPaths: api.listSecretPaths }));

import UpdateConnectionHarness from './harness/UpdateConnectionHarness.svelte';

const connection: Connection = {
	id: 'ws/broker',
	nodeType: 'Connection',
	connectionName: 'Broker',
	description: 'Plant broker',
	host: 'mqtt.local',
	port: 1883,
	connectionType: 'MQTT',
	isConnected: true,
	username: 'reader',
	passwordPath: 'broker-password'
};

const s3: Connection = {
	id: 'ws/store',
	nodeType: 'Connection',
	connectionName: 'Store',
	description: '',
	host: 's3.local',
	port: 9000,
	connectionType: 'S3',
	isConnected: false,
	configuration: { region_name: 'eu-north-1' }
};

const influx = (configuration?: Record<string, unknown>): Connection => ({
	id: 'ws/influx',
	nodeType: 'Connection',
	connectionName: 'Influx',
	description: '',
	host: 'influx.local',
	port: 8086,
	connectionType: 'InfluxDB',
	isConnected: false,
	tokenPath: 'influx-token',
	configuration
});

let container: HTMLElement;

async function open(conn: Connection) {
	({ container } = render(UpdateConnectionHarness, { props: { connection: conn } }));
	await waitFor(() => expect(container.querySelector('#upd-conn-password-path')).not.toBeNull());
}

beforeEach(async () => {
	api.updateNode.mockReset().mockResolvedValue({ result: true });
	api.refreshConnectionByUri.mockReset().mockResolvedValue(true);
	api.waitForRefresh.mockReset().mockResolvedValue('cancelled');
	api.listSecretPaths.mockReset().mockResolvedValue({ secret_paths: [] });
});

afterEach(() => cleanup());

const input = (id: string) => container.querySelector<HTMLInputElement>(`#${id}`)!;

const saveButton = () =>
	Array.from(container.querySelectorAll('button')).find(
		(b) => b.textContent?.trim() === 'Save Changes'
	)!;

async function save() {
	await fireEvent.click(saveButton());
	await waitFor(() => expect(api.updateNode).toHaveBeenCalledTimes(1));
	return api.updateNode.mock.calls[0][0] as Record<string, unknown>;
}

describe('update-connection modal (FE-19)', () => {
	it('sends null for a cleared password path and username', async () => {
		await open(connection);
		expect(input('upd-conn-password-path').value).toBe('broker-password');
		input('upd-conn-password-path').value = '';
		await fireEvent.input(input('upd-conn-password-path'));
		input('upd-conn-username').value = ' ';
		await fireEvent.input(input('upd-conn-username'));

		const payload = await save();
		expect(payload).toMatchObject({ passwordPath: null, username: null });
		expect(JSON.parse(JSON.stringify(payload))).toHaveProperty('passwordPath', null);
	});

	it('sends only the changed fields, not type or connection status', async () => {
		await open(connection);
		input('upd-conn-host').value = 'mqtt2.local';
		await fireEvent.input(input('upd-conn-host'));

		const payload = await save();
		expect(payload).toEqual({ uri: 'ws/broker', host: 'mqtt2.local' });
	});

	it('sends a changed port as a number', async () => {
		await open(connection);
		input('upd-conn-port').value = '8883';
		await fireEvent.input(input('upd-conn-port'));

		const payload = await save();
		expect(payload).toEqual({ uri: 'ws/broker', port: 8883 });
	});

	it('sends null for a configuration erased after an invalid entry', async () => {
		await open(s3);
		const config = container.querySelector<HTMLTextAreaElement>('#upd-conn-configuration')!;
		config.value = '{region';
		await fireEvent.input(config);
		expect(saveButton().disabled).toBe(true);

		config.value = '';
		await fireEvent.input(config);
		await waitFor(() => expect(saveButton().disabled).toBe(false));
		const payload = await save();
		expect(payload).toEqual({ uri: 'ws/store', configuration: null });
	});
});

describe('update-connection modal, InfluxDB organisation (F8.8)', () => {
	async function setOrg(value: string) {
		input('upd-conn-org').value = value;
		await fireEvent.input(input('upd-conn-org'));
	}

	it('shows the stored organisation and sends a changed one in the configuration', async () => {
		await open(influx({ org: 'factory', timeout: 5 }));
		expect(input('upd-conn-org').value).toBe('factory');
		await setOrg(' plant ');

		expect(await save()).toEqual({
			uri: 'ws/influx',
			configuration: { org: 'plant', timeout: 5 }
		});
	});

	it('adds an organisation to a connection without configuration', async () => {
		await open(influx());
		expect(input('upd-conn-org').value).toBe('');
		await setOrg('factory');

		expect(await save()).toEqual({ uri: 'ws/influx', configuration: { org: 'factory' } });
	});

	it('leaves a cleared organisation out, and clears a configuration left empty', async () => {
		await open(influx({ org: 'factory', timeout: 5 }));
		await setOrg('');
		expect(await save()).toEqual({ uri: 'ws/influx', configuration: { timeout: 5 } });
		cleanup();
		api.updateNode.mockClear();

		await open(influx({ org: 'factory' }));
		await setOrg(' ');
		expect(await save()).toEqual({ uri: 'ws/influx', configuration: null });
	});

	it('does not send the configuration when the organisation is typed again as it was', async () => {
		await open(influx({ org: 'factory', timeout: 5 }));
		await setOrg('');
		await setOrg('factory');
		input('upd-conn-host').value = 'influx2.local';
		await fireEvent.input(input('upd-conn-host'));

		expect(await save()).toEqual({ uri: 'ws/influx', host: 'influx2.local' });
	});

	it('does not send the configuration when the organisation is untouched', async () => {
		await open(influx({ org: 'factory' }));
		input('upd-conn-host').value = 'influx2.local';
		await fireEvent.input(input('upd-conn-host'));

		expect(await save()).toEqual({ uri: 'ws/influx', host: 'influx2.local' });
	});
});
