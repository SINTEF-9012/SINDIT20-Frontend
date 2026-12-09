<script lang="ts">
	// Opens the create-connection modal with the contexts the root layout normally sets.
	import { initializeStores, getModalStore } from '@skeletonlabs/skeleton';
	import { setToastState } from '$lib/components/states/toast-state.svelte';
	import { setConnectionsState } from '$lib/components/states/connections.svelte';
	import CreateNewConnection from '$lib/modals/create-new-connection.svelte';

	// What Skeleton's modal passes in (its default Cancel label)
	const parent = { buttonTextCancel: 'Cancel' };
	/** Receives the toasts and the modal store, for tests that check messages and the dialog */
	export let onStates:
		| ((states: {
				toastState: ReturnType<typeof setToastState>;
				modalStore: ReturnType<typeof getModalStore>;
		  }) => void)
		| undefined = undefined;

	initializeStores();
	const toastState = setToastState();
	setConnectionsState();
	const modalStore = getModalStore();
	modalStore.trigger({ type: 'component', component: 'createNewConnection' });
	onStates?.({ toastState, modalStore });
</script>

<CreateNewConnection {parent} />
