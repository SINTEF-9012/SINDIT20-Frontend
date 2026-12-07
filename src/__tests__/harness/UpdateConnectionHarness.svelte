<script lang="ts">
	// Opens the update-connection modal for a connection, with the contexts the root layout
	// normally sets.
	import { initializeStores, getModalStore } from '@skeletonlabs/skeleton';
	import { setToastState } from '$lib/components/states/toast-state.svelte';
	import { setConnectionsState } from '$lib/components/states/connections.svelte';
	import type { Connection } from '$lib/types';
	import UpdateConnection from '$lib/modals/update-connection.svelte';

	export let connection: Connection;

	// What Skeleton's modal passes in (its default Cancel label)
	const parent = { buttonTextCancel: 'Cancel' };

	initializeStores();
	setToastState();
	setConnectionsState();
	getModalStore().trigger({
		type: 'component',
		component: 'updateConnection',
		meta: { connection }
	});
</script>

<UpdateConnection {parent} />
