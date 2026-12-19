<script lang="ts">
	import { onMount } from 'svelte';
	import { get } from 'svelte/store';
	import { failureText, isStaleResponse, lookupFailureText } from '$lib/errors';
	import LookupFailed from '$lib/components/lookup-failed.svelte';
	import { currentScope, isCurrentScope } from '$lib/session-state';
	import { getModalStore } from '@skeletonlabs/skeleton';
	import { getToastState } from '$lib/components/states/toast-state.svelte';
	import { getDataspacesState } from '$lib/components/states/dataspace-state.svelte';
	import { listSecretPaths } from '$apis/sindit-backend/vault';
	import type { DataspaceManagement } from '$lib/types';
	import { DATASPACE_AUTH_TYPES, isSupportedDataspaceAuthType } from '$lib/dataspace-auth';

	/** Skeleton's modal passes its settings in; this dialog takes the Cancel label from them */
	export let parent: { buttonTextCancel: string };

	let saving = false;

	const modalStore = getModalStore();
	const toastState = getToastState();
	const dataspaceState = getDataspacesState();

	let dataspace: DataspaceManagement | null = null;
	let vaultPaths: string[] = [];
	// Why the vault's paths could not be listed: a hint under the path fields (F10.1)
	let vaultPathsFailure: string | null = null;
	// A previously saved value the backend doesn't understand (e.g. "api_key"), kept
	// selectable so opening and saving the modal doesn't silently change it.
	let legacyAuthType = '';

	let form = {
		label: '',
		endpoint: '',
		dataspaceDescription: '',
		authenticationType: '',
		authenticationKeyPath: '',
		sinditApiBaseUrl: '',
		sinditWorkspaceUri: '',
		sinditCallbackKeyPath: ''
	};

	onMount(async () => {
		const ds = ($modalStore[0]?.meta?.dataspace ?? null) as DataspaceManagement | null;
		if (ds) {
			dataspace = ds;
			form.label = ds.label ?? '';
			form.endpoint = ds.endpoint ?? '';
			form.dataspaceDescription = ds.dataspaceDescription ?? '';
			const savedAuthType = (ds.authenticationType ?? '').trim();
			if (isSupportedDataspaceAuthType(savedAuthType)) {
				form.authenticationType = savedAuthType.toLowerCase();
			} else {
				legacyAuthType = savedAuthType;
				form.authenticationType = savedAuthType;
			}
			form.authenticationKeyPath = ds.authenticationKeyPath ?? '';
			form.sinditApiBaseUrl = ds.sinditApiBaseUrl ?? '';
			form.sinditWorkspaceUri = ds.sinditWorkspaceUri ?? '';
			form.sinditCallbackKeyPath = ds.sinditCallbackKeyPath ?? '';
		}

		try {
			const result = await listSecretPaths();
			vaultPaths = result.secret_paths ?? [];
		} catch (err) {
			// The paths can still be typed
			vaultPathsFailure = lookupFailureText(err);
		}
	});

	// The callback key path is required as in create: without it the connector is rebuilt
	// with no key and partners can't fetch the published data (FE-34)
	$: isFormValid =
		form.label.trim().length > 0 &&
		form.endpoint.trim().length > 0 &&
		form.sinditApiBaseUrl.trim().length > 0 &&
		form.sinditCallbackKeyPath.trim().length > 0;
	// A saved key path the vault doesn't list stays selectable, so it isn't changed unseen
	$: savedCallbackKeyPath = (dataspace?.sinditCallbackKeyPath ?? '').trim();
	$: callbackKeyPaths =
		savedCallbackKeyPath && !vaultPaths.includes(savedCallbackKeyPath)
			? [savedCallbackKeyPath, ...vaultPaths]
			: vaultPaths;

	async function handleUpdate() {
		const scope = currentScope();
		if (!isFormValid || !dataspace || saving) return;
		const settings = $modalStore[0];
		// One save at a time: a second click would save (and restart the connector) again
		saving = true;
		try {
			await dataspaceState.create(
				{
					uri: dataspace.id,
					label: form.label.trim(),
					endpoint: form.endpoint.trim(),
					dataspaceDescription: form.dataspaceDescription.trim() || undefined,
					authenticationType: form.authenticationType.trim() || undefined,
					authenticationKeyPath: form.authenticationKeyPath.trim() || undefined,
					sinditApiBaseUrl: form.sinditApiBaseUrl.trim() || undefined,
					sinditWorkspaceUri: form.sinditWorkspaceUri.trim() || undefined,
					sinditCallbackKeyPath: form.sinditCallbackKeyPath.trim() || undefined
				},
				// It saves the stored dataspace, which a create without overwrite refuses (X-01)
				true
			);
			// Signed out or switched workspace meanwhile: nothing more to show or send
			if (!isCurrentScope(scope)) return;
			toastState.add('Dataspace Updated', `"${form.label}" has been updated.`, 'info');
			// Not another dialog opened meanwhile (this one cancelled)
			if (get(modalStore)[0] === settings) modalStore.close();
		} catch (err) {
			// Signed out or switched workspace meanwhile: nothing more to show (FE-05)
			if (isStaleResponse(err) || !isCurrentScope(scope)) return;
			toastState.add('Error', `Failed to update dataspace: ${failureText(err)}`, 'error');
		} finally {
			saving = false;
		}
	}

	function handleCancel() {
		modalStore.close();
	}
</script>

{#if $modalStore[0] && dataspace}
	<div
		class="bg-white dark:bg-slate-800 rounded-2xl shadow-xl border border-slate-200 dark:border-slate-700 p-8 w-full max-w-lg mx-auto"
	>
		<h2 class="text-2xl font-bold text-slate-900 dark:text-slate-100 mb-1">Update Dataspace</h2>
		<p class="text-sm text-slate-500 dark:text-slate-400 font-mono mb-6 break-all">
			{dataspace.id}
		</p>

		<div class="space-y-4">
			<!-- Label -->
			<div>
				<label
					for="upd-ds-label"
					class="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1"
				>
					Label <span class="text-red-600 dark:text-red-400">*</span>
				</label>
				<input
					id="upd-ds-label"
					name="upd-ds-label"
					type="text"
					bind:value={form.label}
					placeholder="My Dataspace"
					class="w-full px-4 py-2 bg-slate-50 dark:bg-slate-700 border border-slate-200 dark:border-slate-600 rounded-xl text-slate-900 dark:text-slate-100 placeholder-slate-500 dark:placeholder-slate-300 focus:outline-none focus:ring-2 focus:ring-blue-500"
				/>
			</div>

			<!-- Endpoint -->
			<div>
				<label
					for="upd-ds-endpoint"
					class="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1"
				>
					Endpoint <span class="text-red-600 dark:text-red-400">*</span>
				</label>
				<input
					id="upd-ds-endpoint"
					name="upd-ds-endpoint"
					type="text"
					bind:value={form.endpoint}
					placeholder="https://dataspace.example.com"
					class="w-full px-4 py-2 bg-slate-50 dark:bg-slate-700 border border-slate-200 dark:border-slate-600 rounded-xl text-slate-900 dark:text-slate-100 placeholder-slate-500 dark:placeholder-slate-300 focus:outline-none focus:ring-2 focus:ring-blue-500"
				/>
			</div>

			<!-- Description -->
			<div>
				<label
					for="upd-ds-description"
					class="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1"
				>
					Description
				</label>
				<input
					id="upd-ds-description"
					name="upd-ds-description"
					type="text"
					bind:value={form.dataspaceDescription}
					placeholder="Optional description"
					class="w-full px-4 py-2 bg-slate-50 dark:bg-slate-700 border border-slate-200 dark:border-slate-600 rounded-xl text-slate-900 dark:text-slate-100 placeholder-slate-500 dark:placeholder-slate-300 focus:outline-none focus:ring-2 focus:ring-blue-500"
				/>
			</div>

			<!-- Authentication Type -->
			<div>
				<label
					for="upd-ds-auth-type"
					class="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1"
				>
					Authentication Type
				</label>
				<select
					id="upd-ds-auth-type"
					name="upd-ds-auth-type"
					bind:value={form.authenticationType}
					class="w-full px-4 py-2 bg-slate-50 dark:bg-slate-700 border border-slate-200 dark:border-slate-600 rounded-xl text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
				>
					{#each DATASPACE_AUTH_TYPES as authType}
						<option value={authType.value}>{authType.label}</option>
					{/each}
					{#if legacyAuthType}
						<option value={legacyAuthType}>{legacyAuthType} (unsupported – no key is sent)</option>
					{/if}
				</select>
				{#if form.authenticationType === 'tokenbased'}
					<p class="mt-1 text-xs text-slate-500 dark:text-slate-400">
						The secret at Authentication Key Path is sent as <code>X-Api-Key</code>; it must match
						<code>web.http.management.auth.key</code> on the EDC connector.
					</p>
				{:else if legacyAuthType && form.authenticationType === legacyAuthType}
					<p class="mt-1 text-xs text-amber-700 dark:text-amber-400">
						"{legacyAuthType}" isn't recognised by the backend, so no API key is sent. Choose "API
						key (X-Api-Key header)" if the EDC requires one.
					</p>
				{/if}
			</div>

			<!-- Auth Key Path -->
			<div>
				<label
					for="upd-ds-auth-key"
					class="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1"
				>
					Authentication Key Path
				</label>
				{#if vaultPaths.length > 0}
					<select
						id="upd-ds-auth-key"
						name="upd-ds-auth-key"
						bind:value={form.authenticationKeyPath}
						class="w-full px-4 py-2 bg-slate-50 dark:bg-slate-700 border border-slate-200 dark:border-slate-600 rounded-xl text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
					>
						<option value="">— none —</option>
						{#each vaultPaths as path}
							<option value={path}>{path}</option>
						{/each}
					</select>
				{:else}
					<input
						id="upd-ds-auth-key"
						name="upd-ds-auth-key"
						type="text"
						bind:value={form.authenticationKeyPath}
						placeholder="path/to/key"
						class="w-full px-4 py-2 bg-slate-50 dark:bg-slate-700 border border-slate-200 dark:border-slate-600 rounded-xl text-slate-900 dark:text-slate-100 placeholder-slate-500 dark:placeholder-slate-300 focus:outline-none focus:ring-2 focus:ring-blue-500"
						aria-describedby={vaultPathsFailure ? 'upd-ds-auth-key-lookup' : undefined}
					/>
					{#if vaultPathsFailure}
						<LookupFailed
							id="upd-ds-auth-key-lookup"
							what="Vault paths"
							reason={vaultPathsFailure}
							typed="a path"
						/>
					{/if}
				{/if}
			</div>

			<!-- SINDIT API Base URL -->
			<div>
				<label
					for="upd-ds-sindit-url"
					class="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1"
				>
					SINDIT API Base URL <span class="text-red-600 dark:text-red-400">*</span>
				</label>
				<input
					id="upd-ds-sindit-url"
					name="upd-ds-sindit-url"
					type="text"
					bind:value={form.sinditApiBaseUrl}
					placeholder="https://sindit.example.com"
					class="w-full px-4 py-2 bg-slate-50 dark:bg-slate-700 border border-slate-200 dark:border-slate-600 rounded-xl text-slate-900 dark:text-slate-100 placeholder-slate-500 dark:placeholder-slate-300 focus:outline-none focus:ring-2 focus:ring-blue-500"
				/>
			</div>

			<!-- SINDIT Workspace URI -->
			<div>
				<label
					for="upd-ds-workspace-uri"
					class="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1"
				>
					SINDIT Workspace URI
				</label>
				<input
					id="upd-ds-workspace-uri"
					name="upd-ds-workspace-uri"
					type="text"
					bind:value={form.sinditWorkspaceUri}
					placeholder="http://sindit.sintef.no/2.0#workspace"
					class="w-full px-4 py-2 bg-slate-50 dark:bg-slate-700 border border-slate-200 dark:border-slate-600 rounded-xl text-slate-900 dark:text-slate-100 placeholder-slate-500 dark:placeholder-slate-300 focus:outline-none focus:ring-2 focus:ring-blue-500"
				/>
			</div>

			<!-- Callback Key Path -->
			<div>
				<label
					for="upd-ds-callback-key"
					class="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1"
				>
					Callback Key Path <span class="text-red-600 dark:text-red-400">*</span>
				</label>
				{#if vaultPaths.length > 0}
					<select
						id="upd-ds-callback-key"
						name="upd-ds-callback-key"
						bind:value={form.sinditCallbackKeyPath}
						class="w-full px-4 py-2 bg-slate-50 dark:bg-slate-700 border border-slate-200 dark:border-slate-600 rounded-xl text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
					>
						<option value="" disabled>— select a vault path —</option>
						{#each callbackKeyPaths as path}
							<option value={path}>{path}</option>
						{/each}
					</select>
				{:else}
					<input
						id="upd-ds-callback-key"
						name="upd-ds-callback-key"
						type="text"
						bind:value={form.sinditCallbackKeyPath}
						placeholder="path/to/callback-key"
						class="w-full px-4 py-2 bg-slate-50 dark:bg-slate-700 border border-slate-200 dark:border-slate-600 rounded-xl text-slate-900 dark:text-slate-100 placeholder-slate-500 dark:placeholder-slate-300 focus:outline-none focus:ring-2 focus:ring-blue-500"
						aria-describedby={vaultPathsFailure ? 'upd-ds-callback-key-lookup' : undefined}
					/>
					{#if vaultPathsFailure}
						<LookupFailed
							id="upd-ds-callback-key-lookup"
							what="Vault paths"
							reason={vaultPathsFailure}
							typed="a path"
						/>
					{/if}
				{/if}
			</div>
		</div>

		<!-- Buttons -->
		<div class="flex gap-3 mt-8">
			<button
				type="button"
				class="flex-1 px-6 py-3 bg-slate-100 dark:bg-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-600 font-medium rounded-xl transition-all duration-200"
				on:click={handleCancel}
			>
				{parent.buttonTextCancel}
			</button>
			<button
				type="button"
				class="flex-1 px-6 py-3 bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 text-white font-medium rounded-xl transition-all duration-200 shadow-lg hover:shadow-xl disabled:opacity-50 disabled:cursor-not-allowed"
				disabled={!isFormValid || saving}
				on:click={handleUpdate}
			>
				Save Changes
			</button>
		</div>
	</div>
{/if}
