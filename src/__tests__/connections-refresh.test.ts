import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, waitFor, cleanup, fireEvent } from '@testing-library/svelte';
import { get } from 'svelte/store';
import { nodeClasses, selectedWorkspace } from '$lib/stores';
import { ApiError, RefreshRunningError } from '$lib/errors';
import type { ToastState } from '$lib/components/states/toast-state.svelte';
import type { RefreshOutcome } from '$apis/sindit-backend/connection';
import { SERVICE_UNAVAILABLE_MESSAGE } from '$apis/sindit-backend/failure';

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
import { testAfterSave } from '$lib/utils/connection-refresh';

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

describe('connections page test, more than one (X-05)', () => {
	const other = { ...broker(false), uri: 'http://sindit#ws-a/historian', label: 'Historian' };
	const testButtons = () =>
		[...container.querySelectorAll<HTMLButtonElement>('button[title="Test connection"]')].map(
			(b) => ({ disabled: b.disabled, text: b.textContent?.trim() })
		);

	it("one test's 409 does not clear another's busy indicator", async () => {
		api.getAllNodesByClass.mockResolvedValue([broker(false), other]);
		await open();
		await waitFor(() => expect(container.textContent).toContain('Historian'));
		heldRefresh();
		const [first, second] = container.querySelectorAll<HTMLButtonElement>(
			'button[title="Test connection"]'
		);
		await fireEvent.click(first);
		await waitFor(() => expect(api.waitForRefresh).toHaveBeenCalledTimes(1));

		api.refreshConnectionByUri.mockRejectedValue(new RefreshRunningError('/api/proxy'));
		await fireEvent.click(second);
		await waitFor(() => expect(toasts().map(([t]) => t)).toContain('Refresh Already Running'));

		expect(testButtons()[0]).toMatchObject({ disabled: true, text: 'Testing...' });
		expect(testButtons()[1].disabled).toBe(false);
	});

	it('a 404 (deleted elsewhere) says so and reads the list again', async () => {
		await open();
		api.refreshConnectionByUri.mockRejectedValue(
			new ApiError('Connection not found in this workspace', 404, '/api/proxy')
		);
		api.getAllNodesByClass.mockClear().mockResolvedValue([]);
		await fireEvent.click(testButton());
		await waitFor(() =>
			expect(toasts()).toContainEqual([
				'Test Failed',
				'error',
				'"Broker A" is no longer in this workspace.'
			])
		);
		await waitFor(() => expect(api.getAllNodesByClass).toHaveBeenCalledTimes(1));
		await waitFor(() => expect(container.textContent).not.toContain('Broker A'));
	});
});

describe('test after a save in the create and update dialogs (X-05)', () => {
	const run = () => {
		const reload = vi.fn().mockResolvedValue(undefined);
		const notify = vi.fn();
		const done = testAfterSave('http://sindit#ws-a/broker', 'Broker A', true, {
			stop: () => false,
			reload,
			notify
		});
		return { reload, notify, done };
	};

	it('reads the list again after the refresh status says it ended', async () => {
		const finish = heldRefresh();
		const { reload, notify, done } = run();
		await waitFor(() => expect(api.waitForRefresh).toHaveBeenCalledTimes(1));
		expect(api.refreshConnectionByUri).toHaveBeenCalledWith('http://sindit#ws-a/broker', true);
		expect(reload).not.toHaveBeenCalled();
		finish('done');
		await done;
		expect(reload).toHaveBeenCalledTimes(1);
		expect(notify).not.toHaveBeenCalled();
	});

	it('reads the list again also when the refresh was refused (409), and says so', async () => {
		api.refreshConnectionByUri.mockRejectedValue(new RefreshRunningError('/api/proxy'));
		const { reload, notify, done } = run();
		await done;
		expect(reload).toHaveBeenCalledTimes(1);
		expect(notify).toHaveBeenCalledWith([
			'Refresh Already Running',
			expect.stringContaining('Broker A'),
			'info'
		]);
	});

	it('reads the list again for a connection deleted elsewhere (404), and says so', async () => {
		api.refreshConnectionByUri.mockRejectedValue(
			new ApiError('Connection not found in this workspace', 404, '/api/proxy')
		);
		const { reload, notify, done } = run();
		await done;
		expect(reload).toHaveBeenCalledTimes(1);
		expect(notify).toHaveBeenCalledWith([
			'Test Failed',
			'"Broker A" is no longer in this workspace.',
			'error'
		]);
	});

	it.each([
		['still-running', 'Test Still Running'],
		[{ outcome: 'unknown', reason: 'The service is unavailable.' }, 'Test Status Unknown']
	] as const)('warns when the test has not ended (%s)', async (outcome, title) => {
		api.waitForRefresh.mockResolvedValue(outcome);
		const { reload, notify, done } = run();
		await done;
		expect(reload).toHaveBeenCalledTimes(1);
		expect(notify).toHaveBeenCalledWith([title, expect.stringContaining('Broker A'), 'warning']);
	});

	it('does nothing more once the session or workspace ended', async () => {
		api.waitForRefresh.mockResolvedValue('cancelled');
		const { reload, notify, done } = run();
		await done;
		expect(reload).not.toHaveBeenCalled();
		expect(notify).not.toHaveBeenCalled();
	});
});

describe('a refresh whose status could not be read says why (F10.1)', () => {
	const json = (body: unknown, status: number, statusText = '') =>
		new Response(JSON.stringify(body), {
			status,
			statusText,
			headers: { 'Content-Type': 'application/json' }
		});
	const unread: Array<[string, () => Response, string]> = [
		[
			'503',
			() => json({ detail: 'GraphDB at 10.0.0.5 refused' }, 503, 'Service Unavailable'),
			SERVICE_UNAVAILABLE_MESSAGE
		],
		['a text detail', () => json({ detail: 'Refresh registry lost' }, 500), 'Refresh registry lost']
	];

	afterEach(() => vi.unstubAllGlobals());

	it.each(unread)('in the refresh toast (%s)', async (_name, answer, reason) => {
		// The real wait, reading the status from a backend that fails
		const actual = await vi.importActual<typeof import('$apis/sindit-backend/connection')>(
			'$apis/sindit-backend/connection'
		);
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => answer())
		);
		api.waitForRefresh.mockImplementation((options) =>
			actual.waitForRefresh({ ...options, intervalMs: 0 })
		);
		await open();
		await fireEvent.click(refreshButton());
		await waitFor(() =>
			expect(toasts()).toContainEqual([
				'Refresh Status Unknown',
				'warning',
				`Could not read whether the refresh has finished: the list shows the connections as they are now. ${reason}`
			])
		);
		expect(JSON.stringify(toasts())).not.toMatch(/10\.0\.0\.5|api\/proxy|endpoint/);
	});

	it('in the test toast', async () => {
		await open();
		api.waitForRefresh.mockResolvedValue({ outcome: 'unknown', reason: 'Refresh registry lost' });
		await fireEvent.click(testButton());
		await waitFor(() =>
			expect(toasts()).toContainEqual([
				'Test Status Unknown',
				'warning',
				'Could not read whether the test of "Broker A" has finished: its status shows what is known now. Refresh registry lost'
			])
		);
	});
});
