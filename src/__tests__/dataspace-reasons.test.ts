import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, waitFor, cleanup, fireEvent } from '@testing-library/svelte';
import { get } from 'svelte/store';
import type { AnyComponent } from './harness/component';
import type { ModalSettings } from '@skeletonlabs/skeleton';
import { isWorkspaceSelected, nodeClasses, selectedWorkspace } from '$lib/stores';
import type { DataspaceManagement } from '$lib/types';
import type { ToastState } from '$lib/components/states/toast-state.svelte';
import type { DataspacesState } from '$lib/components/states/dataspace-state.svelte';
import { requestFailed } from '$apis/sindit-backend/failure';
import { dataspaceReasonText, NO_REASON } from '$lib/utils/dataspace-reasons';

// F12.1: unpublish and push say why each node failed. Backend develop d8c501f answers both with
// `failed` (node URI -> fixed reason); the deployed 2.2.0 leaves it out, and its unpublish may
// answer 502. One helper explains the known reasons for publish, unpublish and push. The
// backend is mocked.

const api = vi.hoisted(() => ({
	getAllDataspaces: vi.fn(),
	unpublishFromDataspace: vi.fn(),
	publishToDataspace: vi.fn(),
	syncDataspace: vi.fn(),
	getAllNodes: vi.fn(),
	getWorkspace: vi.fn(),
	listSecretPaths: vi.fn()
}));
vi.mock('$apis/sindit-backend/dataspace', async (importOriginal) => ({
	...(await importOriginal<typeof import('$apis/sindit-backend/dataspace')>()),
	getAllDataspaces: api.getAllDataspaces,
	unpublishFromDataspace: api.unpublishFromDataspace,
	publishToDataspace: api.publishToDataspace,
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

type States = { toastState: ToastState; dataspacesState: DataspacesState };
let states!: States;
let container: HTMLElement;

const toasts = () => get(states.toastState.toasts);
const toast = (title: string) => toasts().find((t) => t.title === title);
const titles = () => toasts().map((t) => t.title);
const button = (text: string) =>
	Array.from(container.querySelectorAll('button')).find((b) =>
		b.textContent?.trim().startsWith(text)
	) as HTMLButtonElement | undefined;
const assets = () => get(states.dataspacesState.dataspaces)[0].dataspaceAssets;

const AGREEMENTS =
	'agreements kept. A consumer has an agreement on this asset: the offer is withdrawn, the agreement stays.';
const OWNED =
	'owned by another dataspace or workspace. Another dataspace or workspace published this asset on the connector; it is left as it is.';
const UNKNOWN = 'connector busy <b>later</b>';
// F13.3 (backend B8.3): only assets and properties are offered; a node of another class listed
// before stays on the published list and every push reports it as `not publishable`.
const NOT_PUBLISHABLE_PUSH =
	"not publishable. This node can't be offered (only assets and properties can): its offer is withdrawn, and unpublishing it removes it from the published list.";

const pump = 'http://sindit#ws-a/pump';
const valve = 'http://sindit#ws-a/valve';
const dataspace = {
	uri: 'http://sindit#ws-a/edc',
	label: 'EDC A',
	endpoint: 'https://edc.example',
	dataspaceAssets: [{ uri: pump }, { uri: valve }]
};

async function openDataspaces() {
	({ container } = render(SessionHarness, {
		props: { page: DataspacesPage, onStates: (s: States) => (states = s) }
	}));
	await waitFor(() => expect(container.textContent).toContain('EDC A'));
}

// Unpublishes the first asset listed (the pump)
async function unpublishPump(answer: unknown) {
	api.unpublishFromDataspace.mockResolvedValue(answer);
	await openDataspaces();
	await fireEvent.click(container.querySelector('[title="Unpublish asset"]')!);
}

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

describe('the reason shown', () => {
	it('explains a known reason, shows another as its text, and a missing one as none given', () => {
		expect(dataspaceReasonText('agreements kept', 'unpublish')).toBe(AGREEMENTS);
		expect(dataspaceReasonText('owned by another dataspace or workspace', 'publish')).toBe(OWNED);
		expect(dataspaceReasonText('dataspace not running', 'unpublish')).toContain(
			"withdrawn at the dataspace's next sync"
		);
		expect(dataspaceReasonText('old offer not withdrawn', 'push')).toMatch(
			/^old offer not withdrawn\. /
		);
		expect(dataspaceReasonText('not publishable', 'push')).toBe(NOT_PUBLISHABLE_PUSH);
		expect(dataspaceReasonText('not publishable', 'publish')).toBe('not publishable');
		expect(dataspaceReasonText('not publishable', 'unpublish')).toBe('not publishable');
		expect(dataspaceReasonText(UNKNOWN, 'push')).toBe(UNKNOWN);
		expect(dataspaceReasonText('constructor', 'unpublish')).toBe('constructor');
		expect(dataspaceReasonText(undefined, 'unpublish')).toBe(NO_REASON);
		expect(NO_REASON).toBe('no reason given');
	});
});

describe('unpublish says why (d8c501f)', () => {
	it('names each node with its reason, keeps only those still offered, and warns', async () => {
		await unpublishPump({
			requested: [pump, valve],
			unpublished: [],
			failed: { [pump]: 'agreements kept', [valve]: 'EDC unpublish failed' }
		});

		await waitFor(() => expect(titles()).toContain('Unpublish Incomplete'));
		const shown = toast('Unpublish Incomplete')!;
		expect(shown.logLevel).toBe('warning');
		expect(shown.message).toContain(`"${pump}": ${AGREEMENTS}`);
		expect(shown.message).toContain(`"${valve}": EDC unpublish failed`);
		expect(shown.message).toContain(
			`Partners may still see "${valve}". A Push withdraws them once the connector is reachable`
		);
		expect(shown.message).not.toContain('no reason given');
		expect(assets()).toEqual([{ uri: valve }]);
	});

	it('advises a Push only for offers of this dataspace, not for one owned elsewhere', async () => {
		await unpublishPump({
			requested: [pump, valve],
			unpublished: [],
			failed: {
				[pump]: 'owned by another dataspace or workspace',
				[valve]: 'dataspace not running'
			}
		});

		await waitFor(() => expect(titles()).toContain('Unpublish Incomplete'));
		const message = toast('Unpublish Incomplete')!.message;
		expect(message).toContain(`"${pump}": ${OWNED}`);
		expect(message).toContain(
			`Partners may still see "${pump}", "${valve}". A Push withdraws "${valve}" once`
		);
		expect(assets()).toEqual([{ uri: pump }, { uri: valve }]);
		cleanup();

		await unpublishPump({
			requested: [pump],
			unpublished: [],
			failed: { [pump]: 'owned by another dataspace or workspace' }
		});
		await waitFor(() => expect(titles()).toContain('Unpublish Incomplete'));
		expect(toast('Unpublish Incomplete')!.message).toMatch(/Partners may still see "[^"]+"\.$/);
	});

	it('only offers withdrawn (agreements kept, not published) is an info', async () => {
		await unpublishPump({
			requested: [pump, valve],
			unpublished: [],
			failed: { [pump]: 'agreements kept', [valve]: 'not published' }
		});

		await waitFor(() => expect(titles()).toContain('Offer Withdrawn'));
		const shown = toast('Offer Withdrawn')!;
		expect(shown.logLevel).toBe('info');
		expect(shown.message).toContain(`"${pump}": ${AGREEMENTS}`);
		expect(shown.message).toContain(`"${valve}": not published`);
		expect(shown.message).not.toContain('Partners may still');
		expect(toasts().filter((t) => t.logLevel !== 'info')).toEqual([]);
		expect(assets()).toEqual([]);
	});

	it('every node agreements kept is an info', async () => {
		await unpublishPump({
			requested: [pump],
			unpublished: [],
			failed: { [pump]: 'agreements kept' }
		});

		await waitFor(() => expect(titles()).toContain('Offer Withdrawn'));
		expect(toast('Offer Withdrawn')!.logLevel).toBe('info');
		expect(assets()).toEqual([{ uri: valve }]);
	});

	it('shows an unknown reason as it is, and an empty failed with all unpublished as success', async () => {
		await unpublishPump({ requested: [pump], unpublished: [], failed: { [pump]: UNKNOWN } });
		await waitFor(() => expect(titles()).toContain('Unpublish Incomplete'));
		expect(toast('Unpublish Incomplete')!.message).toContain(`"${pump}": ${UNKNOWN}`);
		expect(assets()).toEqual([{ uri: pump }, { uri: valve }]);
		cleanup();

		await unpublishPump({ requested: [pump], unpublished: [pump], failed: {} });
		await waitFor(() => expect(titles()).toContain('Asset Unpublished'));
		expect(assets()).toEqual([{ uri: valve }]);
	});

	it('an answer without failed (2.2.0) keeps the text without reasons (F9.3)', async () => {
		await unpublishPump({ requested: [pump], unpublished: [] });

		await waitFor(() => expect(titles()).toContain('Unpublish Not Confirmed'));
		const shown = toast('Unpublish Not Confirmed')!;
		expect(shown.logLevel).toBe('error');
		expect(shown.message).toContain(`Not unpublished (no reason given): "${pump}".`);
		expect(assets()).toEqual([{ uri: pump }, { uri: valve }]);
	});

	it('a 502 (2.2.0) still shows the failure', async () => {
		const url = '/api/proxy?endpoint=dataspace/publish';
		const response = new Response(JSON.stringify({ detail: 'EDC request failed' }), {
			status: 502,
			headers: { 'Content-Type': 'application/json' }
		});
		api.unpublishFromDataspace.mockRejectedValue(await requestFailed(response, url));
		await openDataspaces();
		await fireEvent.click(container.querySelector('[title="Unpublish asset"]')!);

		await waitFor(() => expect(titles()).toContain('Error'));
		expect(toast('Error')!.message).toBe('Failed to unpublish asset: EDC request failed');
		expect(assets()).toEqual([{ uri: pump }, { uri: valve }]);
	});
});

describe('push says why (d8c501f)', () => {
	async function push(answer: unknown) {
		api.syncDataspace.mockResolvedValue(answer);
		await openDataspaces();
		await fireEvent.click(button('Push')!);
	}

	it('lists each node with its reason and reads as incomplete', async () => {
		await push({
			local: 2,
			remote: 2,
			published: 2,
			removed: 0,
			failed: { [pump]: 'old offer not withdrawn', [valve]: UNKNOWN, 'http://x': 7 }
		});

		await waitFor(() => expect(titles()).toContain('Push Incomplete'));
		expect(titles()).not.toContain('Push Finished');
		const message = toast('Push Incomplete')!.message;
		expect(message).toContain('2 of 2 published node(s) offered again');
		expect(message).toMatch(new RegExp(`"${pump}": old offer not withdrawn\\. `));
		expect(message).toContain(`"${valve}": ${UNKNOWN}`);
		expect(message).toContain(`"http://x": ${NO_REASON}`);
	});

	it('names every node, also past ten', async () => {
		const uris = Array.from({ length: 11 }, (_, i) => `http://sindit#ws-a/n${i}`);
		await push({
			local: 11,
			remote: 11,
			published: 0,
			removed: 0,
			failed: Object.fromEntries(uris.map((u, i) => [u, `reason ${i}`]))
		});

		await waitFor(() => expect(titles()).toContain('Push Incomplete'));
		const message = toast('Push Incomplete')!.message;
		for (const [i, u] of uris.entries()) expect(message).toContain(`"${u}": reason ${i}`);
		expect(message).not.toContain('more');
	});

	it('explains agreements kept for an offer no longer listed', async () => {
		await push({
			local: 0,
			remote: 1,
			published: 0,
			removed: 0,
			failed: { [pump]: 'agreements kept' }
		});

		await waitFor(() => expect(titles()).toContain('Push Incomplete'));
		expect(toast('Push Incomplete')!.message).toContain(`"${pump}": ${AGREEMENTS}`);
	});

	it('says a listed node that is not publishable cannot be offered and unpublishing removes it (F13.3)', async () => {
		const connection = 'http://sindit#ws-a/mqtt-connection';
		await push({
			local: 2,
			remote: 1,
			published: 1,
			removed: 0,
			failed: { [connection]: 'not publishable' }
		});

		await waitFor(() => expect(titles()).toContain('Push Incomplete'));
		const line = toast('Push Incomplete')!
			.message.split('\n')
			.find((l) => l.startsWith(`"${connection}": `));
		expect(line).toBe(`"${connection}": ${NOT_PUBLISHABLE_PUSH}`);
	});

	it('without failed, or with none, as before', async () => {
		await push({ local: 2, remote: 2, published: 2, removed: 0 });
		await waitFor(() => expect(titles()).toContain('Push Finished'));
		expect(toast('Push Finished')!.message).toBe(
			'"https://edc.example": 2 of 2 published node(s) offered again; the connector held 2 offer(s), 0 no longer listed removed.'
		);
		cleanup();

		await push({ local: 2, remote: 2, published: 2, removed: 0, failed: {} });
		await waitFor(() => expect(titles()).toContain('Push Finished'));
	});
});

describe('publish explains the reasons (F8.7)', () => {
	function openPublish(settings: ModalSettings) {
		({ container } = render(ModalHarness, {
			props: {
				modal: PublishToDataspace as AnyComponent,
				settings,
				onStates: (s: States) => (states = s)
			}
		}));
	}
	const failures = () =>
		Array.from(container.querySelectorAll('[data-testid="publish-failures"] li')).map((li) =>
			li.textContent?.replace(/\s+/g, ' ').trim()
		);

	it('explains owned by another dataspace or workspace, and shows an unknown reason as it is', async () => {
		api.getAllNodes.mockResolvedValue([
			{ uri: pump, label: 'Pump', class_uri: nodeClasses.AbstractAsset },
			{ uri: valve, label: 'Valve', class_uri: nodeClasses.AbstractAsset }
		]);
		api.publishToDataspace.mockResolvedValue({
			requested: [pump, valve],
			published: [],
			failed: { [pump]: 'owned by another dataspace or workspace', [valve]: UNKNOWN }
		});
		openPublish({
			type: 'component',
			component: 'publishToDataspace',
			meta: { dataspaceId: 'ds-a', existingAssets: [] }
		});
		states.dataspacesState.addDataspace({
			id: 'ds-a',
			dataspaceAssets: []
		} as unknown as DataspaceManagement);
		await waitFor(() => expect(container.textContent).toContain('Valve'));
		await fireEvent.click(button('Select all')!);
		await fireEvent.click(button('Publish (2)')!);

		await waitFor(() => expect(failures()).toHaveLength(2));
		expect(failures()).toEqual([`Pump ${pump}: ${OWNED}`, `Valve ${valve}: ${UNKNOWN}`]);
		expect(container.querySelector('[data-testid="publish-failures"] b')).toBeNull();
	});
});
