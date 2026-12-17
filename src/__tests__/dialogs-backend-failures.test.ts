import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, waitFor, cleanup, fireEvent } from '@testing-library/svelte';
import { get } from 'svelte/store';
import { tick } from 'svelte';
import type { AnyComponent } from './harness/component';
import type { ModalSettings, ModalStore } from '@skeletonlabs/skeleton';
import { isWorkspaceSelected, nodeClasses, selectedWorkspace } from '$lib/stores';
import type { DataspaceManagement } from '$lib/types';
import type { ToastState } from '$lib/components/states/toast-state.svelte';
import type { DataspacesState } from '$lib/components/states/dataspace-state.svelte';
import type { Connections } from '$lib/components/states/connections.svelte';
import type { Nodes } from '$lib/components/states/nodes-state.svelte';
import { escapeHtml } from '$lib/utils/confirm';
import { existingWorkspace, storedWorkspaceName } from '$lib/utils/workspace-name';

// Dialogs report what the backend did (F4.1): a dataspace test answered healthy: false, and
// publish/unpublish results the connector didn't confirm, are failures (FE-16); a failed create
// keeps its dialog open (FE-31); a workspace name in use is refused instead of opened (FE-36);
// deletes ask first and report a failure (FE-37). The APIs are mocked.

const api = vi.hoisted(() => ({
	testDataspaceConnection: vi.fn(),
	publishToDataspace: vi.fn(),
	unpublishFromDataspace: vi.fn(),
	deleteDataspaceManagement: vi.fn(),
	getAllDataspaces: vi.fn(),
	getAllNodes: vi.fn(),
	getAllNodesByClass: vi.fn(),
	deleteNode: vi.fn(),
	createAbstractNode: vi.fn(),
	createConnectionNode: vi.fn(),
	listWorkspaces: vi.fn(),
	getWorkspace: vi.fn(),
	switchWorkspace: vi.fn(),
	refreshConnectionByUri: vi.fn(),
	listSecretPaths: vi.fn()
}));
vi.mock('$apis/sindit-backend/dataspace', async (importOriginal) => ({
	...(await importOriginal<typeof import('$apis/sindit-backend/dataspace')>()),
	testDataspaceConnection: api.testDataspaceConnection,
	publishToDataspace: api.publishToDataspace,
	unpublishFromDataspace: api.unpublishFromDataspace,
	deleteDataspaceManagement: api.deleteDataspaceManagement,
	getAllDataspaces: api.getAllDataspaces
}));
vi.mock('$apis/sindit-backend/kg', async (importOriginal) => ({
	...(await importOriginal<typeof import('$apis/sindit-backend/kg')>()),
	getAllNodes: api.getAllNodes,
	getAllNodesByClass: api.getAllNodesByClass,
	deleteNode: api.deleteNode,
	createAbstractNode: api.createAbstractNode,
	createConnectionNode: api.createConnectionNode
}));
vi.mock('$apis/sindit-backend/workspace', async (importOriginal) => ({
	...(await importOriginal<typeof import('$apis/sindit-backend/workspace')>()),
	listWorkspaces: api.listWorkspaces,
	getWorkspace: api.getWorkspace,
	switchWorkspace: api.switchWorkspace
}));
vi.mock('$apis/sindit-backend/connection', async (importOriginal) => ({
	...(await importOriginal<typeof import('$apis/sindit-backend/connection')>()),
	refreshConnectionByUri: api.refreshConnectionByUri
}));
vi.mock('$apis/sindit-backend/vault', async (importOriginal) => ({
	...(await importOriginal<typeof import('$apis/sindit-backend/vault')>()),
	listSecretPaths: api.listSecretPaths
}));

import SessionHarness from './harness/SessionHarness.svelte';
import ModalHarness from './harness/ModalHarness.svelte';
import DataspacesPage from '../routes/dataspaces/+page.svelte';
import ConnectionsPage from '../routes/connections/+page.svelte';
import WorkspacesPage from '../routes/workspaces/+page.svelte';
import DashboardsPage from '../routes/dashboards/+page.svelte';
import PublishToDataspace from '$lib/modals/publish-to-dataspace.svelte';
import CreateNewConnection from '$lib/modals/create-new-connection.svelte';
import CreateNew from '$lib/modals/create-new.svelte';

type States = {
	toastState: ToastState;
	dataspacesState: DataspacesState;
	connectionsState: Connections;
	nodesState: Nodes;
	modalStore: ModalStore;
};
let states!: States;
let container: HTMLElement;

const toasts = () => get(states.toastState.toasts);
const titles = () => toasts().map((t) => t.title);
const errors = () => toasts().filter((t) => t.logLevel === 'error');
const modals = () => get(states.modalStore);
const button = (text: string) =>
	Array.from(container.querySelectorAll('button')).find((b) =>
		b.textContent?.trim().startsWith(text)
	) as HTMLButtonElement | undefined;

function openPage(page: AnyComponent, withModals = false) {
	({ container } = render(SessionHarness, {
		props: {
			page,
			// The new-workspace dialog in Skeleton's Modal, as the root layout registers it
			modals: withModals ? { createNew: { ref: CreateNew } } : null,
			onStates: (s: States) => (states = s)
		}
	}));
}

function openModal(modal: AnyComponent, settings: ModalSettings, skeletonModal = false) {
	({ container } = render(ModalHarness, {
		props: { modal, settings, skeletonModal, onStates: (s: States) => (states = s) }
	}));
}

const dataspace = {
	uri: 'http://sindit#ws-a/edc',
	label: 'EDC A',
	endpoint: 'https://edc.example',
	dataspaceAssets: [{ uri: 'http://sindit#ws-a/pump' }]
};

beforeEach(() => {
	for (const fn of Object.values(api)) fn.mockReset();
	api.getWorkspace.mockResolvedValue({ name: 'ws-a', uri: 'http://sindit#ws-a' });
	api.listSecretPaths.mockResolvedValue({ secret_paths: [] });
	api.getAllDataspaces.mockResolvedValue([dataspace]);
	selectedWorkspace.set('ws-a');
	isWorkspaceSelected.set(true);
	vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
	selectedWorkspace.set('');
	isWorkspaceSelected.set(false);
});

describe('dataspace results (FE-16)', () => {
	async function openDataspaces() {
		openPage(DataspacesPage);
		await waitFor(() => expect(container.textContent).toContain('EDC A'));
	}

	it('reports a test answered with healthy: false as a failure', async () => {
		api.testDataspaceConnection.mockResolvedValue({
			healthy: false,
			reason: 'connector not started'
		});
		await openDataspaces();

		await fireEvent.click(button('Test')!);

		await waitFor(() => expect(titles()).toContain('Test Failed'));
		expect(errors()[0].message).toContain('connector not started');
		expect(titles()).not.toContain('Connection Tested');
		expect(get(states.dataspacesState.dataspaces)[0].isActive).toBe(false);
	});

	it('reports a healthy test as reachable', async () => {
		api.testDataspaceConnection.mockResolvedValue({ healthy: true });
		await openDataspaces();

		await fireEvent.click(button('Test')!);

		await waitFor(() => expect(titles()).toContain('Connection Tested'));
		expect(get(states.dataspacesState.dataspaces)[0].isActive).toBe(true);
	});

	it('keeps an asset the connector did not confirm unpublishing, and says so', async () => {
		api.unpublishFromDataspace.mockResolvedValue({
			requested: ['http://sindit#ws-a/pump'],
			unpublished: []
		});
		await openDataspaces();

		await fireEvent.click(container.querySelector('[title="Unpublish asset"]')!);

		await waitFor(() => expect(titles()).toContain('Unpublish Not Confirmed'));
		expect(titles()).not.toContain('Asset Unpublished');
		expect(errors()[0].message).toContain(
			'Not unpublished (no reason given): "http://sindit#ws-a/pump".'
		);
		expect(get(states.dataspacesState.dataspaces)[0].dataspaceAssets).toEqual([
			{ uri: 'http://sindit#ws-a/pump' }
		]);
	});

	it('names the nodes the connector did not confirm unpublishing, without a reason (F9.3)', async () => {
		const valve = 'http://sindit#ws-a/valve';
		api.unpublishFromDataspace.mockResolvedValue({
			requested: ['http://sindit#ws-a/pump', valve],
			unpublished: ['http://sindit#ws-a/pump']
		});
		await openDataspaces();

		await fireEvent.click(container.querySelector('[title="Unpublish asset"]')!);

		await waitFor(() => expect(titles()).toContain('Unpublish Not Confirmed'));
		const message = errors().find((t) => t.title === 'Unpublish Not Confirmed')?.message;
		expect(message).toContain(`Not unpublished (no reason given): "${valve}".`);
		expect(message).not.toContain('pump');
		expect(get(states.dataspacesState.dataspaces)[0].dataspaceAssets).toEqual([]);
	});

	it('keeps only the listed assets not confirmed when the answer names others (F9.3)', async () => {
		const pump = 'http://sindit#ws-a/pump';
		const valve = 'http://sindit#ws-a/valve';
		api.getAllDataspaces.mockResolvedValue([
			{ ...dataspace, dataspaceAssets: [{ uri: pump }, { uri: valve }] }
		]);
		api.unpublishFromDataspace.mockResolvedValue({
			requested: [pump, valve],
			unpublished: [valve]
		});
		await openDataspaces();

		// The first listed asset: the pump
		await fireEvent.click(container.querySelector('[title="Unpublish asset"]')!);

		await waitFor(() => expect(titles()).toContain('Unpublish Not Confirmed'));
		expect(errors()[0].message).toContain(`Not unpublished (no reason given): "${pump}".`);
		expect(get(states.dataspacesState.dataspaces)[0].dataspaceAssets).toEqual([{ uri: pump }]);
	});

	it('removes an asset the connector confirmed unpublishing', async () => {
		api.unpublishFromDataspace.mockResolvedValue({
			requested: ['http://sindit#ws-a/pump'],
			unpublished: ['http://sindit#ws-a/pump']
		});
		await openDataspaces();

		await fireEvent.click(container.querySelector('[title="Unpublish asset"]')!);

		await waitFor(() => expect(titles()).toContain('Asset Unpublished'));
		expect(get(states.dataspacesState.dataspaces)[0].dataspaceAssets).toEqual([]);
	});

	describe('publishing', () => {
		const a = 'http://sindit#ws-a/motor';
		const b = 'http://sindit#ws-a/valve';

		// Publishes Motor and Valve; `skeletonModal` shows the dialog in Skeleton's Modal
		async function publishBoth(skeletonModal = false) {
			api.getAllNodes.mockResolvedValue([
				{ uri: a, label: 'Motor', class_uri: nodeClasses.AbstractAsset },
				{ uri: b, label: 'Valve', class_uri: nodeClasses.AbstractAsset }
			]);
			openModal(
				PublishToDataspace,
				{
					type: 'component',
					component: 'publishToDataspace',
					meta: { dataspaceId: 'ds-a', existingAssets: [] }
				},
				skeletonModal
			);
			states.dataspacesState.addDataspace({
				id: 'ds-a',
				dataspaceAssets: []
			} as unknown as DataspaceManagement);
			await waitFor(() => expect(container.textContent).toContain('Valve'));
			await fireEvent.click(button('Select all')!);
			await fireEvent.click(button('Publish (2)')!);
		}

		const closeButton = () => container.querySelector('[aria-label="Close"]') as HTMLButtonElement;
		const backdrop = () => container.querySelector('[data-testid="modal-backdrop"]')!;
		async function tryToClose() {
			await fireEvent.keyDown(window, { key: 'Escape', code: 'Escape' });
			await fireEvent.mouseDown(backdrop());
			await fireEvent.mouseUp(backdrop());
		}

		// Decision 27: the dialog stays open while a publish runs, so its result is shown
		it('cannot be closed while a publish runs, and closes again when it ends', async () => {
			let answer!: (r: unknown) => void;
			api.publishToDataspace.mockReturnValue(new Promise((r) => (answer = r)));
			await publishBoth(true);

			expect(button('Cancel')!.disabled).toBe(true);
			expect(closeButton().disabled).toBe(true);
			expect(container.querySelector('[role="status"]')?.textContent).toContain('Publishing…');
			await tryToClose();
			expect(modals()).toHaveLength(1);

			answer({ requested: [a, b], published: [a], failed: { [b]: 'EDC publish failed' } });
			await waitFor(() => expect(failures()).toEqual([`Valve ${b}: EDC publish failed`]));
			expect(button('Cancel')!.disabled).toBe(false);
			expect(closeButton().disabled).toBe(false);
			await fireEvent.keyDown(window, { key: 'Escape', code: 'Escape' });
			expect(modals()).toHaveLength(0);
		});

		it('closes on a backdrop click when no publish runs', async () => {
			api.getAllNodes.mockResolvedValue([
				{ uri: a, label: 'Motor', class_uri: nodeClasses.AbstractAsset }
			]);
			openModal(
				PublishToDataspace,
				{
					type: 'component',
					component: 'publishToDataspace',
					meta: { dataspaceId: 'ds-a', existingAssets: [] }
				},
				true
			);
			await waitFor(() => expect(container.textContent).toContain('Motor'));
			await fireEvent.mouseDown(backdrop());
			await fireEvent.mouseUp(backdrop());
			expect(modals()).toHaveLength(0);
		});

		it('keeps the dialog open with the nodes the connector did not confirm', async () => {
			api.publishToDataspace.mockResolvedValue({ requested: [a, b], published: [a] });
			await publishBoth();

			await waitFor(() => expect(titles()).toContain('Partly Published'));
			expect(titles()).not.toContain('Published');
			expect(modals()).toHaveLength(1);
			// Only the node published is listed in the dataspace; the other stays selected
			expect(get(states.dataspacesState.dataspaces)[0].dataspaceAssets).toEqual([{ uri: a }]);
			expect(container.textContent).not.toContain('Motor');
			expect(button('Publish (1)')).toBeDefined();
		});

		// F8.7: the backend's `failed` (URI -> reason, B3.4a) is shown per node, as text
		const failures = () =>
			Array.from(container.querySelectorAll('[data-testid="publish-failures"] li')).map((li) =>
				li.textContent?.replace(/\s+/g, ' ').trim()
			);

		it('shows each node not published with the reason the backend gives', async () => {
			api.publishToDataspace.mockResolvedValue({
				requested: [a, b],
				published: [],
				failed: { [a]: 'EDC publish failed', [b]: 'not found' }
			});
			await publishBoth();

			await waitFor(() => expect(titles()).toContain('Not Published'));
			expect(modals()).toHaveLength(1);
			expect(failures()).toEqual([`Motor ${a}: EDC publish failed`, `Valve ${b}: not found`]);
			expect(toasts().find((t) => t.title === 'Not Published')?.message).toContain(
				'reasons are listed'
			);
		});

		it('names a node the answer gives no reason for as such (F12.1)', async () => {
			api.publishToDataspace.mockResolvedValue({
				requested: [a, b],
				published: [a],
				failed: { [b]: '  ' }
			});
			await publishBoth();

			await waitFor(() => expect(titles()).toContain('Partly Published'));
			expect(failures()).toEqual([`Valve ${b}: no reason given`]);
		});

		it('shows a reason as text, never as markup', async () => {
			api.publishToDataspace.mockResolvedValue({
				requested: [a, b],
				published: [a],
				failed: { [b]: '<img src=x onerror="alert(1)">' }
			});
			await publishBoth();

			await waitFor(() => expect(failures()).toHaveLength(1));
			expect(failures()[0]).toBe(`Valve ${b}: <img src=x onerror="alert(1)">`);
			expect(container.querySelector('[data-testid="publish-failures"] img')).toBeNull();
		});

		it('keeps the selection while a publish runs', async () => {
			let answer!: (r: unknown) => void;
			api.publishToDataspace.mockReturnValue(new Promise((r) => (answer = r)));
			await publishBoth();

			await fireEvent.click(button('Deselect all')!);
			await fireEvent.click(Array.from(container.querySelectorAll('li button'))[0]);
			expect(container.textContent).toContain('2 selected');

			answer({ requested: [a, b], published: [a] });
			await waitFor(() => expect(titles()).toContain('Partly Published'));
			expect(container.textContent).toContain('1 selected');
		});

		it('the reasons stay in a focusable scroll area when a search hides every node', async () => {
			api.publishToDataspace.mockResolvedValue({
				requested: [a, b],
				published: [a],
				failed: { [b]: 'EDC publish failed' }
			});
			await publishBoth();
			await waitFor(() => expect(failures()).toHaveLength(1));
			await fireEvent.input(container.querySelector('#publish-node-search')!, {
				target: { value: 'nothing matches' }
			});

			expect(container.querySelectorAll('li button')).toHaveLength(0);
			const area = container.querySelector('[aria-label="Nodes to publish"]') as HTMLElement;
			expect(area.tabIndex).toBe(0);
			expect(area.querySelector('[data-testid="publish-failures"]')).not.toBeNull();
		});

		it('closes the dialog when every node was published', async () => {
			api.publishToDataspace.mockResolvedValue({
				requested: [a, b],
				published: [a, b],
				failed: {}
			});
			await publishBoth();

			await waitFor(() => expect(titles()).toContain('Published'));
			expect(titles()).toEqual(['Published']);
			expect(modals()).toHaveLength(0);
			expect(get(states.dataspacesState.dataspaces)[0].dataspaceAssets).toEqual([
				{ uri: a },
				{ uri: b }
			]);
		});
	});
});

describe('a failed create keeps its dialog open (FE-31)', () => {
	it('connection: no success message, the dialog stays', async () => {
		api.createConnectionNode.mockRejectedValue(new Error('Error performing POST request 422'));
		openModal(CreateNewConnection, { type: 'component', component: 'createNewConnection' });
		await waitFor(() => expect(container.querySelector('#conn-label')).not.toBeNull());

		await fireEvent.input(container.querySelector('#conn-label')!, { target: { value: 'Broker' } });
		await fireEvent.change(container.querySelector('#conn-type')!, { target: { value: 'MQTT' } });
		await fireEvent.input(container.querySelector('#conn-host')!, {
			target: { value: 'mqtt.local' }
		});
		await fireEvent.input(container.querySelector('#conn-port')!, { target: { value: '1883' } });
		await fireEvent.click(button('Create')!);

		await waitFor(() => expect(errors()).toHaveLength(1));
		expect(titles()).not.toContain('Connection Created');
		expect(modals()).toHaveLength(1);
		expect(get(states.connectionsState.connections)).toEqual([]);
	});
});

describe('creating a workspace with a name in use (FE-36)', () => {
	const workspaces = [
		{ name: 'ws-a', uri: 'http://sindit#ws-a', is_default: true },
		{ name: 'plant-2', uri: 'http://sindit#plant-2', is_default: false }
	];

	async function openCreate() {
		api.listWorkspaces.mockResolvedValue(workspaces);
		openPage(WorkspacesPage);
		await waitFor(() => expect(container.textContent).toContain('plant-2'));
		await fireEvent.click(button('Create Workspace')!);
		return modals()[0];
	}

	it('the dialog refuses a name the backend stores as one in use', async () => {
		const settings = await openCreate();
		expect(settings.title).toBe('New Workspace'); // the dialog's accessible name (F10.3)
		const validate = settings.meta.validate as (name: string) => string;

		expect(validate('plant 2')).toContain('"plant-2" already exists');
		expect(validate('plant-3')).toBe('');
	});

	it('nothing is switched to when the name is taken meanwhile', async () => {
		const settings = await openCreate();
		api.listWorkspaces.mockResolvedValue([
			...workspaces,
			{ name: 'line-9', uri: 'http://sindit#line-9' }
		]);

		// False: the dialog stays open, and its check now knows the name
		expect(await settings.response!({ name: 'line 9' })).toBe(false);

		expect(titles()).toContain('Workspace Exists');
		expect(api.switchWorkspace).not.toHaveBeenCalled();
		expect(get(selectedWorkspace)).toBe('ws-a');
		expect((settings.meta.validate as (name: string) => string)('line 9')).toContain(
			'already exists'
		);
		expect(container.textContent).toContain('line-9');
	});

	it('a new name selects the workspace the backend names in its answer', async () => {
		const settings = await openCreate();
		api.switchWorkspace.mockResolvedValue({
			name: 'line-9',
			uri: 'http://sindit#line-9',
			is_default: true
		});
		const lookups = api.getWorkspace.mock.calls.length;

		settings.response!({ name: 'line 9' });

		await waitFor(() => expect(titles()).toContain('Workspace Active'));
		expect(api.switchWorkspace).toHaveBeenCalledWith('line 9', { createOnly: true });
		expect(toasts().find((t) => t.title === 'Workspace Active')?.message).toContain('"line-9"');
		expect(get(selectedWorkspace)).toBe('line-9');
		expect(api.getWorkspace.mock.calls.length).toBe(lookups);
	});

	it('the dialog shows the message and does not submit', async () => {
		const response = vi.fn();
		openModal(CreateNew, {
			type: 'component',
			component: 'createNew',
			meta: {
				name: 'workspace',
				validate: (n: string) => (existingWorkspace(n, workspaces) ? 'in use' : '')
			},
			response
		});
		const input = container.querySelector('#ws-name') as HTMLInputElement;
		expect(document.activeElement).toBe(input); // the name field has focus, as with autofocus (F6.2)

		await fireEvent.input(input, { target: { value: 'plant 2' } });

		expect(container.querySelector('[role="alert"]')?.textContent).toBe('in use');
		expect(button('Create Workspace')!.disabled).toBe(true);
		await fireEvent.submit(input.form!); // Enter in the name field
		expect(response).not.toHaveBeenCalled();
		expect(modals()).toHaveLength(1);
	});

	// F10.3: the dialog takes Enter as a form (no keydown handler of its own, no a11y ignore)
	it('the dialog is one named dialog and submits a free name with Enter', async () => {
		const response = vi.fn();
		openModal(
			CreateNew,
			{
				type: 'component',
				component: 'createNew',
				title: 'New Workspace',
				meta: { name: 'workspace', validate: () => '' },
				response
			},
			true
		);
		const dialogs = container.querySelectorAll('[role="dialog"]');
		expect(dialogs).toHaveLength(1); // Skeleton's, not one inside it too
		expect(dialogs[0].getAttribute('aria-label')).toBe('New Workspace');
		const input = container.querySelector('#ws-name') as HTMLInputElement;
		await fireEvent.input(input, { target: { value: 'line 9' } });

		await fireEvent.submit(input.form!);

		expect(response).toHaveBeenCalledWith({ name: 'line 9' });
		await waitFor(() => expect(modals()).toHaveLength(0));
	});

	it('Escape closes the dialog without answering its opener', async () => {
		const response = vi.fn();
		openModal(
			CreateNew,
			{ type: 'component', component: 'createNew', meta: { name: 'workspace' }, response },
			true
		);
		const input = container.querySelector('#ws-name') as HTMLInputElement;
		await fireEvent.input(input, { target: { value: 'line 9' } });

		await fireEvent.keyDown(input, { key: 'Escape', code: 'Escape' });

		expect(modals()).toHaveLength(0);
		expect(response).not.toHaveBeenCalled();
	});

	it('Escape closes only this dialog, not the one queued after it', async () => {
		const response = vi.fn();
		const next = vi.fn();
		openModal(
			CreateNew,
			{ type: 'component', component: 'createNew', meta: { name: 'workspace' }, response },
			true
		);
		states.modalStore.trigger({ type: 'confirm', title: 'Next', response: next });
		expect(modals()).toHaveLength(2);
		// Skeleton's Modal draws its content again when the queue changes ({#key $modalStore}):
		// let it, so the key goes to the dialog shown, not to the one it replaced
		await tick();

		await fireEvent.keyDown(container.querySelector('#ws-name')!, {
			key: 'Escape',
			code: 'Escape'
		});

		expect(modals()).toHaveLength(1);
		expect(modals()[0].title).toBe('Next');
		expect(next).not.toHaveBeenCalled();
		expect(response).not.toHaveBeenCalled();
	});

	it('the dialog stays open while the create runs and when nothing was created', async () => {
		let answer!: (created: boolean) => void;
		// The name is taken while the create runs: the check knows it afterwards
		let taken = false;
		openModal(CreateNew, {
			type: 'component',
			component: 'createNew',
			meta: { name: 'workspace', validate: () => (taken ? 'in use' : '') },
			response: () => new Promise<boolean>((r) => (answer = r))
		});
		await fireEvent.input(container.querySelector('#ws-name')!, { target: { value: 'line 9' } });

		await fireEvent.click(button('Create Workspace')!);
		expect(button('Creating')!.disabled).toBe(true);
		taken = true;
		answer(false);
		await waitFor(() =>
			expect(container.querySelector('[role="alert"]')?.textContent).toBe('in use')
		);
		expect(button('Create Workspace')!.disabled).toBe(true);
		expect(modals()).toHaveLength(1);
		expect((container.querySelector('#ws-name') as HTMLInputElement).value).toBe('line 9');

		taken = false;
		await fireEvent.input(container.querySelector('#ws-name')!, { target: { value: 'line 10' } });
		await fireEvent.click(button('Create Workspace')!);
		answer(true);
		await waitFor(() => expect(modals()).toHaveLength(0));
	});

	it('names are compared as the backend stores them', () => {
		expect(storedWorkspaceName('plant 2')).toBe('plant-2');
		expect(storedWorkspaceName('Größe_1')).toBe('Größe-1');
		expect(storedWorkspaceName('https://example.org/ws#line-9')).toBe('line-9');
		expect(storedWorkspaceName('http://example.org/a/b/')).toBe('b');
		expect(existingWorkspace('Plant 2', workspaces)).toBeUndefined();
	});
});

// F11.3: Skeleton answers a backdrop click with `undefined`; F11.4: each page names its own thing
describe('the new-workspace dialog on the workspaces and dashboards pages (F11.3, F11.4)', () => {
	const backdrop = () => container.querySelector('[data-testid="modal-backdrop"]')!;
	const heading = () => container.querySelector('[role="dialog"] h2')?.textContent?.trim();
	const dialogButton = (text: string) =>
		Array.from(container.querySelectorAll('[role="dialog"] button')).find((b) =>
			b.textContent?.trim().startsWith(text)
		) as HTMLButtonElement | undefined;
	const dashboardButtons = () =>
		Array.from(container.querySelectorAll('main button')).map((b) => b.textContent?.trim());

	async function openWorkspaces() {
		api.listWorkspaces.mockResolvedValue([{ name: 'ws-a', uri: 'http://sindit#ws-a' }]);
		openPage(WorkspacesPage, true);
		await waitFor(() => expect(container.textContent).toContain('ws-a'));
		await fireEvent.click(button('Create Workspace')!);
		await waitFor(() => expect(container.querySelector('#ws-name')).not.toBeNull());
	}

	async function openDashboards() {
		openPage(DashboardsPage, true);
		await fireEvent.click(button('Create new')!);
		await waitFor(() => expect(container.querySelector('#ws-name')).not.toBeNull());
	}

	async function clickBackdrop() {
		const errors = vi.fn();
		window.addEventListener('error', errors);
		try {
			await fireEvent.mouseDown(backdrop());
			await fireEvent.mouseUp(backdrop());
		} finally {
			window.removeEventListener('error', errors);
		}
		return errors;
	}

	async function submitName(name: string) {
		const input = container.querySelector('#ws-name') as HTMLInputElement;
		await fireEvent.input(input, { target: { value: name } });
		await fireEvent.submit(input.form!);
	}

	it('closing the workspaces dialog by its backdrop throws nothing and creates nothing', async () => {
		await openWorkspaces();
		const settings = modals()[0];
		for (const answer of [undefined, false, {}, { name: '' }])
			expect(() => settings.response!(answer)).not.toThrow();

		expect((await clickBackdrop()).mock.calls).toHaveLength(0);

		expect(modals()).toHaveLength(0);
		await new Promise((r) => setTimeout(r, 0));
		expect(api.switchWorkspace).not.toHaveBeenCalled();
		expect(api.listWorkspaces).toHaveBeenCalledTimes(1); // the page's list only
		expect(errors()).toEqual([]);
	});

	it('a name submitted in the workspaces dialog still creates the workspace', async () => {
		await openWorkspaces();
		api.switchWorkspace.mockResolvedValue({ name: 'line-9', uri: 'http://sindit#line-9' });

		await submitName('line 9');

		await waitFor(() =>
			expect(api.switchWorkspace).toHaveBeenCalledWith('line 9', { createOnly: true })
		);
	});

	it('closing the dashboards dialog by its backdrop throws nothing and adds nothing', async () => {
		await openDashboards();
		const settings = modals()[0];
		for (const answer of [undefined, false, {}, { name: '' }])
			expect(() => settings.response!(answer)).not.toThrow();

		expect((await clickBackdrop()).mock.calls).toHaveLength(0);

		expect(modals()).toHaveLength(0);
		expect(dashboardButtons()).toEqual([]);
	});

	it('a name submitted in the dashboards dialog still adds the dashboard', async () => {
		await openDashboards();

		await submitName('line 9');

		await waitFor(() => expect(dashboardButtons()).toEqual(['line 9']));
		expect(modals()).toHaveLength(0);
	});

	it('the dashboards dialog names a dashboard', async () => {
		await openDashboards();

		expect(modals()[0].title).toBe('New Dashboard');
		expect(heading()).toBe('New Dashboard');
		expect(container.querySelector('label[for="ws-name"]')?.textContent).toContain(
			'Dashboard Name'
		);
		expect(container.querySelector('#ws-name')?.getAttribute('placeholder')).toBe('my-dashboard');
		expect(dialogButton('Create Dashboard')).toBeDefined();
		expect(container.querySelector('[role="dialog"]')?.textContent).not.toMatch(/workspace/i);
	});

	it('the workspaces dialog keeps its own texts', async () => {
		await openWorkspaces();

		expect(modals()[0].title).toBe('New Workspace');
		expect(heading()).toBe('New Workspace');
		expect(container.querySelector('label[for="ws-name"]')?.textContent).toContain(
			'Workspace Name'
		);
		expect(container.querySelector('#ws-name')?.getAttribute('placeholder')).toBe('my-workspace');
		expect(dialogButton('Create Workspace')).toBeDefined();
		expect(container.querySelector('[role="dialog"]')?.textContent).not.toMatch(/dashboard/i);
	});
});

describe('deletes ask first and report failures (FE-37)', () => {
	const connection = {
		uri: 'http://sindit#ws-a/broker',
		class_uri: nodeClasses.Connection,
		label: 'Broker <b>A</b>',
		host: 'broker.example',
		port: 1883,
		type: 'MQTT'
	};

	async function clickDeleteConnection() {
		api.getAllNodesByClass.mockResolvedValue([connection]);
		openPage(ConnectionsPage);
		await waitFor(() => expect(container.textContent).toContain('Broker <b>A</b>'));
		await fireEvent.click(container.querySelector('[title="Delete this connection"]')!);
		return modals()[0];
	}

	it('a connection is deleted only after confirming', async () => {
		api.deleteNode.mockResolvedValue(new Response(null, { status: 200 }));
		const confirm = await clickDeleteConnection();

		expect(confirm.type).toBe('confirm');
		// The name is shown as text: Skeleton renders the body as HTML
		expect(confirm.body).toContain('Broker &lt;b&gt;A&lt;/b&gt;');
		expect(api.deleteNode).not.toHaveBeenCalled();

		confirm.response!(false);
		await new Promise((r) => setTimeout(r, 0));
		expect(api.deleteNode).not.toHaveBeenCalled();

		await fireEvent.click(container.querySelector('[title="Delete this connection"]')!);
		modals()[0].response!(true);

		await waitFor(() => expect(titles()).toContain('Connection Deleted'));
		expect(api.deleteNode).toHaveBeenCalledWith('http://sindit#ws-a/broker');
		expect(container.textContent).not.toContain('Broker <b>A</b>');
	});

	it('a failed connection delete shows an error and keeps the connection', async () => {
		api.deleteNode.mockRejectedValue(new Error('Error performing DELETE request 500'));
		const confirm = await clickDeleteConnection();

		confirm.response!(true);

		await waitFor(() => expect(errors()).toHaveLength(1));
		expect(errors()[0].message).toContain('500');
		expect(titles()).not.toContain('Connection Deleted');
		expect(container.textContent).toContain('Broker <b>A</b>');
	});

	it('a dataspace is deleted only after confirming', async () => {
		api.deleteDataspaceManagement.mockResolvedValue(undefined);
		openPage(DataspacesPage);
		await waitFor(() => expect(container.textContent).toContain('EDC A'));

		await fireEvent.click(container.querySelector('[title="Remove this dataspace node"]')!);
		expect(modals()[0].type).toBe('confirm');
		expect(api.deleteDataspaceManagement).not.toHaveBeenCalled();

		modals()[0].response!(true);

		await waitFor(() => expect(titles()).toContain('Dataspace Deleted'));
		expect(api.deleteDataspaceManagement).toHaveBeenCalledWith('http://sindit#ws-a/edc');
	});

	it('escapes text for HTML', () => {
		expect(escapeHtml(`<img src=x onerror="a('b')">&`)).toBe(
			'&lt;img src=x onerror=&quot;a(&#39;b&#39;)&quot;&gt;&amp;'
		);
	});
});
