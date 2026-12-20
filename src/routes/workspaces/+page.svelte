<script context="module" lang="ts">
	import { writable } from 'svelte/store';
	// Shared by every Workspaces page of the tab, so a page opened again while a delete runs
	// knows of it (F17.4): the workspace being deleted ('' when none; one delete at a time), and
	// the deletes answered so far (the last one's workspace and sign-in). A list read before a
	// delete was answered is out of date.
	const deletingWorkspace = writable('');
	const deletesAnswered = writable({ count: 0, name: '', login: -1 });
</script>

<script lang="ts">
	import type { Workspace } from '$lib/types';
	import type { ModalSettings } from '@skeletonlabs/skeleton';
	import { getModalStore } from '@skeletonlabs/skeleton';
	import {
		getSessionState,
		currentScope,
		isCurrentScope,
		currentLogin,
		isCurrentLogin,
		beginWorkspaceSwitch,
		endWorkspaceSwitch,
		workspaceSwitching,
		writesSettled,
		sessionScope,
		setWorkspaceUnconfirmed
	} from '$lib/session-state';
	import {
		ApiError,
		AuthError,
		UNEXPECTED_ERROR_MESSAGE,
		failureText,
		loadFailureText,
		isStaleResponse,
		SessionRenewedError,
		SignInChangedError
	} from '$lib/errors';
	import { get } from 'svelte/store';
	import { onDestroy, onMount } from 'svelte';
	import { isWorkspaceSelected, selectedWorkspace } from '$lib/stores';
	import { deleteWorkspace, switchWorkspace, listWorkspaces } from '$apis/sindit-backend/workspace';
	import { WorkspaceExistsError } from '$apis/sindit-backend/create-only';
	import {
		WorkspaceDeleteUnsupportedError,
		isPartialDelete
	} from '$apis/sindit-backend/workspace-delete';
	import { confirmDialog } from '$lib/utils/confirm';
	import { getCurrentWorkspace } from '$lib/utils';
	import { getToastState } from '$lib/components/states/toast-state.svelte';
	import { existingWorkspace, storedWorkspaceName } from '$lib/utils/workspace-name';
	import LoadError from '$lib/components/load-error.svelte';
	import {
		clearTabWorkspace,
		fitsHeader,
		setTabWorkspace,
		tabWorkspaceUri
	} from '$lib/tab-workspace';

	const toastState = getToastState();

	let workspaces: Workspace[] = [];
	let searchQuery = '';
	let filteredWorkspaces: Workspace[] = [];
	const session = getSessionState();
	$: {
		if (searchQuery === '') {
			filteredWorkspaces = workspaces.map((workspace) => workspace);
		} else {
			filteredWorkspaces = workspaces.filter((workspace) =>
				workspace.name.toLowerCase().includes(searchQuery.toLowerCase())
			);
		}
	}

	const modalStore = getModalStore();
	const modalCreateNewDashboard: ModalSettings = {
		type: 'component',
		component: 'createNew',
		// The dialog's accessible name (Skeleton's modal is the dialog); the heading it shows
		title: 'New Workspace',
		meta: {
			name: 'workspace',
			// A name in use would open that workspace instead of creating one (FE-36)
			validate: (name: string) => {
				const existing = existingWorkspace(name, workspaces);
				return existing
					? `A workspace named "${existing.name}" already exists. Choose another name, or select it in the list.`
					: '';
			}
		},
		// The dialog stays open when nothing was created (false). Skeleton answers a close by
		// the backdrop with no name (`undefined`): nothing to create (F11.3)
		response: (data?: { name?: unknown }) =>
			typeof data?.name === 'string' && data.name ? createWorkspace(data.name) : undefined
	};

	// A switch (or a create, which switches) runs one at a time in the tab. From its start no
	// write is sent, it waits for the writes already sent, and answers to earlier requests are
	// dropped (FE-05). The data shown stays until the backend has switched. A switch changes
	// this tab's workspace and the default that new tabs start in (`POST /ws/switch`); other
	// open tabs keep theirs (X-06).
	async function selectWorkspace(workspace: Workspace) {
		// Not while a delete runs: a switch to the workspace being deleted would create it again
		if (get(workspaceSwitching) || get(deletingWorkspace)) return;
		// The tab names its workspace in each request's header: one that doesn't fit there
		// can't be the tab's (the switch is not sent)
		if (!fitsHeader(workspace.uri)) {
			toastState.add(
				'Error',
				'This workspace can not be opened in a tab: its address is too long.',
				'error'
			);
			return;
		}
		const previous = get(selectedWorkspace);
		const login = currentLogin();
		const token = beginWorkspaceSwitch();
		const scope = currentScope();
		try {
			await writesSettled();
			if (!isCurrentScope(scope)) return;
			const switched = await switchWorkspace(workspace.uri);
			// Signed out meanwhile: nothing of this switch is shown
			if (!isCurrentScope(scope)) return;
			// The tab's requests name this workspace from now on
			setTabWorkspace(
				typeof switched?.uri === 'string' && fitsHeader(switched.uri) ? switched.uri : workspace.uri
			);
			// Clear the previous workspace's data; each page loads the new workspace's data
			// when it needs it (FE-04)
			session.reset('workspace');
			selectedWorkspace.set(workspace.name);
			isWorkspaceSelected.set(true);
			setWorkspaceUnconfirmed(false);

			toastState.add('Workspace Switched', `Switched to workspace: ${workspace.name}`, 'info');
		} catch (err) {
			if (isStaleResponse(err) || !isCurrentScope(scope)) return;
			// The proxy refused it for another sign-in than the tab's, before the backend: nothing
			// switched, and the active workspace of the browser's other account says nothing (F11.1)
			if (err instanceof SignInChangedError || isAccountRefusal(err)) {
				if (isAccountRefusal(err)) refusedInScope = currentScope();
				toastState.add('Error', `Failed to switch workspace: ${failureText(err)}`, 'error');
				return;
			}
			if (err) console.error('Error switching workspace:', err);
			const active = await settleFailedSwitch(previous, scope);
			// Signed out meanwhile
			if (!isCurrentLogin(login)) return;
			if (active === workspace.name) {
				// Switched, with the answer lost
				toastState.add('Workspace Switched', `Switched to workspace: ${workspace.name}`, 'info');
			} else {
				toastState.add('Error', `Failed to switch workspace: ${failureText(err)}`, 'error');
			}
		} finally {
			endWorkspaceSwitch(token);
		}
	}

	/**
	 * The backend's 403 to a switch or create: the account is refused (a username collision,
	 * backend B8.2) and nothing was switched. Never F7.2's refusal of the tab's workspace: the
	 * switch names none in its header, so the proxy marks none of its answers (X-06).
	 */
	function isAccountRefusal(err: unknown): boolean {
		return err instanceof ApiError && err.statusCode === 403;
	}

	/**
	 * After a failed switch (or create): asks the backend for the tab's workspace (the one the
	 * tab names, still the previous one; or, for a tab without one, the default, which the
	 * switch may have changed with the answer lost) before writes are allowed again; the data
	 * shown stays only if that is still `previous`, otherwise it is cleared. Returns the active name. If it
	 * couldn't be read, none is selected and writes stay refused until the active workspace
	 * is known again (a switch, or a later lookup); switching to a workspace still works.
	 */
	async function settleFailedSwitch(previous: string, scope: number): Promise<string> {
		// Unknown until a lookup names the active workspace (this one, or a later one)
		setWorkspaceUnconfirmed(true);
		const active = await getCurrentWorkspace();
		// Signed out meanwhile (a lookup that names one only started the tab's first scope)
		if (!active.name && !isCurrentScope(scope)) return '';
		if (!active.name || active.name !== previous) session.reset('workspace');
		return active.name;
	}

	function onCreateWorkspace() {
		modalStore.trigger(modalCreateNewDashboard);
	}

	/**
	 * Creates the workspace and makes it active. False when nothing was done (the name is in
	 * use, the list or the switch failed): the dialog stays open.
	 */
	async function createWorkspace(workspaceName: string): Promise<boolean> {
		if (get(workspaceSwitching) || get(deletingWorkspace)) return false;
		// The backend switches to a workspace of that name (also one it stores the same way)
		// if there is one: checked against the latest list first, so nothing is opened
		// instead of created (FE-36)
		const checkedIn = currentScope();
		let listed: unknown;
		try {
			listed = await listWorkspaces();
		} catch (err) {
			listed = null;
			if (isStaleResponse(err) || !isCurrentScope(checkedIn)) return true;
			if (err) console.error('Error listing workspaces:', err);
		}
		if (!isCurrentScope(checkedIn)) return true;
		if (!Array.isArray(listed)) {
			toastState.add(
				'Error',
				'Failed to create workspace: the workspaces in use could not be read.',
				'error'
			);
			return false;
		}
		const existing = existingWorkspace(workspaceName, listed as Workspace[]);
		if (existing) {
			// Shown in the list, and by the dialog's check
			workspaces = listed as Workspace[];
			toastState.add(
				'Workspace Exists',
				`A workspace named "${existing.name}" already exists; none was created. Select it in the list to open it.`,
				'error'
			);
			return false;
		}
		if (get(workspaceSwitching) || get(deletingWorkspace)) return false;
		const previous = get(selectedWorkspace);
		const login = currentLogin();
		const token = beginWorkspaceSwitch();
		let scope = currentScope();
		try {
			await writesSettled();
			if (!isCurrentScope(scope)) return true;
			// Create-only (F13.2, backend B8.2): a name in use answers 409 instead of opening it,
			// also one another tab created since the list check. A backend before B8.2 ignores the
			// option: the list check above is all there is
			const created = await switchWorkspace(workspaceName, { createOnly: true });
			if (!isCurrentScope(scope)) return true;
			// The backend is in the new workspace now: clear the previous one's data
			session.reset('workspace');
			const createdName = typeof created?.name === 'string' ? created.name : '';
			const createdUri = typeof created?.uri === 'string' ? created.uri : '';
			if (createdName && fitsHeader(createdUri)) {
				// The backend's answer names the workspace it made active. Said as active, not
				// created: another tab may have created it since the check (the switch creates
				// or opens)
				setTabWorkspace(createdUri);
				selectedWorkspace.set(createdName);
				isWorkspaceSelected.set(true);
				setWorkspaceUnconfirmed(false);
				scope = currentScope();
				await getWorkspaces();
				if (!isCurrentScope(scope)) return true;
				toastState.add('Workspace Active', `Workspace "${createdName}" is now active.`, 'info');
				return true;
			}
			// No name or URI in the answer: select none until the backend has said which one is
			// active. The switch made it the default, which a lookup without a tab workspace reads
			clearTabWorkspace();
			selectedWorkspace.set('');
			isWorkspaceSelected.set(false);
			// Writes wait until a lookup names the active workspace (this one, or a later one,
			// e.g. from the page opened again meanwhile)
			setWorkspaceUnconfirmed(true);
			scope = currentScope();
			const activeWorkspace = await getCurrentWorkspace();
			// Signed out meanwhile (a lookup that names one starts the tab's first scope)
			if (!activeWorkspace.name && !isCurrentScope(scope)) return true;
			scope = currentScope();
			await getWorkspaces();
			if (!isCurrentScope(scope)) return true;
			if (!activeWorkspace.name) {
				// Which workspace is active is unknown: writes stay refused until it is known
				toastState.add(
					'Error',
					'The workspace was switched to, but the active workspace could not be read. Reload the page.',
					'error'
				);
				return true;
			}
			toastState.add(
				'Workspace Active',
				`Workspace "${activeWorkspace.name}" is now active.`,
				'info'
			);
			return true;
		} catch (err) {
			if (isStaleResponse(err) || !isCurrentScope(scope)) return true;
			// Refused by the proxy before the backend, as for a switch (F11.1)
			if (err instanceof SignInChangedError) {
				toastState.add('Error', `Failed to create workspace: ${failureText(err)}`, 'error');
				return false;
			}
			// The account has a workspace of that name (F13.2): nothing was created or switched,
			// the tab keeps its workspace. The list is read again once the switch has ended, so it
			// can be selected there
			if (err instanceof WorkspaceExistsError) {
				refusedInScope = currentScope();
				toastState.add(
					'Workspace Exists',
					`A workspace named "${storedWorkspaceName(workspaceName)}" already exists; none was created. Select it in the list to open it.`,
					'error'
				);
				return false;
			}
			// The backend refused the account (F13.2): nothing was created or switched
			if (isAccountRefusal(err)) {
				refusedInScope = currentScope();
				toastState.add('Error', `Failed to create workspace: ${failureText(err)}`, 'error');
				return false;
			}
			if (err) console.error('Error creating workspace:', err);
			const active = await settleFailedSwitch(previous, scope);
			if (!isCurrentLogin(login)) return true;
			if (active && active === storedWorkspaceName(workspaceName)) {
				// The answer was lost, but the backend says the workspace asked for is active
				// (it may have existed before): report only that
				const listedIn = currentScope();
				await getWorkspaces();
				if (!isCurrentScope(listedIn)) return true;
				toastState.add('Workspace Active', `Workspace "${active}" is now active.`, 'info');
				return true;
			}
			toastState.add('Error', `Failed to create workspace: ${failureText(err)}`, 'error');
			return false;
		} finally {
			endWorkspaceSwitch(token);
		}
	}

	// The workspace every account keeps: the backend never deletes it (409, backend B10.1)
	const DEFAULT_WORKSPACE = 'DefaultWorkspace';
	// The workspace being deleted ('' when none), also by this page before it was opened again
	$: deleting = $deletingWorkspace;
	let destroyed = false;
	onDestroy(() => (destroyed = true));

	// A delete answered (here, or in this page before it was opened again): the list is read again
	// (the workspace leaves the list at once, also when reading it again fails)
	let seenDeletes = get(deletesAnswered).count;
	onDestroy(
		deletesAnswered.subscribe(({ count, name, login }) => {
			if (count === seenDeletes) return;
			seenDeletes = count;
			if (!isCurrentLogin(pageLogin) || login !== pageLogin) return;
			workspaces = workspaces.filter((w) => w.name !== name);
			if (listScope !== null) getWorkspaces();
		})
	);

	/** A delete answered 200 (sent in sign-in `login`): every page of the tab drops it. */
	function deleted(workspace: Workspace, login: number) {
		deletesAnswered.update(({ count }) => ({ count: count + 1, name: workspace.name, login }));
	}

	// Deleting a workspace (F17.4, backend B10.1): asks first, naming the workspace and what goes
	function confirmDelete(workspace: Workspace) {
		const scope = currentScope();
		modalStore.trigger(
			confirmDialog(
				'Delete workspace?',
				`Delete the workspace "${workspace.name}"? Its connections, AI models and dataspaces stop, its dataspace offers are withdrawn (contract agreements are kept) and its data is removed. Vault secrets are kept. This can't be undone.`,
				'Delete',
				() => {
					// Not after a sign-out, a switch or leaving the page, nor while a delete runs
					if (
						destroyed ||
						!isCurrentScope(scope) ||
						get(deletingWorkspace) ||
						get(workspaceSwitching)
					)
						return;
					const own =
						workspace.name === get(selectedWorkspace) || workspace.uri === tabWorkspaceUri();
					if (own) deleteOwnWorkspace(workspace);
					else deleteOtherWorkspace(workspace);
				}
			)
		);
	}

	/** Says why a delete failed; the list stays as it is. */
	function deleteFailed(workspace: Workspace, err: unknown) {
		if (err instanceof WorkspaceDeleteUnsupportedError) {
			toastState.add('Not Supported', err.message, 'warning');
			return;
		}
		if (err) console.error('Error deleting workspace:', err);
		// The backend could not reach the graph: the workspace stays listed with its connections
		// stopped. Not for other 503/504s (the proxy's own: not sent, or the outcome unknown)
		const again = isPartialDelete(err)
			? ' Its connections are stopped; delete it again to finish.'
			: '';
		toastState.add(
			'Error',
			`Failed to delete workspace "${workspace.name}": ${failureText(err)}${again}`,
			'error'
		);
	}

	/** Deletes a workspace that isn't the tab's: an ordinary write, the tab keeps its workspace. */
	async function deleteOtherWorkspace(workspace: Workspace) {
		const scope = currentScope();
		const login = currentLogin();
		deletingWorkspace.set(workspace.name);
		try {
			await deleteWorkspace(workspace.name);
			if (!isCurrentScope(scope)) return;
			deleted(workspace, login);
			toastState.add(
				'Workspace Deleted',
				`Workspace "${workspace.name}" has been deleted.`,
				'info'
			);
		} catch (err) {
			if (isStaleResponse(err) || err instanceof AuthError || !isCurrentScope(scope)) return;
			deleteFailed(workspace, err);
		} finally {
			deletingWorkspace.set('');
		}
	}

	/**
	 * Deletes the tab's own workspace the way a switch runs (no write is sent meanwhile, it waits
	 * for those sent before), and then moves the tab to the workspace the backend answers as the
	 * account's current one, clearing the deleted one's data.
	 */
	async function deleteOwnWorkspace(workspace: Workspace) {
		const previous = get(selectedWorkspace);
		const login = currentLogin();
		const token = beginWorkspaceSwitch();
		let scope = currentScope();
		deletingWorkspace.set(workspace.name);
		try {
			await writesSettled();
			if (!isCurrentScope(scope)) return;
			const current = await deleteWorkspace(workspace.name, { duringSwitch: true });
			if (!isCurrentScope(scope)) return;
			workspaces = workspaces.filter((w) => w.name !== workspace.name);
			session.reset('workspace');
			const name = typeof current?.name === 'string' ? current.name : '';
			const uri = typeof current?.uri === 'string' ? current.uri : '';
			if (name && fitsHeader(uri)) {
				setTabWorkspace(uri);
				selectedWorkspace.set(name);
				isWorkspaceSelected.set(true);
				setWorkspaceUnconfirmed(false);
			} else {
				// No workspace in the answer: none is selected, and writes wait, until a lookup names
				// the account's current one
				clearTabWorkspace();
				selectedWorkspace.set('');
				isWorkspaceSelected.set(false);
				setWorkspaceUnconfirmed(true);
				scope = currentScope();
				const active = await getCurrentWorkspace();
				if (!active.name && !isCurrentScope(scope)) return;
			}
			// Read again with the tab's new workspace
			deleted(workspace, login);
			const now = get(selectedWorkspace);
			toastState.add(
				'Workspace Deleted',
				`Workspace "${workspace.name}" has been deleted.${now ? ` This tab now uses "${now}".` : ''}`,
				'info'
			);
		} catch (err) {
			if (isStaleResponse(err) || err instanceof AuthError || !isCurrentScope(scope)) return;
			// The backend answered that nothing changed, or the request was not sent: the tab keeps
			// its workspace, its data and the list shown
			const unchanged =
				err instanceof SignInChangedError ||
				err instanceof SessionRenewedError ||
				err instanceof WorkspaceDeleteUnsupportedError ||
				(err instanceof ApiError &&
					(err.statusCode === 403 || err.statusCode === 404 || err.statusCode === 409));
			if (unchanged) {
				keepListInScope = currentScope();
				deleteFailed(workspace, err);
				return;
			}
			// Maybe deleted, or partly (503/504): asks which workspace the tab has now (a deleted
			// one is refused, and the tab falls back to the default)
			const active = await settleFailedSwitch(previous, scope);
			if (!isCurrentLogin(login)) return;
			// Partly deleted: what was shown of it may be gone
			if (active === previous && isPartialDelete(err)) {
				session.reset('workspace');
			}
			deleteFailed(workspace, err);
		} finally {
			endWorkspaceSwitch(token);
			deletingWorkspace.set('');
		}
	}

	// The session scope the list shown was loaded in (null: not loaded yet), and the sign-in
	// the page opened in
	let listScope: number | null = null;
	const pageLogin = currentLogin();
	// A switch that settled while the page was open (also one started before it opened)
	// dropped the list's answer: load it again for the new scope, whatever the outcome, so
	// the user can choose a workspace (not after a sign-out)
	$: if (listScope !== null && listScope !== $sessionScope && !$workspaceSwitching) {
		if (isCurrentLogin(pageLogin)) reloadAfterSwitch();
	}

	// The scope of a switch or create the backend refused (a 409 or 403, F13.2): nothing
	// switched, so which workspace is active is what it was before; only the list is read again
	let refusedInScope: number | null = null;
	// The scope of a delete of the tab's own workspace that changed nothing (F17.4): the list
	// shown stays as it is
	let keepListInScope: number | null = null;

	async function reloadAfterSwitch() {
		const scope = currentScope();
		if (keepListInScope === scope && listLoaded) {
			keepListInScope = null;
			listScope = scope;
			return;
		}
		keepListInScope = null;
		const refused = refusedInScope === scope;
		refusedInScope = null;
		await getWorkspaces();
		// Signed out meanwhile (e.g. the list got a 401): send nothing more
		if (!isCurrentScope(scope)) return;
		// None selected (the outcome of a switch was unknown): ask again which one is active
		if (!refused && !get(selectedWorkspace)) await getCurrentWorkspace();
	}

	// Whether a load of the list succeeded (until then the empty state isn't shown), and
	// whether the last one failed: said instead of the empty state, the list loaded before
	// stays (FE-26)
	let listLoaded = false;
	let loadFailed = false;
	// Why the last load failed (F9.1)
	let loadReason = '';
	let loading = false;
	let loadRuns = 0;

	async function getWorkspaces(): Promise<void> {
		const run = ++loadRuns;
		const scope = currentScope();
		const deletes = get(deletesAnswered).count;
		listScope = scope;
		loading = true;
		try {
			const workspaceList = await listWorkspaces();
			// Signed out or switched meanwhile: the list belongs to the earlier session
			if (!isCurrentScope(scope)) return;
			// Read before a delete was answered: a later read has the list (F17.4)
			if (get(deletesAnswered).count !== deletes) return;

			// Backend returns array of workspace objects with name, uri, and is_default
			if (Array.isArray(workspaceList)) {
				workspaces = workspaceList;
				listLoaded = true;
				if (run === loadRuns) loadFailed = false;
			} else {
				console.error('Unexpected workspace response format:', workspaceList);
				if (run === loadRuns) {
					loadFailed = true;
					loadReason = UNEXPECTED_ERROR_MESSAGE;
				}
			}
		} catch (err) {
			if (isStaleResponse(err) || !isCurrentScope(scope)) return;
			if (run === loadRuns) {
				loadFailed = true;
				loadReason = loadFailureText(err);
			}
			if (err) console.error('Error listing workspaces:', err);
			toastState.add('Error', `Failed to load workspaces: ${loadFailureText(err)}`, 'error');
			return;
		} finally {
			if (run === loadRuns) loading = false;
		}
	}

	onMount(async () => {
		const scope = currentScope();
		await getWorkspaces();
		// Signed out (e.g. the list got a 401) or a switch began meanwhile: send nothing more
		if (!isCurrentScope(scope)) return;
		try {
			await getCurrentWorkspace();
		} catch (err) {
			// Ended sign-in, or this request's 401 signed the user out (the layout says so) (FE-47)
			if (isStaleResponse(err) || err instanceof AuthError || !isCurrentScope(scope)) return;
			if (err) console.error('Error getting current workspace:', err);
			toastState.add('Error', 'Failed to get current workspace.', 'error');
		}
	});
</script>

<svelte:head><title>Workspaces – SINDIT</title></svelte:head>

<div class="min-h-screen bg-slate-50 dark:bg-slate-900">
	<div class="container mx-auto px-6 py-12">
		<!-- Header Section -->
		<div class="text-center mb-12">
			<h1
				class="text-3xl font-bold bg-gradient-to-r from-violet-600 via-purple-600 to-fuchsia-600 bg-clip-text text-transparent mb-4"
			>
				Workspaces
			</h1>
		</div>

		<!-- Search and Actions Bar -->
		<div class="max-w-4xl mx-auto mb-8">
			<div
				class="bg-white dark:bg-slate-800 rounded-2xl shadow-lg border border-slate-200 dark:border-slate-700 p-6"
			>
				<div class="flex flex-col sm:flex-row gap-4 items-center">
					<!-- Search Input -->
					<div class="relative flex-1 w-full">
						<div class="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
							<svg
								class="w-5 h-5 text-slate-400"
								fill="none"
								stroke="currentColor"
								viewBox="0 0 24 24"
							>
								<path
									stroke-linecap="round"
									stroke-linejoin="round"
									stroke-width="2"
									d="m21 21-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"
								></path>
							</svg>
						</div>
						<input
							type="text"
							id="workspace-search"
							name="workspace-search"
							bind:value={searchQuery}
							placeholder="Search workspaces..."
							class="w-full pl-10 pr-4 py-3 bg-slate-50 dark:bg-slate-700 border border-slate-200 dark:border-slate-600 rounded-xl text-slate-900 dark:text-slate-100 placeholder-slate-500 dark:placeholder-slate-300 focus:outline-none focus:ring-2 focus:ring-violet-500 focus:border-transparent transition-all duration-200"
						/>
					</div>

					<!-- Action Buttons -->
					<div class="flex gap-3 w-full sm:w-auto">
						<button
							class="flex items-center gap-2 px-6 py-3 bg-gradient-to-r from-violet-600 to-purple-600 hover:from-violet-700 hover:to-purple-700 text-white font-medium rounded-xl transition-all duration-200 shadow-lg hover:shadow-xl transform hover:-translate-y-0.5 flex-1 sm:flex-none justify-center"
							disabled={$workspaceSwitching || deleting !== ''}
							on:click={onCreateWorkspace}
						>
							<svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
								<path
									stroke-linecap="round"
									stroke-linejoin="round"
									stroke-width="2"
									d="M12 4v16m8-8H4"
								></path>
							</svg>
							Create Workspace
						</button>
					</div>
				</div>
			</div>
		</div>

		<!-- Workspaces Grid -->
		<div class="max-w-6xl mx-auto">
			{#if loadFailed}
				<div class="mb-6">
					<LoadError
						message="The workspaces could not be loaded."
						reason={loadReason}
						retry={getWorkspaces}
						retrying={loading}
					/>
				</div>
			{/if}
			{#if filteredWorkspaces.length === 0 && !loadFailed && !listLoaded}
				<p class="text-center py-16 text-slate-500 dark:text-slate-400">Loading workspaces...</p>
			{:else if filteredWorkspaces.length === 0 && !loadFailed}
				<div class="text-center py-16">
					<div
						class="bg-white dark:bg-slate-800 rounded-2xl shadow-lg border border-slate-200 dark:border-slate-700 p-12 max-w-md mx-auto"
					>
						<div
							class="w-16 h-16 bg-slate-100 dark:bg-slate-700 rounded-full flex items-center justify-center mx-auto mb-4"
						>
							<svg
								class="w-8 h-8 text-slate-400"
								fill="none"
								stroke="currentColor"
								viewBox="0 0 24 24"
							>
								<path
									stroke-linecap="round"
									stroke-linejoin="round"
									stroke-width="2"
									d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2H5a2 2 0 00-2-2z"
								></path>
								<path
									stroke-linecap="round"
									stroke-linejoin="round"
									stroke-width="2"
									d="M8 5a2 2 0 012-2h4a2 2 0 012 2v2H8V5z"
								></path>
							</svg>
						</div>
						<h3 class="text-xl font-semibold text-slate-700 dark:text-slate-300 mb-2">
							{searchQuery ? 'No matching workspaces' : 'No workspaces yet'}
						</h3>
						<p class="text-slate-500 dark:text-slate-400 mb-6">
							{searchQuery
								? 'Try adjusting your search terms.'
								: 'Create your first workspace to get started.'}
						</p>
						{#if !searchQuery}
							<button
								class="px-6 py-3 bg-gradient-to-r from-violet-600 to-purple-600 hover:from-violet-700 hover:to-purple-700 text-white font-medium rounded-xl transition-all duration-200 shadow-lg hover:shadow-xl transform hover:-translate-y-0.5"
								disabled={$workspaceSwitching || deleting !== ''}
								on:click={onCreateWorkspace}
							>
								Create Your First Workspace
							</button>
						{/if}
					</div>
				</div>
			{:else if filteredWorkspaces.length > 0}
				<div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
					{#each filteredWorkspaces as workspace}
						<div class="group relative">
							<div
								class="w-full bg-white dark:bg-slate-800 rounded-2xl shadow-lg border border-slate-200 dark:border-slate-700 p-6 transition-all duration-300 hover:shadow-xl hover:-translate-y-1 transform
                  {workspace.name === $selectedWorkspace
									? 'ring-2 ring-violet-500 bg-violet-50 dark:bg-violet-900/20'
									: 'hover:border-violet-300 dark:hover:border-violet-600'}"
								id={'workspace-' + workspace.name}
								title={workspace.uri}
							>
								<!-- Workspace Name -->
								<h3
									class="text-lg font-semibold text-slate-900 dark:text-slate-100 mb-2 text-center break-words"
								>
									{workspace.name}
								</h3>

								<!-- Status Badge -->
								{#if workspace.name === $selectedWorkspace}
									<div
										class="inline-flex items-center gap-1 px-3 py-1 bg-green-100 dark:bg-green-900/30 text-green-700 dark:text-green-300 text-sm font-medium rounded-full"
									>
										<div class="w-2 h-2 bg-green-500 rounded-full"></div>
										Active
									</div>
								{:else}
									<div
										class="inline-flex items-center gap-1 px-3 py-1 bg-slate-100 dark:bg-slate-700 text-slate-600 dark:text-slate-300 text-sm font-medium rounded-full"
									>
										<div class="w-2 h-2 bg-slate-400 rounded-full"></div>
										Available
									</div>
								{/if}

								<!-- Switch Button (shown on hover) -->
								{#if workspace.name !== $selectedWorkspace}
									<button
										disabled={$workspaceSwitching || deleting !== ''}
										class="absolute inset-x-0 bottom-0 w-full py-3 bg-gradient-to-r from-violet-600 to-purple-600 hover:from-violet-700 hover:to-purple-700 text-white font-medium rounded-b-2xl transition-all duration-200 opacity-0 group-hover:opacity-100 transform translate-y-full group-hover:translate-y-0"
										on:click={() => selectWorkspace(workspace)}
									>
										Switch to this workspace
									</button>
								{/if}
							</div>
							<!-- Delete (F17.4): outside the card, so the card's first button stays its switch -->
							{#if workspace.name !== DEFAULT_WORKSPACE}
								<button
									type="button"
									class="absolute top-3 right-3 p-2 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-900/30 disabled:opacity-50 disabled:cursor-not-allowed transition-colors duration-200"
									aria-label={`Delete workspace ${workspace.name}`}
									title="Delete workspace"
									data-delete-workspace={workspace.name}
									disabled={$workspaceSwitching || deleting !== ''}
									on:click={() => confirmDelete(workspace)}
								>
									<svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
										<path
											stroke-linecap="round"
											stroke-linejoin="round"
											stroke-width="2"
											d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"
										></path>
									</svg>
								</button>
							{/if}
						</div>
					{/each}
				</div>
			{/if}
		</div>
	</div>
</div>
