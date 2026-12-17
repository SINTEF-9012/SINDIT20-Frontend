import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, waitFor, cleanup, fireEvent } from '@testing-library/svelte';
import type { AnyComponent } from './harness/component';
import type { ModalSettings } from '@skeletonlabs/skeleton';
import { nodeClasses, rightPanelState, selectedWorkspace } from '$lib/stores';
import { addNodesToStates } from '$lib/utils';
import { AuthError, StaleResponseError, lookupFailureText } from '$lib/errors';
import { SERVICE_UNAVAILABLE_MESSAGE } from '$apis/sindit-backend/failure';

// F10.1: a suggestion list that could not be loaded (the property panel's data types and units,
// the unit search, the vault paths in the connection and dataspace dialogs) says so quietly
// under its field, with why, and that the value can still be typed; the field still takes it.
// The backend is mocked: its answers go through the API clients' own failure handling.

const http = vi.hoisted(() => ({
	// The failing answer for requests whose endpoint starts with one of these
	failing: new Map<string, () => Response | Promise<Response>>(),
	authenticatedFetch: vi.fn()
}));
vi.mock('$lib/api-client', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/api-client')>()),
	authenticatedFetch: http.authenticatedFetch
}));

import ModalHarness from './harness/ModalHarness.svelte';
import RightPanelHarness from './harness/RightPanelHarness.svelte';
import CreateNewConnection from '$lib/modals/create-new-connection.svelte';
import UpdateConnection from '$lib/modals/update-connection.svelte';
import CreateNewDataspace from '$lib/modals/create-new-dataspace.svelte';
import UpdateDataspace from '$lib/modals/update-dataspace.svelte';

const json = (body: unknown, status = 200, statusText = '') =>
	new Response(JSON.stringify(body), {
		status,
		statusText,
		headers: { 'Content-Type': 'application/json' }
	});

const endpointOf = (url: string) =>
	new URL(url, 'http://frontend.test').searchParams.get('endpoint') ?? '';

// Answers that fail: a 503 (its own text is not shown), and a text detail
const failures: Array<[string, () => Response, string]> = [
	[
		'503',
		() => json({ detail: 'GraphDB at 10.0.0.5 refused' }, 503, 'Service Unavailable'),
		SERVICE_UNAVAILABLE_MESSAGE
	],
	['a text detail', () => json({ detail: 'Vault is sealed' }, 500), 'Vault is sealed.']
];

let container: HTMLElement;
const field = <T extends HTMLElement>(id: string) => container.querySelector<T>(`#${id}`)!;
const hint = (id: string) => container.querySelector(`#${id}-lookup`)?.textContent?.trim();

beforeEach(() => {
	http.failing.clear();
	http.authenticatedFetch.mockReset().mockImplementation(async (url: string) => {
		const endpoint = endpointOf(url);
		for (const [prefix, answer] of http.failing) {
			if (endpoint.startsWith(prefix)) return answer();
		}
		if (endpoint === 'workspace/current') return json({ uri: 'http://sindit#ws-a' });
		if (endpoint.startsWith('vault/path')) return json({ secret_paths: ['a/b'] });
		return json([]);
	});
	selectedWorkspace.set('ws-a');
});

afterEach(() => {
	cleanup();
	rightPanelState.set({ type: null, mode: 'create' });
});

function openModal(modal: AnyComponent, settings: ModalSettings) {
	({ container } = render(ModalHarness, { props: { modal, settings, onStates: () => {} } }));
}

const dialogs: Array<[string, AnyComponent, ModalSettings, string[]]> = [
	[
		'create connection',
		CreateNewConnection,
		{ type: 'component', component: 'createNewConnection' },
		['conn-password-path']
	],
	[
		'update connection',
		UpdateConnection,
		{
			type: 'component',
			component: 'updateConnection',
			meta: {
				connection: {
					id: 'ws/influx',
					nodeType: 'Connection',
					connectionName: 'Influx',
					host: 'influx.local',
					port: 8086,
					connectionType: 'InfluxDB',
					isConnected: false
				}
			}
		},
		['upd-conn-password-path', 'upd-conn-token-path']
	],
	[
		'create dataspace',
		CreateNewDataspace,
		{ type: 'component', component: 'createNewDataspace' },
		['ds-auth-key', 'ds-callback-key']
	],
	[
		'update dataspace',
		UpdateDataspace,
		{
			type: 'component',
			component: 'updateDataspace',
			meta: {
				dataspace: {
					id: 'http://sindit#ws-a/edc',
					label: 'EDC A',
					endpoint: 'https://edc.example',
					sinditApiBaseUrl: 'https://sindit.example',
					sinditCallbackKeyPath: 'edc/callback'
				}
			}
		},
		['upd-ds-auth-key', 'upd-ds-callback-key']
	]
];

describe.each(dialogs)('vault paths in the %s dialog', (_name, modal, settings, ids) => {
	it.each(failures)(
		'a failed list (%s) says why and the path can be typed',
		async (_f, answer, reason) => {
			http.failing.set('vault/path', answer);
			openModal(modal, settings);
			await waitFor(() => expect(hint(ids[0])).toBeTruthy());
			for (const id of ids) {
				expect(hint(id)).toBe(
					`Vault paths could not be loaded. ${reason} You can still type a path.`
				);
				expect(hint(id)).not.toMatch(/10\.0\.0\.5|api\/proxy|endpoint/);
				const input = field<HTMLInputElement>(id);
				expect(input.tagName).toBe('INPUT');
				expect(input.getAttribute('aria-describedby')).toBe(`${id}-lookup`);
				await fireEvent.input(input, { target: { value: 'typed/path' } });
				expect(input.value).toBe('typed/path');
			}
			expect(container.querySelector('[role="alert"]')).toBe(null);
		}
	);

	it('a listed path shows no hint', async () => {
		openModal(modal, settings);
		await waitFor(() => expect(field(ids[0]).tagName).toBe('SELECT'));
		expect(hint(ids[0])).toBeUndefined();
	});
});

describe('the property panel’s data types and units', () => {
	type LoaderStates = Parameters<typeof addNodesToStates>;
	let states: {
		nodesState: LoaderStates[1];
		propertiesState: LoaderStates[2];
		connectionsState: LoaderStates[3];
	};
	// The relationship form needs a node to relate
	const addNode = () =>
		addNodesToStates(
			[{ uri: 'http://sindit#ws-a/pump', class_uri: nodeClasses.AbstractAsset, label: 'Pump' }],
			states.nodesState,
			states.propertiesState,
			states.connectionsState
		);

	async function choosePropertyType() {
		rightPanelState.set({ type: 'node', mode: 'create' });
		await waitFor(() => expect(container.querySelector('#rp-node-type')).not.toBeNull());
		const type = field<HTMLSelectElement>('rp-node-type');
		type.value = 'AbstractAssetProperty';
		await fireEvent.change(type);
		await waitFor(() => expect(container.querySelector('#rp-prop-datatype')).not.toBeNull());
	}

	async function openPropertyForm() {
		({ container } = render(RightPanelHarness, { props: { onStates: (st) => (states = st) } }));
		await choosePropertyType();
	}

	/** An answer the test gives when it wants to. */
	function held() {
		let give!: (answer: Response) => void;
		const answer = new Promise<Response>((resolve) => (give = resolve));
		return { answer: () => answer, give };
	}
	const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
	const options = () => container.querySelectorAll('[role="option"]').length;

	it('a list says why as soon as it fails, while the other is still loading', async () => {
		const units = held();
		http.failing.set('metamodel/get_all_units', units.answer);
		http.failing.set('metamodel/get_data_type', failures[1][1]);
		await openPropertyForm();
		await waitFor(() => expect(hint('rp-prop-datatype')).toContain('Vault is sealed.'));
		units.give(json([{ uri: 'urn:unit#kelvin', prefName: 'kelvin' }]));
		await sleep(10);
		expect(hint('rp-prop-unit')).toBeUndefined();
	});

	it('an older load that fails last does not hide the newer list', async () => {
		const first = held();
		http.failing.set('metamodel/get_data_type', first.answer);
		await openPropertyForm();
		// Closed and opened again while the first load is pending: the second one answers
		rightPanelState.set({ type: null, mode: 'create' });
		await sleep(0);
		http.failing.set('metamodel/get_data_type', () =>
			json([{ uri: 'urn:type#float', label: 'float' }])
		);
		await choosePropertyType();
		first.give(json({ detail: 'Vault is sealed' }, 500));
		await sleep(10);
		expect(hint('rp-prop-datatype')).toBeUndefined();
		await fireEvent.focus(field('rp-prop-datatype'));
		expect(options()).toBe(1);
	});

	it('a unit search dropped before it failed says nothing', async () => {
		const search = held();
		http.failing.set('metamodel/search_unit', search.answer);
		await openPropertyForm();
		const input = field<HTMLInputElement>('rp-prop-unit');
		await fireEvent.input(input, { target: { value: 'kel' } });
		await waitFor(() =>
			expect(
				http.authenticatedFetch.mock.calls.some(([u]) => endpointOf(u) === 'metamodel/search_unit')
			).toBe(true)
		);
		// Cleared before the search answered
		await fireEvent.input(input, { target: { value: '' } });
		search.give(json({ detail: 'Vault is sealed' }, 500));
		await sleep(10);
		expect(hint('rp-prop-unit')).toBeUndefined();
	});

	it('a unit search that failed in one form says nothing in the other', async () => {
		http.failing.set('metamodel/search_unit', failures[1][1]);
		await openPropertyForm();
		await fireEvent.input(field<HTMLInputElement>('rp-prop-unit'), { target: { value: 'kel' } });
		await waitFor(() => expect(hint('rp-prop-unit')).toContain('Vault is sealed.'));
		await addNode();
		rightPanelState.set({ type: 'relationship', mode: 'create' });
		await waitFor(() => expect(container.querySelector('#rp-rel-unit')).not.toBeNull());
		expect(hint('rp-rel-unit')).toBeUndefined();
	});

	it.each(failures)('a failed data type list (%s) says why', async (_f, answer, reason) => {
		http.failing.set('metamodel/get_data_type', answer);
		await openPropertyForm();
		await waitFor(() =>
			expect(hint('rp-prop-datatype')).toBe(
				`Data types could not be loaded. ${reason} You can still type a URI.`
			)
		);
		expect(hint('rp-prop-unit')).toBeUndefined(); // the units loaded
		const input = field<HTMLInputElement>('rp-prop-datatype');
		expect(input.getAttribute('aria-describedby')).toBe('rp-prop-datatype-lookup');
		await fireEvent.input(input, { target: { value: 'urn:typed#type' } });
		expect(input.value).toBe('urn:typed#type');
	});

	it.each(failures)('a failed unit list (%s) says why', async (_f, answer, reason) => {
		http.failing.set('metamodel/get_all_units', answer);
		await openPropertyForm();
		await waitFor(() =>
			expect(hint('rp-prop-unit')).toBe(
				`Units could not be loaded. ${reason} You can still type a URI.`
			)
		);
		expect(hint('rp-prop-datatype')).toBeUndefined();
		const input = field<HTMLInputElement>('rp-prop-unit');
		await fireEvent.input(input, { target: { value: 'urn:typed#unit' } });
		expect(input.value).toBe('urn:typed#unit');
	});

	it.each(failures)(
		'a failed unit search (%s) says why, until a search succeeds',
		async (_f, answer, reason) => {
			http.failing.set('metamodel/search_unit', answer);
			await openPropertyForm();
			const input = field<HTMLInputElement>('rp-prop-unit');
			await fireEvent.input(input, { target: { value: 'kel' } });
			await waitFor(() =>
				expect(hint('rp-prop-unit')).toBe(
					`Units could not be loaded. ${reason} You can still type a URI.`
				)
			);
			expect(input.value).toBe('kel');

			http.failing.clear();
			await fireEvent.input(input, { target: { value: 'kelvin' } });
			await waitFor(() => expect(hint('rp-prop-unit')).toBeUndefined());
		}
	);

	it('a failed unit search in the relationship form says why', async () => {
		http.failing.set('metamodel/search_unit', failures[1][1]);
		({ container } = render(RightPanelHarness, { props: { onStates: (st) => (states = st) } }));
		await addNode();
		rightPanelState.set({ type: 'relationship', mode: 'create' });
		await waitFor(() => expect(container.querySelector('#rp-rel-unit')).not.toBeNull());
		const input = field<HTMLInputElement>('rp-rel-unit');
		await fireEvent.input(input, { target: { value: 'kel' } });
		await waitFor(() =>
			expect(hint('rp-rel-unit')).toBe(
				'Units could not be loaded. Vault is sealed. You can still type a URI.'
			)
		);
		expect(input.getAttribute('aria-describedby')).toBe('rp-rel-unit-lookup');
	});
});

describe('lookupFailureText (F10.1)', () => {
	it('says nothing for a sign-out (401) or an answer of an ended scope', () => {
		expect(lookupFailureText(new AuthError('Authentication required. Please sign in.'))).toBe(null);
		expect(lookupFailureText(new StaleResponseError('/api/proxy'))).toBe(null);
	});

	it('a 401 on the vault paths shows no hint', async () => {
		http.authenticatedFetch.mockImplementation(async (url: string) => {
			if (endpointOf(url).startsWith('vault/path')) {
				throw new AuthError('Authentication required. Please sign in.');
			}
			return json({ uri: 'http://sindit#ws-a' });
		});
		openModal(CreateNewDataspace, { type: 'component', component: 'createNewDataspace' });
		await waitFor(() => expect(http.authenticatedFetch).toHaveBeenCalled());
		await new Promise((r) => setTimeout(r, 20));
		expect(hint('ds-auth-key')).toBeUndefined();
		expect(field('ds-auth-key').tagName).toBe('INPUT');
	});
});
