<script lang="ts">
	// Opens the update-connection modal for a connection, with the contexts the root layout
	// normally sets.
	import { initializeStores, getModalStore } from '@skeletonlabs/skeleton';
	import { setToastState } from '$lib/components/states/toast-state.svelte';
	import { setConnectionsState } from '$lib/components/states/connections.svelte';
	import type { SvelteComponent } from 'svelte';
	import type { Connection } from '$lib/types';
	import UpdateConnection from '$lib/modals/update-connection.svelte';

	export let connection: Connection;

	// The modal component Skeleton passes in; the modal doesn't use it
	const parent = undefined as unknown as SvelteComponent;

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
