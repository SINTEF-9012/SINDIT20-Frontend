<script lang="ts">
	import { onMount } from 'svelte';
	import { failureText, loadFailureText, isStaleResponse } from '$lib/errors';
	import { currentScope, isCurrentScope } from '$lib/session-state';
	import { sessionScope, workspaceSwitching } from '$lib/session-state';
	import { selectedWorkspace } from '$lib/stores';
	import { get } from 'svelte/store';
	import { getDataspacesState } from '$lib/components/states/dataspace-state.svelte';
	import type { DataspaceManagement } from '$lib/types';
	import { getModalStore } from '@skeletonlabs/skeleton';
	import { getToastState } from '$lib/components/states/toast-state.svelte';
	import LoadError from '$lib/components/load-error.svelte';
	import { confirmDialog } from '$lib/utils/confirm';
	import { OWNED_ELSEWHERE, reasonLines } from '$lib/utils/dataspace-reasons';
	import {
		RefreshCwIcon,
		CheckCircleIcon,
		XCircleIcon,
		Trash2Icon,
		Edit2Icon
	} from 'svelte-feather-icons';

	const modalStore = getModalStore();
	const dataspaceState = getDataspacesState();
	const toastState = getToastState();

	$: dataspaces = dataspaceState.dataspaces;
	let searchQuery = '';
	let filteredDataspaces: DataspaceManagement[] = [];
	let testingIds = new Set<string>();
	let pushingIds = new Set<string>();
	let unpublishingIds = new Set<string>(); // key: `${dataspaceId}::${assetUri}`

	$: {
		if (searchQuery === '') {
			filteredDataspaces = $dataspaces.slice();
		} else {
			filteredDataspaces = $dataspaces.filter(
				(d) =>
					(d.label ?? '').toLowerCase().includes(searchQuery.toLowerCase()) ||
					d.endpoint.toLowerCase().includes(searchQuery.toLowerCase()) ||
					(d.dataspaceDescription ?? '').toLowerCase().includes(searchQuery.toLowerCase())
			);
		}
	}

	// Load the dataspaces when the page opens, and again when the session scope or workspace
	// changes while it is open (a switch that finishes meanwhile): the reset cleared the list
	// and dropped the earlier answer (FE-04, FE-05)
	let loadedFor: string | null = null;
	// Whether a load for this session scope and workspace succeeded (until then the empty
	// state isn't shown), and whether the last one failed: said instead of the empty state,
	// the list loaded before stays (FE-26)
	let listLoaded = false;
	let loadFailed = false;
	// Why the last load failed (F9.1)
	let loadReason = '';
	let loading = false;
	let loadRuns = 0;
	onMount(loadDataspaces);
	$: if (
		loadedFor !== null &&
		!$workspaceSwitching &&
		$selectedWorkspace &&
		`${$sessionScope}\n${$selectedWorkspace}` !== loadedFor
	) {
		loadDataspaces();
	}

	async function loadDataspaces() {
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
			await dataspaceState.updateDataspacesFromBackend();
			// Signed out or switched workspace meanwhile: nothing more to show or send
			if (!isCurrentScope(scope)) return;
			if (run === loadRuns) {
				loadFailed = false;
				listLoaded = true;
			}
		} catch (err) {
			// Signed out or switched workspace meanwhile: nothing more to show (FE-05)
			if (isStaleResponse(err) || !isCurrentScope(scope)) return;
			if (run === loadRuns) {
				loadFailed = true;
				loadReason = loadFailureText(err);
			}
			toastState.add('Error', `Failed to load dataspaces: ${loadFailureText(err)}`, 'error');
		} finally {
			if (run === loadRuns) loading = false;
		}
	}

	function onCreateDataspace() {
		modalStore.trigger({
			type: 'component',
			component: 'createNewDataspace'
		});
	}

	async function onTestConnection(dataspace: DataspaceManagement) {
		const scope = currentScope();
		testingIds = new Set(testingIds).add(dataspace.id);
		testingIds = testingIds; // trigger reactivity
		try {
			const { healthy, reason } = await dataspaceState.testConnection(dataspace.id);
			// Signed out or switched workspace meanwhile: nothing more to show or send
			if (!isCurrentScope(scope)) return;
			if (healthy) {
				toastState.add(
					'Connection Tested',
					`The connector at "${dataspace.endpoint}" is reachable.`,
					'info'
				);
			} else {
				// The backend answers a failed test with healthy: false (FE-16)
				toastState.add(
					'Test Failed',
					`The connector at "${dataspace.endpoint}" is not reachable${reason ? `: ${reason}` : ''}.`,
					'error'
				);
			}
		} catch (err) {
			// Signed out or switched workspace meanwhile: nothing more to show (FE-05)
			if (isStaleResponse(err) || !isCurrentScope(scope)) return;
			toastState.add('Test Failed', `Failed to test connection: ${failureText(err)}`, 'error');
		} finally {
			const next = new Set(testingIds);
			next.delete(dataspace.id);
			testingIds = next;
		}
	}

	// Push, not a pull (FE-51): the backend offers the dataspace's published nodes on its
	// connector again and removes the connector's offers the dataspace no longer lists
	async function onPush(dataspace: DataspaceManagement) {
		const scope = currentScope();
		pushingIds = new Set(pushingIds).add(dataspace.id);
		try {
			const result = await dataspaceState.push(dataspace.id);
			// Signed out or switched workspace meanwhile: nothing more to show or send
			if (!isCurrentScope(scope)) return;
			if (!result) {
				toastState.add(
					'Push Not Confirmed',
					`The backend did not say what the push to "${dataspace.endpoint}" did; check the dataspace's offers.`,
					'error'
				);
				return;
			}
			const counts = `${result.published} of ${result.local} published node(s) offered again; the connector held ${result.remote} offer(s), ${result.removed} no longer listed removed`;
			// Offers the connector held beyond the nodes listed, at least: fewer removed means some are left
			const unlisted = Math.max(0, result.remote - result.local);
			// The nodes whose offer is not as listed, with the backend's reasons (d8c501f, F12.1)
			if (result.failed.size > 0) {
				toastState.add(
					'Push Incomplete',
					`"${dataspace.endpoint}": ${counts}.\nNot as listed:\n${reasonLines(result.failed, 'push')}`,
					'error'
				);
				return;
			}
			if (result.published < result.local || result.removed < unlisted) {
				toastState.add('Push Incomplete', `"${dataspace.endpoint}": ${counts}.`, 'error');
				return;
			}
			// The counts don't show whether every offer left is listed: no claim that all is in order
			toastState.add('Push Finished', `"${dataspace.endpoint}": ${counts}.`, 'info');
		} catch (err) {
			// Signed out or switched workspace meanwhile: nothing more to show (FE-05)
			if (isStaleResponse(err) || !isCurrentScope(scope)) return;
			toastState.add('Push Failed', `Failed to push: ${failureText(err)}`, 'error');
		} finally {
			const next = new Set(pushingIds);
			next.delete(dataspace.id);
			pushingIds = next;
		}
	}

	// A delete runs only after the user confirmed it (FE-37)
	function onDelete(dataspace: DataspaceManagement) {
		modalStore.trigger(
			confirmDialog(
				'Delete dataspace',
				`Delete the dataspace "${dataspace.label || dataspace.endpoint}"? This cannot be undone.`,
				'Delete',
				() => deleteDataspace(dataspace)
			)
		);
	}

	async function deleteDataspace(dataspace: DataspaceManagement) {
		const scope = currentScope();
		try {
			await dataspaceState.delete(dataspace.id);
			// Signed out or switched workspace meanwhile: nothing more to show or send
			if (!isCurrentScope(scope)) return;
			toastState.add('Dataspace Deleted', `"${dataspace.endpoint}" has been removed.`, 'info');
		} catch (err) {
			// Signed out or switched workspace meanwhile: nothing more to show (FE-05)
			if (isStaleResponse(err) || !isCurrentScope(scope)) return;
			toastState.add('Error', `Failed to delete dataspace: ${failureText(err)}`, 'error');
		}
	}

	function getAssetUri(asset: unknown): string {
		return (asset as { uri?: string } | null | undefined)?.uri ?? String(asset);
	}

	function onUpdateDataspace(dataspace: DataspaceManagement) {
		modalStore.trigger({ type: 'component', component: 'updateDataspace', meta: { dataspace } });
	}

	function onPublish(dataspace: DataspaceManagement) {
		const existingAssets = (dataspace.dataspaceAssets ?? []).map(getAssetUri);
		modalStore.trigger({
			type: 'component',
			component: 'publishToDataspace',
			meta: { dataspaceId: dataspace.id, existingAssets }
		});
	}

	async function onUnpublishAsset(dataspace: DataspaceManagement, assetUri: string) {
		const scope = currentScope();
		const key = `${dataspace.id}::${assetUri}`;
		unpublishingIds = new Set(unpublishingIds).add(key);
		try {
			const { notUnpublished, reasons, stillOffered } = await dataspaceState.unpublishAsset(
				dataspace.id,
				assetUri
			);
			// Signed out or switched workspace meanwhile: nothing more to show or send
			if (!isCurrentScope(scope)) return;
			if (notUnpublished.length === 0) {
				toastState.add('Asset Unpublished', `Asset removed from "${dataspace.endpoint}".`, 'info');
			} else if (reasons) {
				// The backend's reason per node (d8c501f, F12.1): partly done, not a failure
				const lines = reasonLines(
					notUnpublished.map((u) => [u, reasons.get(u)]),
					'unpublish'
				);
				if (stillOffered.length === 0) {
					toastState.add(
						'Offer Withdrawn',
						`Not unpublished from "${dataspace.endpoint}", but no longer offered:\n${lines}`,
						'info'
					);
				} else {
					// A Push withdraws only this dataspace's offers, not another's (owned elsewhere)
					const quoted = (uris: string[]) => uris.map((u) => `"${u}"`).join(', ');
					const ours = stillOffered.filter((u) => reasons.get(u) !== OWNED_ELSEWHERE);
					const retry = ours.length
						? ` A Push withdraws ${ours.length === stillOffered.length ? 'them' : quoted(ours)} once the connector is reachable (the dataspace no longer lists ${ours.length === 1 ? 'it' : 'them'}).`
						: '';
					toastState.add(
						'Unpublish Incomplete',
						`Not unpublished from "${dataspace.endpoint}":\n${lines}\nPartners may still see ${quoted(stillOffered)}.${retry}`,
						'warning'
					);
				}
			} else {
				// The connector didn't confirm them: partners may still be offered them (FE-16); an
				// older backend (2.2.0) gives no reasons (F9.3)
				const names = notUnpublished.map((u) => `"${u}"`).join(', ');
				const them = notUnpublished.length === 1 ? 'it' : 'them';
				toastState.add(
					'Unpublish Not Confirmed',
					`Not unpublished (no reason given): ${names}. The connector at "${dataspace.endpoint}" did not confirm removing ${them}; partners may still see ${them}. Unpublish again any still listed, or use Push once the connector is reachable.`,
					'error'
				);
			}
		} catch (err) {
			// Signed out or switched workspace meanwhile: nothing more to show (FE-05)
			if (isStaleResponse(err) || !isCurrentScope(scope)) return;
			toastState.add('Error', `Failed to unpublish asset: ${failureText(err)}`, 'error');
		} finally {
			const next = new Set(unpublishingIds);
			next.delete(key);
			unpublishingIds = next;
		}
	}
</script>

<svelte:head><title>Dataspaces – SINDIT</title></svelte:head>

<div class="min-h-screen bg-slate-50 dark:bg-slate-900">
	<div class="container mx-auto px-6 py-12">
		<!-- Header -->
		<div class="text-center mb-12">
			<h1
				class="text-3xl font-bold bg-gradient-to-r from-cyan-600 via-teal-600 to-sky-600 bg-clip-text text-transparent mb-4"
			>
				Dataspaces
			</h1>
			<p class="text-slate-500 dark:text-slate-400 max-w-xl mx-auto">
				Manage dataspace integrations — connect, publish to, and monitor remote SINDIT instances.
			</p>
		</div>

		<!-- Search and Actions Bar -->
		<div class="max-w-4xl mx-auto mb-8">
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
							id="dataspace-search"
							name="dataspace-search"
							bind:value={searchQuery}
							placeholder="Search dataspaces..."
							class="w-full pl-10 pr-4 py-3 bg-slate-50 dark:bg-slate-700 border border-slate-200 dark:border-slate-600 rounded-xl text-slate-900 dark:text-slate-100 placeholder-slate-500 dark:placeholder-slate-300 focus:outline-none focus:ring-2 focus:ring-cyan-500 focus:border-transparent transition-all duration-200"
						/>
					</div>

					<!-- Create Button -->
					<button
						class="flex items-center gap-2 px-6 py-3 bg-gradient-to-r from-cyan-700 to-teal-700 hover:from-cyan-800 hover:to-teal-800 text-white font-medium rounded-xl transition-all duration-200 shadow-lg hover:shadow-xl transform hover:-translate-y-0.5 w-full sm:w-auto justify-center"
						on:click={onCreateDataspace}
					>
						<svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
							<path
								stroke-linecap="round"
								stroke-linejoin="round"
								stroke-width="2"
								d="M12 4v16m8-8H4"
							/>
						</svg>
						Add Dataspace
					</button>
				</div>
			</div>
		</div>

		<!-- Dataspaces Grid -->
		<div class="max-w-6xl mx-auto">
			{#if loadFailed}
				<div class="mb-6">
					<LoadError
						message="The dataspaces could not be loaded."
						reason={loadReason}
						retry={loadDataspaces}
						retrying={loading}
					/>
				</div>
			{/if}
			{#if filteredDataspaces.length === 0 && !loadFailed && !listLoaded}
				<p class="text-center py-16 text-slate-500 dark:text-slate-400">Loading dataspaces...</p>
			{:else if filteredDataspaces.length === 0 && !loadFailed}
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
									d="M21 12a9 9 0 01-9 9m9-9a9 9 0 00-9-9m9 9H3m9 9a9 9 0 01-9-9m9 9c1.657 0 3-4.03 3-9s-1.343-9-3-9m0 18c-1.657 0-3-4.03-3-9s1.343-9 3-9"
								/>
							</svg>
						</div>
						<h3 class="text-xl font-semibold text-slate-700 dark:text-slate-300 mb-2">
							{searchQuery ? 'No matching dataspaces' : 'No dataspaces yet'}
						</h3>
						<p class="text-slate-500 dark:text-slate-400 mb-6">
							{searchQuery
								? 'Try adjusting your search terms.'
								: 'Add your first dataspace to get started.'}
						</p>
						{#if !searchQuery}
							<button
								class="px-6 py-3 bg-gradient-to-r from-cyan-700 to-teal-700 hover:from-cyan-800 hover:to-teal-800 text-white font-medium rounded-xl transition-all duration-200 shadow-lg hover:shadow-xl transform hover:-translate-y-0.5"
								on:click={onCreateDataspace}
							>
								Add Your First Dataspace
							</button>
						{/if}
					</div>
				</div>
			{:else if filteredDataspaces.length > 0}
				<div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
					{#each filteredDataspaces as dataspace (dataspace.id)}
						<div
							class="group relative bg-white dark:bg-slate-800 rounded-2xl shadow-lg border border-slate-200 dark:border-slate-700 p-6 transition-all duration-300 hover:shadow-xl hover:-translate-y-1 transform"
						>
							<!-- Header -->
							<div class="flex items-start justify-between mb-4">
								<div class="flex items-center gap-3 min-w-0">
									<div
										class="w-10 h-10 bg-gradient-to-br from-blue-100 to-indigo-100 dark:from-blue-900/30 dark:to-indigo-900/30 rounded-xl flex items-center justify-center flex-shrink-0"
									>
										<svg
											class="w-5 h-5 text-blue-600 dark:text-blue-400"
											fill="none"
											stroke="currentColor"
											viewBox="0 0 24 24"
										>
											<path
												stroke-linecap="round"
												stroke-linejoin="round"
												stroke-width="2"
												d="M21 12a9 9 0 01-9 9m9-9a9 9 0 00-9-9m9 9H3m9 9a9 9 0 01-9-9m9 9c1.657 0 3-4.03 3-9s-1.343-9-3-9m0 18c-1.657 0-3-4.03-3-9s1.343-9 3-9"
											/>
										</svg>
									</div>
									<div class="min-w-0">
										<h3 class="text-base font-semibold text-slate-900 dark:text-slate-100 truncate">
											{dataspace.label || dataspace.id}
										</h3>
									</div>
								</div>

								<!-- Status badge -->
								<div class="flex-shrink-0 ml-2">
									{#if dataspace.isActive}
										<div
											class="flex items-center gap-1 px-2 py-1 bg-green-100 dark:bg-green-900/30 text-green-700 dark:text-green-300 text-xs font-medium rounded-full"
										>
											<CheckCircleIcon size="12" />
											Active
										</div>
									{:else}
										<div
											class="flex items-center gap-1 px-2 py-1 bg-slate-100 dark:bg-slate-700 text-slate-600 dark:text-slate-300 text-xs font-medium rounded-full"
										>
											<XCircleIcon size="12" />
											Inactive
										</div>
									{/if}
								</div>
							</div>

							<!-- Details -->
							<div class="bg-slate-50 dark:bg-slate-700/50 rounded-lg p-3 mb-4 space-y-2 text-xs">
								<!-- URI -->
								<div class="flex flex-col gap-0.5">
									<span class="text-slate-500 dark:text-slate-400">URI</span>
									<span class="font-mono font-medium text-slate-700 dark:text-slate-300 break-all"
										>{dataspace.id}</span
									>
								</div>
								{#if dataspace.dataspaceDescription}
									<div class="flex flex-col gap-0.5">
										<span class="text-slate-500 dark:text-slate-400">Description</span>
										<span class="font-medium text-slate-700 dark:text-slate-300"
											>{dataspace.dataspaceDescription}</span
										>
									</div>
								{/if}
								<div class="flex flex-col gap-0.5">
									<span class="text-slate-500 dark:text-slate-400">Endpoint</span>
									<span class="font-medium text-slate-700 dark:text-slate-300 break-all"
										>{dataspace.endpoint}</span
									>
								</div>
								{#if dataspace.authenticationType}
									<div class="flex justify-between">
										<span class="text-slate-500 dark:text-slate-400">Auth Type</span>
										<span class="font-medium text-slate-700 dark:text-slate-300"
											>{dataspace.authenticationType}</span
										>
									</div>
								{/if}
								{#if dataspace.sinditApiBaseUrl}
									<div class="flex flex-col gap-0.5">
										<span class="text-slate-500 dark:text-slate-400">SINDIT API</span>
										<span class="font-medium text-slate-700 dark:text-slate-300 break-all">
											{dataspace.sinditApiBaseUrl}
										</span>
									</div>
								{/if}
								{#if dataspace.sinditWorkspaceUri}
									<div class="flex flex-col gap-0.5">
										<span class="text-slate-500 dark:text-slate-400">Workspace URI</span>
										<span class="font-medium text-slate-700 dark:text-slate-300 break-all">
											{dataspace.sinditWorkspaceUri}
										</span>
									</div>
								{/if}
								{#if dataspace.dataspaceAssets && dataspace.dataspaceAssets.length > 0}
									<div class="flex flex-col gap-1">
										<span class="text-slate-500 dark:text-slate-400"
											>Published Assets ({dataspace.dataspaceAssets.length})</span
										>
										<ul class="space-y-1 mt-1">
											{#each dataspace.dataspaceAssets as asset}
												{@const assetUri = getAssetUri(asset)}
												{@const key = `${dataspace.id}::${assetUri}`}
												<li
													class="flex items-center justify-between gap-2 bg-white dark:bg-slate-800 rounded px-2 py-1"
												>
													<span
														class="font-mono break-all text-slate-700 dark:text-slate-300 flex-1"
														>{assetUri}</span
													>
													<button
														class="flex-shrink-0 flex items-center justify-center w-6 h-6 rounded text-red-500 hover:bg-red-100 dark:hover:bg-red-900/30 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
														disabled={unpublishingIds.has(key)}
														title="Unpublish asset"
														on:click={() => onUnpublishAsset(dataspace, assetUri)}
													>
														{#if unpublishingIds.has(key)}
															<RefreshCwIcon size="12" class="animate-spin" />
														{:else}
															<svg
																class="w-3.5 h-3.5"
																fill="none"
																stroke="currentColor"
																viewBox="0 0 24 24"
															>
																<path
																	stroke-linecap="round"
																	stroke-linejoin="round"
																	stroke-width="2"
																	d="M6 18L18 6M6 6l12 12"
																/>
															</svg>
														{/if}
													</button>
												</li>
											{/each}
										</ul>
									</div>
								{/if}
							</div>

							<!-- Actions -->
							<div class="flex gap-2 flex-wrap">
								<button
									class="flex-1 flex items-center justify-center gap-1 px-3 py-2 bg-green-100 dark:bg-green-900/30 text-green-700 dark:text-green-300 hover:bg-green-200 hover:text-green-800 dark:hover:text-green-300 dark:hover:bg-green-900/50 font-medium rounded-lg transition-all duration-200 text-sm"
									on:click={() => onPublish(dataspace)}
									title="Select data assets to publish to this dataspace"
								>
									<svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
										<path
											stroke-linecap="round"
											stroke-linejoin="round"
											stroke-width="2"
											d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12"
										/>
									</svg>
									Publish
								</button>

								<button
									class="flex-1 flex items-center justify-center gap-1 px-3 py-2 bg-blue-100 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300 hover:bg-blue-200 dark:hover:bg-blue-900/50 font-medium rounded-lg transition-all duration-200 text-sm disabled:opacity-60 disabled:cursor-not-allowed"
									disabled={testingIds.has(dataspace.id)}
									on:click={() => onTestConnection(dataspace)}
									title="Test the connection to the dataspace endpoint"
								>
									{#if testingIds.has(dataspace.id)}
										<RefreshCwIcon size="14" class="animate-spin" />
									{:else}
										<svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
											<path
												stroke-linecap="round"
												stroke-linejoin="round"
												stroke-width="2"
												d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z"
											/>
										</svg>
									{/if}
									Test
								</button>

								<button
									class="flex-1 flex items-center justify-center gap-1 px-3 py-2 bg-indigo-100 dark:bg-indigo-900/30 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-200 dark:hover:bg-indigo-900/50 font-medium rounded-lg transition-all duration-200 text-sm disabled:opacity-60 disabled:cursor-not-allowed"
									disabled={pushingIds.has(dataspace.id)}
									on:click={() => onPush(dataspace)}
									title="Push to the connector: offer this dataspace's published nodes again and remove offers it no longer lists"
								>
									{#if pushingIds.has(dataspace.id)}
										<RefreshCwIcon size="14" class="animate-spin" />
									{:else}
										<RefreshCwIcon size="14" />
									{/if}
									Push
								</button>

								<button
									class="flex-1 flex items-center justify-center gap-1 px-3 py-2 bg-blue-100 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300 hover:bg-blue-200 dark:hover:bg-blue-900/50 font-medium rounded-lg transition-all duration-200 text-sm"
									on:click={() => onUpdateDataspace(dataspace)}
									title="Edit this dataspace"
								>
									<Edit2Icon size="14" />
									Update
								</button>

								<button
									class="flex-1 flex items-center justify-center gap-1 px-3 py-2 bg-red-100 dark:bg-red-900/30 text-red-700 dark:text-red-300 hover:bg-red-200 hover:text-red-800 dark:hover:text-red-300 dark:hover:bg-red-900/50 font-medium rounded-lg transition-all duration-200 text-sm"
									on:click={() => onDelete(dataspace)}
									title="Remove this dataspace node"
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
