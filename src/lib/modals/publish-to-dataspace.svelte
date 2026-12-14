<script lang="ts">
	import { onMount } from 'svelte';
	import { failureText, isStaleResponse } from '$lib/errors';
	import { currentScope, isCurrentScope } from '$lib/session-state';
	import { getModalStore } from '@skeletonlabs/skeleton';
	import { getToastState } from '$lib/components/states/toast-state.svelte';
	import { getDataspacesState } from '$lib/components/states/dataspace-state.svelte';
	import { getAllNodes } from '$apis/sindit-backend/kg';
	import { dataspaceReasonText } from '$lib/utils/dataspace-reasons';

	/** Skeleton's modal passes its settings in; this dialog takes the Cancel label from them */
	export let parent: { buttonTextCancel: string };

	const modalStore = getModalStore();
	const toastState = getToastState();
	const dataspaceState = getDataspacesState();

	const meta = $modalStore[0]?.meta as { dataspaceId: string; existingAssets: string[] };
	const dataspaceId = meta?.dataspaceId ?? '';
	const existingAssetUris = new Set<string>(meta?.existingAssets ?? []);

	type KGNode = {
		uri?: string;
		id?: string;
		nodeType?: string;
		class_uri?: string;
		label?: string;
		name?: string;
	};

	function shortNodeType(nodeType: string | undefined): string {
		if (!nodeType) return '';
		// Extract the part after the last '#' or '/', which gives e.g. "AbstractAsset"
		const afterHash = nodeType.split('#').pop() ?? nodeType;
		return afterHash.split('/').pop() ?? afterHash;
	}

	let allNodes: KGNode[] = [];
	let loading = true;
	let publishing = false;
	let searchQuery = '';
	let selected = new Set<string>();
	// The nodes the last publish did not publish, each with the backend's reason (F8.7), a known
	// one explained (F12.1); without one, the connector did not confirm it (an older backend)
	let failures: { uri: string; label: string; reason: string }[] = [];
	const NO_REASON = 'not confirmed by the connector';

	// While a publish runs the dialog stays open, so its result is shown (decision 27): Cancel
	// and x are disabled, and Escape and a click on the backdrop, which Skeleton's modal handles
	// on the window and on the backdrop, are stopped before they reach it (window, capture
	// phase). Only this dialog, and only while it publishes; other dialogs close as before.
	function holdWhilePublishing(event: KeyboardEvent | MouseEvent) {
		if (!publishing) return;
		if (event instanceof KeyboardEvent) {
			if (event.key !== 'Escape' && event.code !== 'Escape') return;
		} else {
			const target = event.target;
			const backdrop =
				target instanceof Element &&
				(target.classList.contains('modal-backdrop') ||
					target.classList.contains('modal-transition'));
			if (!backdrop) return;
		}
		event.stopImmediatePropagation();
	}

	// Only assets and properties can be offered on a dataspace: never Connection nodes (their
	// settings name credentials), dataspaces, the graph root or relationships (FE-35)
	const SINDIT_CLASS_NAMESPACE = 'urn:samm:sindit.sintef.no:1.0.0#';
	const PUBLISHABLE_CLASSES = new Set(
		[
			'AbstractAsset',
			'AbstractAssetProperty',
			'DatabaseProperty',
			'StreamingProperty',
			'TimeseriesProperty',
			'S3ObjectProperty',
			'PropertyCollection',
			'File',
			'AIInferenceProperty'
		].map((c) => `${SINDIT_CLASS_NAMESPACE}${c}`)
	);

	$: filtered = allNodes.filter((n) => {
		const uri = n.uri ?? n.id ?? '';
		const label = n.label ?? n.name ?? '';
		const type = n.class_uri ?? n.nodeType ?? '';
		const q = searchQuery.toLowerCase();
		return (
			uri.toLowerCase().includes(q) ||
			label.toLowerCase().includes(q) ||
			type.toLowerCase().includes(q)
		);
	});

	onMount(async () => {
		const scope = currentScope();
		try {
			const nodes = await getAllNodes(1, 200);
			// Signed out or switched workspace meanwhile: nothing more to show or send
			if (!isCurrentScope(scope)) return;
			allNodes = (nodes as KGNode[]).filter((n) => {
				const uri = n.uri ?? n.id ?? '';
				return (
					uri.length > 0 &&
					!existingAssetUris.has(uri) &&
					PUBLISHABLE_CLASSES.has(n.class_uri ?? '')
				);
			});
		} catch (err) {
			// Signed out or switched workspace meanwhile: nothing more to show (FE-05)
			if (isStaleResponse(err) || !isCurrentScope(scope)) return;
			toastState.add('Error', `Failed to load nodes: ${failureText(err)}`, 'error');
		} finally {
			loading = false;
		}
	});

	// The selection is fixed while a publish runs: its result sets it (FE-16)
	function toggleNode(uri: string) {
		if (publishing) return;
		const next = new Set(selected);
		if (next.has(uri)) {
			next.delete(uri);
		} else {
			next.add(uri);
		}
		selected = next;
	}

	$: filteredUris = filtered.map((n) => n.uri ?? n.id ?? '').filter(Boolean);
	$: allFilteredSelected = filteredUris.length > 0 && filteredUris.every((u) => selected.has(u));

	// Adds or removes only the nodes shown: selections the filter hides stay (FE-40)
	function toggleAll() {
		if (publishing) return;
		const next = new Set(selected);
		if (allFilteredSelected) {
			filteredUris.forEach((u) => next.delete(u));
		} else {
			filteredUris.forEach((u) => next.add(u));
		}
		selected = next;
	}

	async function handlePublish() {
		const scope = currentScope();
		if (selected.size === 0 || publishing) return;
		publishing = true;
		failures = [];
		try {
			const { published, notPublished, reasons } = await dataspaceState.publishAssets(dataspaceId, [
				...selected
			]);
			// Signed out or switched workspace meanwhile: nothing more to show or send
			if (!isCurrentScope(scope)) return;
			if (notPublished.length === 0) {
				toastState.add('Published', `${published.length} node(s) published to dataspace.`, 'info');
				modalStore.close();
				return;
			}
			// The connector didn't confirm them all (FE-16): the dialog stays open with the
			// nodes not published still selected, to try again
			const done = new Set(published);
			allNodes = allNodes.filter((n) => !done.has(n.uri ?? n.id ?? ''));
			selected = new Set(notPublished);
			const labels = new Map(allNodes.map((n) => [n.uri ?? n.id ?? '', n.label ?? n.name ?? '']));
			failures = notPublished.map((uri) => ({
				uri,
				label: labels.get(uri) ?? '',
				reason: dataspaceReasonText(reasons.get(uri), 'publish', NO_REASON)
			}));
			toastState.add(
				published.length > 0 ? 'Partly Published' : 'Not Published',
				`${notPublished.length} of ${notPublished.length + published.length} node(s) not published; the reasons are listed in the dialog and the nodes are still selected.`,
				'error'
			);
		} catch (err) {
			// Signed out or switched workspace meanwhile: nothing more to show (FE-05)
			if (isStaleResponse(err) || !isCurrentScope(scope)) return;
			toastState.add('Error', `Failed to publish: ${failureText(err)}`, 'error');
		} finally {
			publishing = false;
		}
	}
</script>

<svelte:window
	on:keydown|capture={holdWhilePublishing}
	on:mousedown|capture={holdWhilePublishing}
	on:mouseup|capture={holdWhilePublishing}
/>

<div
	aria-busy={publishing}
	class="card w-[640px] max-w-[95vw] max-h-[85vh] flex flex-col shadow-2xl bg-white dark:bg-slate-800 rounded-2xl overflow-hidden"
>
	<!-- Header -->
	<div
		class="px-6 py-5 border-b border-slate-200 dark:border-slate-700 flex items-center justify-between flex-shrink-0"
	>
		<div>
			<h2 class="text-xl font-bold text-slate-900 dark:text-slate-100">Publish Nodes</h2>
			<p class="text-sm text-slate-500 dark:text-slate-400 mt-0.5 font-mono break-all">
				{dataspaceId}
			</p>
		</div>
		<button
			class="w-8 h-8 flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
			aria-label="Close"
			disabled={publishing}
			on:click={() => modalStore.close()}
		>
			<svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
				<path
					stroke-linecap="round"
					stroke-linejoin="round"
					stroke-width="2"
					d="M6 18L18 6M6 6l12 12"
				/>
			</svg>
		</button>
	</div>

	<!-- Search + Select All -->
	<div class="px-6 py-4 border-b border-slate-100 dark:border-slate-700 flex-shrink-0 space-y-3">
		<div class="relative">
			<div class="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
				<svg class="w-4 h-4 text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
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
				id="publish-node-search"
				name="publish-node-search"
				bind:value={searchQuery}
				placeholder="Search nodes by URI or type..."
				class="w-full pl-9 pr-4 py-2.5 bg-slate-50 dark:bg-slate-700 border border-slate-200 dark:border-slate-600 rounded-xl text-sm text-slate-900 dark:text-slate-100 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent"
			/>
		</div>

		{#if !loading && filtered.length > 0}
			<div class="flex items-center justify-between text-sm">
				<button
					class="text-blue-600 dark:text-blue-400 hover:underline disabled:opacity-50"
					disabled={publishing}
					on:click={toggleAll}
				>
					{allFilteredSelected ? 'Deselect all' : 'Select all'} ({filtered.length})
				</button>
				<span class="text-slate-500 dark:text-slate-400">{selected.size} selected</span>
			</div>
		{/if}
	</div>

	<!-- Node list, after the nodes the last publish did not publish with the backend's reasons
	(text only): one scroll area, focusable so a keyboard can scroll it also when a search hides
	every node button (a scrollable region needs a focus stop; Svelte counts a region as static) -->
	<!-- svelte-ignore a11y-no-noninteractive-tabindex -->
	<div
		class="flex-1 overflow-y-auto px-6 py-3 min-h-0"
		role="region"
		aria-label="Nodes to publish"
		tabindex="0"
	>
		{#if failures.length > 0}
			<div
				data-testid="publish-failures"
				role="region"
				aria-labelledby="publish-failures-heading"
				class="mb-3 px-3 py-2 rounded-xl border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/40"
			>
				<p id="publish-failures-heading" class="text-sm font-medium text-red-800 dark:text-red-300">
					Not published ({failures.length})
				</p>
				<ul class="mt-1 space-y-1 text-xs text-red-800 dark:text-red-300">
					{#each failures as failure (failure.uri)}
						<li class="break-words">
							{#if failure.label}<span class="font-medium">{failure.label}</span>{/if}
							<span class="font-mono break-all">{failure.uri}</span>: {failure.reason}
						</li>
					{/each}
				</ul>
			</div>
		{/if}
		{#if loading}
			<div class="flex items-center justify-center py-12 text-slate-400">
				<svg
					class="w-5 h-5 animate-spin mr-2"
					fill="none"
					stroke="currentColor"
					viewBox="0 0 24 24"
				>
					<path
						stroke-linecap="round"
						stroke-linejoin="round"
						stroke-width="2"
						d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"
					/>
				</svg>
				Loading nodes...
			</div>
		{:else if filtered.length === 0}
			<div class="text-center py-12 text-slate-400 text-sm">
				{searchQuery
					? 'No nodes match your search.'
					: 'No assets or properties left to publish to this dataspace.'}
			</div>
		{:else}
			<ul class="space-y-1.5">
				{#each filtered as node}
					{@const uri = node.uri ?? node.id ?? ''}
					{@const isSelected = selected.has(uri)}
					<li>
						<button
							class="w-full flex items-start gap-3 px-3 py-2.5 rounded-xl text-left transition-colors
								{isSelected
								? 'bg-blue-50 dark:bg-blue-900/30 border border-blue-200 dark:border-blue-700'
								: 'hover:bg-slate-50 dark:hover:bg-slate-700/50 border border-transparent'}"
							disabled={publishing}
							on:click={() => toggleNode(uri)}
						>
							<!-- Checkbox -->
							<div
								class="flex-shrink-0 mt-0.5 w-4 h-4 rounded border-2 flex items-center justify-center transition-colors
								{isSelected ? 'bg-blue-500 border-blue-500' : 'border-slate-300 dark:border-slate-500'}"
							>
								{#if isSelected}
									<svg
										class="w-2.5 h-2.5 text-white"
										fill="none"
										stroke="currentColor"
										viewBox="0 0 24 24"
									>
										<path
											stroke-linecap="round"
											stroke-linejoin="round"
											stroke-width="3"
											d="M5 13l4 4L19 7"
										/>
									</svg>
								{/if}
							</div>
							<!-- Content -->
							<div class="flex-1 min-w-0">
								<div class="flex items-center gap-2 flex-wrap">
									{#if node.label || node.name}
										<p class="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
											{node.label ?? node.name}
										</p>
									{/if}
									{#if node.class_uri || node.nodeType}
										<span
											class="flex-shrink-0 px-1.5 py-0.5 bg-indigo-100 dark:bg-indigo-900/40 text-indigo-700 dark:text-indigo-300 text-[10px] font-medium rounded"
										>
											{shortNodeType(node.class_uri ?? node.nodeType)}
										</span>
									{/if}
								</div>
								<p class="text-xs font-mono text-slate-500 dark:text-slate-400 break-all">{uri}</p>
							</div>
						</button>
					</li>
				{/each}
			</ul>
		{/if}
	</div>

	<!-- Footer -->
	<div
		class="px-6 py-4 border-t border-slate-200 dark:border-slate-700 flex items-center justify-end gap-3 flex-shrink-0"
	>
		{#if publishing}
			<p role="status" class="mr-auto text-sm text-slate-500 dark:text-slate-400">
				Publishing… the dialog can be closed when it is done.
			</p>
		{/if}
		<button
			class="px-4 py-2 text-sm font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
			disabled={publishing}
			on:click={() => modalStore.close()}
		>
			{parent.buttonTextCancel}
		</button>
		<button
			class="flex items-center gap-2 px-5 py-2 text-sm font-medium bg-gradient-to-r from-blue-500 to-indigo-600 hover:from-blue-600 hover:to-indigo-700 text-white rounded-lg transition-all shadow disabled:opacity-50 disabled:cursor-not-allowed"
			disabled={selected.size === 0 || publishing}
			on:click={handlePublish}
		>
			{#if publishing}
				<svg class="w-4 h-4 animate-spin" fill="none" stroke="currentColor" viewBox="0 0 24 24">
					<path
						stroke-linecap="round"
						stroke-linejoin="round"
						stroke-width="2"
						d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"
					/>
				</svg>
				Publishing...
			{:else}
				<svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
					<path
						stroke-linecap="round"
						stroke-linejoin="round"
						stroke-width="2"
						d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12"
					/>
				</svg>
				Publish {selected.size > 0 ? `(${selected.size})` : ''}
			{/if}
		</button>
	</div>
</div>
