import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, waitFor, cleanup, fireEvent } from '@testing-library/svelte';
import { get } from 'svelte/store';
import type { AnyComponent } from './harness/component';
import type { ModalSettings, ModalStore } from '@skeletonlabs/skeleton';
import { isWorkspaceSelected, nodeClasses, selectedWorkspace } from '$lib/stores';
import type { DataspaceManagement } from '$lib/types';
import type { ToastState } from '$lib/components/states/toast-state.svelte';
import type { DataspacesState } from '$lib/components/states/dataspace-state.svelte';
import { NodeExistsError } from '$apis/sindit-backend/create-only';
import { env } from '$env/dynamic/public';

// Dataspace dialogs (F4.6): update needs the callback key path create needs (FE-34); the publish
// dialog offers assets and properties only, no Connection nodes (FE-35); select all with a
// filter adds or removes only the nodes shown (FE-40); Sync is called Push, what it does
// (FE-51); create reads the backend's {result} answer and shows the stored node (FE-52); a
// create under a URI that exists is refused and the edit saves with overwrite (X-01).

const api = vi.hoisted(() => ({
	createDataspaceManagement: vi.fn(),
	getAllDataspaces: vi.fn(),
	syncDataspace: vi.fn(),
	getAllNodes: vi.fn(),
	getWorkspace: vi.fn(),
	listSecretPaths: vi.fn()
}));
vi.mock('$apis/sindit-backend/dataspace', async (importOriginal) => ({
	...(await importOriginal<typeof import('$apis/sindit-backend/dataspace')>()),
	createDataspaceManagement: api.createDataspaceManagement,
	getAllDataspaces: api.getAllDataspaces,
	syncDataspace: api.syncDataspace
}));
vi.mock('$apis/sindit-backend/kg', async (importOriginal) => ({
	...(await importOriginal<typeof import('$apis/sindit-backend/kg')>()),
	getAllNodes: api.getAllNodes
}));
vi.mock('$apis/sindit-backend/workspace', async (importOriginal) => ({
	...(await importOriginal<typeof import('$apis/sindit-backend/workspace')>()),
	getWorkspace: api.getWorkspace
}));
vi.mock('$apis/sindit-backend/vault', async (importOriginal) => ({
	...(await importOriginal<typeof import('$apis/sindit-backend/vault')>()),
	listSecretPaths: api.listSecretPaths
}));

import SessionHarness from './harness/SessionHarness.svelte';
import ModalHarness from './harness/ModalHarness.svelte';
import DataspacesPage from '../routes/dataspaces/+page.svelte';
import PublishToDataspace from '$lib/modals/publish-to-dataspace.svelte';
import UpdateDataspace from '$lib/modals/update-dataspace.svelte';
import CreateNewDataspace from '$lib/modals/create-new-dataspace.svelte';

type States = { toastState: ToastState; dataspacesState: DataspacesState; modalStore: ModalStore };
let states!: States;
let container: HTMLElement;

const titles = () => get(states.toastState.toasts).map((t) => t.title);
const modals = () => get(states.modalStore);
const button = (text: string) =>
	Array.from(container.querySelectorAll('button')).find((b) =>
		b.textContent?.trim().startsWith(text)
	) as HTMLButtonElement | undefined;
const field = <T extends HTMLElement>(id: string) => container.querySelector(`#${id}`) as T;

function openModal(modal: AnyComponent, settings: ModalSettings) {
	({ container } = render(ModalHarness, {
		props: { modal, settings, onStates: (s: States) => (states = s) }
	}));
}

const DS = 'http://sindit#ws-a/edc';
const stored = {
	uri: DS,
	label: 'EDC A',
	endpoint: 'https://edc.example',
	sinditApiBaseUrl: 'https://sindit.example',
	sinditCallbackKeyPath: 'callback/key',
	isActive: true,
	dataspaceAssets: []
};

beforeEach(() => {
	for (const fn of Object.values(api)) fn.mockReset();
	api.getWorkspace.mockResolvedValue({ name: 'ws-a', uri: 'http://sindit#ws-a' });
	api.listSecretPaths.mockResolvedValue({ secret_paths: ['callback/key', 'edc/key'] });
	api.getAllDataspaces.mockResolvedValue([stored]);
	selectedWorkspace.set('ws-a');
	isWorkspaceSelected.set(true);
	vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	selectedWorkspace.set('');
	isWorkspaceSelected.set(false);
});

describe('update needs a callback key path (FE-34)', () => {
	async function openUpdate(callbackKey: string) {
		openModal(UpdateDataspace, {
			type: 'component',
			component: 'updateDataspace',
			meta: {
				dataspace: {
					id: DS,
					label: 'EDC A',
					endpoint: 'https://edc.example',
					sinditApiBaseUrl: 'https://sindit.example',
					sinditCallbackKeyPath: callbackKey
				}
			}
		});
		await waitFor(() =>
			expect(field<HTMLSelectElement>('upd-ds-callback-key').tagName).toBe('SELECT')
		);
	}

	it('offers no blank choice and blocks saving without a key', async () => {
		await openUpdate('');
		const select = field<HTMLSelectElement>('upd-ds-callback-key');
		const choices = Array.from(select.options)
			.filter((o) => !o.disabled)
			.map((o) => o.value);
		expect(choices).toEqual(['callback/key', 'edc/key']);

		const save = button('Save Changes')!;
		expect(save.disabled).toBe(true);
		await fireEvent.click(save);
		expect(api.createDataspaceManagement).not.toHaveBeenCalled();
	});

	it('blocks saving when the typed key is only spaces', async () => {
		api.listSecretPaths.mockResolvedValue({ secret_paths: [] });
		openModal(UpdateDataspace, {
			type: 'component',
			component: 'updateDataspace',
			meta: {
				dataspace: {
					id: DS,
					label: 'A',
					endpoint: 'e',
					sinditApiBaseUrl: 'b',
					sinditCallbackKeyPath: 'k'
				}
			}
		});
		await waitFor(() => expect(field('upd-ds-callback-key')).not.toBeNull());
		await fireEvent.input(field<HTMLInputElement>('upd-ds-callback-key'), {
			target: { value: '  ' }
		});
		expect(button('Save Changes')!.disabled).toBe(true);
	});

	it('keeps a saved key the vault does not list, and sends the key chosen', async () => {
		api.createDataspaceManagement.mockResolvedValue({ result: true });
		await openUpdate('old/key');
		const select = field<HTMLSelectElement>('upd-ds-callback-key');
		expect(select.value).toBe('old/key');

		await fireEvent.change(select, { target: { value: 'edc/key' } });
		await fireEvent.click(button('Save Changes')!);

		await waitFor(() => expect(api.createDataspaceManagement).toHaveBeenCalledOnce());
		expect(api.createDataspaceManagement.mock.calls[0][0].sinditCallbackKeyPath).toBe('edc/key');
		await waitFor(() => expect(titles()).toContain('Dataspace Updated'));
	});

	it('shows the fields saved when the list cannot be read again', async () => {
		api.getAllDataspaces.mockRejectedValue(new Error('down'));
		api.createDataspaceManagement.mockResolvedValue({ result: true });
		await openUpdate('callback/key');
		const asset = { uri: 'http://sindit#ws-a/pump' };
		states.dataspacesState.addDataspace({
			id: DS,
			label: 'EDC A',
			endpoint: 'https://edc.example',
			sinditCallbackKeyPath: 'callback/key',
			sinditWorkspaceUri: 'http://sindit#ws-a',
			isActive: true,
			dataspaceAssets: [asset]
		} as unknown as DataspaceManagement);

		await fireEvent.input(field<HTMLInputElement>('upd-ds-endpoint'), {
			target: { value: 'https://edc2.example' }
		});
		await fireEvent.change(field<HTMLSelectElement>('upd-ds-callback-key'), {
			target: { value: 'edc/key' }
		});
		await fireEvent.click(button('Save Changes')!);

		await waitFor(() => expect(titles()).toContain('Dataspace Updated'));
		const list = get(states.dataspacesState.dataspaces);
		expect(list).toHaveLength(1);
		expect(list[0]).toMatchObject({
			id: DS,
			endpoint: 'https://edc2.example',
			sinditCallbackKeyPath: 'edc/key',
			sinditWorkspaceUri: 'http://sindit#ws-a',
			isActive: true,
			dataspaceAssets: [asset]
		});
	});

	it('saves once while a save runs, and a late answer closes no other dialog', async () => {
		let answer!: (r: unknown) => void;
		api.createDataspaceManagement.mockReturnValue(new Promise((r) => (answer = r)));
		await openUpdate('callback/key');

		await fireEvent.click(button('Save Changes')!);
		await fireEvent.click(button('Save Changes')!);
		expect(api.createDataspaceManagement).toHaveBeenCalledOnce();
		expect(button('Save Changes')!.disabled).toBe(true);

		await fireEvent.click(button('Cancel')!);
		const other = { type: 'alert' as const, title: 'Other' };
		states.modalStore.trigger(other);
		answer({ result: true });

		await waitFor(() => expect(titles()).toContain('Dataspace Updated'));
		expect(modals()).toEqual([other]);
	});

	it('saves the stored dataspace with overwrite, which a create refuses without (X-01)', async () => {
		api.createDataspaceManagement.mockResolvedValue({ result: true });
		await openUpdate('callback/key');

		await fireEvent.click(button('Save Changes')!);

		await waitFor(() => expect(titles()).toContain('Dataspace Updated'));
		expect(api.createDataspaceManagement).toHaveBeenCalledWith(
			expect.objectContaining({ uri: DS }),
			true
		);
	});

	it('reports a save the backend answers with result false', async () => {
		api.createDataspaceManagement.mockResolvedValue({ result: false });
		await openUpdate('callback/key');

		await fireEvent.click(button('Save Changes')!);

		await waitFor(() => expect(titles()).toContain('Error'));
		expect(titles()).not.toContain('Dataspace Updated');
		expect(modals()).toHaveLength(1);
	});

	// F9.2 (backend B6.10): the edit's overwrite never replaces a node of another class. The
	// dataspace client runs; the backend's answer is stubbed.
	async function saveAnswered(answer: Response): Promise<string | undefined> {
		const client = await vi.importActual<typeof import('$apis/sindit-backend/dataspace')>(
			'$apis/sindit-backend/dataspace'
		);
		api.createDataspaceManagement.mockImplementation(client.createDataspaceManagement);
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => answer)
		);
		await openUpdate('callback/key');

		await fireEvent.click(button('Save Changes')!);

		await waitFor(() => expect(titles()).toContain('Error'));
		expect(titles()).not.toContain('Dataspace Updated');
		expect(modals()).toHaveLength(1);
		return get(states.toastState.toasts).find((t) => t.title === 'Error')?.message;
	}

	it("a 409 over a node of another class shows the backend's reason (F9.2)", async () => {
		const detail = 'It is a node of another class: choose another URI.';
		const message = await saveAnswered(
			new Response(JSON.stringify({ detail }), {
				status: 409,
				headers: { 'Content-Type': 'application/json' }
			})
		);
		expect(message).toBe(`Failed to update dataspace: ${detail}`);
	});

	it('a 409 without a detail shows its status (F9.2)', async () => {
		const message = await saveAnswered(new Response('{}', { status: 409, statusText: 'Conflict' }));
		expect(message).toBe('Failed to update dataspace: The request failed (409 Conflict)');
	});
});

describe('publish dialog (FE-35, FE-40)', () => {
	const ns = 'urn:samm:sindit.sintef.no:1.0.0#';
	const motor = 'http://sindit#ws-a/motor';
	const valve = 'http://sindit#ws-a/valve';
	const temp = 'http://sindit#ws-a/temp';

	async function openPublish(nodes: unknown[]) {
		api.getAllNodes.mockResolvedValue(nodes);
		openModal(PublishToDataspace, {
			type: 'component',
			component: 'publishToDataspace',
			meta: { dataspaceId: DS, existingAssets: [] }
		});
		await waitFor(() => expect(container.querySelectorAll('li').length).toBeGreaterThan(0));
	}
	const listed = () =>
		Array.from(container.querySelectorAll('li p.font-mono')).map((p) => p.textContent);

	it('offers assets and properties, no Connection or other nodes', async () => {
		await openPublish([
			{ uri: motor, label: 'Motor', class_uri: nodeClasses.AbstractAsset },
			{ uri: temp, label: 'Temp', class_uri: nodeClasses.StreamingProperty },
			{ uri: 'http://sindit#ws-a/file', class_uri: `${ns}File` },
			{ uri: 'http://sindit#ws-a/mqtt', label: 'MQTT', class_uri: nodeClasses.Connection },
			{ uri: DS, label: 'EDC A', class_uri: `${ns}DataspaceManagement` },
			{ uri: 'http://sindit#ws-a/kg', class_uri: nodeClasses.SINDITKG },
			{ uri: 'http://sindit#ws-a/untyped', label: 'Untyped' }
		]);

		expect(listed()).toEqual([motor, temp, 'http://sindit#ws-a/file']);
		await fireEvent.click(button('Select all')!);
		expect(button('Publish (3)')).toBeDefined();
	});

	it('select all with a filter keeps the selections it hides', async () => {
		await openPublish([
			{ uri: motor, label: 'Motor', class_uri: nodeClasses.AbstractAsset },
			{ uri: valve, label: 'Valve', class_uri: nodeClasses.AbstractAsset },
			{ uri: temp, label: 'Temp', class_uri: nodeClasses.StreamingProperty }
		]);
		await fireEvent.click(Array.from(container.querySelectorAll('li button'))[0]);
		expect(container.textContent).toContain('1 selected');

		await fireEvent.input(field<HTMLInputElement>('publish-node-search'), {
			target: { value: 'valve' }
		});
		expect(listed()).toEqual([valve]);
		// One selected node, not shown: the shown one is not selected, so the action selects
		expect(button('Select all')).toBeDefined();
		await fireEvent.click(button('Select all')!);
		expect(container.textContent).toContain('2 selected');

		await fireEvent.click(button('Deselect all')!);
		expect(container.textContent).toContain('1 selected');

		await fireEvent.input(field<HTMLInputElement>('publish-node-search'), {
			target: { value: '' }
		});
		const checked = Array.from(container.querySelectorAll('li button')).map((b) =>
			b.className.includes('bg-blue-50')
		);
		expect(checked).toEqual([true, false, false]);
	});
});

describe('Push, not Sync (FE-51)', () => {
	it('names the action and says what it does', async () => {
		api.syncDataspace.mockResolvedValue({ local: 2, remote: 3, published: 2, removed: 1 });
		({ container } = render(SessionHarness, {
			props: { page: DataspacesPage, onStates: (s: States) => (states = s) }
		}));
		await waitFor(() => expect(container.textContent).toContain('EDC A'));
		expect(button('Sync')).toBeUndefined();

		const push = button('Push')!;
		expect(push.title).toMatch(/push/i);
		expect(push.title).toMatch(/remov/i);
		await fireEvent.click(push);

		await waitFor(() => expect(titles()).toContain('Push Finished'));
		const message = get(states.toastState.toasts).find((t) => t.title === 'Push Finished')!.message;
		expect(message).toContain('2 of 2');
		expect(message).toContain('1 no longer listed removed');
	});

	async function push(answer: unknown) {
		api.syncDataspace.mockResolvedValue(answer);
		({ container } = render(SessionHarness, {
			props: { page: DataspacesPage, onStates: (s: States) => (states = s) }
		}));
		await waitFor(() => expect(container.textContent).toContain('EDC A'));
		await fireEvent.click(button('Push')!);
	}

	it('an offer left that the dataspace no longer lists is an incomplete push', async () => {
		await push({ local: 0, remote: 1, published: 0, removed: 0 });
		await waitFor(() => expect(titles()).toContain('Push Incomplete'));
		expect(titles()).not.toContain('Push Finished');
	});

	it('counts that cannot tell an offer left are reported as counts only', async () => {
		// The connector held B while the dataspace lists A: A offered, B possibly left
		await push({ local: 1, remote: 1, published: 1, removed: 0 });
		await waitFor(() => expect(titles()).toContain('Push Finished'));
		const toast = get(states.toastState.toasts).find((t) => t.title === 'Push Finished')!;
		expect(toast.message).toContain('held 1 offer(s), 0 no longer listed removed');
		expect(titles()).not.toContain('Pushed');
	});

	it('a node not offered again is an incomplete push', async () => {
		await push({ local: 2, remote: 2, published: 1, removed: 0 });
		await waitFor(() => expect(titles()).toContain('Push Incomplete'));
	});

	it('an answer without the counts is not a confirmed push', async () => {
		await push({});
		await waitFor(() => expect(titles()).toContain('Push Not Confirmed'));
		expect(titles()).not.toContain('Push Finished');
	});
});

describe('create reads the backend answer (FE-52)', () => {
	async function create() {
		openModal(CreateNewDataspace, {
			type: 'component',
			component: 'createNewDataspace'
		});
		await waitFor(() => expect(field<HTMLSelectElement>('ds-callback-key').tagName).toBe('SELECT'));
		await fireEvent.input(field<HTMLInputElement>('ds-label'), { target: { value: 'EDC A' } });
		await fireEvent.input(field<HTMLInputElement>('ds-uri'), { target: { value: DS } });
		await fireEvent.input(field<HTMLInputElement>('ds-endpoint'), {
			target: { value: 'https://edc.example' }
		});
		// Not left to the environment's PUBLIC_SINDIT_BACKEND_API
		await fireEvent.input(field<HTMLInputElement>('ds-sindit-url'), {
			target: { value: 'https://sindit.example' }
		});
		await fireEvent.change(field<HTMLSelectElement>('ds-callback-key'), {
			target: { value: 'callback/key' }
		});
		api.getAllDataspaces.mockClear();
		await fireEvent.click(button('Create')!);
	}

	it('shows the new dataspace as the backend stored it', async () => {
		api.getAllDataspaces.mockResolvedValue([]);
		api.createDataspaceManagement.mockImplementation(async () => {
			api.getAllDataspaces.mockResolvedValue([stored]);
			return { result: true };
		});
		await create();

		await waitFor(() => expect(titles()).toContain('Dataspace Created'));
		expect(modals()).toHaveLength(0);
		const list = get(states.dataspacesState.dataspaces);
		expect(list).toHaveLength(1);
		expect(list[0]).toMatchObject({ id: DS, label: 'EDC A', isActive: true });
		expect(api.getAllDataspaces).toHaveBeenCalledOnce();
	});

	it('sends a new dataspace without overwrite (X-01)', async () => {
		api.getAllDataspaces.mockResolvedValue([]);
		api.createDataspaceManagement.mockResolvedValue({ result: true });
		await create();

		await waitFor(() => expect(titles()).toContain('Dataspace Created'));
		expect(api.createDataspaceManagement.mock.calls[0][1]).toBe(false);
	});

	it('a URI that exists is refused: the error names it and the dialog stays (X-01)', async () => {
		const exists = `A node with this URI already exists: ${DS}. Choose another name or URI.`;
		api.getAllDataspaces.mockResolvedValue([stored]);
		api.createDataspaceManagement.mockRejectedValue(new NodeExistsError(exists));
		await create();

		await waitFor(() => expect(titles()).toContain('Error'));
		const toast = get(states.toastState.toasts).find((t) => t.title === 'Error');
		expect(toast?.message).toContain(exists);
		expect(titles()).not.toContain('Dataspace Created');
		expect(modals()).toHaveLength(1);
		expect(field<HTMLInputElement>('ds-uri').value).toBe(DS);
		expect(button('Create')!.disabled).toBe(false);
	});

	it('a result false is a failure: no message, the dialog stays', async () => {
		api.getAllDataspaces.mockResolvedValue([]);
		api.createDataspaceManagement.mockResolvedValue({ result: false });
		await create();

		await waitFor(() => expect(titles()).toContain('Error'));
		expect(titles()).not.toContain('Dataspace Created');
		expect(modals()).toHaveLength(1);
		expect(get(states.dataspacesState.dataspaces)).toEqual([]);
	});

	it('shows the dataspace as sent when the list cannot be read again', async () => {
		api.getAllDataspaces.mockResolvedValue([]);
		api.createDataspaceManagement.mockImplementation(async () => {
			api.getAllDataspaces.mockRejectedValue(new Error('down'));
			return { result: true };
		});
		await create();

		await waitFor(() => expect(titles()).toContain('Dataspace Created'));
		const list = get(states.dataspacesState.dataspaces);
		expect(list).toHaveLength(1);
		expect(list[0]).toMatchObject({ id: DS, label: 'EDC A', isActive: false });
	});
});

describe('vault path placeholders the backend accepts (F11.7)', () => {
	// Typed paths, shown when the vault lists no paths: no leading slash, as the vault page.
	it.each([
		['create', CreateNewDataspace, 'createNewDataspace', 'ds'],
		['update', UpdateDataspace, 'updateDataspace', 'upd-ds']
	] as const)('the %s dialog suggests relative key paths', async (_, modal, component, prefix) => {
		api.listSecretPaths.mockResolvedValue({ secret_paths: [] });
		openModal(modal, {
			type: 'component',
			component,
			meta: { dataspace: { id: DS, label: 'EDC A', endpoint: 'https://edc.example' } }
		});
		await waitFor(() => expect(api.listSecretPaths).toHaveBeenCalled());
		await waitFor(() =>
			expect(field<HTMLInputElement>(`${prefix}-callback-key`).tagName).toBe('INPUT')
		);
		expect(field<HTMLInputElement>(`${prefix}-auth-key`).placeholder).toBe('path/to/key');
		expect(field<HTMLInputElement>(`${prefix}-callback-key`).placeholder).toBe(
			'path/to/callback-key'
		);
	});
});

describe('the SINDIT API Base URL default is the public URL (F14.1)', () => {
	const publicEnv = env as Record<string, string | undefined>;
	const saved = { ...publicEnv };

	afterEach(() => {
		for (const name of ['PUBLIC_SINDIT_BACKEND_API', 'PUBLIC_SINDIT_BACKEND_PUBLIC_URL']) {
			if (saved[name] === undefined) delete publicEnv[name];
			else publicEnv[name] = saved[name];
		}
	});

	async function defaultUrl() {
		openModal(CreateNewDataspace, { type: 'component', component: 'createNewDataspace' });
		await waitFor(() => expect(field<HTMLSelectElement>('ds-callback-key').tagName).toBe('SELECT'));
		return field<HTMLInputElement>('ds-sindit-url').value;
	}

	it('offers PUBLIC_SINDIT_BACKEND_PUBLIC_URL, not the internal API URL', async () => {
		publicEnv.PUBLIC_SINDIT_BACKEND_API = 'http://sindit:9017';
		publicEnv.PUBLIC_SINDIT_BACKEND_PUBLIC_URL = 'https://sindit.example.org';
		expect(await defaultUrl()).toBe('https://sindit.example.org');
	});

	it('offers PUBLIC_SINDIT_BACKEND_API while no public URL is set', async () => {
		publicEnv.PUBLIC_SINDIT_BACKEND_API = 'http://192.168.1.222:9017';
		delete publicEnv.PUBLIC_SINDIT_BACKEND_PUBLIC_URL;
		expect(await defaultUrl()).toBe('http://192.168.1.222:9017');
	});
});

describe('create dialog, label typed before the workspace lookup returns (F14.7b)', () => {
	/** Opens the dialog with the workspace lookup pending; settle it with the returned function. */
	function openPending() {
		let resolve!: (value: unknown) => void;
		api.getWorkspace.mockReturnValue(new Promise((res) => (resolve = res)));
		openModal(CreateNewDataspace, { type: 'component', component: 'createNewDataspace' });
		return resolve;
	}
	const typeInto = (id: string, value: string) =>
		fireEvent.input(field<HTMLInputElement>(id), { target: { value } });

	it('derives the URI from the label when the lookup returns', async () => {
		const resolve = openPending();
		await typeInto('ds-label', 'Partner EDC');
		resolve({ workspace_uri: 'http://sindit#ws-a/workspace' });
		await waitFor(() =>
			expect(field<HTMLInputElement>('ds-uri').value).toBe('http://sindit#ws-a/partner-edc')
		);
	});

	it('keeps a URI typed by hand before the lookup returns', async () => {
		const resolve = openPending();
		await typeInto('ds-label', 'Partner EDC');
		await typeInto('ds-uri', 'http://mine#edc');
		resolve({ workspace_uri: 'http://sindit#ws-a/workspace' });
		await waitFor(() =>
			expect(field<HTMLInputElement>('ds-workspace-uri').value).toBe('http://sindit#ws-a/workspace')
		);
		expect(field<HTMLInputElement>('ds-uri').value).toBe('http://mine#edc');
	});

	it('still starts with the default URI when no label was typed', async () => {
		const resolve = openPending();
		resolve({ workspace_uri: 'http://sindit#ws-a/workspace' });
		await waitFor(() =>
			expect(field<HTMLInputElement>('ds-uri').value).toBe('http://sindit#ws-a/dataspace')
		);
	});
});
