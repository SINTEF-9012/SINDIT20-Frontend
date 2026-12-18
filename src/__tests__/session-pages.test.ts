import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, waitFor, cleanup } from '@testing-library/svelte';
import { get } from 'svelte/store';
import type { AnyComponent } from './harness/component';
import type { ModalStore } from '@skeletonlabs/skeleton';
import { nodeClasses, selectedWorkspace } from '$lib/stores';
import {
	beginWorkspaceSwitch,
	endWorkspaceSwitch,
	type SessionState,
	type SessionStates
} from '$lib/session-state';

// The Connections and Dataspaces pages load their list when they open. When a workspace
// switch finishes while one is open, the reset clears the list and drops the answer of the
// earlier request; the page loads the new workspace's list (FE-04, FE-05). APIs are mocked.

const api = vi.hoisted(() => ({
	getAllNodesByClass: vi.fn(),
	getAllDataspaces: vi.fn()
}));
vi.mock('$apis/sindit-backend/kg', async (importOriginal) => ({
	...(await importOriginal<typeof import('$apis/sindit-backend/kg')>()),
	getAllNodesByClass: api.getAllNodesByClass
}));
// deleteNode stays real: authenticatedFetch refuses it during a switch
vi.mock('$apis/sindit-backend/dataspace', async (importOriginal) => ({
	...(await importOriginal<typeof import('$apis/sindit-backend/dataspace')>()),
	getAllDataspaces: api.getAllDataspaces
}));

import SessionHarness from './harness/SessionHarness.svelte';
import ConnectionsPage from '../routes/connections/+page.svelte';
import DataspacesPage from '../routes/dataspaces/+page.svelte';

type States = SessionStates & { session: SessionState; modalStore: ModalStore };
let states!: States;

/** A promise the test settles. */
function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((res) => (resolve = res));
	return { promise, resolve };
}

const connection = (workspace: string) => ({
	uri: `http://sindit#${workspace}/broker`,
	class_uri: nodeClasses.Connection,
	label: `Broker ${workspace}`,
	host: 'broker.example',
	port: 1883,
	type: 'MQTT'
});
const dataspace = (workspace: string) => ({ uri: `ds-${workspace}`, label: workspace });

function open(page: AnyComponent) {
	render(SessionHarness, { props: { page, onStates: (s: States) => (states = s) } });
}

/** Switches to workspace B as the workspaces page does, around the test's `meanwhile`. */
async function switchToB(meanwhile: () => void) {
	const token = beginWorkspaceSwitch();
	meanwhile();
	await new Promise((r) => setTimeout(r, 0));
	states.session.reset('workspace');
	selectedWorkspace.set('ws-b');
	endWorkspaceSwitch(token);
}

beforeEach(() => {
	for (const fn of Object.values(api)) fn.mockReset();
	selectedWorkspace.set('ws-a');
});

afterEach(() => {
	cleanup();
	selectedWorkspace.set('');
});

describe('a workspace switch that finishes while a list page is open', () => {
	it('loads the new workspace’s connections', async () => {
		const first = deferred<unknown[]>();
		api.getAllNodesByClass.mockReturnValueOnce(first.promise);
		api.getAllNodesByClass.mockResolvedValue([connection('ws-b')]);
		open(ConnectionsPage);
		await waitFor(() => expect(api.getAllNodesByClass).toHaveBeenCalledTimes(1));

		await switchToB(() => first.resolve([connection('ws-a')]));

		await waitFor(() =>
			expect(get(states.connectionsState.connections).map((c) => c.connectionName)).toEqual([
				'Broker ws-b'
			])
		);
		expect(api.getAllNodesByClass).toHaveBeenCalledTimes(2);
	});

	it('loads the new workspace’s dataspaces', async () => {
		const first = deferred<unknown[]>();
		api.getAllDataspaces.mockReturnValueOnce(first.promise);
		api.getAllDataspaces.mockResolvedValue([dataspace('ws-b')]);
		open(DataspacesPage);
		await waitFor(() => expect(api.getAllDataspaces).toHaveBeenCalledTimes(1));

		await switchToB(() => first.resolve([dataspace('ws-a')]));

		await waitFor(() =>
			expect(get(states.dataspacesState.dataspaces).map((d) => d.id)).toEqual(['ds-ws-b'])
		);
		expect(api.getAllDataspaces).toHaveBeenCalledTimes(2);
	});

	it('loads nothing after a sign-out', async () => {
		api.getAllNodesByClass.mockResolvedValue([connection('ws-a')]);
		open(ConnectionsPage);
		await waitFor(() => expect(api.getAllNodesByClass).toHaveBeenCalledTimes(1));

		states.session.reset('sign-out');
		await new Promise((r) => setTimeout(r, 10));

		expect(api.getAllNodesByClass).toHaveBeenCalledTimes(1);
	});

	it('says why a connection is not deleted while a switch runs', async () => {
		api.getAllNodesByClass.mockResolvedValue([connection('ws-a')]);
		const fetchMock = vi.fn();
		vi.stubGlobal('fetch', fetchMock);
		open(ConnectionsPage);
		await waitFor(() => expect(get(states.connectionsState.connections)).toHaveLength(1));

		const token = beginWorkspaceSwitch();
		try {
			const remove = document.querySelector<HTMLButtonElement>(
				'button[title="Delete this connection"]'
			)!;
			remove.click();
			// The delete runs once confirmed (FE-37)
			get(states.modalStore)[0].response!(true);
			await waitFor(() =>
				expect(
					get(states.toastState.toasts)
						.map((t) => t.message)
						.join()
				).toMatch(/workspace switch is running/)
			);
			expect(fetchMock).not.toHaveBeenCalled();
			expect(get(states.connectionsState.connections)).toHaveLength(1);
		} finally {
			endWorkspaceSwitch(token);
			vi.unstubAllGlobals();
		}
	});
});
