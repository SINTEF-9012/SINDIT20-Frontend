import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, waitFor, cleanup, fireEvent } from '@testing-library/svelte';
import { nodeClasses, selectedWorkspace } from '$lib/stores';

// FE-14: a connection without a label (the backend leaves out fields that are None) is listed
// by its node id, and searching the list doesn't throw. The backend is mocked.

const api = vi.hoisted(() => ({ getAllNodesByClass: vi.fn(), getWorkspace: vi.fn() }));
vi.mock('$apis/sindit-backend/kg', async (importOriginal) => ({
	...(await importOriginal<typeof import('$apis/sindit-backend/kg')>()),
	getAllNodesByClass: api.getAllNodesByClass
}));
vi.mock('$apis/sindit-backend/workspace', async (importOriginal) => ({
	...(await importOriginal<typeof import('$apis/sindit-backend/workspace')>()),
	getWorkspace: api.getWorkspace
}));

import SessionHarness from './harness/SessionHarness.svelte';
import ConnectionsPage from '../routes/connections/+page.svelte';

const BASE = process.env.PUBLIC_SINDIT_BACKEND_API_BASE_URI ?? 'http://';
const connection = (id: string, label?: string) => ({
	uri: `${BASE}${id}`,
	class_uri: nodeClasses.Connection,
	...(label === undefined ? {} : { label }),
	host: 'broker.example',
	port: 1883,
	type: 'MQTT'
});

let container: HTMLElement;
const cardTitles = () =>
	Array.from(container.querySelectorAll('h3'), (h) => h.textContent?.trim()).sort();

beforeEach(() => {
	for (const fn of Object.values(api)) fn.mockReset();
	api.getWorkspace.mockResolvedValue({ name: 'ws', uri: 'http://sindit#ws' });
	api.getAllNodesByClass.mockResolvedValue([
		connection('ws/broker-a', 'Broker A'),
		connection('ws/unnamed')
	]);
	selectedWorkspace.set('ws');
});

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
	selectedWorkspace.set('');
});

describe('connections without a label (FE-14)', () => {
	it('lists them by their node id and finds them by it', async () => {
		({ container } = render(SessionHarness, {
			props: { page: ConnectionsPage, onStates: () => {} }
		}));
		await waitFor(() => expect(cardTitles()).toEqual(['Broker A', 'ws/unnamed']));

		const search = container.querySelector(
			'input[placeholder="Search connections..."]'
		) as HTMLInputElement;
		await fireEvent.input(search, { target: { value: 'broker' } });
		await waitFor(() => expect(cardTitles()).toEqual(['Broker A']));

		await fireEvent.input(search, { target: { value: 'UNNAMED' } });
		await waitFor(() => expect(cardTitles()).toEqual(['ws/unnamed']));
	});
});
