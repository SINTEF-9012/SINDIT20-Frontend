<script lang="ts">
	import { onMount } from 'svelte';
	import { ApiError, RefreshRunningError, isStaleResponse } from '$lib/errors';
	import {
		currentScope,
		isCurrentScope,
		sessionScope,
		workspaceSwitching
	} from '$lib/session-state';
	import { selectedWorkspace } from '$lib/stores';
	import { get } from 'svelte/store';
	import { getConnectionsState } from '$lib/components/states/connections.svelte';
	import type { Connection } from '$lib/types';
	import { deleteNode as deleteNodeQuery } from '$apis/sindit-backend/kg';
	import {
		refreshConnections as refreshConnectionsQuery,
		refreshConnectionByUri,
		waitForRefresh
	} from '$apis/sindit-backend/connection';
	import { getModalStore } from '@skeletonlabs/skeleton';
	import {
		RefreshCwIcon,
		CheckCircleIcon,
		XCircleIcon,
		ZapIcon,
		Edit2Icon,
		Trash2Icon
	} from 'svelte-feather-icons';
	import { getToastState } from '$lib/components/states/toast-state.svelte';
	import LoadError from '$lib/components/load-error.svelte';
	import { confirmDialog } from '$lib/utils/confirm';

	const modalStore = getModalStore();
	const connectionsState = getConnectionsState();
	const toastState = getToastState();

	$: connections = connectionsState.connections;
	let searchQuery = '';
	let filteredConnections: Connection[] = [];

	$: {
		if (searchQuery === '') {
			filteredConnections = $connections.map((conn) => conn);
		} else {
			filteredConnections = $connections.filter((conn) =>
				(conn.connectionName ?? '').toLowerCase().includes(searchQuery.toLowerCase())
			);
		}
	}

	// Load connections when the page opens, and again when the session scope or workspace
	// changes while it is open (a switch that finishes meanwhile): the reset cleared the list
	// and dropped the earlier answer (FE-04, FE-05)
	let loadedFor: string | null = null;
	// Whether a load for this session scope and workspace succeeded (until then the empty
	// state isn't shown), and whether the last one failed: said instead of the empty state,
	// the list loaded before stays (FE-26)
	let listLoaded = false;
	let loadFailed = false;
	let loading = false;
	let loadRuns = 0;
	/** Loads the list; false if it failed (shown on the page) or belongs to an ended scope. */
	async function loadConnections(): Promise<boolean> {
		const run = ++loadRuns;
		const scope = currentScope();
		const key = `${get(sessionScope)}\n${get(selectedWorkspace)}`;
		if (key !== loadedFor) {
			loadFailed = false;
			listLoaded = false;
		}
		loadedFor = key;
		loading = true;
		try {
			await connectionsState.updateConnectionsFromBackend();
			if (!isCurrentScope(scope)) return false;
			if (run === loadRuns) {
				loadFailed = false;
				listLoaded = true;
			}
			return true;
		} catch (err) {
			if (isStaleResponse(err) || !isCurrentScope(scope)) return false;
			console.error('Error loading connections:', err);
			if (run === loadRuns) loadFailed = true;
			return false;
		} finally {
			if (run === loadRuns) loading = false;
		}
	}
	onMount(loadConnections);
	$: if (
		loadedFor !== null &&
		!$workspaceSwitching &&
		$selectedWorkspace &&
		`${$sessionScope}\n${$selectedWorkspace}` !== loadedFor
	) {
		loadConnections();
	}

	// A delete runs only after the user confirmed it: it also stops the connection's
	// properties (FE-37)
	function handleDeleteConnection(event: MouseEvent, connection: Connection) {
		event.preventDefault();
		modalStore.trigger(
			confirmDialog(
				'Delete connection',
				`Delete the connection "${connection.connectionName}"? Properties that read through it stop receiving data. This cannot be undone.`,
				'Delete',
				() => onDeleteConnection(connection)
			)
		);
	}

	// A refresh runs in the backend's background: the page reads its status until it has ended,
	// then the list (X-05)
	let refreshing = false;
	let refreshRuns = 0;

	async function onRefreshConnections() {
		const run = ++refreshRuns;
		const scope = currentScope();
		const stop = () => !isCurrentScope(scope);
		refreshing = true;
		try {
			try {
				await refreshConnectionsQuery();
			} catch (err) {
				// Signed out or switched workspace meanwhile: nothing more to show (FE-05)
				if (isStaleResponse(err) || stop()) return;
				if (err instanceof RefreshRunningError) {
					toastState.add(
						'Refresh Already Running',
						'A refresh of your connections is running in this workspace. Try again when it has finished.',
						'info'
					);
					return;
				}
				toastState.add('Error', 'Failed to refresh connections.', 'error');
				console.error('Error refreshing connections:', err);
				return;
			}
			// Signed out or switched workspace meanwhile: nothing more to show or send
			if (stop()) return;
			toastState.add('Refresh Triggered', 'Refreshing connections from sources...', 'info');

			const outcome = await waitForRefresh({ stop });
			if (outcome === 'cancelled' || stop()) return;

			// A failed list read is shown as the page's load error, not as a failed refresh
			if (!(await loadConnections())) return;
			connections = connectionsState.connections;
			if (outcome === 'done') {
				toastState.add('Connections Refreshed', 'Connections list has been updated.', 'info');
			} else if (outcome === 'still-running') {
				toastState.add(
					'Refresh Still Running',
					'The refresh has not finished yet: the list shows the connections as they are now.',
					'warning'
				);
			} else {
				toastState.add(
					'Refresh Status Unknown',
					'Could not read whether the refresh has finished: the list shows the connections as they are now.',
					'warning'
				);
			}
		} finally {
			if (run === refreshRuns) refreshing = false;
		}
	}

	function onCreateConnection() {
		modalStore.trigger({
			type: 'component',
			component: 'createNewConnection'
		});
	}

	function onUpdateConnection(connection: Connection) {
		modalStore.trigger({
			type: 'component',
			component: 'updateConnection',
			meta: { connection }
		});
	}

	async function onDeleteConnection(connection: Connection): Promise<void> {
		const scope = currentScope();
		try {
			await deleteNodeQuery(connection.id);
		} catch (err) {
			// Signed out or switched workspace meanwhile: the list belongs to another one now
			if (isStaleResponse(err) || !isCurrentScope(scope)) return;
			// Refused (e.g. while a workspace switch runs) or failed: say so, keep the entry
			toastState.add(
				'Error',
				`Failed to delete connection: ${err instanceof Error ? err.message : err}`,
				'error'
			);
			return;
		}
		if (!isCurrentScope(scope)) return;
		connectionsState.deleteConnection(connection.id);
		connections = connectionsState.connections;
		toastState.add(
			'Connection Deleted',
			`Connection "${connection.connectionName}" has been deleted.`,
			'info'
		);
	}

	let testingConnectionId: string | null = null;

	async function onTestConnection(connection: Connection) {
		testingConnectionId = connection.id;
		const scope = currentScope();
		const stop = () => !isCurrentScope(scope);
		const name = connection.connectionName;
		try {
			await refreshConnectionByUri(connection.id);
			// Signed out or switched workspace meanwhile: nothing more to show or send
			if (stop()) return;
			// The test runs in the backend's background: wait until its status says it ended (X-05)
			const outcome = await waitForRefresh({ stop });
			if (outcome === 'cancelled' || stop()) return;
			// A failed list read is shown as the page's load error, not as a failed refresh
			if (!(await loadConnections())) return;
			connections = connectionsState.connections;
			const tested = get(connectionsState.connections).find((c) => c.id === connection.id);
			if (outcome === 'still-running') {
				toastState.add(
					'Test Still Running',
					`The test of "${name}" has not finished yet: its status shows what is known now.`,
					'warning'
				);
			} else if (outcome === 'unknown') {
				toastState.add(
					'Test Status Unknown',
					`Could not read whether the test of "${name}" has finished: its status shows what is known now.`,
					'warning'
				);
			} else if (!tested) {
				toastState.add('Test Failed', `"${name}" is no longer in this workspace.`, 'error');
			} else if (tested.isConnected) {
				toastState.add('Connection Tested', `"${name}" is connected.`, 'info');
			} else {
				toastState.add(
					'Test Failed',
					`"${name}" could not connect. Check its host, port and credentials.`,
					'error'
				);
			}
		} catch (err) {
			// Signed out or switched workspace meanwhile: nothing more to show (FE-05)
			if (isStaleResponse(err) || stop()) return;
			if (err instanceof RefreshRunningError) {
				toastState.add(
					'Refresh Already Running',
					`Another refresh of your connections is running in this workspace. Test "${name}" again when it has finished.`,
					'info'
				);
			} else if (err instanceof ApiError && err.statusCode === 404) {
				toastState.add('Test Failed', `"${name}" is no longer in this workspace.`, 'error');
			} else {
				toastState.add('Test Failed', 'Could not test connection.', 'error');
			}
		} finally {
			testingConnectionId = null;
		}
	}
</script>

<div class="min-h-screen bg-slate-50 dark:bg-slate-900">
	<div class="container mx-auto px-6 py-12">
		<!-- Header Section -->
		<div class="text-center mb-12">
			<h1
				class="text-3xl font-bold bg-gradient-to-r from-green-600 via-emerald-600 to-teal-600 bg-clip-text text-transparent mb-4"
			>
				Connections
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
							id="connection-search"
							name="connection-search"
							bind:value={searchQuery}
							placeholder="Search connections..."
							class="w-full pl-10 pr-4 py-3 bg-slate-50 dark:bg-slate-700 border border-slate-200 dark:border-slate-600 rounded-xl text-slate-900 dark:text-slate-100 placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-green-500 focus:border-transparent transition-all duration-200"
						/>
					</div>

					<!-- Action Buttons -->
					<div class="flex gap-3 w-full sm:w-auto">
						<button
							class="flex items-center gap-2 px-6 py-3 bg-gradient-to-r from-green-500 to-emerald-600 hover:from-green-600 hover:to-emerald-700 text-white font-medium rounded-xl transition-all duration-200 shadow-lg hover:shadow-xl transform hover:-translate-y-0.5 flex-1 sm:flex-none justify-center"
							on:click={onCreateConnection}
							title="Create new connection"
						>
							<svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
								<path
									stroke-linecap="round"
									stroke-linejoin="round"
									stroke-width="2"
									d="M12 4v16m8-8H4"
								></path>
							</svg>
							Create Connection
						</button>
						<button
							class="flex items-center gap-2 px-6 py-3 bg-blue-100 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300 hover:bg-blue-200 dark:hover:bg-blue-900/50 font-medium rounded-xl transition-all duration-200 shadow-lg hover:shadow-xl transform hover:-translate-y-0.5 flex-1 sm:flex-none justify-center disabled:opacity-50 disabled:cursor-not-allowed"
							on:click={onRefreshConnections}
							disabled={refreshing}
							title="Refresh Connections"
						>
							<RefreshCwIcon size="20" class={refreshing ? 'animate-spin' : ''} />
							{refreshing ? 'Refreshing...' : 'Refresh'}
						</button>
					</div>
				</div>
			</div>
		</div>

		<!-- Connections Grid -->
		<div class="max-w-6xl mx-auto">
			{#if loadFailed}
				<div class="mb-6">
					<LoadError
						message="The connections could not be loaded."
						retry={loadConnections}
						retrying={loading}
					/>
				</div>
			{/if}
			{#if filteredConnections.length === 0 && !loadFailed && !listLoaded}
				<p class="text-center py-16 text-slate-500 dark:text-slate-400">Loading connections...</p>
			{:else if filteredConnections.length === 0 && !loadFailed}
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
									d="M8.111 16.404a5.5 5.5 0 017.778 0M12 20h.01m-7.08-7.071c3.904-3.905 10.236-3.905 14.141 0M1.394 9.393c5.857-5.857 15.355-5.857 21.213 0"
								></path>
							</svg>
						</div>
						<h3 class="text-xl font-semibold text-slate-700 dark:text-slate-300 mb-2">
							{searchQuery ? 'No matching connections' : 'No connections yet'}
						</h3>
						<p class="text-slate-500 dark:text-slate-400 mb-6">
							{searchQuery
								? 'Try adjusting your search terms.'
								: 'Create your first data connection to get started.'}
						</p>
						{#if !searchQuery}
							<button
								class="px-6 py-3 bg-gradient-to-r from-green-500 to-emerald-600 hover:from-green-600 hover:to-emerald-700 text-white font-medium rounded-xl transition-all duration-200 shadow-lg hover:shadow-xl transform hover:-translate-y-0.5"
								on:click={onCreateConnection}
							>
								Create Your First Connection
							</button>
						{/if}
					</div>
				</div>
			{:else if filteredConnections.length > 0}
				<div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
					{#each filteredConnections as connection}
						<div
							class="group relative bg-white dark:bg-slate-800 rounded-2xl shadow-lg border border-slate-200 dark:border-slate-700 p-6 transition-all duration-300 hover:shadow-xl hover:-translate-y-1 transform"
						>
							<!-- Connection Header -->
							<div class="flex items-start justify-between gap-3 mb-4">
								<div class="flex items-center gap-3 min-w-0 flex-1">
									<div
										class="w-10 h-10 flex-shrink-0 bg-gradient-to-br from-green-100 to-emerald-100 dark:from-green-900/30 dark:to-emerald-900/30 rounded-xl flex items-center justify-center"
									>
										<svg
											class="w-5 h-5 text-green-600 dark:text-green-400"
											fill="none"
											stroke="currentColor"
											viewBox="0 0 24 24"
										>
											<path
												stroke-linecap="round"
												stroke-linejoin="round"
												stroke-width="2"
												d="M8.111 16.404a5.5 5.5 0 017.778 0M12 20h.01m-7.08-7.071c3.904-3.905 10.236-3.905 14.141 0M1.394 9.393c5.857-5.857 15.355-5.857 21.213 0"
											></path>
										</svg>
									</div>
									<div class="min-w-0">
										<h3
											class="text-lg font-semibold text-slate-900 dark:text-slate-100 truncate"
											title={connection.connectionName}
										>
											{connection.connectionName}
										</h3>
										<p class="text-sm text-slate-500 dark:text-slate-400">
											{connection.connectionType}
										</p>
									</div>
								</div>

								<!-- Status Indicator -->
								<div class="flex items-center gap-2 flex-shrink-0">
									{#if connection.isConnected}
										<div
											class="flex items-center gap-1 px-2 py-1 bg-green-100 dark:bg-green-900/30 text-green-700 dark:text-green-300 text-xs font-medium rounded-full"
										>
											<CheckCircleIcon size="12" />
											Connected
										</div>
									{:else}
										<div
											class="flex items-center gap-1 px-2 py-1 bg-red-100 dark:bg-red-900/30 text-red-700 dark:text-red-300 text-xs font-medium rounded-full"
										>
											<XCircleIcon size="12" />
											Disconnected
										</div>
									{/if}
								</div>
							</div>

							<!-- Connection Details -->
							<div class="space-y-3 mb-6">
								<div class="bg-slate-50 dark:bg-slate-700/50 rounded-lg p-3 space-y-2 text-xs">
									<!-- URI -->
									<div class="flex flex-col gap-0.5">
										<span class="text-slate-500 dark:text-slate-400">URI</span>
										<span class="font-mono font-medium text-slate-700 dark:text-slate-300 break-all"
											>{connection.id}</span
										>
									</div>
									{#if connection.description}
										<div class="flex flex-col gap-0.5">
											<span class="text-slate-500 dark:text-slate-400">Description</span>
											<span class="font-medium text-slate-700 dark:text-slate-300"
												>{connection.description}</span
											>
										</div>
									{/if}
									<div class="grid grid-cols-2 gap-2">
										<div class="flex flex-col">
											<span class="text-slate-500 dark:text-slate-400">Host</span>
											<span class="font-medium text-slate-700 dark:text-slate-300 truncate">
												{connection.host}
											</span>
										</div>
										<div class="flex flex-col">
											<span class="text-slate-500 dark:text-slate-400">Port</span>
											<span class="font-medium text-slate-700 dark:text-slate-300">
												{connection.port}
											</span>
										</div>
									</div>
								</div>
							</div>

							<!-- Action Buttons -->
							<div class="flex gap-2">
								<button
									class="flex-1 px-4 py-2 bg-blue-100 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300 hover:bg-blue-200 dark:hover:bg-blue-900/50 font-medium rounded-lg transition-all duration-200 text-sm flex items-center justify-center gap-1 disabled:opacity-50 disabled:cursor-not-allowed"
									on:click={() => onTestConnection(connection)}
									disabled={testingConnectionId === connection.id}
									title="Test connection"
								>
									{#if testingConnectionId === connection.id}
										<svg class="w-4 h-4 animate-spin" fill="none" viewBox="0 0 24 24">
											<circle
												class="opacity-25"
												cx="12"
												cy="12"
												r="10"
												stroke="currentColor"
												stroke-width="4"
											></circle>
											<path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8z"></path>
										</svg>
										Testing...
									{:else}
										<ZapIcon size="14" />
										Test
									{/if}
								</button>
								<button
									class="flex-1 px-4 py-2 bg-blue-100 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300 hover:bg-blue-200 dark:hover:bg-blue-900/50 font-medium rounded-lg transition-all duration-200 text-sm flex items-center justify-center gap-1"
									on:click={() => onUpdateConnection(connection)}
									title="Edit this connection"
								>
									<Edit2Icon size="14" />
									Update
								</button>
								<button
									class="flex-1 px-4 py-2 bg-red-100 dark:bg-red-900/30 text-red-700 dark:text-red-300 hover:bg-red-200 dark:hover:bg-red-900/50 font-medium rounded-lg transition-all duration-200 text-sm flex items-center justify-center gap-1"
									on:click={(event) => handleDeleteConnection(event, connection)}
									title="Delete this connection"
								>
									<Trash2Icon size="14" />
									Delete
								</button>
							</div>
						</div>
					{/each}
				</div>
			{/if}
		</div>
	</div>
</div>
