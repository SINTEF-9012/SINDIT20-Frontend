<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { deleteSecret, listSecretPaths, storeSecret } from '$apis/sindit-backend/vault';
	import { SecretExistsError } from '$apis/sindit-backend/create-only';
	import { getToastState } from '$lib/components/states/toast-state.svelte';
	import LoadError from '$lib/components/load-error.svelte';
	import { getModalStore } from '@skeletonlabs/skeleton';
	import { confirmDialog } from '$lib/utils/confirm';
	import { secretPathProblem } from '$lib/utils/vault-path';
	import { getAuthState } from '$lib/components/states/auth.svelte';
	import { storedPinsSignIn } from '$lib/utils/canvas-pins';
	import { currentScope, isCurrentScope } from '$lib/session-state';
	import {
		ApiError,
		AuthError,
		failureText,
		loadFailureText,
		isStaleResponse,
		SIGN_IN_CHANGED_MESSAGE,
		SignInChangedError
	} from '$lib/errors';
	import {
		KeyIcon,
		PlusIcon,
		RefreshCwIcon,
		EyeIcon,
		EyeOffIcon,
		Trash2Icon
	} from 'svelte-feather-icons';

	const toastState = getToastState();
	const modalStore = getModalStore();
	const authState = getAuthState();

	let secretPaths: string[] = [];
	let loading = false;
	let searchQuery = '';

	// Add secret form
	let showAddForm = false;
	let newPath = '';
	let newValue = '';
	let showValue = false;
	let submitting = false;

	$: filteredPaths = searchQuery
		? secretPaths.filter((p) => p.toLowerCase().includes(searchQuery.toLowerCase()))
		: secretPaths;

	// The last load failed: said instead of the empty state, the list loaded before stays (FE-26)
	let loadFailed = false;
	// Why the last load failed (F9.1)
	let loadReason = '';
	let loadRuns = 0;

	async function loadPaths() {
		const run = ++loadRuns;
		const scope = currentScope();
		// A newer load runs, the page is gone or the sign-in ended meanwhile (F9.1)
		const current = () => run === loadRuns && isCurrentScope(scope);
		loading = true;
		try {
			const result = await listSecretPaths();
			if (!current()) return;
			secretPaths = result.secret_paths ?? [];
			loadFailed = false;
		} catch (err) {
			// A newer load runs, the page is gone, the sign-in ended meanwhile (also while the
			// failure's reason was read) or this request's 401 signed the user out (the layout says
			// so): nothing to report here (FE-47)
			if (!current() || isStaleResponse(err) || err instanceof AuthError) return;
			loadFailed = true;
			loadReason = loadFailureText(err);
			toastState.add('Error', `Failed to load vault secrets: ${loadReason}`, 'error');
		} finally {
			if (run === loadRuns) loading = false;
		}
	}

	onMount(loadPaths);

	// The path is trimmed, the value never: spaces can be part of a secret (FE-32). A path that
	// is already stored is replaced only after the user confirmed it (FE-33). A path the list
	// shows as free is saved create-only (F13.1): the backend keeps a secret stored there since
	// (409) and the user is asked as for a listed one. The list check stays for a backend before
	// B8.1, which ignores the option.
	// Save attempts are numbered: Cancel and leaving the page end the running one, so a lookup
	// that answers later neither writes nor asks.
	let storeRuns = 0;
	// The page is gone: a delete confirmed afterwards is not sent
	let destroyed = false;
	onDestroy(() => {
		storeRuns++;
		loadRuns++;
		destroyed = true;
	});
	// A write (a save or a delete) was sent and hasn't settled: no other write until it has
	// (Cancel doesn't end it), so a save and a delete of one path never overlap (F9.4)
	let writing = false;

	/** Whether a write still runs; says so, for a write the user asked for that can't start. */
	function writeRunning(): boolean {
		if (!writing) return false;
		toastState.add(
			'Vault Busy',
			'Another change to the vault is still running. Try again when it has finished.',
			'warning'
		);
		return true;
	}

	/** Says that a write was not sent because the browser's sign-in is not this tab's. */
	function signInRefused(title: string) {
		toastState.add(title, SIGN_IN_CHANGED_MESSAGE, 'warning');
	}

	/**
	 * Takes the tab's sign-in when the user starts a write (a save or a delete); the returned check
	 * tells, right before the write is sent, whether the browser's sign-in is still that one, and
	 * says so under `refusedTitle` if not. Another tab's sign-in replaces the cookies the proxy
	 * sends, so the write would reach another account's vault. Without a marker (browser storage
	 * not writable) a change can't be told, so nothing is sent (F9.4, F10.2). The proxy checks the
	 * write's sign-in id as well (F10.2b); a tab that has none (restored from a profile stored
	 * before sign-in ids) sends nothing and asks to sign in again.
	 */
	function signInCheck(refusedTitle: string): () => boolean {
		const signIn = authState.pinsSignIn;
		const signInId = authState.signInId;
		return () => {
			if (signInId === null) {
				toastState.add(
					refusedTitle,
					"This tab's sign-in could not be confirmed. Sign out and sign in again to change the vault.",
					'warning'
				);
				return false;
			}
			if (
				signIn !== null &&
				authState.pinsSignIn === signIn &&
				storedPinsSignIn() === signIn &&
				authState.signInId === signInId
			)
				return true;
			signInRefused(refusedTitle);
			return false;
		};
	}

	async function handleStore() {
		const path = newPath.trim();
		const value = newValue;
		if (!path || !value || writing) return;
		// A path the backend's rules refuse is not sent, nor looked up; the input stays as typed
		// (F11.6)
		const problem = secretPathProblem(path);
		if (problem) {
			toastState.add('Secret Not Saved', `${problem}.`, 'warning');
			return;
		}
		const sameSignIn = signInCheck('Secret Not Saved');
		// Another tab signed in already: no lookup in that account's vault either
		if (!sameSignIn()) return;
		const run = ++storeRuns;
		const scope = currentScope();
		// Still the user's current save, in the session it was started in (not after a sign-out)
		const current = () => run === storeRuns && isCurrentScope(scope);
		submitting = true;
		// Whether the path is stored; undefined when the list can't be read
		let exists: boolean | undefined;
		try {
			// A fresh list: the one on the page may be older than a save from another tab
			const paths = (await listSecretPaths()).secret_paths;
			// Only a list of path strings tells that the path is free
			const valid = Array.isArray(paths) && paths.every((p) => typeof p === 'string');
			exists = valid ? paths.includes(path) : undefined;
		} catch (err) {
			if (isStaleResponse(err) || err instanceof AuthError || !current()) {
				if (run === storeRuns) submitting = false;
				return;
			}
			// The proxy refused the lookup: the browser's sign-in is another tab's (F11.1)
			if (err instanceof SignInChangedError) {
				submitting = false;
				return signInRefused('Secret Not Saved');
			}
			exists = undefined;
		}
		if (!current()) {
			if (run === storeRuns) submitting = false;
			return;
		}
		// Another tab signed in during the check: neither ask nor save
		if (!sameSignIn()) {
			submitting = false;
			return;
		}
		if (exists === false) {
			// A delete was confirmed during the check
			if (writeRunning()) {
				submitting = false;
				return;
			}
			// Saved create-only; a secret stored there since the list was read (another tab or
			// client) is kept, and the user is asked as for a listed path (F13.1). Not after
			// Cancel, leaving the page, a sign-out or another tab's sign-in meanwhile.
			const kept = await saveSecret(path, value, run, true);
			if (!kept || !current() || !sameSignIn()) return;
			exists = true;
		}
		submitting = false;
		// Replacing loses the stored value, so ask also when it can't be told
		modalStore.trigger(
			confirmDialog(
				'Replace secret?',
				exists
					? `A secret is already stored at "${path}". Saving replaces its value.`
					: `Could not check whether a secret is stored at "${path}". If one is, saving replaces its value.`,
				'Save',
				() => {
					if (current() && sameSignIn() && !writeRunning()) saveSecret(path, value, run);
				}
			)
		);
	}

	/**
	 * Saves the secret; `createOnly` keeps one stored at the path (F13.1). Resolves true when the
	 * backend kept such a secret (nothing saved, nothing said yet), else false.
	 */
	async function saveSecret(
		path: string,
		value: string,
		run: number,
		createOnly = false
	): Promise<boolean> {
		writing = true;
		submitting = true;
		const scope = currentScope();
		try {
			const signIn = authState.signInId;
			// A replace is sent as before B8.1, without the option
			if (createOnly) await storeSecret(path, value, signIn, { createOnly: true });
			else await storeSecret(path, value, signIn);
			// Signed out or switched meanwhile: nothing more to show
			if (!isCurrentScope(scope)) return false;
			toastState.add('Secret Stored', `Secret at "${path}" has been saved.`, 'info');
			// Reset the form, masked again for the next secret (FE-49), unless it was cancelled
			// (and maybe reopened) meanwhile; then refresh the list
			if (run === storeRuns) {
				newPath = '';
				newValue = '';
				showValue = false;
				showAddForm = false;
			}
			await loadPaths();
		} catch (err) {
			// A failure of an earlier sign-in or workspace (its body may be read after a sign-out)
			if (isStaleResponse(err) || err instanceof AuthError || !isCurrentScope(scope)) return false;
			// The proxy refused it: the browser's sign-in is another tab's (F10.2b)
			if (err instanceof SignInChangedError) {
				signInRefused('Secret Not Saved');
				return false;
			}
			// Create-only and a secret is stored there: kept, the caller asks (F13.1)
			if (createOnly && err instanceof SecretExistsError) return true;
			toastState.add('Error', `Failed to store secret: ${failureText(err)}`, 'error');
		} finally {
			writing = false;
			submitting = false;
		}
		return false;
	}

	// The backend deletes a secret even while connections, AI deployments or dataspaces use it;
	// they stop working on their next restart (F9.4, backend B6.13), so the dialog says so.
	function confirmDelete(path: string) {
		const scope = currentScope();
		// The browser's sign-in when the dialog opened
		const sameSignIn = signInCheck('Secret Not Deleted');
		modalStore.trigger(
			confirmDialog(
				'Delete secret?',
				`Delete the secret at "${path}"? Connections, AI deployments or dataspaces that use it stop working on their next restart (they show as not connected) until a secret is stored at this path again.`,
				'Delete',
				() => {
					// Not after a sign-out, a switch, another tab's sign-in or leaving the page, nor
					// while another write runs
					if (destroyed || !isCurrentScope(scope)) return;
					if (sameSignIn() && !writeRunning()) removeSecret(path);
				}
			)
		);
	}

	async function removeSecret(path: string) {
		const scope = currentScope();
		writing = true;
		try {
			await deleteSecret(path, authState.signInId);
			if (!isCurrentScope(scope)) return;
			toastState.add('Secret Deleted', `Secret at "${path}" has been deleted.`, 'info');
			// No list to read again once the page is gone
			if (!destroyed) await loadPaths();
		} catch (err) {
			// A failure of an earlier sign-in or workspace (its body may be read after a sign-out)
			if (isStaleResponse(err) || err instanceof AuthError || !isCurrentScope(scope)) return;
			if (err instanceof SignInChangedError) return signInRefused('Secret Not Deleted');
			if (err instanceof ApiError && err.statusCode === 404) {
				// Deleted meanwhile (another tab) or never stored: the list is read again
				toastState.add('Secret Not Found', `No secret is stored at "${path}".`, 'warning');
				if (!destroyed) await loadPaths();
				return;
			}
			toastState.add('Error', `Failed to delete secret: ${failureText(err)}`, 'error');
		} finally {
			writing = false;
		}
	}

	function openAddForm() {
		showValue = false;
		showAddForm = true;
	}

	function cancelAdd() {
		storeRuns++;
		if (!writing) submitting = false;
		newPath = '';
		newValue = '';
		showValue = false;
		showAddForm = false;
	}
</script>

<svelte:head><title>Vault – SINDIT</title></svelte:head>

<div class="min-h-screen bg-slate-50 dark:bg-slate-900">
	<div class="container mx-auto px-6 py-12">
		<!-- Header -->
		<div class="text-center mb-12">
			<h1
				class="text-3xl font-bold bg-gradient-to-r from-amber-600 via-orange-600 to-red-600 bg-clip-text text-transparent mb-4"
			>
				Vault
			</h1>
			<p class="text-slate-500 dark:text-slate-400 max-w-xl mx-auto">
				Manage secrets stored in the SINDIT vault.
			</p>
		</div>

		<!-- Search and Actions Bar -->
		<div class="max-w-3xl mx-auto mb-8">
			<div
				class="bg-white dark:bg-slate-800 rounded-2xl shadow-lg border border-slate-200 dark:border-slate-700 p-6"
			>
				<div class="flex flex-col sm:flex-row gap-4 items-center">
					<!-- Search -->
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
								/>
							</svg>
						</div>
						<input
							type="text"
							id="vault-search"
							name="vault-search"
							bind:value={searchQuery}
							placeholder="Search secret paths..."
							class="w-full pl-10 pr-4 py-3 bg-slate-50 dark:bg-slate-700 border border-slate-200 dark:border-slate-600 rounded-xl text-slate-900 dark:text-slate-100 placeholder-slate-500 dark:placeholder-slate-300 focus:outline-none focus:ring-2 focus:ring-amber-500 focus:border-transparent transition-all duration-200"
						/>
					</div>

					<!-- Actions -->
					<div class="flex gap-3 w-full sm:w-auto">
						<button
							class="flex items-center gap-2 px-6 py-3 bg-gradient-to-r from-amber-700 to-orange-700 hover:from-amber-800 hover:to-orange-800 text-white font-medium rounded-xl transition-all duration-200 shadow-lg hover:shadow-xl transform hover:-translate-y-0.5 flex-1 sm:flex-none justify-center"
							on:click={openAddForm}
						>
							<PlusIcon size="20" />
							Add Secret
						</button>
						<button
							class="flex items-center gap-2 px-4 py-3 bg-slate-100 dark:bg-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-600 font-medium rounded-xl transition-all duration-200 shadow-lg hover:shadow-xl transform hover:-translate-y-0.5"
							on:click={loadPaths}
							title="Refresh"
						>
							<RefreshCwIcon size="20" class={loading ? 'animate-spin' : ''} />
						</button>
					</div>
				</div>
			</div>
		</div>

		<!-- Add Secret Form -->
		{#if showAddForm}
			<div class="max-w-3xl mx-auto mb-8">
				<div
					class="bg-white dark:bg-slate-800 rounded-2xl shadow-lg border border-amber-200 dark:border-amber-800 p-6"
				>
					<h2 class="text-lg font-semibold text-slate-900 dark:text-slate-100 mb-4">New Secret</h2>
					<div class="space-y-4">
						<div>
							<label
								for="secret-path"
								class="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1"
							>
								Secret Path <span class="text-red-600 dark:text-red-400">*</span>
							</label>
							<input
								id="secret-path"
								name="secret-path"
								type="text"
								bind:value={newPath}
								placeholder="path/to/secret"
								aria-describedby="secret-path-hint"
								class="w-full px-4 py-2 bg-slate-50 dark:bg-slate-700 border border-slate-200 dark:border-slate-600 rounded-xl text-slate-900 dark:text-slate-100 placeholder-slate-500 dark:placeholder-slate-300 focus:outline-none focus:ring-2 focus:ring-amber-500"
							/>
							<p id="secret-path-hint" class="mt-1 text-xs text-slate-500 dark:text-slate-400">
								Segments separated by /, no leading or trailing slash (for example
								<span class="font-mono">mqtt/broker</span>).
							</p>
						</div>
						<div>
							<label
								for="secret-value"
								class="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1"
							>
								Secret Value <span class="text-red-600 dark:text-red-400">*</span>
							</label>
							<div class="relative">
								{#if showValue}
									<input
										id="secret-value"
										name="secret-value"
										type="text"
										bind:value={newValue}
										placeholder="Enter secret value"
										class="w-full px-4 py-2 pr-12 bg-slate-50 dark:bg-slate-700 border border-slate-200 dark:border-slate-600 rounded-xl text-slate-900 dark:text-slate-100 placeholder-slate-500 dark:placeholder-slate-300 focus:outline-none focus:ring-2 focus:ring-amber-500"
									/>
								{:else}
									<input
										id="secret-value"
										name="secret-value"
										type="password"
										bind:value={newValue}
										placeholder="Enter secret value"
										class="w-full px-4 py-2 pr-12 bg-slate-50 dark:bg-slate-700 border border-slate-200 dark:border-slate-600 rounded-xl text-slate-900 dark:text-slate-100 placeholder-slate-500 dark:placeholder-slate-300 focus:outline-none focus:ring-2 focus:ring-amber-500"
									/>
								{/if}
								<button
									type="button"
									class="absolute inset-y-0 right-0 pr-3 flex items-center text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
									on:click={() => (showValue = !showValue)}
									title={showValue ? 'Hide value' : 'Show value'}
								>
									{#if showValue}
										<EyeOffIcon size="18" />
									{:else}
										<EyeIcon size="18" />
									{/if}
								</button>
							</div>
						</div>
					</div>
					<div class="flex gap-3 mt-6 justify-end">
						<button
							class="px-6 py-2 text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-700 dark:hover:text-slate-200 rounded-xl transition-all duration-200 font-medium"
							on:click={cancelAdd}
						>
							Cancel
						</button>
						<button
							class="px-6 py-2 bg-gradient-to-r from-amber-700 to-orange-700 hover:from-amber-800 hover:to-orange-800 text-white font-medium rounded-xl transition-all duration-200 shadow-lg disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2"
							disabled={!newPath.trim() || !newValue || submitting || writing}
							on:click={handleStore}
						>
							{#if submitting}
								<RefreshCwIcon size="16" class="animate-spin" />
							{/if}
							Save Secret
						</button>
					</div>
				</div>
			</div>
		{/if}

		<!-- Secret Paths List -->
		<div class="max-w-3xl mx-auto">
			{#if loadFailed}
				<div class="mb-6">
					<LoadError
						message="The vault secrets could not be loaded."
						reason={loadReason}
						retry={loadPaths}
						retrying={loading}
					/>
				</div>
			{/if}
			{#if loading && secretPaths.length === 0 && !loadFailed}
				<div class="text-center py-16">
					<RefreshCwIcon size="32" class="animate-spin mx-auto text-amber-500 mb-4" />
					<p class="text-slate-500 dark:text-slate-400">Loading secrets...</p>
				</div>
			{:else if filteredPaths.length === 0 && !loadFailed}
				<div class="text-center py-16">
					<div
						class="bg-white dark:bg-slate-800 rounded-2xl shadow-lg border border-slate-200 dark:border-slate-700 p-12 max-w-md mx-auto"
					>
						<div
							class="w-16 h-16 bg-slate-100 dark:bg-slate-700 rounded-full flex items-center justify-center mx-auto mb-4"
						>
							<KeyIcon size="32" class="text-slate-400" />
						</div>
						<h3 class="text-xl font-semibold text-slate-700 dark:text-slate-300 mb-2">
							{searchQuery ? 'No matching secrets' : 'No secrets stored'}
						</h3>
						<p class="text-slate-500 dark:text-slate-400 mb-6">
							{searchQuery ? 'Try adjusting your search.' : 'Add your first secret to get started.'}
						</p>
						{#if !searchQuery}
							<button
								class="px-6 py-3 bg-gradient-to-r from-amber-700 to-orange-700 hover:from-amber-800 hover:to-orange-800 text-white font-medium rounded-xl transition-all duration-200 shadow-lg"
								on:click={openAddForm}
							>
								Add First Secret
							</button>
						{/if}
					</div>
				</div>
			{:else if filteredPaths.length > 0}
				<div
					class="bg-white dark:bg-slate-800 rounded-2xl shadow-lg border border-slate-200 dark:border-slate-700 overflow-hidden"
				>
					<div
						class="px-6 py-4 border-b border-slate-200 dark:border-slate-700 flex items-center justify-between"
					>
						<span class="text-sm font-medium text-slate-500 dark:text-slate-400">
							{filteredPaths.length} secret{filteredPaths.length !== 1 ? 's' : ''}
						</span>
					</div>
					<ul class="divide-y divide-slate-100 dark:divide-slate-700">
						{#each filteredPaths as path}
							<li
								class="flex items-center gap-4 px-6 py-4 hover:bg-slate-50 dark:hover:bg-slate-700/50 transition-colors duration-150"
							>
								<div
									class="w-8 h-8 bg-amber-100 dark:bg-amber-900/30 rounded-lg flex items-center justify-center flex-shrink-0"
								>
									<KeyIcon size="16" class="text-amber-600 dark:text-amber-400" />
								</div>
								<span class="flex-1 font-mono text-sm text-slate-800 dark:text-slate-200 break-all">
									{path}
								</span>
								<button
									class="flex items-center gap-1 px-3 py-1.5 bg-red-100 dark:bg-red-900/30 text-red-700 dark:text-red-300 hover:bg-red-200 hover:text-red-800 dark:hover:text-red-300 dark:hover:bg-red-900/50 font-medium rounded-lg transition-all duration-200 text-sm flex-shrink-0 disabled:opacity-50 disabled:cursor-not-allowed"
									on:click={() => confirmDelete(path)}
									disabled={writing}
									title="Delete this secret"
									aria-label={`Delete the secret at ${path}`}
								>
									<Trash2Icon size="14" />
									Delete
								</button>
							</li>
						{/each}
					</ul>
				</div>
			{/if}
		</div>
	</div>
</div>
