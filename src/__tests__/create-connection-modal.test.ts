import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, waitFor, cleanup, fireEvent } from '@testing-library/svelte';

// The create-connection modal checks and sends only the fields the chosen type shows (FE-38),
// and an optional configuration erased after invalid JSON no longer blocks Create (FE-39); a URI
// that exists is refused, and the dialog stays open with the error (X-01). A label typed before
// the workspace lookup returns still gives the URI (F14.7).
// The backend is mocked; the values are made up.

const api = vi.hoisted(() => ({
	createConnectionNode: vi.fn(),
	refreshConnectionByUri: vi.fn(),
	waitForRefresh: vi.fn(),
	getAllNodesByClass: vi.fn(),
	listSecretPaths: vi.fn(),
	getWorkspace: vi.fn()
}));
vi.mock('$apis/sindit-backend/kg', () => ({
	createConnectionNode: api.createConnectionNode,
	getAllNodesByClass: api.getAllNodesByClass
}));
vi.mock('$apis/sindit-backend/connection', () => ({
	refreshConnectionByUri: api.refreshConnectionByUri,
	waitForRefresh: api.waitForRefresh
}));
vi.mock('$apis/sindit-backend/vault', () => ({ listSecretPaths: api.listSecretPaths }));
vi.mock('$apis/sindit-backend/workspace', () => ({ getWorkspace: api.getWorkspace }));
vi.mock('$env/dynamic/public', () => ({
	env: { PUBLIC_SINDIT_BACKEND_API_BASE_URI: 'http://base/' }
}));

import { get } from 'svelte/store';
import type { ModalStore } from '@skeletonlabs/skeleton';
import type { ToastState } from '$lib/components/states/toast-state.svelte';
import { NodeExistsError } from '$apis/sindit-backend/create-only';
import { RefreshRunningError } from '$lib/errors';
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
	api.waitForRefresh.mockReset().mockResolvedValue('cancelled');
	api.getAllNodesByClass.mockReset().mockResolvedValue([]);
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

describe('create-connection modal, URI that exists (X-01)', () => {
	it('shows the error and keeps the dialog open', async () => {
		const exists =
			'A node with this URI already exists: http://ws#plant. Choose another name or URI.';
		api.createConnectionNode.mockRejectedValue(new NodeExistsError(exists));
		let states!: { toastState: ToastState; modalStore: ModalStore };
		({ container } = render(CreateConnectionHarness, {
			props: { onStates: (s: typeof states) => (states = s) }
		}));
		await waitFor(() => expect(api.listSecretPaths).toHaveBeenCalled());
		await set('conn-label', 'Plant');
		await set('conn-host', 'plant.local');
		await set('conn-port', '8086');
		await set('conn-type', 'MQTT');

		await fireEvent.click(createButton());

		await waitFor(() => expect(get(states.toastState.toasts)).toHaveLength(1));
		const [toast] = get(states.toastState.toasts);
		expect(toast).toMatchObject({ title: 'Error', logLevel: 'error' });
		expect(toast.message).toContain(exists);
		expect(get(states.modalStore)).toHaveLength(1);
		expect(field('conn-label')!.value).toBe('Plant');
		expect(api.refreshConnectionByUri).not.toHaveBeenCalled();
	});
});

describe('create-connection modal, refresh after create (X-05)', () => {
	async function createMqtt() {
		let states!: { toastState: ToastState; modalStore: ModalStore };
		({ container } = render(CreateConnectionHarness, {
			props: { onStates: (s: typeof states) => (states = s) }
		}));
		await waitFor(() => expect(api.listSecretPaths).toHaveBeenCalled());
		await set('conn-label', 'Plant');
		await set('conn-host', 'plant.local');
		await set('conn-port', '1883');
		await set('conn-type', 'MQTT');
		await fireEvent.click(createButton());
		await waitFor(() => expect(api.refreshConnectionByUri).toHaveBeenCalledTimes(1));
		return states;
	}

	it('waits for the refresh status instead of a fixed delay', async () => {
		await createMqtt();
		await waitFor(() => expect(api.waitForRefresh).toHaveBeenCalledTimes(1));
		const [{ stop }] = api.waitForRefresh.mock.calls[0];
		expect(stop()).toBe(false);
	});

	it('says so when another refresh is running (409)', async () => {
		api.refreshConnectionByUri.mockRejectedValue(new RefreshRunningError('/api/proxy'));
		const states = await createMqtt();
		await waitFor(() =>
			expect(get(states.toastState.toasts)).toContainEqual(
				expect.objectContaining({ title: 'Refresh Already Running', logLevel: 'info' })
			)
		);
		expect(api.waitForRefresh).not.toHaveBeenCalled();
		// The list is read again all the same, so the saved connection shows
		await waitFor(() => expect(api.getAllNodesByClass).toHaveBeenCalledTimes(1));
	});
});

describe('create-connection modal, InfluxDB organisation (F8.8)', () => {
	it('sends a filled organisation as configuration.org', async () => {
		await open();
		await set('conn-type', 'InfluxDB');
		await set('conn-org', ' factory ');
		expect((await create()).configuration).toEqual({ org: 'factory' });
	});

	it('leaves an empty organisation out', async () => {
		await open();
		await set('conn-type', 'InfluxDB');
		await set('conn-org', '  ');
		expect((await create()).configuration).toBeUndefined();
	});

	it('does not send an organisation entered before switching to another type', async () => {
		await open();
		await set('conn-type', 'InfluxDB');
		await set('conn-org', 'factory');
		await set('conn-type', 'MQTT');
		expect(field('conn-org')).toBeNull();
		expect((await create()).configuration).toBeUndefined();
	});
});

describe('create-connection modal, label typed before the workspace lookup returns (F14.7)', () => {
	/** Opens the dialog with the workspace lookup pending; settle it with the returned functions. */
	function openPending() {
		let resolve!: (value: unknown) => void;
		let reject!: (reason: unknown) => void;
		api.getWorkspace.mockReturnValue(
			new Promise((res, rej) => {
				resolve = res;
				reject = rej;
			})
		);
		({ container } = render(CreateConnectionHarness));
		return { resolve, reject };
	}

	it('derives the URI from the label when the lookup returns', async () => {
		const lookup = openPending();
		await set('conn-label', 'Plant Floor');
		lookup.resolve({ workspace_uri: 'http://ws#user/workspace' });
		await waitFor(() => expect(field('conn-uri')!.value).toBe('http://ws#user/plant-floor'));
	});

	it('derives the URI from the label when the lookup fails', async () => {
		const lookup = openPending();
		await set('conn-label', 'Plant Floor');
		lookup.reject(new Error('offline'));
		await waitFor(() => expect(field('conn-uri')!.value).toBe('http://base/plant-floor'));
	});

	it('keeps a URI typed by hand before the lookup returns', async () => {
		const lookup = openPending();
		await set('conn-label', 'Plant Floor');
		await set('conn-uri', 'http://mine#plant');
		lookup.resolve({ uri: 'http://ws#' });
		await waitFor(() => expect(api.listSecretPaths).toHaveBeenCalled());
		expect(field('conn-uri')!.value).toBe('http://mine#plant');
	});

	it('still starts with the default URI when no label was typed', async () => {
		const lookup = openPending();
		lookup.resolve({ uri: 'http://ws#' });
		await waitFor(() => expect(field('conn-uri')!.value).toBe('http://ws#connection'));
	});
});
