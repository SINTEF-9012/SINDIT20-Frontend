import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, waitFor, cleanup, fireEvent } from '@testing-library/svelte';
import { get } from 'svelte/store';
import type { ModalStore } from '@skeletonlabs/skeleton';
import type { SessionState } from '$lib/session-state';
import { ApiError, AuthError, SignInChangedError, StaleResponseError } from '$lib/errors';

// The vault page deletes a secret after a confirmation that names its path (F9.4), keeps spaces in a secret value (FE-32), saves a new path create-only (F13.1), asks before replacing a stored path
// (FE-33), masks the next secret after a save (FE-49) and drops an older list response (FE-50).
// It sends a save or a delete only while the browser's sign-in is the tab's (F9.4, F10.2).
// The vault API is mocked; the values are made up.

const api = vi.hoisted(() => ({
	listSecretPaths: vi.fn(),
	storeSecret: vi.fn(),
	deleteSecret: vi.fn()
}));
vi.mock('$apis/sindit-backend/vault', () => api);

import SessionHarness from './harness/SessionHarness.svelte';
import { AuthState } from '$lib/components/states/auth.svelte';
import VaultPage from '../routes/vault/+page.svelte';
import { SecretExistsError } from '$apis/sindit-backend/create-only';

let container: HTMLElement;
let modalStore: ModalStore;
let session: SessionState;
let toastTitles: () => string[];
let toastMessages: () => string[];
let authState: { pinsSignIn: string | null; signInId: string | null };
// Another tab of the same browser (its own auth state, signed out)
let otherTab: AuthState;
let unmount: () => void;

const SIGN_IN_KEY = 'sindit_canvas_pins_signin';
// The proxy's id of the tab's sign-in (made up), sent with its vault writes (F10.2b)
const TAB_SIGN_IN_ID = '00000000-0000-4000-8000-000000000001';
// A path the list shows as free is saved create-only (F13.1)
const CREATE_ONLY = { createOnly: true };

// The browser's sign-in marker when the page opens, taken as the tab's sign-in (made up; null:
// none stored)
function open(signIn: string | null = 'sign-in-1') {
	if (signIn) localStorage.setItem(SIGN_IN_KEY, signIn);
	else localStorage.removeItem(SIGN_IN_KEY);
	({ container, unmount } = render(SessionHarness, {
		props: {
			page: VaultPage,
			onStates: (s: {
				modalStore: ModalStore;
				session: SessionState;
				authState: { pinsSignIn: string | null; signInId: string | null };
				toastState: {
					toasts: import('svelte/store').Readable<Array<{ title: string; message: string }>>;
				};
			}) => {
				modalStore = s.modalStore;
				session = s.session;
				authState = s.authState;
				otherTab = new AuthState();
				toastTitles = () => get(s.toastState.toasts).map((t) => t.title);
				toastMessages = () => get(s.toastState.toasts).map((t) => t.message);
			}
		}
	}));
	authState.pinsSignIn = signIn;
	authState.signInId = TAB_SIGN_IN_ID;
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
	api.deleteSecret.mockReset().mockResolvedValue({ result: true });
});

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
	localStorage.removeItem(SIGN_IN_KEY);
});

describe('vault page', () => {
	it('saves a value with leading and trailing spaces unchanged, the path trimmed (FE-32)', async () => {
		open();
		await waitFor(() => expect(container.textContent).toContain('mqtt/broker'));

		await fillForm('  opcua/server ', ' made-up value ');
		await fireEvent.click(button('Save Secret'));

		await waitFor(() =>
			expect(api.storeSecret).toHaveBeenCalledWith(
				'opcua/server',
				' made-up value ',
				TAB_SIGN_IN_ID,
				CREATE_ONLY
			)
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
		await waitFor(() =>
			expect(api.storeSecret).toHaveBeenCalledWith('mqtt/broker', 'made-up', TAB_SIGN_IN_ID)
		);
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

		await waitFor(() =>
			expect(api.storeSecret).toHaveBeenCalledWith(
				'opcua/server',
				'made-up',
				TAB_SIGN_IN_ID,
				CREATE_ONLY
			)
		);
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

		await waitFor(() =>
			expect(api.storeSecret).toHaveBeenCalledWith(
				'opcua/server',
				'   ',
				TAB_SIGN_IN_ID,
				CREATE_ONLY
			)
		);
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

describe('vault page: delete a secret (F9.4)', () => {
	const deleteButton = (path: string) =>
		container.querySelector(
			`button[aria-label="Delete the secret at ${path}"]`
		) as HTMLButtonElement;

	async function openWith(paths: string[], signIn: string | null = 'sign-in-1') {
		api.listSecretPaths.mockResolvedValue({ secret_paths: paths });
		open(signIn);
		await waitFor(() => expect(container.textContent).toContain(paths[0]));
	}

	it('asks first, naming the path and what stops working, and deletes only when confirmed', async () => {
		await openWith(['mqtt/broker', 'opcua/server']);

		await fireEvent.click(deleteButton('mqtt/broker'));
		await waitFor(() => expect(modals()).toHaveLength(1));
		expect(modals()[0].type).toBe('confirm');
		expect(modals()[0].body).toContain('&quot;mqtt/broker&quot;');
		expect(modals()[0].body).toMatch(/Connections, AI deployments or dataspaces/);
		expect(modals()[0].body).toMatch(/next restart/);
		expect(api.deleteSecret).not.toHaveBeenCalled();

		modals()[0].response!(false);
		modalStore.close();
		expect(api.deleteSecret).not.toHaveBeenCalled();

		await fireEvent.click(deleteButton('mqtt/broker'));
		await waitFor(() => expect(modals()).toHaveLength(1));
		modals()[0].response!(true);
		await waitFor(() =>
			expect(api.deleteSecret).toHaveBeenCalledWith('mqtt/broker', TAB_SIGN_IN_ID)
		);
		expect(api.deleteSecret).toHaveBeenCalledTimes(1);
	});

	it('reloads the list after a delete', async () => {
		await openWith(['mqtt/broker', 'opcua/server']);
		api.listSecretPaths.mockResolvedValue({ secret_paths: ['opcua/server'] });

		await fireEvent.click(deleteButton('mqtt/broker'));
		await waitFor(() => expect(modals()).toHaveLength(1));
		modals()[0].response!(true);

		await waitFor(() => expect(container.textContent).not.toContain('mqtt/broker'));
		expect(api.listSecretPaths).toHaveBeenCalledTimes(2);
		expect(toastTitles()).toEqual(['Secret Deleted']);
	});

	it('says a 404 path is not stored and reloads the list', async () => {
		await openWith(['mqtt/broker', 'opcua/server']);
		api.deleteSecret.mockRejectedValue(new ApiError('Secret not found', 404));
		api.listSecretPaths.mockResolvedValue({ secret_paths: ['opcua/server'] });

		await fireEvent.click(deleteButton('mqtt/broker'));
		await waitFor(() => expect(modals()).toHaveLength(1));
		modals()[0].response!(true);

		await waitFor(() => expect(container.textContent).not.toContain('mqtt/broker'));
		expect(toastTitles()).toEqual(['Secret Not Found']);
	});

	it.each([
		[503, 'A service the backend uses is not available'],
		[400, 'A secret path has an empty segment']
	])("shows the backend's reason for a %s and keeps the list", async (status, detail) => {
		await openWith(['mqtt/broker']);
		api.deleteSecret.mockRejectedValue(new ApiError(detail, status));

		await fireEvent.click(deleteButton('mqtt/broker'));
		await waitFor(() => expect(modals()).toHaveLength(1));
		modals()[0].response!(true);

		await waitFor(() => expect(toastTitles()).toEqual(['Error']));
		expect(toastMessages()).toEqual([`Failed to delete secret: ${detail}`]);
		expect(container.textContent).toContain('mqtt/broker');
		expect(api.listSecretPaths).toHaveBeenCalledTimes(1);
	});

	it('does not delete when confirmed after a sign-out', async () => {
		await openWith(['mqtt/broker']);

		await fireEvent.click(deleteButton('mqtt/broker'));
		await waitFor(() => expect(modals()).toHaveLength(1));
		session.reset('sign-out');
		modals()[0].response!(true);
		await new Promise((r) => setTimeout(r, 0));

		expect(api.deleteSecret).not.toHaveBeenCalled();
	});

	it('does not delete when confirmed after another tab signed in', async () => {
		await openWith(['mqtt/broker']);

		await fireEvent.click(deleteButton('mqtt/broker'));
		await waitFor(() => expect(modals()).toHaveLength(1));
		// Another tab signs in: the cookies the proxy sends are that sign-in's now
		localStorage.setItem(SIGN_IN_KEY, 'sign-in-2');
		modals()[0].response!(true);
		await new Promise((r) => setTimeout(r, 0));

		expect(api.deleteSecret).not.toHaveBeenCalled();
		expect(toastTitles()).toEqual(['Secret Not Deleted']);
	});

	it('does not delete when the browser holds no sign-in marker to check', async () => {
		await openWith(['mqtt/broker'], null);

		await fireEvent.click(deleteButton('mqtt/broker'));
		await waitFor(() => expect(modals()).toHaveLength(1));
		modals()[0].response!(true);
		await new Promise((r) => setTimeout(r, 0));

		expect(api.deleteSecret).not.toHaveBeenCalled();
		expect(toastTitles()).toEqual(['Secret Not Deleted']);
	});

	it('sends no save while a delete runs, and no delete while a save runs', async () => {
		await openWith(['mqtt/broker']);
		const deleted = deferred<{ result: boolean }>();
		api.deleteSecret.mockReturnValue(deleted.promise);

		await fireEvent.click(deleteButton('mqtt/broker'));
		await waitFor(() => expect(modals()).toHaveLength(1));
		modals()[0].response!(true);
		modalStore.close();
		await waitFor(() => expect(api.deleteSecret).toHaveBeenCalledTimes(1));
		await fillForm('mqtt/broker', 'made-up');
		expect(button('Save Secret').disabled).toBe(true);
		expect(deleteButton('mqtt/broker').disabled).toBe(true);
		await fireEvent.click(button('Save Secret'));
		expect(api.storeSecret).not.toHaveBeenCalled();
		deleted.resolve({ result: true });
		await waitFor(() => expect(button('Save Secret').disabled).toBe(false));

		// A delete confirmed in a dialog opened before a save started is not sent while it runs
		api.listSecretPaths.mockResolvedValue({ secret_paths: [] });
		await fireEvent.click(deleteButton('mqtt/broker'));
		await waitFor(() => expect(modals()).toHaveLength(1));
		const confirmDelete = modals()[0].response!;
		modalStore.close();
		const saved = deferred<{ result: boolean }>();
		api.storeSecret.mockReturnValue(saved.promise);
		await fireEvent.click(button('Save Secret'));
		await waitFor(() => expect(api.storeSecret).toHaveBeenCalledTimes(1));
		confirmDelete(true);
		expect(api.deleteSecret).toHaveBeenCalledTimes(1);
		expect(toastTitles()).toContain('Vault Busy');
		saved.resolve({ result: true });
	});

	it('sends no save when a delete was confirmed during the path check', async () => {
		await openWith(['mqtt/broker']);
		const deleted = deferred<{ result: boolean }>();
		api.deleteSecret.mockReturnValue(deleted.promise);
		const check = deferred<{ secret_paths: string[] }>();
		api.listSecretPaths.mockReturnValueOnce(check.promise);

		await fireEvent.click(deleteButton('mqtt/broker'));
		await waitFor(() => expect(modals()).toHaveLength(1));
		const confirmDelete = modals()[0].response!;
		modalStore.close();
		await fillForm('opcua/server', 'made-up');
		await fireEvent.click(button('Save Secret'));
		await waitFor(() => expect(api.listSecretPaths).toHaveBeenCalledTimes(2));
		confirmDelete(true);
		await waitFor(() => expect(api.deleteSecret).toHaveBeenCalledTimes(1));
		check.resolve({ secret_paths: ['mqtt/broker'] });
		await waitFor(() => expect(toastTitles()).toContain('Vault Busy'));

		expect(api.storeSecret).not.toHaveBeenCalled();
		deleted.resolve({ result: true });
	});

	it('reads no list after a delete that ends once the page is gone', async () => {
		await openWith(['mqtt/broker']);
		const deleted = deferred<{ result: boolean }>();
		api.deleteSecret.mockReturnValue(deleted.promise);

		await fireEvent.click(deleteButton('mqtt/broker'));
		await waitFor(() => expect(modals()).toHaveLength(1));
		modals()[0].response!(true);
		await waitFor(() => expect(api.deleteSecret).toHaveBeenCalledTimes(1));
		unmount();
		deleted.resolve({ result: true });
		await new Promise((r) => setTimeout(r, 0));

		expect(api.listSecretPaths).toHaveBeenCalledTimes(1);
	});
});

describe('vault page: a save checks the sign-in (F10.2)', () => {
	const notSaved =
		"This tab's sign-in could not be confirmed (another tab may have signed in). Reload the page and try again.";

	it('sends no save of a new path after another tab signed in', async () => {
		open();
		await waitFor(() => expect(container.textContent).toContain('mqtt/broker'));
		await fillForm('opcua/server', 'made-up');
		// Another tab signs in: the cookies the proxy sends are that sign-in's now
		localStorage.setItem(SIGN_IN_KEY, 'sign-in-2');
		await fireEvent.click(button('Save Secret'));

		await waitFor(() => expect(toastTitles()).toEqual(['Secret Not Saved']));
		expect(toastMessages()).toEqual([notSaved]);
		expect(api.storeSecret).not.toHaveBeenCalled();
		// Nor looks the path up in the other sign-in's vault
		expect(api.listSecretPaths).toHaveBeenCalledTimes(1);
		expect(button('Save Secret').disabled).toBe(false);
	});

	it.each([
		['a new path', 'opcua/server'],
		['a stored path (no dialog)', 'mqtt/broker']
	])('sends no save of %s when another tab signs in during the path check', async (_, path) => {
		open();
		await waitFor(() => expect(container.textContent).toContain('mqtt/broker'));
		const check = deferred<{ secret_paths: string[] }>();
		api.listSecretPaths.mockReturnValueOnce(check.promise);
		await fillForm(path, 'made-up');
		await fireEvent.click(button('Save Secret'));
		await waitFor(() => expect(api.listSecretPaths).toHaveBeenCalledTimes(2));
		localStorage.setItem(SIGN_IN_KEY, 'sign-in-2');
		check.resolve({ secret_paths: ['mqtt/broker'] });

		await waitFor(() => expect(toastTitles()).toEqual(['Secret Not Saved']));
		expect(api.storeSecret).not.toHaveBeenCalled();
		expect(modals()).toHaveLength(0);
	});

	it('sends no replacing save confirmed after another tab signed in', async () => {
		open();
		await waitFor(() => expect(container.textContent).toContain('mqtt/broker'));
		await fillForm('mqtt/broker', 'made-up');
		await fireEvent.click(button('Save Secret'));
		await waitFor(() => expect(modals()).toHaveLength(1));
		localStorage.setItem(SIGN_IN_KEY, 'sign-in-2');
		modals()[0].response!(true);
		await new Promise((r) => setTimeout(r, 0));

		expect(api.storeSecret).not.toHaveBeenCalled();
		expect(toastTitles()).toEqual(['Secret Not Saved']);
		expect(toastMessages()).toEqual([notSaved]);
	});

	it.each([
		['a new path', 'opcua/server'],
		['a stored path', 'mqtt/broker']
	])('sends no save of %s when the browser holds no sign-in marker to check', async (_, path) => {
		open(null);
		await waitFor(() => expect(container.textContent).toContain('mqtt/broker'));
		await fillForm(path, 'made-up');
		await fireEvent.click(button('Save Secret'));

		await waitFor(() => expect(toastTitles()).toEqual(['Secret Not Saved']));
		expect(api.storeSecret).not.toHaveBeenCalled();
		expect(api.listSecretPaths).toHaveBeenCalledTimes(1);
		expect(modals()).toHaveLength(0);
	});

	it('sends no replacing save confirmed after the marker was removed (another tab signed out)', async () => {
		open();
		await waitFor(() => expect(container.textContent).toContain('mqtt/broker'));
		await fillForm('mqtt/broker', 'made-up');
		await fireEvent.click(button('Save Secret'));
		await waitFor(() => expect(modals()).toHaveLength(1));
		localStorage.removeItem(SIGN_IN_KEY);
		modals()[0].response!(true);
		await new Promise((r) => setTimeout(r, 0));

		expect(api.storeSecret).not.toHaveBeenCalled();
		expect(toastTitles()).toEqual(['Secret Not Saved']);
	});

	it('sends no save or delete while another tab signs in (cookie may have changed, marker written first)', async () => {
		open();
		await waitFor(() => expect(container.textContent).toContain('mqtt/broker'));
		await fireEvent.click(
			container.querySelector('button[aria-label="Delete the secret at mqtt/broker"]')!
		);
		await waitFor(() => expect(modals()).toHaveLength(1));
		const confirmDelete = modals()[0].response!;
		modalStore.close();
		await fillForm('opcua/server', 'made-up');
		// The other tab's login request is on its way: the proxy may set the new account's
		// session cookie with any answer from here on
		const login = vi.fn(() => new Promise<Response>(() => {}));
		vi.stubGlobal('fetch', login);
		void otherTab.signIn('someone-else', 'made-up');
		expect(login).toHaveBeenCalledTimes(1);

		await fireEvent.click(button('Save Secret'));
		confirmDelete(true);
		await new Promise((r) => setTimeout(r, 0));

		expect(api.storeSecret).not.toHaveBeenCalled();
		expect(api.deleteSecret).not.toHaveBeenCalled();
		expect(api.listSecretPaths).toHaveBeenCalledTimes(1);
		expect(toastTitles()).toEqual(['Secret Not Saved', 'Secret Not Deleted']);
		vi.unstubAllGlobals();
	});

	it('saves a new and a replaced path while the sign-in is unchanged', async () => {
		open();
		await waitFor(() => expect(container.textContent).toContain('mqtt/broker'));
		await fillForm('opcua/server', 'made-up');
		await fireEvent.click(button('Save Secret'));
		await waitFor(() =>
			expect(api.storeSecret).toHaveBeenCalledWith(
				'opcua/server',
				'made-up',
				TAB_SIGN_IN_ID,
				CREATE_ONLY
			)
		);

		api.listSecretPaths.mockResolvedValue({ secret_paths: ['mqtt/broker', 'opcua/server'] });
		await waitFor(() => expect(button('Add Secret')).toBeTruthy());
		await fillForm('mqtt/broker', 'made-up-2');
		await fireEvent.click(button('Save Secret'));
		await waitFor(() => expect(modals()).toHaveLength(1));
		modals()[0].response!(true);
		await waitFor(() =>
			expect(api.storeSecret).toHaveBeenCalledWith('mqtt/broker', 'made-up-2', TAB_SIGN_IN_ID)
		);
		expect(toastTitles()).toEqual(['Secret Stored', 'Secret Stored']);
	});
});

describe("vault page: the proxy binds writes to the tab's sign-in (F10.2b)", () => {
	const notConfirmed =
		"This tab's sign-in could not be confirmed (another tab may have signed in). Reload the page and try again.";

	it("shows the sign-in message when the proxy refuses a save of another sign-in's tab", async () => {
		api.storeSecret.mockRejectedValue(new SignInChangedError('/api/proxy?endpoint=vault/secret'));
		open();
		await waitFor(() => expect(container.textContent).toContain('mqtt/broker'));
		await fillForm('opcua/server', 'made-up');
		await fireEvent.click(button('Save Secret'));

		await waitFor(() => expect(toastTitles()).toEqual(['Secret Not Saved']));
		expect(toastMessages()).toEqual([notConfirmed]);
		expect(api.storeSecret).toHaveBeenCalledWith(
			'opcua/server',
			'made-up',
			TAB_SIGN_IN_ID,
			CREATE_ONLY
		);
	});

	// F11.1: vault reads are bound to the tab's sign-in too
	it("shows the sign-in message when the proxy refuses the list of another sign-in's tab", async () => {
		api.listSecretPaths.mockRejectedValue(new SignInChangedError('/api/proxy?endpoint=vault/path'));
		open();

		await waitFor(() =>
			expect(toastMessages()).toEqual([`Failed to load vault secrets: ${notConfirmed}`])
		);
		expect(container.textContent).not.toContain('mqtt/broker');
	});

	it("neither asks nor saves when the proxy refuses the save's path lookup", async () => {
		open();
		await waitFor(() => expect(container.textContent).toContain('mqtt/broker'));
		api.listSecretPaths.mockRejectedValue(new SignInChangedError('/api/proxy?endpoint=vault/path'));
		await fillForm('opcua/server', 'made-up');
		await fireEvent.click(button('Save Secret'));

		await waitFor(() => expect(toastTitles()).toEqual(['Secret Not Saved']));
		expect(toastMessages()).toEqual([notConfirmed]);
		expect(modals()).toHaveLength(0);
		expect(api.storeSecret).not.toHaveBeenCalled();
		expect(button('Save Secret').disabled).toBe(false);
	});

	it("shows the sign-in message when the proxy refuses a delete of another sign-in's tab", async () => {
		api.deleteSecret.mockRejectedValue(new SignInChangedError('/api/proxy?endpoint=vault/secret'));
		open();
		await waitFor(() => expect(container.textContent).toContain('mqtt/broker'));
		await fireEvent.click(
			container.querySelector('button[aria-label="Delete the secret at mqtt/broker"]')!
		);
		await waitFor(() => expect(modals()).toHaveLength(1));
		modals()[0].response!(true);

		await waitFor(() => expect(toastTitles()).toEqual(['Secret Not Deleted']));
		expect(toastMessages()).toEqual([notConfirmed]);
		expect(api.deleteSecret).toHaveBeenCalledWith('mqtt/broker', TAB_SIGN_IN_ID);
	});

	it('sends no save or delete from a tab without a sign-in id, and asks to sign in again', async () => {
		open();
		// The tab's sign-in id is not known (no restored profile lacks one since F11.5: kept as a guard)
		authState.signInId = null;
		await waitFor(() => expect(container.textContent).toContain('mqtt/broker'));
		await fillForm('opcua/server', 'made-up');
		await fireEvent.click(button('Save Secret'));
		await fireEvent.click(
			container.querySelector('button[aria-label="Delete the secret at mqtt/broker"]')!
		);
		await waitFor(() => expect(modals()).toHaveLength(1));
		modals()[0].response!(true);

		await waitFor(() => expect(toastTitles()).toEqual(['Secret Not Saved', 'Secret Not Deleted']));
		expect(toastMessages()[0]).toMatch(/Sign out and sign in again/);
		expect(api.storeSecret).not.toHaveBeenCalled();
		expect(api.deleteSecret).not.toHaveBeenCalled();
		expect(api.listSecretPaths).toHaveBeenCalledTimes(1);
	});
});

describe("vault page: a path the backend's rules refuse is not sent (F11.6)", () => {
	const pathInput = () => container.querySelector('#secret-path') as HTMLInputElement;

	it('suggests a path without a leading slash and says how paths are written', async () => {
		open();
		await fireEvent.click(button('Add Secret'));

		expect(pathInput().placeholder).toBe('path/to/secret');
		const hint = container.querySelector(`#${pathInput().getAttribute('aria-describedby')}`);
		expect(hint?.textContent).toContain('separated by /');
		expect(hint?.textContent).toContain('no leading or trailing slash');
	});

	it.each([
		['/a/b', 'empty segment'],
		['a//b', 'empty segment'],
		['a/b/', 'empty segment'],
		['a/../b', "'.' or '..' segment"],
		['a/./b', "'.' or '..' segment"],
		['a\\b', 'backslash']
	])('refuses %s without a request, says why and keeps the input', async (path, reason) => {
		open();
		await waitFor(() => expect(container.textContent).toContain('mqtt/broker'));
		const loads = api.listSecretPaths.mock.calls.length;

		await fillForm(path, 'made-up');
		await fireEvent.click(button('Save Secret'));

		await waitFor(() => expect(toastTitles()).toEqual(['Secret Not Saved']));
		expect(toastMessages()[0]).toContain(reason);
		expect(api.listSecretPaths).toHaveBeenCalledTimes(loads);
		expect(api.storeSecret).not.toHaveBeenCalled();
		expect(modals()).toHaveLength(0);
		expect(pathInput().value).toBe(path);
		expect(button('Save Secret').disabled).toBe(false);
	});

	it('saves the corrected path afterwards', async () => {
		open();
		await waitFor(() => expect(container.textContent).toContain('mqtt/broker'));

		await fillForm('/a/b', 'made-up');
		await fireEvent.click(button('Save Secret'));
		await waitFor(() => expect(toastTitles()).toEqual(['Secret Not Saved']));

		await fireEvent.input(pathInput(), { target: { value: 'a/b' } });
		await fireEvent.click(button('Save Secret'));

		await waitFor(() =>
			expect(api.storeSecret).toHaveBeenCalledWith('a/b', 'made-up', TAB_SIGN_IN_ID, CREATE_ONLY)
		);
		expect(modals()).toHaveLength(0);
	});
});

describe('vault page: a new path is saved create-only (F13.1)', () => {
	// The backend's 409 for a create-only save of a stored path (B8.1)
	const exists = () =>
		new SecretExistsError(
			'A secret is already stored at this path',
			'/api/proxy?endpoint=vault/secret'
		);

	async function saveNewPath() {
		open();
		await waitFor(() => expect(container.textContent).toContain('mqtt/broker'));
		await fillForm('opcua/server', 'made-up');
		await fireEvent.click(button('Save Secret'));
	}

	it('sends a path the list shows as free with create_only, and asks nothing when it is saved', async () => {
		await saveNewPath();

		await waitFor(() => expect(toastTitles()).toEqual(['Secret Stored']));
		expect(api.storeSecret).toHaveBeenCalledTimes(1);
		expect(api.storeSecret).toHaveBeenCalledWith(
			'opcua/server',
			'made-up',
			TAB_SIGN_IN_ID,
			CREATE_ONLY
		);
		expect(modals()).toHaveLength(0);
	});

	it('asks before replacing when the backend kept a secret stored meanwhile, and replaces without the option only when accepted', async () => {
		api.storeSecret.mockRejectedValueOnce(exists());
		await saveNewPath();

		await waitFor(() => expect(modals()).toHaveLength(1));
		expect(modals()[0].title).toBe('Replace secret?');
		expect(modals()[0].body).toContain('already stored at &quot;opcua/server&quot;');
		expect(api.storeSecret).toHaveBeenCalledTimes(1);
		expect(toastTitles()).toEqual([]);
		expect(button('Save Secret').disabled).toBe(false);

		modals()[0].response!(true);
		await waitFor(() => expect(toastTitles()).toEqual(['Secret Stored']));
		expect(api.storeSecret).toHaveBeenCalledTimes(2);
		expect(api.storeSecret.mock.calls[1]).toEqual(['opcua/server', 'made-up', TAB_SIGN_IN_ID]);
	});

	it('sends nothing more when the replace is declined', async () => {
		api.storeSecret.mockRejectedValueOnce(exists());
		await saveNewPath();
		await waitFor(() => expect(modals()).toHaveLength(1));

		modals()[0].response!(false);
		modalStore.close();
		await new Promise((r) => setTimeout(r, 0));

		expect(api.storeSecret).toHaveBeenCalledTimes(1);
		expect(toastTitles()).toEqual([]);
		expect(button('Save Secret').disabled).toBe(false);
	});

	it('neither asks nor saves when Cancel was clicked before the 409 arrived', async () => {
		const save = deferred<void>();
		api.storeSecret.mockReturnValueOnce(save.promise.then(() => Promise.reject(exists())));
		await saveNewPath();
		await waitFor(() => expect(api.storeSecret).toHaveBeenCalledTimes(1));
		await fireEvent.click(button('Cancel'));
		save.resolve();
		await new Promise((r) => setTimeout(r, 0));

		expect(modals()).toHaveLength(0);
		expect(api.storeSecret).toHaveBeenCalledTimes(1);
	});

	it('does not ask when another tab signed in before the 409 arrived', async () => {
		const save = deferred<void>();
		api.storeSecret.mockReturnValueOnce(save.promise.then(() => Promise.reject(exists())));
		await saveNewPath();
		await waitFor(() => expect(api.storeSecret).toHaveBeenCalledTimes(1));
		localStorage.setItem(SIGN_IN_KEY, 'sign-in-2');
		save.resolve();

		await waitFor(() => expect(toastTitles()).toEqual(['Secret Not Saved']));
		expect(modals()).toHaveLength(0);
		expect(api.storeSecret).toHaveBeenCalledTimes(1);
	});

	it('sends no replace accepted after another tab signed in', async () => {
		api.storeSecret.mockRejectedValueOnce(exists());
		await saveNewPath();
		await waitFor(() => expect(modals()).toHaveLength(1));
		localStorage.setItem(SIGN_IN_KEY, 'sign-in-2');
		modals()[0].response!(true);
		await new Promise((r) => setTimeout(r, 0));

		expect(api.storeSecret).toHaveBeenCalledTimes(1);
		expect(toastTitles()).toEqual(['Secret Not Saved']);
	});

	it("says why for another 409 (the proxy's own), and does not ask", async () => {
		api.storeSecret.mockRejectedValueOnce(
			new ApiError('A workspace switch is in progress. Reload the page and try again.', 409)
		);
		await saveNewPath();

		await waitFor(() => expect(toastTitles()).toEqual(['Error']));
		expect(toastMessages()[0]).toContain('A workspace switch is in progress');
		expect(modals()).toHaveLength(0);
		expect(api.storeSecret).toHaveBeenCalledTimes(1);
	});

	it('still asks first for a path the list shows, and replaces without the option (older backend fallback)', async () => {
		open();
		await waitFor(() => expect(container.textContent).toContain('mqtt/broker'));
		await fillForm('mqtt/broker', 'made-up');
		await fireEvent.click(button('Save Secret'));
		await waitFor(() => expect(modals()).toHaveLength(1));
		expect(api.storeSecret).not.toHaveBeenCalled();

		modals()[0].response!(true);
		await waitFor(() => expect(toastTitles()).toEqual(['Secret Stored']));
		expect(api.storeSecret.mock.calls).toEqual([['mqtt/broker', 'made-up', TAB_SIGN_IN_ID]]);
	});
});
