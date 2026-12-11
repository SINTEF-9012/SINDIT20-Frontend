import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, waitFor, cleanup, fireEvent } from '@testing-library/svelte';
import { get } from 'svelte/store';
import type { ModalStore } from '@skeletonlabs/skeleton';
import type { SessionState } from '$lib/session-state';
import { ApiError, AuthError, StaleResponseError } from '$lib/errors';

// The vault page keeps spaces in a secret value (FE-32), asks before replacing a stored path
// (FE-33), masks the next secret after a save (FE-49) and drops an older list response (FE-50).
// The vault API is mocked; the values are made up.

const api = vi.hoisted(() => ({
	listSecretPaths: vi.fn(),
	storeSecret: vi.fn()
}));
vi.mock('$apis/sindit-backend/vault', () => api);

import SessionHarness from './harness/SessionHarness.svelte';
import VaultPage from '../routes/vault/+page.svelte';

let container: HTMLElement;
let modalStore: ModalStore;
let session: SessionState;
let toastTitles: () => string[];

function open() {
	({ container } = render(SessionHarness, {
		props: {
			page: VaultPage,
			onStates: (s: {
				modalStore: ModalStore;
				session: SessionState;
				toastState: { toasts: import('svelte/store').Readable<Array<{ title: string }>> };
			}) => {
				modalStore = s.modalStore;
				session = s.session;
				toastTitles = () => get(s.toastState.toasts).map((t) => t.title);
			}
		}
	}));
}

const modals = () => get(modalStore);
const button = (text: string) =>
	[...container.querySelectorAll('button')].find(
		(b) => b.textContent?.trim() === text
	) as HTMLButtonElement;
const valueInput = () => container.querySelector('#secret-value') as HTMLInputElement;

function deferred<T>() {
	let resolve!: (v: T) => void;
	const promise = new Promise<T>((r) => (resolve = r));
	return { promise, resolve };
}

async function fillForm(path: string, value: string) {
	await fireEvent.click(button('Add Secret'));
	await fireEvent.input(container.querySelector('#secret-path')!, { target: { value: path } });
	await fireEvent.input(valueInput(), { target: { value } });
}

beforeEach(() => {
	api.listSecretPaths.mockReset().mockResolvedValue({ secret_paths: ['mqtt/broker'] });
	api.storeSecret.mockReset().mockResolvedValue({ result: true });
});

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

describe('vault page', () => {
	it('saves a value with leading and trailing spaces unchanged, the path trimmed (FE-32)', async () => {
		open();
		await waitFor(() => expect(container.textContent).toContain('mqtt/broker'));

		await fillForm('  opcua/server ', ' made-up value ');
		await fireEvent.click(button('Save Secret'));

		await waitFor(() =>
			expect(api.storeSecret).toHaveBeenCalledWith('opcua/server', ' made-up value ')
		);
	});

	it('asks before replacing a stored path and saves only when confirmed (FE-33)', async () => {
		open();
		await waitFor(() => expect(container.textContent).toContain('mqtt/broker'));

		await fillForm('mqtt/broker', 'made-up');
		await fireEvent.click(button('Save Secret'));

		await waitFor(() => expect(modals()).toHaveLength(1));
		expect(modals()[0].type).toBe('confirm');
		expect(modals()[0].body).toContain('already stored at &quot;mqtt/broker&quot;');
		expect(api.storeSecret).not.toHaveBeenCalled();

		modals()[0].response!(false);
		modalStore.close();
		expect(api.storeSecret).not.toHaveBeenCalled();

		await fireEvent.click(button('Save Secret'));
		await waitFor(() => expect(modals()).toHaveLength(1));
		modals()[0].response!(true);
		await waitFor(() => expect(api.storeSecret).toHaveBeenCalledWith('mqtt/broker', 'made-up'));
	});

	it('checks a fresh list, not the one on the page (FE-33)', async () => {
		api.listSecretPaths
			.mockResolvedValueOnce({ secret_paths: [] })
			.mockResolvedValue({ secret_paths: ['mqtt/broker'] });
		open();
		await waitFor(() => expect(container.textContent).toContain('No secrets stored'));

		await fillForm('mqtt/broker', 'made-up');
		await fireEvent.click(button('Save Secret'));

		await waitFor(() => expect(modals()).toHaveLength(1));
		expect(api.storeSecret).not.toHaveBeenCalled();
	});

	it('asks when the list cannot be read to check the path (FE-33)', async () => {
		open();
		await waitFor(() => expect(container.textContent).toContain('mqtt/broker'));
		api.listSecretPaths.mockRejectedValue(new Error('Bad Gateway'));

		await fillForm('opcua/server', 'made-up');
		await fireEvent.click(button('Save Secret'));

		await waitFor(() => expect(modals()).toHaveLength(1));
		expect(modals()[0].body).toContain('Could not check');
		expect(api.storeSecret).not.toHaveBeenCalled();
	});

	it('saves a new path without asking', async () => {
		open();
		await waitFor(() => expect(container.textContent).toContain('mqtt/broker'));

		await fillForm('opcua/server', 'made-up');
		await fireEvent.click(button('Save Secret'));

		await waitFor(() => expect(api.storeSecret).toHaveBeenCalledWith('opcua/server', 'made-up'));
		expect(modals()).toHaveLength(0);
	});

	it('says why a save failed, and nothing for a failure that ends after a sign-out (F8.3)', async () => {
		open();
		await waitFor(() => expect(container.textContent).toContain('mqtt/broker'));
		api.storeSecret.mockRejectedValueOnce(new ApiError('Vault storage error', 500));
		await fillForm('opcua/server', 'made-up');
		await fireEvent.click(button('Save Secret'));
		await waitFor(() => expect(toastTitles()).toEqual(['Error']));

		const save = deferred<{ result: boolean }>();
		api.storeSecret.mockReturnValueOnce(
			save.promise.then(() => Promise.reject(new ApiError('Vault storage error', 500)))
		);
		await fireEvent.click(button('Save Secret'));
		await waitFor(() => expect(api.storeSecret).toHaveBeenCalledTimes(2));
		session.reset('sign-out');
		save.resolve({ result: false });
		await new Promise((r) => setTimeout(r, 0));

		expect(toastTitles()).toEqual([]);
	});

	it('masks the next secret after saving a revealed one (FE-49)', async () => {
		open();
		await waitFor(() => expect(container.textContent).toContain('mqtt/broker'));

		await fillForm('opcua/server', 'made-up');
		await fireEvent.click(container.querySelector('button[title="Show value"]')!);
		expect(valueInput().type).toBe('text');
		await fireEvent.click(button('Save Secret'));
		await waitFor(() => expect(api.storeSecret).toHaveBeenCalled());
		await waitFor(() => expect(container.querySelector('#secret-value')).toBeNull());

		await fireEvent.click(button('Add Secret'));
		expect(valueInput().type).toBe('password');
	});

	it('drops a list response older than the one after a save (FE-50)', async () => {
		open();
		await waitFor(() => expect(container.textContent).toContain('mqtt/broker'));

		// A refresh started before the save answers after the refresh the save started
		const older = deferred<{ secret_paths: string[] }>();
		api.listSecretPaths.mockReturnValueOnce(older.promise);
		await fireEvent.click(container.querySelector('button[title="Refresh"]')!);

		api.listSecretPaths
			.mockResolvedValueOnce({ secret_paths: ['mqtt/broker'] }) // the check before saving
			.mockResolvedValue({ secret_paths: ['mqtt/broker', 'opcua/server'] });
		await fillForm('opcua/server', 'made-up');
		await fireEvent.click(button('Save Secret'));
		await waitFor(() => expect(container.textContent).toContain('opcua/server'));

		older.resolve({ secret_paths: ['mqtt/broker'] });
		await older.promise;
		await new Promise((r) => setTimeout(r, 0));
		expect(container.textContent).toContain('opcua/server');
	});

	it('saves a value of only spaces as typed (FE-32)', async () => {
		open();
		await waitFor(() => expect(container.textContent).toContain('mqtt/broker'));

		await fillForm('opcua/server', '   ');
		await fireEvent.click(button('Save Secret'));

		await waitFor(() => expect(api.storeSecret).toHaveBeenCalledWith('opcua/server', '   '));
	});

	it('asks when the list answer has no list of paths (FE-33)', async () => {
		open();
		await waitFor(() => expect(container.textContent).toContain('mqtt/broker'));
		api.listSecretPaths.mockResolvedValue({});

		await fillForm('opcua/server', 'made-up');
		await fireEvent.click(button('Save Secret'));

		await waitFor(() => expect(modals()).toHaveLength(1));
		expect(modals()[0].body).toContain('Could not check');
		expect(api.storeSecret).not.toHaveBeenCalled();
	});

	it('neither writes nor asks when Cancel was clicked during the path check', async () => {
		open();
		await waitFor(() => expect(container.textContent).toContain('mqtt/broker'));
		const check = deferred<{ secret_paths: string[] }>();
		api.listSecretPaths.mockReturnValueOnce(check.promise);

		await fillForm('opcua/server', 'made-up');
		await fireEvent.click(button('Save Secret'));
		await fireEvent.click(button('Cancel'));
		check.resolve({ secret_paths: [] });
		await check.promise;
		await new Promise((r) => setTimeout(r, 0));

		expect(api.storeSecret).not.toHaveBeenCalled();
		expect(modals()).toHaveLength(0);
	});

	it('neither writes nor asks after a sign-out during the path check', async () => {
		open();
		await waitFor(() => expect(container.textContent).toContain('mqtt/broker'));
		const check = deferred<{ secret_paths: string[] }>();
		api.listSecretPaths.mockReturnValueOnce(check.promise);

		await fillForm('opcua/server', 'made-up');
		await fireEvent.click(button('Save Secret'));
		session.reset('sign-out');
		check.resolve({ secret_paths: [] });
		await check.promise;
		await new Promise((r) => setTimeout(r, 0));

		expect(api.storeSecret).not.toHaveBeenCalled();
		expect(modals()).toHaveLength(0);
	});

	it('does not ask when the path check needs a sign-in', async () => {
		open();
		await waitFor(() => expect(container.textContent).toContain('mqtt/broker'));
		api.listSecretPaths.mockRejectedValue(new AuthError('Authentication required.'));

		await fillForm('opcua/server', 'made-up');
		await fireEvent.click(button('Save Secret'));
		await waitFor(() => expect(button('Save Secret').disabled).toBe(false));

		expect(api.storeSecret).not.toHaveBeenCalled();
		expect(modals()).toHaveLength(0);
	});

	it('does not write when confirmed after a sign-out', async () => {
		open();
		await waitFor(() => expect(container.textContent).toContain('mqtt/broker'));

		await fillForm('mqtt/broker', 'made-up');
		await fireEvent.click(button('Save Secret'));
		await waitFor(() => expect(modals()).toHaveLength(1));
		session.reset('sign-out');
		modals()[0].response!(true);
		await new Promise((r) => setTimeout(r, 0));

		expect(api.storeSecret).not.toHaveBeenCalled();
	});

	it('asks when the list answer holds entries that are not paths (FE-33)', async () => {
		open();
		await waitFor(() => expect(container.textContent).toContain('mqtt/broker'));
		api.listSecretPaths.mockResolvedValue({ secret_paths: [null] });

		await fillForm('opcua/server', 'made-up');
		await fireEvent.click(button('Save Secret'));

		await waitFor(() => expect(modals()).toHaveLength(1));
		expect(modals()[0].body).toContain('Could not check');
		expect(api.storeSecret).not.toHaveBeenCalled();
	});

	it('offers no second save until a write cancelled meanwhile has settled', async () => {
		open();
		await waitFor(() => expect(container.textContent).toContain('mqtt/broker'));
		api.listSecretPaths.mockResolvedValue({ secret_paths: ['mqtt/broker'] });
		const write = deferred<{ result: boolean }>();
		api.storeSecret.mockReturnValueOnce(write.promise);

		await fillForm('opcua/server', 'made-up');
		await fireEvent.click(button('Save Secret'));
		await waitFor(() => expect(api.storeSecret).toHaveBeenCalledTimes(1));
		await fireEvent.click(button('Cancel'));
		await fillForm('opcua/server', 'other made-up');
		expect(button('Save Secret').disabled).toBe(true);
		await fireEvent.click(button('Save Secret'));

		write.resolve({ result: true });
		await waitFor(() => expect(button('Save Secret').disabled).toBe(false));
		expect(api.storeSecret).toHaveBeenCalledTimes(1);
		// The reopened form keeps what was typed in it
		expect((container.querySelector('#secret-path') as HTMLInputElement).value).toBe(
			'opcua/server'
		);
	});

	it.each([
		[
			'a sign-in (401, the layout signs out and says so)',
			new AuthError('Authentication required.')
		],
		['a sign-in that ended (409)', new StaleResponseError('/api/proxy?endpoint=vault/list')]
	])('reports no failed load when listing the paths needs %s (FE-47)', async (_, error) => {
		api.listSecretPaths.mockRejectedValue(error);
		open();
		await waitFor(() => expect(api.listSecretPaths).toHaveBeenCalled());
		await new Promise((r) => setTimeout(r, 0));

		expect(toastTitles()).toEqual([]);
		expect(container.textContent).not.toContain('could not be loaded');
	});

	it('reports no failed load whose answer arrives after the sign-in ended (F9.1)', async () => {
		let fail!: (err: unknown) => void;
		api.listSecretPaths.mockReturnValue(new Promise((_, reject) => (fail = reject)));
		open();
		await waitFor(() => expect(api.listSecretPaths).toHaveBeenCalled());

		// The scope ends while the failure's reason is read; the answer is the previous account's
		session.reset('sign-out');
		fail(new ApiError('Secret store of another account is unavailable', 500));
		await new Promise((r) => setTimeout(r, 0));

		expect(toastTitles()).toEqual([]);
		expect(container.textContent).not.toContain('could not be loaded');
	});
});
