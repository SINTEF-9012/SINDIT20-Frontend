import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, waitFor, cleanup, fireEvent } from '@testing-library/svelte';
import { get } from 'svelte/store';
import type { ModalStore } from '@skeletonlabs/skeleton';
import { isWorkspaceSelected, selectedWorkspace } from '$lib/stores';
import type { ToastState } from '$lib/components/states/toast-state.svelte';

// F8.3: a failed create, edit or delete says why. The backend answers with `{"detail": "<fixed
// text>"}` or FastAPI's 422 list `{"detail": [{"loc": [...], "msg": "..."}]}` (backend develop,
// BE-32); the proxy answers its own failures with `{"error": "..."}`. The message is that reason,
// else the status, never the request's URL or a runtime error's text. Error messages are shown
// above an open dialog and announced. The backend is mocked; the texts are the backend's.

const api = vi.hoisted(() => ({ authenticatedFetch: vi.fn() }));
vi.mock('$lib/api-client', () => api);

import {
	createAbstractNode,
	createConnectionNode,
	createPropertyCollectionNode,
	createRelationship,
	deleteNode,
	deleteRelationship,
	updateNode
} from '$apis/sindit-backend/kg';
import {
	createDataspaceManagement,
	deleteDataspaceManagement,
	publishToDataspace,
	unpublishFromDataspace
} from '$apis/sindit-backend/dataspace';
import { deleteSecret, storeSecret } from '$apis/sindit-backend/vault';
import { switchWorkspace } from '$apis/sindit-backend/workspace';
import { NodeExistsError } from '$apis/sindit-backend/create-only';
import {
	ApiError,
	NETWORK_FAILURE_MESSAGE,
	PROXY_FAILURE_MESSAGES,
	SessionRenewedError,
	failureText,
	UNEXPECTED_ERROR_MESSAGE
} from '$lib/errors';
import ModalHarness from './harness/ModalHarness.svelte';
import ToasterModalHarness from './harness/ToasterModalHarness.svelte';
import CreateNewConnection from '$lib/modals/create-new-connection.svelte';

const DESTINATION_REFUSED =
	'The destination is not allowed: only public addresses, or those the server allows (OUTBOUND_ALLOWED_NETWORKS); http or https for URLs';

const json = (body: unknown, status: number, statusText = '') =>
	new Response(JSON.stringify(body), {
		status,
		statusText,
		headers: { 'Content-Type': 'application/json' }
	});

const writes: Array<[string, () => Promise<unknown>]> = [
	['create a node', () => createAbstractNode('ws/pump', 'Pump', '')],
	[
		'create a connection',
		() => createConnectionNode('ws/mqtt', 'Broker', '', '10.0.0.5', 1883, 'MQTT')
	],
	[
		'create a collection',
		() => createPropertyCollectionNode({ id: 'ws/c', collectionProperties: [] } as never)
	],
	['edit a node', () => updateNode({ uri: 'ws/pump', label: 'Pump' })],
	['delete a node', () => deleteNode('ws/pump')],
	[
		'create a relationship',
		() =>
			createRelationship({
				id: 'ws/r',
				nodeType: 'AbstractRelationship',
				relationshipType: 'consistsOf',
				source: { uri: 'ws/a' },
				target: { uri: 'ws/b' }
			} as never)
	],
	['delete a relationship', () => deleteRelationship('ws/r')],
	['create a dataspace', () => createDataspaceManagement({ uri: 'ws/edc' })],
	['edit a dataspace', () => createDataspaceManagement({ uri: 'ws/edc' }, true)],
	['delete a dataspace', () => deleteDataspaceManagement('ws/edc')],
	['publish', () => publishToDataspace('ws/edc', ['ws/pump'])],
	['unpublish', () => unpublishFromDataspace('ws/edc', ['ws/pump'])],
	['store a secret', () => storeSecret('mqtt/password', 'value', null)],
	['delete a secret', () => deleteSecret('mqtt/password', null)],
	['create or switch a workspace', () => switchWorkspace('plant-2')]
];

async function failure(write: () => Promise<unknown>): Promise<Error> {
	try {
		await write();
	} catch (err) {
		return err as Error;
	}
	throw new Error('the write did not fail');
}

beforeEach(() => {
	api.authenticatedFetch.mockReset();
});

describe.each(writes)('a failed write says why: %s', (_name, write) => {
	it('a 422 with a text detail shows that text, without the URL', async () => {
		api.authenticatedFetch.mockResolvedValue(
			json({ detail: DESTINATION_REFUSED }, 422, 'Unprocessable Entity')
		);
		const err = await failure(write);
		expect(err).toBeInstanceOf(ApiError);
		expect(err.message).toBe(DESTINATION_REFUSED);
		expect((err as ApiError).statusCode).toBe(422);
	});

	it('a 422 field list shows each field and its message', async () => {
		api.authenticatedFetch.mockResolvedValue(
			json(
				{
					detail: [
						{ type: 'missing', loc: ['body', 'host'], msg: 'Field required' },
						{ type: 'int_parsing', loc: ['port'], msg: 'Input should be a valid integer' }
					]
				},
				422
			)
		);
		const err = await failure(write);
		expect(err.message).toBe('host: Field required; port: Input should be a valid integer');
	});

	it('an answer without a reason shows its status', async () => {
		api.authenticatedFetch.mockResolvedValue(
			new Response('<html>oops</html>', { status: 500, statusText: 'Internal Server Error' })
		);
		const err = await failure(write);
		expect(err.message).toBe('The request failed (500 Internal Server Error)');
		expect(err.message).not.toContain('/api/proxy');
	});

	it("the proxy's own failure shows its message", async () => {
		api.authenticatedFetch.mockResolvedValue(
			json({ error: PROXY_FAILURE_MESSAGES.unreachable }, 502)
		);
		const err = await failure(write);
		expect(err.message).toBe(PROXY_FAILURE_MESSAGES.unreachable);
	});

	it('any other `error` text shows the status instead (the proxy passes answers on)', async () => {
		api.authenticatedFetch.mockResolvedValue(
			json({ error: 'psycopg2.OperationalError: connection to 10.1.2.3 refused' }, 500)
		);
		const err = await failure(write);
		expect(err.message).toBe('The request failed (500)');
	});
});

describe('the reason of a failed write', () => {
	it('names at most five fields of a 422 list and counts the rest', async () => {
		const detail = Array.from({ length: 7 }, (_, i) => ({ loc: ['body', `f${i}`], msg: 'bad' }));
		api.authenticatedFetch.mockResolvedValue(json({ detail }, 422));
		const err = await failure(() => createAbstractNode('ws/pump', 'Pump', ''));
		expect(err.message).toBe('f0: bad; f1: bad; f2: bad; f3: bad; f4: bad; and 2 more');
	});

	it('a field list item without a location shows its message only', async () => {
		api.authenticatedFetch.mockResolvedValue(json({ detail: [{ loc: [], msg: 'Bad node' }] }, 422));
		const err = await failure(() => createAbstractNode('ws/pump', 'Pump', ''));
		expect(err.message).toBe('Bad node');
	});

	it('a create refused with 409 is still a NodeExistsError (F2.3)', async () => {
		api.authenticatedFetch.mockResolvedValue(
			json(
				{
					detail:
						'A node with this URI already exists: http://ws/pump. Send overwrite=true to replace it.'
				},
				409
			)
		);
		const err = await failure(() => createAbstractNode('ws/pump', 'Pump', ''));
		expect(err).toBeInstanceOf(NodeExistsError);
		expect(err.message).toBe(
			'A node with this URI already exists: http://ws/pump. Choose another name or URI.'
		);
	});

	it("the proxy's 409 on a create shows its message", async () => {
		api.authenticatedFetch.mockResolvedValue(
			json({ error: 'A workspace switch is in progress. Reload the page and try again.' }, 409)
		);
		const err = await failure(() => createAbstractNode('ws/pump', 'Pump', ''));
		expect(err).not.toBeInstanceOf(NodeExistsError);
		expect(err.message).toBe('A workspace switch is in progress. Reload the page and try again.');
	});
});

describe('failureText', () => {
	it("shows this app's errors and plain errors as they are", () => {
		expect(failureText(new ApiError(DESTINATION_REFUSED, 422))).toBe(DESTINATION_REFUSED);
		expect(failureText(new SessionRenewedError('/api/proxy'))).toBe(
			'Session renewed, please try again.'
		);
		expect(failureText(new Error('Port must be a valid xsd:integer.'))).toBe(
			'Port must be a valid xsd:integer.'
		);
	});

	it("never shows a runtime error's text", () => {
		expect(failureText(new TypeError("Cannot read properties of undefined (reading 'x')"))).toBe(
			UNEXPECTED_ERROR_MESSAGE
		);
		expect(failureText(new SyntaxError('Unexpected token < in JSON at position 0'))).toBe(
			UNEXPECTED_ERROR_MESSAGE
		);
		expect(failureText('raw')).toBe(UNEXPECTED_ERROR_MESSAGE);
		expect(failureText(undefined)).toBe(UNEXPECTED_ERROR_MESSAGE);
	});

	it("a request without an answer says so, without the browser's text", async () => {
		const { authenticatedFetch } =
			await vi.importActual<typeof import('$lib/api-client')>('$lib/api-client');
		const fetch = vi
			.spyOn(globalThis, 'fetch')
			.mockRejectedValue(new TypeError('NetworkError when attempting to fetch resource.'));
		try {
			const err = await authenticatedFetch('/api/proxy?endpoint=kg/asset', {
				method: 'POST',
				body: '{}'
			}).catch((e: unknown) => e);
			expect(failureText(err)).toBe(NETWORK_FAILURE_MESSAGE);
		} finally {
			fetch.mockRestore();
		}
	});
});

describe('the connection dialog says why a create failed', () => {
	let toastState: ToastState;
	let container: HTMLElement;

	beforeEach(() => {
		selectedWorkspace.set('ws-a');
		isWorkspaceSelected.set(true);
		vi.spyOn(console, 'error').mockImplementation(() => {});
		api.authenticatedFetch.mockImplementation(async (url: string, init: RequestInit = {}) => {
			if (url.includes('endpoint=ws/get')) {
				return json({ name: 'ws-a', uri: 'http://sindit#ws-a' }, 200);
			}
			if (url.includes('endpoint=vault/path')) return json({ secret_paths: [] }, 200);
			if (url.includes('endpoint=kg/connection') && init.method === 'POST') {
				return json({ detail: DESTINATION_REFUSED }, 422, 'Unprocessable Entity');
			}
			return json({ detail: 'Not found' }, 404);
		});
	});

	afterEach(() => {
		cleanup();
		vi.restoreAllMocks();
		selectedWorkspace.set('');
		isWorkspaceSelected.set(false);
	});

	it("shows the backend's detail for a refused host", async () => {
		({ container } = render(ModalHarness, {
			props: {
				modal: CreateNewConnection,
				settings: { type: 'component', component: 'createNewConnection' },
				onStates: (s: { toastState: ToastState }) => (toastState = s.toastState)
			}
		}));
		await waitFor(() => expect(container.querySelector('#conn-label')).not.toBeNull());
		await fireEvent.input(container.querySelector('#conn-label')!, { target: { value: 'Broker' } });
		await fireEvent.change(container.querySelector('#conn-type')!, { target: { value: 'MQTT' } });
		await fireEvent.input(container.querySelector('#conn-host')!, {
			target: { value: '10.0.0.5' }
		});
		await fireEvent.input(container.querySelector('#conn-port')!, { target: { value: '1883' } });
		const create = Array.from(container.querySelectorAll('button')).find((b) =>
			b.textContent?.trim().startsWith('Create')
		)!;
		await fireEvent.click(create);

		await waitFor(() => expect(get(toastState.toasts)).toHaveLength(1));
		const [toast] = get(toastState.toasts);
		expect(toast.logLevel).toBe('error');
		expect(toast.message).toBe(`Failed to create connection: ${DESTINATION_REFUSED}`);
	});
});

describe('messages are shown above dialogs and announced', () => {
	afterEach(() => cleanup());

	function renderToaster() {
		let states!: { toastState: ToastState; modalStore: ModalStore };
		const { container } = render(ToasterModalHarness, {
			props: { onStates: (s: typeof states) => (states = s) }
		});
		return { container, ...states };
	}

	it('errors are added to a mounted alert region, other messages to a status region', async () => {
		const { container, toastState } = renderToaster();
		// Mounted before any message, so adding one is a change screen readers announce
		const alert = container.querySelector('[role="alert"]')!;
		const status = container.querySelector('[role="status"]')!;
		expect(alert).not.toBeNull();
		expect(status).not.toBeNull();
		expect(alert.textContent?.trim()).toBe('');
		expect(status.textContent?.trim()).toBe('');

		toastState.add('Error', 'Refused', 'error');
		toastState.add('Saved', 'Done', 'info');
		toastState.add('Careful', 'Partly', 'warning');
		await waitFor(() => expect(alert.textContent).toContain('Refused'));
		expect(container.querySelector('[role="alert"]')).toBe(alert);
		expect(alert.textContent).not.toContain('Done');
		expect(status.textContent).toContain('Done');
		expect(status.textContent).toContain('Partly');
		expect(status.textContent).not.toContain('Refused');
	});

	it('a message is above an open dialog and its backdrop', async () => {
		const { container, toastState, modalStore } = renderToaster();
		modalStore.trigger({ type: 'component', component: 'empty' });
		toastState.add('Error', 'Failed to create connection: refused', 'error');

		const backdrop = await waitFor(() => {
			const el = container.querySelector<HTMLElement>('[data-testid="modal-backdrop"]');
			expect(el).not.toBeNull();
			return el!;
		});
		const alert = container.querySelector<HTMLElement>('[role="alert"]')!;
		await waitFor(() => expect(alert.textContent).toContain('refused'));
		const zIndex = (el: Element) => {
			const z = el.className.match(/(?:^|\s)z-\[(\d+)\]/);
			return z ? Number(z[1]) : -1;
		};
		// The toaster holds the message; it and the backdrop are both fixed at the page's root
		const toaster = alert.parentElement!;
		expect(backdrop.contains(alert)).toBe(false);
		expect(zIndex(backdrop)).toBeGreaterThan(0);
		// Above the layout's own dialogs too (sign-in and sign-out, z-[120])
		expect(zIndex(toaster)).toBeGreaterThan(Math.max(zIndex(backdrop), 120));
	});
});
