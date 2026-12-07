<script lang="ts">
	// Opens the create-connection modal with the contexts the root layout normally sets.
	import { initializeStores, getModalStore } from '@skeletonlabs/skeleton';
	import { setToastState } from '$lib/components/states/toast-state.svelte';
	import { setConnectionsState } from '$lib/components/states/connections.svelte';
	import CreateNewConnection from '$lib/modals/create-new-connection.svelte';

	// What Skeleton's modal passes in (its default Cancel label)
	const parent = { buttonTextCancel: 'Cancel' };

	initializeStores();
	setToastState();
	setConnectionsState();
	getModalStore().trigger({ type: 'component', component: 'createNewConnection' });
</script>

<CreateNewConnection {parent} />
