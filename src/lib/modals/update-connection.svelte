<script lang="ts">
	import { onMount } from 'svelte';
	import { failureText, isStaleResponse, lookupFailureText } from '$lib/errors';
	import LookupFailed from '$lib/components/lookup-failed.svelte';
	import { currentScope, isCurrentScope } from '$lib/session-state';
	import { getModalStore } from '@skeletonlabs/skeleton';
	import { getToastState } from '$lib/components/states/toast-state.svelte';
	import { getConnectionsState } from '$lib/components/states/connections.svelte';
	import type { Connection, ConnectionType } from '$lib/types';
	import { updateNode } from '$apis/sindit-backend/kg';
	import { testAfterSave } from '$lib/utils/connection-refresh';
	import { listSecretPaths } from '$apis/sindit-backend/vault';
	import { putIfChanged } from '$lib/utils/edit-form';
	import { sameJson, stringKeyOf, withStringKey } from '$lib/utils/json-key';

	/** Skeleton's modal passes its settings in; this dialog takes the Cancel label from them */
	export let parent: { buttonTextCancel: string };

	const modalStore = getModalStore();
	const toastState = getToastState();
	const connectionsState = getConnectionsState();

	let connection: Connection | null = null;

	let form = {
		label: '',
		description: '',
		host: '',
		port: '',
		connectionType: '' as ConnectionType | '',
		username: '',
		passwordPath: '',
		tokenPath: '',
		configuration: ''
	};

	// The form as prefilled, to send only the optional fields the user changed
	let initialForm = { ...form };

	// InfluxDB's organisation, kept as `org` in the configuration (F8.8)
	let orgText = '';
	$: orgEditable = stringKeyOf(form.configuration, 'org') !== null;

	function onOrgInput(value: string) {
		orgText = value;
		form.configuration = withStringKey(form.configuration, 'org', value) ?? form.configuration;
	}

	let configJsonError = '';
	let vaultPaths: string[] = [];
	// Why the vault's paths could not be listed: a hint under the path fields (F10.1)
	let vaultPathsFailure: string | null = null;

	onMount(async () => {
		const conn = ($modalStore[0]?.meta?.connection ?? null) as Connection | null;
		if (conn) {
			connection = conn;
			form.label = conn.connectionName ?? '';
			form.description = conn.description ?? '';
			form.host = conn.host ?? '';
			form.port = conn.port != null ? String(conn.port) : '';
			form.connectionType = (conn.connectionType as ConnectionType) ?? '';
			form.username = conn.username ?? '';
			form.passwordPath = conn.passwordPath ?? '';
			form.tokenPath = conn.tokenPath ?? '';
			form.configuration = conn.configuration ? JSON.stringify(conn.configuration, null, 2) : '';
			orgText = stringKeyOf(form.configuration, 'org') ?? '';
			initialForm = { ...form };
		}

		try {
			const result = await listSecretPaths();
			vaultPaths = result.secret_paths ?? [];
		} catch (err) {
			// The paths can still be typed
			vaultPathsFailure = lookupFailureText(err);
		}
	});

	function isValidPort(value: string): boolean {
		const port = parseInt(value, 10);
		return !isNaN(port) && port >= 1 && port <= 65535;
	}

	function validateConfigJson(value: string): boolean {
		if (!value.trim()) {
			configJsonError = '';
			return true;
		}
		try {
			JSON.parse(value);
			configJsonError = '';
			return true;
		} catch {
			configJsonError = 'Invalid JSON';
			return false;
		}
	}

	$: if (form.configuration !== undefined) validateConfigJson(form.configuration);

	const configExamples: Record<string, { placeholder: string; hint: string; required: boolean }> = {
		MQTT: { placeholder: '', hint: 'No extra configuration needed for MQTT.', required: false },
		InfluxDB: {
			placeholder: '',
			hint: "For the properties that don't name their own organisation (InfluxDB 2 needs one of them).",
			required: false
		},
		S3: {
			placeholder: '{\n  "region_name": "eu-west-1",\n  "secure": "True",\n  "expiration": 3600\n}',
			hint: 'Optional. Keys: region_name (string), secure ("True"/"False"), expiration (seconds, default 3600).',
			required: false
		},
		PostgreSQL: {
			placeholder: '{\n  "dbname": "my_database"\n}',
			hint: 'Required. dbname is the PostgreSQL database name to connect to.',
			required: true
		}
	};

	$: configMeta = configExamples[form.connectionType as string] ?? {
		placeholder: '{"key": "value"}',
		hint: '',
		required: false
	};

	$: isConfigRequiredAndMissing = configMeta.required && !form.configuration.trim();

	$: isFormValid =
		form.label.trim().length > 0 &&
		form.host.trim().length > 0 &&
		isValidPort(form.port) &&
		form.connectionType !== '' &&
		!configJsonError &&
		!isConfigRequiredAndMissing;

	async function handleUpdate() {
		if (!isFormValid || !connection) return;
		if (form.configuration.trim()) {
			try {
				JSON.parse(form.configuration);
			} catch {
				return;
			}
		}
		// Only the fields the user changed (the backend's update leaves a missing key as stored,
		// so a change made elsewhere meanwhile is kept); a cleared one is sent as null, which the
		// update needs to remove it. Type and connection status aren't edited here.
		const updatedNode: Record<string, unknown> & { uri: string } = { uri: connection.id };
		const put = (key: string, field: keyof typeof form, toValue?: (text: string) => unknown) =>
			putIfChanged(updatedNode, key, String(form[field]), String(initialForm[field]), toValue);
		put('label', 'label');
		put('host', 'host');
		put('port', 'port', (t) => parseInt(t, 10));
		put('connectionDescription', 'description');
		put('username', 'username');
		put('passwordPath', 'passwordPath');
		put('tokenPath', 'tokenPath');
		// The same configuration in another key order (an organisation cleared and typed again) is
		// unchanged, so a change made elsewhere meanwhile is kept
		if (!sameJson(form.configuration, initialForm.configuration)) {
			put('configuration', 'configuration', (t) => JSON.parse(t));
		}
		const scope = currentScope();
		try {
			await updateNode(updatedNode, true);
			// Signed out or switched workspace meanwhile: nothing more to show or send
			if (!isCurrentScope(scope)) return;
			toastState.add('Connection Updated', `"${form.label}" has been updated.`, 'info');
			modalStore.close();
			// Re-test so isConnected reflects any host/port/credential changes
			// The save is done and the dialog closed: the test's outcome comes as a message
			await testAfterSave(connection.id, form.label.trim(), true, {
				stop: () => !isCurrentScope(scope),
				reload: () => connectionsState.updateConnectionsFromBackend(),
				notify: (message) => toastState.add(...message)
			});
		} catch (err) {
			// Signed out or switched workspace meanwhile: nothing more to show (FE-05)
			if (isStaleResponse(err) || !isCurrentScope(scope)) return;
			toastState.add('Error', `Failed to update connection: ${failureText(err)}`, 'error');
		}
	}

	function handleCancel() {
		modalStore.close();
	}
</script>

{#if $modalStore[0] && connection}
	<div
		class="bg-white dark:bg-slate-800 rounded-2xl shadow-xl border border-slate-200 dark:border-slate-700 p-8 w-full max-w-lg mx-auto"
	>
		<h2 class="text-2xl font-bold text-slate-900 dark:text-slate-100 mb-1">Update Connection</h2>
		<p class="text-sm text-slate-500 dark:text-slate-400 font-mono mb-6 break-all">
			{connection.id}
		</p>

		<div class="space-y-4">
			<!-- Label -->
			<div>
				<label
					for="upd-conn-label"
					class="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1"
				>
					Label <span class="text-red-600 dark:text-red-400">*</span>
				</label>
				<input
					id="upd-conn-label"
					name="upd-conn-label"
					type="text"
					bind:value={form.label}
					placeholder="My Connection"
					class="w-full px-4 py-2 bg-slate-50 dark:bg-slate-700 border border-slate-200 dark:border-slate-600 rounded-xl text-slate-900 dark:text-slate-100 placeholder-slate-500 dark:placeholder-slate-300 focus:outline-none focus:ring-2 focus:ring-blue-500"
				/>
			</div>

			<!-- Connection Type -->
			<div>
				<label
					for="upd-conn-type"
					class="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1"
				>
					Connection Type
				</label>
				<input
					id="upd-conn-type"
					name="upd-conn-type"
					type="text"
					value={form.connectionType}
					disabled
					class="w-full px-4 py-2 bg-slate-100 dark:bg-slate-600 border border-slate-200 dark:border-slate-600 rounded-xl text-slate-600 dark:text-slate-300 cursor-not-allowed"
				/>
			</div>

			<!-- Host -->
			<div>
				<label
					for="upd-conn-host"
					class="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1"
				>
					Host <span class="text-red-600 dark:text-red-400">*</span>
				</label>
				<input
					id="upd-conn-host"
					name="upd-conn-host"
					type="text"
					bind:value={form.host}
					placeholder="localhost"
					class="w-full px-4 py-2 bg-slate-50 dark:bg-slate-700 border border-slate-200 dark:border-slate-600 rounded-xl text-slate-900 dark:text-slate-100 placeholder-slate-500 dark:placeholder-slate-300 focus:outline-none focus:ring-2 focus:ring-blue-500"
				/>
			</div>

			<!-- Port -->
			<div>
				<label
					for="upd-conn-port"
					class="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1"
				>
					Port <span class="text-red-600 dark:text-red-400">*</span>
				</label>
				<input
					id="upd-conn-port"
					name="upd-conn-port"
					type="number"
					bind:value={form.port}
					placeholder="1883"
					min="1"
					max="65535"
					class="w-full px-4 py-2 bg-slate-50 dark:bg-slate-700 border rounded-xl text-slate-900 dark:text-slate-100 placeholder-slate-500 dark:placeholder-slate-300 focus:outline-none focus:ring-2 focus:ring-blue-500 {form.port &&
					!isValidPort(form.port)
						? 'border-red-400 dark:border-red-500'
						: 'border-slate-200 dark:border-slate-600'}"
				/>
				{#if form.port && !isValidPort(form.port)}
					<p class="mt-1 text-xs text-red-600 dark:text-red-400">
						Port must be between 1 and 65535.
					</p>
				{/if}
			</div>

			<!-- Description -->
			<div>
				<label
					for="upd-conn-description"
					class="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1"
				>
					Description
				</label>
				<input
					id="upd-conn-description"
					name="upd-conn-description"
					type="text"
					bind:value={form.description}
					placeholder="Optional description"
					class="w-full px-4 py-2 bg-slate-50 dark:bg-slate-700 border border-slate-200 dark:border-slate-600 rounded-xl text-slate-900 dark:text-slate-100 placeholder-slate-500 dark:placeholder-slate-300 focus:outline-none focus:ring-2 focus:ring-blue-500"
				/>
			</div>

			<!-- Username -->
			<div>
				<label
					for="upd-conn-username"
					class="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1"
				>
					Username
				</label>
				<input
					id="upd-conn-username"
					name="upd-conn-username"
					type="text"
					bind:value={form.username}
					placeholder="Optional"
					class="w-full px-4 py-2 bg-slate-50 dark:bg-slate-700 border border-slate-200 dark:border-slate-600 rounded-xl text-slate-900 dark:text-slate-100 placeholder-slate-500 dark:placeholder-slate-300 focus:outline-none focus:ring-2 focus:ring-blue-500"
				/>
			</div>

			<!-- Password Path -->
			<div>
				<label
					for="upd-conn-password-path"
					class="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1"
				>
					Password Path
					<span class="ml-1 text-xs font-normal text-slate-500 dark:text-slate-400"
						>(vault secret key)</span
					>
				</label>
				{#if vaultPaths.length > 0}
					<select
						id="upd-conn-password-path"
						name="upd-conn-password-path"
						bind:value={form.passwordPath}
						class="w-full px-4 py-2 bg-slate-50 dark:bg-slate-700 border border-slate-200 dark:border-slate-600 rounded-xl text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
					>
						<option value="">— none —</option>
						{#each vaultPaths as path}
							<option value={path}>{path}</option>
						{/each}
					</select>
				{:else}
					<input
						id="upd-conn-password-path"
						name="upd-conn-password-path"
						type="text"
						bind:value={form.passwordPath}
						placeholder="e.g. my_mqtt_password"
						class="w-full px-4 py-2 bg-slate-50 dark:bg-slate-700 border border-slate-200 dark:border-slate-600 rounded-xl text-slate-900 dark:text-slate-100 placeholder-slate-500 dark:placeholder-slate-300 focus:outline-none focus:ring-2 focus:ring-blue-500"
						aria-describedby={vaultPathsFailure ? 'upd-conn-password-path-lookup' : undefined}
					/>
					{#if vaultPathsFailure}
						<LookupFailed
							id="upd-conn-password-path-lookup"
							what="Vault paths"
							reason={vaultPathsFailure}
							typed="a path"
						/>
					{/if}
				{/if}
			</div>

			<!-- Token Path (InfluxDB only) -->
			{#if form.connectionType === 'InfluxDB'}
				<div>
					<label
						for="upd-conn-token-path"
						class="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1"
					>
						Token Path
						<span class="ml-1 text-xs font-normal text-slate-500 dark:text-slate-400"
							>(vault secret key)</span
						>
					</label>
					{#if vaultPaths.length > 0}
						<select
							id="upd-conn-token-path"
							name="upd-conn-token-path"
							bind:value={form.tokenPath}
							class="w-full px-4 py-2 bg-slate-50 dark:bg-slate-700 border border-slate-200 dark:border-slate-600 rounded-xl text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
						>
							<option value="">— none —</option>
							{#each vaultPaths as path}
								<option value={path}>{path}</option>
							{/each}
						</select>
					{:else}
						<input
							id="upd-conn-token-path"
							name="upd-conn-token-path"
							type="text"
							bind:value={form.tokenPath}
							placeholder="e.g. my_influx_token"
							class="w-full px-4 py-2 bg-slate-50 dark:bg-slate-700 border border-slate-200 dark:border-slate-600 rounded-xl text-slate-900 dark:text-slate-100 placeholder-slate-500 dark:placeholder-slate-300 focus:outline-none focus:ring-2 focus:ring-blue-500"
							aria-describedby={vaultPathsFailure ? 'upd-conn-token-path-lookup' : undefined}
						/>
						{#if vaultPathsFailure}
							<LookupFailed
								id="upd-conn-token-path-lookup"
								what="Vault paths"
								reason={vaultPathsFailure}
								typed="a path"
							/>
						{/if}
					{/if}
				</div>
			{/if}

			<!-- Organisation (InfluxDB only), kept as configuration.org (F8.8) -->
			{#if form.connectionType === 'InfluxDB'}
				<div>
					<label
						for="upd-conn-org"
						class="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1"
					>
						Organisation
						<span class="ml-1 text-xs font-normal text-slate-500 dark:text-slate-400"
							>(optional)</span
						>
					</label>
					<input
						id="upd-conn-org"
						name="upd-conn-org"
						type="text"
						value={orgText}
						on:input={(e) => onOrgInput(e.currentTarget.value)}
						disabled={!orgEditable}
						aria-describedby="upd-conn-org-help"
						placeholder="e.g. my-org"
						class="w-full px-4 py-2 bg-slate-50 dark:bg-slate-700 border border-slate-200 dark:border-slate-600 rounded-xl text-slate-900 dark:text-slate-100 placeholder-slate-500 dark:placeholder-slate-300 focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:opacity-60"
					/>
					<p id="upd-conn-org-help" class="mt-1 text-xs text-slate-500 dark:text-slate-400">
						{orgEditable
							? configMeta.hint
							: "The stored configuration isn't a JSON object with a text organisation, so it can't be edited here."}
					</p>
				</div>
			{/if}

			<!-- Configuration -->
			{#if !form.connectionType || (form.connectionType !== 'MQTT' && form.connectionType !== 'InfluxDB')}
				<div>
					<label
						for="upd-conn-configuration"
						class="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1"
					>
						Configuration
						{#if configMeta.required}<span class="text-red-600 dark:text-red-400">*</span
							>{:else}<span class="ml-1 text-xs font-normal text-slate-500 dark:text-slate-400"
								>(optional JSON)</span
							>{/if}
					</label>
					<textarea
						id="upd-conn-configuration"
						name="upd-conn-configuration"
						bind:value={form.configuration}
						placeholder={configMeta.placeholder || '{"key": "value"}'}
						rows="4"
						class="w-full px-4 py-2 bg-slate-50 dark:bg-slate-700 border rounded-xl text-slate-900 dark:text-slate-100 placeholder-slate-500 dark:placeholder-slate-300 focus:outline-none focus:ring-2 focus:ring-blue-500 font-mono text-sm resize-none {configJsonError
							? 'border-red-400 dark:border-red-500'
							: 'border-slate-200 dark:border-slate-600'}"
					></textarea>
					{#if configMeta.hint}
						<p class="mt-1 text-xs text-slate-500 dark:text-slate-400">{configMeta.hint}</p>
					{/if}
					{#if configJsonError}
						<p class="mt-1 text-xs text-red-600 dark:text-red-400">{configJsonError}</p>
					{/if}
				</div>
			{/if}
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
				disabled={!isFormValid}
				on:click={handleUpdate}
			>
				Save Changes
			</button>
		</div>
	</div>
{/if}
