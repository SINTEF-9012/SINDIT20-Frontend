import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, waitFor, cleanup, fireEvent } from '@testing-library/svelte';
import type { Connection } from '$lib/types';

// FE-19: the update-connection modal sends null for an optional field the user cleared (the
// backend's update leaves a missing key as stored) and leaves untouched optional fields out.

const api = vi.hoisted(() => ({
	updateNode: vi.fn(),
	refreshConnectionByUri: vi.fn(),
	listSecretPaths: vi.fn()
}));
vi.mock('$apis/sindit-backend/kg', () => ({ updateNode: api.updateNode }));
vi.mock('$apis/sindit-backend/connection', () => ({
	refreshConnectionByUri: api.refreshConnectionByUri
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

let container: HTMLElement;

beforeEach(async () => {
	api.updateNode.mockReset().mockResolvedValue({ result: true });
	api.refreshConnectionByUri.mockReset().mockResolvedValue(true);
	api.listSecretPaths.mockReset().mockResolvedValue({ secret_paths: [] });
	({ container } = render(UpdateConnectionHarness, { props: { connection } }));
	await waitFor(() => expect(container.querySelector('#upd-conn-password-path')).not.toBeNull());
});

afterEach(() => cleanup());

const input = (id: string) => container.querySelector<HTMLInputElement>(`#${id}`)!;

async function save() {
	const button = Array.from(container.querySelectorAll('button')).find(
		(b) => b.textContent?.trim() === 'Save Changes'
	)!;
	await fireEvent.click(button);
	await waitFor(() => expect(api.updateNode).toHaveBeenCalledTimes(1));
	return api.updateNode.mock.calls[0][0] as Record<string, unknown>;
}

describe('update-connection modal (FE-19)', () => {
	it('sends null for a cleared password path and username', async () => {
		expect(input('upd-conn-password-path').value).toBe('broker-password');
		input('upd-conn-password-path').value = '';
		await fireEvent.input(input('upd-conn-password-path'));
		input('upd-conn-username').value = ' ';
		await fireEvent.input(input('upd-conn-username'));

		const payload = await save();
		expect(payload).toMatchObject({ passwordPath: null, username: null });
		expect(JSON.parse(JSON.stringify(payload))).toHaveProperty('passwordPath', null);
	});

	it('leaves untouched optional fields out', async () => {
		input('upd-conn-host').value = 'mqtt2.local';
		await fireEvent.input(input('upd-conn-host'));

		const payload = await save();
		expect(payload).toEqual({
			uri: 'ws/broker',
			label: 'Broker',
			host: 'mqtt2.local',
			port: 1883,
			type: 'MQTT',
			isConnected: true
		});
	});
});
