import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, waitFor, cleanup, fireEvent } from '@testing-library/svelte';
import { get } from 'svelte/store';
import { nodeClasses, selectedWorkspace } from '$lib/stores';
import { RefreshRunningError } from '$lib/errors';
import type { ToastState } from '$lib/components/states/toast-state.svelte';
import type { RefreshOutcome } from '$apis/sindit-backend/connection';

// X-05: the connections page waits for the backend's refresh status before it reads the list
// again and reports the outcome (a test says whether the connection is connected), instead of
// waiting a fixed time and calling it refreshed; a 409 says a refresh is already running.
// The backend is mocked; the values are made up.

const api = vi.hoisted(() => ({
	getAllNodesByClass: vi.fn(),
	refreshConnections: vi.fn(),
	refreshConnectionByUri: vi.fn(),
	waitForRefresh: vi.fn()
}));
vi.mock('$apis/sindit-backend/connection', async (importOriginal) => ({
	...(await importOriginal<typeof import('$apis/sindit-backend/connection')>()),
	refreshConnections: api.refreshConnections,
	refreshConnectionByUri: api.refreshConnectionByUri,
	waitForRefresh: api.waitForRefresh
}));
vi.mock('$apis/sindit-backend/kg', async (importOriginal) => ({
	...(await importOriginal<typeof import('$apis/sindit-backend/kg')>()),
	getAllNodesByClass: api.getAllNodesByClass
}));

import SessionHarness from './harness/SessionHarness.svelte';
import ConnectionsPage from '../routes/connections/+page.svelte';

let container: HTMLElement;
let toastState: ToastState;

const broker = (isConnected: boolean) => ({
	uri: 'http://sindit#ws-a/broker',
	class_uri: nodeClasses.Connection,
	label: 'Broker A',
	host: 'broker.example',
	port: 1883,
	type: 'MQTT',
	isConnected
});

async function open() {
	({ container } = render(SessionHarness, {
		props: { page: ConnectionsPage, onStates: (s) => (toastState = s.toastState) }
	}));
	await waitFor(() => expect(container.textContent).toContain('Broker A'));
}

const toasts = () => get(toastState.toasts).map((t) => [t.title, t.logLevel, t.message]);
const refreshButton = () =>
	container.querySelector<HTMLButtonElement>('button[title="Refresh Connections"]')!;
const testButton = () =>
	container.querySelector<HTMLButtonElement>('button[title="Test connection"]')!;

/** A waitForRefresh that ends when the test says so. */
function heldRefresh() {
	let finish!: (outcome: RefreshOutcome) => void;
	api.waitForRefresh.mockReturnValue(new Promise<RefreshOutcome>((r) => (finish = r)));
	return (outcome: RefreshOutcome) => finish(outcome);
}

beforeEach(() => {
	for (const fn of Object.values(api)) fn.mockReset();
	api.getAllNodesByClass.mockResolvedValue([broker(false)]);
	api.refreshConnections.mockResolvedValue(true);
	api.refreshConnectionByUri.mockResolvedValue(true);
	api.waitForRefresh.mockResolvedValue('done');
	selectedWorkspace.set('ws-a');
	vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
	selectedWorkspace.set('');
});

describe('connections page refresh (X-05)', () => {
	it('reads the list again only after the refresh status says it ended', async () => {
		await open();
		const finish = heldRefresh();
		api.getAllNodesByClass.mockClear();

		await fireEvent.click(refreshButton());
		await waitFor(() => expect(api.waitForRefresh).toHaveBeenCalledTimes(1));
		expect(refreshButton().disabled).toBe(true);
		// Longer than the fixed delay used before
		await new Promise((r) => setTimeout(r, 1200));
		expect(api.getAllNodesByClass).not.toHaveBeenCalled();
		expect(toasts().map(([title]) => title)).not.toContain('Connections Refreshed');

		finish('done');
		await waitFor(() =>
			expect(toasts()).toContainEqual([
				'Connections Refreshed',
				'info',
				'Connections list has been updated.'
			])
		);
		expect(api.getAllNodesByClass).toHaveBeenCalledTimes(1);
		expect(refreshButton().disabled).toBe(false);
	});

	it('says a refresh that has not ended in time is still running', async () => {
		await open();
		api.waitForRefresh.mockResolvedValue('still-running');
		await fireEvent.click(refreshButton());
		await waitFor(() =>
			expect(toasts().map(([title, level]) => [title, level])).toContainEqual([
				'Refresh Still Running',
				'warning'
			])
		);
		expect(toasts().map(([title]) => title)).not.toContain('Connections Refreshed');
	});

	it('shows a 409 as "refresh already running", not as an error', async () => {
		await open();
		api.refreshConnections.mockRejectedValue(new RefreshRunningError('/api/proxy'));
		await fireEvent.click(refreshButton());
		await waitFor(() =>
			expect(toasts().map(([title, level]) => [title, level])).toContainEqual([
				'Refresh Already Running',
				'info'
			])
		);
		expect(toasts().some(([, level]) => level === 'error')).toBe(false);
		expect(api.waitForRefresh).not.toHaveBeenCalled();
	});
});

describe('connections page test (X-05)', () => {
	it('reports a connection that did not connect as a failed test', async () => {
		await open();
		await fireEvent.click(testButton());
		await waitFor(() =>
			expect(toasts().map(([title, level]) => [title, level])).toContainEqual([
				'Test Failed',
				'error'
			])
		);
		expect(api.refreshConnectionByUri).toHaveBeenCalledWith('http://sindit#ws-a/broker');
		expect(toasts().map(([title]) => title)).not.toContain('Connection Tested');
	});

	it('reports a connected connection once the status says the test ended', async () => {
		await open();
		const finish = heldRefresh();
		api.getAllNodesByClass.mockResolvedValue([broker(true)]);
		await fireEvent.click(testButton());
		await waitFor(() => expect(api.waitForRefresh).toHaveBeenCalledTimes(1));
		expect(toasts()).toEqual([]);

		finish('done');
		await waitFor(() =>
			expect(toasts()).toContainEqual(['Connection Tested', 'info', '"Broker A" is connected.'])
		);
	});

	it('shows a 409 as "refresh already running", not as a failed test', async () => {
		await open();
		api.refreshConnectionByUri.mockRejectedValue(new RefreshRunningError('/api/proxy'));
		await fireEvent.click(testButton());
		await waitFor(() =>
			expect(toasts().map(([title, level]) => [title, level])).toContainEqual([
				'Refresh Already Running',
				'info'
			])
		);
		expect(toasts().some(([, level]) => level === 'error')).toBe(false);
	});
});
