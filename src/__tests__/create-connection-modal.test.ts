import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, waitFor, cleanup, fireEvent } from '@testing-library/svelte';

// The create-connection modal checks and sends only the fields the chosen type shows (FE-38),
// and an optional configuration erased after invalid JSON no longer blocks Create (FE-39).
// The backend is mocked; the values are made up.

const api = vi.hoisted(() => ({
	createConnectionNode: vi.fn(),
	refreshConnectionByUri: vi.fn(),
	listSecretPaths: vi.fn(),
	getWorkspace: vi.fn()
}));
vi.mock('$apis/sindit-backend/kg', () => ({ createConnectionNode: api.createConnectionNode }));
vi.mock('$apis/sindit-backend/connection', () => ({
	refreshConnectionByUri: api.refreshConnectionByUri
}));
vi.mock('$apis/sindit-backend/vault', () => ({ listSecretPaths: api.listSecretPaths }));
vi.mock('$apis/sindit-backend/workspace', () => ({ getWorkspace: api.getWorkspace }));

import CreateConnectionHarness from './harness/CreateConnectionHarness.svelte';

let container: HTMLElement;

const field = <T extends HTMLElement = HTMLInputElement>(id: string) =>
	container.querySelector<T>(`#${id}`);
const createButton = () =>
	[...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Create')!;

async function set(id: string, value: string) {
	const el = field<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(id)!;
	el.value = value;
	await fireEvent.input(el);
	await fireEvent.change(el);
}

async function open() {
	({ container } = render(CreateConnectionHarness));
	await waitFor(() => expect(api.listSecretPaths).toHaveBeenCalled());
	await set('conn-label', 'Plant');
	await set('conn-host', 'plant.local');
	await set('conn-port', '8086');
}

/** The arguments the modal created the connection with (kg's createConnectionNode). */
async function create() {
	await fireEvent.click(createButton());
	await waitFor(() => expect(api.createConnectionNode).toHaveBeenCalledTimes(1));
	const [, , , , , type, , , tokenPath, configuration] = api.createConnectionNode.mock.calls[0];
	return { type, tokenPath, configuration };
}

beforeEach(() => {
	api.createConnectionNode.mockReset().mockResolvedValue({ result: true });
	api.refreshConnectionByUri.mockReset().mockResolvedValue(true);
	api.listSecretPaths.mockReset().mockResolvedValue({ secret_paths: [] });
	api.getWorkspace.mockReset().mockResolvedValue({ uri: 'http://ws#' });
});

afterEach(() => cleanup());

describe('create-connection modal, hidden fields (FE-38)', () => {
	it('does not send a token path entered for InfluxDB after switching to MQTT', async () => {
		await open();
		await set('conn-type', 'InfluxDB');
		await set('conn-token-path', 'influx-token');
		await set('conn-type', 'MQTT');
		expect(field('conn-token-path')).toBeNull();

		const sent = await create();
		expect(sent.type).toBe('MQTT');
		expect(sent.tokenPath).toBeUndefined();
	});

	it('neither checks nor sends a configuration hidden by the type', async () => {
		await open();
		await set('conn-type', 'S3');
		await set('conn-configuration', '{ not json');
		expect(createButton().disabled).toBe(true);
		await set('conn-type', 'MQTT');
		expect(field('conn-configuration')).toBeNull();
		expect(createButton().disabled).toBe(false);

		const sent = await create();
		expect(sent.configuration).toBeUndefined();
	});

	it('still sends the token path for InfluxDB and the configuration for S3', async () => {
		await open();
		await set('conn-type', 'InfluxDB');
		await set('conn-token-path', 'influx-token');
		expect((await create()).tokenPath).toBe('influx-token');
		cleanup();
		api.createConnectionNode.mockClear();

		await open();
		await set('conn-type', 'S3');
		await set('conn-configuration', '{"region_name": "eu-north-1"}');
		expect((await create()).configuration).toEqual({ region_name: 'eu-north-1' });
	});
});

describe('create-connection modal, erased configuration (FE-39)', () => {
	it('enables Create again once invalid JSON is erased', async () => {
		await open();
		await set('conn-type', 'S3');
		await set('conn-configuration', '{ not json');
		await waitFor(() => expect(container.textContent).toContain('Invalid JSON'));
		expect(createButton().disabled).toBe(true);

		await set('conn-configuration', '');
		expect(container.textContent).not.toContain('Invalid JSON');
		expect(createButton().disabled).toBe(false);
		expect((await create()).configuration).toBeUndefined();
	});
});
