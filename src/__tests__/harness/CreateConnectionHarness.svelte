<script lang="ts">
	// Opens the create-connection modal with the contexts the root layout normally sets.
	import { initializeStores, getModalStore } from '@skeletonlabs/skeleton';
	import { setToastState } from '$lib/components/states/toast-state.svelte';
	import { setConnectionsState } from '$lib/components/states/connections.svelte';
	import type { SvelteComponent } from 'svelte';
	import CreateNewConnection from '$lib/modals/create-new-connection.svelte';

	// The modal component Skeleton passes in; the modal doesn't use it
	const parent = undefined as unknown as SvelteComponent;

	initializeStores();
	setToastState();
	setConnectionsState();
	getModalStore().trigger({ type: 'component', component: 'createNewConnection' });
</script>

<CreateNewConnection {parent} />
