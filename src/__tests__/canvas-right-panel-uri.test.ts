import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, waitFor, cleanup, fireEvent } from '@testing-library/svelte';
import { rightPanelState } from '$lib/stores';

// The canvas's create form derives the node URI from a label typed before the workspace lookup
// returns, as the label input does (F14.7b). The backend is mocked.

const api = vi.hoisted(() => ({ getWorkspace: vi.fn() }));
vi.mock('$apis/sindit-backend/kg', () => ({}));
vi.mock('$apis/sindit-backend/workspace', () => ({ getWorkspace: api.getWorkspace }));
vi.mock('$apis/sindit-backend/metamodel', () => ({
	getAllDataTypes: vi.fn(async () => []),
	getAllUnits: vi.fn(async () => []),
	searchUnits: vi.fn(async () => [])
}));
vi.mock('$env/dynamic/public', () => ({
	env: { PUBLIC_SINDIT_BACKEND_API_BASE_URI: 'http://base/' }
}));

import RightPanelHarness from './harness/RightPanelHarness.svelte';

let container: HTMLElement;

const field = (id: string) => container.querySelector<HTMLInputElement>(`#${id}`)!;

async function type(id: string, value: string) {
	const input = field(id);
	input.value = value;
	await fireEvent.input(input);
}

/** Opens the create form with the workspace lookup pending; settle it with the returned functions. */
async function openPending() {
	let resolve!: (value: unknown) => void;
	let reject!: (reason: unknown) => void;
	api.getWorkspace.mockReturnValue(
		new Promise((res, rej) => {
			resolve = res;
			reject = rej;
		})
	);
	rightPanelState.set({ type: 'node', mode: 'create' });
	await waitFor(() => expect(field('rp-asset-label')).not.toBeNull());
	return { resolve, reject };
}

beforeEach(() => {
	api.getWorkspace.mockReset();
	rightPanelState.set({ type: null, mode: 'create' });
	({ container } = render(RightPanelHarness, { props: { onStates: () => {} } }));
});

afterEach(() => {
	cleanup();
	rightPanelState.set({ type: null, mode: 'create' });
});

describe('canvas create form, label typed before the workspace lookup returns (F14.7b)', () => {
	it('derives the URI from the label when the lookup returns', async () => {
		const lookup = await openPending();
		await type('rp-asset-label', 'Main Pump');
		lookup.resolve({ workspace_uri: 'http://ws#user/workspace' });
		await waitFor(() => expect(field('rp-uri').value).toBe('http://ws#user/main-pump'));
	});

	it('derives the URI from the label when the lookup fails', async () => {
		const lookup = await openPending();
		await type('rp-asset-label', 'Main Pump');
		lookup.reject(new Error('offline'));
		await waitFor(() => expect(field('rp-uri').value).toBe('http://base/main-pump'));
	});

	it('keeps a URI typed by hand before the lookup returns', async () => {
		const lookup = await openPending();
		await type('rp-asset-label', 'Main Pump');
		await type('rp-uri', 'http://mine#pump');
		lookup.resolve({ workspace_uri: 'http://ws#user/workspace' });
		// The lookup's continuation runs in microtasks, before the next timer
		await new Promise((r) => setTimeout(r, 0));
		expect(field('rp-uri').value).toBe('http://mine#pump');
	});

	it('still starts with the default URI when no label was typed', async () => {
		const lookup = await openPending();
		lookup.resolve({ workspace_uri: 'http://ws#user/workspace' });
		await waitFor(() => expect(field('rp-uri').value).toBe('http://ws#user/node'));
	});
});
