<script lang="ts">
	import { onMount } from 'svelte';
	import { get } from 'svelte/store';
	import { failureText, isStaleResponse, lookupFailureText } from '$lib/errors';
	import LookupFailed from '$lib/components/lookup-failed.svelte';
	import { currentScope, isCurrentScope } from '$lib/session-state';
	import { getModalStore } from '@skeletonlabs/skeleton';
	import { getToastState } from '$lib/components/states/toast-state.svelte';
	import { getDataspacesState } from '$lib/components/states/dataspace-state.svelte';
	import { getWorkspace } from '$apis/sindit-backend/workspace';
	import { listSecretPaths } from '$apis/sindit-backend/vault';
	import { publicBackendUrl } from '$lib/backend-url';
	import { DATASPACE_AUTH_TYPES } from '$lib/dataspace-auth';

	/** Skeleton's modal passes its settings in; this dialog takes the Cancel label from them */
	export let parent: { buttonTextCancel: string };

	let saving = false;

	const modalStore = getModalStore();
	const toastState = getToastState();
	const dataspaceState = getDataspacesState();

	let form = {
		label: '',
		uri: '',
		endpoint: '',
		dataspaceDescription: '',
		authenticationType: '',
		authenticationKeyPath: '',
		sinditApiBaseUrl: '',
		sinditWorkspaceUri: '',
		sinditCallbackKeyPath: ''
	};

	let vaultPaths: string[] = [];
	// Why the vault's paths could not be listed: a hint under the path fields (F10.1)
	let vaultPathsFailure: string | null = null;
	let uriPrefix = '';
	let uriManuallyEdited = false;

	function slugify(text: string): string {
		return text
			.trim()
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, '-')
			.replace(/^-+|-+$/g, '');
	}

	/** The URI from the label, unless the user edited the URI; also once the prefix is known (F14.7b) */
	function deriveUri() {
		if (!uriManuallyEdited && uriPrefix) {
			const slug = slugify(form.label) || 'dataspace';
			form.uri = `${uriPrefix}${slug}`;
		}
	}

	function onUriInput() {
		uriManuallyEdited = true;
	}

	onMount(async () => {
		try {
			const workspaceResponse = await getWorkspace();
			const wsUri: string =
				(workspaceResponse as { uri?: string } | null)?.uri ??
				workspaceResponse?.workspace_uri ??
				'';
			if (wsUri) {
				form.sinditWorkspaceUri = wsUri;
				// Derive namespace prefix: everything up to and including the last '#' or '/'
				const sepIdx = Math.max(wsUri.lastIndexOf('#'), wsUri.lastIndexOf('/'));
				uriPrefix = sepIdx >= 0 ? wsUri.substring(0, sepIdx + 1) : wsUri + '#';
				deriveUri();
			}
		} catch (_) {
			// non-critical — user can fill it in manually
		}

		try {
			form.sinditApiBaseUrl = publicBackendUrl();
		} catch (_) {
			// non-critical
		}

		try {
			const result = await listSecretPaths();
			vaultPaths = result.secret_paths ?? [];
		} catch (err) {
			// The paths can still be typed
			vaultPathsFailure = lookupFailureText(err);
		}
	});

	$: isFormValid =
		form.label.trim().length > 0 &&
		form.uri.trim().length > 0 &&
		form.endpoint.trim().length > 0 &&
		form.sinditApiBaseUrl.trim().length > 0 &&
		form.sinditCallbackKeyPath.trim().length > 0;

	async function handleCreate() {
		const scope = currentScope();
		if (!isFormValid || saving) return;
		const settings = $modalStore[0];
		// One save at a time: a second click would save (and restart the connector) again
		saving = true;
		try {
			await dataspaceState.create({
				...(form.uri.trim() ? { uri: form.uri.trim() } : {}),
				label: form.label.trim(),
				endpoint: form.endpoint.trim(),
				dataspaceDescription: form.dataspaceDescription.trim() || undefined,
				authenticationType: form.authenticationType.trim() || undefined,
				authenticationKeyPath: form.authenticationKeyPath.trim() || undefined,
				sinditApiBaseUrl: form.sinditApiBaseUrl.trim() || undefined,
				sinditWorkspaceUri: form.sinditWorkspaceUri.trim() || undefined,
				sinditCallbackKeyPath: form.sinditCallbackKeyPath.trim() || undefined
			});
			// Signed out or switched workspace meanwhile: nothing more to show or send
			if (!isCurrentScope(scope)) return;
			toastState.add('Dataspace Created', `Dataspace "${form.endpoint}" has been created.`, 'info');
			// Not another dialog opened meanwhile (this one cancelled)
			if (get(modalStore)[0] === settings) modalStore.close();
		} catch (err) {
			// Signed out or switched workspace meanwhile: nothing more to show (FE-05)
			if (isStaleResponse(err) || !isCurrentScope(scope)) return;
			toastState.add('Error', `Failed to create dataspace: ${failureText(err)}`, 'error');
		} finally {
			saving = false;
		}
	}

	function handleCancel() {
		modalStore.close();
	}
</script>

{#if $modalStore[0]}
	<div
		class="bg-white dark:bg-slate-800 rounded-2xl shadow-xl border border-slate-200 dark:border-slate-700 p-8 w-full max-w-lg mx-auto"
	>
		<h2 class="text-2xl font-bold text-slate-900 dark:text-slate-100 mb-6">New Dataspace</h2>

		<div class="space-y-4">
			<!-- Label -->
			<div>
				<label
					for="ds-label"
					class="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1"
				>
					Label <span class="text-red-600 dark:text-red-400">*</span>
				</label>
				<input
					id="ds-label"
					name="ds-label"
					type="text"
					bind:value={form.label}
					on:input={deriveUri}
					placeholder="My Dataspace"
					class="w-full px-4 py-2 bg-slate-50 dark:bg-slate-700 border border-slate-200 dark:border-slate-600 rounded-xl text-slate-900 dark:text-slate-100 placeholder-slate-500 dark:placeholder-slate-300 focus:outline-none focus:ring-2 focus:ring-blue-500"
				/>
			</div>

			<!-- Node URI -->
			<div>
				<label
					for="ds-uri"
					class="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1"
				>
					Node URI <span class="text-red-600 dark:text-red-400">*</span>
				</label>
				<input
					id="ds-uri"
					name="ds-uri"
					type="text"
					bind:value={form.uri}
					on:input={onUriInput}
					placeholder="http://sindit.sintef.no/2.0#MyDataspace"
					class="w-full px-4 py-2 bg-slate-50 dark:bg-slate-700 border border-slate-200 dark:border-slate-600 rounded-xl text-slate-900 dark:text-slate-100 placeholder-slate-500 dark:placeholder-slate-300 focus:outline-none focus:ring-2 focus:ring-blue-500"
				/>
			</div>

			<!-- Endpoint -->
			<div>
				<label
					for="ds-endpoint"
					class="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1"
				>
					Endpoint <span class="text-red-600 dark:text-red-400">*</span>
				</label>
				<input
					id="ds-endpoint"
					name="ds-endpoint"
					type="text"
					bind:value={form.endpoint}
					placeholder="https://dataspace.example.com"
					class="w-full px-4 py-2 bg-slate-50 dark:bg-slate-700 border border-slate-200 dark:border-slate-600 rounded-xl text-slate-900 dark:text-slate-100 placeholder-slate-500 dark:placeholder-slate-300 focus:outline-none focus:ring-2 focus:ring-blue-500"
				/>
			</div>

			<!-- Description -->
			<div>
				<label
					for="ds-description"
					class="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1"
				>
					Description
				</label>
				<input
					id="ds-description"
					name="ds-description"
					type="text"
					bind:value={form.dataspaceDescription}
					placeholder="Optional description"
					class="w-full px-4 py-2 bg-slate-50 dark:bg-slate-700 border border-slate-200 dark:border-slate-600 rounded-xl text-slate-900 dark:text-slate-100 placeholder-slate-500 dark:placeholder-slate-300 focus:outline-none focus:ring-2 focus:ring-blue-500"
				/>
			</div>

			<!-- Authentication Type -->
			<div>
				<label
					for="ds-auth-type"
					class="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1"
				>
					Authentication Type
				</label>
				<select
					id="ds-auth-type"
					name="ds-auth-type"
					bind:value={form.authenticationType}
					class="w-full px-4 py-2 bg-slate-50 dark:bg-slate-700 border border-slate-200 dark:border-slate-600 rounded-xl text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
				>
					{#each DATASPACE_AUTH_TYPES as authType}
						<option value={authType.value}>{authType.label}</option>
					{/each}
				</select>
				{#if form.authenticationType === 'tokenbased'}
					<p class="mt-1 text-xs text-slate-500 dark:text-slate-400">
						The secret at Authentication Key Path is sent as <code>X-Api-Key</code>; it must match
						<code>web.http.management.auth.key</code> on the EDC connector.
					</p>
				{/if}
			</div>

			<!-- Auth Key Path -->
			<div>
				<label
					for="ds-auth-key"
					class="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1"
				>
					Authentication Key Path
				</label>
				{#if vaultPaths.length > 0}
					<select
						id="ds-auth-key"
						name="ds-auth-key"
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
						id="ds-auth-key"
						name="ds-auth-key"
						type="text"
						bind:value={form.authenticationKeyPath}
						placeholder="path/to/key"
						class="w-full px-4 py-2 bg-slate-50 dark:bg-slate-700 border border-slate-200 dark:border-slate-600 rounded-xl text-slate-900 dark:text-slate-100 placeholder-slate-500 dark:placeholder-slate-300 focus:outline-none focus:ring-2 focus:ring-blue-500"
						aria-describedby={vaultPathsFailure ? 'ds-auth-key-lookup' : undefined}
					/>
					{#if vaultPathsFailure}
						<LookupFailed
							id="ds-auth-key-lookup"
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
					for="ds-sindit-url"
					class="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1"
				>
					SINDIT API Base URL <span class="text-red-600 dark:text-red-400">*</span>
				</label>
				<input
					id="ds-sindit-url"
					name="ds-sindit-url"
					type="text"
					bind:value={form.sinditApiBaseUrl}
					placeholder="https://sindit.example.com"
					class="w-full px-4 py-2 bg-slate-50 dark:bg-slate-700 border border-slate-200 dark:border-slate-600 rounded-xl text-slate-900 dark:text-slate-100 placeholder-slate-500 dark:placeholder-slate-300 focus:outline-none focus:ring-2 focus:ring-blue-500"
				/>
			</div>

			<!-- SINDIT Workspace URI -->
			<div>
				<label
					for="ds-workspace-uri"
					class="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1"
				>
					SINDIT Workspace URI
				</label>
				<input
					id="ds-workspace-uri"
					name="ds-workspace-uri"
					type="text"
					bind:value={form.sinditWorkspaceUri}
					placeholder="urn:sindit:workspace:..."
					class="w-full px-4 py-2 bg-slate-50 dark:bg-slate-700 border border-slate-200 dark:border-slate-600 rounded-xl text-slate-900 dark:text-slate-100 placeholder-slate-500 dark:placeholder-slate-300 focus:outline-none focus:ring-2 focus:ring-blue-500"
				/>
			</div>

			<!-- Callback Key Path -->
			<div>
				<label
					for="ds-callback-key"
					class="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1"
				>
					SINDIT Callback Key Path <span class="text-red-600 dark:text-red-400">*</span>
				</label>
				{#if vaultPaths.length > 0}
					<select
						id="ds-callback-key"
						name="ds-callback-key"
						bind:value={form.sinditCallbackKeyPath}
						class="w-full px-4 py-2 bg-slate-50 dark:bg-slate-700 border border-slate-200 dark:border-slate-600 rounded-xl text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
					>
						<option value="">— select a vault path —</option>
						{#each vaultPaths as path}
							<option value={path}>{path}</option>
						{/each}
					</select>
				{:else}
					<input
						id="ds-callback-key"
						name="ds-callback-key"
						type="text"
						bind:value={form.sinditCallbackKeyPath}
						placeholder="path/to/callback-key"
						class="w-full px-4 py-2 bg-slate-50 dark:bg-slate-700 border border-slate-200 dark:border-slate-600 rounded-xl text-slate-900 dark:text-slate-100 placeholder-slate-500 dark:placeholder-slate-300 focus:outline-none focus:ring-2 focus:ring-blue-500"
						aria-describedby={vaultPathsFailure ? 'ds-callback-key-lookup' : undefined}
					/>
					{#if vaultPathsFailure}
						<LookupFailed
							id="ds-callback-key-lookup"
							what="Vault paths"
							reason={vaultPathsFailure}
							typed="a path"
						/>
					{/if}
				{/if}
			</div>
		</div>

		<!-- Actions -->
		<div class="flex gap-3 mt-8 justify-end">
			<button
				class="px-6 py-2 text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-700 dark:hover:text-slate-200 rounded-xl transition-all duration-200 font-medium"
				on:click={handleCancel}
			>
				{parent.buttonTextCancel}
			</button>
			<button
				class="px-6 py-2 bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 text-white font-medium rounded-xl transition-all duration-200 shadow-lg disabled:opacity-50 disabled:cursor-not-allowed"
				disabled={!isFormValid || saving}
				on:click={handleCreate}
			>
				Create
			</button>
		</div>
	</div>
{/if}
