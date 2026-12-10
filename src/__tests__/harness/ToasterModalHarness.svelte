<script lang="ts">
	// The root layout's toaster and Skeleton modal, in the layout's order, with the states a test
	// needs to open a dialog and add a message.
	import { initializeStores, getModalStore, Modal, type ModalStore } from '@skeletonlabs/skeleton';
	import Toaster from '$lib/components/toaster.svelte';
	import { setToastState, type ToastState } from '$lib/components/states/toast-state.svelte';
	import Empty from './Empty.svelte';

	export let onStates: (states: { toastState: ToastState; modalStore: ModalStore }) => void;

	initializeStores();
	const toastState = setToastState();
	const modalStore = getModalStore();
	onStates({ toastState, modalStore });
</script>

<Toaster />
<Modal components={{ empty: { ref: Empty } }} />
